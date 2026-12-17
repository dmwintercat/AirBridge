# AirBridge Roadmap 與品質評估

> 依據 2026-12-06 的 `six-digit-room-code` 分支整理。本文件只做分析與規劃，**沒有修改任何功能**。
>
> 每個問題都標示了證據來源：
>
> - **實測**：本次實際執行重現（同機兩分頁的內建瀏覽器 + 本機 `wrangler dev` + Node WebSocket 腳本）。
> - **程式碼**：從程式碼路徑推導，尚未實際重現。

## 原則

AirBridge 的價值在於**輕量、免安裝、不經伺服器**。新增功能前先問：它會不會讓使用流程變複雜、讓伺服器開始保存資料，或大幅增加維護成本？優先順序是**可靠 > 安全 > 易用 > 新功能**。

---

## 一、品質評估

### 1.1 已確認的 Bug

| # | 問題 | 證據 | 影響 |
| --- | --- | --- | --- |
| B1（✅ 2026-12-07 已修正，P0-1） | 加入者離開後，新裝置重新加入同一房間時配對失敗。`peer:left` 沒有重置建立者的 `RTCPeerConnection`，`handlePeerJoined()` 沿用舊連線與舊 DataChannel 重新 offer | 實測：建立者停在「WebRTC 建立中」並出現「DataChannel 發生錯誤」 | 加入者重新整理頁面後就無法再連上，只能整個重建房間 |
| B2（✅ 2026-12-07 已修正，P0-2） | ICE 連上（`iceConnectionState = connected`）時就把狀態設為 `webrtc-connected` 並開放傳送，但 DataChannel 可能還沒開啟，或根本開不起來 | 實測：B1 情境中加入者顯示「P2P 已連線」、傳送框可用，實際上無法傳輸 | 使用者以為可以傳，按下後只得到錯誤 |
| B3（✅ 2026-12-07 已修正，P0-3） | 建立者離開後，加入者留在 Durable Object 的 `sessions` 中，畫面卡在「等待另一台裝置」，直到房間逾時（最長 15 分鐘）。若此時剛好有人用同一房號建立房間，會與殘留的加入者共處一房，之後所有加入者都會收到 `room-full` | 實測（Node 腳本） | 加入者沒有明確的失敗提示；房號碰撞時會產生錯亂的房間 |
| B4（✅ 2026-12-07 已修正，P0-4） | SSR hydration mismatch：`useState(() => createPeerId())` 在伺服器與瀏覽器各產生一次隨機 ID，「裝置代號」與「Peer ID」文字不一致 | 實測：每次載入 console 都有 `Hydration failed` 錯誤 | React 會丟掉伺服器 HTML 重新渲染；開發時 console 有錯誤，也可能掩蓋其他問題 |
| B5（✅ 2026-12-10 已修正，P1-6） | `npm run lint:web` 無法執行：沒有 ESLint 設定與相依，`next lint` 會跳出互動精靈 | 實測 | 沒有任何靜態檢查 |
| B6（✅ 2026-12-07 已修正，P0-7） | 接收端產生的 Object URL 從未 `URL.revokeObjectURL()` | 程式碼 | 長時間使用、收多個檔案時記憶體只增不減（10MB 上限下影響有限） |
| B7（✅ 2026-12-07 已修正，P1-3） | 傳送端在最後一塊放進緩衝區時就標示 `completed`，沒有接收端確認 | 程式碼 | 連線在緩衝區清空前中斷時，傳送端顯示成功、接收端實際失敗 |
| B8（✅ 2026-12-07 已修正，P0-5） | `SignalingClient` 以 `void onMessage()` 呼叫非同步處理；`handleOffer` / `handleAnswer` / `addIceCandidate` 的例外沒有被捕捉 | 程式碼 | SDP 或 candidate 處理失敗時沒有錯誤提示，畫面停在「WebRTC 建立中」 |
| B9（✅ 2026-12-07 已修正，P0-1） | 加入者離開時，建立者畫面最後顯示「連線失敗 / DataChannel 已關閉」，而不是「對方已離開」 | 實測 | 訊息誤導（DataChannel `close` 事件蓋掉 `peer:left` 的狀態） |

### 1.2 潛在風險

**WebRTC 連線與競態條件**

- ~~訊息處理沒有排隊、ICE candidate 可能被丟棄~~：2026-12-07 P0-5 已改為依序處理並暫存 candidate。
- ~~`disconnected` 被當成失敗~~：2026-12-09 P1-9 已改為 10 秒寬限期。
- **沒有 ICE restart 或重連**。（程式碼）
- **Glare**：只有建立者送 offer，已避免。

**檔案傳輸**

- **記憶體**：接收端仍然把整個檔案留在記憶體（Blob）。2026-12-09 起每 8 MiB 先合併成 Blob 片段，組裝時不再複製一份，峰值約為檔案大小再加幾 MB；但 iPhone Safari 能否承受 100MB **未驗證**。傳送端逐塊讀檔沒問題。（程式碼）
- ~~接收端沒有任何限制、JSON 解析沒有 try/catch~~：2026-12-07 P0-6 已修正。
- **訊息大小相容性**：每則二進位訊息 65,572 bytes，略大於 64 KiB。部分瀏覽器或舊版本的 SCTP `maxMessageSize` 可能是 65,536，跨瀏覽器（尤其 Safari）未驗證。（程式碼）
- ~~`transfer-error` 從未被送出~~：2026-12-07 起雙方中止傳輸時都會送出（P0-6、P1-3）。

