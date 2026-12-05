import type { SignalingClientMessage, SignalingServerMessage } from "@airbridge/shared";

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

  constructor(options: SignalingClientOptions) {
    this.options = options;
  }

  // 只有真的要建立或加入房間時才連線；沒有房間短碼就沒有需要連的 Durable Object。
  joinRoom(roomCode: string, mode: JoinMode): void {
    this.disposeSocket();

    const url = new URL(this.options.signalingUrl);
    url.searchParams.set("roomCode", roomCode);

    const socket = new WebSocket(url);
    this.socket = socket;

    // 換房間或離開房間時舊 socket 的事件還會延遲觸發，用這個檢查把它們忽略掉，
    // 避免舊連線的 close 事件蓋掉新連線的狀態。
    const isCurrent = () => this.socket === socket;

    socket.addEventListener("open", () => {
      if (!isCurrent()) {
        return;
      }

      this.options.onOpen();
      this.send({
        type: mode,
        roomCode,
        peerId: this.options.peerId
      });
    });

    socket.addEventListener("close", () => {
      if (isCurrent()) {
        this.options.onClose();
      }
    });

    socket.addEventListener("error", () => {
      if (isCurrent()) {
        this.options.onError("signaling 連線失敗，請確認 Worker 網址是否正確。");
      }
    });

    socket.addEventListener("message", (event) => {
      if (!isCurrent()) {
        return;
      }

      try {
        const message = JSON.parse(event.data) as SignalingServerMessage;
        void this.options.onMessage(message);
      } catch {
        this.options.onError("收到無法解析的 signaling 訊息。");
      }
    });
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

    // 先把 this.socket 設成 null 再關閉，舊 socket 後續的事件就會被 isCurrent() 擋掉。
    const socket = this.socket;
    this.socket = null;
    socket.close();
  }
}
