import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "AirBridge",
  description: "純 WebRTC DataChannel 的瀏覽器傳輸 MVP"
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-Hant">
      <body>{children}</body>
    </html>
  );
}