**網路相容性**

- 沒有 TURN：對稱 NAT、多數企業網路、部分行動網路下可能無法建立 P2P。這是目前最大的「實際能不能用」風險。
- 2026-12-07 使用者實測：手機行動網路 ↔ 電腦 Wi-Fi、iPhone Safari 可以使用。企業 / 校園網路、Android、Firefox 仍未測試，所以 TURN 暫時維持原本的優先序。

**6 位數字房號的安全性**

| 風險 | 分析 | 現有緩解 |
| --- | --- | --- |
| 碰撞 | 10⁶ 種組合。同時有 N 個房間在等待時，新房號撞到的機率約 N / 10⁶ | Server 回 `room-exists`，前端自動換碼，最多重試 5 次（✅ server 端實測） |
| 過期 | 房號在等待中 5 分鐘、配對後閒置 15 分鐘後失效；DO 狀態只在記憶體 | 失敗的加入嘗試不延長房間壽命 |
| 暴力猜測 | Worker 沒有 rate limit，攻擊者可大量嘗試。`room-not-found` 與其他回應不同，可以用來**探測哪些房號正在使用** | 猜中也只能送出加入請求，需要建立者按允許；拒絕 3 次房間關閉 |
| 騷擾 / 佔位 | 同時只允許一個待確認請求。逾時（60 秒）**不計入**拒絕次數，攻擊者可以反覆送出請求並放著不動，讓真正的加入者一直收到 `room-busy` | 無 |
| 社交工程 | 使用者可能不核對裝置代號就按允許 | 畫面有提示文字 |

**Signaling Server 安全性**

- 沒有 Origin 檢查：任何網站都能使用你的 Worker 當 signaling。
- 沒有依 IP 的 rate limit、連線數限制。
- `signal:*` 的 `payload` 內容沒有驗證（只有 64K 字元的整體上限）。
- 使用一般 WebSocket API（`accept()`），非 Hibernation API：連線期間 DO 持續佔用，被大量開連線時成本較高。
- 已做到：寄件者以連線判斷、未確認者不能轉送、只有建立者能決定、訊息大小上限、註冊逾時。

**使用者隱私**

- 檔案內容不經伺服器，DataChannel 由 DTLS 加密。
- IP 位址會暴露給：對方裝置（ICE candidate）、Google STUN、Cloudflare。瀏覽器通常會以 mDNS 隱藏區網 IP。
- 裝置代號來自 peerId，不是 DTLS 憑證指紋，**無法防止 signaling 伺服器本身做中間人攻擊**。對自架 signaling 的情境可接受，但不能宣稱為端對端驗證。
- 伺服器沒有寫任何 log，但 Cloudflare 平台本身的請求紀錄不在本專案控制範圍。

**程式碼品質與可維護性**

- 優點：模組分工清楚（UI / signaling client / peer / protocol / shared），型別嚴格（`strict: true`），共用型別讓前後端訊息格式一致，大量中文註解利於學習。
- `airbridge-client.tsx` 約 710 行，UI 與連線狀態機混在同一個元件。
- `@airbridge/shared` 沒有在 `apps/web`、`apps/signaling` 的 `package.json` 宣告為相依，依賴 workspace hoisting。
- `apps/web/tsconfig.json` 沒有 extend `tsconfig.base.json`，兩邊設定可能漂移。
- 部分檔案開頭有 UTF-8 BOM，風格不一致（不影響建置）。
- 沒有測試、沒有 CI、lint 無法執行。

**UI/UX 與裝置相容性**

- 流程清楚：步驟說明、「下一步」提示、傳送前的停用狀態都有。
- 缺少「離開房間」按鈕、QR Code、傳輸取消。
- 非 HTTPS 下「複製分享連結」靜默失敗。
- 只有繁體中文介面。
- 手機排版、iOS Safari 下載行為、拖放在觸控裝置上的行為都未驗證。

**正式部署可行性**

- Signaling：已部署在 Cloudflare Workers（2026-12-07 更新為本分支版本）。缺 Origin 檢查與 rate limit。
- 前端：已部署在 Vercel（2026-12-07 更新為本分支版本），用 CLI 手動部署，步驟記在 `docs/DEVELOPMENT.md`。
- 整體：P0 已修完（2026-12-07）。公開給他人使用前，還需要完成「四、公開上線計畫」的必要項目。

---

## 二、後續開發計劃

難度：低（< 半天）、中（1–3 天）、高（> 3 天）。

### P0：必須修復的 Bug、安全與可靠性問題

#### P0-1 重新配對時重建 RTCPeerConnection

- **目前狀態**：✅ 已修正（2026-12-07）。每次配對都建立新的 `RTCPeerConnection`；舊連線事件以 `isCurrent()` 忽略；`peer:left` 時重置連線（同時修正 B9 的錯誤訊息）。本機兩分頁驗證：加入者離開 → 新分頁加入 → 文字與 3MB 檔案（SHA-256 一致）成功。已部署（2026-12-07）。
- **修改原因**：加入者重新整理或網路斷線後無法重新加入，是最常見的實際使用情境。
- **預期收益**：同一房間可以重複配對，不用重建房間。
- **主要模組**：`apps/web/app/ui/airbridge-client.tsx`（`peer:left` 處理）、`apps/web/lib/webrtc/airbridge-peer.ts`（`handlePeerJoined` 前先 `resetPeerState()`）。
- **實現難度**：低。
- **技術風險**：低。要注意舊連線事件晚到時不要覆蓋新狀態（可比照 `SignalingClient.isCurrent()` 的做法）。

