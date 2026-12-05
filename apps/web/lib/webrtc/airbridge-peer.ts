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

  async handlePeerJoined(peerId: string): Promise<void> {
    this.remotePeerId = peerId;
    const connection = this.ensureConnection();

    if (!this.channel) {
      this.attachDataChannel(
        connection.createDataChannel(this.protocol.channelLabel, {
          ordered: true
        })
      );
    }

    const offer = await connection.createOffer();
    await connection.setLocalDescription(offer);

    this.options.onSignal({
      type: "signal:offer",
      roomCode: this.roomCode,
      fromPeerId: this.options.peerId,
      toPeerId: peerId,
      payload: offer
    });
  }

  async handleOffer(peerId: string, offer: RTCSessionDescriptionInit): Promise<void> {
    this.remotePeerId = peerId;
    const connection = this.ensureConnection();
    await connection.setRemoteDescription(offer);
    const answer = await connection.createAnswer();
    await connection.setLocalDescription(answer);

    this.options.onSignal({
      type: "signal:answer",
      roomCode: this.roomCode,
      fromPeerId: this.options.peerId,
      toPeerId: peerId,
      payload: answer
    });
  }

  async handleAnswer(answer: RTCSessionDescriptionInit): Promise<void> {
    if (!this.connection) {
      return;
    }

    await this.connection.setRemoteDescription(answer);
  }

  async handleRemoteIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (!this.connection) {
      return;
    }

    await this.connection.addIceCandidate(candidate);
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
  }

  private ensureConnection(): RTCPeerConnection {
    if (this.connection) {
      return this.connection;
    }

    const connection = new RTCPeerConnection({
      iceServers: STUN_SERVERS
    });

    // 這裡集中處理 ICE candidate 的送出，讓 signaling 層保持單純。
    connection.addEventListener("icecandidate", (event) => {
      if (!event.candidate || !this.remotePeerId) {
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
      if (!this.connection) {
        return;
      }

      const state = this.connection.iceConnectionState;

      if (state === "connected" || state === "completed") {
        this.options.onConnectionStageChange("webrtc-connected", "WebRTC 連線已完成，現在可以傳輸。");
      }

      if (state === "failed" || state === "disconnected") {
        this.options.onConnectionStageChange("webrtc-failed", "WebRTC 連線失敗或中斷，請重試。");
        this.protocol.markAllPendingAsFailed("WebRTC 連線中斷。");
      }
    });

    connection.addEventListener("connectionstatechange", () => {
      if (connection.connectionState === "connecting") {
        this.options.onConnectionStageChange("webrtc-connecting", "正在建立 P2P 連線。");
      }

      if (connection.connectionState === "failed") {
        this.options.onConnectionStageChange("webrtc-failed", "P2P 連線失敗，可能是 NAT 或防火牆限制。");
      }
    });

    connection.addEventListener("datachannel", (event) => {
      this.attachDataChannel(event.channel);
    });

    this.connection = connection;
    return connection;
  }

  private attachDataChannel(channel: RTCDataChannel): void {
    this.channel = channel;
    this.protocol.attachChannel(channel);

    channel.addEventListener("open", () => {
      this.options.onConnectionStageChange("webrtc-connected", "DataChannel 已開啟，可以開始傳輸。");
    });

    channel.addEventListener("close", () => {
      this.options.onConnectionStageChange("webrtc-failed", "DataChannel 已關閉。");
      this.protocol.markAllPendingAsFailed("DataChannel 已關閉。");
    });

    channel.addEventListener("error", () => {
      this.options.onError("DataChannel 發生錯誤。");
      this.protocol.markAllPendingAsFailed("DataChannel 發生錯誤。");
    });
  }

  private disposeConnection(): void {
    this.protocol.detachChannel();
    this.channel?.close();
    this.connection?.close();
    this.channel = null;
    this.connection = null;
  }
}


