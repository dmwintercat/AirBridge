# Changelog

本文件依據 Git 提交紀錄整理。專案尚未發布任何版本或 tag，`package.json` 版本一直是 `0.1.0`。日期為 commit 時間（+0900）。

## [未發布]（2026-12-16 已由 PR #1 合併到 `main`）

### 2026-12-17 — 紀錄手機測試與升級決定

- 專案擁有者回報手機實測正常：掃 QR Code 直接連線（不用按允許）、深色模式。ROADMAP P2-9 改為 ✅。
- 專案擁有者決定暫緩升級 Next.js 16（ROADMAP P1-15）。

### 2026-12-16 — README 三種語言

- 新增繁中版 `README.zh-TW.md` 與日文版 `README.ja.md`，內容與英文版 `README.md` 相同；三份開頭都有語言切換連結。

### 2026-12-16 — 頁尾精簡

- 「隱私與運作方式」改名為「隱私與安全」，三種語言改寫為較精簡的條列，並新增「掃描 QR Code 的裝置可直接加入，請只讓信任的裝置掃描」。
- 技術資訊（Peer ID、signaling 網址）只在網址帶 `?debug` 時顯示；分享連結會去掉 `debug` 參數。
- 頁尾不再顯示「開放原始碼 · MIT 授權」；授權仍是 MIT（`LICENSE`）。
- 驗證：typecheck、lint、52 項測試、`build:web` 通過；本機確認平常不顯示技術資訊、`?debug` 時顯示。
- **部署**：2026-12-16 前端已部署；正式網址確認平常沒有技術資訊與授權字樣、`?debug` 時顯示技術資訊，且分享連結不帶 `debug`。

### 2026-12-16 — 掃 QR Code 免確認（ROADMAP P2-9）

- 2026-12-16 專案擁有者手機實測回報（12-10 部署的版本）：掃 QR Code 加入、重新傳同一個檔案、手機傳文字到電腦並複製、切換語言並記住、手機離開都正常（清單第 1～6 項）。深色模式未測。
- 專案擁有者決定：只有掃 QR Code 免確認，手動輸入房號與複製的分享連結仍要按「允許」。
- QR Code 帶一次性 128-bit 邀請碼（放在網址 `#` 後面，不會送給網站伺服器）；signaling 比對相符就直接加入並作廢邀請碼，建立者再換一組新的（新訊息 `room:invite`，只接受建立者）。錯誤或用過的邀請碼改走一般確認流程。掃碼加入會取消別人正在等待的請求，不計入拒絕次數。
- 協定改版：`room:create` / `room:join` 加上選用欄位 `inviteToken`、新增 `room:invite`、`peer:joined` 加上 `viaInvite`。舊版 signaling 會忽略新欄位，但不認得 `room:invite`，所以**前端與 signaling 要一起部署**。
- 測試：shared 邀請碼 2 項、signaling 整合 7 項，共 52 項通過。本機兩分頁驗證直接連線、已開頁面再掃、用過的邀請碼改為需要確認、換新邀請碼後可再掃與傳文字。4 次本機嘗試中有 1 次雙方停在 ICE checking（signaling 交換已完成），之後 3 次都正常，原因未查明。
- **部署**：2026-12-16 前端與 signaling 已一起部署；正式網址兩分頁驗證：解碼 QR Code 打開後直接連線（不用允許）並傳 5MB 檔案成功，手動輸入房號仍需要允許。**手機未驗證。**

### 2026-12-10 — 介面重新設計、三種語言、隱私說明、MIT 授權（ROADMAP P1-11、P1-12、P1-14、P2-5）