#### P0-2 只在 DataChannel open 時視為已連線

- **目前狀態**：✅ 已修正（2026-12-07）。`webrtc-connected` 只由 DataChannel `open` 觸發；ICE 恢復時若 DataChannel 仍開著則回到已連線。原錯誤情境由 B1 觸發，修好後無法重現，此項只做程式碼檢查。已部署（2026-12-07）。
- **修改原因**：ICE 連上不代表可以傳資料。
- **預期收益**：「P2P 已連線」與「可以傳送」一致。
- **主要模組**：`apps/web/lib/webrtc/airbridge-peer.ts`（`iceconnectionstatechange` 處理）。
- **實現難度**：低。
- **技術風險**：低。

#### P0-3 建立者離開時關閉房間

- **目前狀態**：✅ 已修正（2026-12-07）。建立者離開時 `closeRoom("room-closed")`；前端若已 P2P 連線先保留，P2P 也斷掉時回到初始畫面。Node 腳本（24/24）與本機兩分頁驗證。已部署（2026-12-07）。
- **修改原因**：沒有建立者的房間無法再核准任何人，殘留的加入者只會卡住，還可能與新房間混在一起。
- **預期收益**：加入者立即看到「建立房間的裝置已離開」（`room-closed`，前端文案已存在）。
- **主要模組**：`apps/signaling/src/index.ts`（`handleClose` 在建立者離開時呼叫 `closeRoom("room-closed")`）。
- **實現難度**：低。
- **技術風險**：低。若已經 P2P 連線，前端要決定是否忽略此錯誤（目前 `room-closed` 會讓前端離開房間並中斷 P2P，需要比照 `room-expired` 的處理）。

#### P0-4 修正 hydration mismatch

- **目前狀態**：✅ 已修正（2026-12-07）。peerId 改在 `useEffect` 產生，產生前停用建立 / 加入按鈕。本機 production build 載入時 console 沒有錯誤。已部署（2026-12-07）。
- **修改原因**：每次載入都有 console 錯誤，會掩蓋真正的問題。
- **預期收益**：乾淨的 console，避免不必要的重新渲染。
- **主要模組**：`apps/web/app/ui/airbridge-client.tsx`（peerId 改在 `useEffect` 產生，或讓元件只在瀏覽器渲染）。
- **實現難度**：低。
- **技術風險**：低。peerId 在 effect 之前會是空字串，需確認 `SignalingClient` / `AirBridgePeer` 的建立時機。

#### P0-5 非同步 signaling 處理的錯誤處理

- **目前狀態**：✅ 已修正（2026-12-07）。`SignalingClient` 依序處理訊息並接住錯誤；協商失敗時進入 `webrtc-failed` 並顯示錯誤；新增 ICE candidate 暫存佇列；忽略舊配對對象的 answer / candidate。失敗情境只做程式碼檢查。
- **修改原因**：SDP / ICE 失敗時使用者看不到任何訊息。
- **預期收益**：失敗時顯示錯誤並進入 `webrtc-failed`，使用者知道要重試。
- **主要模組**：`apps/web/lib/signaling-client.ts`、`apps/web/app/ui/airbridge-client.tsx`。可順便加入「remote description 設好前先暫存 ICE candidate」的佇列。
- **實現難度**：低。
- **技術風險**：低。

#### P0-6 接收端輸入驗證

- **目前狀態**：✅ 已修正（2026-12-07）。檢查 JSON 格式與欄位型別、`size` 上限、重複 `transferId`、同時接收數（4 個）、累計大小不得超過宣告值、完成時大小必須相符；拒收時回送 `transfer-error`，傳送端收到後停止傳送。只做程式碼檢查，未以惡意資料實測。
- **修改原因**：接收端完全信任對方送來的 `size` 與資料量，JSON 解析也沒有保護。
- **預期收益**：避免記憶體被耗盡與未處理的例外。
- **主要模組**：`apps/web/lib/webrtc/data-channel-protocol.ts`（檢查 `size ≤ MAX_FILE_SIZE_BYTES`、`receivedBytes ≤ size`、完成時 `receivedBytes === size`、JSON `try/catch`）。
- **實現難度**：低。
- **技術風險**：低。

#### P0-7 釋放 Object URL

- **目前狀態**：✅ 已修正（2026-12-07）。保留的接收檔案超過 100 MiB 時從最舊的開始釋放並在列表註明；頁面卸載時全部釋放。離開房間時**不**釋放，避免使用者還沒下載就失效。未實際測試釋放情境。
- **修改原因**：記憶體洩漏。
- **預期收益**：長時間使用不會累積記憶體。
- **主要模組**：`data-channel-protocol.ts`、`airbridge-client.tsx`（離開房間或卸載時 revoke）。
- **實現難度**：低。
- **技術風險**：低。要注意使用者還沒下載就 revoke 的時機。

### P1：正式公開前應完成

#### P1-1 Signaling 防護：Origin 檢查與 rate limit

