import type { Dispatch, SetStateAction } from "react";
import { STUN_SERVERS, type ConnectionStage, type SignalingClientMessage, type TransferItem } from "@airbridge/shared";
import { DataChannelProtocol } from "./data-channel-protocol";

interface AirBridgePeerOptions {
  peerId: string;
  onSignal: (message: SignalingClientMessage) => void;
  onConnectionStageChange: (stage: ConnectionStage, message: string) => void;
  onTransferItemsChange: Dispatch<SetStateAction<TransferItem[]>>;
  onError: (message: string) => void;
}

export class AirBridgePeer {
  private readonly options: AirBridgePeerOptions;
  private readonly protocol: DataChannelProtocol;
  private roomCode = "";
  private remotePeerId = "";
  private connection: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  // remote description 還沒設定好之前收到的 ICE candidate 先放這裡，設定好之後再一次加進去。
  private pendingRemoteCandidates: RTCIceCandidateInit[] = [];

  constructor(options: AirBridgePeerOptions) {
    this.options = options;
    this.protocol = new DataChannelProtocol({
      onTransferItemsChange: options.onTransferItemsChange,
      onError: options.onError
    });
  }

  setRoomCode(roomCode: string): void {
    this.roomCode = roomCode;
  }

  resetPeerState(): void {
    this.disposeConnection();
    this.remotePeerId = "";
  }

  // 建立者：有裝置加入時主動送出 offer。
  // 每次配對都建立一條全新的 RTCPeerConnection；前一台裝置離開後留下的舊連線
  // 和舊 DataChannel 已經不能用了，沿用它們會讓新的配對失敗。
  async handlePeerJoined(peerId: string): Promise<void> {
    this.disposeConnection();
    this.remotePeerId = peerId;

    const connection = this.createConnection();
    this.attachDataChannel(
      connection.createDataChannel(this.protocol.channelLabel, {
        ordered: true
      })
    );

    const offer = await connection.createOffer();
    await connection.setLocalDescription(offer);

    // await 期間如果連線已經被換掉（例如對方又離開了），這個 offer 就不用送了。
    if (!this.isCurrent(connection)) {
      return;
    }

    this.options.onSignal({
      type: "signal:offer",
      roomCode: this.roomCode,
      fromPeerId: this.options.peerId,
      toPeerId: peerId,
      payload: offer
    });
  }

  // 加入者：收到 offer 代表一次新的配對，同樣從一條全新的連線開始。
  async handleOffer(peerId: string, offer: RTCSessionDescriptionInit): Promise<void> {
    this.disposeConnection();
    this.remotePeerId = peerId;

    const connection = this.createConnection();
    await connection.setRemoteDescription(offer);
    await this.flushPendingCandidates(connection);
    const answer = await connection.createAnswer();
    await connection.setLocalDescription(answer);

    if (!this.isCurrent(connection)) {
      return;
    }

    this.options.onSignal({
      type: "signal:answer",
      roomCode: this.roomCode,
      fromPeerId: this.options.peerId,
      toPeerId: peerId,
      payload: answer
    });
  }

  async handleAnswer(peerId: string, answer: RTCSessionDescriptionInit): Promise<void> {
    const connection = this.connection;

    // 只接受目前配對對象、而且我們確實送出過 offer 的 answer；舊配對晚到的訊息直接忽略。
    if (!connection || peerId !== this.remotePeerId || connection.signalingState !== "have-local-offer") {
      return;
    }

    await connection.setRemoteDescription(answer);
    await this.flushPendingCandidates(connection);
  }

  async handleRemoteIceCandidate(peerId: string, candidate: RTCIceCandidateInit): Promise<void> {
    const connection = this.connection;

    if (!connection || peerId !== this.remotePeerId) {
      return;
    }

    // addIceCandidate 必須在 setRemoteDescription 之後；還沒設好就先排隊。
    if (!connection.remoteDescription) {
      this.pendingRemoteCandidates.push(candidate);
      return;
    }

    await connection.addIceCandidate(candidate);
  }

  async sendText(text: string): Promise<void> {
    try {
      await this.protocol.sendText(text);
    } catch (error) {
      this.options.onError(error instanceof Error ? error.message : "文字傳送失敗。");
    }
  }

  async sendFile(file: File): Promise<void> {
    try {
      await this.protocol.sendFile(file);
    } catch (error) {
      this.options.onError(error instanceof Error ? error.message : "檔案傳送失敗。");
    }
  }

  markAllPendingAsFailed(message: string): void {
    this.protocol.markAllPendingAsFailed(message);
  }

  dispose(): void {
    this.disposeConnection();
    // 頁面卸載時，釋放所有接收檔案產生的 Object URL。
    this.protocol.dispose();
  }

