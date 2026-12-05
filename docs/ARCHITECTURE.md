# AirBridge 技術架構

> 依據 `six-digit-room-code` 分支（2026-12-06）的程式碼整理。行號可能隨後續修改而變動，以函式名稱為準。

## 1. 技術棧

| 層 | 技術 | 版本（`package-lock.json` 實際安裝版本） |
| --- | --- | --- |
| 語言 | TypeScript（strict） | 5.9.3 |
| 前端框架 | Next.js App Router + React | Next 15.5.14、React 19.2.4 |
| Signaling | Cloudflare Workers + Durable Objects | Wrangler 4.77.0、`@cloudflare/workers-types` 4.20260317.1 |
| P2P 傳輸 | 瀏覽器原生 WebRTC `RTCPeerConnection` + `RTCDataChannel` | — |
| NAT 穿透 | Google 公開 STUN（`stun.l.google.com:19302`、`stun1…`） | — |
| 套件管理 | npm workspaces | — |

沒有使用任何 UI 函式庫、狀態管理函式庫或 WebRTC 包裝函式庫。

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
│   │   │   ├── config.ts             # SIGNALING_URL、狀態文案、錯誤代碼文案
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

## 5. 房間配對流程

### 5.1 訊息一覽

**Client → Server（`SignalingClientMessage`）**

| type | 用途 |
| --- | --- |
| `room:create` | 建立者註冊房間 |
| `room:join` | 加入者請求加入 |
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
| `peer:joined` / `peer:left` | 對方進入 / 離開 |
| `signal:*` | 轉送的 signal，`fromPeerId` 由伺服器依連線填入 |
| `room:error` | 帶 `RoomErrorCode`，前端在 `lib/config.ts` 的 `ROOM_ERROR_COPY` 對應中文文案 |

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

### 5.3 Signaling 伺服器的檢查規則

`apps/signaling/src/index.ts`：

- Worker 入口與 DO 都會用 `isValidRoomCode()` 檢查房號必須是 6 位數字，否則回 400。
- 連上 WebSocket 後 10 秒內沒有送 `room:create` / `room:join` 就斷線（`REGISTER_TIMEOUT_MS`）。
- 單則訊息超過 64K 字元（`MAX_SIGNALING_MESSAGE_CHARS`）就斷線。
- `join:decision` 只接受建立者那條連線送出的。
- `signal:*` 的寄件者以 `getPeerIdBySocket(socket)` 為準；訊息內的 `fromPeerId` 不一致就回 `forbidden`。
- `touch()` 只在真正有活動時更新（建立、核准、轉送、離開），失敗的加入嘗試不會延長房間壽命。

### 5.4 房間有效期

| 情況 | 有效期 | 常數 |
| --- | --- | --- |
| 只有建立者、尚未配對 | 最後活動後 5 分鐘 | `ROOM_WAITING_TTL_MS` |
| 兩人都在 | 最後活動後 15 分鐘 | `ROOM_IDLE_TTL_MS` |
| 待確認的加入請求 | 60 秒 | `JOIN_REQUEST_TIMEOUT_MS` |

到期時 `alarm()` 呼叫 `closeRoom("room-expired")`。前端若已是 `webrtc-connected`，會忽略 `room-expired` 與 signaling 斷線，P2P 傳輸不受影響。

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

- `SignalingClient` 收到訊息後以 `void onMessage(message)` 呼叫非同步處理函式，**訊息之間沒有排隊**。offer / answer 之後緊接著到達的 ICE candidate，是靠瀏覽器 `RTCPeerConnection` 內部的 operations chain 依序執行，才不會在 remote description 設好之前執行 `addIceCandidate`。
- 若 `connection` 為 `null`（例如剛被 `resetPeerState()`），收到的 ICE candidate 會被直接丟棄，沒有暫存佇列。
- `handleOffer` / `handleAnswer` / `addIceCandidate` 的例外沒有被捕捉，失敗時畫面會停在「WebRTC 建立中」。
- 沒有 ICE restart；`iceConnectionState` 變成 `disconnected` 就直接視為失敗。

