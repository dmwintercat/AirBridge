# AirBridge

[English](README.md) | **繁體中文** | [日本語](README.ja.md)

直接在瀏覽器裡，於兩台裝置之間傳送文字、圖片和小檔案。不用安裝 App、不用註冊帳號，檔案也不會經過任何伺服器。

AirBridge 用 6 位數字房號配對兩個瀏覽器，之後所有內容都透過直接的 WebRTC DataChannel 傳送。一個小型的 Cloudflare Worker 只負責幫兩端找到彼此。

> **狀態：早期 MVP。** 核心流程可以運作，也已經部署。已在桌面版 Chromium 瀏覽器測試過；依專案擁有者的手動測試，iPhone（Safari、行動網路）與電腦（Wi-Fi）之間也能使用。目前仍有已知問題，正式使用前請先看 [docs/ROADMAP.md](docs/ROADMAP.md)。
>
> 介面提供英文、繁體中文和日文，會依瀏覽器語言自動選擇，也可以在頁首切換。

## 功能

- 建立臨時房間，取得 6 位數字房號和分享連結
- 輸入房號、打開連結（`?room=123456`）或掃描建立者畫面上的 QR Code 加入
- 掃描建立者的 QR Code 會直接連線（QR Code 帶有一次性邀請碼）；用房號或連結加入時，建立者要先核對簡短的裝置代號再允許
- 傳送純文字、圖片（可預覽）和最大 100 MB 的檔案
- 檔案以 64 KB 分塊傳送，並依 DataChannel 緩衝區做流量控制（back-pressure）
- 每筆傳輸顯示進度，並即時顯示連線狀態
- 極簡、手機優先的介面，自動切換淺色與深色模式
- 一鍵離開房間；可清除已完成的傳輸紀錄以釋放記憶體
- 不保存任何資料：重新整理頁面就全部清除

## 運作方式

```mermaid
flowchart LR
  A["瀏覽器 A<br/>（建立者）"] <-->|"WebSocket：房間控制、<br/>SDP、ICE candidate"| S["Cloudflare Worker<br/>+ 每個房間一個 Durable Object"]
  B["瀏覽器 B<br/>（加入者）"] <-->|WebSocket| S
  A <==>|"WebRTC DataChannel<br/>文字與檔案（P2P、DTLS）"| B
```

1. A 建立房間，B 用同一組房號請求加入。
2. A 看到 B 的裝置代號後按 **允許**。
3. Worker 轉送 WebRTC 的 offer、answer 和 ICE candidate。
4. DataChannel 開啟後，所有內容都直接在兩個瀏覽器之間傳送。

目前沒有 TURN 伺服器，所以在嚴格的 NAT 或公司網路之間可能無法連線。

## 專案結構

```text
apps/web/          Next.js 前端
apps/signaling/    Cloudflare Worker + Durable Object signaling 伺服器
packages/shared/   兩個 app 共用的型別、常數與訊息格式
docs/              詳細文件（繁體中文）
```

## 快速開始

需要 Node.js 和 npm。已用 Node.js 24 與 npm 11 測試；最低版本未驗證。

```bash
npm install
```

啟動 signaling 伺服器（http://127.0.0.1:8787）：

```bash
npm run dev:signaling
```

在另一個終端機啟動網頁（http://localhost:3000）：

```bash
npm run dev:web
```

在兩個瀏覽器分頁打開 http://localhost:3000：一個建立房間，另一個打開分享連結，再按允許。

網頁從 `NEXT_PUBLIC_SIGNALING_URL` 讀取 signaling 網址（預設 `ws://127.0.0.1:8787/ws`），請寫在 `apps/web/.env.local`。

## 指令

| 指令 | 用途 |
| --- | --- |
| `npm run dev:web` | Next.js 開發伺服器 |
| `npm run dev:signaling` | 用 `wrangler dev` 執行 signaling Worker |
| `npm run typecheck` | 對網頁與 Worker 執行 `tsc --noEmit` |
| `npm run build:web` | 建置正式版網頁 |
| `npm run build:signaling` | `wrangler deploy --dry-run`（只打包，不會部署） |
| `npm run lint` | 網頁的 ESLint（不允許任何警告） |
| `npm test` | Vitest：共用函式、DataChannel 協定與 signaling 整合測試（會啟動本機 Worker） |

每次 push 和 pull request，GitHub Actions 都會執行 typecheck、lint、測試和兩個 build。目前沒有瀏覽器端對端測試，WebRTC 和手機仍需手動測試。

## 部署

- **Signaling：** `cd apps/signaling`，然後執行 `npx wrangler login` 與 `npx wrangler deploy`。把 `NEXT_PUBLIC_SIGNALING_URL` 設為 `wss://<你的 worker>/ws`。
- **網頁：** 部署在 Vercel（https://airbridge-jade.vercel.app），在專案根目錄用 Vercel CLI 執行 `npx vercel@latest deploy --prod`。Vercel 專案的 Root Directory 是 `apps/web`，並從專案根目錄安裝相依。設定細節見文件。

詳細說明與目前的限制見 [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)。

## 已知限制

- 每個房間只能有兩台裝置
- 檔案最大 100 MB，接收端會把整個檔案放在記憶體中
- 沒有 TURN 備援
- signaling 伺服器只接受 `apps/signaling/wrangler.toml`（`ALLOWED_ORIGINS`）列出的網址來源，並依 IP 限制連線頻率；如果把網頁架在其他網址，要更新這份清單

## 文件

| 文件 | 內容 |
| --- | --- |
| [docs/PROJECT_OVERVIEW.md](docs/PROJECT_OVERVIEW.md) | 目標、功能與驗證狀態 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 架構、協定與資料流程 |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | 環境設定、測試、建置與部署 |
| [docs/ROADMAP.md](docs/ROADMAP.md) | 已知問題、風險與優先順序 |
| [docs/CHANGELOG.md](docs/CHANGELOG.md) | 依 Git 紀錄整理的變更歷史 |
| [AGENTS.md](AGENTS.md) | 給 AI coding agent 的專案規則 |

詳細文件以繁體中文撰寫，技術名詞保留英文。

## 授權

[MIT](LICENSE)
