# AirBridge 開發指南

> 所有指令都對照過根目錄與各 workspace 的 `package.json`。
> 「已驗證」代表 2026-12-06 在 macOS、Node.js v24.14.1、npm 11.11.0 上實際執行過。

## 1. 環境需求

| 項目 | 需求 | 備註 |
| --- | --- | --- |
| Node.js | 舊 README 寫 20+；實際驗證版本為 24.14.1 | `package.json` 沒有設定 `engines`，最低版本未驗證 |
| npm | 支援 workspaces 的版本（npm 7+）；實際驗證為 11.11.0 | 專案使用 `package-lock.json`，請用 npm，不要混用 pnpm / yarn |
| Cloudflare 帳號 | 只有部署 signaling 時需要 | 本地開發用 `wrangler dev` 不需要登入 |
| Wrangler | 已列在 `apps/signaling` 的 devDependencies，`npm install` 會安裝 | 不需要另外全域安裝 |
| 瀏覽器 | 支援 WebRTC DataChannel 的現代瀏覽器 | 只在 Chromium 系瀏覽器驗證過 |

## 2. 安裝

在專案根目錄：

```bash
npm install
```

✅ 已驗證。會安裝三個 workspace（`apps/web`、`apps/signaling`、`packages/shared`）的相依，並在 `node_modules/@airbridge/shared` 建立指向 `packages/shared` 的 symlink。

## 3. 環境變數

前端只有一個環境變數，定義在 `apps/web/lib/config.ts`：

| 變數 | 預設值 | 說明 |
| --- | --- | --- |
| `NEXT_PUBLIC_SIGNALING_URL` | `ws://127.0.0.1:8787/ws` | Signaling 的 WebSocket 網址，必須以 `/ws` 結尾 |

- 放在 `apps/web/.env.local`（已被 `.gitignore` 忽略，不要 commit）。
- `NEXT_PUBLIC_` 開頭的變數會在**建置時**寫進前端 bundle；改了之後要重新 `build`。
- 正式環境要用 `wss://`，例如 `wss://airbridge-signaling.<your-subdomain>.workers.dev/ws`。

Signaling 端目前沒有任何環境變數或 secret。

## 4. 本地啟動

需要開兩個終端機。

**終端機 1：signaling（預設 http://127.0.0.1:8787）**

```bash
npm run dev:signaling
```

**終端機 2：前端（預設 http://localhost:3000）**

```bash
npm run dev:web
```

✅ 已驗證：兩者啟動後，`curl http://127.0.0.1:8787/health` 回傳 `{"ok": true}`，前端可以建立房間並完成配對。

### 本機測試兩台「裝置」

在同一台電腦開兩個瀏覽器分頁（或一般視窗 + 無痕視窗）：

1. 分頁 A 按「立即建立房間」。
2. 分頁 B 打開分頁 A 顯示的分享連結（`http://localhost:3000/?room=123456`），按「加入這個房間」。
3. 回到分頁 A，核對裝置代號後按「允許加入」。
4. 兩邊都顯示「P2P 已連線」後即可傳送。

### 用手機在區網測試（未驗證）

`next dev` 會同時聽區網 IP（啟動訊息的 `Network:` 那一行），但 `wrangler dev` 預設只聽 localhost，而且前端預設的 signaling 網址是 `127.0.0.1`，手機連不到。理論上需要：

```bash
npm --workspace @airbridge/signaling run dev -- --ip 0.0.0.0
```

並在 `apps/web/.env.local` 把 `NEXT_PUBLIC_SIGNALING_URL` 設成 `ws://<電腦的區網 IP>:8787/ws` 後重新啟動 `dev:web`。

另外，用 `http://<區網 IP>` 開啟時頁面不是 secure context：

- 「複製分享連結」用到的 `navigator.clipboard` 會失敗（目前沒有錯誤提示）。
- `crypto.randomUUID()` 不可用，程式會自動改用 `getRandomValues()`，不影響功能。

以上流程尚未實際驗證。

## 5. 檢查與測試

| 指令 | 作用 | 狀態 |
| --- | --- | --- |
| `npm run typecheck` | 依序對 `@airbridge/web`、`@airbridge/signaling` 執行 `tsc --noEmit` | ✅ 通過 |
| `npm run build:web` | `next build`，同時做型別檢查 | ✅ 通過 |
| `npm run build:signaling` | `wrangler deploy --dry-run`：只打包、不部署 | ✅ 通過（打包後約 12.4 KiB） |
| `npm run lint:web` | `next lint` | ❌ **無法使用**：專案沒有 ESLint 設定與相依，指令會跳出互動式設定精靈，非互動環境會直接失敗。`next lint` 在 Next.js 15.5 也已標示為 deprecated |
| 單元 / 整合 / E2E 測試 | — | ⬜ **專案目前沒有任何自動化測試**，也沒有 `test` 腳本或 CI |

建議每次修改後至少執行：

```bash
npm run typecheck
```

```bash
npm run build:web
```

```bash
npm run build:signaling
```

### 手動驗證清單

沒有自動化測試之前，修改連線或傳輸相關程式後請手動確認：

- [ ] 建立房間 → 另一分頁加入 → 允許 → 兩邊顯示「P2P 已連線」
- [ ] 傳文字，對方收到
- [ ] 傳一個數 MB 的檔案，對方下載後內容一致
- [ ] 拒絕加入請求，加入者看到「對方拒絕了你的加入請求」
- [ ] 第三個分頁加入同一房號，收到「這個房間已經有兩台裝置了」
- [ ] 加入者重新整理頁面後再次加入（目前已知會失敗，見 ROADMAP P0-1）
- [ ] 瀏覽器 console 沒有新的錯誤（目前已知有 hydration mismatch，見 ROADMAP P0-4）

