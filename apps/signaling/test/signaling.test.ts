// Signaling Worker 的整合測試。
// 用 wrangler 的 unstable_startWorker 在本機啟動真正的 Worker + Durable Object（等同 `wrangler dev`），
// 再用 WebSocket 連線，模擬建立者、加入者與不守規矩的客戶端。
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { unstable_startWorker } from "wrangler";

type Worker = Awaited<ReturnType<typeof unstable_startWorker>>;
type Message = { type: string; code?: string; [key: string]: unknown };

let worker: Worker;
let wsBase = "";
let ipCounter = 0;

beforeAll(async () => {
  // 只顯示 wrangler 的錯誤，不然每條連線都會印一行 log。
  process.env.WRANGLER_LOG = "error";
  worker = await unstable_startWorker({
    config: fileURLToPath(new URL("../wrangler.toml", import.meta.url)),
    dev: { server: { port: 0 }, inspector: false }
  });
  const url = await worker.url;
  wsBase = `ws://${url.host}/ws`;
});

afterAll(async () => {
  await worker?.dispose();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// 每次測試用不同的「IP」，避免彼此吃掉同一個 IP 的連線額度（頻率限制另外單獨測）。
function nextTestIp(): string {
  ipCounter += 1;
  return `10.0.${Math.floor(ipCounter / 250)}.${ipCounter % 250}`;
}

function randomRoomCode(): string {
  return String(Math.floor(100000 + Math.random() * 900000));
}

interface ClientOptions {
  ip?: string;
  origin?: string;
}

// 一個 signaling 客戶端：收到的訊息都放進 inbox，可以等待特定類型或錯誤代碼。
async function connect(roomCode: string, options: ClientOptions = {}) {
  const headers: Record<string, string> = { "CF-Connecting-IP": options.ip ?? nextTestIp() };

  if (options.origin) {
    headers.Origin = options.origin;
  }

  // Node 內建的 WebSocket（undici）可以帶自訂 header；瀏覽器的 WebSocket 不行。
  const ws = new WebSocket(`${wsBase}?roomCode=${roomCode}`, { headers } as unknown as string[]);
  const inbox: Message[] = [];
  let closed: { code: number; reason: string } | null = null;

  ws.addEventListener("message", (event) => inbox.push(JSON.parse(String(event.data))));
  ws.addEventListener("close", (event) => {
    closed = { code: event.code, reason: event.reason };
  });

  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", () => reject(new Error("WebSocket 連線失敗")));
  });

  return {
    ws,
    inbox,
    get closed() {
      return closed;
    },
    send(message: Record<string, unknown>) {
      ws.send(JSON.stringify({ roomCode, ...message }));
    },
    // 等到收到某個 type 的訊息，或某個錯誤代碼的 room:error。
    async waitFor(typeOrCode: string, timeoutMs = 3000): Promise<Message> {
      const start = Date.now();

      while (Date.now() - start < timeoutMs) {
        const hit = inbox.find((message) => message.type === typeOrCode || message.code === typeOrCode);

        if (hit) {
          return hit;
        }

        await sleep(20);
      }

      throw new Error(`等不到 ${typeOrCode}，目前收到：${JSON.stringify(inbox)}`);
    },
    async waitForClose(timeoutMs = 3000) {
      const start = Date.now();

      while (!closed && Date.now() - start < timeoutMs) {
        await sleep(20);
      }

      return closed;
    },
    close() {
      ws.close();
    }
  };
}

type Client = Awaited<ReturnType<typeof connect>>;

async function createRoom(roomCode = randomRoomCode(), peerId = "creator") {
  const creator = await connect(roomCode);
  creator.send({ type: "room:create", peerId });
  await creator.waitFor("room:created");
  return { roomCode, creator };
}

async function requestJoin(roomCode: string, peerId: string, creator: Client) {
  const joiner = await connect(roomCode);
  joiner.send({ type: "room:join", peerId });
  await joiner.waitFor("join:pending");
  await creator.waitFor("join:request");
  return joiner;
}

async function pairRoom() {
  const { roomCode, creator } = await createRoom();
  const joiner = await requestJoin(roomCode, "joiner", creator);
  creator.send({ type: "join:decision", peerId: "creator", targetPeerId: "joiner", approved: true });
  await joiner.waitFor("room:joined");
  await creator.waitFor("peer:joined");
  return { roomCode, creator, joiner };
}