  // 判斷事件是不是來自「目前這一條」連線。舊連線關閉時的事件會晚到，
  // 不檢查的話會把新配對的狀態蓋掉（例如在「對方已離開」之後又跳出「DataChannel 已關閉」）。
  private isCurrent(connection: RTCPeerConnection): boolean {
    return this.connection === connection;
  }

  private createConnection(): RTCPeerConnection {
    const connection = new RTCPeerConnection({
      iceServers: STUN_SERVERS
    });

    // 這裡集中處理 ICE candidate 的送出，讓 signaling 層保持單純。
    connection.addEventListener("icecandidate", (event) => {
      if (!event.candidate || !this.remotePeerId || !this.isCurrent(connection)) {
        return;
      }

      this.options.onSignal({
        type: "signal:ice-candidate",
        roomCode: this.roomCode,
        fromPeerId: this.options.peerId,
        toPeerId: this.remotePeerId,
        payload: event.candidate.toJSON()
      });
    });

    connection.addEventListener("iceconnectionstatechange", () => {
      if (!this.isCurrent(connection)) {
        return;
      }

      const state = connection.iceConnectionState;

      // ICE 連上只代表網路路徑通了，DataChannel 可能還沒開。
      // 「已連線、可以傳送」一律以 DataChannel 的 open 事件為準。
      if (state === "connected" || state === "completed") {
        if (this.channel?.readyState === "open") {
          // 短暫中斷後恢復：DataChannel 還開著，就回到可傳送狀態。
          this.options.onConnectionStageChange("webrtc-connected", "P2P 連線已恢復，可以繼續傳輸。");
        } else {
          this.options.onConnectionStageChange("webrtc-connecting", "P2P 網路已接通，正在開啟 DataChannel。");
        }
      }

      if (state === "failed" || state === "disconnected") {
        this.options.onConnectionStageChange("webrtc-failed", "WebRTC 連線失敗或中斷，請重試。");
        this.protocol.markAllPendingAsFailed("WebRTC 連線中斷。");
      }
    });

    connection.addEventListener("connectionstatechange", () => {
      if (!this.isCurrent(connection)) {
        return;
      }

      if (connection.connectionState === "connecting" && this.channel?.readyState !== "open") {
        this.options.onConnectionStageChange("webrtc-connecting", "正在建立 P2P 連線。");
      }

      if (connection.connectionState === "failed") {
        this.options.onConnectionStageChange("webrtc-failed", "P2P 連線失敗，可能是 NAT 或防火牆限制。");
      }
    });

    connection.addEventListener("datachannel", (event) => {
      if (!this.isCurrent(connection)) {
        event.channel.close();
        return;
      }

      this.attachDataChannel(event.channel);
    });

    this.connection = connection;
    return connection;
  }

  private attachDataChannel(channel: RTCDataChannel): void {
    this.channel = channel;
    this.protocol.attachChannel(channel);

    // 同樣只處理「目前這一條」DataChannel 的事件。
    const isCurrentChannel = () => this.channel === channel;

    const handleOpen = () => {
      if (isCurrentChannel()) {
        this.options.onConnectionStageChange("webrtc-connected", "DataChannel 已開啟，可以開始傳輸。");
      }
    };

    channel.addEventListener("open", handleOpen);

    // 收到對方建立的 DataChannel 時，它有可能已經是 open 狀態，不會再觸發 open 事件。
    if (channel.readyState === "open") {
      handleOpen();
    }

    channel.addEventListener("close", () => {
      if (!isCurrentChannel()) {
        return;
      }

      this.options.onConnectionStageChange("webrtc-failed", "DataChannel 已關閉。");
      this.protocol.markAllPendingAsFailed("DataChannel 已關閉。");
    });

    channel.addEventListener("error", () => {
      if (!isCurrentChannel()) {
        return;
      }

      this.options.onError("DataChannel 發生錯誤。");
      this.protocol.markAllPendingAsFailed("DataChannel 發生錯誤。");
    });
  }

  private async flushPendingCandidates(connection: RTCPeerConnection): Promise<void> {
    const candidates = this.pendingRemoteCandidates;
    this.pendingRemoteCandidates = [];

    for (const candidate of candidates) {
      if (!this.isCurrent(connection)) {
        return;
      }

      await connection.addIceCandidate(candidate);
    }
  }

  private disposeConnection(): void {
    const { channel, connection } = this;

    // 先把欄位清空再關閉，舊連線關閉時觸發的事件就會被 isCurrent() 擋掉。
    this.channel = null;
    this.connection = null;
    this.pendingRemoteCandidates = [];
    this.protocol.detachChannel();

    if (connection) {
      // 連線被換掉時，還沒傳完的項目都不可能完成了。
      this.protocol.markAllPendingAsFailed("連線已中斷，傳輸未完成。");
    }

    channel?.close();
    connection?.close();
  }
}
