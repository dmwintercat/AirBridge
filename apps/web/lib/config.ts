import { ROOM_CODE_LENGTH, type ConnectionStage, type RoomErrorCode } from "@airbridge/shared";

export const SIGNALING_URL = process.env.NEXT_PUBLIC_SIGNALING_URL ?? "ws://127.0.0.1:8787/ws";

export const STAGE_COPY: Record<ConnectionStage, { title: string; description: string }> = {
  idle: {
    title: "尚未建立房間",
    description: `建立房間，或輸入 ${ROOM_CODE_LENGTH} 位數字短碼加入。`
  },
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
  "webrtc-reconnecting": {
    title: "網路不穩，等待恢復",
    description: "P2P 連線暫時中斷，正在等待網路恢復；恢復後會自動繼續，傳到一半的檔案不用重傳。"
  },
  "webrtc-failed": {
    title: "連線失敗",
    description: "WebRTC 沒有成功建立，可能是 NAT 或網路限制。"
  }
};

// 後端只回傳錯誤代碼，實際顯示給使用者的中文文字集中放在這裡。
export const ROOM_ERROR_COPY: Record<RoomErrorCode, string> = {
  "invalid-message": "送出的資料格式不正確。",
  forbidden: "沒有權限執行這個操作。",
  "room-not-found": "找不到這個房間，請確認短碼，或請對方重新建立房間。",
  "room-exists": "這組短碼剛好被使用中，請重新建立房間。",
  "room-full": "這個房間已經有兩台裝置了。",
  "room-busy": "目前有另一台裝置正在等待確認，請稍後再試。",
  "room-closed": "建立房間的裝置已離開，請重新加入。",
  "room-locked": "加入請求被拒絕或逾時太多次，這個房間已關閉，請重新建立房間。",
  "room-expired": "房間已逾時，請重新建立房間。",
  "join-rejected": "對方拒絕了你的加入請求。",
  "join-timeout": "對方沒有及時確認，請再試一次。",
  "peer-not-found": "對方已不在房間內。",
  "rate-limited": "連線或操作太頻繁，請等一分鐘後再試。"
};
