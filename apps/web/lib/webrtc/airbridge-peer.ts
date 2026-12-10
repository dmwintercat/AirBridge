import type { Dispatch, SetStateAction } from "react";
import {
  ICE_DISCONNECTED_GRACE_MS,
  STUN_SERVERS,
  type ConnectionStage,
  type SignalingClientMessage,
  type TransferItem
} from "@airbridge/shared";
import { isMessageKey, type MessageKey, type MessageParams } from "../i18n";
import { DataChannelProtocol } from "./data-channel-protocol";

interface AirBridgePeerOptions {
  peerId: string;
  onSignal: (message: SignalingClientMessage) => void;
  // 狀態說明與錯誤都只傳文案代碼（見 lib/i18n.ts），由畫面依語言翻譯。
  onConnectionStageChange: (stage: ConnectionStage, message: MessageKey) => void;
  onTransferItemsChange: Dispatch<SetStateAction<TransferItem[]>>;
  onError: (key: MessageKey, params?: MessageParams) => void;
  // 對方透過 DataChannel 通知它的頁面正在關閉。
  onRemotePeerLeaving: () => void;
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
  // ICE disconnected 的寬限期計時器；在這段時間內恢復就當作沒事，逾時才判定失敗。
  private disconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: AirBridgePeerOptions) {
    this.options = options;
    this.protocol = new DataChannelProtocol({
      onTransferItemsChange: options.onTransferItemsChange,
      onError: options.onError,
      onPeerLeaving: () => {
        // 對方明確說要離開了，不是網路中斷，不需要等寬限期。
        this.clearDisconnectTimer();
        this.options.onRemotePeerLeaving();
      }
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
      const key = error instanceof Error ? error.message : "";
      this.options.onError(isMessageKey(key) ? key : "error.sendTextFailed");
    }
  }

  async sendFile(file: File): Promise<void> {
    try {
      await this.protocol.sendFile(file);
    } catch (error) {
      const key = error instanceof Error ? error.message : "";
      this.options.onError(isMessageKey(key) ? key : "error.sendFileFailed");
    }
  }

  // 目前是否還有一條 P2P 連線（對方離開、連線被丟掉之後就是 false）。
  hasActiveConnection(): boolean {
    return this.connection !== null;
  }

  // 頁面關閉前呼叫，讓對方能立刻知道我們離開了，而不是誤以為網路中斷、等待寬限期。
  notifyLeaving(): void {
    this.protocol.sendPeerLeaving();
  }

  // 清除傳輸列表時釋放已結束項目的記憶體。
  releaseTransfers(transferIds: string[]): void {
    this.protocol.releaseTransfers(transferIds);
  }

  markAllPendingAsFailed(message: MessageKey): void {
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
        this.clearDisconnectTimer();

        if (this.channel?.readyState === "open") {
          // 短暫中斷後恢復：DataChannel 還開著，就回到可傳送狀態。
          this.options.onConnectionStageChange("webrtc-connected", "peer.restored");
        } else {
          this.options.onConnectionStageChange("webrtc-connecting", "peer.networkUp");
        }
      }

      // disconnected 常常只是暫時的（訊號變弱、切換 Wi-Fi / 行動網路），瀏覽器會自己嘗試恢復。
      // 所以先進入寬限期，不要馬上把傳輸標成失敗；DataChannel 沒關閉，恢復後傳輸會接著進行。
      if (state === "disconnected") {
        this.startDisconnectTimer(connection);
      }

      // failed 代表瀏覽器已經放棄這條連線，不會再自己恢復。
      if (state === "failed") {
        this.failConnection("peer.failed", "transfer.connectionLost");
      }
    });

    connection.addEventListener("connectionstatechange", () => {
      if (!this.isCurrent(connection)) {
        return;
      }

      if (connection.connectionState === "connecting" && this.channel?.readyState !== "open") {
        this.options.onConnectionStageChange("webrtc-connecting", "peer.connecting");
      }

      if (connection.connectionState === "failed") {
        this.clearDisconnectTimer();
        this.options.onConnectionStageChange("webrtc-failed", "peer.natFailed");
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
        this.options.onConnectionStageChange("webrtc-connected", "peer.channelOpen");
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

      this.options.onConnectionStageChange("webrtc-failed", "peer.channelClosed");
      this.protocol.markAllPendingAsFailed("transfer.connectionLost");
    });

    channel.addEventListener("error", () => {
      if (!isCurrentChannel()) {
        return;
      }

      this.options.onError("error.channelError");
      this.protocol.markAllPendingAsFailed("transfer.connectionLost");
    });
  }

  private startDisconnectTimer(connection: RTCPeerConnection): void {
    // 已經在寬限期內就不要重新計時，避免狀態來回跳動時一直延長。
    if (this.disconnectTimer) {
      return;
    }

    // 文案裡的秒數由 lib/i18n.ts 依 ICE_DISCONNECTED_GRACE_MS 自動帶入。
    this.options.onConnectionStageChange("webrtc-reconnecting", "peer.reconnecting");

    this.disconnectTimer = setTimeout(() => {
      this.disconnectTimer = null;

      // 計時期間連線可能已經被換掉或已經恢復，只有「同一條連線而且還沒恢復」才判定失敗。
      if (!this.isCurrent(connection) || connection.iceConnectionState !== "disconnected") {
        return;
      }

      this.failConnection("peer.disconnectedTooLong", "transfer.disconnectedTooLong");
    }, ICE_DISCONNECTED_GRACE_MS);
  }

  private clearDisconnectTimer(): void {
    if (this.disconnectTimer) {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }
  }

  private failConnection(stageMessage: MessageKey, transferMessage: MessageKey): void {
    this.clearDisconnectTimer();
    this.options.onConnectionStageChange("webrtc-failed", stageMessage);
    this.protocol.markAllPendingAsFailed(transferMessage);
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
    this.clearDisconnectTimer();
    this.protocol.detachChannel();

    if (connection) {
      // 連線被換掉時，還沒傳完的項目都不可能完成了。
      this.protocol.markAllPendingAsFailed("transfer.connectionLost");
    }

    channel?.close();
    connection?.close();
  }
}
