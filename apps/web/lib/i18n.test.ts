// 介面文案的測試：三種語言的 key 一樣多（TypeScript 已經保證），而且每則文案用到的 {參數} 也一致，
// 避免某個語言漏了 {limit} 之類的參數，或打錯字變成畫面上直接出現「{limt}」。
import { MAX_FILE_SIZE_BYTES, formatBytes } from "@airbridge/shared";
import { describe, expect, it } from "vitest";
import { LOCALES, MESSAGES, detectLocale, isMessageKey, translate, type MessageKey } from "./i18n";

function placeholders(template: string): string[] {
  return [...template.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
}

describe("i18n", () => {
  it("每種語言的每則文案，參數都和英文一樣", () => {
    for (const key of Object.keys(MESSAGES.en) as MessageKey[]) {
      for (const { code } of LOCALES) {
        expect(placeholders(MESSAGES[code][key]), `${code} / ${key}`).toEqual(placeholders(MESSAGES.en[key]));
      }
    }
  });

  it("沒有空白的文案", () => {
    for (const { code } of LOCALES) {
      for (const [key, value] of Object.entries(MESSAGES[code])) {
        expect(value.trim(), `${code} / ${key}`).not.toBe("");
      }
    }
  });

  it("translate 會帶入參數與預設參數（上限）", () => {
    expect(translate("en", "error.fileTooLarge", { name: "a.zip" })).toBe(
      `a.zip is larger than the ${formatBytes(MAX_FILE_SIZE_BYTES)} limit.`
    );
    expect(translate("zh-Hant", "error.invalidCode")).toBe("請輸入 6 位數字房號。");
    expect(translate("ja", "transfer.status.completed")).toBe("完了");
  });

  it("依瀏覽器語言決定預設語言", () => {
    expect(detectLocale(["zh-TW", "en"])).toBe("zh-Hant");
    expect(detectLocale(["zh-CN"])).toBe("zh-Hant");
    expect(detectLocale(["ja-JP"])).toBe("ja");
    expect(detectLocale(["fr-FR", "ja"])).toBe("ja");
    expect(detectLocale(["de"])).toBe("en");
    expect(detectLocale([])).toBe("en");
  });

  it("isMessageKey 只接受存在的 key（對方傳來的舊版中文訊息不算）", () => {
    expect(isMessageKey("transfer.incomplete")).toBe(true);
    expect(isMessageKey("接收端：檔案不完整")).toBe(false);
    expect(isMessageKey("toString")).toBe(false);
  });
});
