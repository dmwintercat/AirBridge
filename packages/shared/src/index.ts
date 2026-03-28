export const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;
export const FILE_CHUNK_SIZE = 64 * 1024;
export const DATA_CHANNEL_LABEL = "airbridge-data";
export const BUFFERED_AMOUNT_LOW_THRESHOLD = 256 * 1024;
export const BUFFERED_AMOUNT_HIGH_WATER_MARK = 1024 * 1024;
export const ROOM_IDLE_TTL_MS = 15 * 60 * 1000;

export type ConnectionStage =
  | "signaling-connecting"
  | "signaling-ready"
  | "peer-waiting"
  | "webrtc-connecting"
  | "webrtc-connected"
  | "webrtc-failed";

export type TransferKind = "text" | "image" | "file";
export type TransferStatus = "pending" | "sending" | "receiving" | "completed" | "failed";
export type TransferDirection = "send" | "receive";

export interface TransferItem {
  id: string;
  kind: TransferKind;
  name: string;
  size: number;
  mimeType: string;
  direction: TransferDirection;
  progress: number;
  status: TransferStatus;
  textContent?: string;
  previewUrl?: string;
  downloadUrl?: string;
  errorMessage?: string;
  createdAt: number;
}

export interface RoomSession {
  roomCode: string;
  peerId: string;
  connectionStage: ConnectionStage;
}

export interface FileMetaMessage {
  type: "file-meta";
  transferId: string;
  name: string;
  size: number;
  mimeType: string;
  kind: Extract<TransferKind, "image" | "file">;
}

export interface TextMessage {
  type: "text";
  transferId: string;
  text: string;
  createdAt: number;
}

export interface FileCompleteMessage {
  type: "file-complete";
  transferId: string;
}

export interface TransferErrorMessage {
  type: "transfer-error";
  transferId: string;
  message: string;
}

export type DataChannelControlMessage =
  | TextMessage
  | FileMetaMessage
  | FileCompleteMessage
  | TransferErrorMessage;

export type SignalingClientMessage =
  | {
      type: "room:create";
      roomCode: string;
      peerId: string;
    }
  | {
      type: "room:join";
      roomCode: string;
      peerId: string;
    }
  | {
      type: "signal:offer";
      roomCode: string;
      fromPeerId: string;
      toPeerId: string;
      payload: RTCSessionDescriptionInit;
    }
  | {
      type: "signal:answer";
      roomCode: string;
      fromPeerId: string;
      toPeerId: string;
      payload: RTCSessionDescriptionInit;
    }
  | {
      type: "signal:ice-candidate";
      roomCode: string;
      fromPeerId: string;
      toPeerId: string;
      payload: RTCIceCandidateInit;
    };

export type SignalingServerMessage =
  | {
      type: "room:created";
      roomCode: string;
      peerId: string;
    }
  | {
      type: "room:joined";
      roomCode: string;
      peerId: string;
    }
  | {
      type: "peer:joined";
      roomCode: string;
      peerId: string;
    }
  | {
      type: "peer:left";
      roomCode: string;
      peerId: string;
    }
  | {
      type: "signal:offer";
      roomCode: string;
      fromPeerId: string;
      payload: RTCSessionDescriptionInit;
    }
  | {
      type: "signal:answer";
      roomCode: string;
      fromPeerId: string;
      payload: RTCSessionDescriptionInit;
    }
  | {
      type: "signal:ice-candidate";
      roomCode: string;
      fromPeerId: string;
      payload: RTCIceCandidateInit;
    }
  | {
      type: "room:error";
      roomCode?: string;
      message: string;
    };

export const STUN_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" }
];

function createUuidLikeId(): string {
  const webCrypto = globalThis.crypto;

  if (webCrypto && typeof webCrypto.randomUUID === "function") {
    return webCrypto.randomUUID();
  }

  if (webCrypto && typeof webCrypto.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    webCrypto.getRandomValues(bytes);

    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;

    const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  return `fallback-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function createRoomCode(length = 6): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";

  for (let index = 0; index < length; index += 1) {
    code += alphabet[Math.floor(Math.random() * alphabet.length)];
  }

  return code;
}

export function createPeerId(): string {
  return createUuidLikeId();
}

export function createTransferId(): string {
  return createUuidLikeId();
}

export function isImageMimeType(mimeType: string): boolean {
  return mimeType.startsWith("image/");
}

export function formatBytes(size: number): string {
  if (size < 1024) {
    return `${size} B`;
  }

  if (size < 1024 * 1024) {
    return `${(size / 1024).toFixed(1)} KB`;
  }

  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function clampProgress(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}
