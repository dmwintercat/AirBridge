"use client";

import {
  MAX_FILE_SIZE_BYTES,
  ROOM_CODE_LENGTH,
  createPeerId,
  createRoomCode,
  formatBytes,
  isValidRoomCode,
  normalizeRoomCode,
  shortPeerId,
  type ConnectionStage,
  type RoomErrorCode,
  type TransferItem
} from "@airbridge/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { ROOM_ERROR_COPY, SIGNALING_URL, STAGE_COPY } from "../../lib/config";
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

// 大字顯示房號用：123456 -> "1 2 3 4 5 6"，搭配 .room-code-display 的字距。
function formatRoomCodeDisplay(roomCode: string): string {
  return roomCode ? roomCode.split("").join(" ") : "";
}

// P2P 已經建立（包含網路暫時中斷、正在寬限期等待恢復）。這時 signaling 斷線或房間關閉都不影響傳輸。
// 手機斷網時 signaling 的 WebSocket 通常也會一起斷，寬限期內一定要把它當作「已連線」處理，
// 否則會被踢回初始畫面，網路恢復了也沒用。
function isPeerConnectionEstablished(stage: ConnectionStage): boolean {
  return stage === "webrtc-connected" || stage === "webrtc-reconnecting";
}

function stageTone(stage: ConnectionStage): "pending" | "ready" | "failed" {
  switch (stage) {
    case "signaling-ready":
    case "webrtc-connected":
      return "ready";
    case "webrtc-failed":
      return "failed";
    default:
      return "pending";
  }
}