- **目前狀態**：🟡 2026-12-10 已實作，2026-12-10 已部署：正式環境 Origin 檢查已確認（其他網站 403、正式網址 101），正式網址兩分頁傳 5MB 成功。
  - Origin 白名單 `ALLOWED_ORIGINS`（`wrangler.toml` 的 `[vars]`）：正式網址與 `localhost:3000`、`127.0.0.1:3000`。沒帶 Origin 的請求放行。
  - Cloudflare Rate Limiting binding `CONNECT_RATE_LIMITER`：同一個 IP 每 60 秒最多 30 條連線；超過時送 `rate-limited` 再關閉。
  - 每條連線 10 秒內最多 100 則訊息，超過就斷線。
  - 新錯誤代碼 `rate-limited` 與中文文案。
  - 驗證：signaling 整合測試（本機 Worker）涵蓋白名單、IP 頻率限制、訊息灌爆。部署時 Rate Limiting binding 已成功建立；正式環境的頻率限制未實測。
- **原本狀態**：未實現。
- **修改原因**：防止他人盜用 Worker、降低暴力猜測與房號探測。
- **預期收益**：可控的成本與基本的濫用防護。
- **主要模組**：`apps/signaling/src/index.ts`（Worker `fetch` 檢查 `Origin` 白名單；使用 Cloudflare Rate Limiting binding 或 DO 計數）、`wrangler.toml`。可順便檢查 `signal:*` 的 `payload` 格式（目前只有 64K 字元的整體上限）。
- **注意**：Origin 檢查只能擋住「別的網站」盜用，擋不住自己寫腳本連線的人，所以 rate limit 是必要的一半。
- **實現難度**：中。
- **技術風險**：中。白名單要能設定（例如 `vars`），本地開發要放行 localhost。

#### P1-2 限制加入請求的騷擾與佔位

- **目前狀態**：🟡 2026-12-10 已實作並部署。加入請求逾時（60 秒沒人處理）也計入拒絕次數，累計 3 次（`MAX_JOIN_REJECTIONS`）就關閉房間；`room-locked` 文案改為「被拒絕或逾時太多次」。拒絕 3 次的情境有整合測試；逾時的情境要等 3 分鐘，只做程式碼檢查。「房號是否存在」的資訊外洩沒有處理，靠 P1-1 的頻率限制降低探測速度。
- **原本狀態**：未實現。
- **修改原因**：逾時不計入拒絕次數，攻擊者可讓房間一直 `room-busy`。
- **預期收益**：真正的加入者不會被擋住。
- **主要模組**：`apps/signaling/src/index.ts`（逾時也計入、或縮短逾時、或限制每個房間的總請求次數）、`packages/shared`（常數）。
- **可一併評估**：減少「房號是否存在」的資訊外洩（目前 `room-not-found` 與 `room-busy` 等回應不同，可用來探測使用中的房號）；主要靠 P1-1 的 rate limit 降低探測速度。
- **實現難度**：低。
- **技術風險**：低。要在安全與「建立者剛好沒看螢幕」的體驗之間取捨。

#### P1-3 傳輸完成確認（ACK）

- **目前狀態**：✅ 已完成（2026-12-07）。新增 `file-ack` 訊息與 `confirming` 狀態；傳送端收到 ACK 才標示完成，30 秒逾時或連線中斷則標示失敗；接收端檔案不完整、傳送端中途失敗時都會送 `transfer-error` 通知對方。本機兩分頁驗證：8MB 檔案狀態依序為 sending → confirming → completed 且 SHA-256 一致；傳到 24% 時接收端離開，傳送端顯示失敗。ACK 逾時情境只做程式碼檢查。2026-12-08 已部署，正式網址驗證 5MB 檔案成功。
- **修改原因**：傳送端的「completed」目前不可信。
- **預期收益**：兩端狀態一致；傳送端失敗時送出 `transfer-error` 讓接收端知道。
- **主要模組**：`packages/shared`（新增 `file-ack` 訊息型別）、`data-channel-protocol.ts`。
- **實現難度**：低～中。
- **技術風險**：低。

#### P1-4 TURN 支援（可選設定）

- **目前狀態**：未實現。
- **修改原因**：沒有 TURN 時跨網路成功率無法保證，是「實際能不能用」的最大變數。
- **預期收益**：在嚴格 NAT 下也能連線。
- **主要模組**：`packages/shared`（`STUN_SERVERS` 改為可設定）、`apps/web/lib/config.ts`、可能需要 signaling 端發放短期 TURN 憑證。
- **實現難度**：中。
- **技術風險**：中。TURN 會中轉加密後的流量並產生費用，與「接近免費」的目標衝突。建議做成**選用設定**，預設關閉，並在文件說明。

#### P1-5 自動化測試與 CI

- **目前狀態**：🟡 2026-12-10 大部分完成。
  - Vitest（根目錄 `npm test`）：shared 純函式、`DataChannelProtocol`（假的 DataChannel，涵蓋 ACK、拒收、大小檢查、斷線等）、signaling 整合測試（`unstable_startWorker` 啟動本機 Worker + DO）。共 38 項。
  - GitHub Actions：typecheck、lint、test、兩個 build。在乾淨的 checkout 本機照步驟跑過；GitHub 上實際執行未驗證（分支尚未 push）。
  - **未做**：瀏覽器 E2E（Playwright 開兩個 context 測真正的 WebRTC 與 UI）。
- **原本狀態**：沒有任何測試。
- **修改原因**：連線流程容易因小改動而壞掉，目前只能手動測。
- **預期收益**：P0 修正不會再退化。
- **主要模組**：
  - `packages/shared`：房號產生 / 驗證等純函式的單元測試（例如 Vitest）。
  - `apps/signaling`：DO 流程測試（例如 `@cloudflare/vitest-pool-workers`），可參考本次的 Node WebSocket 腳本情境。
  - `apps/web`：Playwright 開兩個 browser context 做 E2E。
  - GitHub Actions 跑 typecheck、build、測試。
