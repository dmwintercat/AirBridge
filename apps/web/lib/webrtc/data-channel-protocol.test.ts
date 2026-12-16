// DataChannelProtocol 的單元測試。
// 不開真的 WebRTC：用 FakeChannel 把兩端（或一端 + 手動送訊息的「對方」）接起來，
// 直接測傳輸協定本身的行為：ACK、拒收、大小檢查、peer-leaving、記憶體釋放等。
import { resolveObjectURL } from "node:buffer";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { FILE_ACK_TIMEOUT_MS, MAX_FILE_SIZE_BYTES, type TransferItem } from "@airbridge/shared";
import { DataChannelProtocol } from "./data-channel-protocol";

beforeAll(() => {
  // 傳輸協定用 window.setTimeout 等瀏覽器 API；在 Node 測試環境把 window 指向 globalThis 即可。
  (globalThis as unknown as { window: typeof globalThis }).window = globalThis;
});

afterEach(() => {
  vi.useRealTimers();
});

// 模擬 RTCDataChannel：send() 的資料會非同步地以 message 事件送到另一端，並保持順序。
// 也模擬 bufferedAmount：送出時增加、對方收到時減少，降到門檻以下時觸發 bufferedamountlow，
// 這樣傳送端的流量控制才會真的等待，接收端也才有機會在傳送途中拒收。
class FakeChannel extends EventTarget {
  readyState: RTCDataChannelState = "open";
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  binaryType: BinaryType = "arraybuffer";
  peer: FakeChannel | null = null;
  // 測試可以攔截要送出的訊息：回傳 false 代表丟掉這則訊息（模擬沒送到）。
  filter: (data: string | ArrayBuffer) => boolean = () => true;
  readonly sent: Array<string | ArrayBuffer> = [];

