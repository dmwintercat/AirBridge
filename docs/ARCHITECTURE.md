# AirBridge 技術架構

> 依據 `six-digit-room-code` 分支（2026-12-06）的程式碼整理。行號可能隨後續修改而變動，以函式名稱為準。

## 1. 技術棧

| 層 | 技術 | 版本（`package-lock.json` 實際安裝版本） |
| --- | --- | --- |
| 語言 | TypeScript（strict） | 5.9.3 |
| 前端框架 | Next.js App Router + React | Next 15.5.29、React 19.2.4 |
| Signaling | Cloudflare Workers + Durable Objects | Wrangler 4.172.1、`@cloudflare/workers-types` 4.20260317.1 |
| P2P 傳輸 | 瀏覽器原生 WebRTC `RTCPeerConnection` + `RTCDataChannel` | — |
| NAT 穿透 | Google 公開 STUN（`stun.l.google.com:19302`、`stun1…`） | — |
| 套件管理 | npm workspaces | — |

沒有使用任何 UI 函式庫、狀態管理函式庫或 WebRTC 包裝函式庫。唯一的第三方執行期套件（Next.js / React 以外）是 `qrcode-generator`（MIT、無相依），只用來計算分享連結的 QR Code 格子，畫面由 `apps/web/app/ui/room-qr-code.tsx` 自己用 SVG 畫出來（2026-12-10 新增，專案擁有者同意）。

## 2. 目錄結構與職責

```text
AirBridge/
├── package.json              # npm workspaces 與根目錄腳本
├── tsconfig.base.json        # signaling 使用的共用 TS 設定（含 @airbridge/shared 路徑別名）
├── apps/
│   ├── web/                  # Next.js 前端
│   │   ├── app/
│   │   │   ├── layout.tsx            # HTML 外框、metadata
│   │   │   ├── page.tsx              # 只掛載 <AirBridgeClient />
│   │   │   ├── globals.css           # 全部樣式
│   │   │   └── ui/airbridge-client.tsx  # 畫面本體 + 狀態管理 + 串接 signaling / WebRTC
│   │   ├── lib/
│   │   │   ├── config.ts             # SIGNALING_URL
│   │   │   ├── i18n.ts               # 介面文案（en / zh-Hant / ja）、translate()、語言偵測
│   │   │   ├── signaling-client.ts   # WebSocket 包裝
│   │   │   └── webrtc/
│   │   │       ├── airbridge-peer.ts          # RTCPeerConnection 生命週期
│   │   │       └── data-channel-protocol.ts   # 文字 / 檔案傳輸協定
│   │   └── next.config.ts            # transpilePackages: ["@airbridge/shared"]
│   └── signaling/            # Cloudflare Worker
│       ├── src/index.ts              # Worker 入口 + RoomDurableObject
│       └── wrangler.toml             # DO binding 與 migration
└── packages/
    └── shared/src/index.ts   # 兩端共用的常數、型別、訊息 schema、工具函式
```

| 模組 | 職責 | 不負責 |
| --- | --- | --- |
| `apps/web` | UI、使用者操作、建立 WebRTC 連線、分塊收送檔案 | 不保存任何資料到伺服器 |
| `apps/signaling` | 房間生命週期、加入確認、轉送 SDP 與 ICE、房間逾時 | 不接觸檔案內容，不做 TURN relay |
| `packages/shared` | 常數（檔案上限、chunk 大小、TTL…）、訊息型別、房號產生與驗證 | 不含任何執行環境相依的程式 |

`@airbridge/shared` 以 TypeScript 原始碼形式被兩端直接 import：前端靠 `next.config.ts` 的 `transpilePackages` 編譯，signaling 由 Wrangler（esbuild）打包。兩個 app 的 `package.json` 都**沒有**宣告這個相依，目前是靠 npm workspaces 在根目錄 `node_modules/@airbridge/shared` 建立的 symlink 解析。

## 3. 整體架構

