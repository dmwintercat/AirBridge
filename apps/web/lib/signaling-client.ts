import type { SignalingClientMessage, SignalingServerMessage } from "./shared";

interface SignalingClientOptions {
  signalingUrl: string;
  peerId: string;
  onOpen: () => void;
  onClose: () => void;
  onError: (message: string) => void;
  onMessage: (message: SignalingServerMessage) => void | Promise<void>;
}

type JoinMode = "room:create" | "room:join";

export class SignalingClient {
  private socket: WebSocket | null = null;
  private readonly options: SignalingClientOptions;
  private currentRoomCode = "";
  private joinMode: JoinMode = "room:join";

  constructor(options: SignalingClientOptions) {
    this.options = options;
  }

  connect(roomCode?: string): void {
    const url = new URL(this.options.signalingUrl);

    if (roomCode) {
      this.currentRoomCode = roomCode;
    }

    url.searchParams.set("roomCode", this.currentRoomCode || "LOBBY");
    this.socket = new WebSocket(url);

    this.socket.addEventListener("open", () => {
      this.options.onOpen();

      if (this.currentRoomCode) {
        this.send({
          type: this.joinMode,
          roomCode: this.currentRoomCode,
          peerId: this.options.peerId
        });
      }
    });

    this.socket.addEventListener("close", () => {
      this.options.onClose();
    });

    this.socket.addEventListener("error", () => {
      this.options.onError("signaling 連線失敗，請確認 Worker 網址是否正確。");
    });

    this.socket.addEventListener("message", (event) => {
      try {
        const message = JSON.parse(event.data) as SignalingServerMessage;
        void this.options.onMessage(message);
      } catch {
        this.options.onError("收到無法解析的 signaling 訊息。");
      }
    });
  }

  joinRoom(roomCode: string, mode: JoinMode): void {
    this.joinMode = mode;
    this.currentRoomCode = roomCode;
    this.disposeSocket();
    this.connect(roomCode);
  }

  send(message: SignalingClientMessage): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      this.options.onError("signaling 尚未連線完成。");
      return;
    }

    this.socket.send(JSON.stringify(message));
  }

  dispose(): void {
    this.disposeSocket();
  }

  private disposeSocket(): void {
    if (!this.socket) {
      return;
    }

    this.socket.close();
    this.socket = null;
  }
}


