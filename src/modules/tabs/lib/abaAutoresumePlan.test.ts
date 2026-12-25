import {
  clearClaudeResume,
  queueClaudeResume,
} from "@/modules/terminal/lib/claudeResume";
import { afterEach, describe, expect, it } from "vitest";
import {
  abaKeys,
  abaTargets,
  leavesOwing,
  queueOrder,
} from "./abaAutoresumePlan";
import type { Tab } from "./useTabs";

const KEY_A = "d9b4e1aa-7c2b-4f6e-9a5d-3f8c1e2b4a70";
const KEY_B = "94144000-8101-401c-808b-f7c2291aa747";
const SESSION = "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e42";

let next = 100;
const term = (
  o: {
    cold?: boolean;
    blocks?: boolean;
    aba?: string;
    split?: boolean;
    resume?: string;
  } = {},
): Tab => {
  next++;
  const leaf = (id: number, aba?: string, resume?: string) => ({
    kind: "leaf" as const,
    id,
    cwd: `/p${id}`,
    ...(aba && { aba }),
    ...(resume && { resume }),
  });
  const tree = o.split
    ? {
        kind: "split" as const,
        dir: "row" as const,
        id: next,
        children: [leaf(next + 1, o.aba, o.resume), leaf(next + 2)],
      }
    : leaf(next, o.aba, o.resume);
  next += 3;
  return {
    id: next,
    kind: "terminal",
    spaceId: "s1",
    title: "t",
    paneTree: tree,
    activeLeafId: 1,
    ...(o.cold && { cold: true }),
    ...(o.blocks && { blocks: true }),
  } as Tab;
};

const leafIdsOf = (tab: Tab) => {
  const walk = (n: unknown): number[] => {
    const node = n as { kind: string; id: number; children?: unknown[] };
    return node.kind === "leaf"
      ? [node.id]
      : (node.children ?? []).flatMap(walk);
  };
  return tab.kind === "terminal" ? walk(tab.paneTree) : [];
};

afterEach(() => {
  for (const id of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14])
    clearClaudeResume(id);
});

describe("abaTargets and abaKeys", () => {
  it("collects every leaf with a key, cold tabs included, each key once", () => {
    const warm = term({ aba: KEY_A });
    const cold = term({ aba: KEY_A, cold: true });
    const split = term({ split: true, aba: KEY_B });
    const plain = term({});
    const editor = {
      id: 99,
      kind: "editor",
      spaceId: "s1",
      title: "e",
      path: "/x",
    } as Tab;
    const tabs = [warm, cold, split, plain, editor];
    expect(abaKeys(tabs)).toEqual([KEY_A, KEY_B]);
    const targets = abaTargets(tabs);
    expect(targets.map((t) => t.key)).toEqual([KEY_A, KEY_A, KEY_B]);
    // The tree is the one the leaf was found in.
    const first = targets[0];
    expect(leafIdsOf(warm)).toContain(first.leafId);
    expect(first.tree).toBe((warm as { paneTree: unknown }).paneTree);
    expect(abaKeys([plain])).toEqual([]);
  });
});

