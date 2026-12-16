import {
  JOIN_REQUEST_TIMEOUT_MS,
  MAX_JOIN_REJECTIONS,
  MAX_SIGNALING_MESSAGE_CHARS,
  ROOM_IDLE_TTL_MS,
  ROOM_WAITING_TTL_MS,
  isValidInviteToken,
  isValidRoomCode,
  type RoomErrorCode,
  type SignalingClientMessage,
  type SignalingServerMessage
} from "@airbridge/shared";

export interface Env {
  ROOMS: DurableObjectNamespace;
  // 允許連線的前端網址（逗號分隔），在 wrangler.toml 的 [vars] 設定。沒設定時不檢查。
  ALLOWED_ORIGINS?: string;
  // Cloudflare Rate Limiting binding：限制同一個 IP 建立 WebSocket 的頻率（wrangler.toml 的 [[ratelimits]]）。
  CONNECT_RATE_LIMITER?: RateLimit;
}

// WebSocket 連上後，必須在這段時間內送出 room:create / room:join，否則直接斷線。
const REGISTER_TIMEOUT_MS = 10 * 1000;

// 每條連線在一段時間內最多能送幾則訊息。正常配對只會有 offer / answer 加上幾十個 ICE candidate，
// 超過就是有人在灌訊息（每則訊息都會計入 Durable Object 的用量），直接斷線。
const MESSAGE_RATE_WINDOW_MS = 10 * 1000;
const MAX_MESSAGES_PER_WINDOW = 100;

interface SessionInfo {
  socket: WebSocket;
  peerId: string;
}

interface PendingJoin {
  peerId: string;
  socket: WebSocket;
  timer: ReturnType<typeof setTimeout>;
}

// 比對邀請碼時每個字元都比完，不在第一個不同的字元就提早結束，
// 避免攻擊者用「回應快慢」一個字元一個字元猜出邀請碼（timing attack）。
function inviteTokensMatch(expected: string, received: string): boolean {
  if (expected.length !== received.length) {
    return false;
  }

  let difference = 0;

  for (let index = 0; index < expected.length; index += 1) {
    difference |= expected.charCodeAt(index) ^ received.charCodeAt(index);
  }

  return difference === 0;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8"
    }
  });
}

function sendTo(socket: WebSocket, message: SignalingServerMessage): void {
  try {
    socket.send(JSON.stringify(message));
  } catch {
    // socket 可能已經關閉，忽略即可。
  }
}

function closeSocket(socket: WebSocket, code: number, reason: string): void {
  try {
    socket.close(code, reason);
  } catch {
    // 已經關閉就不用處理。
  }
}

function isValidPeerId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 64;
}

// 檢查瀏覽器帶來的 Origin 是否在白名單內。
// - 瀏覽器一定會帶 Origin，所以這能擋住「別的網站」直接使用我們的 signaling。
// - 沒有 Origin 的請求（自己寫的程式、測試腳本）放行：它們可以任意偽造 Origin，擋了也沒意義，交給頻率限制處理。
function isAllowedOrigin(origin: string | null, allowedOrigins: string | undefined): boolean {
  if (!origin || !allowedOrigins) {
    return true;
  }

  return allowedOrigins
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .includes(origin);
}

// 被頻率限制擋下時，仍然先接受 WebSocket，送出 rate-limited 錯誤再關閉，
// 這樣前端才讀得到原因並顯示「請稍後再試」；直接回 HTTP 429 的話，瀏覽器只會看到連線失敗。
function rejectWithRateLimit(): Response {
  const pair = new WebSocketPair();
  const serverSocket = pair[1];

  serverSocket.accept();
  sendTo(serverSocket, {
    type: "room:error",
    roomCode: "",
    code: "rate-limited",
    message: "Too many connections, please retry later"
  });
  closeSocket(serverSocket, 1008, "rate-limited");

  return new Response(null, { status: 101, webSocket: pair[0] });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return json({ ok: true });
    }

    if (url.pathname === "/ws") {
      const roomCode = url.searchParams.get("roomCode") ?? "";

      if (!isValidRoomCode(roomCode)) {
        return json({ message: "Invalid roomCode" }, 400);
      }

      if (request.headers.get("Upgrade") !== "websocket") {
        return json({ message: "WebSocket upgrade required" }, 426);
      }

      if (!isAllowedOrigin(request.headers.get("Origin"), env.ALLOWED_ORIGINS)) {
        return json({ message: "Origin not allowed" }, 403);
      }

      // 以 IP 為單位限制建立連線的頻率，降低暴力猜房號與灌連線的速度。
      // IP 只交給 Cloudflare 的計數器使用，程式不會記錄或保存它。
      if (env.CONNECT_RATE_LIMITER) {
        const clientIp = request.headers.get("CF-Connecting-IP") ?? "unknown";
        const { success } = await env.CONNECT_RATE_LIMITER.limit({ key: clientIp });

        if (!success) {
          return rejectWithRateLimit();
        }
      }

      const objectId = env.ROOMS.idFromName(roomCode);
      return env.ROOMS.get(objectId).fetch(request);
    }

    return json({ message: "Not found" }, 404);
  }
};