```mermaid
flowchart LR
  subgraph A["裝置 A（建立者）瀏覽器"]
    UIA["AirBridgeClient<br/>(React)"]
    SCA["SignalingClient"]
    PA["AirBridgePeer<br/>+ DataChannelProtocol"]
    UIA --> SCA
    UIA --> PA
  end

  subgraph B["裝置 B（加入者）瀏覽器"]
    UIB["AirBridgeClient"]
    SCB["SignalingClient"]
    PB["AirBridgePeer<br/>+ DataChannelProtocol"]
    UIB --> SCB
    UIB --> PB
  end

  subgraph CF["Cloudflare"]
    W["Worker fetch()<br/>/ws?roomCode=123456"]
    DO["RoomDurableObject<br/>（每個房號一個實例）"]
    W -->|"idFromName(roomCode)"| DO
  end

  STUN["Google STUN"]

  SCA <-->|WebSocket JSON| W
  SCB <-->|WebSocket JSON| W
  PA <-.->|STUN binding| STUN
  PB <-.->|STUN binding| STUN
  PA <==>|"WebRTC DataChannel（DTLS/SCTP）<br/>文字、檔案"| PB
```

- 實線：signaling 流量（只有房間控制訊息、SDP、ICE candidate）。
- 粗線：實際的檔案與文字，只走 P2P。

## 4. 前端模組關係

```mermaid
flowchart TD
  page["app/page.tsx"] --> client["app/ui/airbridge-client.tsx"]
  client --> config["lib/config.ts"]
  client --> i18n["lib/i18n.ts"]
  peer --> i18n
  client --> sc["lib/signaling-client.ts"]
  client --> peer["lib/webrtc/airbridge-peer.ts"]
  peer --> proto["lib/webrtc/data-channel-protocol.ts"]
  client --> shared["@airbridge/shared"]
  sc --> shared
  peer --> shared
  proto --> shared
  config --> shared
```

- `AirBridgeClient` 在 `useEffect` 裡建立一個 `SignalingClient` 與一個 `AirBridgePeer`，存在 `useRef` 裡，整個頁面生命週期只建立一次。
- `SignalingClient.joinRoom()` 每次建立 / 加入房間都會關掉舊 WebSocket、開一條新的；用 `isCurrent()` 檢查忽略舊連線的延遲事件。
- `AirBridgePeer` 只在需要時（收到 `peer:joined` 或 `signal:offer`）才建立 `RTCPeerConnection`。
- `DataChannelProtocol` 透過 React 的 `setTransferItems` 直接更新傳輸列表。

### 4.1 介面語言（2026-12-10 起）

- `lib/i18n.ts` 自己實作，不使用 i18n 套件：英文字典是基準，繁中、日文型別是 `Record<MessageKey, string>`，漏翻會編譯失敗。
- 第一次開啟時依 `navigator.languages` 決定（`zh*` → 繁中、`ja*` → 日文、其他 → 英文），使用者在頁首切換後存在 `localStorage`（`airbridge.locale`）。語言決定前不渲染文字，避免閃出另一種語言；`<html lang>` 跟著語言改，讓瀏覽器挑對中日文字形。
- `lib/` 的連線程式（`SignalingClient`、`AirBridgePeer`、`DataChannelProtocol`）只回傳 `MessageKey`（例如 `transfer.interrupted`），畫面才翻譯。`TransferItem.errorMessage` 存的也是 key。
- DataChannel 的 `transfer-error.message` 傳 key，對方用自己的語言顯示；收到不認得的字串（例如舊版前端傳來的中文）時顯示通用的「傳輸失敗」。

## 5. 房間配對流程

### 5.1 訊息一覽

**Client → Server（`SignalingClientMessage`）**

| type | 用途 |
| --- | --- |
| `room:create` | 建立者註冊房間；可帶 `inviteToken`（QR Code 邀請碼） |
| `room:join` | 加入者請求加入；掃 QR Code 時帶 `inviteToken` |
| `room:invite` | 建立者換一組新的邀請碼（只接受建立者那條連線） |
| `join:decision` | 建立者允許 / 拒絕（`approved: boolean`） |
| `signal:offer` / `signal:answer` / `signal:ice-candidate` | WebRTC signaling，需帶 `toPeerId` |

**Server → Client（`SignalingServerMessage`）**