- **實現難度**：中。
- **技術風險**：低。E2E 在 CI 中跑 WebRTC 可能需要額外的瀏覽器參數。

#### P1-6 修復 lint

- **目前狀態**：✅ 2026-12-10 完成。ESLint 9 flat config（`apps/web/eslint.config.mjs`，`next/core-web-vitals` + `next/typescript`），`npm run lint` 用 ESLint CLI、`--max-warnings 0`。原本的 2 個警告都是刻意的寫法，加上註解說明後關閉。
- **原本狀態**：B5。
- **修改原因**：沒有靜態檢查。
- **預期收益**：抓到 React hooks 相依、未使用變數等問題。
- **主要模組**：`apps/web/package.json`、新增 ESLint flat config（`next lint` 已 deprecated，改用 ESLint CLI）。
- **實現難度**：低。
- **技術風險**：低。

#### P1-7 前端部署設定

- **目前狀態**：大致完成。前端用 Vercel CLI 手動部署，步驟與專案設定已記錄在 `docs/DEVELOPMENT.md`；尚未連結 GitHub 自動部署。
- **修改原因**：忘記怎麼部署就無法穩定地更新線上版本。
- **預期收益**：可重現的部署流程，每次修改都能在真實裝置上驗證。
- **主要模組**：Vercel 後台設定（確認後寫入 `docs/DEVELOPMENT.md`）；可另外評估 `apps/web/next.config.ts` 的 `output: "export"` 純靜態部署。
- **實現難度**：低～中。
- **技術風險**：低。純靜態輸出時 `?room=` 參數已在瀏覽器端讀取，應可相容，需驗證。

#### P1-8 跨瀏覽器、跨裝置驗證

- **目前狀態**：部分完成。同機 Chromium（本機與正式網址）已驗證；2026-12-07 使用者回報 iPhone Safari、手機行動網路 ↔ 電腦 Wi-Fi 可用（傳輸內容與檔案大小未記錄）。同一個 Wi-Fi、Android Chrome、Firefox、macOS Safari、iOS 上的檔案下載與大檔案（接近 100MB）未驗證。
- **修改原因**：手機 ↔ 電腦是主要使用場景。
- **預期收益**：確認 iOS Safari、Android Chrome、Firefox 的連線、下載、`maxMessageSize` 行為。必要時把 chunk 調整為 `64 KiB - 36 bytes` 或依 `sctp.maxMessageSize` 決定。
- **主要模組**：主要是測試；可能改 `packages/shared`（`FILE_CHUNK_SIZE`）。
- **實現難度**：中（需要實機）。
- **技術風險**：中。可能發現需要調整協定。

#### P1-9 `disconnected` 寬限期

- **目前狀態**：✅ 2026-12-10 部署，專案擁有者 2026-12-10 用 iPhone 實測：傳輸中斷網再連上，傳輸成功（行動網路是否開啟未記錄）。
  - ICE `disconnected` 時進入新狀態 `webrtc-reconnecting`（畫面顯示「網路不穩，等待恢復」），最多等 10 秒（`ICE_DISCONNECTED_GRACE_MS`）；恢復就回到已連線，傳輸繼續；逾時才判定失敗。
  - 手機斷網時 signaling 的 WebSocket 通常也會斷：寬限期內忽略 signaling 斷線與 `room-closed`；建立者收到 `peer:left` 時，若 P2P 還在就先保留，等 P2P 也失敗才當作對方離開。
  - 新增 DataChannel 訊息 `peer-leaving`：頁面關閉（`pagehide`）時送出，對方立刻知道是離開而不是斷線，不用等 10 秒。送不到時（例如分頁被強制結束）仍會在寬限期逾時後判定離開。
  - 驗證：`typecheck`、`build:web`、`build:signaling` 通過。本機同機 Chromium 兩分頁，用程式把 `iceConnectionState` 模擬成 `disconnected`：100MB 傳輸中斷 4 秒後恢復，傳輸完成；持續超過 10 秒則判定失敗並回到等待加入。關閉加入者的 signaling WebSocket 後 P2P 仍可傳文字。加入者 / 建立者離開頁面時，對方 1.5 秒內回到正確畫面。2026-12-10 已部署，正式網址模擬測試通過。**真實網路中斷（手機關 Wi-Fi、切換網路）未驗證**：瀏覽器在真實斷網時是否會在 10 秒內恢復，要靠實機測試。
- **原本狀態**：`disconnected` 立即視為失敗。
- **修改原因**：短暫網路抖動就會讓傳輸失敗。
- **預期收益**：短暫中斷可自動恢復。
- **主要模組**：`airbridge-peer.ts`。
- **實現難度**：低。
- **技術風險**：低。

#### P1-10 提高單檔上限到最多 100MB

