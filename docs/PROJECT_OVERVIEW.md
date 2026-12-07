# AirBridge 項目概述

> 本文件依據 2026-12-06 時 `six-digit-room-code` 分支的實際程式碼整理。
> 標示「未驗證」的內容只來自閱讀程式碼，沒有實際執行確認。

## 1. AirBridge 是什麼

AirBridge 是一個在瀏覽器裡運作的點對點（P2P）傳輸工具，目前是 MVP 階段。兩台裝置打開同一個網頁、輸入同一組 6 位數字房號後，透過 WebRTC DataChannel 直接互傳文字、圖片與 10MB 以下的小型檔案。

- 不需要安裝 App，也不需要帳號。
- 檔案內容不經過伺服器，伺服器（signaling）只負責交換建立連線所需的 `offer / answer / ICE candidate`。
- 不保存任何歷史紀錄，重新整理頁面後一切狀態消失。

## 2. 開發目的與使用場景

**想解決的問題：** 在兩台自己的裝置之間（例如手機 ↔ 電腦、不同作業系統之間）臨時傳一段文字、一張截圖或一個小檔案時，常見做法是傳訊軟體傳給自己、寄 email 或上傳雲端硬碟，這些做法要登入、會留下紀錄，檔案也會經過第三方伺服器。

**典型場景：**

- 把手機上的照片或截圖快速傳到電腦。
- 把電腦上的一段網址、指令或文字貼到手機。
- 在借來的電腦、公用電腦上臨時收一個檔案，不想登入任何帳號。

**目標使用者：** 需要在自己多台裝置之間、或與身邊的人臨時交換小檔案的一般使用者；也適合當作學習 WebRTC 的範例專案（程式碼含大量中文教學註解）。

## 3. 與同類工具相比的特色

以下比較只描述設計取向，沒有做過實測對比。

| 面向 | AirBridge 的做法 |
| --- | --- |
| 安裝 | 純網頁，不需要 App 或瀏覽器擴充功能 |
| 帳號 | 不需要 |
| 配對方式 | 6 位數字房號或分享連結，加入前需要建立者按「允許」 |
| 資料路徑 | 僅走 WebRTC P2P，伺服器不中轉檔案（沒有 TURN） |
| 營運成本 | 前端可放靜態主機；signaling 使用 Cloudflare Workers + Durable Object，設計上接近免費 |
| 限制 | 只支援雙人、10MB 以下檔案；嚴格 NAT 環境可能連不上 |

## 4. 功能與完成狀態

狀態定義：

- ✅ **已實現並驗證**：本次整理時實際執行過並確認行為正確。
- 🟡 **已實現但尚未充分驗證**：程式碼存在，但只在有限環境測試過，或完全沒有實際執行。
- 🟠 **部分實現**：有實作，但有已知缺口或 bug。
- ⬜ **尚未實現**。

**本次驗證環境（2026-12-06）：** 同一台 macOS 機器上，以 Claude 桌面 App 內建瀏覽器（Chromium 系）開兩個分頁，連到本機 `next dev`（port 3000）與 `wrangler dev`（port 8787），另外用 Node.js WebSocket 腳本直接測試 signaling 流程。**沒有**測試跨裝置、跨網路、手機或 Safari / Firefox。

### 4.1 房間與配對