- **授權（P1-12）**：專案擁有者決定採用 MIT，新增 `LICENSE`。
- **介面重新設計**：專案擁有者選擇「極簡工具感」。手機優先、單欄、自動淺色 / 深色；首頁一個「建立房間」主按鈕加房號輸入；房間畫面依狀態顯示分享卡（房號、QR Code、連結）、加入請求卡、等待卡、失敗說明或傳送區（拖放區、訊息輸入）；傳輸紀錄改成精簡列表，文字訊息可一鍵複製；檔案選擇器可一次選多個檔案。
- **多國語言（P2-5）**：英文、繁體中文、日文（`apps/web/lib/i18n.ts`，不使用套件）。依瀏覽器語言自動選擇，可在頁首切換並記在 `localStorage`。連線程式（signaling client、peer、DataChannel 協定）改成回傳文案代碼，由畫面翻譯；`transfer-error` 改傳代碼，兩台裝置各自用自己的語言顯示。原本 `lib/config.ts` 的 `STAGE_COPY`、`ROOM_ERROR_COPY` 移到 `i18n.ts`。
- **文案整理（P1-14）**：主畫面不再出現技術名詞；連線失敗時說明原因與做法。
- **隱私說明（P1-11）**：頁尾折疊區說明誰看得到什麼，以及技術資訊。
- 測試：新增 `i18n.test.ts`（參數一致、語言偵測），共 43 項通過。
- 驗證：typecheck、lint、test、`build:web`、`build:signaling` 通過；本機兩分頁（手機寬度與桌面寬度、淺色與深色、繁中與日文、英文切換）走完建立 → 加入 → 允許 → 傳文字、3MB 檔案與圖片（內容大小一致）→ 離開。2026-12-10 已部署前端（signaling 不需變更），正式網址兩分頁走完建立 → 加入 → 允許 → 傳 5MB 檔案成功。**手機實機未驗證；日文文案未經母語者校對。**

### 2026-12-10 — 相依升級、lint、自動化測試、CI、signaling 防護（ROADMAP P1-1、P1-2、P1-5、P1-6）

- **相依升級**：`npm audit fix`（不跨大版本）：Next 15.5.14 → 15.5.29、wrangler 4.77.0 → 4.172.1。剩下 Next 15 內建 `postcss` 的警告要升級 Next 16，列為 ROADMAP P1-15。
- **Lint（P1-6）**：改用 ESLint 9 CLI + Next 官方規則，`npm run lint` 不允許警告。
- **自動化測試（P1-5）**：Vitest，根目錄 `npm test`，38 項：shared 純函式、DataChannel 協定（假 DataChannel）、signaling 整合測試（本機啟動 Worker + DO）。原本暫存區的 signaling 測試腳本的情境都已搬進來。沒有瀏覽器 E2E。
- **CI**：GitHub Actions 跑 typecheck、lint、test、兩個 build。
- **Signaling 防護（P1-1）**：Origin 白名單、每個 IP 每 60 秒最多 30 條連線（Cloudflare Rate Limiting binding）、每條連線 10 秒最多 100 則訊息；新錯誤代碼 `rate-limited`。
- **加入請求騷擾（P1-2）**：加入請求逾時也計入拒絕次數，累計 3 次關閉房間。
- 驗證：typecheck、lint、test、`build:web`、`build:signaling` 通過；另外在乾淨的 checkout 照 CI 步驟本機跑過一次。CI 在 GitHub 上實際執行未驗證（未 push）。
- **部署**：2026-12-10 已部署：正式環境 Origin 檢查已確認（其他網站 403、正式網址 101），正式網址兩分頁傳 5MB 成功。正式環境的 IP 頻率限制、訊息灌爆防護未實測（只有本機整合測試）；iPhone 手動測試待進行。

### 2026-12-10 — 離開房間、QR Code、複製失敗提示、清除紀錄

