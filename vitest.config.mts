// Vitest 設定：整個 monorepo 共用一份，在根目錄執行 `npm test`。
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/**/*.test.ts", "apps/web/**/*.test.ts", "apps/signaling/test/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/.next/**"],
    environment: "node",
    // signaling 測試要啟動本機 Worker，需要比較長的時間。
    testTimeout: 30000,
    hookTimeout: 60000
  }
});