- **目前狀態**：✅ 2026-12-09 完成並部署，iPhone 接收 100MB 實測通過。專案擁有者決定直接改成 100MB 測試，iPhone 撐不住再往下調（不先試 50MB）。
  - `MAX_FILE_SIZE_BYTES` 改為 100 MiB，兩端都檢查。
  - 接收端每 8 MiB 把 chunk 合併成 Blob 片段，組裝時不再複製，降低記憶體峰值。
  - 接收端限制同時接收中的宣告大小總和不超過 100 MiB，避免同時收好幾個大檔案。
  - 進度只在百分比改變時更新畫面，減少 render 次數。
  - 驗證：`typecheck`、`build:web`、`build:signaling` 通過；本機同機 Chromium 兩分頁傳 100 MiB 檔案約 11 秒，SHA-256 一致；超過上限 1 byte 的檔案被擋下並顯示錯誤。同時接收總量的拒收只做程式碼檢查。2026-12-09 已部署，正式網址同機 Chromium 傳 100 MiB 約 8 秒，SHA-256 一致。**專案擁有者 2026-12-09 實測：電腦傳 100 MiB 檔案到 iPhone Safari（正式網址），iPhone 顯示可下載狀態（接收端要核對收到的大小剛好等於宣告大小才會產生下載連結），電腦端顯示完成。iPhone 存檔到「檔案」App、iPhone 傳 100MB 到電腦未驗證（專案擁有者判斷傳送端逐塊讀檔、風險低，決定不測）。**
- **原本狀態**：上限是 `packages/shared` 的 `MAX_FILE_SIZE_BYTES`（10MB），只有傳送端檢查。
- **目標範圍**：最多 **100MB**。專案擁有者確認（2026-12-07）不需要 GB 等級，所以**不**需要 P3-1 的串流寫入磁碟。
- **修改原因**：10MB 太小，手機拍的短影片、PDF、壓縮檔常常超過，擋住「手機 ↔ 電腦」最常見的用途。
- **預期收益**：涵蓋大部分日常檔案。P2P 傳輸不經伺服器，檔案變大不會增加 Cloudflare / Vercel 成本；100MB 在一般網路下約數十秒。
- **為什麼不能只改常數**：
  - 接收端把所有 chunk 存在記憶體，收完才組成 Blob，組裝時記憶體峰值約為檔案大小的 **2 倍**（100MB 檔案約 200MB）。桌面瀏覽器沒問題，但 iOS Safari 單一分頁記憶體限制較嚴，超過時分頁會被重新載入、檔案遺失。iOS 能接收多大的檔案**未驗證**。
  - 傳送端不等確認就顯示完成（B7），檔案越大越容易出現「傳送端說完成、接收端沒收到」。
  - 沒有續傳，斷線就要整個重傳；加上重新配對目前會失敗（B1），大檔案中斷的代價很高。
  - 接收端不檢查大小（P0-6），提高上限前兩端都要檢查。
  - Object URL 不釋放（B6），連續收幾個大檔案記憶體會一直累積。
- **前置條件**：P0-1～P0-3（斷線與重新配對）、P0-6（接收端驗證）、P0-7（釋放 Object URL）、P1-3（傳輸 ACK）完成後再做。
- **做法**：
  1. 先調到 **50MB**，用 iPhone Safari 當接收端實測（傳送與接收各測一次）。
  2. 沒問題再試 **100MB**，依實測結果決定最終上限。
  3. 如果 iOS 撐不住，可以考慮依裝置分開上限（例如桌面 100MB、行動裝置 50MB）。上限由接收端決定比較合理，可在配對後交換能力資訊；這會動到協定，要先改 `packages/shared`。
  4. 選檔時若超過上限，畫面上顯示清楚的錯誤與目前上限。
- **主要模組**：`packages/shared`（`MAX_FILE_SIZE_BYTES`）、`data-channel-protocol.ts`、`airbridge-client.tsx`（錯誤提示）。
- **實現難度**：低（前置條件完成後，改上限本身只是常數與提示）～中（若要依裝置分開上限）。
- **技術風險**：中，主要在 iOS 記憶體，必須實機驗證。

#### P1-11 隱私說明頁

- **目前狀態**：✅ 2026-12-10 完成。頁尾「隱私與運作方式」折疊區（三種語言）：檔案只在兩台裝置間以加密 WebRTC 傳送、不上傳；Cloudflare 伺服器轉送連線資訊、Google STUN 協助找位址，這些服務與對方裝置看得到 IP；裝置代號無法完全防止連線伺服器被入侵；沒有中繼伺服器所以部分網路連不上。2026-12-16 改寫為條列的「隱私與安全」，加上「掃 QR Code 免確認，只讓信任的裝置掃描」；Peer ID 與 signaling 網址改成只在 `?debug` 時顯示。正式的使用條款未評估。
- **原本狀態**：未實現。
- **修改原因**：公開服務應該讓使用者知道哪些資料會被誰看到。檔案不經伺服器，但 IP 位址會暴露給對方裝置（ICE candidate）、Google STUN 與 Cloudflare；Cloudflare / Vercel 平台本身有請求紀錄。
- **預期收益**：使用者知道風險；避免宣稱做不到的事（例如目前的裝置代號不是端對端驗證）。
- **主要模組**：`apps/web/app/`（新增一個簡單頁面或首頁折疊區塊）。
- **實現難度**：低。
- **技術風險**：低。內容要與實際行為一致；是否需要正式的使用條款，視目標使用者與所在地法規而定（未評估）。

#### P1-12 授權條款（License）

- **目前狀態**：✅ 2026-12-10 專案擁有者決定採用 MIT（別人可以自由使用、修改、散布，需保留版權聲明）。已新增根目錄 `LICENSE`，README 與根目錄 `package.json` 標示 MIT。
- **原本狀態**：未決定。GitHub repo 是公開的，但沒有 LICENSE 檔，法律上預設保留所有權利。
- **修改原因**：公開使用與他人參與開發前，應該說清楚程式碼能不能被使用、修改。
- **預期收益**：明確的使用規則。
- **主要模組**：根目錄 `LICENSE`、`README.md`。
- **實現難度**：低（需要專案擁有者決定授權方式，例如 MIT 或保留所有權利）。
- **技術風險**：無。