  send(data: string | ArrayBuffer | ArrayBufferView): void {
    // 複製一份再送出，模擬真的經過網路（傳送端之後改動原本的資料不會影響對方收到的內容）。
    const payload: string | ArrayBuffer =
      typeof data === "string"
        ? data
        : ArrayBuffer.isView(data)
          ? (data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
          : data.slice(0);

    this.sent.push(payload);

    if (!this.filter(payload)) {
      return;
    }

    const size = typeof payload === "string" ? payload.length : payload.byteLength;
    this.bufferedAmount += size;

    const target = this.peer;
    setTimeout(() => {
      const before = this.bufferedAmount;
      this.bufferedAmount -= size;

      if (before > this.bufferedAmountLowThreshold && this.bufferedAmount <= this.bufferedAmountLowThreshold) {
        this.dispatchEvent(new Event("bufferedamountlow"));
      }

      if (target && target.readyState === "open") {
        target.dispatchEvent(new MessageEvent("message", { data: payload }));
      }
    }, 0);
  }

  close(): void {
    this.readyState = "closed";
  }
}

function connectedPair(): [FakeChannel, FakeChannel] {
  const a = new FakeChannel();
  const b = new FakeChannel();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

// 建立一個傳輸協定實例，並把 React 的 setState 換成簡單的陣列，方便檢查項目狀態。
function createSide(channel: FakeChannel) {
  let items: TransferItem[] = [];
  // 每個項目經歷過的狀態（依序、不重複相鄰），用來確認中間有沒有經過 confirming 等狀態。
  const statusHistory = new Map<string, string[]>();
  const errors: string[] = [];
  const peerLeaving = vi.fn();

  const protocol = new DataChannelProtocol({
    onTransferItemsChange: (next) => {
      items = typeof next === "function" ? next(items) : next;

      for (const item of items) {
        const history = statusHistory.get(item.id) ?? [];
        if (history.at(-1) !== item.status) {
          history.push(item.status);
          statusHistory.set(item.id, history);
        }
      }
    },
    onError: (message) => errors.push(message),
    onPeerLeaving: peerLeaving
  });

  protocol.attachChannel(channel as unknown as RTCDataChannel);

  return {
    protocol,
    errors,
    peerLeaving,
    statusHistory,
    get items() {
      return items;
    }
  };
}

// 等到條件成立（或逾時）。傳輸是非同步的，所以要輪詢。
async function waitUntil(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();

  while (!condition()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("等待逾時");
    }

    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

// 手動組出一個檔案 chunk（36 bytes transferId 標頭 + 內容），模擬不守規矩的對方。
function rawChunk(transferId: string, body: Uint8Array): ArrayBuffer {
  const bytes = new Uint8Array(36 + body.length);
  bytes.set(new TextEncoder().encode(transferId.padEnd(36, "\0").slice(0, 36)), 0);
  bytes.set(body, 36);
  return bytes.buffer;
}

function sentControlMessages(channel: FakeChannel): Array<Record<string, unknown>> {
  return channel.sent.filter((data): data is string => typeof data === "string").map((data) => JSON.parse(data));
}

async function readObjectUrl(url: string): Promise<Uint8Array> {
  const blob = resolveObjectURL(url);

  if (!blob) {
    throw new Error("Object URL 已被釋放");
  }

  return new Uint8Array(await blob.arrayBuffer());
}

function randomBytes(size: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(size));

  // getRandomValues 一次最多 65536 bytes。
  for (let offset = 0; offset < size; offset += 65536) {
    crypto.getRandomValues(bytes.subarray(offset, Math.min(size, offset + 65536)));
  }

  return bytes;
}

describe("正常傳輸", () => {
  it("文字訊息送到對方", async () => {
    const [ca, cb] = connectedPair();
    const a = createSide(ca);
    const b = createSide(cb);

    await a.protocol.sendText("哈囉");
    await waitUntil(() => b.items.length === 1);

    expect(b.items[0]).toMatchObject({ kind: "text", textContent: "哈囉", status: "completed", direction: "receive" });
    expect(a.items[0]).toMatchObject({ status: "completed", direction: "send" });
  });

  it("檔案傳完後兩端都是 completed，內容一致，而且要等到 file-ack", async () => {
    const [ca, cb] = connectedPair();
    const a = createSide(ca);
    const b = createSide(cb);
    // 跨越多個 64KB chunk、最後一塊不滿。
    const content = randomBytes(300 * 1024 + 123);

    await a.protocol.sendFile(new File([content], "test.bin"));
    await waitUntil(() => a.items[0]?.status === "completed" || a.items[0]?.status === "failed");

    expect(a.statusHistory.get(a.items[0].id)).toEqual(["sending", "confirming", "completed"]);
    expect(sentControlMessages(cb).some((message) => message.type === "file-ack")).toBe(true);

    const received = b.items[0];
    expect(received).toMatchObject({ status: "completed", size: content.length, name: "test.bin" });
    expect(await readObjectUrl(received.downloadUrl as string)).toEqual(content);
  });

  it("同一個檔案可以連續傳兩次", async () => {
    const [ca, cb] = connectedPair();
    const a = createSide(ca);
    const b = createSide(cb);
    const file = new File([randomBytes(10 * 1024)], "same.bin");

    await a.protocol.sendFile(file);
    await waitUntil(() => a.items.filter((item) => item.status === "completed").length === 1);
    await a.protocol.sendFile(file);
    await waitUntil(() => a.items.filter((item) => item.status === "completed").length === 2);

    expect(b.items.filter((item) => item.status === "completed")).toHaveLength(2);
  });

  it("傳送端擋下超過上限的檔案", async () => {
    const [ca] = connectedPair();
    const a = createSide(ca);
    // 只看 size，不需要真的配置 100MB：用 Object.defineProperty 讓 File 回報較大的 size。
    const big = new File([new Uint8Array(1)], "big.bin");
    Object.defineProperty(big, "size", { value: MAX_FILE_SIZE_BYTES + 1 });

    await expect(a.protocol.sendFile(big)).rejects.toThrow("transfer.tooLarge");
    expect(ca.sent).toHaveLength(0);
  });
});

describe("接收端不信任對方", () => {
  it("宣告大小超過上限的檔案直接拒收並回送 transfer-error", async () => {
    const [evil, cb] = connectedPair();
    const b = createSide(cb);

    evil.send(
      JSON.stringify({ type: "file-meta", transferId: "t-big", name: "x", size: MAX_FILE_SIZE_BYTES + 1, mimeType: "", kind: "file" })
    );
    await waitUntil(() => b.items.length === 1);

    expect(b.items[0].status).toBe("failed");
    expect(sentControlMessages(cb)).toContainEqual(expect.objectContaining({ type: "transfer-error", transferId: "t-big" }));
  });

  it("收到的資料超過宣告大小時停止接收", async () => {
    const [evil, cb] = connectedPair();
    const b = createSide(cb);

    evil.send(JSON.stringify({ type: "file-meta", transferId: "t-over", name: "x", size: 4, mimeType: "", kind: "file" }));
    evil.send(rawChunk("t-over", new Uint8Array(8)));
    await waitUntil(() => b.items[0]?.status === "failed");

    expect(sentControlMessages(cb)).toContainEqual(expect.objectContaining({ type: "transfer-error", transferId: "t-over" }));
  });

  it("file-complete 時大小不符就標示失敗，不回 file-ack", async () => {
    const [evil, cb] = connectedPair();
    const b = createSide(cb);

    evil.send(JSON.stringify({ type: "file-meta", transferId: "t-short", name: "x", size: 10, mimeType: "", kind: "file" }));
    evil.send(rawChunk("t-short", new Uint8Array(5)));
    evil.send(JSON.stringify({ type: "file-complete", transferId: "t-short" }));
    await waitUntil(() => b.items[0]?.status === "failed");

    const replies = sentControlMessages(cb);
    expect(replies.some((message) => message.type === "file-ack")).toBe(false);
    expect(replies).toContainEqual(expect.objectContaining({ type: "transfer-error", transferId: "t-short" }));
  });

  it("同時接收中的總大小超過上限時，拒收新的檔案", async () => {
    const [evil, cb] = connectedPair();
    const b = createSide(cb);
    const sixtyMb = 60 * 1024 * 1024;

    evil.send(JSON.stringify({ type: "file-meta", transferId: "t-1", name: "a", size: sixtyMb, mimeType: "", kind: "file" }));
    evil.send(JSON.stringify({ type: "file-meta", transferId: "t-2", name: "b", size: sixtyMb, mimeType: "", kind: "file" }));
    await waitUntil(() => b.items.length === 2);

    expect(b.items.find((item) => item.id === "t-1")?.status).toBe("receiving");
    expect(b.items.find((item) => item.id === "t-2")?.status).toBe("failed");
  });

  it("格式錯誤的控制訊息被忽略並回報錯誤", async () => {
    const [evil, cb] = connectedPair();
    const b = createSide(cb);

    evil.send("{not json");
    evil.send(JSON.stringify({ type: "file-meta", transferId: "t-bad", name: 123 }));
    await waitUntil(() => b.errors.length === 2);

    expect(b.items).toHaveLength(0);
  });
});

describe("中止與確認", () => {
  it("接收端回 transfer-error 時，傳送端停止並標示失敗", async () => {
    const [ca, receiver] = connectedPair();
    const a = createSide(ca);

    // 「接收端」一收到 file-meta 就拒收。
    receiver.addEventListener("message", (event) => {
      const data = (event as MessageEvent).data;
      if (typeof data === "string" && JSON.parse(data).type === "file-meta") {
        receiver.send(JSON.stringify({ type: "transfer-error", transferId: JSON.parse(data).transferId, message: "拒收" }));
      }
    });

    // 被拒收時 sendFile 會先把項目標成失敗，再丟出錯誤給上層（AirBridgePeer 會接住並顯示）。
    await expect(a.protocol.sendFile(new File([randomBytes(2 * 1024 * 1024)], "big.bin"))).rejects.toThrow("transfer.peerStopped");
    expect(a.items[0]?.status).toBe("failed");

    const chunksSent = ca.sent.filter((data) => typeof data !== "string").length;
    // 2MB 會切成 32 塊；被拒收後應該提早停止。
    expect(chunksSent).toBeLessThan(32);
    expect(sentControlMessages(ca).some((message) => message.type === "file-complete")).toBe(false);
  });

  it("沒收到 file-ack 時，逾時後標示失敗", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const [ca, cb] = connectedPair();
    const a = createSide(ca);
    createSide(cb);
    // 接收端的 file-ack 在路上遺失。
    cb.filter = (data) => !(typeof data === "string" && JSON.parse(data).type === "file-ack");

    await a.protocol.sendFile(new File([randomBytes(1024)], "lost-ack.bin"));
    await waitUntil(() => a.items[0]?.status === "confirming");

    vi.advanceTimersByTime(FILE_ACK_TIMEOUT_MS + 1000);
    expect(a.items[0].status).toBe("failed");
  });

  it("傳送中連線關閉時標示失敗，不會誤標為完成", async () => {
    const [ca, cb] = connectedPair();
    const a = createSide(ca);
    createSide(cb);

    // 送出第 5 個 chunk 之後，連線就斷了。
    let chunks = 0;
    ca.filter = (data) => {
      if (typeof data !== "string" && ++chunks === 5) {
        ca.readyState = "closed";
      }
      return true;
    };

    await expect(a.protocol.sendFile(new File([randomBytes(2 * 1024 * 1024)], "cut.bin"))).rejects.toThrow("transfer.interrupted");
    expect(a.items[0]?.status).toBe("failed");

    expect(sentControlMessages(ca).some((message) => message.type === "file-complete")).toBe(false);
  });
});

describe("其他控制訊息", () => {
  it("收到 peer-leaving 會通知上層", async () => {
    const [ca, cb] = connectedPair();
    const a = createSide(ca);
    const b = createSide(cb);

    a.protocol.sendPeerLeaving();
    await waitUntil(() => b.peerLeaving.mock.calls.length === 1);
  });

  it("releaseTransfers 釋放收到檔案的 Object URL", async () => {
    const [ca, cb] = connectedPair();
    const a = createSide(ca);
    const b = createSide(cb);

    await a.protocol.sendFile(new File([randomBytes(1024)], "release.bin"));
    await waitUntil(() => b.items[0]?.status === "completed");
    const url = b.items[0].downloadUrl as string;
    expect(resolveObjectURL(url)).toBeDefined();

    b.protocol.releaseTransfers([b.items[0].id]);
    expect(resolveObjectURL(url)).toBeUndefined();
  });
});
