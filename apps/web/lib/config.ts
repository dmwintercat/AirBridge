// signaling Worker 的網址，在建置時從 NEXT_PUBLIC_SIGNALING_URL 寫入（改了要重新 build）。
// 介面文案（狀態、錯誤代碼的說明）已經搬到 lib/i18n.ts，依使用者選的語言顯示。
export const SIGNALING_URL = process.env.NEXT_PUBLIC_SIGNALING_URL ?? "ws://127.0.0.1:8787/ws";
