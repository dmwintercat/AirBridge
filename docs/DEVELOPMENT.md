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
| 瀏覽器 | 支援 WebRTC DataChannel 的現代瀏覽器 | 驗證過 Chromium 系桌面瀏覽器；iOS Safari 由使用者實測回報可用 |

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
| `npm run build:signaling` | `wrangler deploy --dry-run`：只打包、不部署 | ✅ 通過（打包後約 14.9 KiB） |
| `npm run lint`（= `lint:web`） | ESLint CLI + `next/core-web-vitals`、`next/typescript`，`--max-warnings 0` | ✅ 通過（2026-12-10 起，ROADMAP P1-6）。`next build` 偵測到 ESLint 後也會在建置時檢查 |
| `npm test` | Vitest（根目錄 `vitest.config.mts`） | ✅ 38 項通過（2026-12-10，ROADMAP P1-5），約 3～4 秒 |
| 瀏覽器 E2E | — | ⬜ 沒有：真正的 WebRTC 連線、UI、手機仍靠手動驗證清單 |

`npm test` 包含四組測試：

| 檔案 | 測什麼 |
| --- | --- |
| `packages/shared/src/index.test.ts` | 房號產生 / 驗證 / 正規化、顯示用工具 |
| `apps/web/lib/webrtc/data-channel-protocol.test.ts` | 用模擬 `bufferedAmount` 的假 DataChannel 接起兩端：文字與檔案傳輸、ACK、重複傳同一個檔案、兩端大小檢查、同時接收總量上限、格式錯誤、接收端中止、ACK 逾時、傳送中斷線、`peer-leaving`、釋放 Object URL |
| `apps/web/lib/i18n.test.ts` | 三種語言每則文案的 `{參數}` 一致、沒有空白文案、語言偵測、`isMessageKey` |
| `apps/signaling/test/signaling.test.ts` | 用 wrangler 的 `unstable_startWorker` 在本機啟動 Worker + Durable Object，以 WebSocket 測配對、權限檢查、離開與關閉房間、房間鎖定、Origin 白名單、IP 頻率限制、訊息灌爆防護。不需要 Cloudflare 帳號 |

**CI：** `.github/workflows/ci.yml` 在 push 與 PR 時依序執行 `npm ci`、typecheck、lint、test、`build:web`、`build:signaling`（Node 24，與 Vercel 一致），不會部署。2026-12-10 在乾淨的 checkout 照同樣步驟本機跑過一次並通過；**GitHub 上實際執行未驗證**（分支尚未 push）。

建議每次修改後至少執行：

```bash
npm run typecheck
```

```bash
npm run lint
```

```bash
npm test
```

```bash
npm run build:web
```

```bash
npm run build:signaling
```

### 手動驗證清單

自動化測試不包含瀏覽器與真正的 WebRTC，修改連線、傳輸或畫面後請手動確認：

- [ ] 建立房間 → 另一分頁加入 → 允許 → 兩邊顯示「已連線」
- [ ] 傳文字，對方收到
- [ ] 傳一個數 MB 的檔案，對方下載後內容一致
- [ ] 拒絕加入請求，加入者看到「對方拒絕了你的加入請求」
- [ ] 第三個分頁加入同一房號，收到「這個房間已經有兩台裝置了」
- [ ] 加入者關閉或重新整理頁面後，建立者顯示「對方已離開房間」，同一台或另一台裝置再次加入並能傳送
- [ ] 建立者關閉頁面後，加入者回到初始畫面並看到「建立房間的裝置已離開」或「房間也已關閉」的提示
- [ ] 傳大檔案時讓網路中斷幾秒再恢復（手機關 Wi-Fi 再打開，或用程式把 `iceConnectionState` 模擬成 `disconnected`），畫面顯示「網路不穩，等待恢復」，恢復後傳輸完成；中斷超過 10 秒則顯示失敗
- [ ] 傳完一個檔案後，再選同一個檔案一次，能再傳一次
- [ ] 建立者等待加入時看得到 QR Code，手機掃描後**不用按允許**就直接連線；手動輸入房號或用複製的連結加入時仍要允許
- [ ] 掃碼加入的裝置離開後，再掃一次（QR Code 已換新）仍能直接連線；用舊的 QR 連結則要允許
- [ ] 按「離開」後回到初始畫面，對方也顯示對應的提示
- [ ] 按「清除已結束」後列表清空，進行中的傳輸不受影響
- [ ] 頁尾平常不顯示技術資訊；網址加上 `?debug` 才顯示 Peer ID 與 signaling 網址，分享連結與 QR Code 不帶 `debug`
- [ ] 切換 EN / 繁中 / 日本語，畫面文字全部跟著換，重新整理後仍是選的語言；兩台裝置用不同語言也能正常配對與傳送
- [ ] 淺色與深色模式、手機寬度（約 375px）與桌面寬度的排版都正常
- [ ] 瀏覽器 console 沒有錯誤