| 功能 | 狀態 | 說明 |
| --- | --- | --- |
| 建立房間，產生 6 位數字房號 | ✅ | `createRoomCode()` 使用 Web Crypto + rejection sampling，避免取餘數造成的分布偏差 |
| 以房號或分享連結（`?room=123456`）加入 | ✅ | 輸入框只接受數字，貼上 `123 456`、`123-456` 也會自動正規化 |
| 建立者確認加入（允許 / 拒絕） | ✅ | 加入者先進入 pending，建立者畫面顯示對方的「裝置代號」 |
| 裝置代號核對 | ✅ | `shortPeerId()`：peerId 前 6 個十六進位字元 |
| 同時只接受一個待確認請求（`room-busy`） | ✅ | Node 腳本驗證 |
| 拒絕 3 次後關閉房間（`room-locked`） | ✅ | Node 腳本驗證 |
| 加入請求 60 秒逾時（`join-timeout`） | 🟡 | 程式碼存在，未實際等待逾時驗證 |
| 房號碰撞時自動換碼重試（最多 5 次） | 🟡 | Server 端 `room-exists` 已驗證；前端自動重試未實際觸發 |
| 房間有效期（等待中 5 分鐘、配對後閒置 15 分鐘） | 🟡 | Durable Object alarm，未實際等待到期 |
| 雙人房上限（第三台裝置收到 `room-full`） | ✅ | Node 腳本驗證 |
| 加入者離開後，新裝置重新加入同一房間 | 🟠 | **已確認 bug**：建立者端沿用舊的 `RTCPeerConnection`，第二次配對無法開啟 DataChannel（見 ROADMAP P0-1） |
| 建立者離開後的處理 | 🟠 | **已確認 bug**：加入者留在房間內，畫面卡在「等待另一台裝置」（見 ROADMAP P0-3） |
| 主動「離開房間」按鈕 | ⬜ | 目前只能重新整理頁面或建立 / 加入另一個房間 |
| QR Code 分享 | ⬜ | |

### 4.2 連線

| 功能 | 狀態 | 說明 |
| --- | --- | --- |
| Signaling：WebSocket 連到 Cloudflare Worker + Durable Object（每個房號一個 DO） | ✅ | 本機 `wrangler dev` 驗證 |
| Signaling 以「連線本身」判斷寄件者，不信任訊息裡的 `fromPeerId` | ✅ | 偽造 `fromPeerId` 會收到 `forbidden` |
| 未通過確認的連線不能轉送 signal | ✅ | |
| WebRTC 連線建立（只由建立者送 offer，避免 glare） | ✅ | 同機兩分頁驗證 |
| STUN（Google 公開 STUN） | ✅ | 2026-12-07 使用者實測：手機行動網路 ↔ 電腦 Wi-Fi 可以連線；更嚴格的網路環境未驗證 |
| TURN | ⬜ | 嚴格 NAT / 對稱 NAT 下可能無法連線 |
| ICE restart / 自動重連 | ⬜ | |
| 連線狀態顯示 | 🟠 | ICE 連上、但 DataChannel 尚未開啟時就顯示「P2P 已連線」並開放傳送（見 ROADMAP P0-2） |

### 4.3 傳輸

| 功能 | 狀態 | 說明 |
| --- | --- | --- |
| 傳送文字 | ✅ | |
| 傳送一般檔案（≤10MB） | ✅ | 3MB 測試檔，接收端 SHA-256 與原檔一致 |
| 傳送圖片並在接收端預覽 | 🟡 | 程式碼存在（`kind: "image"` 會產生 `previewUrl`），未實際傳圖片 |
| 拖放檔案 | 🟡 | 未實際以拖放測試 |
| 64KB 分塊 + `bufferedAmount` 流量控制 | ✅ | 3MB 傳輸成功；未做壓力測試 |
| 傳輸進度條 | ✅ | |
| 接收端下載 | ✅ | `<a download>` + Object URL |
| 10MB 上限 | 🟠 | 只在**傳送端**檢查；接收端不檢查大小 |
| 傳輸完成確認（ACK） | ⬜ | 傳送端把最後一塊放進緩衝區就標示 completed |
| 取消傳輸、續傳、重傳 | ⬜ | |
| 大檔案串流寫入磁碟 | ⬜ | 目前整個檔案都放在記憶體 |

### 4.4 UI / UX