| type | 用途 |
| --- | --- |
| `room:created` | 房間建立成功 |
| `join:pending` | 告訴加入者：請等待建立者確認 |
| `join:request` | 告訴建立者：有裝置想加入 |
| `join:cancelled` | 待確認的請求已取消（逾時或對方離開） |
| `room:joined` | 告訴加入者：已被允許 |
| `peer:joined` / `peer:left` | 對方進入 / 離開；`peer:joined` 的 `viaInvite: true` 表示對方用 QR Code 直接加入 |
| `signal:*` | 轉送的 signal，`fromPeerId` 由伺服器依連線填入 |
| `room:error` | 帶 `RoomErrorCode`，前端在 `lib/i18n.ts` 以 `roomError.<代碼>` 對應目前語言的文案 |

### 5.2 建房與確認加入

```mermaid
sequenceDiagram
  autonumber
  participant A as 建立者 A
  participant DO as RoomDurableObject(123456)
  participant B as 加入者 B

  A->>A: createRoomCode() → 123456
  A->>DO: WebSocket /ws?roomCode=123456
  A->>DO: room:create {peerId: A}
  alt 房號已被使用
    DO-->>A: room:error room-exists（關閉連線）
    A->>A: 換一組房號重試（最多 5 次）
  else
    DO-->>A: room:created
  end

  B->>DO: WebSocket /ws?roomCode=123456
  B->>DO: room:join {peerId: B}
  alt 沒有建立者 / 已滿 / 已有待確認請求
    DO-->>B: room:error room-not-found / room-full / room-busy（關閉連線）
  else
    DO-->>B: join:pending
    DO-->>A: join:request {peerId: B}
    Note over A: 畫面顯示 B 的裝置代號<br/>使用者核對後按允許 / 拒絕
  end

  alt 允許
    A->>DO: join:decision {targetPeerId: B, approved: true}
    DO-->>B: room:joined
    DO-->>A: peer:joined {peerId: B}
    DO-->>B: peer:joined {peerId: A}
  else 拒絕
    A->>DO: join:decision {approved: false}
    DO-->>B: room:error join-rejected（關閉連線）
    Note over DO: 累積拒絕 3 次 → room-locked，關閉整個房間
  else 60 秒未回應
    DO-->>B: room:error join-timeout
    DO-->>A: join:cancelled
  end
```

### 5.2.1 掃 QR Code 免確認（2026-12-16 起）

- 建立者建立房間時用 Web Crypto 產生 128-bit 的一次性邀請碼（`createInviteToken()`，32 個 hex 字元），隨 `room:create` 送給 DO。
- QR Code 的內容是 `?room=<房號>#invite=<邀請碼>`；畫面上可以複製的分享連結**不含**邀請碼，所以手動輸入房號、轉傳連結的人仍要建立者按「允許」。
- 邀請碼放在網址 `#` 後面：瀏覽器不會把它送給 Vercel。加入者讀出後立刻從網址列移除，並放在 `room:join` 的 WebSocket 訊息裡送出（不放在 WebSocket 網址上，避免出現在請求紀錄）。已經開著頁面時再掃描只會改變 `#`，前端另外監聽 `hashchange`。
- DO 收到相符的邀請碼（逐字元比對完，不提早結束）就直接 `admit`，並清掉邀請碼（只能用一次）；建立者收到 `peer:joined`（`viaInvite: true`）後產生新的邀請碼並送 `room:invite`，QR Code 更新，之後可以再掃。
- 如果有別人正在等確認，掃碼的人優先：等待中的請求收到 `room-busy`，建立者收到 `join:cancelled`；這不計入 `MAX_JOIN_REJECTIONS`。
- 邀請碼錯誤、格式不對或已用過時不回報錯誤，直接走一般的等待確認流程，不透露任何資訊。
- 取捨：看得到建立者螢幕上 QR Code 的人可以不經確認就加入。因為邀請碼只能用一次，被別人搶先掃走時，建立者自己的裝置會變成需要確認（看得到陌生的裝置），可以離開房間重新建立。

### 5.3 Signaling 伺服器的檢查規則

`apps/signaling/src/index.ts`：