本機測試正式 build 時注意：`npm run build:web` 會讀 `apps/web/.env.local`，裡面如果是正式的 signaling 網址，本機測試就會連到正式環境。要連本機 signaling，build 時加上 `NEXT_PUBLIC_SIGNALING_URL=ws://127.0.0.1:8787/ws`。另外 `next start` 的程序名稱是 `next-server`，停止時要確認舊的伺服器真的關掉了（例如 `lsof -nP -iTCP:3000 -sTCP:LISTEN`），否則會繼續提供舊的 build。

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

在專案根目錄執行：

```bash
cd apps/signaling && npx wrangler login
```

```bash
cd apps/signaling && npx wrangler deploy
```

- 線上網址：`https://airbridge-signaling.dmwintercat-cloudflare.workers.dev`，前端用的是 `wss://…/ws`。
- `wrangler login` 會開瀏覽器請你授權 Cloudflare；登入狀態會保留，下次通常不用再登入。
- ✅ 2026-12-07 用上面的指令把 `six-digit-room-code` 分支部署上線（Version ID `acbc0ca3-…`），並對線上 Worker 跑了 20 項 signaling 檢查，全部符合預期。
- 注意：signaling 協定改版時，舊版前端會連不上新版 Worker，前端要一起重新部署。

### 7.2 前端（Vercel）

前端部署在 **Vercel**：`https://airbridge-jade.vercel.app`（Vercel 專案名稱 `airbridge`）。部署方式是**用 Vercel CLI 手動上傳**，沒有連結 GitHub，所以 push 或合併到 `main` **不會**自動部署。

**部署指令（一定要在專案根目錄執行，不要在 `apps/web` 裡）：**

```bash
npx vercel@latest login
```

```bash
npx vercel@latest link --yes --project airbridge
```

```bash
npx vercel@latest deploy --prod --yes
```

- `login` 會給一個網址和代碼，在瀏覽器授權。`link` 只需要第一次做，會在根目錄產生 `.vercel/` 與 `.env.local`（內含 `VERCEL_OIDC_TOKEN`），兩者都已被 `.gitignore` 忽略，不要 commit。
- 為什麼要從根目錄上傳：前端 import `@airbridge/shared`（在 `packages/shared`），只上傳 `apps/web` 會找不到這個套件。

**Vercel 專案設定（2026-12-07 用 CLI 確認 / 修改）：**

| 設定 | 值 | 說明 |
| --- | --- | --- |
| Root Directory | `apps/web` | 2026-12-07 從 `.` 改成 `apps/web` |
| Install Command | `cd ../.. && npm install` | 2026-12-07 修改。在根目錄安裝才會建立 `@airbridge/shared` 的 workspace 連結；用預設的 `npm install` 會 build 失敗（`Can't resolve '@airbridge/shared'`） |
| Build Command | `npm run build` | 在 `apps/web` 執行 `next build` |
| Framework | Next.js | |
| Node.js | 24.x | |
| Git | 未連結 | |
| `NEXT_PUBLIC_SIGNALING_URL` | 已設在 Environment Variables（Development / Preview / Production） | 2026-03 設定；值已加密，從線上 bundle 確認是 `wss://airbridge-signaling.dmwintercat-cloudflare.workers.dev/ws` |

`NEXT_PUBLIC_SIGNALING_URL` 在建置時寫入 bundle，改了以後要重新部署才會生效。

✅ 2026-12-07 部署 `six-digit-room-code` 分支（commit `88cac2e`）到正式網址，並用兩個瀏覽器分頁在線上網站驗證：建立房間 → 加入 → 允許 → 「P2P 已連線」→ 文字傳送成功。檔案傳輸、手機、跨網路在線上**未驗證**。

另一種做法（未採用、未驗證）：在 `next.config.ts` 加上 `output: "export"` 改成純靜態網站，放到任何靜態主機。這需要修改設定，屬於 Roadmap 項目。

### 7.3 部署疑難排解（2026-12-07 實際遇到的問題）

