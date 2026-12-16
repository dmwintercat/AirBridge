// 介面多國語言（英文、繁體中文、日文）。
// 不使用 i18n 套件：文案量不大，一個物件加一個取代 {參數} 的函式就夠了，保持輕量。
//
// 用法：
// - 程式裡（包含 lib/ 的連線程式）只傳「文案代碼」（MessageKey），例如 "transfer.interrupted"；
// - 畫面顯示時才用 translate(locale, key, params) 換成目前語言的文字。
// 這樣連線程式不用知道使用者選了什麼語言，兩台裝置用不同語言也不會互相傳錯語言的訊息。
import {
  ICE_DISCONNECTED_GRACE_MS,
  MAX_FILE_SIZE_BYTES,
  ROOM_CODE_LENGTH,
  formatBytes,
  type RoomErrorCode
} from "@airbridge/shared";

export type Locale = "en" | "zh-Hant" | "ja";

export const LOCALES: ReadonlyArray<{ code: Locale; label: string }> = [
  { code: "en", label: "EN" },
  { code: "zh-Hant", label: "繁中" },
  { code: "ja", label: "日本語" }
];

// 英文是基準：新增文案時先加在這裡，TypeScript 會要求另外兩種語言也補上同一個 key。
const en = {
  "app.tagline": "Send files between your devices",
  "app.subtitle": "Straight from one browser to another. Nothing is uploaded or stored.",
  "lang.label": "Language",

  "home.create": "Create a room",
  "home.createHint": "You'll get a {length}-digit code to share with the other device.",
  "home.or": "or join with a code",
  "home.codeLabel": "{length}-digit room code",
  "home.join": "Join",

  "room.code": "Room code",
  "room.share": "Scan the QR code with the other device to connect right away. Anyone who uses the code or link instead needs your approval.",
  "room.copyLink": "Copy link",
  "room.linkLabel": "Room link",
  "room.qrLabel": "QR code for joining this room",
  "room.leave": "Leave",
  "room.leaveConfirm": "A transfer is still in progress and will stop if you leave. Leave anyway?",
  "room.yourDevice": "Your device code",

  "request.title": "A device wants to join",
  "request.check": "Make sure this matches the device code shown on the other device. Decline if you don't recognize it.",
  "request.allow": "Allow",
  "request.decline": "Decline",

  "send.dropTitle": "Drop files here",
  "send.dropHint": "Up to {limit} per file",
  "send.choose": "Choose files",
  "send.textPlaceholder": "Type a message…",
  "send.textLabel": "Message",
  "send.textSend": "Send",

  "transfers.title": "Transfers",
  "transfers.clear": "Clear finished",
  "transfers.empty": "Nothing sent yet. Try a message or a file.",
  "transfer.text": "Text message",
  "transfer.sent": "Sent",
  "transfer.received": "Received",
  "transfer.download": "Download",
  "transfer.copy": "Copy",
  "transfer.copied": "Copied",
  "transfer.status.pending": "Waiting",
  "transfer.status.sending": "Sending",
  "transfer.status.confirming": "Waiting for confirmation",
  "transfer.status.receiving": "Receiving",
  "transfer.status.completed": "Done",
  "transfer.status.failed": "Failed",

  "failed.hint":
    "Some networks (office, school or mobile) block direct connections between devices. Try again, or put both devices on the same Wi-Fi.",
  "failed.retry": "Start over",

  "privacy.title": "Privacy & how it works",
  "privacy.direct":
    "Files and messages go directly between the two devices over an encrypted WebRTC connection. They are never uploaded to or stored on a server.",
  "privacy.servers":
    "To connect the devices, a small server on Cloudflare passes connection details between them, and a Google STUN server helps each device find its network address. These services, and the other device, can see your IP address.",
  "privacy.deviceCode":
    "Checking the device code helps you make sure you're connecting to the right device, but it can't fully protect against a compromised connection server.",
  "privacy.noRelay": "There is no relay server, so on some networks the devices can't connect to each other.",
  "privacy.tech": "Technical details",
  "footer.license": "Open source · MIT License",

  "stage.idle": "Not connected",
  "stage.signaling-connecting": "Connecting…",
  "stage.signaling-ready": "Ready",
  "stage.peer-waiting": "Waiting for the other device",
  "stage.webrtc-connecting": "Connecting to the other device…",
  "stage.webrtc-connected": "Connected",
  "stage.webrtc-reconnecting": "Network unstable, reconnecting…",
  "stage.webrtc-failed": "Connection failed",

  "notice.creating": "Creating a room…",
  "notice.created": "Room ready. Waiting for another device to join.",
  "notice.joining": "Sending your join request…",
  "notice.joiningViaQr": "Joining with the QR code…",
  "notice.joinPending": "Request sent. On the other device, check that your device code matches and tap Allow.",
  "notice.joinRequest": "A device wants to join. Check its code before allowing it.",
  "notice.joinCancelled": "The join request was cancelled. Still waiting for a device.",
  "notice.joined": "You're in. Connecting to the other device…",
  "notice.peerJoined": "Device {device} joined. Connecting…",
  "notice.peerJoinedViaQr": "Device {device} joined with the QR code. Connecting…",
  "notice.connecting": "Connecting to the other device…",
  "notice.allowed": "Allowed. Connecting…",
  "notice.declined": "Declined. Still waiting for a device.",
  "notice.left": "You left the room.",
  "notice.peerLeftCreator": "The other device left. It, or another device, can join again.",
  "notice.peerLeft": "The other device left.",
  "notice.peerSignalingLost": "The other device lost its server connection, but your direct connection is still up.",
  "notice.signalingLostOk": "Lost the server connection. Your direct connection isn't affected.",
  "notice.roomClosedOk": "The room's creator left the server. Your direct connection still works.",
  "notice.roomExpiredOk": "The room expired on the server. Your direct connection still works.",
  "notice.linkCopied": "Link copied.",
  "notice.copyManual": "Couldn't copy automatically. The link is selected, so copy it manually.",

  "peer.connecting": "Connecting directly to the other device…",
  "peer.networkUp": "Network connected. Opening the data channel…",
  "peer.channelOpen": "Connected. You can send files and messages now.",
  "peer.restored": "Connection restored. Transfers will continue.",
  "peer.reconnecting": "Network interrupted. Waiting up to {seconds} seconds for it to come back…",
  "peer.failed": "The connection failed or dropped. Please try again.",
  "peer.natFailed": "Couldn't connect directly. A firewall or the network may be blocking it.",
  "peer.channelClosed": "The connection was closed.",
  "peer.disconnectedTooLong": "The network was down too long and the connection was lost. Create or join a room again.",

  "transfer.connectionLost": "The connection dropped before the transfer finished.",
  "transfer.disconnectedTooLong": "The network was down too long, so the transfer didn't finish.",
  "transfer.peerOffline": "The other device went offline, so the transfer stopped.",
  "transfer.peerStopped": "The other device stopped receiving this file.",
  "transfer.interrupted": "The connection dropped before the file finished.",
  "transfer.tooLarge": "The file is larger than the {limit} limit.",
  "transfer.rejectedTooLarge": "The file is over the {limit} limit, so the receiving device declined it.",
  "transfer.rejectedConcurrent":
    "Too much incoming at once (over {limit}), so the receiving device declined it. Wait for the previous file to finish.",
  "transfer.incomplete": "The file arrived incomplete.",
  "transfer.oversized": "More data arrived than the file's declared size, so receiving stopped.",
  "transfer.ackTimeout": "The other device didn't confirm receipt in time. It may not have the complete file.",
  "transfer.released": "Removed to free up memory. Ask the other device to send it again if you still need it.",
  "transfer.failedGeneric": "The transfer failed.",

  "error.invalidCode": "Enter a {length}-digit code.",
  "error.fileTooLarge": "{name} is larger than the {limit} limit.",
  "error.negotiation": "Couldn't set up the connection: {detail}",
  "error.iceCandidate": "Couldn't use one of the network paths: {detail}",
  "error.signalingLost": "Lost the connection to the server. Create or join a room again.",
  "error.p2pEndedRoomClosed": "The connection ended and the room is closed. Create or join a room again.",
  "error.creatorLeft": "The room's creator left. Create or join a room again.",
  "error.unknownRoom": "Something went wrong with the room.",
  "error.sendTextFailed": "Couldn't send the message.",
  "error.sendFileFailed": "Couldn't send the file.",
  "error.channelError": "The connection ran into an error.",
  "error.channelNotReady": "Not connected yet.",
  "error.malformedMessage": "Ignored a malformed message from the other device.",
  "error.duplicateTransfer": "Ignored a duplicate transfer.",
  "error.unknownChunk": "Received data for an unknown transfer.",
  "error.signalingConnectFailed": "Couldn't reach the connection server. Check your network and try again.",
  "error.signalingBadMessage": "Received an unreadable message from the server.",
  "error.signalingHandler": "Something went wrong while connecting: {detail}",
  "error.signalingNotReady": "Still connecting to the server. Try again in a moment.",

  "roomError.invalid-message": "The request was invalid.",
  "roomError.forbidden": "You're not allowed to do that.",
  "roomError.room-not-found": "Room not found. Check the code, or ask the other device to create a new room.",
  "roomError.room-exists": "That code is already in use. Create a new room.",
  "roomError.room-full": "This room already has two devices.",
  "roomError.room-busy": "Another device is waiting to be allowed in. Try again shortly.",
  "roomError.room-closed": "The room's creator left. Join a new room.",
  "roomError.room-locked": "Too many join requests were declined or timed out, so the room was closed. Create a new room.",
  "roomError.room-expired": "The room expired. Create a new room.",
  "roomError.join-rejected": "Your join request was declined.",
  "roomError.join-timeout": "The other device didn't respond in time. Try again.",
  "roomError.peer-not-found": "The other device is no longer in the room.",
  "roomError.rate-limited": "Too many attempts. Wait a minute and try again."
} satisfies Record<`roomError.${RoomErrorCode}`, string> & Record<string, string>;

