import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "AirBridge",
  description: "Send files and messages directly between two devices in the browser. Nothing is uploaded or stored."
};

// 手機上狀態列的顏色跟著淺色 / 深色模式。
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0b0b0d" }
  ]
};

// lang 先用英文；載入後 AirBridgeClient 會依使用者的語言改成 zh-Hant 或 ja。
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