| 問題 | 原因 | 解決方法 |
| --- | --- | --- |
| `wrangler whoami` 顯示 `You are not authenticated` | Cloudflare 登入已過期 | 執行 `npx wrangler login`，在瀏覽器按 Allow |
| Vercel build 失敗：`Module not found: Can't resolve '@airbridge/shared'` | 新版前端改成 import `packages/shared`，但 Vercel 預設只在 Root Directory（`apps/web`）裡 `npm install`，沒有建立 workspace 連結 | Install Command 改成 `cd ../.. && npm install`：`npx vercel@latest project update airbridge --install-command "cd ../.. && npm install"` |
| 舊版 Vercel 設定 Root Directory 是 `.` | 舊版是在 `apps/web` 裡上傳，且當時 shared 程式碼有一份複製在 `apps/web/lib/shared.ts` | 改成從專案根目錄上傳，Root Directory 設 `apps/web`：`npx vercel@latest project update airbridge --root-directory apps/web` |
| `vercel link` 自動在根目錄 `.gitignore` 加上 `.env*` | Vercel CLI 的預設行為 | `.gitignore` 原本就忽略 `.env`、`.env.local`、`.env.*.local`，所以把這行還原（`git checkout -- .gitignore`）。之後若再出現同樣修改，確認 `.env.local` 仍被忽略後還原即可 |
| `vercel env add NEXT_PUBLIC_SIGNALING_URL` 回報已存在 | 這個變數 2026-03 就設在所有 Environment | 不需要再設。要改值先 `vercel env remove` 再 `vercel env add`，然後重新部署 |
| 只部署 signaling 後，線上舊版前端連不上 | signaling 協定改版（6 位數字房號、確認加入），舊前端不相容 | 前端與 signaling 一起重新部署。目前網站沒有其他使用者，專案擁有者接受直接覆蓋正式環境、不另外建測試環境 |
| 第一次執行 `npx vercel@latest` 卡很久沒有輸出 | npx 正在下載 Vercel CLI | 等它下載完成，之後會出現登入網址與代碼 |
| 線上 console 出現 `Minified React error #418` | hydration mismatch（ROADMAP P0-4） | 2026-12-07 已修正並部署，正式網址載入時不再出現 |

驗證部署是否成功的方法：

- Signaling：`curl https://airbridge-signaling.dmwintercat-cloudflare.workers.dev/health` 應回傳 `{"ok": true}`；`/ws?roomCode=ABC123` 應回 400（新版只接受 6 位數字），`/ws?roomCode=123456` 不帶 WebSocket upgrade 應回 426。注意查詢參數名稱是 `roomCode`。
- 前端：打開正式網址，首頁應有「6 位數字房號」與「裝置代號」相關文字；用兩個分頁走一次建立 → 加入 → 允許 → 傳文字。

### 7.4 目前的部署限制

- 沒有 TURN：跨網路、行動網路、企業 / 校園網路可能連不上。
- Signaling 只接受 `ALLOWED_ORIGINS`（`apps/signaling/wrangler.toml` 的 `[vars]`）裡的網站連線，並限制同一個 IP 每 60 秒最多 30 條連線（`[[ratelimits]]`）。換前端網址時要更新白名單並重新部署 signaling。沒帶 Origin 的程式連線不會被白名單擋下，只受頻率限制。
- Cloudflare 的 Rate Limiting 計數是每個資料中心各自計算、最終一致，不是精確的全域上限（Cloudflare 文件的說明）；它的目的是讓濫用變慢，不是精確計費。
- Durable Object 使用一般 WebSocket API，連線期間 DO 會持續計費（量小時影響不大）。
- 正式環境前端必須是 HTTPS，否則剪貼簿等 API 無法使用。

## 8. 一般使用者操作流程

1. 在裝置 A 打開 AirBridge 網頁，按「立即建立房間」，畫面顯示 6 位數字房號與分享連結。
2. 把房號告訴裝置 B，或把分享連結傳給裝置 B。
3. 裝置 B 打開網頁，輸入房號（或直接開分享連結，房號會自動填好），按「加入這個房間」。裝置 B 畫面會顯示自己的「裝置代號」。
4. 裝置 A 跳出「有裝置想加入這個房間」，核對顯示的裝置代號與裝置 B 畫面上的一致，按「允許加入」。不認識就按「拒絕」。
5. 兩邊狀態變成「P2P 已連線」後：
   - 在「傳送文字」輸入文字，按「送出文字」。
   - 按「選擇圖片」或「選擇檔案」，或把檔案拖進虛線框（桌面版）。單檔上限 100MB。
6. 下方「傳輸列表」顯示進度；接收到的圖片可直接預覽，檔案可按「下載」。
7. 用完直接關閉頁面即可，不會留下任何紀錄。

**連線失敗時：** 重新建立房間再試一次；若仍失敗，可能是網路環境（對稱 NAT、防火牆）擋住 P2P，換到同一個 Wi-Fi 或其他網路再試。

## 9. Git 與檔案慣例

- 不要 commit：`apps/web/.env.local`、`*.tsbuildinfo`、`.next/`、`node_modules/`、`.wrangler/`（都已在 `.gitignore`）。
- 有幾個檔案開頭帶 UTF-8 BOM（`apps/signaling/package.json`、`apps/web/app/globals.css`、`apps/web/lib/webrtc/*.ts`、`packages/shared/src/index.ts`）。目前不影響建置，修改時保持原樣即可，不需要特地清除。
