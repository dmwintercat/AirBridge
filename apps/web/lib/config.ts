import type { ConnectionStage } from "./shared";

export const SIGNALING_URL = process.env.NEXT_PUBLIC_SIGNALING_URL ?? "ws://127.0.0.1:8787/ws";

export const STAGE_COPY: Record<ConnectionStage, { title: string; description: string }> = {
  "signaling-connecting": {
    title: "Signaling 連線中",
    description: "前端正在連接 signaling 服務，準備交換房間與 WebRTC 訊號。"
  },
  "signaling-ready": {
    title: "Signaling 已就緒",
    description: "已可建立房間或加入短碼，接下來等待另一台裝置。"
  },
  "peer-waiting": {
    title: "等待另一台裝置",
    description: "房間已經準備好，等另一端加入後就會開始 WebRTC 配對。"
  },
  "webrtc-connecting": {
    title: "WebRTC 建立中",
    description: "正在交換 offer、answer 與 ICE candidates，準備打開 DataChannel。"
  },
  "webrtc-connected": {
    title: "P2P 已連線",
    description: "DataChannel 已開啟，現在可以直接傳文字、圖片與檔案。"
  },
  "webrtc-failed": {
    title: "連線失敗",
    description: "WebRTC 沒有成功建立，可能是 NAT 或網路限制。"
  }
};