| 功能 | 狀態 | 說明 |
| --- | --- | --- |
| 單頁介面：Hero 說明、房間操作卡、狀態卡、傳輸面板、傳輸列表 | ✅ | |
| 「下一步」提示，依角色與狀態改變 | ✅ | |
| 技術資訊折疊區（Peer ID、Signaling URL） | ✅ | |
| 複製分享連結 | 🟡 | 依賴 `navigator.clipboard`，非 HTTPS（例如區網 IP）下會失敗且沒有錯誤提示 |
| 介面語言 | — | 只有繁體中文 |
| SSR hydration | 🟠 | **已確認 bug**：peerId 在伺服器與瀏覽器各產生一次，造成 hydration mismatch（見 ROADMAP P0-4） |
| 手機版排版 | 🟡 | CSS 有 RWD 設計，未在實機驗證 |

### 4.5 安全與隱私

| 機制 | 狀態 | 說明 |
| --- | --- | --- |
| 檔案內容只走 P2P，DataChannel 由 DTLS 加密 | ✅（設計） | WebRTC 標準行為 |
| 伺服器不保存訊息或檔案 | ✅（程式碼） | DO 只在記憶體保存房間狀態；alarm 存在 DO storage |
| 加入需建立者確認 + 裝置代號核對 | ✅ | |
| 房號暴露窗口：等待中 5 分鐘 | 🟡 | |
| Signaling 訊息大小上限 64K 字元、註冊逾時 10 秒 | 🟡 | 程式碼存在，未驗證 |
| Origin 檢查、依 IP 的 rate limit | ⬜ | |
| 端對端身分驗證（例如比對 DTLS fingerprint） | ⬜ | 裝置代號只來自 peerId，無法防止 signaling 伺服器本身做中間人 |

### 4.6 支援環境

| 項目 | 狀態 |
| --- | --- |
| Chromium 系桌面瀏覽器 | ✅（同機兩分頁，本機與正式網址都測過） |
| iOS Safari | ✅ 使用者實測回報可用（細節見下方） |
| macOS Safari、Firefox、Android Chrome | 🟡 未驗證 |
| 手機（行動網路）↔ 電腦（Wi-Fi） | ✅ 使用者實測回報可連線 |
| 手機與電腦在同一個 Wi-Fi | 🟡 未測試 |
| 企業 / 校園網路、對稱 NAT | 🟡 未驗證（沒有 TURN，風險最高） |
| 本機開發時用手機連區網 | 🟡 未驗證；`wrangler dev` 預設只聽 localhost，詳見 [DEVELOPMENT.md](DEVELOPMENT.md) |

2026-12-07 專案擁有者在正式網址手動實測回報：手機用行動網路、電腦用 Wi-Fi 可以連線；iPhone Safari 可以使用。測試的手機型號、iOS 版本、電腦端瀏覽器、傳了哪些內容（文字 / 圖片 / 檔案大小）沒有記錄。

## 5. 成熟度評估

**目前定位：可在本機展示的 MVP / 原型。**

- 核心的「建房 → 確認加入 → P2P 連線 → 傳文字 / 檔案」流程在單機環境可以正常運作。
- 有數個會影響實際使用的已確認 bug（重新配對失敗、連線狀態誤判、建立者離開後加入者卡住）。
- 沒有自動化測試、沒有 CI、lint 腳本無法執行。
- 已部署：前端在 Vercel（`https://airbridge-jade.vercel.app`），signaling 在 Cloudflare Workers。2026-12-07 部署了 `six-digit-room-code` 分支，線上驗證到文字傳送；部署步驟與設定見 [DEVELOPMENT.md](DEVELOPMENT.md) 第 7 節。
- 沒有 TURN，跨網路成功率無法保證。

在修完 [ROADMAP.md](ROADMAP.md) 的 P0 項目、補上基本測試與跨裝置驗證之前，不建議公開給一般使用者使用。

## 相關文件

- [ARCHITECTURE.md](ARCHITECTURE.md)：技術架構、通訊協定與資料流
- [DEVELOPMENT.md](DEVELOPMENT.md)：開發、測試、建置與部署
- [ROADMAP.md](ROADMAP.md)：已知問題、風險與後續規劃
- [CHANGELOG.md](CHANGELOG.md)：開發歷史
