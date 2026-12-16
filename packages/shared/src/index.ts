// 單檔上限。接收端會把整個檔案留在記憶體，所以不能無限放大；iPhone Safari 能否承受 100MB 需要實機驗證。
export const MAX_FILE_SIZE_BYTES = 100 * 1024 * 1024;
export const FILE_CHUNK_SIZE = 64 * 1024;
export const DATA_CHANNEL_LABEL = "airbridge-data";
export const BUFFERED_AMOUNT_LOW_THRESHOLD = 256 * 1024;
export const BUFFERED_AMOUNT_HIGH_WATER_MARK = 1024 * 1024;
export const ROOM_CODE_LENGTH = 6;
// 房間只有建立者、還沒配對成功時的有效期（短碼暴露窗口），配對後才改用較長的閒置時間。
export const ROOM_WAITING_TTL_MS = 5 * 60 * 1000;
export const ROOM_IDLE_TTL_MS = 15 * 60 * 1000;
// 建立者在這段時間內沒有回應加入請求，請求就自動取消。
export const JOIN_REQUEST_TIMEOUT_MS = 60 * 1000;
// 建立者累積拒絕這麼多次後，房間直接關閉，避免被反覆騷擾。
export const MAX_JOIN_REJECTIONS = 3;
export const MAX_SIGNALING_MESSAGE_CHARS = 64 * 1024;
// 傳送端送出 file-complete 後，等接收端回傳 file-ack 的最長時間；超過就視為對方沒收到。
export const FILE_ACK_TIMEOUT_MS = 30 * 1000;
// ICE 回報 disconnected（網路暫時中斷）後，等它自己恢復的最長時間；超過才視為連線失敗。
export const ICE_DISCONNECTED_GRACE_MS = 10 * 1000;
// QR Code 邀請碼：16 bytes（128 bits）亂數的 hex 字串。帶著正確邀請碼加入的裝置不用建立者按「允許」。
// 長度夠長，猜中的機率可以忽略；只放在 QR Code 裡，手動輸入房號或複製的連結都沒有。
export const INVITE_TOKEN_LENGTH = 32;

export type ConnectionStage =
  | "idle"
  | "signaling-connecting"
  | "signaling-ready"
  | "peer-waiting"
  | "webrtc-connecting"
  | "webrtc-connected"
  // 網路暫時中斷（ICE disconnected），正在寬限期內等待恢復；DataChannel 還開著，傳輸先暫停。
  | "webrtc-reconnecting"
  | "webrtc-failed";

export type TransferKind = "text" | "image" | "file";
// confirming：傳送端已經把整個檔案送出，正在等接收端回傳 file-ack 確認收到。
export type TransferStatus = "pending" | "sending" | "confirming" | "receiving" | "completed" | "failed";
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

// 接收端把檔案完整組好（大小也核對過）之後回傳，傳送端收到才標示完成。
export interface FileAckMessage {
  type: "file-ack";
  transferId: string;
}

export interface TransferErrorMessage {
  type: "transfer-error";
  transferId: string;
  message: string;
}

// 頁面要關閉時（pagehide）透過 DataChannel 通知對方「我要離開了」。
// 對 WebRTC 來說「對方關掉網頁」和「對方網路暫時中斷」看起來一樣，有這則訊息才能分辨：
// 收到就直接當作對方離開，不用等斷線寬限期。這則訊息不一定送得到，送不到時仍靠寬限期逾時處理。
export interface PeerLeavingMessage {
  type: "peer-leaving";
}

export type DataChannelControlMessage =
  | TextMessage
  | FileMetaMessage
  | FileCompleteMessage
  | FileAckMessage
  | TransferErrorMessage
  | PeerLeavingMessage;

export type RoomErrorCode =
  | "invalid-message"
  | "forbidden"
  | "room-not-found"
  | "room-exists"
  | "room-full"
  | "room-busy"
  | "room-closed"
  | "room-locked"
  | "room-expired"
  | "join-rejected"
  | "join-timeout"
  | "peer-not-found"
  // 連線或訊息太頻繁，被 signaling 的頻率限制擋下（ROADMAP P1-1）。
  | "rate-limited";

