import { useMemo } from "react";
import qrcode from "qrcode-generator";

interface RoomQrCodeProps {
  // 要編進 QR Code 的分享連結。
  value: string;
  // 給螢幕閱讀器的說明文字（依目前語言傳入）。
  label: string;
}

// 把分享連結畫成 QR Code，讓手機用相機掃描就能打開並加入房間。
// 使用 qrcode-generator 計算黑白格子，再自己用 SVG 畫出來，不使用 innerHTML。
export function RoomQrCode({ value, label }: RoomQrCodeProps) {
  const { size, path } = useMemo(() => {
    // typeNumber 0 代表依內容長度自動選擇大小；錯誤更正等級 M 可以容忍約 15% 的污損。
    const qr = qrcode(0, "M");
    qr.addData(value);
    qr.make();

    const count = qr.getModuleCount();
    let d = "";

    // 每個黑色格子畫成 1x1 的方塊，全部合併成一條 path，比一格一個 <rect> 輕很多。
    for (let row = 0; row < count; row += 1) {
      for (let col = 0; col < count; col += 1) {
        if (qr.isDark(row, col)) {
          d += `M${col} ${row}h1v1h-1z`;
        }
      }
    }

    return { size: count, path: d };
  }, [value]);

  // 四周保留 4 格白邊（QR Code 規格建議的 quiet zone），掃描比較穩定。
  const margin = 4;
  const viewSize = size + margin * 2;

  return (
    <svg
      className="room-qr-code"
      viewBox={`${-margin} ${-margin} ${viewSize} ${viewSize}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect x={-margin} y={-margin} width={viewSize} height={viewSize} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}