export type MessageKey = keyof typeof en;

const zhHant: Record<MessageKey, string> = {
  "app.tagline": "在你的裝置之間傳檔案",
  "app.subtitle": "直接從一個瀏覽器傳到另一個，不上傳、不儲存。",
  "lang.label": "語言",

  "home.create": "建立房間",
  "home.createHint": "會產生一組 {length} 位數字房號，給另一台裝置輸入。",
  "home.or": "或輸入房號加入",
  "home.codeLabel": "{length} 位數字房號",
  "home.join": "加入",

  "room.code": "房號",
  "room.share": "用另一台裝置掃描 QR Code 就會直接連線。改用房號或連結加入的裝置，需要你按「允許」。",
  "room.copyLink": "複製連結",
  "room.linkLabel": "房間連結",
  "room.qrLabel": "加入這個房間的 QR Code",
  "room.leave": "離開",
  "room.leaveConfirm": "還有傳輸正在進行，離開後會中斷。確定要離開嗎？",
  "room.yourDevice": "你的裝置代號",

  "request.title": "有裝置想加入",
  "request.check": "請確認這個代號和另一台裝置畫面上的「裝置代號」一致。不認識的裝置請拒絕。",
  "request.allow": "允許",
  "request.decline": "拒絕",

  "send.dropTitle": "把檔案拖到這裡",
  "send.dropHint": "單檔上限 {limit}",
  "send.choose": "選擇檔案",
  "send.textPlaceholder": "輸入訊息…",
  "send.textLabel": "訊息",
  "send.textSend": "傳送",

  "transfers.title": "傳輸紀錄",
  "transfers.clear": "清除已結束",
  "transfers.empty": "還沒有傳輸。先傳一段文字或一個檔案試試。",
  "transfer.text": "文字訊息",
  "transfer.sent": "已送出",
  "transfer.received": "已接收",
  "transfer.download": "下載",
  "transfer.copy": "複製",
  "transfer.copied": "已複製",
  "transfer.status.pending": "等待中",
  "transfer.status.sending": "傳送中",
  "transfer.status.confirming": "等待對方確認",
  "transfer.status.receiving": "接收中",
  "transfer.status.completed": "完成",
  "transfer.status.failed": "失敗",

  "failed.hint": "有些網路（公司、學校或行動網路）會擋住裝置之間的直接連線。請再試一次，或讓兩台裝置連同一個 Wi-Fi。",
  "failed.retry": "重新開始",

  "privacy.title": "隱私與運作方式",
  "privacy.direct": "檔案和訊息透過加密的 WebRTC 連線，直接在兩台裝置之間傳送，不會上傳或儲存在任何伺服器。",
  "privacy.servers":
    "為了讓兩台裝置接上線，Cloudflare 上的小型伺服器會轉送連線資訊，Google 的 STUN 伺服器會協助裝置找到自己的網路位址。這些服務和對方裝置都看得到你的 IP 位址。",
  "privacy.deviceCode": "核對裝置代號可以幫你確認連到的是正確的裝置，但無法完全防止連線伺服器本身被入侵的情況。",
  "privacy.noRelay": "目前沒有中繼伺服器，所以在某些網路環境下兩台裝置會連不上。",
  "privacy.tech": "技術資訊",
  "footer.license": "開放原始碼 · MIT 授權",

  "stage.idle": "尚未連線",
  "stage.signaling-connecting": "連線中…",
  "stage.signaling-ready": "準備就緒",
  "stage.peer-waiting": "等待另一台裝置",
  "stage.webrtc-connecting": "正在連到另一台裝置…",
  "stage.webrtc-connected": "已連線",
  "stage.webrtc-reconnecting": "網路不穩，重新連線中…",
  "stage.webrtc-failed": "連線失敗",

  "notice.creating": "正在建立房間…",
  "notice.created": "房間已建立，等待另一台裝置加入。",
  "notice.joining": "正在送出加入請求…",
  "notice.joiningViaQr": "正在用 QR Code 加入…",
  "notice.joinPending": "已送出請求。請在另一台裝置上確認你的裝置代號一致，再按「允許」。",
  "notice.joinRequest": "有裝置想加入，請先核對代號再允許。",
  "notice.joinCancelled": "加入請求已取消，繼續等待其他裝置。",
  "notice.joined": "已加入，正在連到另一台裝置…",
  "notice.peerJoined": "裝置 {device} 已加入，正在連線…",
  "notice.peerJoinedViaQr": "裝置 {device} 已掃描 QR Code 加入，正在連線…",
  "notice.connecting": "正在連到另一台裝置…",
  "notice.allowed": "已允許，正在連線…",
  "notice.declined": "已拒絕，繼續等待其他裝置。",
  "notice.left": "你已離開房間。",
  "notice.peerLeftCreator": "對方已離開。同一台或其他裝置可以再加入。",
  "notice.peerLeft": "對方已離開。",
  "notice.peerSignalingLost": "對方和伺服器的連線中斷了，但你們的直接連線還在。",
  "notice.signalingLostOk": "和伺服器的連線中斷了，不影響你們的直接連線。",
  "notice.roomClosedOk": "建立房間的裝置已離開伺服器，你們的直接連線仍然可用。",
  "notice.roomExpiredOk": "房間在伺服器上已逾時，你們的直接連線仍然可用。",
  "notice.linkCopied": "已複製連結。",
  "notice.copyManual": "無法自動複製，已幫你選取連結，請手動複製。",

  "peer.connecting": "正在直接連到另一台裝置…",
  "peer.networkUp": "網路已接通，正在開啟資料通道…",
  "peer.channelOpen": "已連線，現在可以傳檔案和訊息了。",
  "peer.restored": "連線已恢復，傳輸會繼續。",
  "peer.reconnecting": "網路暫時中斷，最多等待 {seconds} 秒讓它恢復…",
  "peer.failed": "連線失敗或中斷，請再試一次。",
  "peer.natFailed": "無法直接連線，可能被防火牆或網路環境擋住。",
  "peer.channelClosed": "連線已關閉。",
  "peer.disconnectedTooLong": "網路中斷太久，連線已失效。請重新建立或加入房間。",

  "transfer.connectionLost": "連線在傳輸完成前中斷了。",
  "transfer.disconnectedTooLong": "網路中斷太久，傳輸沒有完成。",
  "transfer.peerOffline": "對方已離線，傳輸中止。",
  "transfer.peerStopped": "對方停止接收這個檔案。",
  "transfer.interrupted": "檔案還沒傳完，連線就中斷了。",
  "transfer.tooLarge": "檔案超過 {limit} 上限。",
  "transfer.rejectedTooLarge": "檔案超過 {limit} 上限，接收端已拒絕。",
  "transfer.rejectedConcurrent": "同時接收的檔案太多（超過 {limit}），接收端已拒絕。請等前一個檔案傳完再傳。",
  "transfer.incomplete": "收到的檔案不完整。",
  "transfer.oversized": "收到的資料超過檔案宣告的大小，已停止接收。",
  "transfer.ackTimeout": "對方沒有在時間內確認收到，可能沒有收到完整的檔案。",
  "transfer.released": "為了節省記憶體已移除這個檔案。如果還需要，請對方重新傳送。",
  "transfer.failedGeneric": "傳輸失敗。",

  "error.invalidCode": "請輸入 {length} 位數字房號。",
  "error.fileTooLarge": "{name} 超過 {limit} 上限。",
  "error.negotiation": "無法建立連線：{detail}",
  "error.iceCandidate": "有一條網路路徑無法使用：{detail}",
  "error.signalingLost": "和伺服器的連線中斷了，請重新建立或加入房間。",
  "error.p2pEndedRoomClosed": "連線已結束，房間也已關閉。請重新建立或加入房間。",
  "error.creatorLeft": "建立房間的裝置已離開，請重新建立或加入房間。",
  "error.unknownRoom": "房間發生問題。",
  "error.sendTextFailed": "訊息傳送失敗。",
  "error.sendFileFailed": "檔案傳送失敗。",
  "error.channelError": "連線發生錯誤。",
  "error.channelNotReady": "還沒有連線完成。",
  "error.malformedMessage": "收到對方格式不正確的訊息，已忽略。",
  "error.duplicateTransfer": "收到重複的傳輸，已忽略。",
  "error.unknownChunk": "收到不屬於任何傳輸的資料。",
  "error.signalingConnectFailed": "連不上連線伺服器，請檢查網路後再試一次。",
  "error.signalingBadMessage": "收到伺服器無法解析的訊息。",
  "error.signalingHandler": "連線時發生錯誤：{detail}",
  "error.signalingNotReady": "還在連線到伺服器，請稍後再試。",

  "roomError.invalid-message": "送出的資料格式不正確。",
  "roomError.forbidden": "沒有權限執行這個操作。",
  "roomError.room-not-found": "找不到這個房間。請確認房號，或請對方重新建立房間。",
  "roomError.room-exists": "這組房號正在使用中，請重新建立房間。",
  "roomError.room-full": "這個房間已經有兩台裝置了。",
  "roomError.room-busy": "有另一台裝置正在等待確認，請稍後再試。",
  "roomError.room-closed": "建立房間的裝置已離開，請加入新的房間。",
  "roomError.room-locked": "加入請求被拒絕或逾時太多次，房間已關閉。請重新建立房間。",
  "roomError.room-expired": "房間已逾時，請重新建立房間。",
  "roomError.join-rejected": "對方拒絕了你的加入請求。",
  "roomError.join-timeout": "對方沒有及時回應，請再試一次。",
  "roomError.peer-not-found": "對方已不在房間內。",
  "roomError.rate-limited": "嘗試太頻繁了，請等一分鐘後再試。"
};

