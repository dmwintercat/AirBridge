# AGENTS.md — AirBridge 開發指引

給 AI coding agent 的專案規則。開始修改前請先讀完本文件，細節見 `docs/`。

## 專案一句話

瀏覽器對瀏覽器的小檔案傳輸 MVP：Next.js 前端 + Cloudflare Worker / Durable Object signaling + WebRTC DataChannel。檔案只走 P2P，伺服器只轉送 signaling。

## 必讀文件

| 要做的事 | 先讀 |
| --- | --- |
| 任何修改 | 本文件、`docs/ROADMAP.md`（已知 bug 與優先序） |
| 改連線、協定、signaling | `docs/ARCHITECTURE.md` |
| 跑指令、部署 | `docs/DEVELOPMENT.md` |

## 目錄與職責

- `packages/shared/src/index.ts`：**所有**跨端常數、訊息型別、房號函式。前後端訊息格式只在這裡定義。
- `apps/signaling/src/index.ts`：Worker 入口 + `RoomDurableObject`。
- `apps/web/app/ui/airbridge-client.tsx`：UI 與連線狀態。
- `apps/web/lib/signaling-client.ts`：WebSocket 包裝。
- `apps/web/lib/webrtc/airbridge-peer.ts`：`RTCPeerConnection` 生命週期。
- `apps/web/lib/webrtc/data-channel-protocol.ts`：文字 / 檔案分塊協定。
- `apps/web/lib/config.ts`：signaling URL。
- `apps/web/lib/i18n.ts`：介面文案（英文、繁中、日文）與翻譯函式。

## 指令（皆已對照 package.json）

```bash
npm install
npm run dev:signaling      # wrangler dev，127.0.0.1:8787
npm run dev:web            # next dev，localhost:3000
npm run typecheck          # web + signaling 的 tsc --noEmit
npm run build:web          # next build
npm run build:signaling    # wrangler deploy --dry-run（不會真的部署）
npm run lint               # ESLint（apps/web），--max-warnings 0
npm test                   # Vitest：shared、DataChannel 協定、signaling 整合測試（自動啟動本機 Worker）
```

- 自動化測試涵蓋 shared 純函式、`DataChannelProtocol`（用假的 DataChannel）與 signaling（用 `unstable_startWorker` 啟動真的 Worker + DO）。**沒有**瀏覽器 E2E：真正的 WebRTC 連線、UI 與手機仍要照 `docs/DEVELOPMENT.md` 的手動驗證清單測試。
- 修改協定或 signaling 時，要同時新增 / 更新對應的測試。
- GitHub Actions（`.github/workflows/ci.yml`）在 push / PR 時跑 typecheck、lint、test 與兩個 build；不會部署。

## 必須遵守的規則

1. **保持輕量。** 不要為了小功能引入大型相依（UI 框架、狀態管理、WebRTC 包裝函式庫）。新增相依前先說明理由。
2. **伺服器不碰檔案內容。** 不要讓 signaling 保存、記錄或中轉任何使用者內容；不要加入 log 使用者 IP 或房號的程式。
3. **Signaling 不信任客戶端欄位。** 寄件者身分一律用 `getPeerIdBySocket(socket)` 判斷；新的訊息型別也要檢查「這條連線是否有權限」。
4. **訊息型別改在 shared。** 新增或修改 signaling / DataChannel 訊息時，先改 `packages/shared`，再同時更新兩端；錯誤用 `RoomErrorCode`，文案加到 `lib/i18n.ts`（`roomError.<代碼>`，三種語言都要補）。
5. **房號長度用 `ROOM_CODE_LENGTH`**，不要寫死 `6`；房號驗證用 `isValidRoomCode()` / `normalizeRoomCode()`。
6. **只有建立者送 offer。** 不要改成雙方都能發起，除非同時處理 glare。
7. **保留中文教學註解。** 程式碼中的中文註解是給學習者看的，修改時同步更新，不要刪除；新程式碼的註解也用繁體中文。
8. **文件語言。** `README.md` 用英文，另有繁中版 `README.zh-TW.md` 與日文版 `README.ja.md`，三份開頭都有語言切換連結；修改 README 時三份要同步更新。`AGENTS.md` 與 `docs/` 用繁體中文，技術名詞保留英文。
9. **不要 commit**：`apps/web/.env.local`、`*.tsbuildinfo`、`.next/`、`.wrangler/`、`node_modules/`。
10. **Git**：不要自動 push、不要合併到 `main`、不要改寫既有 commit。功能修改與文件修改分開 commit。
11. **不要捏造。** 文件中的功能、測試結果與歷史必須對得上程式碼與 Git 紀錄；沒驗證的事寫明「未驗證」。

