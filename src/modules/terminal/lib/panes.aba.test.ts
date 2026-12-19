import { describe, expect, it } from "vitest";
import {
  collectLeafAbas,
  ensureAllLeafAbas,
  findLeafAba,
  indexLeafAbas,
  newLeafKey,
  peekLeafAba,
  setLeafAba,
  type PaneNode,
} from "@/modules/terminal/lib/panes";

const KEY_A = "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e42";
const KEY_B = "11111111-2222-3333-4444-555555555555";

function leaf(id: number, aba?: string): PaneNode {
  return { kind: "leaf", id, ...(aba && { aba }) };
}

describe("leaf aba identity", () => {
  it("newLeafKey produces strict uuids", () => {
    const key = newLeafKey();
    expect(key).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it("finds a leaf's key through splits", () => {
    const tree: PaneNode = {
      kind: "split",
      id: 100,
      dir: "row",
      children: [leaf(1), leaf(2, KEY_A)],
    };
    expect(findLeafAba(tree, 2)).toBe(KEY_A);
    expect(findLeafAba(tree, 1)).toBeUndefined();
  });

  it("setLeafAba adds, replaces and clears preserving identity", () => {
    const start = leaf(1);
    const withKey = setLeafAba(start, 1, KEY_A);
    expect(withKey).not.toBe(start);
    expect(findLeafAba(withKey, 1)).toBe(KEY_A);
    // Same key: same object (no re-render churn).
    expect(setLeafAba(withKey, 1, KEY_A)).toBe(withKey);
    const cleared = setLeafAba(withKey, 1, null);
    expect(findLeafAba(cleared, 1)).toBeUndefined();
    expect(setLeafAba(start, 1, null)).toBe(start);
  });

  it("collectLeafAbas walks the whole tree", () => {
    const tree: PaneNode = {
      kind: "split",
      id: 100,
      dir: "col",
      children: [
        leaf(1, KEY_A),
        { kind: "split", id: 200, dir: "row", children: [leaf(2), leaf(3, KEY_B)] },
      ],
    };
    expect(collectLeafAbas(tree)).toEqual([
      { leafId: 1, aba: KEY_A },
      { leafId: 3, aba: KEY_B },
    ]);
  });

  it("ensureAllLeafAbas fills only the keyless leaves", () => {
    const tree: PaneNode = {
      kind: "split",
      id: 100,
      dir: "row",
      children: [leaf(1, KEY_A), leaf(2)],
    };
    const filled = ensureAllLeafAbas(tree);
    expect(findLeafAba(filled, 1)).toBe(KEY_A);
    const filledAgain = ensureAllLeafAbas(filled);
    expect(filledAgain).toBe(filled);
    const key2 = findLeafAba(filled, 2);
    expect(key2).toMatch(/^[0-9a-f-]{36}$/);
    expect(key2).not.toBe(KEY_A);
  });

  it("indexLeafAbas feeds peekLeafAba by leaf id", () => {
    indexLeafAbas([
      { kind: "terminal", paneTree: leaf(7, KEY_A) },
      { kind: "editor" },
    ]);
    expect(peekLeafAba(7)).toBe(KEY_A);
    expect(peekLeafAba(8)).toBeNull();
    indexLeafAbas([]);
    expect(peekLeafAba(7)).toBeNull();
  });

  it("two leaves sharing a cwd keep distinct sessions", () => {
    const tree: PaneNode = {
      kind: "split",
      id: 100,
      dir: "row",
      children: [
        { kind: "leaf", id: 1, aba: KEY_A, cwd: "/home/u/Documents" },
        { kind: "leaf", id: 2, aba: KEY_B, cwd: "/home/u/Documents" },
      ],
    };
    const abas = collectLeafAbas(tree).map((l) => l.aba);
    expect(new Set(abas).size).toBe(2);
  });
});