## 6. 建置

```bash
npm run build:web
```

輸出在 `apps/web/.next/`。首頁 `/` 是靜態預先渲染頁面（`○ (Static)`），但專案沒有設定 `output: "export"`，所以目前的產物需要用 Next.js 伺服器執行：

```bash
npm --workspace @airbridge/web run start
```

根目錄沒有對應 `start` 的腳本，要用上面的 workspace 指令。

## 7. 部署

### 7.1 Signaling（Cloudflare Workers）

`apps/signaling/wrangler.toml` 已設定 Worker 名稱 `airbridge-signaling`、Durable Object binding `ROOMS` 與 migration `v1`（`new_sqlite_classes = ["RoomDurableObject"]`）。

```bash
cd apps/signaling
```

```bash
npx wrangler login
```

```bash
npx wrangler deploy
```

部署後把 `wss://<worker 網址>/ws` 設給前端的 `NEXT_PUBLIC_SIGNALING_URL`。

> 以上流程沿用舊 README，`--dry-run` 打包已驗證。Repo 裡沒有部署紀錄，但目前線上確實有一個 Worker：`https://airbridge-signaling.dmwintercat-cloudflare.workers.dev`（2026-12-07 確認 `/health` 回傳 `{"ok": true}`）。它跑的是**舊版**（6 位英數字房號、沒有確認加入機制），`six-digit-room-code` 分支的程式還沒部署。當初實際使用的部署指令沒有留下紀錄，推測是上面的 `wrangler deploy`（未驗證）。

### 7.2 前端（Vercel）

前端目前部署在 **Vercel**：`https://airbridge-jade.vercel.app`。

2026-12-07 從外部確認到的事實：

- 回應 header 為 `server: Vercel`，首頁是預先渲染的靜態頁。
- 前端 bundle 裡寫入的 signaling 網址是 `wss://airbridge-signaling.dmwintercat-cloudflare.workers.dev/ws`，也就是 7.1 的 Worker。
- 線上跑的是**舊版**前端，`six-digit-room-code` 分支還沒部署。

**不知道的事（需要登入 Vercel 後台確認）：**

- 部署方式：專案擁有者表示當初是**手動用指令上傳**（應為 Vercel CLI），這與 GitHub 上沒有任何 deployment / check 紀錄相符。但本機目前沒有 `.vercel` 資料夾也沒有安裝 Vercel CLI，實際使用的指令與參數沒有留下紀錄。
- Vercel 專案的 Root Directory 設定（monorepo 的前端在 `apps/web`）。
- 有沒有連結 GitHub、哪個 branch 會觸發自動部署。**如果有連結 `main`，合併到 `main` 就會直接上線。**
- `NEXT_PUBLIC_SIGNALING_URL` 是設在 Vercel 的 Environment Variables 還是其他地方。

在 Vercel 後台的專案頁 → Settings（General、Git、Environment Variables）可以查到以上資訊，確認後請更新本節。

注意：`NEXT_PUBLIC_SIGNALING_URL` 在建置時寫入 bundle，改了以後要在 Vercel 重新部署（Redeploy）才會生效。

另一種做法（未採用、未驗證）：在 `next.config.ts` 加上 `output: "export"` 改成純靜態網站，放到任何靜態主機。這需要修改設定，屬於 Roadmap 項目。

### 7.3 目前的部署限制

- 沒有 TURN：跨網路、行動網路、企業 / 校園網路可能連不上。
- Signaling 沒有 Origin 檢查與 rate limit，部署後任何網站都可以使用你的 Worker。
- Durable Object 使用一般 WebSocket API，連線期間 DO 會持續計費（量小時影響不大）。
- 正式環境前端必須是 HTTPS，否則剪貼簿等 API 無法使用。

## 8. 一般使用者操作流程

1. 在裝置 A 打開 AirBridge 網頁，按「立即建立房間」，畫面顯示 6 位數字房號與分享連結。
2. 把房號告訴裝置 B，或把分享連結傳給裝置 B。
3. 裝置 B 打開網頁，輸入房號（或直接開分享連結，房號會自動填好），按「加入這個房間」。裝置 B 畫面會顯示自己的「裝置代號」。
4. 裝置 A 跳出「有裝置想加入這個房間」，核對顯示的裝置代號與裝置 B 畫面上的一致，按「允許加入」。不認識就按「拒絕」。
5. 兩邊狀態變成「P2P 已連線」後：
   - 在「傳送文字」輸入文字，按「送出文字」。
   - 按「選擇圖片」或「選擇檔案」，或把檔案拖進虛線框（桌面版）。單檔上限 10MB。
6. 下方「傳輸列表」顯示進度；接收到的圖片可直接預覽，檔案可按「下載」。
7. 用完直接關閉頁面即可，不會留下任何紀錄。

**連線失敗時：** 重新建立房間再試一次；若仍失敗，可能是網路環境（對稱 NAT、防火牆）擋住 P2P，換到同一個 Wi-Fi 或其他網路再試。

## 9. Git 與檔案慣例

- 不要 commit：`apps/web/.env.local`、`*.tsbuildinfo`、`.next/`、`node_modules/`、`.wrangler/`（都已在 `.gitignore`）。
- 有幾個檔案開頭帶 UTF-8 BOM（`apps/signaling/package.json`、`apps/web/app/globals.css`、`apps/web/lib/webrtc/*.ts`、`packages/shared/src/index.ts`）。目前不影響建置，修改時保持原樣即可，不需要特地清除。