#### P1-13 用量監控與告警

- **目前狀態**：未設定。
- **修改原因**：公開後被濫用或用量暴增時，需要在免費額度用完或產生費用前知道。
- **預期收益**：及早發現濫用；可控成本。
- **主要模組**：Cloudflare 與 Vercel 後台的用量通知設定（不是程式碼）；`docs/DEVELOPMENT.md` 記錄設定方式。不得加入記錄使用者 IP 或房號的程式（AGENTS.md 規則 2）。
- **實現難度**：低。
- **技術風險**：低。各平台的免費額度與通知功能需要到後台確認（未驗證）。

#### P1-14 介面文案整理

- **目前狀態**：✅ 2026-12-10 隨介面重新設計完成：主畫面不再出現 MVP、TURN、DataChannel、signaling 等字眼，連線失敗時說明可能原因與做法；技術資訊收在頁尾折疊區。
- **原本狀態**：介面上還有開發階段的字眼，例如拖放區「這裡適合 MVP 小檔案」、頁面描述「瀏覽器傳輸 MVP」、頁尾「此版本沒有 TURN」。
- **修改原因**：一般使用者看不懂 MVP、TURN、DataChannel、signaling 等技術名詞。
- **預期收益**：陌生使用者也看得懂，連線失敗時知道該怎麼做。
- **主要模組**：`apps/web/app/ui/airbridge-client.tsx`、`apps/web/lib/config.ts`、`apps/web/app/layout.tsx`。技術資訊可保留在「顯示技術資訊」折疊區。
- **實現難度**：低。
- **技術風險**：低。

#### P1-15 升級到 Next.js 16（剩下的 npm audit 警告）

- **目前狀態**：暫緩。2026-12-17 專案擁有者決定先不升級：對使用者沒有差別，剩下的警告實際風險低（見下方）。之後 Next 15 停止安全更新、或出現影響執行期的漏洞時再處理。2026-12-10 用 `npm audit fix`（不跨大版本）把 Next 升到 15.5.29、wrangler 升到 4.172.1，修掉大部分警告；剩下 Next 15 內建的 `postcss`（high）要 Next 16 才能修。
- **修改原因**：公開前把已知漏洞清掉。
- **實際風險**：低。PostCSS 只在 build 時處理專案自己的 CSS，不處理使用者送來的內容。
- **主要模組**：`apps/web`（`next`、`eslint-config-next`），可能要調整設定或 lint 規則。
- **實現難度**：低～中（大版本升級，要看 breaking changes）。
- **技術風險**：中。升級後要重跑全部測試與手動驗證清單。

### P2：改善體驗與擴展場景

| 項目 | 目前狀態 | 原因與收益 | 主要模組 | 難度 | 風險 |
| --- | --- | --- | --- | --- | --- |
| P2-1「離開房間」按鈕 | ✅ 2026-12-10 已實作：本機兩分頁與正式網址驗證（2026-12-10 部署）；有傳輸進行中時會先確認 | 使用者可明確結束，不用重新整理 | `airbridge-client.tsx` | 低 | 低 |
| P2-2 QR Code 分享 | ✅ 2026-12-10 已實作：建立者等待加入時顯示分享連結的 QR Code，使用 `qrcode-generator`（MIT、無相依，頁面 JS 增加約 8 kB，專案擁有者同意新增）。本機兩分頁與正式網址驗證（2026-12-10 部署），QR Code 內容以瀏覽器 `BarcodeDetector` 解碼確認；手機實際掃描未驗證 | 手機掃碼加入，最符合「電腦 → 手機」場景 | `airbridge-client.tsx`（需小型 QR 函式庫或自行產生） | 低 | 低（新增相依要選輕量的） |
| P2-3 剪貼簿失敗處理 | ✅ 2026-12-10 已實作：複製失敗時選取分享連結並提示手動複製。本機兩分頁與正式網址驗證（2026-12-10 部署）（以程式讓剪貼簿失敗） | 顯示錯誤或改為選取文字讓使用者手動複製 | `airbridge-client.tsx` | 低 | 低 |
| P2-4 取消傳輸、清除列表 | 🟡 清除列表 2026-12-10 已實作：清除已結束的紀錄並釋放收到檔案的記憶體，本機兩分頁與正式網址驗證（2026-12-10 部署）。取消傳輸未實現 | 傳錯檔案時可以停止 | `data-channel-protocol.ts`、`packages/shared` | 中 | 低 |
| P2-5 英文介面 / i18n | ✅ 2026-12-10 完成：英文、繁中、日文（`lib/i18n.ts`，不使用套件）。依瀏覽器語言自動選擇、可切換並記住；連線程式改成回傳文案代碼。本機驗證；日文未經母語者校對 | README 已是英文，擴大使用者 | `apps/web/lib/i18n.ts` | 中 | 低 |
| P2-6 拆分 `airbridge-client.tsx` | 約 710 行 | 把連線狀態機抽成 hook，UI 拆成小元件，方便測試 | `apps/web/app/ui/` | 中 | 低（需配合測試避免退化） |
| P2-7 宣告 workspace 相依、統一 tsconfig | 未宣告 | 避免依賴 hoisting 的隱性行為 | `apps/*/package.json`、`apps/web/tsconfig.json` | 低 | 低 |
| P2-9 掃 QR Code 免確認 | ✅ 2026-12-16 已實作並部署：QR Code 帶一次性邀請碼，掃碼直接連線；可複製的分享連結不帶（專案擁有者決定）。2026-12-17 專案擁有者回報手機實測正常（掃 QR Code 直接連線、深色模式） | 面對面或自己的兩台裝置不用再按「允許」 | `packages/shared`、`apps/signaling`、`airbridge-client.tsx` | 中 | 低（看得到 QR Code 的人可以直接加入；邀請碼只能用一次） |
| P2-8 依 DTLS fingerprint 產生驗證碼 | 未實現 | 讓「裝置代號」真正能防中間人 | `airbridge-peer.ts`、`airbridge-client.tsx` | 中 | 中（不同瀏覽器取得 fingerprint 的方式需驗證） |

