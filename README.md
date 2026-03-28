# AirBridge

AirBridge 是一個以 **純 WebRTC DataChannel** 為核心的瀏覽器傳輸 MVP，目標是在不安裝 App、不做檔案中轉的前提下，讓兩台裝置透過網頁互傳文字、圖片與小型檔案。

這個版本刻意保持簡單：

- 不做帳號系統
- 不做永久儲存
- 不做檔案 relay
- 不做 TURN fallback
- 僅支援雙人房
- 僅支援 10MB 以下的小型圖片或檔案

## 功能說明

- 建立臨時房間，取得短碼與分享連結
- 使用短碼或連結加入房間
- 使用 WebRTC DataChannel 傳送：
  - 純文字
  - 圖片
  - 一般檔案
- 檔案先送 metadata，再送 chunk
- 傳送時依照 `bufferedAmount` 做流量控制，避免 DataChannel 堵塞
- 接收圖片後可直接預覽
- 接收其他檔案後可直接下載
- UI 明確區分 signaling、配對、連線、傳輸進度、成功與失敗

## 為何選純 WebRTC

這個專案的核心目標是「接近完全免費」與「檔案內容不經過伺服器」。

因此這個 MVP 採用：

- 前端：Next.js
- signaling：Cloudflare Workers + Durable Object
- 傳輸：WebRTC DataChannel
- NAT 穿透：公開免費 STUN

signaling 只交換 `offer / answer / ICE candidates`，不保存任何檔案內容。

## 專案結構

```text
apps/
  web/          Next.js 前端
  signaling/    Cloudflare Worker + Durable Object signaling
packages/
  shared/       共用型別、常數、事件 schema
```

## 系統架構

1. 使用者 A 建立房間，前端連上 signaling。
2. 使用者 B 用短碼或分享連結加入同一房間。
3. signaling 服務只轉送：
   - room create / join
   - offer
   - answer
   - ICE candidate
   - peer left
4. 兩端建立 WebRTC `RTCPeerConnection`。
5. DataChannel 開啟後，所有文字、圖片、檔案都只走 P2P。

## 傳輸協定

### 文字

文字訊息使用單筆 JSON envelope：

- `type: "text"`
- `text`
- `createdAt`

### 檔案 metadata

在傳送任何二進位內容前，先送：

- `type: "file-meta"`
- `transferId`
- `name`
- `size`
- `mimeType`
- `kind`

### 檔案 chunk

chunk 本體走二進位訊框，前 36 bytes 放 `transferId`，後面接實際 chunk。

這樣做的目的，是讓接收端能快速知道每個 chunk 屬於哪一個傳輸項目，而不必把每個 chunk 都包成大型 JSON。

### 傳輸完成

當所有 chunk 傳送完畢後，再送：

- `type: "file-complete"`
- `transferId`

### 流量控制

為了避免一次把太多資料塞進 DataChannel：

- 設定 `bufferedAmountLowThreshold`
- 當 `bufferedAmount` 超過上限時暫停送出
- 等到 `bufferedamountlow` 事件或水位下降後再繼續

## 本地執行方式

### 需求

- Node.js 20+
- npm 10+
- Cloudflare 帳號
- Wrangler CLI

### 安裝

```bash
npm install
```

### 啟動前端

```bash
npm run dev:web
```

### 啟動 signaling

```bash
npm run dev:signaling
```

## 環境變數

前端需要設定：

```bash
NEXT_PUBLIC_SIGNALING_URL=ws://127.0.0.1:8787/ws
```

正式部署時改成你的 Worker 網址，例如：

```bash
NEXT_PUBLIC_SIGNALING_URL=wss://airbridge-signaling.your-subdomain.workers.dev/ws
```

## Cloudflare signaling 部署

1. 進入 signaling 專案：

```bash
cd apps/signaling
```

2. 登入 Cloudflare：

```bash
npx wrangler login
```

3. 建立 Durable Object migration 後部署：

```bash
npx wrangler deploy
```

4. 把部署後的 `/ws` 網址填入前端的 `NEXT_PUBLIC_SIGNALING_URL`

## 已知限制

- 沒有 TURN，所以跨網路不保證 100% 連線成功
- 某些公司網路、校園網路、對稱 NAT 環境可能失敗
- 僅支援雙人房
- 僅支援 10MB 以下小檔案
- 不保存歷史訊息與檔案
- 重新整理頁面或離開房間後，暫存狀態會消失

## 後續可擴充方向

- 加入 TURN 以提高跨網路成功率
- 加入端到端加密驗證提示
- 加入 QR Code 分享連結
- 增加重傳、續傳與多人房
- 把圖片縮圖與訊息列表做得更完整