- Worker 入口與 DO 都會用 `isValidRoomCode()` 檢查房號必須是 6 位數字，否則回 400。
- **Origin 白名單**（2026-12-10 起，ROADMAP P1-1）：請求帶有 `Origin` 而且不在 `ALLOWED_ORIGINS`（`wrangler.toml` 的 `[vars]`，逗號分隔）裡就回 403。沒帶 `Origin` 的請求放行（非瀏覽器客戶端可以任意偽造 Origin，交給頻率限制處理）。
- **連線頻率限制**（P1-1）：Worker 入口用 Cloudflare Rate Limiting binding `CONNECT_RATE_LIMITER`，以 `CF-Connecting-IP` 為 key，每 60 秒最多 30 條連線。超過時仍接受 WebSocket，但立刻送出 `room:error`（`rate-limited`）再關閉，讓前端能顯示原因。IP 只交給計數器，程式不記錄。
- **訊息頻率限制**（P1-1）：每條連線 10 秒內超過 100 則訊息（`MAX_MESSAGES_PER_WINDOW`）就回 `rate-limited` 並斷線。
- 連上 WebSocket 後 10 秒內沒有送 `room:create` / `room:join` 就斷線（`REGISTER_TIMEOUT_MS`）。
- 單則訊息超過 64K 字元（`MAX_SIGNALING_MESSAGE_CHARS`）就斷線。
- `join:decision` 只接受建立者那條連線送出的。
- 被拒絕**或逾時**的加入請求累計達 `MAX_JOIN_REJECTIONS`（3 次）就關閉房間，建立者收到 `room-locked`。逾時也計入是 2026-12-10 起的行為（ROADMAP P1-2），避免有人一直送請求讓房間停在 `room-busy`。
- `signal:*` 的寄件者以 `getPeerIdBySocket(socket)` 為準；訊息內的 `fromPeerId` 不一致就回 `forbidden`。
- `touch()` 只在真正有活動時更新（建立、核准、轉送、離開），失敗的加入嘗試不會延長房間壽命。

### 5.4 房間有效期

| 情況 | 有效期 | 常數 |
| --- | --- | --- |
| 只有建立者、尚未配對 | 最後活動後 5 分鐘 | `ROOM_WAITING_TTL_MS` |
| 兩人都在 | 最後活動後 15 分鐘 | `ROOM_IDLE_TTL_MS` |
| 待確認的加入請求 | 60 秒 | `JOIN_REQUEST_TIMEOUT_MS` |

到期時 `alarm()` 呼叫 `closeRoom("room-expired")`。

### 5.5 有人離開時

| 誰離開 | Signaling 的處理 | 前端的處理 |
| --- | --- | --- |
| 待確認的加入者 | 清掉待確認請求，通知建立者 `join:cancelled` | 建立者收起確認提示，繼續等待 |
| 已加入的加入者 | 從房間移除，通知建立者 `peer:left`；房間保留 | 還沒 P2P 連線：建立者丟掉舊的 `RTCPeerConnection`，回到「等待另一台裝置」，同一台或另一台裝置可以重新加入。已 P2P 連線（含寬限期中）：先保留 P2P（可能只是對方手機網路斷了、WebSocket 先斷），等 P2P 也失敗或收到 `peer-leaving` 才回到「等待另一台裝置」（2026-12-09 起，ROADMAP P1-9） |
| 建立者 | **關閉整個房間**（`closeRoom("room-closed")`）：已加入者與待確認者都收到 `room-closed` 並被斷線（2026-12-07 起，ROADMAP P0-3） | 加入者若還沒 P2P 連線，直接回到初始畫面並顯示「建立房間的裝置已離開」；若已 P2P 連線，先保留 P2P，等 P2P 也斷掉時再回到初始畫面 |

前端若已是 `webrtc-connected` 或 `webrtc-reconnecting`，會忽略 `room-expired`、`room-closed` 與 signaling 斷線，P2P 傳輸不受影響。頁面關閉（`pagehide`）時會透過 DataChannel 送出 `peer-leaving`，讓對方立刻知道是「離開」而不是「網路中斷」；這則訊息不一定送得到（例如分頁被強制結束），送不到時對方會在寬限期逾時後才判定離開。之後 P2P 也中斷、而 signaling 已經不在時，這個房間無法再配對，前端會自動回到初始畫面並提示使用者重新建立或加入。