const ja: Record<MessageKey, string> = {
  "app.tagline": "デバイス間でファイルを送る",
  "app.subtitle": "ブラウザからブラウザへ直接。アップロードも保存もしません。",
  "lang.label": "言語",

  "home.create": "ルームを作成",
  "home.createHint": "{length} 桁のコードが発行されます。もう一方のデバイスで入力してください。",
  "home.or": "またはコードで参加",
  "home.codeLabel": "{length} 桁のルームコード",
  "home.join": "参加",

  "room.code": "ルームコード",
  "room.share": "もう一方のデバイスで QR コードを読み取ると、すぐに接続されます。コードやリンクで参加する場合は、あなたの許可が必要です。",
  "room.copyLink": "リンクをコピー",
  "room.linkLabel": "ルームのリンク",
  "room.qrLabel": "このルームに参加するための QR コード",
  "room.leave": "退出",
  "room.leaveConfirm": "転送中のファイルがあります。退出すると中断されます。退出しますか？",
  "room.yourDevice": "このデバイスのコード",

  "request.title": "参加リクエストがあります",
  "request.check": "相手のデバイスに表示されている「デバイスコード」と一致するか確認してください。心当たりがなければ拒否してください。",
  "request.allow": "許可",
  "request.decline": "拒否",

  "send.dropTitle": "ここにファイルをドロップ",
  "send.dropHint": "1 ファイルあたり最大 {limit}",
  "send.choose": "ファイルを選択",
  "send.textPlaceholder": "メッセージを入力…",
  "send.textLabel": "メッセージ",
  "send.textSend": "送信",

  "transfers.title": "転送履歴",
  "transfers.clear": "完了したものを消去",
  "transfers.empty": "まだ何も送っていません。メッセージかファイルを送ってみましょう。",
  "transfer.text": "テキストメッセージ",
  "transfer.sent": "送信",
  "transfer.received": "受信",
  "transfer.download": "ダウンロード",
  "transfer.copy": "コピー",
  "transfer.copied": "コピーしました",
  "transfer.status.pending": "待機中",
  "transfer.status.sending": "送信中",
  "transfer.status.confirming": "相手の確認待ち",
  "transfer.status.receiving": "受信中",
  "transfer.status.completed": "完了",
  "transfer.status.failed": "失敗",

  "failed.hint":
    "会社・学校・モバイル回線などでは、デバイス同士の直接接続がブロックされることがあります。もう一度試すか、両方のデバイスを同じ Wi-Fi に接続してください。",
  "failed.retry": "やり直す",

  "privacy.title": "プライバシーと仕組み",
  "privacy.direct":
    "ファイルとメッセージは暗号化された WebRTC 接続で 2 台のデバイス間を直接やり取りします。サーバーにアップロード・保存されることはありません。",
  "privacy.servers":
    "接続のために、Cloudflare 上の小さなサーバーが接続情報を中継し、Google の STUN サーバーが各デバイスのネットワークアドレスの確認を手伝います。これらのサービスと相手のデバイスには、あなたの IP アドレスが見えます。",
  "privacy.deviceCode":
    "デバイスコードを確認すると正しい相手に接続しているか確かめられますが、接続サーバー自体が侵害された場合まで完全に防ぐことはできません。",
  "privacy.noRelay": "中継サーバーがないため、ネットワークによってはデバイス同士が接続できないことがあります。",
  "privacy.tech": "技術情報",
  "footer.license": "オープンソース · MIT ライセンス",

  "stage.idle": "未接続",
  "stage.signaling-connecting": "接続中…",
  "stage.signaling-ready": "準備完了",
  "stage.peer-waiting": "相手のデバイスを待っています",
  "stage.webrtc-connecting": "相手のデバイスに接続中…",
  "stage.webrtc-connected": "接続済み",
  "stage.webrtc-reconnecting": "ネットワークが不安定です。再接続中…",
  "stage.webrtc-failed": "接続に失敗しました",

  "notice.creating": "ルームを作成しています…",
  "notice.created": "ルームを作成しました。相手のデバイスの参加を待っています。",
  "notice.joining": "参加リクエストを送信しています…",
  "notice.joiningViaQr": "QR コードで参加しています…",
  "notice.joinPending": "リクエストを送信しました。相手のデバイスでデバイスコードが一致するか確認して「許可」を押してもらってください。",
  "notice.joinRequest": "参加リクエストがあります。許可する前にコードを確認してください。",
  "notice.joinCancelled": "参加リクエストが取り消されました。引き続き待っています。",
  "notice.joined": "参加しました。相手のデバイスに接続しています…",
  "notice.peerJoined": "デバイス {device} が参加しました。接続しています…",
  "notice.peerJoinedViaQr": "デバイス {device} が QR コードで参加しました。接続しています…",
  "notice.connecting": "相手のデバイスに接続しています…",
  "notice.allowed": "許可しました。接続しています…",
  "notice.declined": "拒否しました。引き続き待っています。",
  "notice.left": "ルームから退出しました。",
  "notice.peerLeftCreator": "相手が退出しました。同じデバイスまたは別のデバイスが再度参加できます。",
  "notice.peerLeft": "相手が退出しました。",
  "notice.peerSignalingLost": "相手とサーバーの接続が切れましたが、直接接続はまだ有効です。",
  "notice.signalingLostOk": "サーバーとの接続が切れました。直接接続には影響ありません。",
  "notice.roomClosedOk": "ルームの作成者がサーバーから退出しました。直接接続は引き続き使えます。",
  "notice.roomExpiredOk": "サーバー上のルームの有効期限が切れました。直接接続は引き続き使えます。",
  "notice.linkCopied": "リンクをコピーしました。",
  "notice.copyManual": "自動でコピーできませんでした。リンクを選択したので、手動でコピーしてください。",

  "peer.connecting": "相手のデバイスに直接接続しています…",
  "peer.networkUp": "ネットワークに接続しました。データチャネルを開いています…",
  "peer.channelOpen": "接続しました。ファイルやメッセージを送れます。",
  "peer.restored": "接続が回復しました。転送を続けます。",
  "peer.reconnecting": "ネットワークが中断しました。最大 {seconds} 秒間、回復を待っています…",
  "peer.failed": "接続に失敗したか、切断されました。もう一度お試しください。",
  "peer.natFailed": "直接接続できませんでした。ファイアウォールやネットワークにブロックされている可能性があります。",
  "peer.channelClosed": "接続が閉じられました。",
  "peer.disconnectedTooLong": "ネットワークの中断が長すぎたため、接続が切れました。ルームを作成するか、もう一度参加してください。",

  "transfer.connectionLost": "転送が終わる前に接続が切れました。",
  "transfer.disconnectedTooLong": "ネットワークの中断が長すぎたため、転送が完了しませんでした。",
  "transfer.peerOffline": "相手がオフラインになったため、転送を中止しました。",
  "transfer.peerStopped": "相手がこのファイルの受信を中止しました。",
  "transfer.interrupted": "ファイルの送信が終わる前に接続が切れました。",
  "transfer.tooLarge": "ファイルが上限の {limit} を超えています。",
  "transfer.rejectedTooLarge": "ファイルが上限の {limit} を超えているため、受信側が拒否しました。",
  "transfer.rejectedConcurrent":
    "同時に受信するファイルが多すぎる（{limit} 超）ため、受信側が拒否しました。前のファイルの転送が終わってから送ってください。",
  "transfer.incomplete": "受信したファイルが不完全です。",
  "transfer.oversized": "宣言されたサイズを超えるデータを受信したため、受信を中止しました。",
  "transfer.ackTimeout": "相手が時間内に受信を確認しませんでした。ファイルが完全に届いていない可能性があります。",
  "transfer.released": "メモリ節約のため削除しました。必要な場合は相手にもう一度送ってもらってください。",
  "transfer.failedGeneric": "転送に失敗しました。",

  "error.invalidCode": "{length} 桁のコードを入力してください。",
  "error.fileTooLarge": "{name} は上限の {limit} を超えています。",
  "error.negotiation": "接続を確立できませんでした：{detail}",
  "error.iceCandidate": "一部のネットワーク経路を使用できませんでした：{detail}",
  "error.signalingLost": "サーバーとの接続が切れました。ルームを作成するか、もう一度参加してください。",
  "error.p2pEndedRoomClosed": "接続が終了し、ルームも閉じられました。ルームを作成するか、もう一度参加してください。",
  "error.creatorLeft": "ルームの作成者が退出しました。ルームを作成するか、もう一度参加してください。",
  "error.unknownRoom": "ルームで問題が発生しました。",
  "error.sendTextFailed": "メッセージを送信できませんでした。",
  "error.sendFileFailed": "ファイルを送信できませんでした。",
  "error.channelError": "接続でエラーが発生しました。",
  "error.channelNotReady": "まだ接続されていません。",
  "error.malformedMessage": "相手から不正な形式のメッセージを受信したため、無視しました。",
  "error.duplicateTransfer": "重複した転送を無視しました。",
  "error.unknownChunk": "どの転送にも属さないデータを受信しました。",
  "error.signalingConnectFailed": "接続サーバーに接続できません。ネットワークを確認して、もう一度お試しください。",
  "error.signalingBadMessage": "サーバーから読み取れないメッセージを受信しました。",
  "error.signalingHandler": "接続中にエラーが発生しました：{detail}",
  "error.signalingNotReady": "サーバーに接続中です。少し待ってからお試しください。",

  "roomError.invalid-message": "リクエストの形式が正しくありません。",
  "roomError.forbidden": "この操作は許可されていません。",
  "roomError.room-not-found": "ルームが見つかりません。コードを確認するか、相手に新しいルームを作成してもらってください。",
  "roomError.room-exists": "このコードは使用中です。新しいルームを作成してください。",
  "roomError.room-full": "このルームにはすでに 2 台のデバイスがいます。",
  "roomError.room-busy": "別のデバイスが許可を待っています。少ししてからお試しください。",
  "roomError.room-closed": "ルームの作成者が退出しました。新しいルームに参加してください。",
  "roomError.room-locked": "参加リクエストの拒否またはタイムアウトが多すぎたため、ルームを閉じました。新しいルームを作成してください。",
  "roomError.room-expired": "ルームの有効期限が切れました。新しいルームを作成してください。",
  "roomError.join-rejected": "参加リクエストが拒否されました。",
  "roomError.join-timeout": "相手が時間内に応答しませんでした。もう一度お試しください。",
  "roomError.peer-not-found": "相手はもうルームにいません。",
  "roomError.rate-limited": "試行回数が多すぎます。1 分ほど待ってからお試しください。"
};