## 已知陷阱

- `@airbridge/shared` 以 TS 原始碼共用，前端靠 `next.config.ts` 的 `transpilePackages`，兩個 app 的 `package.json` 都沒有宣告這個相依。移動或改名 shared 套件時要一起處理。
- `apps/web/tsconfig.json` 沒有 extend `tsconfig.base.json`；signaling 有。
- `peerId` 在 `useEffect` 裡產生（避免 hydration mismatch），第一次 render 時是空字串；用到 `peerId` 的地方要能處理空值。
- 每次配對都建立新的 `RTCPeerConnection`；`AirBridgePeer` 用 `isCurrent()` 忽略舊連線晚到的事件。改連線流程時不要拿掉這些檢查。
- 「可以傳送」只看 DataChannel `open`，不要再用 ICE `connected` 判斷。
- `SignalingClient` 會把訊息排隊依序處理；處理函式可以 `await`，但不要在裡面等待另一則 signaling 訊息，否則會卡住佇列。
- 建立者離開時 signaling 會關閉整個房間（`room-closed`）。
- ICE `disconnected` 有 10 秒寬限期（`webrtc-reconnecting`）。P2P 已建立時（含寬限期）signaling 斷線、`room-closed`、`peer:left` 都不會立刻拆掉 P2P；判斷「P2P 已建立」用 `isPeerConnectionEstablished()`，不要只比對 `webrtc-connected`。
- 部分檔案有 UTF-8 BOM，維持原樣即可。
- **介面文字不要寫死在程式裡。** 一律在 `lib/i18n.ts` 新增 key（先加英文，TypeScript 會要求繁中、日文也補上），畫面用 `t(key)` 顯示。`lib/` 的連線程式只回傳 `MessageKey`，不要回傳任何語言的句子；DataChannel 的 `transfer-error` 也只傳 key，讓兩台裝置各用自己的語言顯示。文案中的 `{參數}` 三種語言要一致（`i18n.test.ts` 會檢查）。
- 修改 `NEXT_PUBLIC_SIGNALING_URL` 後要重新 build，它在建置時寫入 bundle。
- **部署**：前端在 Vercel（CLI 手動部署，沒有連 GitHub），signaling 在 Cloudflare Workers。Vercel 指令一定要在**專案根目錄**執行；Vercel 專案的 Root Directory 是 `apps/web`、Install Command 是 `cd ../.. && npm install`，改掉會讓 build 找不到 `@airbridge/shared`。完整步驟與遇過的問題見 `docs/DEVELOPMENT.md` 第 7 節。
- **部署是對外動作**：執行 `wrangler deploy` 或 `vercel deploy --prod` 前要先取得使用者同意。登入（`wrangler login`、`vercel login`）需要使用者在瀏覽器授權。
- signaling 協定改版時，前端和 signaling 要一起部署，否則線上舊前端會連不上。
- **前端網址改了（例如自訂網域）要更新 `apps/signaling/wrangler.toml` 的 `ALLOWED_ORIGINS` 並重新部署 signaling**，否則瀏覽器會被 Origin 檢查擋下（403）。
- signaling 以 IP 做頻率限制（`CONNECT_RATE_LIMITER`），IP 只當計數用的 key，**不要**記錄或保存。

## 完成一項修改前的檢查

- [ ] `npm run typecheck`、`npm run lint`、`npm test` 通過
- [ ] `npm run build:web` 與 `npm run build:signaling` 通過
- [ ] 連線 / 傳輸相關：完成手動驗證清單
- [ ] 修改了行為或協定：同步更新 `docs/ARCHITECTURE.md`、`docs/PROJECT_OVERVIEW.md` 的狀態表、`docs/ROADMAP.md`
- [ ] 在 `docs/CHANGELOG.md` 的「未發布」區塊記錄
