"use client";

import {
  MAX_FILE_SIZE_BYTES,
  ROOM_CODE_LENGTH,
  createPeerId,
  createRoomCode,
  formatBytes,
  formatRoomCode,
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

type RoomRole = "creator" | "joiner" | null;

// 短碼剛好撞到使用中的房間時，自動換一組重試的次數上限。
const MAX_CREATE_ATTEMPTS = 5;

// 這幾種錯誤只代表「這次操作沒成功」，不代表房間已經不能用，所以不退出房間。
const NON_FATAL_ROOM_ERRORS: ReadonlySet<RoomErrorCode> = new Set<RoomErrorCode>([
  "invalid-message",
  "forbidden",
  "peer-not-found"
]);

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
  const [peerId] = useState(() => createPeerId());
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

  const shareLink = useMemo(() => {
    if (!roomCode || typeof window === "undefined") {
      return "";
    }

    const url = new URL(window.location.href);
    url.searchParams.set("room", roomCode);
    return url.toString();
  }, [roomCode]);

  useEffect(() => {
    stageRef.current = connectionStage;
  }, [connectionStage]);

  useEffect(() => {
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

    // P2P 一旦連上就不再需要 signaling；房間逾時只是 signaling 被關掉，不該中斷傳輸。
    if (code === "room-expired" && stageRef.current === "webrtc-connected") {
      return;
    }

    if (NON_FATAL_ROOM_ERRORS.has(code)) {
      setErrorMessage(text);
      return;
    }

    leaveRoom(text);
  };

  useEffect(() => {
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
        if (stageRef.current === "webrtc-connected") {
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
            setConnectionStage("webrtc-connecting");
            await peer.handlePeerJoined(message.peerId);
          }
          return;
        }

        if (message.type === "peer:left") {
          setStatusMessage("對方已離開房間。");
          setConnectionStage("peer-waiting");
          peer.markAllPendingAsFailed("對方已離線，傳輸中斷。");
          return;
        }

        if (message.type === "signal:offer") {
          setStatusMessage("收到 offer，正在建立 WebRTC 連線。");
          setConnectionStage("webrtc-connecting");
          await peer.handleOffer(message.fromPeerId, message.payload);
          return;
        }

        if (message.type === "signal:answer") {
          setStatusMessage("收到 answer，準備完成連線。");
          await peer.handleAnswer(message.payload);
          return;
        }

        if (message.type === "signal:ice-candidate") {
          await peer.handleRemoteIceCandidate(message.payload);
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
        setConnectionStage(stage);
        setStatusMessage(message);
      },
      onTransferItemsChange: setTransferItems,
      onError: setErrorMessage
    });

    signalingRef.current = signaling;
    peerRef.current = peer;

    return () => {
      peer.dispose();
      signaling.dispose();
    };
  }, [peerId]);

  const handleCreateRoom = () => {
    createAttemptsRef.current = 0;
    startCreateRoom();
  };

  const handleJoinRoom = () => {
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
    if (!shareLink) {
      return;
    }

    await navigator.clipboard.writeText(shareLink);
    setStatusMessage("分享連結已複製。");
  };

  const handleSendText = async () => {
    const peer = peerRef.current;

    if (!peer || !textMessage.trim()) {
      return;
    }

    await peer.sendText(textMessage.trim());
    setTextMessage("");
  };

  const handleFileInput = async (files: FileList | null) => {
    if (!files?.length) {
      return;
    }

    const peer = peerRef.current;

    if (!peer) {
      return;
    }

    for (const file of Array.from(files)) {
      if (file.size > MAX_FILE_SIZE_BYTES) {
        setErrorMessage(`檔案 ${file.name} 超過 10MB，MVP 不支援。`);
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

  return (
    <main className="page-shell">
      <section className="hero">
        <div>
          <h1>AirBridge</h1>
          <p>
            純 WebRTC DataChannel 的瀏覽器傳輸 MVP。這一版不做伺服器檔案中轉，只靠 signaling 協助建立 P2P。
          </p>
        </div>

        <div className="hero-grid">
          <div className="stat-card">
            <strong>傳輸方式</strong>
            <p>文字、圖片、檔案全部走 P2P，不經過伺服器儲存。</p>
          </div>
          <div className="stat-card">
            <strong>Metadata 先行</strong>
            <p>檔案一定先傳檔名、大小、MIME type，再傳 chunk。</p>
          </div>
          <div className="stat-card">
            <strong>bufferedAmount 控流</strong>
            <p>DataChannel 水位過高時暫停送出，避免塞爆通道。</p>
          </div>
        </div>
      </section>

      <section className="workspace">
        <div className="panel">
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
              <strong>目前狀態</strong>
              <p>{statusMessage}</p>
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
              <div className="field-row">
                <div className="field">
                  <label htmlFor="join-code">建立房間，或輸入 {ROOM_CODE_LENGTH} 位數字短碼加入</label>
                  <input
                    id="join-code"
                    value={formatRoomCode(joinCode)}
                    onChange={(event) => setJoinCode(normalizeRoomCode(event.target.value))}
                    placeholder="例如 123 456"
                    inputMode="numeric"
                    pattern="[0-9 ]*"
                  />
                </div>
                <div className="button-row">
                  <button className="button" type="button" onClick={handleCreateRoom}>
                    建立房間
                  </button>
                  <button
                    className="ghost-button"
                    type="button"
                    onClick={handleJoinRoom}
                    disabled={joinCode.length !== ROOM_CODE_LENGTH}
                  >
                    加入房間
                  </button>
                </div>
              </div>
            </div>

            <div className="room-box">
              <strong>房間資訊</strong>
              <p>短碼：{roomCode ? formatRoomCode(roomCode) : "尚未建立 / 加入"}</p>
              <p>角色：{roomRole ?? "未指定"}</p>
              <p>裝置代號：{shortPeerId(peerId)}</p>
              <p>Signaling：{SIGNALING_URL}</p>
              <div className="inline-row">
                <button className="ghost-button" type="button" disabled={!shareLink} onClick={handleCopyLink}>
                  複製分享連結
                </button>
              </div>
              {shareLink ? <div className="hint">{shareLink}</div> : null}
            </div>
          </div>
        </div>

        <div className="panel">
          <h2>傳輸面板</h2>
          <div className="action-grid">
            <div className="field">
              <label htmlFor="text-message">傳送文字</label>
              <textarea
                id="text-message"
                placeholder="輸入要送出的文字"
                value={textMessage}
                onChange={(event) => setTextMessage(event.target.value)}
              />
              <div className="button-row">
                <button className="button" type="button" onClick={handleSendText} disabled={!canSend || !textMessage.trim()}>
                  送出文字
                </button>
              </div>
            </div>

            <div className="button-row">
              <label className="ghost-button">
                選擇圖片
                <input hidden type="file" accept="image/*" onChange={(event) => void handleFileInput(event.target.files)} />
              </label>
              <label className="ghost-button">
                選擇檔案
                <input hidden type="file" onChange={(event) => void handleFileInput(event.target.files)} />
              </label>
            </div>

            <div
              className={`dropzone ${isDropActive ? "active" : ""}`}
              onDragOver={(event) => {
                event.preventDefault();
                setIsDropActive(true);
              }}
              onDragLeave={() => setIsDropActive(false)}
              onDrop={(event) => void handleDrop(event)}
            >
              <strong>桌面版可直接拖放圖片或檔案</strong>
              <span className="hint">這裡適合 MVP 小檔案，請控制在 10MB 以內。</span>
            </div>
          </div>
        </div>
      </section>

      <section className="panel" style={{ marginTop: 24 }}>
        <h2>傳輸列表</h2>
        <div className="transfer-list">
          {transferItems.length === 0 ? (
            <div className="room-box">
              <p>目前還沒有傳輸項目。當 DataChannel 連線成功後，可以先試文字，再試圖片或小檔案。</p>
            </div>
          ) : null}

          {transferItems.map((item) => (
            <article className="transfer-card" key={item.id}>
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
                {item.errorMessage ? ` / 失敗原因：${item.errorMessage}` : ""}
              </div>

              {item.previewUrl ? <img className="preview-image" src={item.previewUrl} alt={item.name} /> : null}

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

      <div className="footer-note">
        注意：此版本沒有 TURN。若 WebRTC 建立失敗，請重試、切換網路，或改在較開放的網路環境測試。
      </div>
    </main>
  );
}


