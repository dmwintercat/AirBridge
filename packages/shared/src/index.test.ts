// packages/shared 純函式的單元測試。
import { describe, expect, it } from "vitest";
import {
  INVITE_TOKEN_LENGTH,
  ROOM_CODE_LENGTH,
  createInviteToken,
  isValidInviteToken,
  clampProgress,
  createRoomCode,
  formatBytes,
  formatRoomCode,
  isValidRoomCode,
  normalizeRoomCode,
  shortPeerId
} from "./index";

describe("房號", () => {
  it("createRoomCode 產生指定長度的純數字房號", () => {
    for (let i = 0; i < 200; i += 1) {
      const code = createRoomCode();
      expect(code).toHaveLength(ROOM_CODE_LENGTH);
      expect(isValidRoomCode(code)).toBe(true);
    }
  });

  it("createRoomCode 每一位數字都會出現（粗略檢查沒有明顯偏差）", () => {
    const seen = new Set<string>();

    for (let i = 0; i < 200; i += 1) {
      for (const digit of createRoomCode()) {
        seen.add(digit);
      }
    }

    expect(seen.size).toBe(10);
  });

  it("isValidRoomCode 只接受剛好 ROOM_CODE_LENGTH 位數字", () => {
    expect(isValidRoomCode("123456")).toBe(true);
    expect(isValidRoomCode("12345")).toBe(false);
    expect(isValidRoomCode("1234567")).toBe(false);
    expect(isValidRoomCode("12a456")).toBe(false);
    expect(isValidRoomCode(" 123456")).toBe(false);
    expect(isValidRoomCode("")).toBe(false);
  });

  it("normalizeRoomCode 去掉非數字並截斷", () => {
    expect(normalizeRoomCode("123 456")).toBe("123456");
    expect(normalizeRoomCode("123-456")).toBe("123456");
    expect(normalizeRoomCode("１23456")).toBe("23456");
    expect(normalizeRoomCode("12345678")).toBe("123456");
    expect(normalizeRoomCode("abc")).toBe("");
  });

  it("formatRoomCode 在第三位後加空格", () => {
    expect(formatRoomCode("123456")).toBe("123 456");
    expect(formatRoomCode("123")).toBe("123");
  });
});

describe("顯示用工具", () => {
  it("shortPeerId 取前 6 個十六進位字元並轉大寫", () => {
    expect(shortPeerId("ab12cd34-0000-4000-8000-000000000000")).toBe("AB12CD");
  });

  it("formatBytes 依大小選單位", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(100 * 1024 * 1024)).toBe("100.0 MB");
  });

  it("clampProgress 四捨五入並限制在 0～100", () => {
    expect(clampProgress(-5)).toBe(0);
    expect(clampProgress(49.6)).toBe(50);
    expect(clampProgress(150)).toBe(100);
  });
});

describe("QR Code 邀請碼", () => {
  it("產生的邀請碼格式正確且每次不同", () => {
    const tokens = new Set(Array.from({ length: 100 }, () => createInviteToken()));

    expect(tokens.size).toBe(100);
    for (const value of tokens) {
      expect(value).toHaveLength(INVITE_TOKEN_LENGTH);
      expect(isValidInviteToken(value)).toBe(true);
    }
  });

  it("拒絕格式不對的邀請碼", () => {
    expect(isValidInviteToken("A".repeat(32))).toBe(false);
    expect(isValidInviteToken("a".repeat(31))).toBe(false);
    expect(isValidInviteToken("a".repeat(33))).toBe(false);
    expect(isValidInviteToken(123)).toBe(false);
    expect(isValidInviteToken(undefined)).toBe(false);
  });
});
