// ESLint 設定（flat config）。
// Next.js 15.5 起 `next lint` 已不建議使用，改用 ESLint CLI 搭配 Next 官方規則：
// - next/core-web-vitals：Next.js 與 React（含 hooks 相依）的建議規則
// - next/typescript：TypeScript 相關規則
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FlatCompat } from "@eslint/eslintrc";

const compat = new FlatCompat({
  baseDirectory: dirname(fileURLToPath(import.meta.url))
});

const eslintConfig = [
  {
    // 建置產物與自動產生的檔案不檢查。
    ignores: [".next/**", "node_modules/**", "next-env.d.ts"]
  },
  ...compat.extends("next/core-web-vitals", "next/typescript")
];

export default eslintConfig;
