import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // @airbridge/shared 直接以 TypeScript 原始碼發佈，需要讓 Next.js 一起編譯。
  transpilePackages: ["@airbridge/shared"]
};

export default nextConfig;