// export 給測試檢查三種語言的參數是否一致。
export const MESSAGES: Record<Locale, Record<MessageKey, string>> = { en, "zh-Hant": zhHant, ja };

// 每種語言都會用到的參數：上限、房號長度、寬限期秒數。呼叫端不用每次都傳。
const DEFAULT_PARAMS: Record<string, string | number> = {
  limit: formatBytes(MAX_FILE_SIZE_BYTES),
  length: ROOM_CODE_LENGTH,
  seconds: Math.round(ICE_DISCONNECTED_GRACE_MS / 1000)
};

export type MessageParams = Record<string, string | number>;

// 一則要顯示的訊息：文案代碼加上參數（例如檔名、錯誤細節）。
export interface Message {
  key: MessageKey;
  params?: MessageParams;
}

export function isMessageKey(value: unknown): value is MessageKey {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(en, value);
}

export function translate(locale: Locale, key: MessageKey, params: MessageParams = {}): string {
  const template = MESSAGES[locale][key] ?? en[key] ?? key;
  const values: MessageParams = { ...DEFAULT_PARAMS, ...params };

  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : match
  );
}

// 第一次開啟時依瀏覽器語言決定：中文（不分繁簡）→ 繁中、日文 → 日文、其他 → 英文。
export function detectLocale(languages: readonly string[]): Locale {
  for (const language of languages) {
    const lower = language.toLowerCase();

    if (lower.startsWith("zh")) {
      return "zh-Hant";
    }

    if (lower.startsWith("ja")) {
      return "ja";
    }

    if (lower.startsWith("en")) {
      return "en";
    }
  }

  return "en";
}

export function isLocale(value: unknown): value is Locale {
  return value === "en" || value === "zh-Hant" || value === "ja";
}

export const LOCALE_STORAGE_KEY = "airbridge.locale";
