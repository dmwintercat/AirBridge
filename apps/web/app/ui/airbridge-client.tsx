"use client";

import {
  MAX_FILE_SIZE_BYTES,
  ROOM_CODE_LENGTH,
  createInviteToken,
  createPeerId,
  createRoomCode,
  formatBytes,
  isValidInviteToken,
  isValidRoomCode,
  normalizeRoomCode,
  shortPeerId,
  type ConnectionStage,
  type RoomErrorCode,
  type TransferItem
} from "@airbridge/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { SIGNALING_URL } from "../../lib/config";
import {
  LOCALES,
  LOCALE_STORAGE_KEY,
  detectLocale,
  isLocale,
  isMessageKey,
  translate,
  type Locale,
  type Message,
  type MessageKey,
  type MessageParams
} from "../../lib/i18n";
import { SignalingClient } from "../../lib/signaling-client";
import { AirBridgePeer } from "../../lib/webrtc/airbridge-peer";
import { RoomQrCode } from "./room-qr-code";

type RoomRole = "creator" | "joiner" | null;

// 這幾種狀態代表傳輸還沒結束：離開房間前要提醒，清除列表時也要保留。
const ACTIVE_TRANSFER_STATUSES: ReadonlySet<TransferItem["status"]> = new Set<TransferItem["status"]>([
  "pending",
  "sending",
  "confirming",
  "receiving"
]);

// 短碼剛好撞到使用中的房間時，自動換一組重試的次數上限。
const MAX_CREATE_ATTEMPTS = 5;

// 這幾種錯誤只代表「這次操作沒成功」，不代表房間已經不能用，所以不退出房間。
const NON_FATAL_ROOM_ERRORS: ReadonlySet<RoomErrorCode> = new Set<RoomErrorCode>([
  "invalid-message",
  "forbidden",
  "peer-not-found"
]);

// 大字顯示房號用：123456 -> "123 456"，分成兩半比較好念、好輸入。
function formatRoomCodeDisplay(roomCode: string): string {
  const half = Math.ceil(roomCode.length / 2);
  return `${roomCode.slice(0, half)} ${roomCode.slice(half)}`.trim();
}

// P2P 已經建立（包含網路暫時中斷、正在寬限期等待恢復）。這時 signaling 斷線或房間關閉都不影響傳輸。
// 手機斷網時 signaling 的 WebSocket 通常也會一起斷，寬限期內一定要把它當作「已連線」處理，
// 否則會被踢回初始畫面，網路恢復了也沒用。
function isPeerConnectionEstablished(stage: ConnectionStage): boolean {
  return stage === "webrtc-connected" || stage === "webrtc-reconnecting";
}

// 狀態燈的顏色：綠（可以用）、黃（等待 / 處理中）、紅（失敗）。
function stageTone(stage: ConnectionStage): "pending" | "ready" | "warning" | "failed" {
  switch (stage) {
    case "webrtc-connected":
      return "ready";
    case "webrtc-reconnecting":
      return "warning";
    case "webrtc-failed":
      return "failed";
    default:
      return "pending";
  }
}

// 從網址讀出 QR Code 的房號與邀請碼（例如 ?room=123456#invite=...）。
// # 後面的內容瀏覽器不會送給網站伺服器，所以邀請碼不會出現在 Vercel 的請求紀錄裡。
// 讀完就把 # 後面的部分從網址列拿掉：避免使用者複製網址列時把邀請碼一起傳出去，
// 重新整理也不會再用一次（邀請碼只能用一次）。
function takeInviteFromUrl(): { roomCode: string; inviteToken: string } | null {
  const inviteToken = new URLSearchParams(window.location.hash.slice(1)).get("invite");
  const roomCode = normalizeRoomCode(new URLSearchParams(window.location.search).get("room") ?? "");

  if (window.location.hash) {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }

  return inviteToken && isValidInviteToken(inviteToken) && isValidRoomCode(roomCode) ? { roomCode, inviteToken } : null;
}

function msg(key: MessageKey, params?: MessageParams): Message {
  return { key, params };
}