export function AirBridgeClient() {
  // 這一段 useState 是整個頁面的「畫面狀態」。
  // 可以把它想成：畫面上有哪些資訊會變，就各自存一份 state。
  // peerId 是隨機產生的，不能在第一次 render 就產生：伺服器預先渲染和瀏覽器各產生一次，
  // 兩邊的文字對不上就會出現 hydration mismatch。所以先用空字串，等到了瀏覽器再在 useEffect 裡產生。
  const [peerId, setPeerId] = useState("");
  const [roomCode, setRoomCode] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [connectionStage, setConnectionStage] = useState<ConnectionStage>("idle");
  const [statusMessage, setStatusMessage] = useState("尚未建立或加入房間。");
  const [errorMessage, setErrorMessage] = useState("");
  const [textMessage, setTextMessage] = useState("");
  const [transferItems, setTransferItems] = useState<TransferItem[]>([]);
  const [isDropActive, setIsDropActive] = useState(false);
  const [roomRole, setRoomRole] = useState<RoomRole>(null);
  // 建立者端：正在等待自己按「允許 / 拒絕」的那台裝置。
  const [joinRequestPeerId, setJoinRequestPeerId] = useState<string | null>(null);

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

  // 當房號存在時，組出一個可分享的網址給另一台裝置加入。
  const shareLink = useMemo(() => {
    if (!roomCode || typeof window === "undefined") {
      return "";
    }

    const url = new URL(window.location.href);
    url.searchParams.set("room", roomCode);
    return url.toString();
  }, [roomCode]);

  useEffect(() => {
    setPeerId(createPeerId());
  }, []);

  useEffect(() => {
    stageRef.current = connectionStage;
  }, [connectionStage]);

  useEffect(() => {
    // 頁面第一次開啟時，如果網址裡已經帶 room 參數，就先幫使用者填入加入短碼。
    const roomFromUrl = new URLSearchParams(window.location.search).get("room");

    if (roomFromUrl) {
      setJoinCode(normalizeRoomCode(roomFromUrl));
    }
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

    setRole("creator");
    syncRoomCode(code);
    peerRef.current?.resetPeerState();
    setJoinRequestPeerId(null);
    setConnectionStage("signaling-connecting");
    setStatusMessage("正在建立房間…");
    setErrorMessage("");
    signaling.joinRoom(code, "room:create");
  };

  // 回到「尚未加入房間」的狀態。keepExistingError 用在 signaling 斷線時，
  // 避免把比較具體的錯誤訊息（例如 Worker 網址錯誤）蓋掉。
  const leaveRoom = (reason: string, keepExistingError = false) => {
    remotePeerLeftRef.current = false;
    signalingRef.current?.dispose();
    peerRef.current?.resetPeerState();
    syncRoomCode("");
    setRole(null);
    setJoinRequestPeerId(null);
    setConnectionStage("idle");
    setStatusMessage("尚未建立或加入房間。");
    setErrorMessage((current) => (keepExistingError && current ? current : reason));
  };

  const handleRoomError = (code: RoomErrorCode) => {
    const text = ROOM_ERROR_COPY[code] ?? "房間發生未知錯誤。";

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
      setStatusMessage(
        code === "room-closed"
          ? "建立房間的裝置已離開 signaling（不影響已建立的 P2P 連線）。"
          : "房間已逾時（不影響已建立的 P2P 連線）。"
      );
      return;
    }

    if (NON_FATAL_ROOM_ERRORS.has(code)) {
      setErrorMessage(text);
      return;
    }

    leaveRoom(text);
  };

  // WebRTC 協商（offer / answer / ICE）失敗時，讓畫面進入失敗狀態，而不是一直停在「建立中」。
  const handleNegotiationError = (error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error);
    setConnectionStage("webrtc-failed");
    setStatusMessage("WebRTC 配對失敗，請重新建立或加入房間。");
    setErrorMessage(`WebRTC 配對失敗：${detail}`);
  };

  useEffect(() => {
    // 這裡是整個頁面和「signaling + WebRTC」接起來的核心初始化區。
    // 頁面載入後，會建立 SignalingClient 與 AirBridgePeer，並開始連線。
    // peerId 要等瀏覽器端產生後才有值，在那之前先不建立。
    if (!peerId) {
      return;
    }

    const signaling = new SignalingClient({
      signalingUrl: SIGNALING_URL,
      peerId,
      onOpen: () => {
        setConnectionStage((current) => (current === "signaling-connecting" ? "signaling-ready" : current));
        setErrorMessage("");
      },
      onClose: () => {
        if (!roomCodeRef.current) {
          return;
        }

        // P2P 已經連上時，signaling 斷線不影響傳輸；還沒連上時則是走不下去了。
        if (isPeerConnectionEstablished(stageRef.current)) {
          setStatusMessage("signaling 已斷線（不影響已建立的 P2P 連線）。");
          return;
        }

        leaveRoom("與 signaling 的連線中斷，請重新建立或加入房間。", true);
      },
      onError: setErrorMessage,
      onMessage: async (message) => {
        const peer = peerRef.current;

        if (!peer) {
          return;
        }

        if (message.type === "room:created") {
          createAttemptsRef.current = 0;
          setRole("creator");
          setStatusMessage("房間已建立，等待另一台裝置加入。");
          setConnectionStage("peer-waiting");
          return;
        }

        if (message.type === "join:pending") {
          setStatusMessage(
            `已送出加入請求（你的裝置代號：${shortPeerId(peerId)}），請在另一台裝置上確認代號後按「允許」。`
          );
          setConnectionStage("peer-waiting");
          return;
        }

        if (message.type === "join:request") {
          setJoinRequestPeerId(message.peerId);
          setStatusMessage("有裝置想加入房間，請確認後再決定。");
          return;
        }

        if (message.type === "join:cancelled") {
          setJoinRequestPeerId((current) => (current === message.peerId ? null : current));
          setStatusMessage("加入請求已取消，繼續等待另一台裝置。");
          return;
        }

        if (message.type === "room:joined") {
          setRole("joiner");
          setStatusMessage("對方已允許加入，等待建立 WebRTC 連線。");
          setConnectionStage("peer-waiting");
          return;
        }

        if (message.type === "peer:joined") {
          setStatusMessage(`已有另一台裝置加入：${shortPeerId(message.peerId)}。正在進行配對。`);

          // 為了避免雙方同時送 offer，只有建立房間的一方主動發起配對。
          if (roomRoleRef.current === "creator") {
            remotePeerLeftRef.current = false;
            setConnectionStage("webrtc-connecting");

            try {
              await peer.handlePeerJoined(message.peerId);
            } catch (error) {
              handleNegotiationError(error);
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
            setStatusMessage("對方與 signaling 的連線中斷，P2P 連線還在，傳輸會繼續。");
            return;
          }

          handleRemotePeerGone();
          return;
        }

        if (message.type === "signal:offer") {
          setStatusMessage("收到 offer，正在建立 WebRTC 連線。");
          setConnectionStage("webrtc-connecting");

          try {
            await peer.handleOffer(message.fromPeerId, message.payload);
          } catch (error) {
            handleNegotiationError(error);
          }
          return;
        }

        if (message.type === "signal:answer") {
          setStatusMessage("收到 answer，準備完成連線。");

          try {
            await peer.handleAnswer(message.fromPeerId, message.payload);
          } catch (error) {
            handleNegotiationError(error);
          }
          return;
        }

        if (message.type === "signal:ice-candidate") {
          try {
            await peer.handleRemoteIceCandidate(message.fromPeerId, message.payload);
          } catch (error) {
            // 單一 candidate 加不進去不一定代表配對失敗（可能還有其他可用的路徑），
            // 所以只顯示錯誤，不直接把狀態設為失敗；真的連不上時 ICE 會回報 failed。
            setErrorMessage(`加入 ICE candidate 失敗：${error instanceof Error ? error.message : String(error)}`);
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
      onConnectionStageChange: (stage, message) => {
        // P2P 斷了，而且 signaling 也已經不在（房間逾時或建立者已離開）：
        // 這個房間已經無法重新配對，直接回到初始畫面，請使用者重新建立或加入。
        if (stage === "webrtc-failed" && roomCodeRef.current && !signaling.isOpen()) {
          leaveRoom("P2P 連線已結束，房間也已關閉，請重新建立或加入房間。");
          return;
        }

        // 對方之前已經離開 signaling，現在 P2P 也斷了：確定對方離開，回到等待加入的狀態。
        if (stage === "webrtc-failed" && remotePeerLeftRef.current) {
          handleRemotePeerGone();
          return;
        }

        setConnectionStage(stage);
        setStatusMessage(message);
      },
      onTransferItemsChange: setTransferItems,
      onError: setErrorMessage,
      onRemotePeerLeaving: () => {
        // 建立者：加入者關掉網頁，回到等待加入的狀態，讓別的裝置可以加入。
        // 加入者：建立者關掉網頁後房間也會被 signaling 關閉，直接回到初始畫面。
        if (roomRoleRef.current === "creator") {
          handleRemotePeerGone();
          return;
        }

        peer.markAllPendingAsFailed("對方已離線，傳輸中斷。");
        leaveRoom("建立房間的裝置已離開，請重新建立或加入房間。");
      }
    });

    // 頁面關閉（或在手機上被切到背景後丟棄）時，盡量通知對方我們要離開了。
    const handlePageHide = () => {
      peer.notifyLeaving();
    };
    window.addEventListener("pagehide", handlePageHide);

    // 確定對方已經離開：舊的 RTCPeerConnection 與 DataChannel 都不能再用了，整條連線丟掉。
    // 下一台裝置加入時會從一條全新的連線開始配對。
    function handleRemotePeerGone() {
      remotePeerLeftRef.current = false;
      peer.markAllPendingAsFailed("對方已離線，傳輸中斷。");
      peer.resetPeerState();
      setConnectionStage("peer-waiting");
      setStatusMessage(
        roomRoleRef.current === "creator"
          ? "對方已離開房間，可以讓同一台或另一台裝置重新加入。"
          : "對方已離開房間。"
      );
    }

    signalingRef.current = signaling;
    peerRef.current = peer;

    return () => {
      window.removeEventListener("pagehide", handlePageHide);
      peer.dispose();
      signaling.dispose();
    };
    // 這個 effect 只能在 peerId 產生時執行一次：重新執行會關掉 signaling 與 P2P 連線。
    // 裡面用到的 leaveRoom、handleRoomError 只操作 ref 和 setState（見上方註解），捕捉到第一次的版本也沒問題，
    // 所以刻意不把它們列進相依陣列。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peerId]);

  const handleCreateRoom = () => {
    // 使用者按下「建立房間」按鈕後的處理流程。
    createAttemptsRef.current = 0;
    startCreateRoom();
  };

  const handleJoinRoom = () => {
    // 使用者按下「加入房間」按鈕後的處理流程。
    const normalizedCode = normalizeRoomCode(joinCode);
    const signaling = signalingRef.current;

    if (!signaling) {
      return;
    }

    if (!isValidRoomCode(normalizedCode)) {
      setErrorMessage(`請輸入 ${ROOM_CODE_LENGTH} 位數字短碼。`);
      return;
    }

    setRole("joiner");
    syncRoomCode(normalizedCode);
    peerRef.current?.resetPeerState();
    setJoinRequestPeerId(null);
    setConnectionStage("signaling-connecting");
    setStatusMessage("正在連線並送出加入請求…");
    setErrorMessage("");
    signaling.joinRoom(normalizedCode, "room:join");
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
    setStatusMessage(approved ? "已允許，正在配對。" : "已拒絕該裝置，繼續等待。");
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
      setStatusMessage("分享連結已複製。");
    } catch {
      // 自動複製失敗：把連結選起來，使用者可以直接按複製（手機長按、電腦 Ctrl/Cmd + C）。
      const input = shareLinkInputRef.current;
      input?.focus();
      input?.select();
      setStatusMessage("無法自動複製，已幫你選取分享連結，請手動複製（手機長按、電腦按 Ctrl/Cmd + C）。");
    }
  };

  const handleLeaveRoom = () => {
    // 主動離開房間：先透過 DataChannel 通知對方，再關閉 P2P 與 signaling，回到初始畫面。
    const hasActiveTransfer = transferItems.some((item) => ACTIVE_TRANSFER_STATUSES.has(item.status));

    if (hasActiveTransfer && !window.confirm("還有傳輸正在進行，離開後會中斷。確定要離開房間嗎？")) {
      return;
    }

    peerRef.current?.notifyLeaving();
    leaveRoom("");
    setStatusMessage("你已離開房間，可以重新建立或加入房間。");
  };

  const handleClearHistory = () => {
    // 清除已結束（完成或失敗）的傳輸紀錄，並釋放收到的檔案佔用的記憶體；進行中的傳輸保留。
    const finishedIds = transferItems
      .filter((item) => !ACTIVE_TRANSFER_STATUSES.has(item.status))
      .map((item) => item.id);

    peerRef.current?.releaseTransfers(finishedIds);
    setTransferItems((items) => items.filter((item) => ACTIVE_TRANSFER_STATUSES.has(item.status)));
  };

  const handleSendText = async () => {
    // 把文字訊息交給 WebRTC peer 傳送。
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
        setErrorMessage(`檔案 ${file.name} 超過 ${formatBytes(MAX_FILE_SIZE_BYTES)} 上限，目前不支援。`);
        continue;
      }

      await peer.sendFile(file);
    }
  };

  const handleDrop = async (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDropActive(false);
    await handleFileInput(event.dataTransfer.files);
  };

  const canSend = connectionStage === "webrtc-connected";
  const stageClass = stageTone(connectionStage);
  const isSignalingUsable = connectionStage !== "signaling-connecting";
  const normalizedJoinCode = normalizeRoomCode(joinCode);
  // peerId 還沒在瀏覽器端產生前（頁面剛載入的一瞬間），先不允許建立或加入。
  const canCreateRoom = Boolean(peerId) && isSignalingUsable;
  const canJoinRoom = canCreateRoom && isValidRoomCode(normalizedJoinCode);
  const currentRoomDisplay = formatRoomCodeDisplay(roomCode);
  const nextActionMessage = canSend
    ? "已連線成功，現在可以互傳文字、圖片或檔案。"
    : roomRole === "creator"
      ? joinRequestPeerId
        ? "有裝置想加入：核對裝置代號一致後按「允許加入」。"
        : "把房號或分享連結傳給另一台裝置，等對方加入。"
      : roomRole === "joiner"
        ? "已送出加入請求，請在建立房間的裝置上確認你的裝置代號並按「允許」。"
        : `先建立房間，或輸入 ${ROOM_CODE_LENGTH} 位數字房號加入。`;
  const quickSteps = [
    `建立房間，取得 ${ROOM_CODE_LENGTH} 位數字房號。`,
    "另一台裝置輸入相同房號，或直接開分享連結。",
    "建立者核對對方的裝置代號後按「允許加入」。",
    "狀態顯示已連線後，就可以開始傳文字或檔案。"
  ];

  return (
    <main className="page-shell">
      {/* 頁首 Hero 區：品牌名稱、產品簡介、三張功能說明卡 */}
      <section className="hero">
        <div>
          <h1>AirBridge</h1>
          <p>
            讓兩台裝置直接互傳文字、圖片和檔案。資料不經過伺服器儲存，只用 signaling 幫你把雙方接上線。
          </p>
        </div>

        <div className="hero-callout">
          <strong>最快開始方式</strong>
          <ol className="hero-steps">
            {quickSteps.map((step, index) => (
              <li key={step}>
                <span>{index + 1}</span>
                <p>{step}</p>
              </li>
            ))}
          </ol>
        </div>

        <div className="hero-grid">
          <div className="stat-card">
            <strong>不走伺服器中轉</strong>
            <p>文字、圖片、檔案都直接在裝置之間傳送，不先上傳到伺服器。</p>
          </div>
          <div className="stat-card">
            <strong>6 位數字房號</strong>
            <p>現在只要輸入 {ROOM_CODE_LENGTH} 位數字，比英數混合房號更容易在手機上操作；加入前還需要建立者確認。</p>
          </div>
          <div className="stat-card">
            <strong>連線成功再傳送</strong>
            <p>畫面會先告訴你能不能開始傳送，減少還沒配對完成就誤操作的情況。</p>
          </div>
        </div>
      </section>

      {/* 中間主要工作區：左邊是房間/連線狀態，右邊是傳輸操作面板 */}
      <section className="workspace">
        <div className="panel">
          {/* 左側面板：顯示目前連線狀態、建立/加入房間、房間資訊 */}
          <h2>房間與連線狀態</h2>
          <div className="status-grid">
            <div className="status-pill">
              <span className={`status-dot ${stageClass}`} />
              <div>
                <strong>{STAGE_COPY[connectionStage].title}</strong>
                <div className="hint">{STAGE_COPY[connectionStage].description}</div>
              </div>
            </div>

            <div className="room-box">
              {/* 目前狀態卡：顯示目前連線說明與錯誤訊息 */}
              <strong>目前狀態</strong>
              <p>{statusMessage}</p>
              <div className="next-action">
                <strong>下一步</strong>
                <p>{nextActionMessage}</p>
              </div>
              {errorMessage ? <div className="error-text">{errorMessage}</div> : null}
            </div>

            {joinRequestPeerId ? (
              <div className="room-box join-request">
                <strong>有裝置想加入這個房間</strong>
                <p>
                  對方的裝置代號：<strong>{shortPeerId(joinRequestPeerId)}</strong>
                </p>
                <p className="hint">請確認這個代號和另一台裝置畫面上顯示的「裝置代號」一致，再按允許。不認識的裝置請拒絕。</p>
                <div className="button-row">
                  <button className="button" type="button" onClick={() => handleJoinDecision(true)}>
                    允許加入
                  </button>
                  <button className="ghost-button" type="button" onClick={() => handleJoinDecision(false)}>
                    拒絕
                  </button>
                </div>
              </div>
            ) : null}

            <div className="room-box">
              {/* 進房操作卡：輸入短碼、建立房間、加入房間 */}
              <div className="room-actions">
                <div className="action-card action-card-primary">
                  <div className="action-card-header">
                    <strong>建立新房間</strong>
                    <span className="hint">由你先發起</span>
                  </div>
                  <p>按一下就會產生 {ROOM_CODE_LENGTH} 位數字房號。把房號或連結傳給另一台裝置即可。</p>
                  <div className="button-row">
                    <button className="button" type="button" onClick={handleCreateRoom} disabled={!canCreateRoom}>
                      立即建立房間
                    </button>
                  </div>
                </div>

                <div className="action-card">
                  <div className="action-card-header">
                    <strong>加入現有房間</strong>
                    <span className="hint">輸入對方給你的房號</span>
                  </div>
                  <div className="field">
                    <label htmlFor="join-code">{ROOM_CODE_LENGTH} 位數字房號</label>
                    <input
                      id="join-code"
                      value={joinCode}
                      onChange={(event) => setJoinCode(normalizeRoomCode(event.target.value))}
                      placeholder="例如 123456"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      maxLength={ROOM_CODE_LENGTH}
                    />
                    <div className="field-meta">
                      <span className="hint">只接受數字</span>
                      <span className="hint">{normalizedJoinCode.length}/{ROOM_CODE_LENGTH}</span>
                    </div>
                  </div>
                  <div className="button-row">
                    <button className="ghost-button" type="button" onClick={handleJoinRoom} disabled={!canJoinRoom}>
                      加入這個房間
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div className="room-box">
              {/* 房間資訊卡：顯示房號、角色、裝置代號，以及可展開的技術資訊與分享連結 */}
              <strong>房間資訊</strong>
              <div className="room-summary">
                <div className="summary-card">
                  <span className="summary-label">目前房號</span>
                  <strong className="room-code-display">{currentRoomDisplay || "尚未建立 / 加入"}</strong>
                </div>
                <div className="summary-card">
                  <span className="summary-label">你的角色</span>
                  <strong>{roomRole === "creator" ? "建立者" : roomRole === "joiner" ? "加入者" : "未指定"}</strong>
                </div>
                <div className="summary-card">
                  <span className="summary-label">你的裝置代號</span>
                  <strong>{peerId ? shortPeerId(peerId) : "產生中…"}</strong>
                </div>
              </div>
              <div className="inline-row">
                <button className="ghost-button" type="button" disabled={!shareLink} onClick={handleCopyLink}>
                  複製分享連結
                </button>
                {roomCode ? (
                  <button className="ghost-button" type="button" onClick={handleLeaveRoom}>
                    離開房間
                  </button>
                ) : null}
              </div>
              {shareLink ? (
                <input
                  ref={shareLinkInputRef}
                  className="share-link"
                  type="text"
                  readOnly
                  value={shareLink}
                  aria-label="分享連結"
                  onFocus={(event) => event.target.select()}
                />
              ) : null}
              {/* 建立者等待對方加入時顯示 QR Code：手機用相機掃描就能打開分享連結。連上之後就收起來。 */}
              {shareLink && roomRole === "creator" && !isPeerConnectionEstablished(connectionStage) ? (
                <div className="qr-box">
                  <RoomQrCode value={shareLink} />
                  <span className="hint">用手機相機掃描，就能直接打開這個房間的加入頁面。</span>
                </div>
              ) : null}
              <details className="tech-details">
                <summary>顯示技術資訊</summary>
                <div className="tech-details-body">
                  <p>Peer ID：{peerId}</p>
                  <p>Signaling：{SIGNALING_URL}</p>
                </div>
              </details>
            </div>
          </div>
        </div>

        <div className="panel">
          {/* 右側面板：傳送文字、選檔、拖放上傳 */}
          <h2>傳輸面板</h2>
          {!canSend ? (
            <div className="info-banner">
              連線尚未完成。先讓兩台裝置進到同一個房間，等狀態變成「已連線」後再開始傳送。
            </div>
          ) : null}
          <div className="action-grid">
            <div className="field">
              {/* 文字傳送區 */}
              <label htmlFor="text-message">傳送文字</label>
              <textarea
                id="text-message"
                placeholder={canSend ? "輸入要送出的文字" : "等連線完成後才能傳送文字"}
                value={textMessage}
                onChange={(event) => setTextMessage(event.target.value)}
                disabled={!canSend}
              />
              <div className="button-row">
                <button className="button" type="button" onClick={handleSendText} disabled={!canSend || !textMessage.trim()}>
                  送出文字
                </button>
              </div>
            </div>

            <div className="field">
              <label>傳送圖片或檔案</label>
              <div className="button-row">
                {/* 檔案選擇按鈕區：一個只收圖片，一個收任何檔案 */}
                <label className={`ghost-button ${canSend ? "" : "is-disabled"}`}>
                  選擇圖片
                  <input
                    hidden
                    type="file"
                    accept="image/*"
                    disabled={!canSend}
                    onChange={handleFileInputChange}
                  />
                </label>
                <label className={`ghost-button ${canSend ? "" : "is-disabled"}`}>
                  選擇檔案
                  <input hidden type="file" disabled={!canSend} onChange={handleFileInputChange} />
                </label>
              </div>
            </div>

            {/* 拖放區：桌面版可以直接把檔案拖進來 */}
            <div
              className={`dropzone ${isDropActive ? "active" : ""} ${canSend ? "" : "disabled"}`}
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
              <strong>{canSend ? "桌面版可直接拖放圖片或檔案" : "連線完成後可拖放圖片或檔案"}</strong>
              <span className="hint">單檔上限 {formatBytes(MAX_FILE_SIZE_BYTES)}，檔案不經過伺服器，直接傳到對方裝置。</span>
            </div>
          </div>
        </div>
      </section>

      {/* 底部傳輸列表：顯示每一筆文字/圖片/檔案傳輸的進度與結果 */}
      <section className="panel" style={{ marginTop: 24 }}>
        <div className="panel-head">
          <h2>傳輸列表</h2>
          {transferItems.some((item) => !ACTIVE_TRANSFER_STATUSES.has(item.status)) ? (
            <button className="ghost-button" type="button" onClick={handleClearHistory}>
              清除已結束的紀錄
            </button>
          ) : null}
        </div>
        <div className="transfer-list">
          {transferItems.length === 0 ? (
            <div className="room-box empty-state">
              <strong>還沒有傳輸紀錄</strong>
              <p>當兩台裝置連線成功後，你可以先試傳一段文字，再試圖片或小檔案。</p>
            </div>
          ) : null}

          {transferItems.map((item) => (
            <article className="transfer-card" key={item.id}>
              {/* 單筆傳輸卡：標題、方向、大小、進度、預覽與下載 */}
              <div className="transfer-head">
                <div>
                  <strong>{item.name || "文字訊息"}</strong>
                  <div className="transfer-meta">
                    {item.direction === "send" ? "你送出" : "你接收"} / {item.kind} / {formatBytes(item.size)}
                  </div>
                </div>
                <strong>{item.progress}%</strong>
              </div>

              {item.textContent ? <div>{item.textContent}</div> : null}

              <div className="progress-bar">
                <div className="progress-value" style={{ width: `${item.progress}%` }} />
              </div>

              <div className="transfer-meta">
                狀態：{item.status}
                {item.errorMessage
                  ? item.status === "failed"
                    ? ` / 失敗原因：${item.errorMessage}`
                    : ` / 備註：${item.errorMessage}`
                  : ""}
              </div>

              {item.previewUrl ? (
                // 預覽的是收到的檔案（blob: 網址），next/image 的圖片最佳化無法處理，所以直接用 <img>。
                // eslint-disable-next-line @next/next/no-img-element
                <img className="preview-image" src={item.previewUrl} alt={item.name} />
              ) : null}

              {item.downloadUrl ? (
                <div className="inline-row">
                  <a className="ghost-button" href={item.downloadUrl} download={item.name}>
                    下載 {item.name}
                  </a>
                </div>
              ) : null}
            </article>
          ))}
        </div>
      </section>

      {/* 頁尾提醒：告訴使用者目前這版沒有 TURN，某些網路環境可能連不通 */}
      <div className="footer-note">
        注意：此版本沒有 TURN。若 WebRTC 建立失敗，請重試、切換網路，或改在較開放的網路環境測試。
      </div>
    </main>
  );
}