export type SignalingClientMessage =
  | {
      type: "room:create";
      roomCode: string;
      peerId: string;
      // QR Code 用的一次性邀請碼（見 INVITE_TOKEN_LENGTH）。
      inviteToken?: string;
    }
  | {
      type: "room:join";
      roomCode: string;
      peerId: string;
      // 掃 QR Code 進來時才會有；正確就直接加入，不正確或已用過就照一般流程等待確認。
      inviteToken?: string;
    }
  | {
      // 建立者換一組新的邀請碼（上一組被用掉之後，讓 QR Code 可以再用）。只接受建立者送出。
      type: "room:invite";
      roomCode: string;
      inviteToken: string;
    }
  | {
      type: "join:decision";
      roomCode: string;
      peerId: string;
      targetPeerId: string;
      approved: boolean;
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
      type: "join:pending";
      roomCode: string;
      peerId: string;
    }
  | {
      type: "join:request";
      roomCode: string;
      peerId: string;
    }
  | {
      type: "join:cancelled";
      roomCode: string;
      peerId: string;
    }
  | {
      type: "peer:joined";
      roomCode: string;
      peerId: string;
      // 對方是用 QR Code 邀請碼直接加入的（建立者沒有按「允許」），畫面用來顯示提示。
      viaInvite?: boolean;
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
      code: RoomErrorCode;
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

// 6 位純數字短碼。用 Web Crypto 取亂數，並用 rejection sampling 避免 `% 10` 造成的偏差。
export function createRoomCode(length = ROOM_CODE_LENGTH): string {
  const webCrypto = globalThis.crypto;

  if (!webCrypto || typeof webCrypto.getRandomValues !== "function") {
    throw new Error("目前環境不支援 Web Crypto，無法產生房間短碼。");
  }

  const limit = 256 - (256 % 10);
  const buffer = new Uint8Array(length * 2);
  let code = "";

  while (code.length < length) {
    webCrypto.getRandomValues(buffer);

    for (const value of buffer) {
      if (value < limit) {
        code += String(value % 10);

        if (code.length === length) {
          break;
        }
      }
    }
  }

  return code;
}

export function isValidRoomCode(code: string): boolean {
  return new RegExp(`^\\d{${ROOM_CODE_LENGTH}}$`).test(code);
}

// 只保留數字並截到固定長度，讓使用者貼上 "123 456"、"123-456" 都能用。
export function normalizeRoomCode(input: string): string {
  return input.replace(/\D/g, "").slice(0, ROOM_CODE_LENGTH);
}

// 顯示用：123456 -> "123 456"，比較好讀、好念。
export function formatRoomCode(code: string): string {
  return code.length > 3 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}

export function createPeerId(): string {
  return createUuidLikeId();
}

export function createTransferId(): string {
  return createUuidLikeId();
}

// 產生 QR Code 邀請碼：一定要用 Web Crypto 的安全亂數，不能用 Math.random()。
export function createInviteToken(): string {
  const webCrypto = globalThis.crypto;

  if (!webCrypto || typeof webCrypto.getRandomValues !== "function") {
    throw new Error("Web Crypto is not available");
  }

  const bytes = new Uint8Array(INVITE_TOKEN_LENGTH / 2);
  webCrypto.getRandomValues(bytes);
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}

export function isValidInviteToken(value: unknown): value is string {
  return typeof value === "string" && new RegExp(`^[0-9a-f]{${INVITE_TOKEN_LENGTH}}$`).test(value);
}

// 加入確認時，雙方畫面都顯示這個短代號，讓使用者核對是不是自己的另一台裝置。
export function shortPeerId(peerId: string): string {
  return peerId.replace(/-/g, "").slice(0, 6).toUpperCase();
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