export class RoomDurableObject {
  private readonly ctx: DurableObjectState;
  private roomCode = "";

  // 已經通過確認、正式在房間裡的 peer（建立者 + 最多一位加入者）。
  private readonly sessions = new Map<string, SessionInfo>();
  private creatorPeerId: string | null = null;
  // 已送出加入請求、等待建立者按「允許」的那一位。同一時間只接受一位。
  private pending: PendingJoin | null = null;
  // QR Code 邀請碼：帶著它加入就不用建立者確認。只能用一次，用掉就清空，等建立者送 room:invite 換新的。
  private inviteToken: string | null = null;
  // 被拒絕或逾時沒人處理的加入請求次數；達到 MAX_JOIN_REJECTIONS 就關閉房間。
  private rejectedCount = 0;
  // 每條連線在目前時間窗內送了幾則訊息（連線關閉後自動被回收）。
  private readonly messageCounts = new WeakMap<WebSocket, { windowStart: number; count: number }>();

  private lastActivityAt = Date.now();
  private alarmArmed = false;

  constructor(ctx: DurableObjectState, _env: Env) {
    this.ctx = ctx;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname !== "/ws") {
      return json({ message: "Not found" }, 404);
    }

    const roomCode = url.searchParams.get("roomCode") ?? "";

    if (!isValidRoomCode(roomCode)) {
      return json({ message: "Invalid roomCode" }, 400);
    }

    const pair = new WebSocketPair();
    const clientSocket = pair[0];
    const serverSocket = pair[1];

    this.roomCode = roomCode;
    serverSocket.accept();

    serverSocket.addEventListener("message", (event) => {
      this.handleMessage(serverSocket, event.data);
    });
    serverSocket.addEventListener("close", () => {
      this.handleClose(serverSocket);
    });
    serverSocket.addEventListener("error", () => {
      this.handleClose(serverSocket);
    });

    // 連上卻一直不註冊的連線沒有用處，也會一直佔用 Durable Object，所以限時清掉。
    setTimeout(() => {
      if (!this.isKnownSocket(serverSocket)) {
        closeSocket(serverSocket, 1008, "registration timeout");
      }
    }, REGISTER_TIMEOUT_MS);