export function AirBridgeClient() {
  // 這一段 useState 是整個頁面的「畫面狀態」。
  // 可以把它想成：畫面上有哪些資訊會變，就各自存一份 state。
  // peerId 是隨機產生的，不能在第一次 render 就產生：伺服器預先渲染和瀏覽器各產生一次，
  // 兩邊的文字對不上就會出現 hydration mismatch。所以先用空字串，等到了瀏覽器再在 useEffect 裡產生。
  const [peerId, setPeerId] = useState("");
  // 介面語言：要讀瀏覽器設定與 localStorage，同樣只能在瀏覽器端決定；決定之前先不顯示文字，避免閃一下別的語言。
  const [locale, setLocale] = useState<Locale | null>(null);
  const [roomCode, setRoomCode] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [connectionStage, setConnectionStage] = useState<ConnectionStage>("idle");
  // 狀態說明與錯誤都只存「文案代碼 + 參數」，顯示時才翻譯；切換語言時畫面上的訊息也會跟著換。
  const [notice, setNotice] = useState<Message | null>(null);
  const [error, setError] = useState<Message | null>(null);
  const [textMessage, setTextMessage] = useState("");
  const [transferItems, setTransferItems] = useState<TransferItem[]>([]);
  const [isDropActive, setIsDropActive] = useState(false);
  const [roomRole, setRoomRole] = useState<RoomRole>(null);
  // 建立者端：正在等待自己按「允許 / 拒絕」的那台裝置。
  const [joinRequestPeerId, setJoinRequestPeerId] = useState<string | null>(null);
  // 建立者端：目前 QR Code 裡的一次性邀請碼。掃碼的人帶著它加入就不用按「允許」。
  // 只放進 QR Code，不放進可以複製的分享連結（連結可能被轉傳，所以還是要確認）。
  const [inviteToken, setInviteToken] = useState("");
  // 剛按下「複製」的文字訊息，用來短暫顯示「已複製」。
  const [copiedItemId, setCopiedItemId] = useState<string | null>(null);
  // 網址帶 ?debug 時才在頁尾顯示技術資訊（Peer ID、signaling 網址），一般使用者看不到。
  const [showDebug, setShowDebug] = useState(false);

  const signalingRef = useRef<SignalingClient | null>(null);
  const peerRef = useRef<AirBridgePeer | null>(null);
  const roomCodeRef = useRef("");
  const roomRoleRef = useRef<RoomRole>(null);
  const stageRef = useRef<ConnectionStage>("idle");
  const createAttemptsRef = useRef(0);
  // 分享連結的文字框：自動複製失敗時，把連結選起來讓使用者手動複製。
  const shareLinkInputRef = useRef<HTMLInputElement | null>(null);
  // 建立者端：對方已經離開 signaling（收到 peer:left），但 P2P 連線還在。
  // 手機斷網時 WebSocket 會先斷，P2P 可能在寬限期內恢復，所以先不拆連線；等 P2P 也失敗了才當作對方真的離開。
  const remotePeerLeftRef = useRef(false);
  // 加入者端：從 QR Code 網址讀到的房號與邀請碼。signaling 準備好後自動加入，加入成功或離開房間就清掉。
  const scannedInviteRef = useRef<{ roomCode: string; inviteToken: string } | null>(null);

  // 當房號存在時，組出一個可分享的網址給另一台裝置加入。
  const shareLink = useMemo(() => {
    if (!roomCode || typeof window === "undefined") {
      return "";
    }

    const url = new URL(window.location.href);
    url.searchParams.set("room", roomCode);
    // 除錯用的參數不要跟著分享出去。
    url.searchParams.delete("debug");
    return url.toString();
  }, [roomCode]);

  useEffect(() => {
    setPeerId(createPeerId());

    // 語言：先看使用者之前選過的（localStorage），沒有就依瀏覽器語言判斷。
    let saved: string | null = null;

    try {
      saved = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    } catch {
      // 隱私模式等情況可能無法使用 localStorage，直接改用瀏覽器語言。
    }

    setLocale(isLocale(saved) ? saved : detectLocale(navigator.languages ?? [navigator.language]));
  }, []);

  useEffect(() => {
    // <html lang> 要跟著語言變：瀏覽器靠它選擇中文 / 日文字形，螢幕閱讀器也靠它決定發音。
    if (locale) {
      document.documentElement.lang = locale;
    }
  }, [locale]);

  useEffect(() => {
    stageRef.current = connectionStage;
  }, [connectionStage]);

  useEffect(() => {
    // 頁面第一次開啟時，如果網址裡已經帶 room 參數，就先幫使用者填入加入短碼。
    const roomFromUrl = new URLSearchParams(window.location.search).get("room");

    if (roomFromUrl) {
      setJoinCode(normalizeRoomCode(roomFromUrl));
    }

    setShowDebug(new URLSearchParams(window.location.search).has("debug"));

    // 從 QR Code 打開的頁面：先記下邀請碼，等 signaling 準備好再自動加入（見下方的 useEffect）。
    scannedInviteRef.current = takeInviteFromUrl();
  }, []);

  // 下面這幾個函式只用到 ref 和 setState，所以即使被下方 useEffect 的回呼
  // 捕捉到第一次 render 的版本，行為也一樣。
  const syncRoomCode = (nextRoomCode: string) => {
    roomCodeRef.current = nextRoomCode;
    setRoomCode(nextRoomCode);
    peerRef.current?.setRoomCode(nextRoomCode);
  };

  const setRole = (nextRole: RoomRole) => {
    roomRoleRef.current = nextRole;
    setRoomRole(nextRole);
  };

  const startCreateRoom = () => {
    const signaling = signalingRef.current;

    if (!signaling) {
      return;
    }

    const code = createRoomCode();
    const token = createInviteToken();

    setRole("creator");
    syncRoomCode(code);
    setInviteToken(token);
    peerRef.current?.resetPeerState();
    setJoinRequestPeerId(null);
    setConnectionStage("signaling-connecting");
    setNotice(msg("notice.creating"));
    setError(null);
    signaling.joinRoom(code, "room:create", token);
  };

  // 加入房間：手動輸入房號（沒有邀請碼，要等建立者確認），或掃 QR Code（有邀請碼，直接加入）。
  const startJoinRoom = (code: string, token?: string) => {
    const signaling = signalingRef.current;

    if (!signaling) {
      return;
    }

    setRole("joiner");
    syncRoomCode(code);
    peerRef.current?.resetPeerState();
    setJoinRequestPeerId(null);
    setConnectionStage("signaling-connecting");
    setNotice(msg(token ? "notice.joiningViaQr" : "notice.joining"));
    setError(null);
    signaling.joinRoom(code, "room:join", token);
  };

  // 回到「尚未加入房間」的狀態。keepExistingError 用在 signaling 斷線時，
  // 避免把比較具體的錯誤訊息（例如連不上 Worker）蓋掉。
  const leaveRoom = (reason: Message | null, keepExistingError = false) => {
    remotePeerLeftRef.current = false;
    scannedInviteRef.current = null;
    setInviteToken("");
    signalingRef.current?.dispose();
    peerRef.current?.resetPeerState();
    syncRoomCode("");
    setRole(null);
    setJoinRequestPeerId(null);
    setConnectionStage("idle");
    setNotice(null);
    setError((current) => (keepExistingError && current ? current : reason));
  };

  const handleRoomError = (code: RoomErrorCode) => {
    const text = msg(`roomError.${code}`);

    // 短碼剛好撞到使用中的房間：自動換一組再試。
    if (
      code === "room-exists" &&
      roomRoleRef.current === "creator" &&
      createAttemptsRef.current < MAX_CREATE_ATTEMPTS
    ) {
      createAttemptsRef.current += 1;
      startCreateRoom();
      return;
    }

    // P2P 一旦連上就不再需要 signaling；房間逾時或建立者的 signaling 斷線只是 signaling 被關掉，
    // 不該中斷傳輸。之後 P2P 也斷掉時，onConnectionStageChange 會發現 signaling 已經不在而離開房間。
    if ((code === "room-expired" || code === "room-closed") && isPeerConnectionEstablished(stageRef.current)) {
      setNotice(msg(code === "room-closed" ? "notice.roomClosedOk" : "notice.roomExpiredOk"));
      return;
    }

    if (NON_FATAL_ROOM_ERRORS.has(code)) {
      setError(text);
      return;
    }

    leaveRoom(text);
  };

  // WebRTC 協商（offer / answer / ICE）失敗時，讓畫面進入失敗狀態，而不是一直停在「建立中」。
  const handleNegotiationError = (cause: unknown) => {
    const detail = cause instanceof Error ? cause.message : String(cause);
    setConnectionStage("webrtc-failed");
    setNotice(msg("peer.failed"));
    setError(msg("error.negotiation", { detail }));
  };

  useEffect(() => {
    // 這裡是整個頁面和「signaling + WebRTC」接起來的核心初始化區。
    // 頁面載入後，會建立 SignalingClient 與 AirBridgePeer，並開始連線。
    // peerId 要等瀏覽器端產生後才有值，在那之前先不建立。
    if (!peerId) {
      return;
    }

    const showError = (key: MessageKey, params?: MessageParams) => setError(msg(key, params));

    const signaling = new SignalingClient({
      signalingUrl: SIGNALING_URL,
      peerId,
      onOpen: () => {
        setConnectionStage((current) => (current === "signaling-connecting" ? "signaling-ready" : current));
        setError(null);
      },
      onClose: () => {
        if (!roomCodeRef.current) {
          return;
        }

        // P2P 已經連上時，signaling 斷線不影響傳輸；還沒連上時則是走不下去了。
        if (isPeerConnectionEstablished(stageRef.current)) {
          setNotice(msg("notice.signalingLostOk"));
          return;
        }

        leaveRoom(msg("error.signalingLost"), true);
      },
      onError: showError,
      onMessage: async (message) => {
        const peer = peerRef.current;

        if (!peer) {
          return;
        }

        if (message.type === "room:created") {
          createAttemptsRef.current = 0;
          setRole("creator");
          setNotice(msg("notice.created"));
          setConnectionStage("peer-waiting");
          return;
        }

        if (message.type === "join:pending") {
          setNotice(msg("notice.joinPending"));
          setConnectionStage("peer-waiting");
          return;
        }

        if (message.type === "join:request") {
          setJoinRequestPeerId(message.peerId);
          setNotice(msg("notice.joinRequest"));
          return;
        }

        if (message.type === "join:cancelled") {
          setJoinRequestPeerId((current) => (current === message.peerId ? null : current));
          setNotice(msg("notice.joinCancelled"));
          return;
        }

        if (message.type === "room:joined") {
          scannedInviteRef.current = null;
          setRole("joiner");
          setNotice(msg("notice.joined"));
          setConnectionStage("peer-waiting");
          return;
        }

        if (message.type === "peer:joined") {
          setNotice(
            msg(message.viaInvite ? "notice.peerJoinedViaQr" : "notice.peerJoined", {
              device: shortPeerId(message.peerId)
            })
          );

          // 邀請碼已經被用掉了：換一組新的，對方離開後 QR Code 還能再掃一次直接加入。
          if (message.viaInvite && roomRoleRef.current === "creator") {
            const nextToken = createInviteToken();
            setInviteToken(nextToken);
            signaling.send({ type: "room:invite", roomCode: roomCodeRef.current, inviteToken: nextToken });
          }

          // 為了避免雙方同時送 offer，只有建立房間的一方主動發起配對。
          if (roomRoleRef.current === "creator") {
            remotePeerLeftRef.current = false;
            setConnectionStage("webrtc-connecting");

            try {
              await peer.handlePeerJoined(message.peerId);
            } catch (cause) {
              handleNegotiationError(cause);
            }
          }
          return;
        }

        if (message.type === "peer:left") {
          // 對方的 signaling 斷了，但 P2P 還在：可能只是手機網路暫時中斷，先保留連線。
          // 對方真的關掉網頁時 DataChannel 很快也會關閉，到時 onConnectionStageChange 會接手處理。
          // stageRef 要等下一次 render 才會更新，所以同時確認連線物件還在：
          // 對方剛透過 peer-leaving 說要離開時，連線已經被丟掉，這時就照「對方離開」處理。
          if (isPeerConnectionEstablished(stageRef.current) && peer.hasActiveConnection()) {
            remotePeerLeftRef.current = true;
            setNotice(msg("notice.peerSignalingLost"));
            return;
          }

          handleRemotePeerGone();
          return;
        }

        if (message.type === "signal:offer") {
          setNotice(msg("notice.connecting"));
          setConnectionStage("webrtc-connecting");

          try {
            await peer.handleOffer(message.fromPeerId, message.payload);
          } catch (cause) {
            handleNegotiationError(cause);
          }
          return;
        }

        if (message.type === "signal:answer") {
          try {
            await peer.handleAnswer(message.fromPeerId, message.payload);
          } catch (cause) {
            handleNegotiationError(cause);
          }
          return;
        }

        if (message.type === "signal:ice-candidate") {
          try {
            await peer.handleRemoteIceCandidate(message.fromPeerId, message.payload);
          } catch (cause) {
            // 單一 candidate 加不進去不一定代表配對失敗（可能還有其他可用的路徑），
            // 所以只顯示錯誤，不直接把狀態設為失敗；真的連不上時 ICE 會回報 failed。
            showError("error.iceCandidate", { detail: cause instanceof Error ? cause.message : String(cause) });
          }
          return;
        }

        if (message.type === "room:error") {
          handleRoomError(message.code);
        }
      }
    });

    const peer = new AirBridgePeer({
      peerId,
      onSignal: (signal) => {
        signaling.send(signal);
      },
      onConnectionStageChange: (stage, messageKey) => {
        // P2P 斷了，而且 signaling 也已經不在（房間逾時或建立者已離開）：
        // 這個房間已經無法重新配對，直接回到初始畫面，請使用者重新建立或加入。
        if (stage === "webrtc-failed" && roomCodeRef.current && !signaling.isOpen()) {
          leaveRoom(msg("error.p2pEndedRoomClosed"));
          return;
        }

        // 對方之前已經離開 signaling，現在 P2P 也斷了：確定對方離開，回到等待加入的狀態。
        if (stage === "webrtc-failed" && remotePeerLeftRef.current) {
          handleRemotePeerGone();
          return;
        }

        setConnectionStage(stage);
        setNotice(msg(messageKey));
      },
      onTransferItemsChange: setTransferItems,
      onError: showError,
      onRemotePeerLeaving: () => {
        // 建立者：加入者關掉網頁，回到等待加入的狀態，讓別的裝置可以加入。
        // 加入者：建立者關掉網頁後房間也會被 signaling 關閉，直接回到初始畫面。
        if (roomRoleRef.current === "creator") {
          handleRemotePeerGone();
          return;
        }

        peer.markAllPendingAsFailed("transfer.peerOffline");
        leaveRoom(msg("error.creatorLeft"));
      }
    });

    // 頁面關閉（或在手機上被切到背景後丟棄）時，盡量通知對方我們要離開了。
    const handlePageHide = () => {
      peer.notifyLeaving();
    };
    window.addEventListener("pagehide", handlePageHide);

    // 已經開著這個頁面時再掃一次 QR Code，瀏覽器可能只改 # 後面的部分而不重新載入頁面。
    // 這時頁面不會重新初始化，所以另外監聽 hashchange；已經在房間裡就不理會。
    const handleHashChange = () => {
      const invite = takeInviteFromUrl();

      if (invite && !roomCodeRef.current) {
        setJoinCode(invite.roomCode);
        startJoinRoom(invite.roomCode, invite.inviteToken);
      }
    };
    window.addEventListener("hashchange", handleHashChange);

    // 確定對方已經離開：舊的 RTCPeerConnection 與 DataChannel 都不能再用了，整條連線丟掉。
    // 下一台裝置加入時會從一條全新的連線開始配對。
    function handleRemotePeerGone() {
      remotePeerLeftRef.current = false;
      peer.markAllPendingAsFailed("transfer.peerOffline");
      peer.resetPeerState();
      setConnectionStage("peer-waiting");
      setNotice(msg(roomRoleRef.current === "creator" ? "notice.peerLeftCreator" : "notice.peerLeft"));
    }

    signalingRef.current = signaling;
    peerRef.current = peer;

    // 從 QR Code 打開的頁面：signaling 一準備好就自動加入，不用再按「加入」。
    const scannedInvite = scannedInviteRef.current;

    if (scannedInvite) {
      startJoinRoom(scannedInvite.roomCode, scannedInvite.inviteToken);
    }

    return () => {
      window.removeEventListener("pagehide", handlePageHide);
      window.removeEventListener("hashchange", handleHashChange);
      peer.dispose();
      signaling.dispose();
    };
    // 這個 effect 只能在 peerId 產生時執行一次：重新執行會關掉 signaling 與 P2P 連線。
    // 裡面用到的 leaveRoom、handleRoomError 只操作 ref 和 setState（見上方註解），捕捉到第一次的版本也沒問題，
    // 所以刻意不把它們列進相依陣列。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peerId]);

  // 語言決定之前不顯示任何文字（只有一瞬間），避免先閃出另一種語言。
  if (!locale) {
    return <div className="app" />;
  }

  const t = (key: MessageKey, params?: MessageParams) => translate(locale, key, params);
  const tm = (message: Message) => t(message.key, message.params);

  const handleChangeLocale = (next: Locale) => {
    setLocale(next);

    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // 無法儲存也沒關係，這次瀏覽仍然會用選的語言。
    }
  };

  const handleCreateRoom = () => {
    // 使用者按下「建立房間」按鈕後的處理流程。
    createAttemptsRef.current = 0;
    startCreateRoom();
  };

  const handleJoinRoom = (event: React.FormEvent<HTMLFormElement>) => {
    // 使用者按下「加入」後的處理流程。用 form 送出，手機鍵盤按「前往」也能加入。
    event.preventDefault();
    const normalizedCode = normalizeRoomCode(joinCode);

    if (!isValidRoomCode(normalizedCode)) {
      setError(msg("error.invalidCode"));
      return;
    }

    startJoinRoom(normalizedCode);
  };

  const handleJoinDecision = (approved: boolean) => {
    const signaling = signalingRef.current;

    if (!joinRequestPeerId || !signaling) {
      return;
    }

    signaling.send({
      type: "join:decision",
      roomCode: roomCodeRef.current,
      peerId,
      targetPeerId: joinRequestPeerId,
      approved
    });
    setJoinRequestPeerId(null);
    setNotice(msg(approved ? "notice.allowed" : "notice.declined"));
  };

  const handleCopyLink = async () => {
    // 把目前房間的分享連結複製到剪貼簿。
    if (!shareLink) {
      return;
    }

    try {
      // 非 HTTPS 頁面、瀏覽器不允許，或使用者拒絕權限時，navigator.clipboard 可能不存在或丟出錯誤。
      if (!navigator.clipboard) {
        throw new Error("clipboard unavailable");
      }

      await navigator.clipboard.writeText(shareLink);
      setNotice(msg("notice.linkCopied"));
    } catch {
      // 自動複製失敗：把連結選起來，使用者可以直接按複製（手機長按、電腦 Ctrl/Cmd + C）。
      const input = shareLinkInputRef.current;
      input?.focus();
      input?.select();
      setNotice(msg("notice.copyManual"));
    }
  };

  const handleCopyText = async (item: TransferItem) => {
    // 複製收到（或送出）的文字訊息。失敗時就不顯示「已複製」，使用者仍可手動選取文字。
    try {
      await navigator.clipboard.writeText(item.textContent ?? "");
      setCopiedItemId(item.id);
      window.setTimeout(() => setCopiedItemId((current) => (current === item.id ? null : current)), 1500);
    } catch {
      setCopiedItemId(null);
    }
  };

  const handleLeaveRoom = () => {
    // 主動離開房間：先透過 DataChannel 通知對方，再關閉 P2P 與 signaling，回到初始畫面。
    const hasActiveTransfer = transferItems.some((item) => ACTIVE_TRANSFER_STATUSES.has(item.status));

    if (hasActiveTransfer && !window.confirm(t("room.leaveConfirm"))) {
      return;
    }

    peerRef.current?.notifyLeaving();
    leaveRoom(null);
    setNotice(msg("notice.left"));
  };

  const handleClearHistory = () => {
    // 清除已結束（完成或失敗）的傳輸紀錄，並釋放收到的檔案佔用的記憶體；進行中的傳輸保留。
    const finishedIds = transferItems
      .filter((item) => !ACTIVE_TRANSFER_STATUSES.has(item.status))
      .map((item) => item.id);

    peerRef.current?.releaseTransfers(finishedIds);
    setTransferItems((items) => items.filter((item) => ACTIVE_TRANSFER_STATUSES.has(item.status)));
  };

  const handleSendText = async (event: React.FormEvent<HTMLFormElement>) => {
    // 把文字訊息交給 WebRTC peer 傳送。
    event.preventDefault();
    const peer = peerRef.current;

    if (!peer || !textMessage.trim()) {
      return;
    }

    await peer.sendText(textMessage.trim());
    setTextMessage("");
  };

  // 檔案選擇器的 onChange：先把選到的檔案複製出來，再清空 input。
  // 不清空的話，下次選「同一個檔案」時瀏覽器認為值沒變，不會觸發 change，看起來就像按了沒反應。
  // 注意 files 會跟著 value 一起被清掉，所以一定要先 Array.from 複製。
  const handleFileInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    void handleFileInput(files);
  };

  const handleFileInput = async (files: FileList | File[] | null) => {
    // 處理檔案選擇器或拖放進來的檔案。
    if (!files?.length) {
      return;
    }

    const peer = peerRef.current;

    if (!peer) {
      return;
    }

    for (const file of Array.from(files)) {
      if (file.size > MAX_FILE_SIZE_BYTES) {
        setError(msg("error.fileTooLarge", { name: file.name }));
        continue;
      }

      await peer.sendFile(file);
    }
  };

  const handleDrop = async (event: React.DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setIsDropActive(false);
    await handleFileInput(event.dataTransfer.files);
  };

  const canSend = connectionStage === "webrtc-connected";
  const isEstablished = isPeerConnectionEstablished(connectionStage);
  const isSignalingUsable = connectionStage !== "signaling-connecting";
  const normalizedJoinCode = normalizeRoomCode(joinCode);
  // peerId 還沒在瀏覽器端產生前（頁面剛載入的一瞬間），先不允許建立或加入。
  const canCreateRoom = Boolean(peerId) && isSignalingUsable;
  const canJoinRoom = canCreateRoom && isValidRoomCode(normalizedJoinCode);
  const hasFinishedTransfers = transferItems.some((item) => !ACTIVE_TRANSFER_STATUSES.has(item.status));
  const showSharePanel = roomRole === "creator" && !isEstablished && !joinRequestPeerId && connectionStage !== "webrtc-failed";
  const showJoinerWaiting = roomRole === "joiner" && !isEstablished && connectionStage !== "webrtc-failed";

  const errorText = (item: TransferItem) =>
    item.errorMessage ? t(isMessageKey(item.errorMessage) ? item.errorMessage : "transfer.failedGeneric") : "";

  return (
    <div className="app">
      {/* 頂部列：品牌名稱與語言切換 */}
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          AirBridge
        </div>
        <div className="lang-switch" role="group" aria-label={t("lang.label")}>
          {LOCALES.map((option) => (
            <button
              key={option.code}
              type="button"
              lang={option.code}
              className={option.code === locale ? "is-active" : ""}
              aria-pressed={option.code === locale}
              onClick={() => handleChangeLocale(option.code)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </header>

      <main className="main">
        {!roomCode ? (
          // 首頁：還沒進入房間。一個主要按鈕「建立房間」，下方是輸入房號加入。
          <section className="home">
            <h1>{t("app.tagline")}</h1>
            <p className="lead">{t("app.subtitle")}</p>

            <div className="card">
              <button className="btn btn-primary btn-lg btn-block" type="button" onClick={handleCreateRoom} disabled={!canCreateRoom}>
                {t("home.create")}
              </button>
              <p className="hint center">{t("home.createHint")}</p>

              <div className="divider">
                <span>{t("home.or")}</span>
              </div>

              <form className="join-form" onSubmit={handleJoinRoom}>
                <label className="sr-only" htmlFor="join-code">
                  {t("home.codeLabel")}
                </label>
                <input
                  id="join-code"
                  className="code-input"
                  value={joinCode}
                  onChange={(event) => setJoinCode(normalizeRoomCode(event.target.value))}
                  placeholder={"0".repeat(ROOM_CODE_LENGTH)}
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  maxLength={ROOM_CODE_LENGTH}
                />
                <button className="btn btn-secondary" type="submit" disabled={!canJoinRoom}>
                  {t("home.join")}
                </button>
              </form>
            </div>

            {notice ? <p className="notice center">{tm(notice)}</p> : null}
            {error ? (
              <p className="alert" role="alert">
                {tm(error)}
              </p>
            ) : null}
          </section>
        ) : (
          // 房間畫面：狀態列、依情況顯示分享 / 確認加入 / 等待 / 失敗 / 傳送區。
          <section className="room">
            <div className="status-bar">
              <span className={`status-pill tone-${stageTone(connectionStage)}`}>
                <span className="status-dot" aria-hidden="true" />
                {t(`stage.${connectionStage}`)}
              </span>
              <button className="btn btn-text" type="button" onClick={handleLeaveRoom}>
                {t("room.leave")}
              </button>
            </div>

            {notice ? (
              <p className="notice" aria-live="polite">
                {tm(notice)}
              </p>
            ) : null}
            {error ? (
              <p className="alert" role="alert">
                {tm(error)}
              </p>
            ) : null}

            {/* 建立者等待對方加入：房號、QR Code（手機相機掃描就能打開分享連結）、可複製的連結。連上之後就收起來。 */}
            {showSharePanel ? (
              <div className="card share">
                <span className="label">{t("room.code")}</span>
                <strong className="room-code">{formatRoomCodeDisplay(roomCode)}</strong>
                {shareLink ? (
                  <RoomQrCode
                    value={inviteToken ? `${shareLink}#invite=${inviteToken}` : shareLink}
                    label={t("room.qrLabel")}
                  />
                ) : null}
                <p className="hint center">{t("room.share")}</p>
                <div className="link-row">
                  <input
                    ref={shareLinkInputRef}
                    className="link-input"
                    type="text"
                    readOnly
                    value={shareLink}
                    aria-label={t("room.linkLabel")}
                    onFocus={(event) => event.target.select()}
                  />
                  <button className="btn btn-secondary" type="button" onClick={handleCopyLink}>
                    {t("room.copyLink")}
                  </button>
                </div>
              </div>
            ) : null}

            {/* 建立者：有裝置想加入，核對裝置代號後決定允許或拒絕。 */}
            {joinRequestPeerId ? (
              <div className="card request">
                <span className="label">{t("request.title")}</span>
                <strong className="device-code">{shortPeerId(joinRequestPeerId)}</strong>
                <p className="hint center">{t("request.check")}</p>
                <div className="button-pair">
                  <button className="btn btn-secondary" type="button" onClick={() => handleJoinDecision(false)}>
                    {t("request.decline")}
                  </button>
                  <button className="btn btn-primary" type="button" onClick={() => handleJoinDecision(true)}>
                    {t("request.allow")}
                  </button>
                </div>
              </div>
            ) : null}

            {/* 加入者：等待建立者允許，顯示自己的裝置代號給對方核對。 */}
            {showJoinerWaiting ? (
              <div className="card request">
                <span className="label">{t("room.yourDevice")}</span>
                <strong className="device-code">{peerId ? shortPeerId(peerId) : "…"}</strong>
                <span className="spinner" aria-hidden="true" />
              </div>
            ) : null}

            {/* 連線失敗：說明可能原因，提供重新開始。 */}
            {connectionStage === "webrtc-failed" ? (
              <div className="card failed">
                <p>{t("failed.hint")}</p>
                <button className="btn btn-primary btn-block" type="button" onClick={handleLeaveRoom}>
                  {t("failed.retry")}
                </button>
              </div>
            ) : null}

            {/* 已連線（包含網路不穩的寬限期）：傳送區。寬限期內不能送新的東西。 */}
            {isEstablished ? (
              <div className="send">
                <label
                  className={`dropzone ${isDropActive ? "is-active" : ""} ${canSend ? "" : "is-disabled"}`}
                  onDragOver={(event) => {
                    if (!canSend) {
                      return;
                    }

                    event.preventDefault();
                    setIsDropActive(true);
                  }}
                  onDragLeave={() => setIsDropActive(false)}
                  onDrop={(event) => {
                    if (!canSend) {
                      return;
                    }

                    void handleDrop(event);
                  }}
                >
                  <input className="sr-only" type="file" multiple disabled={!canSend} onChange={handleFileInputChange} />
                  <svg className="dropzone-icon" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M12 16V4m0 0-4.5 4.5M12 4l4.5 4.5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
                  </svg>
                  <strong className="dropzone-title">{t("send.dropTitle")}</strong>
                  <span className="btn btn-primary">{t("send.choose")}</span>
                  <span className="hint">{t("send.dropHint")}</span>
                </label>

                <form className="composer" onSubmit={handleSendText}>
                  <label className="sr-only" htmlFor="text-message">
                    {t("send.textLabel")}
                  </label>
                  <textarea
                    id="text-message"
                    rows={1}
                    placeholder={t("send.textPlaceholder")}
                    value={textMessage}
                    onChange={(event) => setTextMessage(event.target.value)}
                    disabled={!canSend}
                  />
                  <button className="btn btn-primary" type="submit" disabled={!canSend || !textMessage.trim()}>
                    {t("send.textSend")}
                  </button>
                </form>

                <p className="device-line">
                  {t("room.yourDevice")} <strong>{shortPeerId(peerId)}</strong>
                </p>
              </div>
            ) : null}

            {/* 傳輸紀錄：每一筆文字 / 圖片 / 檔案的進度與結果。 */}
            {transferItems.length > 0 || isEstablished ? (
              <div className="transfers">
                <div className="transfers-head">
                  <h2>{t("transfers.title")}</h2>
                  {hasFinishedTransfers ? (
                    <button className="btn btn-text" type="button" onClick={handleClearHistory}>
                      {t("transfers.clear")}
                    </button>
                  ) : null}
                </div>

                {transferItems.length === 0 ? <p className="hint">{t("transfers.empty")}</p> : null}

                <ul className="transfer-list">
                  {transferItems.map((item) => {
                    const isActive = ACTIVE_TRANSFER_STATUSES.has(item.status);

                    return (
                      <li className={`transfer status-${item.status}`} key={item.id}>
                        <span className={`transfer-icon dir-${item.direction}`} aria-hidden="true">
                          <svg viewBox="0 0 24 24">
                            <path d={item.direction === "send" ? "M12 19V5m0 0-6 6m6-6 6 6" : "M12 5v14m0 0-6-6m6 6 6-6"} />
                          </svg>
                        </span>

                        <div className="transfer-body">
                          <div className="transfer-top">
                            <span className="transfer-name">{item.kind === "text" ? t("transfer.text") : item.name}</span>
                            {item.kind !== "text" ? <span className="transfer-size">{formatBytes(item.size)}</span> : null}
                          </div>

                          {item.textContent ? <p className="transfer-text">{item.textContent}</p> : null}

                          {item.previewUrl ? (
                            // 預覽的是收到的檔案（blob: 網址），next/image 的圖片最佳化無法處理，所以直接用 <img>。
                            // eslint-disable-next-line @next/next/no-img-element
                            <img className="transfer-preview" src={item.previewUrl} alt={item.name} />
                          ) : null}

                          {isActive ? (
                            <div className="progress" role="progressbar" aria-valuenow={item.progress} aria-valuemin={0} aria-valuemax={100}>
                              <div className="progress-value" style={{ width: `${item.progress}%` }} />
                            </div>
                          ) : null}

                          <div className="transfer-meta">
                            {t(item.direction === "send" ? "transfer.sent" : "transfer.received")} ·{" "}
                            {t(`transfer.status.${item.status}`)}
                            {isActive ? ` · ${item.progress}%` : ""}
                          </div>

                          {item.status === "failed" || item.errorMessage ? (
                            <div className="transfer-error">{errorText(item)}</div>
                          ) : null}
                        </div>

                        <div className="transfer-actions">
                          {item.downloadUrl ? (
                            <a className="btn btn-secondary btn-sm" href={item.downloadUrl} download={item.name}>
                              {t("transfer.download")}
                            </a>
                          ) : null}
                          {item.kind === "text" && item.textContent ? (
                            <button className="btn btn-secondary btn-sm" type="button" onClick={() => void handleCopyText(item)}>
                              {copiedItemId === item.id ? t("transfer.copied") : t("transfer.copy")}
                            </button>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
          </section>
        )}
      </main>

      {/* 頁尾：隱私與安全說明（ROADMAP P1-11）。內容要和實際行為一致，不誇大。 */}
      <footer className="footer">
        <details className="privacy">
          <summary>{t("privacy.title")}</summary>
          <ul className="privacy-list">
            <li>{t("privacy.direct")}</li>
            <li>{t("privacy.servers")}</li>
            <li>{t("privacy.qr")}</li>
            <li>{t("privacy.deviceCode")}</li>
            <li>{t("privacy.noRelay")}</li>
          </ul>
        </details>
        {/* 技術資訊只在網址帶 ?debug 時顯示，排查連線問題用。 */}
        {showDebug ? (
          <div className="debug-info">
            <strong>{t("debug.title")}</strong>
            <p>Peer ID: {peerId}</p>
            <p>Signaling: {SIGNALING_URL}</p>
          </div>
        ) : null}
      </footer>
    </div>
  );
}