## 6. WebRTC 連線建立流程

只有建立者送 offer（`airbridge-client.tsx` 裡 `peer:joined` 的處理只在 `roomRole === "creator"` 時呼叫 `handlePeerJoined`），避免雙方同時 offer 造成 glare。

```mermaid
sequenceDiagram
  autonumber
  participant A as 建立者 AirBridgePeer
  participant S as Signaling
  participant B as 加入者 AirBridgePeer

  S-->>A: peer:joined {B}
  A->>A: ensureConnection()<br/>createDataChannel("airbridge-data", ordered)
  A->>A: createOffer() / setLocalDescription()
  A->>S: signal:offer → B
  S-->>B: signal:offer (fromPeerId: A)
  B->>B: ensureConnection()<br/>setRemoteDescription(offer)<br/>createAnswer() / setLocalDescription()
  B->>S: signal:answer → A
  S-->>A: signal:answer
  A->>A: setRemoteDescription(answer)

  par Trickle ICE（雙向）
    A->>S: signal:ice-candidate → B
    S-->>B: addIceCandidate()
  and
    B->>S: signal:ice-candidate → A
    S-->>A: addIceCandidate()
  end

  Note over A,B: ICE connected → DTLS → SCTP
  B-->>B: ondatachannel → attachDataChannel()
  A-->>A: channel open → stage = webrtc-connected
  B-->>B: channel open → stage = webrtc-connected
```

### 處理順序的注意事項

- `SignalingClient` 把收到的訊息排進佇列，**上一則的 async 處理完成後才處理下一則**；處理函式丟出的錯誤會被接住並交給 `onError`，不會讓後面的訊息卡住。
- remote description 還沒設定好之前收到的 ICE candidate，先暫存在 `AirBridgePeer.pendingRemoteCandidates`，`setRemoteDescription` 之後再一次加入。
- 每次配對（建立者收到 `peer:joined`、加入者收到 `signal:offer`）都建立**全新的** `RTCPeerConnection`，舊連線先關閉。
- 舊連線、舊 DataChannel 晚到的事件，以及來自舊配對對象（`fromPeerId` 不是目前的 `remotePeerId`）的 answer / candidate 都會被忽略。
- `handlePeerJoined` / `handleOffer` / `handleAnswer` 失敗時，畫面進入 `webrtc-failed` 並顯示錯誤；單一 ICE candidate 加入失敗只顯示錯誤，不直接判定失敗。
- `iceConnectionState` 變成 `disconnected` 時進入 `webrtc-reconnecting`，等最多 `ICE_DISCONNECTED_GRACE_MS`（10 秒）：期間恢復成 `connected` / `completed` 就回到 `webrtc-connected`，傳輸繼續；逾時仍是 `disconnected` 才判定 `webrtc-failed` 並把未完成的傳輸標示失敗。`failed` 仍然立即判定失敗（2026-12-09 起，ROADMAP P1-9）。
- 沒有 ICE restart：寬限期只等瀏覽器自己恢復，不會主動重新協商。

## 7. 前端連線狀態

`ConnectionStage`（`packages/shared`）：

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> signaling_connecting: 按建立 / 加入
  signaling_connecting --> signaling_ready: WebSocket open
  signaling_ready --> peer_waiting: 建房成功 / 等待確認 / 已被允許
  peer_waiting --> webrtc_connecting: 對方加入（建立者）/ 收到 offer（加入者）
  webrtc_connecting --> webrtc_connected: DataChannel open
  webrtc_connecting --> webrtc_failed: connectionState failed
  webrtc_connected --> webrtc_reconnecting: ICE disconnected
  webrtc_reconnecting --> webrtc_connected: 10 秒內 ICE 恢復
  webrtc_reconnecting --> webrtc_failed: 10 秒逾時、ICE failed
  webrtc_connected --> webrtc_failed: ICE failed、DataChannel close
  webrtc_connected --> peer_waiting: 對方離開（收到 peer-leaving，或 signaling 通知離開後 P2P 也失敗）
  peer_waiting --> idle: 致命的房間錯誤、signaling 斷線
  webrtc_failed --> idle: P2P 中斷且 signaling 已關閉
  webrtc_failed --> signaling_connecting: 使用者重新建立 / 加入
