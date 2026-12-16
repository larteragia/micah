/**
 * Tests for the session-selection rules of AI at Work: which tab the panel
 * is about and which Claude session it follows.
 */

import { describe, expect, it } from "vitest";
import {
  absentStatus,
  type SessionPick,
  pickAnchoredSession,
  pickWithTuiFallback,
  resolveSession,
  scopeTabId,
} from "./sessionPick";

describe("absentStatus", () => {
  it("a synced session whose transcript vanished is missing, not absent", () => {
    expect(absentStatus(true)).toBe("missing");
  });
  it("a session never seen is just absent", () => {
    expect(absentStatus(false)).toBe("absent");
  });
});

describe("pickAnchoredSession", () => {
  const anchored = [
    { leafId: 1, resume: "aaaa" },
    { leafId: 2, resume: "bbbb" },
  ];

  it("follows the session anchored to the focused pane", () => {
    expect(
      pickAnchoredSession({
        activeLeafId: 2,
        resolveLeafResume: (id) => (id === 2 ? "bbbb" : null),
        anchoredLeaves: anchored,
        visibleLeafIds: [1, 2],
      }),
    ).toEqual({ session: "bbbb", why: "focused-leaf" });
  });

  it("falls to the single visible anchored pane when nothing is focused", () => {
    expect(
      pickAnchoredSession({
        activeLeafId: null,
        anchoredLeaves: anchored,
        visibleLeafIds: [2],
      }),
    ).toEqual({ session: "bbbb", why: "single-anchored" });
  });

  it("two anchored panes and no focus is ambiguous, never a guess", () => {
    expect(
      pickAnchoredSession({
        activeLeafId: null,
        anchoredLeaves: anchored,
        visibleLeafIds: [1, 2],
      }),
    ).toEqual({ session: null, why: "ambiguous" });
  });

  it("panes of other tabs never count", () => {
    expect(
      pickAnchoredSession({
        activeLeafId: null,
        anchoredLeaves: anchored,
        visibleLeafIds: [9],
      }),
    ).toEqual({ session: null, why: "none" });
  });
});

describe("resolveSession (âncora > mais recente do diretório, nunca global)", () => {
  const anchored: SessionPick = { session: "aaa", why: "focused-leaf" };
  const none: SessionPick = { session: null, why: "none" };
  const auto = { session: "ccc", forCwd: "/repo" };

  it("a real anchor beats the automatic match", () => {
    expect(resolveSession(anchored, auto, "/repo")).toEqual(anchored);
    expect(resolveSession(anchored, null, null)).toEqual(anchored);
  });

  it("without an anchor the most recent session of the tab's directory wins", () => {
    expect(resolveSession(none, auto, "/repo")).toEqual({
      session: "ccc",
      why: "auto-recent",
    });
  });

  it("never falls back to the freshest session anywhere", () => {
    expect(resolveSession(none, null, "/repo")).toEqual(none);
    expect(resolveSession(none, auto, null)).toEqual(none);
    expect(
      resolveSession(none, { session: null, forCwd: "/repo" }, "/repo"),
    ).toEqual(none);
  });

  it("a result looked up for another directory is not shown in this one", () => {
    expect(resolveSession(none, auto, "/other")).toEqual(none);
  });
});

describe("scopeTabId", () => {
  it("is the active tab when that is a terminal", () => {
    expect(scopeTabId({ id: 7, kind: "terminal" }, 3)).toBe(7);
  });

  it("stays on the last terminal tab while a file tab is active", () => {
    expect(scopeTabId({ id: 9, kind: "editor" }, 3)).toBe(3);
    expect(scopeTabId(undefined, 3)).toBe(3);
  });

  it("is nothing when no terminal tab was ever active", () => {
    expect(scopeTabId({ id: 9, kind: "editor" }, null)).toBeNull();
    expect(scopeTabId(undefined, null)).toBeNull();
  });
});

describe("pickWithTuiFallback", () => {
  const SEM_SESSAO = { session: null, why: "none" } as const;

  it("a sessao TUI do espelho so preenche a ausencia de sessao Claude", () => {
    const tui = { session: "tui-demo-real", forCwd: "/tmp/aba" };
    expect(
      pickWithTuiFallback(SEM_SESSAO, true, tui, "/tmp/aba"),
    ).toEqual({ session: "tui-demo-real", why: "tui-recente" });
    // Uma sessao Claude decide, mesmo com a TUI disponivel.
    expect(
      pickWithTuiFallback({ session: "11111111-2222-3333-4444-555555555555", why: "auto-recent" }, true, tui, "/tmp/aba").session,
    ).toBe("11111111-2222-3333-4444-555555555555");
  });

  it("sem pedido (aba inativa, sem diretorio) o espelho nunca decide", () => {
    const tui = { session: "tui-demo-real", forCwd: "/tmp/aba" };
    expect(pickWithTuiFallback(SEM_SESSAO, false, tui, "/tmp/aba").why).toBe("none");
    expect(pickWithTuiFallback(SEM_SESSAO, true, tui, null).why).toBe("none");
    // Resultado de outra diretorio nao vaza para esta aba.
    expect(pickWithTuiFallback(SEM_SESSAO, true, tui, "/tmp/outro").why).toBe("none");
  });
});