describe("建立、加入與轉送", () => {
  it("建立者核准後，雙方都收到配對通知，signal 會被轉送", async () => {
    const { creator, joiner } = await pairRoom();

    creator.send({ type: "signal:offer", fromPeerId: "creator", toPeerId: "joiner", payload: { type: "offer", sdp: "v=0" } });
    const offer = await joiner.waitFor("signal:offer");

    // fromPeerId 由伺服器依連線填入，不是客戶端自己說了算。
    expect(offer.fromPeerId).toBe("creator");
    creator.close();
    joiner.close();
  });

  it("加入不存在的房間收到 room-not-found", async () => {
    const client = await connect(randomRoomCode());
    client.send({ type: "room:join", peerId: "x" });
    await client.waitFor("room-not-found");
  });

  it("同一個房號已經有人建立時收到 room-exists", async () => {
    const { roomCode, creator } = await createRoom();
    const second = await connect(roomCode);
    second.send({ type: "room:create", peerId: "other" });
    await second.waitFor("room-exists");
    creator.close();
  });

  it("已經有人在等確認時，第二個加入者收到 room-busy", async () => {
    const { roomCode, creator } = await createRoom();
    await requestJoin(roomCode, "first", creator);
    const second = await connect(roomCode);
    second.send({ type: "room:join", peerId: "second" });
    await second.waitFor("room-busy");
    creator.close();
  });

  it("房間滿了（兩台）時第三台收到 room-full", async () => {
    const { roomCode, creator, joiner } = await pairRoom();
    const third = await connect(roomCode);
    third.send({ type: "room:join", peerId: "third" });
    await third.waitFor("room-full");
    creator.close();
    joiner.close();
  });
});

describe("權限檢查（不信任客戶端欄位）", () => {
  it("還沒被核准的加入者不能轉送 signal", async () => {
    const { roomCode, creator } = await createRoom();
    const joiner = await requestJoin(roomCode, "joiner", creator);
    joiner.send({ type: "signal:offer", fromPeerId: "joiner", toPeerId: "creator", payload: { type: "offer", sdp: "x" } });
    await joiner.waitFor("forbidden");
    creator.close();
  });

  it("加入者不能核准自己", async () => {
    const { roomCode, creator } = await createRoom();
    const joiner = await requestJoin(roomCode, "joiner", creator);
    joiner.send({ type: "join:decision", peerId: "joiner", targetPeerId: "joiner", approved: true });
    await joiner.waitFor("forbidden");
    creator.close();
  });

  it("偽造 fromPeerId 會被拒絕", async () => {
    const { creator, joiner } = await pairRoom();
    creator.send({ type: "signal:offer", fromPeerId: "joiner", toPeerId: "joiner", payload: { type: "offer", sdp: "x" } });
    await creator.waitFor("forbidden");
    creator.close();
    joiner.close();
  });
});

describe("離開與房間關閉", () => {
  it("加入者離開時建立者收到 peer:left，之後新的加入者可以加入", async () => {
    const { roomCode, creator, joiner } = await pairRoom();
    joiner.close();
    await creator.waitFor("peer:left");

    const next = await requestJoin(roomCode, "next", creator);
    creator.send({ type: "join:decision", peerId: "creator", targetPeerId: "next", approved: true });
    await next.waitFor("room:joined");
    creator.close();
  });

  it("建立者離開時加入者收到 room-closed 並被斷線，同一個房號可以重新建立", async () => {
    const { roomCode, creator, joiner } = await pairRoom();
    creator.close();
    await joiner.waitFor("room-closed");
    expect(await joiner.waitForClose()).not.toBeNull();
    expect(joiner.inbox.some((message) => message.type === "peer:left")).toBe(false);

    const { creator: again } = await createRoom(roomCode, "again");
    const fresh = await requestJoin(roomCode, "fresh", again);
    expect(fresh.inbox.some((message) => message.code === "room-full")).toBe(false);
    again.close();
  });

  it("建立者離開時，還在等確認的加入者也收到 room-closed", async () => {
    const { roomCode, creator } = await createRoom();
    const pending = await requestJoin(roomCode, "pending", creator);
    creator.close();
    await pending.waitFor("room-closed");
  });
});

describe("加入請求騷擾（ROADMAP P1-2）", () => {
  it("被拒絕 3 次後房間關閉，建立者收到 room-locked", async () => {
    const { roomCode, creator } = await createRoom();

    for (const peerId of ["r1", "r2", "r3"]) {
      creator.inbox.length = 0;
      const joiner = await requestJoin(roomCode, peerId, creator);
      creator.send({ type: "join:decision", peerId: "creator", targetPeerId: peerId, approved: false });
      await joiner.waitFor("join-rejected");
    }

    await creator.waitFor("room-locked");
    const late = await connect(roomCode);
    late.send({ type: "room:join", peerId: "late" });
    await late.waitFor("room-not-found");
  });

  // 加入請求逾時（60 秒）也計入次數的情境需要等 3 分鐘，這裡不跑；邏輯和拒絕共用 countRefusedJoin()。
});

describe("Signaling 防護（ROADMAP P1-1）", () => {
  it("不在白名單的 Origin 被拒絕（403）", async () => {
    await expect(connect(randomRoomCode(), { origin: "https://evil.example" })).rejects.toThrow("WebSocket 連線失敗");
  });

  it("白名單內的 Origin 可以連線", async () => {
    const client = await connect(randomRoomCode(), { origin: "https://airbridge-jade.vercel.app" });
    client.close();
  });

  it("同一個 IP 一分鐘內連線太多次，收到 rate-limited", async () => {
    const ip = "10.255.255.1";
    let limited = false;

    // 限制是每 60 秒 30 次；多試幾次直到被擋。
    for (let i = 0; i < 40 && !limited; i += 1) {
      const client = await connect(randomRoomCode(), { ip });
      await sleep(30);
      limited = client.inbox.some((message) => message.code === "rate-limited");
      client.close();
    }

    expect(limited).toBe(true);
  });

  it("同一條連線短時間灌太多訊息會被斷線", async () => {
    const { creator, joiner } = await pairRoom();

    for (let i = 0; i < 120; i += 1) {
      creator.send({ type: "signal:ice-candidate", fromPeerId: "creator", toPeerId: "joiner", payload: { candidate: "" } });
    }

    await creator.waitFor("rate-limited");
    expect(await creator.waitForClose()).not.toBeNull();
    joiner.close();
  });
});