### P3：長期方向與實驗性功能

| 項目 | 說明 | 難度 | 風險 / 備註 |
| --- | --- | --- | --- |
| P3-1 大檔案串流寫入磁碟 | 用 File System Access API 或 Service Worker 串流，支援 GB 等級檔案 | 高 | **目前不規劃**：專案擁有者確認最多只需要 100MB，由 P1-10 處理。瀏覽器支援度不一（Safari 有限），會顯著增加複雜度 |
| P3-2 斷點續傳 | 搭配 P3-1，以 chunk 序號續傳 | 高 | 需要穩定的連線恢復機制 |
| P3-3 Durable Object Hibernation API | 降低閒置連線成本 | 中 | 需改寫 WebSocket 事件處理與狀態保存 |
| P3-4 PWA / Web Share Target | 從手機分享選單直接傳到 AirBridge | 中 | 需要 HTTPS 與 manifest |
| P3-5 多人房間 | 一對多傳送 | 高 | **不建議**：會讓配對、確認、mesh 連線都變複雜，違背輕量定位 |

---

## 三、已完成的優先項

- **P0-1～P0-7**：✅ 2026-12-07 修正並部署，正式網址與手機實測通過。
- **P1-3 傳輸完成確認（ACK）**：✅ 2026-12-08 部署。
- **P1-10 單檔上限 100MB**：✅ 2026-12-09 部署，iPhone 接收 100MB 實測通過。
- **P1-9 `disconnected` 寬限期**：✅ 2026-12-10 部署，iPhone 斷網再連上後傳輸成功。

## 四、公開上線計畫

專案擁有者確認（2026-12-07）：AirBridge 最終要**公開給其他人使用**。以下是公開前的工作，依建議順序分成五個階段。「必要」表示公開前一定要完成，「建議」表示強烈建議但可以視情況延後。

| 階段 | 項目 | 必要性 | 為什麼 |
| --- | --- | --- | --- |
| A. 傳輸可靠 | P1-3 傳輸完成確認（ACK） | ✅ 已完成 | 「完成」要代表對方真的收到 |
| | P1-10 單檔上限提高到 100MB | ✅ 已完成 | 專案擁有者的需求 |
| | P1-9 `disconnected` 寬限期 | ✅ 已完成 | 手機切換網路時不要立刻失敗 |
| B. 自動化測試 | P1-5 測試與 CI（先把現有的 signaling 測試腳本納入專案） | 🟡 單元 / 整合測試與 CI 已完成，瀏覽器 E2E 未做 | 之後改 signaling 防護時可以確認沒有改壞 |
| | P1-6 修復 lint | ✅ 已完成 | 基本的靜態檢查 |
| C. Signaling 防護 | P1-1 Origin 檢查與 rate limit | 🟡 已部署，頻率限制未在正式環境實測 | 防止盜用、暴力猜房號、用光免費額度 |
| | P1-2 限制加入請求的騷擾與佔位 | 🟡 已部署 | 防止有人讓房間一直 `room-busy` |
| D. 使用者體驗 | P1-14 介面文案整理 | ✅ 隨介面重新設計完成（2026-12-10） | 陌生使用者要看得懂 |
| | P2-1「離開房間」按鈕 | ✅ 已實作 | 不用重新整理才能結束 |
| | P2-3 剪貼簿失敗處理 | ✅ 已實作 | 複製失敗時有提示 |
| | P2-2 QR Code 分享 | ✅ 已實作，待手機掃描實測 | 電腦 → 手機最方便的加入方式 |
| | P2-5 英文介面 | ✅ 英文、繁中、日文（2026-12-10） | |
| E. 上線準備 | P1-8 跨瀏覽器驗證（Android Chrome、Firefox、macOS Safari、同一個 Wi-Fi） | 必要 | 確認主要裝置都能用 |
| | P1-4 TURN | 待評估 | 依 P1-8 與公開後的失敗回報決定；會產生流量費用 |
| | P1-11 隱私說明頁 | ✅ 頁尾折疊區（2026-12-10） | 讓使用者知道 IP 會被誰看到 |
| | P1-12 授權條款 | ✅ MIT（2026-12-10） | |
| | P1-13 用量監控與告警 | 必要 | 濫用或額度用完前能收到通知 |
| | 前端部署平台方案 | 待確認 | Vercel 免費的 Hobby 方案限非商業用途；若要營利需換方案或改平台（未詳細查證條款） |

公開後再考慮：P2-4 取消傳輸、P2-8 依 DTLS fingerprint 的驗證碼、P3-3 Durable Object Hibernation（用量大時降低成本）、自訂網域。

**待專案擁有者決定的事**：是否會有商業用途（影響 Vercel 方案）、TURN 的預算（P1-4）。
