import { describe, expect, it } from "vitest";
import {
  AI_WORK_DEFAULT_WIDTH,
  AI_WORK_MAX_WIDTH,
  AI_WORK_MIN_WIDTH,
  clampAiWorkWidth,
  coerceAiWorkOpen,
  coerceAiWorkWidth,
  readAiWorkOpen,
  readAiWorkWidth,
  type PanelStorage,
  widthIsTrustworthy,
  writeAiWorkOpen,
  writeAiWorkWidth,
} from "./panelState";

function memoryStorage(initial: Record<string, string> = {}): PanelStorage & {
  data: Map<string, string>;
} {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
  };
}

describe("AI at Work panel open flag", () => {
  it("opens when nothing was ever stored", () => {
    expect(coerceAiWorkOpen(null)).toBe(true);
  });
  it("only the literal 0 keeps it closed", () => {
    expect(coerceAiWorkOpen("0")).toBe(false);
    expect(coerceAiWorkOpen("1")).toBe(true);
    expect(coerceAiWorkOpen("false")).toBe(true);
    expect(coerceAiWorkOpen("")).toBe(true);
  });
  it("survives a write and a read round trip", () => {
    const storage = memoryStorage();
    writeAiWorkOpen(storage, false);
    expect(readAiWorkOpen(storage)).toBe(false);
    writeAiWorkOpen(storage, true);
    expect(readAiWorkOpen(storage)).toBe(true);
  });
  it("a storage that throws reads as open instead of crashing", () => {
    const broken: PanelStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readAiWorkOpen(broken)).toBe(true);
    expect(() => writeAiWorkOpen(broken, false)).not.toThrow();
  });
});

describe("AI at Work panel width", () => {
  it("clamps into the allowed range and rounds", () => {
    expect(clampAiWorkWidth(10)).toBe(AI_WORK_MIN_WIDTH);
    expect(clampAiWorkWidth(99999)).toBe(AI_WORK_MAX_WIDTH);
    expect(clampAiWorkWidth(480.6)).toBe(481);
  });
  it("a missing or unparsable value falls back to the default", () => {
    expect(coerceAiWorkWidth(null)).toBe(AI_WORK_DEFAULT_WIDTH);
    expect(coerceAiWorkWidth("abc")).toBe(AI_WORK_DEFAULT_WIDTH);
    expect(coerceAiWorkWidth("720")).toBe(720);
  });
  it("does not trust a width measured in a degenerate layout", () => {
    expect(widthIsTrustworthy(560, 860)).toBe(true);
    expect(widthIsTrustworthy(560, 157)).toBe(false);
    expect(widthIsTrustworthy(10, 1200)).toBe(false);
    expect(widthIsTrustworthy(5000, 1200)).toBe(false);
  });
  it("adopts the width the browser panel used to save, until the panel saves its own", () => {
    const legacy = memoryStorage({ "micah.browser.width.v9": "730" });
    expect(readAiWorkWidth(legacy)).toBe(730);
    writeAiWorkWidth(legacy, 480, 1200);
    expect(readAiWorkWidth(legacy)).toBe(480);
    expect(readAiWorkWidth(memoryStorage())).toBe(AI_WORK_DEFAULT_WIDTH);
    expect(
      readAiWorkWidth(memoryStorage({ "micah.browser.width.v9": "12" })),
    ).toBe(AI_WORK_MIN_WIDTH);
  });
  it("writes a trusted width and refuses a garbage one", () => {
    const storage = memoryStorage();
    expect(writeAiWorkWidth(storage, 700, 1200)).toBe(true);
    expect(storage.data.get("micah.aiWork.width.v1")).toBe("700");
    expect(writeAiWorkWidth(storage, 700, 300)).toBe(false);
    expect(storage.data.get("micah.aiWork.width.v1")).toBe("700");
  });
});