這些都列在 [ROADMAP.md](ROADMAP.md)。

## 7. 前端連線狀態

`ConnectionStage`（`packages/shared`）：

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> signaling_connecting: 按建立 / 加入
  signaling_connecting --> signaling_ready: WebSocket open
  signaling_ready --> peer_waiting: 建房成功 / 等待確認 / 已被允許
  peer_waiting --> webrtc_connecting: 對方加入（建立者）/ 收到 offer（加入者）
  webrtc_connecting --> webrtc_connected: DataChannel open 或 ICE connected
  webrtc_connecting --> webrtc_failed: connectionState failed
  webrtc_connected --> webrtc_failed: ICE disconnected/failed、DataChannel close
  webrtc_connected --> peer_waiting: 對方離開
  peer_waiting --> idle: 致命的房間錯誤、signaling 斷線
  webrtc_failed --> signaling_connecting: 使用者重新建立 / 加入
```

> 注意：目前 `ICE connected` 也會把狀態設為 `webrtc-connected`，但此時 DataChannel 可能還沒開啟（已確認 bug，ROADMAP P0-2）。

## 8. 資料傳輸協定（DataChannel）

DataChannel 設定：label `airbridge-data`、`ordered: true`、可靠傳輸（未設定 `maxRetransmits`），`binaryType = "arraybuffer"`。

### 8.1 控制訊息（JSON 字串）

| type | 欄位 | 用途 |
| --- | --- | --- |
| `text` | `transferId`、`text`、`createdAt` | 一則文字訊息 |
| `file-meta` | `transferId`、`name`、`size`、`mimeType`、`kind`（`image` / `file`） | 開始一個檔案傳輸 |
| `file-complete` | `transferId` | 檔案全部送完 |
| `transfer-error` | `transferId`、`message` | 型別已定義、接收端會處理，但**目前沒有任何傳送端程式會送出** |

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
  start["sendFile(file)"] --> check{"channel open?<br/>size ≤ 10MB?"}
  check -- 否 --> err["throw → onError"]
  check -- 是 --> meta["送 file-meta"]
  meta --> loop{"offset < size?"}
  loop -- 是 --> slice["file.slice(offset, +64KB).arrayBuffer()"]
  slice --> wait{"bufferedAmount > 1MB?"}
  wait -- 是 --> block["等 bufferedamountlow 事件<br/>或每 60ms 輪詢 ≤ 256KB"]
  block --> send
  wait -- 否 --> send["channel.send(36B 標頭 + chunk)"]
  send --> progress["更新進度；最後一塊時標示 completed"]
  progress --> loop
  loop -- 否 --> done["送 file-complete"]
```

| 常數 | 值 |
| --- | --- |
| `MAX_FILE_SIZE_BYTES` | 10 MiB |
| `FILE_CHUNK_SIZE` | 64 KiB |
| `BUFFERED_AMOUNT_HIGH_WATER_MARK` | 1 MiB |
| `BUFFERED_AMOUNT_LOW_THRESHOLD` | 256 KiB |

多個檔案依序傳送（`handleFileInput` 逐一 `await`）。

### 8.4 接收

1. 收到 `file-meta`：在 `incomingTransfers` 建立紀錄，列表新增一筆 `receiving`。
2. 收到 chunk：依標頭的 `transferId` 找到紀錄，把內容 push 進 `chunks` 陣列，更新進度。
3. 收到 `file-complete`：把所有 chunk 組成 `Blob`，用 `URL.createObjectURL()` 產生下載連結（圖片同時作為預覽）。

限制：

- 整個檔案在接收端記憶體中保存兩份（chunk 陣列複製後再組成 Blob），傳送端用 `file.slice()` 逐塊讀取。
- 接收端不檢查 `size` 上限，也不比對實際收到的位元組數是否等於 `size`。
- Object URL 從未 `revokeObjectURL()`。
- 沒有 ACK：傳送端在最後一塊放入緩衝區時就標示 completed。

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