- **P2-1「離開房間」按鈕**：通知對方後回到初始畫面；有傳輸進行中時先確認。
- **P2-2 QR Code**：建立者等待加入時顯示分享連結的 QR Code。新增相依 `qrcode-generator`（MIT、無相依，頁面 JS 從 10.7 kB 增加到 18.8 kB），專案擁有者同意。
- **P2-3 複製失敗提示**：剪貼簿無法使用時，選取分享連結並提示手動複製。
- **P2-4（部分）清除紀錄**：清除已結束的傳輸紀錄，並釋放收到檔案佔用的記憶體；進行中的傳輸保留。取消傳輸尚未實作。
- 驗證：`typecheck`、`build:web`、`build:signaling` 通過；本機兩分頁驗證以上四項（QR Code 用瀏覽器 `BarcodeDetector` 解碼，內容等於分享連結；剪貼簿失敗以程式模擬；清除後原本的 Object URL 已無法讀取；加入者與建立者按「離開房間」後對方都回到正確畫面）。手機實際掃描 QR Code 未驗證。
- 2026-12-10 部署前端到 Vercel（第一次因網路錯誤 `fetch failed` 失敗，重試成功；signaling 不需要更新）。正式網址驗證：QR Code 解碼為正式分享連結；同一個檔案連續傳兩次都完成；接收端清除紀錄後列表清空；加入者按「離開房間」後建立者回到等待畫面、QR Code 重新出現。

### 2026-12-10 — 修正無法重複傳送同一個檔案

- 問題（專案擁有者實測發現）：傳完一個檔案後，再選同一個檔案沒有任何反應，列表只顯示上一次的「完成」。原因是檔案選擇器選完後沒有清空，瀏覽器認為值沒變而不觸發 `change`。和離開、重新加入房間無關。
- 修正：選完檔案後先複製檔案清單，再清空 input。
- 驗證：`typecheck`、`build:web`、`build:signaling` 通過；本機兩分頁連續傳同一個檔案兩次，選完後 input 已清空，接收端收到兩個檔案。本機是用程式設定 `input.files`，不是真的打開檔案選擇器；真實操作待部署後確認。與下一項一起部署。

### 2026-12-09 — 網路短暫中斷的寬限期（ROADMAP P1-9）

- ICE `disconnected` 不再立刻判定失敗：進入新的連線狀態 `webrtc-reconnecting`（「網路不穩，等待恢復」），10 秒（`ICE_DISCONNECTED_GRACE_MS`）內恢復就繼續傳輸，逾時才判定失敗。
- P2P 已建立時（含寬限期），signaling 斷線、`room-closed`、`peer:left` 都先保留 P2P；建立者等 P2P 也失敗才當作對方離開。
- 新增 DataChannel 訊息 `peer-leaving`：頁面關閉時通知對方，對方立刻回到正確畫面，不用等寬限期。
- 驗證：`typecheck`、`build:web`、`build:signaling` 通過；本機兩分頁以程式模擬 ICE `disconnected`（4 秒後恢復：100MB 傳輸完成；超過 10 秒：判定失敗並回到等待加入）、關閉加入者的 signaling WebSocket（P2P 仍可傳文字）、加入者與建立者離開頁面（對方立刻回到正確畫面）。真實網路中斷未驗證。
- 專案擁有者 2026-12-10 用 iPhone 實測：傳輸中斷網再連上，傳輸成功（行動網路是否開啟未記錄）。
- 2026-12-10 部署前端到 Vercel（signaling 不需要更新）。正式網址驗證：模擬 ICE `disconnected` 3 秒後恢復，30MB 傳輸完成；加入者離開頁面後建立者 1.5 秒內回到「等待另一台裝置」。

### 2026-12-09 — 單檔上限提高到 100MB（ROADMAP P1-10）

- `MAX_FILE_SIZE_BYTES` 從 10MB 改為 100MB。
- 接收端每 8 MiB 把 chunk 合併成 Blob 片段，組裝完整檔案時不再複製一份，降低記憶體峰值。
- 接收端限制同時接收中的檔案宣告大小總和不超過 100MB，超過就拒收並通知傳送端。
- 傳送與接收的進度只在百分比改變時更新畫面。
- 驗證：`typecheck`、`build:web`、`build:signaling` 通過；本機同機 Chromium 兩分頁傳 100 MiB 檔案約 11 秒，SHA-256 一致；超過上限的檔案被擋下並顯示錯誤。同時接收總量的拒收只做程式碼檢查。
- 2026-12-09 部署前端到 Vercel（signaling 不需要更新）。正式網址驗證：同機 Chromium 兩分頁傳 100 MiB 檔案約 8 秒，狀態 completed，SHA-256 一致。
- 專案擁有者 2026-12-09 實測：電腦傳 100 MiB 檔案到 iPhone Safari（正式網址），iPhone 顯示可下載狀態（接收端要核對收到的大小剛好等於宣告大小才會產生下載連結），電腦端顯示完成。iPhone 存檔到「檔案」App、iPhone 傳 100MB 到電腦未驗證（專案擁有者判斷傳送端逐塊讀檔、風險低，決定不測）。