describe("QR Code 邀請碼（掃碼免確認）", () => {
  const token = (fill: string) => fill.repeat(32);

  async function createRoomWithInvite(inviteToken: string) {
    const roomCode = randomRoomCode();
    const creator = await connect(roomCode);
    creator.send({ type: "room:create", peerId: "creator", inviteToken });
    await creator.waitFor("room:created");
    return { roomCode, creator };
  }

  it("帶正確邀請碼直接加入，建立者不會收到 join:request", async () => {
    const { roomCode, creator } = await createRoomWithInvite(token("a"));
    const joiner = await connect(roomCode);
    joiner.send({ type: "room:join", peerId: "scanner", inviteToken: token("a") });

    await joiner.waitFor("room:joined");
    const joined = await creator.waitFor("peer:joined");
    expect(joined.viaInvite).toBe(true);
    expect(creator.inbox.some((message) => message.type === "join:request")).toBe(false);
    expect(joiner.inbox.some((message) => message.type === "join:pending")).toBe(false);

    // 直接加入後可以正常轉送 signal。
    joiner.send({ type: "signal:answer", fromPeerId: "scanner", toPeerId: "creator", payload: { type: "answer", sdp: "v=0" } });
    await creator.waitFor("signal:answer");
    creator.close();
    joiner.close();
  });

  it("邀請碼只能用一次：第二次用同一組就要等確認", async () => {
    const { roomCode, creator } = await createRoomWithInvite(token("b"));
    const first = await connect(roomCode);
    first.send({ type: "room:join", peerId: "first", inviteToken: token("b") });
    await first.waitFor("room:joined");
    first.close();
    await creator.waitFor("peer:left");

    creator.inbox.length = 0;
    const second = await connect(roomCode);
    second.send({ type: "room:join", peerId: "second", inviteToken: token("b") });
    await second.waitFor("join:pending");
    await creator.waitFor("join:request");
    creator.close();
  });

  it("錯誤的邀請碼不會報錯，照一般流程等待確認", async () => {
    const { roomCode, creator } = await createRoomWithInvite(token("c"));
    const joiner = await connect(roomCode);
    joiner.send({ type: "room:join", peerId: "guess", inviteToken: token("d") });
    await joiner.waitFor("join:pending");
    await creator.waitFor("join:request");
    creator.close();
  });

  it("沒有邀請碼的房間，帶任何邀請碼都要等確認", async () => {
    const { roomCode, creator } = await createRoom();
    const joiner = await connect(roomCode);
    joiner.send({ type: "room:join", peerId: "guess", inviteToken: token("e") });
    await joiner.waitFor("join:pending");
    creator.close();
  });

  it("掃碼加入會取消正在等確認的請求（不計入拒絕次數）", async () => {
    const { roomCode, creator } = await createRoomWithInvite(token("f"));
    const squatter = await requestJoin(roomCode, "squatter", creator);
    const scanner = await connect(roomCode);
    scanner.send({ type: "room:join", peerId: "scanner", inviteToken: token("f") });

    await scanner.waitFor("room:joined");
    await squatter.waitFor("room-busy");
    await creator.waitFor("join:cancelled");
    expect(creator.inbox.some((message) => message.code === "room-locked")).toBe(false);
    creator.close();
    scanner.close();
  });

  it("只有建立者可以換新的邀請碼，換了之後新的可以用、舊的不行", async () => {
    const { roomCode, creator } = await createRoomWithInvite(token("1"));
    const first = await connect(roomCode);
    first.send({ type: "room:join", peerId: "first", inviteToken: token("1") });
    await first.waitFor("room:joined");

    // 加入者不能設定邀請碼。
    first.send({ type: "room:invite", inviteToken: token("9") });
    await first.waitFor("forbidden");

    creator.send({ type: "room:invite", inviteToken: token("2") });
    first.close();
    await creator.waitFor("peer:left");

    const second = await connect(roomCode);
    second.send({ type: "room:join", peerId: "second", inviteToken: token("2") });
    await second.waitFor("room:joined");
    creator.close();
  });

  it("格式不對的邀請碼被忽略", async () => {
    const { roomCode, creator } = await createRoomWithInvite("not-a-token");
    const joiner = await connect(roomCode);
    joiner.send({ type: "room:join", peerId: "guess", inviteToken: "not-a-token" });
    await joiner.waitFor("join:pending");

    creator.send({ type: "room:invite", inviteToken: "short" });
    await creator.waitFor("invalid-message");
    creator.close();
  });
});
