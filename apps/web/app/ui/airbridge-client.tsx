"use client";

import {
  MAX_FILE_SIZE_BYTES,
  createPeerId,
  createRoomCode,
  formatBytes,
  type ConnectionStage,
  type TransferItem
} from "../../lib/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { SIGNALING_URL, STAGE_COPY } from "../../lib/config";
import { SignalingClient } from "../../lib/signaling-client";
import { AirBridgePeer } from "../../lib/webrtc/airbridge-peer";

type RoomRole = "creator" | "joiner" | null;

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
  const [connectionStage, setConnectionStage] = useState<ConnectionStage>("signaling-connecting");
  const [statusMessage, setStatusMessage] = useState("尚未連線到 signaling。");
  const [errorMessage, setErrorMessage] = useState("");
  const [textMessage, setTextMessage] = useState("");
  const [transferItems, setTransferItems] = useState<TransferItem[]>([]);
  const [isDropActive, setIsDropActive] = useState(false);
  const [roomRole, setRoomRole] = useState<RoomRole>(null);

  const signalingRef = useRef<SignalingClient | null>(null);
  const peerRef = useRef<AirBridgePeer | null>(null);
  const roomCodeRef = useRef("");
  const roomRoleRef = useRef<RoomRole>(null);

  const shareLink = useMemo(() => {
    if (!roomCode || typeof window === "undefined") {
      return "";
    }

    const url = new URL(window.location.href);
    url.searchParams.set("room", roomCode);
    return url.toString();
  }, [roomCode]);

  useEffect(() => {
    const roomFromUrl = new URLSearchParams(window.location.search).get("room");

    if (roomFromUrl) {
      setJoinCode(roomFromUrl.toUpperCase());
    }
  }, []);

  useEffect(() => {
    const signaling = new SignalingClient({
      signalingUrl: SIGNALING_URL,
      peerId,
      onOpen: () => {
        setConnectionStage((current) =>
          current === "peer-waiting" || current === "webrtc-connecting" || current === "webrtc-connected"
            ? current
            : "signaling-ready"
        );
        setStatusMessage((current) =>
          roomCodeRef.current ? current : "已連上 signaling，現在可以建立或加入房間。"
        );
        setErrorMessage("");
      },
      onClose: () => {
        setStatusMessage("signaling 已斷線。");
      },
      onError: setErrorMessage,
      onMessage: async (message) => {
        const peer = peerRef.current;

        if (!peer) {
          return;
        }

        if (message.type === "room:created") {
          roomRoleRef.current = "creator";
          setRoomRole("creator");
          setStatusMessage("房間已建立，等待另一台裝置加入。");
          setConnectionStage("peer-waiting");
          return;
        }

        if (message.type === "room:joined") {
          roomRoleRef.current = "joiner";
          setRoomRole("joiner");
          setStatusMessage("已加入房間，等待建立 WebRTC 連線。");
          setConnectionStage("peer-waiting");
          return;
        }

        if (message.type === "peer:joined") {
          setStatusMessage(`已有另一台裝置加入：${message.peerId.slice(0, 8)}。正在進行配對。`);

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
          setErrorMessage(message.message);
          setConnectionStage("webrtc-failed");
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
    signaling.connect();

    return () => {
      peer.dispose();
      signaling.dispose();
    };
  }, [peerId]);

  const syncRoomCode = (nextRoomCode: string) => {
    roomCodeRef.current = nextRoomCode;
    setRoomCode(nextRoomCode);
    peerRef.current?.setRoomCode(nextRoomCode);
  };

  const setRole = (nextRole: RoomRole) => {
    roomRoleRef.current = nextRole;
    setRoomRole(nextRole);
  };

  const handleCreateRoom = () => {
    const code = createRoomCode();
    const signaling = signalingRef.current;

    if (!signaling) {
      return;
    }

    setRole("creator");
    syncRoomCode(code);
    peerRef.current?.resetPeerState();
    setConnectionStage("peer-waiting");
    setStatusMessage("房間已建立，等待另一台裝置加入。");
    setErrorMessage("");
    signaling.joinRoom(code, "room:create");
  };

  const handleJoinRoom = () => {
    const normalizedCode = joinCode.trim().toUpperCase();
    const signaling = signalingRef.current;

    if (!normalizedCode || !signaling) {
      return;
    }

    setRole("joiner");
    syncRoomCode(normalizedCode);
    peerRef.current?.resetPeerState();
    setConnectionStage("peer-waiting");
    setStatusMessage("已送出加入請求，等待房間同步。");
    setErrorMessage("");
    signaling.joinRoom(normalizedCode, "room:join");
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

            <div className="room-box">
              <div className="field-row">
                <div className="field">
                  <label htmlFor="join-code">建立房間或輸入短碼加入</label>
                  <input
                    id="join-code"
                    value={joinCode}
                    onChange={(event) => setJoinCode(event.target.value.toUpperCase())}
                    placeholder="例如 AB12CD"
                    maxLength={6}
                  />
                </div>
                <div className="button-row">
                  <button className="button" type="button" onClick={handleCreateRoom}>
                    建立房間
                  </button>
                  <button className="ghost-button" type="button" onClick={handleJoinRoom}>
                    加入房間
                  </button>
                </div>
              </div>
            </div>

            <div className="room-box">
              <strong>房間資訊</strong>
              <p>短碼：{roomCode || "尚未建立 / 加入"}</p>
              <p>角色：{roomRole ?? "未指定"}</p>
              <p>Peer ID：{peerId}</p>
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