```

「已連線、可以傳送」（`webrtc-connected`）**只**由 DataChannel 的 `open` 事件決定。ICE `connected` 只代表網路路徑接通，此時若 DataChannel 還沒開，狀態維持 `webrtc-connecting`；短暫中斷後 ICE 恢復且 DataChannel 仍開著，則回到 `webrtc-connected`。

## 8. 資料傳輸協定（DataChannel）

DataChannel 設定：label `airbridge-data`、`ordered: true`、可靠傳輸（未設定 `maxRetransmits`），`binaryType = "arraybuffer"`。

### 8.1 控制訊息（JSON 字串）

| type | 欄位 | 用途 |
| --- | --- | --- |
| `text` | `transferId`、`text`、`createdAt` | 一則文字訊息 |
| `file-meta` | `transferId`、`name`、`size`、`mimeType`、`kind`（`image` / `file`） | 開始一個檔案傳輸 |
| `file-complete` | `transferId` | 檔案全部送完（傳送端 → 接收端） |
| `file-ack` | `transferId` | 接收端已完整收到並核對大小（接收端 → 傳送端）；2026-12-07 新增 |
| `transfer-error` | `transferId`、`message` | 任一方中止傳輸時通知對方：接收端拒收或檔案不完整、傳送端中途失敗 |
| `peer-leaving` | （無） | 頁面關閉（`pagehide`）時通知對方「我要離開了」，對方不用等斷線寬限期；2026-12-09 新增 |

### 8.2 檔案 chunk（二進位）

```text
| 0 ........................ 35 | 36 ............................ |
|  transferId（ASCII，36 bytes） |  檔案內容（最多 64 KiB）         |
```

- `FILE_CHUNK_SIZE = 64 * 1024`，加上 36 bytes 標頭後每則訊息 65,572 bytes。
- `transferId` 是 UUID（36 字元）。若瀏覽器沒有 Web Crypto，會改用 `fallback-…` 格式，長度可能超過 36 而被截斷，導致接收端對不上（極少發生）。

### 8.3 傳送與流量控制

```mermaid
flowchart TD
  start["sendFile(file)"] --> check{"channel open?<br/>size ≤ 100MB?"}
  check -- 否 --> err["throw → onError"]
  check -- 是 --> meta["送 file-meta"]
  meta --> loop{"offset < size?"}
  loop -- 是 --> slice["file.slice(offset, +64KB).arrayBuffer()"]
  slice --> wait{"bufferedAmount > 1MB?"}
  wait -- 是 --> block["等 bufferedamountlow 事件<br/>或每 60ms 輪詢 ≤ 256KB"]
  block --> send
  wait -- 否 --> send["channel.send(36B 標頭 + chunk)"]
  send --> progress["更新進度（狀態維持 sending）<br/>中途斷線或對方拒收則標示 failed"]
  progress --> loop
  loop -- 否 --> done["送 file-complete<br/>狀態改為 confirming"]
  done --> ack{"30 秒內收到 file-ack?"}
  ack -- 是 --> ok["標示 completed"]
  ack -- 否 --> fail["標示 failed"]
