import type { Dispatch, SetStateAction } from "react";
import { isMessageKey, type MessageKey, type MessageParams } from "../i18n";
import {
  BUFFERED_AMOUNT_HIGH_WATER_MARK,
  BUFFERED_AMOUNT_LOW_THRESHOLD,
  DATA_CHANNEL_LABEL,
  FILE_ACK_TIMEOUT_MS,
  FILE_CHUNK_SIZE,
  MAX_FILE_SIZE_BYTES,
  clampProgress,
  createTransferId,
  isImageMimeType,
  type DataChannelControlMessage,
  type FileMetaMessage,
  type TransferItem
} from "@airbridge/shared";

interface TransferState {
  item: TransferItem;
  // 已經合併好的 Blob 片段。瀏覽器可以把 Blob 存在 JavaScript heap 以外（有些瀏覽器會放到磁碟），
  // 比一直保留大量 Uint8Array 更省記憶體。
  blobParts: Blob[];
  // 還沒合併成 Blob 的 chunk，累積到 RECEIVE_BLOB_FLUSH_BYTES 就合併一次。
  pendingChunks: Uint8Array[];
  pendingBytes: number;
  receivedBytes: number;
}

// 接收端每累積這麼多資料就先合併成一個 Blob，避免收完才一次組裝、記憶體瞬間變成檔案大小的 2～3 倍。
const RECEIVE_BLOB_FLUSH_BYTES = 8 * 1024 * 1024;

// 接收到的檔案會以 Object URL 的形式留在記憶體裡供預覽與下載。
// 超過這個總量時，從最舊的檔案開始釋放，避免長時間使用時記憶體只增不減。
const MAX_RETAINED_RECEIVED_BYTES = 100 * 1024 * 1024;

// 同時接收中的檔案數量上限，避免對方一次開很多個傳輸把記憶體塞滿。
const MAX_CONCURRENT_INCOMING_TRANSFERS = 4;

// 同時接收中的檔案「宣告大小總和」上限。單檔可以到 MAX_FILE_SIZE_BYTES，
// 但如果同時收好幾個大檔案，手機瀏覽器的記憶體會撐不住，所以總量也要限制。
const MAX_CONCURRENT_INCOMING_BYTES = MAX_FILE_SIZE_BYTES;

interface RetainedObjectUrl {
  transferId: string;
  url: string;
  size: number;
}