### 2026-12-07 — 傳輸完成確認（ROADMAP P1-3）

- 新增 DataChannel 訊息 `file-ack` 與傳輸狀態 `confirming`（`packages/shared`）。
- 傳送端送完檔案後顯示 `confirming`，收到接收端的 `file-ack` 才顯示 `completed`；30 秒（`FILE_ACK_TIMEOUT_MS`）內沒收到、連線中斷或收到 `transfer-error` 則顯示 `failed`。
- 接收端檔案不完整、傳送端中途失敗時，都會送 `transfer-error` 通知對方。
- 驗證：`typecheck`、`build:web`、`build:signaling` 通過；本機兩分頁傳 8MB 檔案（sending → confirming → completed，SHA-256 一致）；傳到 24% 時接收端離開，傳送端顯示失敗。ACK 逾時只做程式碼檢查。
- 2026-12-08 部署前端到 Vercel（signaling 不需要更新）。正式網址驗證：5MB 檔案狀態依序為 sending → confirming → completed，SHA-256 一致。

### 2026-12-07 — 修正 ROADMAP P0-1～P0-7

- **P0-1 重新配對**：每次配對都建立新的 `RTCPeerConnection`；對方離開時丟掉舊連線。加入者離開後，同一台或另一台裝置可以重新加入。
- **P0-2 連線狀態**：只有 DataChannel 開啟才顯示「P2P 已連線」。
- **P0-3 建立者離開**：signaling 關閉整個房間，加入者收到 `room-closed`，不再卡在等待畫面。
- **P0-4 hydration**：peerId 改在瀏覽器端產生。
- **P0-5 協商錯誤**：signaling 訊息依序處理並接住錯誤；協商失敗會顯示錯誤；新增 ICE candidate 暫存。
- **P0-6 接收端驗證**：檢查訊息格式、檔案大小與實際收到的位元組數；拒收時通知傳送端停止。
- **P0-7 Object URL**：接收檔案超過 100 MiB 時從最舊的開始釋放。
- 修正 B9：對方離開時建立者顯示「對方已離開房間」而不是「DataChannel 已關閉」。
- 傳送中斷線時不再把沒送完的檔案標成完成。
- 驗證：`typecheck`、`build:web`、`build:signaling` 通過；signaling Node 腳本 24/24；本機兩分頁實測重新配對、建立者離開、3MB 檔案。
- 同日部署：signaling（Version ID `ac97670f-…`，線上 signaling 腳本 24/24）與前端（Vercel）。正式網址上驗證：載入無 hydration 錯誤、加入者離開後新分頁重新加入並傳文字成功、建立者離開後加入者回到初始畫面並顯示提示。
- 專案擁有者用手機在正式網址實測成功：手機離開後重新加入、電腦關閉網頁後手機顯示提示。
- ROADMAP 新增「四、公開上線計畫」與 P1-11～P1-14（隱私說明、授權條款、用量監控、介面文案）；更新已被 P0 修正的風險描述。

### 2026-12-06 — 文件整理（`docs` commit）

- 改寫 `README.md` 為英文的專案介紹。
- 新增 `AGENTS.md`（AI coding agent 開發指引）。
- 新增 `docs/PROJECT_OVERVIEW.md`、`docs/ARCHITECTURE.md`、`docs/DEVELOPMENT.md`、`docs/ROADMAP.md`、`docs/CHANGELOG.md`。
- 原 README 中的中文傳輸協定與部署說明移到 `docs/ARCHITECTURE.md`、`docs/DEVELOPMENT.md`。
- 2026-12-07：補充目前的線上部署（前端 Vercel、signaling Cloudflare Workers）。

