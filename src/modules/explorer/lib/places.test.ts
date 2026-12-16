import { describe, expect, it } from "vitest";
import {
  isInList,
  isSamePath,
  normalizePath,
  pathLabel,
  toggleInList,
} from "./places";

describe("normalizePath", () => {
  it("drops trailing separators and keeps the root", () => {
    expect(normalizePath("/mnt/dsm-home/")).toBe("/mnt/dsm-home");
    expect(normalizePath("/")).toBe("/");
    expect(normalizePath("C:\\Users\\Zig\\")).toBe("C:/Users/Zig");
  });
});

describe("isSamePath", () => {
  it("is false when either side is missing (an unmounted share has no path)", () => {
    expect(isSamePath(null, "/home")).toBe(false);
    expect(isSamePath("/home", null)).toBe(false);
  });
  it("matches across a trailing slash", () => {
    expect(isSamePath("/home/zigzag/", "/home/zigzag")).toBe(true);
  });
  it("does not match a different folder with the same prefix", () => {
    expect(isSamePath("/home/zig", "/home/zigzag")).toBe(false);
  });
});

describe("toggleInList", () => {
  it("adds then removes", () => {
    const once = toggleInList([], "/mnt/dsm-home", 100);
    expect(once).toEqual(["/mnt/dsm-home"]);
    expect(toggleInList(once, "/mnt/dsm-home", 100)).toEqual([]);
  });
  it("removes by normalized path", () => {
    expect(toggleInList(["/mnt/x/"], "/mnt/x", 100)).toEqual([]);
  });
  it("keeps insertion order when adding", () => {
    expect(toggleInList(["/a"], "/b", 100)).toEqual(["/a", "/b"]);
  });
  it("at the cap drops the oldest star, never the new one", () => {
    expect(toggleInList(["/a", "/b"], "/c", 2)).toEqual(["/b", "/c"]);
  });
});

describe("isInList", () => {
  it("is false for a null path", () => {
    expect(isInList(["/a"], null)).toBe(false);
  });
  it("matches ignoring a trailing slash", () => {
    expect(isInList(["/a/"], "/a")).toBe(true);
  });
});

describe("pathLabel", () => {
  it("keeps accents and returns the last segment", () => {
    expect(pathLabel("/mnt/dsm-fotos/Foto e Vídeos")).toBe("Foto e Vídeos");
    expect(pathLabel("/")).toBe("/");
  });
});