// 把暫存的 chunk 合併成一個 Blob 片段，然後放掉這些 chunk 的參照，讓記憶體可以被回收。
function flushPendingChunks(transfer: TransferState): void {
  if (transfer.pendingChunks.length === 0) {
    return;
  }

  transfer.blobParts.push(new Blob(transfer.pendingChunks as BlobPart[]));
  transfer.pendingChunks = [];
  transfer.pendingBytes = 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// DataChannel 收到的 JSON 來自另一台裝置，不能直接相信；先確認欄位型別都正確。
function parseControlMessage(data: string): DataChannelControlMessage | null {
  let value: unknown;

  try {
    value = JSON.parse(data);
  } catch {
    return null;
  }

  if (!isRecord(value)) {
    return null;
  }

  // peer-leaving 沒有 transferId，要在檢查 transferId 之前處理。
  if (value.type === "peer-leaving") {
    return { type: "peer-leaving" };
  }

  if (typeof value.transferId !== "string" || value.transferId.length === 0) {
    return null;
  }

  switch (value.type) {
    case "text":
      return typeof value.text === "string" && typeof value.createdAt === "number"
        ? (value as unknown as DataChannelControlMessage)
        : null;
    case "file-meta":
      return typeof value.name === "string" &&
        typeof value.mimeType === "string" &&
        Number.isSafeInteger(value.size) &&
        (value.kind === "image" || value.kind === "file")
        ? (value as unknown as DataChannelControlMessage)
        : null;
    case "file-complete":
    case "file-ack":
      return value as unknown as DataChannelControlMessage;
    case "transfer-error":
      return typeof value.message === "string" ? (value as unknown as DataChannelControlMessage) : null;
    default:
      return null;
  }
}

interface ProtocolOptions {
  onTransferItemsChange: Dispatch<SetStateAction<TransferItem[]>>;
  // 錯誤只傳文案代碼（見 lib/i18n.ts），由畫面依語言翻譯。
  onError: (key: MessageKey, params?: MessageParams) => void;
  // 對方送來 peer-leaving：對方的頁面正在關閉。
  onPeerLeaving: () => void;
}

function encodeTextMessage(message: DataChannelControlMessage): string {
  return JSON.stringify(message);
}

function encodeChunk(transferId: string, chunk: ArrayBuffer): ArrayBuffer {
  const idBytes = new TextEncoder().encode(transferId.padEnd(36, "\0").slice(0, 36));
  const body = new Uint8Array(chunk);
  const combined = new Uint8Array(36 + body.length);

  combined.set(idBytes, 0);
  combined.set(body, 36);
  return combined.buffer;
}

function decodeChunk(buffer: ArrayBuffer): { transferId: string; body: Uint8Array } {
  const bytes = new Uint8Array(buffer);
  const transferId = new TextDecoder().decode(bytes.slice(0, 36)).replace(/\0/g, "");

  return {
    transferId,
    body: bytes.slice(36)
  };
}

export class DataChannelProtocol {
  private channel: RTCDataChannel | null = null;
  private readonly options: ProtocolOptions;
  private readonly incomingTransfers = new Map<string, TransferState>();
  // 依建立順序記錄接收檔案的 Object URL，方便從最舊的開始釋放。
  private retainedObjectUrls: RetainedObjectUrl[] = [];
  // 被接收端拒絕或中止的「我方送出」傳輸；傳送迴圈看到就停止。
  private readonly abortedOutgoing = new Set<string>();
  // 我方已經拒絕的「對方送來」傳輸；之後陸續到達的 chunk 直接丟掉，不再報錯。
  private readonly rejectedIncoming = new Set<string>();
  // 已經送完、正在等對方 file-ack 的傳輸，以及各自的逾時計時器。
  private readonly pendingAcks = new Map<string, number>();

  constructor(options: ProtocolOptions) {
    this.options = options;
  }

  attachChannel(channel: RTCDataChannel): void {
    this.channel = channel;
    this.channel.binaryType = "arraybuffer";
    this.channel.bufferedAmountLowThreshold = BUFFERED_AMOUNT_LOW_THRESHOLD;
    this.channel.addEventListener("message", (event) => {
      void this.handleMessage(event.data);
    });
  }

  detachChannel(): void {
    this.channel = null;
    this.incomingTransfers.clear();
    this.rejectedIncoming.clear();
    this.abortedOutgoing.clear();
    // 連線換掉後不可能再收到舊連線的 file-ack；等待中的項目由 markAllPendingAsFailed 標成失敗。
    this.clearPendingAcks();
  }

  // 頁面卸載時呼叫：釋放所有接收檔案的 Object URL。
  dispose(): void {
    this.clearPendingAcks();

    for (const retained of this.retainedObjectUrls) {
      URL.revokeObjectURL(retained.url);
    }

    this.retainedObjectUrls = [];
  }

  // 清除傳輸列表時呼叫：釋放這些項目佔用的 Object URL（收到的檔案內容），讓記憶體可以被回收。
  // 只處理已結束的項目；進行中的傳輸由呼叫端過濾掉，不會傳進來。
  releaseTransfers(transferIds: string[]): void {
    const ids = new Set(transferIds);

    this.retainedObjectUrls = this.retainedObjectUrls.filter((retained) => {
      if (!ids.has(retained.transferId)) {
        return true;
      }

      URL.revokeObjectURL(retained.url);
      return false;
    });
  }

  async sendText(text: string): Promise<void> {
    this.ensureChannelReady();

    const transferId = createTransferId();
    const item: TransferItem = {
      id: transferId,
      kind: "text",
      // 文字訊息沒有檔名；畫面會依語言顯示「文字訊息」。
      name: "",
      size: new Blob([text]).size,
      mimeType: "text/plain",
      direction: "send",
      progress: 100,
      status: "completed",
      textContent: text,
      createdAt: Date.now()
    };

    this.updateItems((items) => [item, ...items]);
    this.channel?.send(
      encodeTextMessage({
        type: "text",
        transferId,
        text,
        createdAt: Date.now()
      })
    );
  }

  async sendFile(file: File): Promise<void> {
    this.ensureChannelReady();

    if (file.size > MAX_FILE_SIZE_BYTES) {
      throw new Error("transfer.tooLarge" satisfies MessageKey);
    }

    const transferId = createTransferId();
    const kind = isImageMimeType(file.type) ? "image" : "file";
    const mimeType = file.type || "application/octet-stream";

    const item: TransferItem = {
      id: transferId,
      kind,
      name: file.name,
      size: file.size,
      mimeType,
      direction: "send",
      progress: 0,
      status: "sending",
      createdAt: Date.now()
    };

    const metaMessage: FileMetaMessage = {
      type: "file-meta",
      transferId,
      name: file.name,
      size: file.size,
      mimeType,
      kind
    };

    // 記住開始傳送時的 DataChannel。傳到一半連線被換掉或關閉時，
    // 不能再用 `this.channel?.send()` 默默略過，否則會把沒送完的檔案標成完成。
    const channel = this.channel as RTCDataChannel;
    const assertChannelStillOpen = () => {
      if (this.abortedOutgoing.has(transferId)) {
        throw new Error("transfer.peerStopped" satisfies MessageKey);
      }

      if (this.channel !== channel || channel.readyState !== "open") {
        throw new Error("transfer.interrupted" satisfies MessageKey);
      }
    };

    this.updateItems((items) => [item, ...items]);

    try {
      channel.send(encodeTextMessage(metaMessage));

      let offset = 0;
      // 只有百分比改變時才更新畫面；100MB 有一千多個 chunk，每個都重新 render 會讓手機變慢。
      let lastProgress = 0;

      while (offset < file.size) {
        const blobChunk = file.slice(offset, offset + FILE_CHUNK_SIZE);
        const buffer = await blobChunk.arrayBuffer();
        await this.waitForBufferedAmount(channel);
        assertChannelStillOpen();
        channel.send(encodeChunk(transferId, buffer));
        offset += buffer.byteLength;

        // 這裡的進度只代表「已經交給 DataChannel」，不代表對方已經收到，所以維持 sending。
        const progress = clampProgress((offset / file.size) * 100);

        if (progress !== lastProgress) {
          lastProgress = progress;
          this.updateItem(transferId, { progress, status: "sending" });
        }
      }

      assertChannelStillOpen();
      channel.send(
        encodeTextMessage({
          type: "file-complete",
          transferId
        })
      );

      // 全部送出後進入「等待確認」：要等接收端回傳 file-ack 才算完成。
      this.updateItem(transferId, { progress: 100, status: "confirming" });
      this.waitForAck(transferId);
    } catch (error) {
      // 對方主動拒絕時，列表上已經顯示對方給的原因，不要再蓋掉。
      if (!this.abortedOutgoing.has(transferId)) {
        const thrown = error instanceof Error ? error.message : "";
        const message: MessageKey = isMessageKey(thrown) ? thrown : "error.sendFileFailed";
        this.updateItem(transferId, { status: "failed", errorMessage: message });
        // 我方中途放棄時通知接收端，讓對方的項目也顯示失敗，不會一直停在 receiving。
        this.sendTransferError(transferId, message);
      }

      this.abortedOutgoing.delete(transferId);
      throw error;
    }
  }

  markAllPendingAsFailed(message: MessageKey): void {
    this.updateItems((items) =>
      items.map((item) =>
        item.status === "sending" || item.status === "confirming" || item.status === "receiving"
          ? { ...item, status: "failed", errorMessage: message }
          : item
      )
    );
  }

  get channelLabel(): string {
    return DATA_CHANNEL_LABEL;
  }

  private async handleMessage(data: string | ArrayBuffer): Promise<void> {
    if (typeof data === "string") {
      const message = parseControlMessage(data);

      if (!message) {
        this.options.onError("error.malformedMessage");
        return;
      }

      if (message.type === "peer-leaving") {
        this.options.onPeerLeaving();
        return;
      }

      if (message.type === "text") {
        this.updateItems((items) => [
          {
            id: message.transferId,
            kind: "text",
            name: "",
            size: new Blob([message.text]).size,
            mimeType: "text/plain",
            direction: "receive",
            progress: 100,
            status: "completed",
            textContent: message.text,
            createdAt: message.createdAt
          },
          ...items
        ]);
        return;
      }

      if (message.type === "file-meta") {
        // 傳送端也會檢查大小，但接收端不能只相信對方：超過上限、負數或重複的傳輸都直接拒絕。
        if (message.size < 0 || message.size > MAX_FILE_SIZE_BYTES) {
          this.rejectIncoming(message.transferId, message.name, "transfer.rejectedTooLarge");
          return;
        }

        if (this.incomingTransfers.has(message.transferId)) {
          this.options.onError("error.duplicateTransfer");
          return;
        }

        if (this.incomingTransfers.size >= MAX_CONCURRENT_INCOMING_TRANSFERS) {
          this.rejectIncoming(message.transferId, message.name, "transfer.rejectedConcurrent");
          return;
        }

        let incomingBytes = 0;

        for (const transfer of this.incomingTransfers.values()) {
          incomingBytes += transfer.item.size;
        }

        if (incomingBytes + message.size > MAX_CONCURRENT_INCOMING_BYTES) {
          this.rejectIncoming(message.transferId, message.name, "transfer.rejectedConcurrent");
          return;
        }

        const item: TransferItem = {
          id: message.transferId,
          kind: message.kind,
          name: message.name,
          size: message.size,
          mimeType: message.mimeType,
          direction: "receive",
          progress: 0,
          status: "receiving",
          createdAt: Date.now()
        };

        this.incomingTransfers.set(message.transferId, {
          item,
          blobParts: [],
          pendingChunks: [],
          pendingBytes: 0,
          receivedBytes: 0
        });

        this.updateItems((items) => [item, ...items]);
        return;
      }

      if (message.type === "file-complete") {
        const transfer = this.incomingTransfers.get(message.transferId);

        if (!transfer) {
          return;
        }

        this.incomingTransfers.delete(message.transferId);

        // 收到的位元組數必須剛好等於 file-meta 宣告的大小，否則檔案不完整。
        if (transfer.receivedBytes !== transfer.item.size) {
          this.updateItem(message.transferId, { status: "failed", errorMessage: "transfer.incomplete" });
          this.sendTransferError(message.transferId, "transfer.incomplete");
          return;
        }

        // 把最後一批 chunk 合併，再把所有 Blob 片段組成完整檔案。
        // 用 Blob 組 Blob 時瀏覽器只會引用原本的資料，不需要再複製一份。
        flushPendingChunks(transfer);
        const blob = new Blob(transfer.blobParts, { type: transfer.item.mimeType });
        transfer.blobParts = [];
        const objectUrl = URL.createObjectURL(blob);

        this.updateItem(message.transferId, {
          progress: 100,
          status: "completed",
          previewUrl: transfer.item.kind === "image" ? objectUrl : undefined,
          downloadUrl: objectUrl
        });

        this.retainObjectUrl(message.transferId, objectUrl, blob.size);

        // 檔案完整組好之後才回傳確認，傳送端收到才會顯示完成。
        this.sendControl({ type: "file-ack", transferId: message.transferId });
        return;
      }

      if (message.type === "file-ack") {
        // 只接受「我方送出、正在等確認」的項目；其他（重複、過期的確認）直接忽略。
        if (!this.pendingAcks.has(message.transferId)) {
          return;
        }

        this.clearPendingAck(message.transferId);
        this.updateItem(message.transferId, { status: "completed", progress: 100 });
        return;
      }

      if (message.type === "transfer-error") {
        // 可能是對方拒收我方的檔案（停止傳送），也可能是對方送來的檔案出錯。
        this.abortedOutgoing.add(message.transferId);
        this.clearPendingAck(message.transferId);
        this.incomingTransfers.delete(message.transferId);
        // 對方傳來的是文案代碼（雙方各自用自己的語言顯示）；不認得的代碼（例如舊版前端傳來的中文）顯示通用訊息。
        this.updateItem(message.transferId, {
          status: "failed",
          errorMessage: isMessageKey(message.message) ? message.message : "transfer.failedGeneric"
        });
      }

      return;
    }

    const { transferId, body } = decodeChunk(data);
    const transfer = this.incomingTransfers.get(transferId);

    if (!transfer) {
      if (!this.rejectedIncoming.has(transferId)) {
        this.options.onError("error.unknownChunk");
      }
      return;
    }

    // 收到的資料量不能超過對方宣告的大小，超過就停止接收並丟掉已收到的部分。
    if (transfer.receivedBytes + body.byteLength > transfer.item.size) {
      this.incomingTransfers.delete(transferId);
      this.rejectedIncoming.add(transferId);
      this.updateItem(transferId, {
        status: "failed",
        errorMessage: "transfer.oversized"
      });
      this.sendTransferError(transferId, "transfer.oversized");
      return;
    }

    const previousProgress = clampProgress((transfer.receivedBytes / transfer.item.size) * 100);

    transfer.pendingChunks.push(body);
    transfer.pendingBytes += body.byteLength;
    transfer.receivedBytes += body.byteLength;

    if (transfer.pendingBytes >= RECEIVE_BLOB_FLUSH_BYTES) {
      flushPendingChunks(transfer);
    }

    // 只有百分比改變時才更新畫面，減少大檔案接收時的 render 次數。
    const progress = clampProgress((transfer.receivedBytes / transfer.item.size) * 100);

    if (progress !== previousProgress) {
      this.updateItem(transferId, { progress, status: "receiving" });
    }
  }

  private async waitForBufferedAmount(channel: RTCDataChannel): Promise<void> {
    if (channel.bufferedAmount <= BUFFERED_AMOUNT_HIGH_WATER_MARK) {
      return;
    }

    await new Promise<void>((resolve) => {
      let resolved = false;

      const finish = () => {
        if (resolved) {
          return;
        }

        resolved = true;
        channel.removeEventListener("bufferedamountlow", onLow);
        clearInterval(timer);
        resolve();
      };

      const onLow = () => {
        finish();
      };

      channel.addEventListener("bufferedamountlow", onLow);

      const timer = window.setInterval(() => {
        // 連線關閉時 bufferedAmount 不會再下降，也要結束等待，交給呼叫端判斷要不要中止。
        if (channel.readyState !== "open" || channel.bufferedAmount <= BUFFERED_AMOUNT_LOW_THRESHOLD) {
          finish();
        }
      }, 60);
    });
  }

  // 拒絕對方的檔案：在列表上顯示失敗，並通知傳送端。
  private rejectIncoming(transferId: string, name: string, reason: MessageKey): void {
    this.rejectedIncoming.add(transferId);
    this.updateItems((items) => [
      {
        id: transferId,
        kind: "file",
        name,
        size: 0,
        mimeType: "application/octet-stream",
        direction: "receive",
        progress: 0,
        status: "failed",
        errorMessage: reason,
        createdAt: Date.now()
      },
      ...items
    ]);
    this.sendTransferError(transferId, reason);
  }

  // message 傳的是文案代碼，對方收到後用自己的語言顯示。
  private sendTransferError(transferId: string, message: MessageKey): void {
    this.sendControl({ type: "transfer-error", transferId, message });
  }

  // 送出控制訊息；連線已經關閉時就不送（對方也收不到了）。
  // 頁面要關閉時呼叫：盡量通知對方我要離開了（送不送得到要看瀏覽器關閉頁面的速度）。
  sendPeerLeaving(): void {
    this.sendControl({ type: "peer-leaving" });
  }

  private sendControl(message: DataChannelControlMessage): void {
    if (this.channel?.readyState !== "open") {
      return;
    }

    this.channel.send(encodeTextMessage(message));
  }

  // 開始等待 file-ack；逾時還沒收到就把項目標成失敗。
  private waitForAck(transferId: string): void {
    const timer = window.setTimeout(() => {
      this.pendingAcks.delete(transferId);
      this.updateItems((items) =>
        items.map((item) =>
          item.id === transferId && item.status === "confirming"
            ? { ...item, status: "failed", errorMessage: "transfer.ackTimeout" }
            : item
        )
      );
    }, FILE_ACK_TIMEOUT_MS);

    this.pendingAcks.set(transferId, timer);
  }

  private clearPendingAck(transferId: string): void {
    const timer = this.pendingAcks.get(transferId);

    if (timer !== undefined) {
      window.clearTimeout(timer);
      this.pendingAcks.delete(transferId);
    }
  }

  private clearPendingAcks(): void {
    for (const timer of this.pendingAcks.values()) {
      window.clearTimeout(timer);
    }

    this.pendingAcks.clear();
  }

  // 記錄新的 Object URL；超過總量上限時，從最舊的開始釋放，並在列表上註明。
  private retainObjectUrl(transferId: string, url: string, size: number): void {
    this.retainedObjectUrls.push({ transferId, url, size });

    let total = this.retainedObjectUrls.reduce((sum, retained) => sum + retained.size, 0);

    // 至少保留最新的一個，即使它本身就超過上限。
    while (total > MAX_RETAINED_RECEIVED_BYTES && this.retainedObjectUrls.length > 1) {
      const oldest = this.retainedObjectUrls.shift() as RetainedObjectUrl;
      total -= oldest.size;
      URL.revokeObjectURL(oldest.url);
      this.updateItem(oldest.transferId, {
        previewUrl: undefined,
        downloadUrl: undefined,
        errorMessage: "transfer.released"
      });
    }
  }

  private ensureChannelReady(): void {
    if (!this.channel || this.channel.readyState !== "open") {
      throw new Error("error.channelNotReady" satisfies MessageKey);
    }
  }

  private updateItems(updater: (items: TransferItem[]) => TransferItem[]): void {
    this.options.onTransferItemsChange(updater);
  }

  private updateItem(transferId: string, patch: Partial<TransferItem>): void {
    this.updateItems((items) =>
      items.map((item) => (item.id === transferId ? { ...item, ...patch } : item))
    );
  }
}