    return new Response(null, { status: 101, webSocket: clientSocket });
  }

  // ---- 房間有效期 -------------------------------------------------------

  private currentTtlMs(): number {
    // 還沒配對成功前用短的有效期；配對後才放寬。
    return this.sessions.size >= 2 ? ROOM_IDLE_TTL_MS : ROOM_WAITING_TTL_MS;
  }

  // 只在「真正有活動」時呼叫（建立、核准加入、轉送 signal、離開）。
  // 失敗的加入嘗試不算活動，避免有人不斷亂猜把等待中的房間撐著不過期。
  private touch(): void {
    this.lastActivityAt = Date.now();

    // 每個 signal 都 setAlarm 會造成大量 storage 寫入；只在還沒排程時排一次，
    // 之後由 alarm() 自己依 lastActivityAt 重新排程。
    if (!this.alarmArmed) {
      this.alarmArmed = true;
      void this.ctx.storage.setAlarm(this.lastActivityAt + this.currentTtlMs());
    }
  }

  async alarm(): Promise<void> {
    this.alarmArmed = false;

    if (this.sessions.size === 0 && !this.pending) {
      return;
    }

    const expiresAt = this.lastActivityAt + this.currentTtlMs();

    if (Date.now() < expiresAt) {
      this.alarmArmed = true;
      await this.ctx.storage.setAlarm(expiresAt);
      return;
    }

    this.closeRoom("room-expired", "Room expired");
  }

  // ---- 訊息處理 ---------------------------------------------------------

  private handleMessage(socket: WebSocket, rawData: string | ArrayBuffer): void {
    if (this.isFlooding(socket)) {
      this.rejectSocket(socket, "rate-limited", "Too many messages");
      return;
    }

    if (typeof rawData !== "string") {
      this.sendError(socket, "invalid-message", "Signaling only accepts JSON");
      return;
    }

    if (rawData.length > MAX_SIGNALING_MESSAGE_CHARS) {
      this.sendError(socket, "invalid-message", "Message too large");
      closeSocket(socket, 1009, "message too large");
      return;
    }

    let message: SignalingClientMessage;

    try {
      message = JSON.parse(rawData) as SignalingClientMessage;
    } catch {
      this.sendError(socket, "invalid-message", "Invalid JSON payload");
      return;
    }

    if (!message || typeof message !== "object" || typeof message.type !== "string") {
      this.sendError(socket, "invalid-message", "Invalid message");
      return;
    }

    switch (message.type) {
      case "room:create":
        this.handleCreate(socket, message.peerId, message.inviteToken);
        return;
      case "room:join":
        this.handleJoin(socket, message.peerId, message.inviteToken);
        return;
      case "room:invite":
        this.handleInvite(socket, message.inviteToken);
        return;
      case "join:decision":
        this.handleDecision(socket, message);
        return;
      case "signal:offer":
      case "signal:answer":
      case "signal:ice-candidate":
        this.forwardSignal(socket, message);
        return;
      default:
        this.sendError(socket, "invalid-message", "Unknown signaling event");
    }
  }

  private handleCreate(socket: WebSocket, peerId: unknown, inviteToken: unknown): void {
    if (!isValidPeerId(peerId)) {
      this.rejectSocket(socket, "invalid-message", "Invalid peerId");
      return;
    }

    if (this.isKnownSocket(socket)) {
      this.sendError(socket, "invalid-message", "This connection already registered");
      return;
    }

    // 短碼撞到一個還有人在用的房間：讓前端換一組短碼重試。
    if (this.creatorPeerId) {
      this.rejectSocket(socket, "room-exists", "Room code already in use");
      return;
    }

    this.sessions.set(peerId, { socket, peerId });
    this.creatorPeerId = peerId;
    this.rejectedCount = 0;
    // 格式不對的邀請碼直接忽略：房間照樣建立，只是沒有免確認的 QR Code。
    this.inviteToken = isValidInviteToken(inviteToken) ? inviteToken : null;
    this.touch();

    sendTo(socket, { type: "room:created", roomCode: this.roomCode, peerId });
  }

  private handleJoin(socket: WebSocket, peerId: unknown, inviteToken: unknown): void {
    if (!isValidPeerId(peerId)) {
      this.rejectSocket(socket, "invalid-message", "Invalid peerId");
      return;
    }

    if (this.isKnownSocket(socket)) {
      this.sendError(socket, "invalid-message", "This connection already registered");
      return;
    }

    // 房間不存在（沒有建立者）就直接拒絕，不會替不存在的短碼憑空開一個房間。
    const creator = this.creatorPeerId ? this.sessions.get(this.creatorPeerId) : undefined;

    if (!creator) {
      this.rejectSocket(socket, "room-not-found", "Room not found");
      return;
    }

    if (this.sessions.size >= 2) {
      this.rejectSocket(socket, "room-full", "Room full: only 2 peers are allowed");
      return;
    }

    if (this.sessions.has(peerId)) {
      this.rejectSocket(socket, "invalid-message", "peerId already in use");
      return;
    }

    // 帶著正確的 QR Code 邀請碼：直接加入，不用等建立者確認。
    // 邀請碼只有看得到建立者螢幕上 QR Code 的人才會知道，所以等同建立者已經同意。
    // 不正確或已經用過的邀請碼不回報錯誤，直接走下面的一般流程（等待確認），不透露任何資訊。
    if (this.inviteToken && isValidInviteToken(inviteToken) && inviteTokensMatch(this.inviteToken, inviteToken)) {
      this.inviteToken = null;

      // 如果剛好有別人在等確認（可能是亂猜房號的人），讓掃碼的人優先，取消那個請求。
      // 這不算一次拒絕，不計入 MAX_JOIN_REJECTIONS。
      if (this.pending) {
        const previous = this.pending;
        clearTimeout(previous.timer);
        this.pending = null;
        this.rejectSocket(previous.socket, "room-busy", "Another device joined with the room's QR code");
        this.notifyCreatorCancelled(previous.peerId);
      }

      this.admit({ peerId, socket }, true);
      return;
    }

    if (this.pending) {
      this.rejectSocket(socket, "room-busy", "Another device is waiting for approval");
      return;
    }

    const timer = setTimeout(() => {
      this.expirePending(peerId);
    }, JOIN_REQUEST_TIMEOUT_MS);

    this.pending = { peerId, socket, timer };

    sendTo(socket, { type: "join:pending", roomCode: this.roomCode, peerId });
    sendTo(creator.socket, { type: "join:request", roomCode: this.roomCode, peerId });
  }

  private handleDecision(
    socket: WebSocket,
    message: Extract<SignalingClientMessage, { type: "join:decision" }>
  ): void {
    const deciderPeerId = this.getPeerIdBySocket(socket);

    // 只有建立者可以決定要不要放人進來。
    if (!deciderPeerId || deciderPeerId !== this.creatorPeerId) {
      this.sendError(socket, "forbidden", "Only the room creator can decide");
      return;
    }

    const pending = this.pending;

    // 請求可能已經逾時或對方已離開。
    if (!pending || pending.peerId !== message.targetPeerId) {
      sendTo(socket, {
        type: "join:cancelled",
        roomCode: this.roomCode,
        peerId: String(message.targetPeerId)
      });
      return;
    }

    clearTimeout(pending.timer);
    this.pending = null;

    if (message.approved === true) {
      this.admit(pending);
      return;
    }

    this.rejectSocket(pending.socket, "join-rejected", "Join request rejected");
    this.countRefusedJoin();
  }

  // 被拒絕、或逾時沒人處理的加入請求都算一次。
  // 逾時也要算：否則有人可以一直送加入請求、讓它逾時，房間就永遠停在 room-busy，真正的加入者進不來。
  // 次數太多多半是有人在亂猜短碼或騷擾：直接關掉這個房間，建立者重新開一間（新的房號對方不知道）即可。
  private countRefusedJoin(): void {
    this.rejectedCount += 1;

    if (this.rejectedCount < MAX_JOIN_REJECTIONS) {
      return;
    }

    const creator = this.creatorPeerId ? this.sessions.get(this.creatorPeerId) : undefined;

    if (creator) {
      sendTo(creator.socket, {
        type: "room:error",
        roomCode: this.roomCode,
        code: "room-locked",
        message: "Too many rejected or expired join requests"
      });
    }

    this.closeRoom();
  }

  // 換一組新的 QR Code 邀請碼。只有建立者可以換（寄件者一律以連線判斷，不信任訊息內容）。
  private handleInvite(socket: WebSocket, inviteToken: unknown): void {
    const senderPeerId = this.getPeerIdBySocket(socket);

    if (!senderPeerId || senderPeerId !== this.creatorPeerId) {
      this.sendError(socket, "forbidden", "Only the room creator can set the invite");
      return;
    }

    if (!isValidInviteToken(inviteToken)) {
      this.sendError(socket, "invalid-message", "Invalid invite token");
      return;
    }

    this.inviteToken = inviteToken;
  }

  private admit(pending: Pick<PendingJoin, "peerId" | "socket">, viaInvite = false): void {
    this.sessions.set(pending.peerId, { socket: pending.socket, peerId: pending.peerId });
    this.touch();

    sendTo(pending.socket, { type: "room:joined", roomCode: this.roomCode, peerId: pending.peerId });

    for (const session of this.sessions.values()) {
      if (session.peerId === pending.peerId) {
        continue;
      }

      sendTo(session.socket, {
        type: "peer:joined",
        roomCode: this.roomCode,
        peerId: pending.peerId,
        ...(viaInvite ? { viaInvite: true } : {})
      });
      sendTo(pending.socket, { type: "peer:joined", roomCode: this.roomCode, peerId: session.peerId });
    }
  }

  private expirePending(peerId: string): void {
    const pending = this.pending;

    if (!pending || pending.peerId !== peerId) {
      return;
    }

    this.pending = null;
    this.rejectSocket(pending.socket, "join-timeout", "Join request timed out");
    this.notifyCreatorCancelled(peerId);
    this.countRefusedJoin();
  }

  private notifyCreatorCancelled(peerId: string): void {
    const creator = this.creatorPeerId ? this.sessions.get(this.creatorPeerId) : undefined;

    if (creator) {
      sendTo(creator.socket, { type: "join:cancelled", roomCode: this.roomCode, peerId });
    }
  }

  private forwardSignal(
    socket: WebSocket,
    message: Extract<SignalingClientMessage, { type: "signal:offer" | "signal:answer" | "signal:ice-candidate" }>
  ): void {
    // 寄件者身分以「這條連線」為準，不信任訊息裡自己填的 fromPeerId。
    // 沒通過確認的連線也不能轉送任何 signal。
    const fromPeerId = this.getPeerIdBySocket(socket);

    if (!fromPeerId || message.fromPeerId !== fromPeerId) {
      this.sendError(socket, "forbidden", "Sender is not a member of this room");
      return;
    }

    const target = isValidPeerId(message.toPeerId) ? this.sessions.get(message.toPeerId) : undefined;

    if (!target || target.peerId === fromPeerId) {
      this.sendError(socket, "peer-not-found", "Target peer not found");
      return;
    }

    this.touch();

    sendTo(target.socket, {
      type: message.type,
      roomCode: this.roomCode,
      fromPeerId,
      payload: message.payload
    } as SignalingServerMessage);
  }

  private handleClose(socket: WebSocket): void {
    // 還在等確認的人自己斷線了：通知建立者收起確認提示。
    if (this.pending?.socket === socket) {
      const { peerId, timer } = this.pending;

      clearTimeout(timer);
      this.pending = null;
      this.notifyCreatorCancelled(peerId);
      return;
    }

    const peerId = this.getPeerIdBySocket(socket);

    if (!peerId) {
      return;
    }

    this.sessions.delete(peerId);
    this.touch();

    // 建立者走了，房間就沒有人可以核准新的加入者了，所以直接關閉整個房間：
    // 已加入的人與還在等確認的人都會收到 room-closed，不會卡在「等待另一台裝置」，
    // 之後有人剛好用同一個房號建立新房間時，也不會和殘留的加入者混在一起。
    if (peerId === this.creatorPeerId) {
      this.closeRoom("room-closed", "Room creator left");
      return;
    }

    for (const session of this.sessions.values()) {
      sendTo(session.socket, { type: "peer:left", roomCode: this.roomCode, peerId });
    }
  }

  // ---- 小工具 -----------------------------------------------------------

  private closeRoom(code?: RoomErrorCode, reason = "Room closed"): void {
    const sockets = [...this.sessions.values()].map((session) => session.socket);

    if (this.pending) {
      clearTimeout(this.pending.timer);
      sockets.push(this.pending.socket);
    }

    // 先清狀態再關 socket，這樣之後觸發的 close 事件不會誤發 peer:left。
    this.sessions.clear();
    this.creatorPeerId = null;
    this.pending = null;
    this.rejectedCount = 0;
    this.inviteToken = null;

    for (const socket of sockets) {
      if (code) {
        sendTo(socket, { type: "room:error", roomCode: this.roomCode, code, message: reason });
      }

      closeSocket(socket, 1001, reason);
    }
  }

  private sendError(socket: WebSocket, code: RoomErrorCode, message: string): void {
    sendTo(socket, { type: "room:error", roomCode: this.roomCode, code, message });
  }

  private rejectSocket(socket: WebSocket, code: RoomErrorCode, message: string): void {
    this.sendError(socket, code, message);
    closeSocket(socket, 1008, code);
  }

  // 簡單的固定時間窗計數：同一條連線在 MESSAGE_RATE_WINDOW_MS 內超過 MAX_MESSAGES_PER_WINDOW 則就算灌訊息。
  private isFlooding(socket: WebSocket): boolean {
    const now = Date.now();
    const entry = this.messageCounts.get(socket);

    if (!entry || now - entry.windowStart >= MESSAGE_RATE_WINDOW_MS) {
      this.messageCounts.set(socket, { windowStart: now, count: 1 });
      return false;
    }

    entry.count += 1;
    return entry.count > MAX_MESSAGES_PER_WINDOW;
  }

  private isKnownSocket(socket: WebSocket): boolean {
    return this.pending?.socket === socket || this.getPeerIdBySocket(socket) !== undefined;
  }

  private getPeerIdBySocket(socket: WebSocket): string | undefined {
    for (const [peerId, session] of this.sessions.entries()) {
      if (session.socket === socket) {
        return peerId;
      }
    }

    return undefined;
  }
}
