import { ROOM_IDLE_TTL_MS, type SignalingClientMessage, type SignalingServerMessage } from "@airbridge/shared";

export interface Env {
  ROOMS: DurableObjectNamespace;
}

interface SessionInfo {
  socket: WebSocket;
  peerId: string;
}

interface RoomState {
  roomCode: string;
  sessions: Map<string, SessionInfo>;
  lastActivityAt: number;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8"
    }
  });
}

function createErrorMessage(message: string, roomCode?: string): SignalingServerMessage {
  return { type: "room:error", roomCode, message };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return json({ ok: true });
    }

    if (url.pathname === "/ws") {
      const roomCode = url.searchParams.get("roomCode")?.toUpperCase();

      if (!roomCode) {
        return json({ message: "Missing roomCode" }, 400);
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
  private readonly env: Env;
  private stateData: RoomState = {
    roomCode: "",
    sessions: new Map(),
    lastActivityAt: Date.now()
  };

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname !== "/ws") {
      return json({ message: "Not found" }, 404);
    }

    const pair = new WebSocketPair();
    const clientSocket = pair[0];
    const serverSocket = pair[1];
    const roomCode = url.searchParams.get("roomCode")?.toUpperCase() ?? "";

    this.stateData.roomCode = roomCode;
    serverSocket.accept();
    this.touch();

    serverSocket.addEventListener("message", (event) => {
      this.handleMessage(serverSocket, event.data);
    });
    serverSocket.addEventListener("close", () => {
      this.handleClose(serverSocket);
    });
    serverSocket.addEventListener("error", () => {
      this.handleClose(serverSocket);
    });

    return new Response(null, { status: 101, webSocket: clientSocket });
  }

  private touch(): void {
    this.stateData.lastActivityAt = Date.now();
    void this.ctx.storage.setAlarm(Date.now() + ROOM_IDLE_TTL_MS);
  }

  async alarm(): Promise<void> {
    const idleFor = Date.now() - this.stateData.lastActivityAt;

    if (idleFor < ROOM_IDLE_TTL_MS) {
      await this.ctx.storage.setAlarm(Date.now() + ROOM_IDLE_TTL_MS);
      return;
    }

    for (const session of this.stateData.sessions.values()) {
      session.socket.close(1001, "Room expired");
    }

    this.stateData.sessions.clear();
  }

  private handleMessage(socket: WebSocket, rawData: string | ArrayBuffer): void {
    this.touch();

    if (typeof rawData !== "string") {
      socket.send(JSON.stringify(createErrorMessage("Signaling only accepts JSON", this.stateData.roomCode)));
      return;
    }

    let message: SignalingClientMessage;

    try {
      message = JSON.parse(rawData) as SignalingClientMessage;
    } catch {
      socket.send(JSON.stringify(createErrorMessage("Invalid JSON payload", this.stateData.roomCode)));
      return;
    }

    switch (message.type) {
      case "room:create":
      case "room:join":
        this.registerSession(socket, message.peerId, message.type === "room:create");
        return;
      case "signal:offer":
      case "signal:answer":
      case "signal:ice-candidate":
        this.forwardSignal(message);
        return;
      default:
        socket.send(JSON.stringify(createErrorMessage("Unknown signaling event", this.stateData.roomCode)));
    }
  }

  private registerSession(socket: WebSocket, peerId: string, isCreate: boolean): void {
    const existingPeerId = this.getPeerIdBySocket(socket);

    if (existingPeerId && existingPeerId !== peerId) {
      this.stateData.sessions.delete(existingPeerId);
    }

    if (!this.stateData.sessions.has(peerId) && this.stateData.sessions.size >= 2) {
      socket.send(JSON.stringify(createErrorMessage("Room full: only 2 peers are allowed", this.stateData.roomCode)));
      socket.close(1008, "room full");
      return;
    }

    this.stateData.sessions.set(peerId, { socket, peerId });

    socket.send(
      JSON.stringify(
        isCreate
          ? ({ type: "room:created", roomCode: this.stateData.roomCode, peerId } satisfies SignalingServerMessage)
          : ({ type: "room:joined", roomCode: this.stateData.roomCode, peerId } satisfies SignalingServerMessage)
      )
    );

    for (const session of this.stateData.sessions.values()) {
      if (session.peerId === peerId) {
        continue;
      }

      session.socket.send(
        JSON.stringify({ type: "peer:joined", roomCode: this.stateData.roomCode, peerId } satisfies SignalingServerMessage)
      );
      socket.send(
        JSON.stringify({ type: "peer:joined", roomCode: this.stateData.roomCode, peerId: session.peerId } satisfies SignalingServerMessage)
      );
    }
  }

  private forwardSignal(
    message: Extract<SignalingClientMessage, { type: "signal:offer" | "signal:answer" | "signal:ice-candidate" }>
  ): void {
    const target = this.stateData.sessions.get(message.toPeerId);

    if (!target) {
      const source = this.stateData.sessions.get(message.fromPeerId);
      source?.socket.send(JSON.stringify(createErrorMessage("Target peer not found", this.stateData.roomCode)));
      return;
    }

    if (message.type === "signal:offer") {
      target.socket.send(
        JSON.stringify({
          type: "signal:offer",
          roomCode: this.stateData.roomCode,
          fromPeerId: message.fromPeerId,
          payload: message.payload
        } satisfies SignalingServerMessage)
      );
      return;
    }

    if (message.type === "signal:answer") {
      target.socket.send(
        JSON.stringify({
          type: "signal:answer",
          roomCode: this.stateData.roomCode,
          fromPeerId: message.fromPeerId,
          payload: message.payload
        } satisfies SignalingServerMessage)
      );
      return;
    }

    target.socket.send(
      JSON.stringify({
        type: "signal:ice-candidate",
        roomCode: this.stateData.roomCode,
        fromPeerId: message.fromPeerId,
        payload: message.payload
      } satisfies SignalingServerMessage)
    );
  }

  private handleClose(socket: WebSocket): void {
    const peerId = this.getPeerIdBySocket(socket);

    if (!peerId) {
      return;
    }

    this.stateData.sessions.delete(peerId);
    this.touch();

    for (const session of this.stateData.sessions.values()) {
      session.socket.send(
        JSON.stringify({ type: "peer:left", roomCode: this.stateData.roomCode, peerId } satisfies SignalingServerMessage)
      );
    }
  }

  private getPeerIdBySocket(socket: WebSocket): string | undefined {
    for (const [peerId, session] of this.stateData.sessions.entries()) {
      if (session.socket === socket) {
        return peerId;
      }
    }

    return undefined;
  }
}