```

傳送端的進度條只代表「已經交給 DataChannel」。送完 `file-complete` 後進入 `confirming`，收到接收端的 `file-ack` 才標示 `completed`；`FILE_ACK_TIMEOUT_MS`（30 秒）內沒收到、連線中斷、或收到 `transfer-error`，都標示 `failed`。

| 常數 | 值 |
| --- | --- |
| `MAX_FILE_SIZE_BYTES` | 100 MiB |
| `FILE_CHUNK_SIZE` | 64 KiB |
| `BUFFERED_AMOUNT_HIGH_WATER_MARK` | 1 MiB |
| `BUFFERED_AMOUNT_LOW_THRESHOLD` | 256 KiB |
| `FILE_ACK_TIMEOUT_MS` | 30 秒 |

多個檔案依序傳送（`handleFileInput` 逐一 `await`）。

### 8.4 接收

1. 收到控制訊息：先檢查 JSON 格式與各欄位型別，不正確就忽略並顯示錯誤。
2. 收到 `file-meta`：檢查 `size` 介於 0 與 `MAX_FILE_SIZE_BYTES` 之間、`transferId` 沒有重複、同時接收中的檔案不超過 4 個、宣告大小總和不超過 `MAX_FILE_SIZE_BYTES`（100 MiB）；通過才在 `incomingTransfers` 建立紀錄，否則列表顯示失敗並回送 `transfer-error`。
3. 收到 chunk：依標頭的 `transferId` 找到紀錄，累計大小若會超過 `file-meta` 宣告的 `size`，就停止接收並回送 `transfer-error`；否則放進 `pendingChunks`；每累積 8 MiB（`RECEIVE_BLOB_FLUSH_BYTES`）就合併成一個 `Blob` 片段放進 `blobParts`，降低記憶體峰值。進度只在百分比改變時更新畫面（傳送端也一樣）。
4. 收到 `file-complete`：實際收到的位元組數必須**剛好等於** `size`，否則標示失敗並回送 `transfer-error`；通過才把剩下的 chunk 合併，再把所有 `Blob` 片段組成完整的 `Blob`（以 Blob 組 Blob 不會再複製資料），用 `URL.createObjectURL()` 產生下載連結（圖片同時作為預覽），然後回送 `file-ack`。

傳送端收到對方的 `transfer-error` 時，會停止還在進行的傳送迴圈。傳送迴圈也會檢查 DataChannel 是否還是同一條且為 open，中途斷線時把該項目標為失敗，而不是誤標為完成。

Object URL 的釋放：

- 接收檔案的 Object URL 總量超過 100 MiB（`MAX_RETAINED_RECEIVED_BYTES`，只在前端）時，從最舊的檔案開始 `revokeObjectURL()`，列表上註明「已釋放，請對方重新傳送」。至少保留最新的一個。
- 頁面卸載時全部釋放。

限制：

- 整個檔案在接收端記憶體中保存兩份（chunk 陣列複製後再組成 Blob），傳送端用 `file.slice()` 逐塊讀取。
- 文字訊息沒有 ACK：送出就標示 completed（只有一則訊息，DataChannel 本身是可靠傳輸）。
- 相容性：舊版前端不會回送 `file-ack`。新版傳送端對上還開著舊版頁面的接收端時，檔案其實收到了，但傳送端 30 秒後會顯示失敗；重新整理頁面即可。

## 9. 關鍵技術選擇與取捨

| 選擇 | 優點 | 缺點 |
| --- | --- | --- |
| 純 WebRTC，沒有 TURN | 檔案不經伺服器；伺服器成本極低 | 對稱 NAT、企業 / 校園網路可能完全連不上 |
| Cloudflare Durable Object 一房一實例 | 房間狀態天然隔離，不需要資料庫；用 `idFromName(roomCode)` 直接定位 | 綁定 Cloudflare；目前使用一般 WebSocket API（`accept()`），非 Hibernation API，連線期間 DO 持續佔用 |
| 6 位數字房號 | 好念、好輸入，手機數字鍵盤即可 | 只有 10⁶ 種組合，必須靠「建立者確認」、短有效期與拒絕上限補強 |
| 建立者確認加入 | 猜中房號也進不來；可核對裝置代號 | 多一步操作；加入請求可被拿來騷擾 / 佔位 |
| 只有建立者送 offer | 避免 glare，邏輯簡單 | 角色必須正確；重新配對時需要重建連線 |
| 有序可靠 DataChannel + 自訂分塊 | 不需要自己做重傳或排序 | 單一通道；大量資料時文字訊息會排在檔案後面 |
| 整檔放記憶體 | 實作簡單 | 無法支援大檔案 |
| shared 套件以 TS 原始碼共用 | 型別在兩端一致，不需要建置步驟 | 依賴 workspace symlink 與 `transpilePackages`，套件未在 `package.json` 宣告相依 |
