import {
  JOIN_REQUEST_TIMEOUT_MS,
  MAX_JOIN_REJECTIONS,
  MAX_SIGNALING_MESSAGE_CHARS,
  ROOM_IDLE_TTL_MS,
  ROOM_WAITING_TTL_MS,
  isValidRoomCode,
  type RoomErrorCode,
  type SignalingClientMessage,
  type SignalingServerMessage
} from "@airbridge/shared";

export interface Env {
  ROOMS: DurableObjectNamespace;
}

// WebSocket 連上後，必須在這段時間內送出 room:create / room:join，否則直接斷線。
const REGISTER_TIMEOUT_MS = 10 * 1000;

interface SessionInfo {
  socket: WebSocket;
  peerId: string;
}

interface PendingJoin {
  peerId: string;
  socket: WebSocket;
  timer: ReturnType<typeof setTimeout>;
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
  private rejectedCount = 0;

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
        this.handleCreate(socket, message.peerId);
        return;
      case "room:join":
        this.handleJoin(socket, message.peerId);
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

  private handleCreate(socket: WebSocket, peerId: unknown): void {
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
    this.touch();

    sendTo(socket, { type: "room:created", roomCode: this.roomCode, peerId });
  }

  private handleJoin(socket: WebSocket, peerId: unknown): void {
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

    if (this.pending) {
      this.rejectSocket(socket, "room-busy", "Another device is waiting for approval");
      return;
    }

    if (this.sessions.has(peerId)) {
      this.rejectSocket(socket, "invalid-message", "peerId already in use");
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

    this.rejectedCount += 1;
    this.rejectSocket(pending.socket, "join-rejected", "Join request rejected");

    // 被拒絕太多次，多半是有人在亂猜短碼：直接關掉這個房間，建立者重新開一間即可。
    if (this.rejectedCount >= MAX_JOIN_REJECTIONS) {
      sendTo(socket, {
        type: "room:error",
        roomCode: this.roomCode,
        code: "room-locked",
        message: "Too many rejected join requests"
      });
      this.closeRoom();
    }
  }

  private admit(pending: PendingJoin): void {
    this.sessions.set(pending.peerId, { socket: pending.socket, peerId: pending.peerId });
    this.touch();

    sendTo(pending.socket, { type: "room:joined", roomCode: this.roomCode, peerId: pending.peerId });

    for (const session of this.sessions.values()) {
      if (session.peerId === pending.peerId) {
        continue;
      }

      sendTo(session.socket, { type: "peer:joined", roomCode: this.roomCode, peerId: pending.peerId });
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

    if (peerId === this.creatorPeerId) {
      this.creatorPeerId = null;

      // 建立者走了，還在等確認的人就沒有人可以核准了。
      if (this.pending) {
        const pending = this.pending;

        clearTimeout(pending.timer);
        this.pending = null;
        this.rejectSocket(pending.socket, "room-closed", "Room creator left");
      }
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
