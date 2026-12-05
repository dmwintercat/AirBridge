import type { Dispatch, SetStateAction } from "react";
import {
  BUFFERED_AMOUNT_HIGH_WATER_MARK,
  BUFFERED_AMOUNT_LOW_THRESHOLD,
  DATA_CHANNEL_LABEL,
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
  chunks: Uint8Array[];
  receivedBytes: number;
}

interface ProtocolOptions {
  onTransferItemsChange: Dispatch<SetStateAction<TransferItem[]>>;
  onError: (message: string) => void;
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
  }

  async sendText(text: string): Promise<void> {
    this.ensureChannelReady();

    const transferId = createTransferId();
    const item: TransferItem = {
      id: transferId,
      kind: "text",
      name: "文字訊息",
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
      throw new Error("檔案超過 10MB 上限。");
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

    this.updateItems((items) => [item, ...items]);
    this.channel?.send(encodeTextMessage(metaMessage));

    let offset = 0;

    while (offset < file.size) {
      const blobChunk = file.slice(offset, offset + FILE_CHUNK_SIZE);
      const buffer = await blobChunk.arrayBuffer();
      await this.waitForBufferedAmount();
      this.channel?.send(encodeChunk(transferId, buffer));
      offset += buffer.byteLength;

      this.updateItem(transferId, {
        progress: clampProgress((offset / file.size) * 100),
        status: offset >= file.size ? "completed" : "sending"
      });
    }

    this.channel?.send(
      encodeTextMessage({
        type: "file-complete",
        transferId
      })
    );
  }

  markAllPendingAsFailed(message: string): void {
    this.updateItems((items) =>
      items.map((item) =>
        item.status === "sending" || item.status === "receiving"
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
      const message = JSON.parse(data) as DataChannelControlMessage;

      if (message.type === "text") {
        this.updateItems((items) => [
          {
            id: message.transferId,
            kind: "text",
            name: "文字訊息",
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
          chunks: [],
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

        const blobParts = transfer.chunks.map((chunk) => {
          const copy = new Uint8Array(chunk.byteLength);
          copy.set(chunk);
          return copy;
        });
        const blob = new Blob(blobParts, { type: transfer.item.mimeType });
        const objectUrl = URL.createObjectURL(blob);

        this.updateItem(message.transferId, {
          progress: 100,
          status: "completed",
          previewUrl: transfer.item.kind === "image" ? objectUrl : undefined,
          downloadUrl: objectUrl
        });

        this.incomingTransfers.delete(message.transferId);
        return;
      }

      if (message.type === "transfer-error") {
        this.updateItem(message.transferId, {
          status: "failed",
          errorMessage: message.message
        });
      }

      return;
    }

    const { transferId, body } = decodeChunk(data);
    const transfer = this.incomingTransfers.get(transferId);

    if (!transfer) {
      this.options.onError("收到未知 transferId 的 chunk。");
      return;
    }

    transfer.chunks.push(body);
    transfer.receivedBytes += body.byteLength;

    this.updateItem(transferId, {
      progress: clampProgress((transfer.receivedBytes / transfer.item.size) * 100),
      status: "receiving"
    });
  }

  private async waitForBufferedAmount(): Promise<void> {
    const channel = this.channel;

    if (!channel) {
      throw new Error("DataChannel 尚未建立。");
    }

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
        if (channel.bufferedAmount <= BUFFERED_AMOUNT_LOW_THRESHOLD) {
          finish();
        }
      }, 60);
    });
  }

  private ensureChannelReady(): void {
    if (!this.channel || this.channel.readyState !== "open") {
      throw new Error("DataChannel 尚未連線完成。");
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






