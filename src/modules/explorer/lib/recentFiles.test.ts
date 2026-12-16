import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  forgetRecentFile,
  RECENT_FILES_CAP,
  recentFiles,
  recordRecentFile,
} from "./recentFiles";

const KEY = "micah-explorer-recent-files";

function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    get length() {
      return map.size;
    },
  } as Storage;
}

function install(storage: Storage) {
  vi.stubGlobal("localStorage", storage);
}

beforeEach(() => install(fakeStorage()));
afterEach(() => vi.unstubAllGlobals());

describe("recordRecentFile", () => {
  it("puts the newest first and does not duplicate", () => {
    recordRecentFile("/a.ts");
    recordRecentFile("/b.ts");
    expect(recordRecentFile("/a.ts")).toEqual(["/a.ts", "/b.ts"]);
  });

  it("caps the list", () => {
    for (let i = 0; i < RECENT_FILES_CAP + 5; i++) recordRecentFile(`/f${i}.ts`);
    expect(recentFiles()).toHaveLength(RECENT_FILES_CAP);
    expect(recentFiles()[0]).toBe(`/f${RECENT_FILES_CAP + 4}.ts`);
  });

  it("ignores an empty path", () => {
    recordRecentFile("/a.ts");
    expect(recordRecentFile("   ")).toEqual(["/a.ts"]);
  });

  it("treats a trailing slash as the same entry", () => {
    recordRecentFile("/a/");
    expect(recordRecentFile("/a")).toEqual(["/a"]);
  });
});

describe("read", () => {
  it("survives a corrupted value", () => {
    install(fakeStorage({ [KEY]: "{not json" }));
    expect(recentFiles()).toEqual([]);
  });

  it("survives a value that is not an array of strings", () => {
    install(fakeStorage({ [KEY]: JSON.stringify({ a: 1 }) }));
    expect(recentFiles()).toEqual([]);
    install(fakeStorage({ [KEY]: JSON.stringify(["/a.ts", 7, null, "/a.ts"]) }));
    expect(recentFiles()).toEqual(["/a.ts"]);
  });

  it("survives a storage that throws (private window, blocked site data)", () => {
    install({
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {},
      clear: () => {},
      key: () => null,
      length: 0,
    } as unknown as Storage);
    expect(recentFiles()).toEqual([]);
    // A full/blocked storage must never break opening a file.
    expect(() => recordRecentFile("/a.ts")).not.toThrow();
  });
});

describe("forgetRecentFile", () => {
  it("removes by normalized path", () => {
    recordRecentFile("/a.ts");
    recordRecentFile("/b.ts");
    expect(forgetRecentFile("/b.ts/")).toEqual(["/a.ts"]);
  });
});
