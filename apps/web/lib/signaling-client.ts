import type { SignalingClientMessage, SignalingServerMessage } from "@airbridge/shared";
import type { MessageKey, MessageParams } from "./i18n";

// 建立 SignalingClient 時，外部必須提供的設定與回呼函式。
// 可以把它想成「這個工具要正常工作，至少需要哪些東西」。
interface SignalingClientOptions {
  // signaling server 的 WebSocket 網址。
  signalingUrl: string;
  // 目前這個使用者或裝置的唯一識別。
  peerId: string;
  // 連線成功時要通知外部執行的函式。
  onOpen: () => void;
  // 連線關閉時要通知外部執行的函式。
  onClose: () => void;
  // 發生錯誤時，把錯誤訊息交給外部處理。
  // 錯誤只回傳文案代碼（見 lib/i18n.ts），畫面再依使用者選的語言翻譯。
  onError: (key: MessageKey, params?: MessageParams) => void;
  // 收到 signaling server 訊息後，交給外部處理。
  onMessage: (message: SignalingServerMessage) => void | Promise<void>;
}

// 這個 client 有兩種進房模式：建立房間或加入房間。
type JoinMode = "room:create" | "room:join";

export class SignalingClient {
  // 實際的 WebSocket 連線。還沒連線時會是 null。
  private socket: WebSocket | null = null;
  // 建立 client 時傳進來的設定。
  private readonly options: SignalingClientOptions;
  // 訊息處理佇列：上一則訊息的 async 處理完成後才處理下一則。
  // 例如 offer 還在 setRemoteDescription 時就收到 ICE candidate，
  // 如果同時處理，candidate 可能被加到還沒準備好的連線上。
  private messageQueue: Promise<void> = Promise.resolve();

  constructor(options: SignalingClientOptions) {
    // 把外部傳入的設定存起來，後面各方法都會用到。
    this.options = options;
  }

  // 只有真的要建立或加入房間時才連線；沒有房間短碼就沒有需要連的 Durable Object。
  // inviteToken：建立者傳自己產生的 QR Code 邀請碼；加入者只有掃 QR Code 進來時才有。
  // 邀請碼放在 WebSocket 訊息裡送出，不放在網址上，避免出現在伺服器的請求紀錄。
  joinRoom(roomCode: string, mode: JoinMode, inviteToken?: string): void {
    this.disposeSocket();

    // 根據 signalingUrl 建立一個可操作的 URL 物件，並把房號帶進網址參數，
    // 讓 server 知道這次想進哪個房間。
    const url = new URL(this.options.signalingUrl);
    url.searchParams.set("roomCode", roomCode);

    // 正式建立 WebSocket 連線。
    const socket = new WebSocket(url);
    this.socket = socket;

    // 換房間或離開房間時舊 socket 的事件還會延遲觸發，用這個檢查把它們忽略掉，
    // 避免舊連線的 close 事件蓋掉新連線的狀態。
    const isCurrent = () => this.socket === socket;

    socket.addEventListener("open", () => {
      if (!isCurrent()) {
        return;
      }

      // 連線成功後，先通知外部「已連上」，再立刻送出建房或進房訊息。
      this.options.onOpen();
      this.send({
        type: mode,
        roomCode,
        peerId: this.options.peerId,
        ...(inviteToken ? { inviteToken } : {})
      });
    });

    socket.addEventListener("close", () => {
      if (isCurrent()) {
        this.options.onClose();
      }
    });

    socket.addEventListener("error", () => {
      if (isCurrent()) {
        this.options.onError("error.signalingConnectFailed");
      }
    });

    socket.addEventListener("message", (event) => {
      if (!isCurrent()) {
        return;
      }

      let message: SignalingServerMessage;

      try {
        // server 傳來的是 JSON 字串，先解析成 JavaScript 物件，
        // 再交給外部邏輯處理，這個 client 自己不決定內容。
        message = JSON.parse(event.data) as SignalingServerMessage;
      } catch {
        // 如果資料格式不對，回報「無法解析」。
        this.options.onError("error.signalingBadMessage");
        return;
      }

      // 排進佇列依序處理；處理函式丟出的錯誤在這裡接住，避免變成沒人處理的 Promise rejection，
      // 也避免一則訊息失敗就讓後面的訊息都卡住。
      this.messageQueue = this.messageQueue
        .then(async () => {
          // 排隊期間可能已經換了房間，舊連線的訊息就不要再處理。
          if (isCurrent()) {
            await this.options.onMessage(message);
          }
        })
        .catch((error: unknown) => {
          const detail = error instanceof Error ? error.message : String(error);
          this.options.onError("error.signalingHandler", { detail });
        });
    });
  }

  // signaling 目前是否還連著。P2P 中斷時，外部用它判斷房間是否還能繼續使用。
  isOpen(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  send(message: SignalingClientMessage): void {
    // 如果尚未連上 server，就不能送訊息。
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      this.options.onError("error.signalingNotReady");
      return;
    }

    // 把物件轉成 JSON 字串送給 signaling server。
    this.socket.send(JSON.stringify(message));
  }

  dispose(): void {
    // 提供給外部呼叫的清理入口。
    this.disposeSocket();
  }

  private disposeSocket(): void {
    if (!this.socket) {
      // 沒有連線可清理時，直接結束。
      return;
    }

    // 先把 this.socket 設成 null 再關閉，舊 socket 後續的事件就會被 isCurrent() 擋掉。
    const socket = this.socket;
    this.socket = null;
    socket.close();
  }
}