describe("leavesOwing", () => {
  it("a warm tab owes its resume on activation; a cold one only when its turn was cut", () => {
    const warm = term({ aba: KEY_A, resume: SESSION });
    const cut = term({ aba: KEY_A, cold: true, resume: SESSION });
    const idle = term({ aba: KEY_A, cold: true, resume: SESSION });
    const [w] = leafIdsOf(warm);
    const [c] = leafIdsOf(cut);
    const [i] = leafIdsOf(idle);
    queueClaudeResume(w, SESSION);
    queueClaudeResume(c, SESSION, { inTask: true, plainDefault: true });
    queueClaudeResume(i, SESSION, { plainDefault: true });
    const tabs = [warm, cut, idle];
    expect(leavesOwing(tabs, "warm").map((o) => o.leafId)).toEqual([w]);
    expect(leavesOwing(tabs, "cold-cut").map((o) => o.leafId)).toEqual([c]);
    expect(leavesOwing(tabs, "any").map((o) => o.leafId)).toEqual([w, c, i]);
    const owing = leavesOwing(tabs, "cold-cut")[0];
    expect(owing).toMatchObject({
      tabId: cut.id,
      key: KEY_A,
      cold: true,
      blocks: false,
      cwd: `/p${c}`,
      pending: { sessionId: SESSION, inTask: true, plainDefault: true },
    });
  });

  it("a tab with no tmux layer owes with no key, and a leaf with no anchor owes nothing", () => {
    const plain = term({ blocks: true, resume: SESSION });
    const [p] = leafIdsOf(plain);
    const empty = term({ aba: KEY_A });
    queueClaudeResume(p, SESSION, { plainDefault: true });
    expect(leavesOwing([plain, empty], "any")).toEqual([
      expect.objectContaining({
        leafId: p,
        key: null,
        cold: false,
        blocks: true,
      }),
    ]);
    expect(leavesOwing([empty], "any")).toEqual([]);
    expect(leavesOwing([], "any")).toEqual([]);
  });

  it("a queue entry whose anchor is gone from the tree owes nothing: a cold tab that ceded does not resume", () => {
    const cedeu = term({ aba: KEY_A, cold: true });
    const [c] = leafIdsOf(cedeu);
    queueClaudeResume(c, SESSION);
    expect(leavesOwing([cedeu], "any")).toEqual([]);
    expect(leavesOwing([cedeu], "warm")).toEqual([]);
    expect(leavesOwing([cedeu], "cold-cut")).toEqual([]);
    // The tree's anchor wins over its case: the queue matches without it.
    const guard = term({ aba: KEY_A, resume: SESSION.toUpperCase() });
    const [g] = leafIdsOf(guard);
    queueClaudeResume(g, SESSION);
    expect(leavesOwing([guard], "any").map((o) => o.leafId)).toEqual([g]);
  });

  it("cold-anchor: a cold tab with a finished conversation owes a boot resume too, warm ones and warm mode stay out", () => {
    const feita = term({ aba: KEY_A, cold: true, resume: SESSION });
    const cortada = term({ aba: KEY_A, cold: true, resume: SESSION });
    const ativa = term({ aba: KEY_A, resume: SESSION });
    const [f, c, a] = [feita, cortada, ativa].map(leafIdsOf);
    queueClaudeResume(f[0], SESSION);
    queueClaudeResume(c[0], SESSION, { inTask: true });
    queueClaudeResume(a[0], SESSION);
    // Saved order, finished first: the boot queue takes the whole class.
    expect(
      leavesOwing([feita, cortada, ativa], "cold-anchor").map((o) => o.leafId),
    ).toEqual([f[0], c[0]]);
    // The warm tab owes nothing to the boot, in any cold class.
    expect(
      leavesOwing([ativa], "cold-anchor").map((o) => o.leafId),
    ).toEqual([]);
    expect(leavesOwing([feita], "warm").map((o) => o.leafId)).toEqual([]);
  });

  it("cold-anchor leaves out a finished conversation without a tmux key, but keeps that key-less tab's cut turn, as today", () => {
    const feita = term({ blocks: true, cold: true, resume: SESSION });
    const cortada = term({ blocks: true, cold: true, resume: SESSION });
    const [f, c] = [feita, cortada].map(leafIdsOf);
    queueClaudeResume(f[0], SESSION);
    queueClaudeResume(c[0], SESSION, { inTask: true });
    expect(
      leavesOwing([feita, cortada], "cold-anchor").map((o) => o.leafId),
    ).toEqual([c[0]]);
    expect(leavesOwing([feita, cortada], "cold-cut").map((o) => o.leafId)).toEqual(
      [c[0]],
    );
  });

  it("queueOrder: cut turns first, then the rest in saved order", () => {
    const primeira = term({ aba: KEY_A, cold: true, resume: SESSION });
    const segunda = term({ aba: KEY_A, cold: true, resume: SESSION });
    const terceira = term({ aba: KEY_A, cold: true, resume: SESSION });
    const [p, s, t] = [primeira, segunda, terceira].map(leafIdsOf);
    queueClaudeResume(p[0], SESSION);
    queueClaudeResume(s[0], SESSION, { inTask: true });
    queueClaudeResume(t[0], SESSION);
    const ordem = queueOrder(
      leavesOwing([primeira, segunda, terceira], "cold-anchor"),
    );
    expect(ordem.map((o) => o.leafId)).toEqual([s[0], p[0], t[0]]);
  });
});