### 2026-12-07 — 部署本分支到正式環境

- Signaling 以 `wrangler deploy` 更新為本分支版本；前端以 Vercel CLI 部署到 `https://airbridge-jade.vercel.app`。
- Vercel 專案設定改為 Root Directory `apps/web`、Install Command `cd ../.. && npm install`（原本的設定無法 build 新版）。
- `docs/DEVELOPMENT.md` 記錄部署步驟與 Vercel 設定。
- 專案擁有者在正式網址實測：手機行動網路 ↔ 電腦 Wi-Fi、iPhone Safari 可用；同一個 Wi-Fi 未測試。
- ROADMAP 新增 P1-10「提高單檔上限到最多 100MB」；P3-1 GB 等級串流改為目前不規劃。

### 2026-12-06 — `3c8f112` Ignore TypeScript build info files

- `.gitignore` 新增 `*.tsbuildinfo`。
- 同時清掉了工作目錄中幾個未追蹤的檔案（已合併的 patch 檔、個人用的 TypeScript 讀碼筆記、`tsconfig.tsbuildinfo`）；這些檔案從未進入版本控制，所以不出現在 diff 中。

### 2026-12-06 — `4dacd94` Restore UI redesign and teaching comments on top of room approval flow

- 首頁改版：快速開始步驟、「建立新房間 / 加入現有房間」兩張操作卡、房號大字顯示、角色與裝置代號摘要卡、可折疊的技術資訊、未連線時的提示橫幅、空的傳輸列表提示。
- 在新的確認加入流程上接回改版 UI，所有房號長度改用 `ROOM_CODE_LENGTH`。
- `signaling-client.ts` 補回中文教學註解。

### 2026-12-06 — `aa662c7` Switch room codes to 6 digits and require creator approval to join

- 房號從 6 位英數字改為 **6 位純數字**，以 Web Crypto + rejection sampling 產生。
- 新增**建立者確認加入**機制：`join:pending`、`join:request`、`join:decision`、`join:cancelled`、`room:joined`；加入請求 60 秒逾時；累積拒絕 3 次關閉房間。
- 錯誤改為錯誤代碼（`RoomErrorCode`），中文文案集中在前端 `lib/config.ts`。
- Signaling 以 WebSocket 連線本身判斷寄件者，不再信任訊息裡的 `peerId` / `fromPeerId`；未確認的連線不能轉送 signal。
- 房間有效期分為等待中 5 分鐘、配對後閒置 15 分鐘；新增註冊逾時 10 秒與 64K 字元訊息上限。
- 加入不存在的房號不再憑空建立房間（`room-not-found`）；房號碰撞回 `room-exists`，前端自動換碼重試。
- 前端改為只在建立 / 加入房間時才連 signaling（不再預先連到 `LOBBY`），並忽略舊連線的延遲事件。
- 刪除重複的 `apps/web/lib/shared.ts`，前端直接 import `@airbridge/shared`（`next.config.ts` 加上 `transpilePackages`）。
- 新增連線狀態 `idle`。

這個 commit 是套用一份外部提供的 patch 檔，patch 的原作者與撰寫過程無法從 Git 紀錄確認。

## 2026-03-28 — `3f87bff` Initial commit

最初的 MVP：

- npm workspaces monorepo：`apps/web`（Next.js）、`apps/signaling`（Cloudflare Worker + Durable Object）、`packages/shared`。
- 建立 / 加入房間（6 位英數字短碼、分享連結），雙人房。
- WebRTC DataChannel 傳送文字、圖片、一般檔案（≤10MB），64KB 分塊與 `bufferedAmount` 流量控制。
- 圖片預覽、檔案下載、傳輸進度。
- 中文 README，說明架構、傳輸協定與部署方式。

初始 commit 之前的開發過程沒有留下 Git 紀錄。
