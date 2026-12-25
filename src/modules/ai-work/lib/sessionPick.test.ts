/**
 * Tests for the session-selection rules of AI at Work: which tab the panel
 * is about and which Claude session it follows.
 */

import {
  hydrateTabs,
  type SerializedTab,
} from "@/modules/spaces/lib/serialize";
import { labelFor } from "@/modules/tabs/lib/tabLabel";
import type { Tab, TerminalTab } from "@/modules/tabs/lib/useTabs";
import { describe, expect, it } from "vitest";
import {
  absentStatus,
  acceptedPick,
  anchoredHere,
  mirrorRuns,
  noticeOf,
  offeredSessions,
  type SessionPick,
  pickAnchoredSession,
  pickWithTuiFallback,
  scopeTabId,
  scopeTabName,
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

describe("acceptedPick (só o estado aceito aparece; a pasta nunca amarra)", () => {
  const anchored: SessionPick = { session: "aaa", why: "focused-leaf" };
  const none: SessionPick = { session: null, why: "none" };
  const ambiguous: SessionPick = { session: null, why: "ambiguous" };

  it("the notice of whose conversation it is beats the tab's own binding", () => {
    expect(
      acceptedPick({
        tabId: 7,
        cedida: { session: "ccc", dona: "Outra" },
        bound: "aaa",
        anchored,
        needsTui: false,
        tui: null,
        cwd: "/repo",
      }),
    ).toEqual({ session: null, why: "de-outra-aba" });
  });

  it("a bound tab shows its binding", () => {
    expect(
      acceptedPick({
        tabId: 7,
        cedida: null,
        bound: "aaa",
        anchored: none,
        needsTui: false,
        tui: null,
        cwd: "/repo",
      }),
    ).toEqual({ session: "aaa", why: "amarrada" });
  });

  it("a tab with no binding and no anchor shows none, even with a recent session in its folder", () => {
    // The directory stopped binding (etapa 2): a recent session of the
    // folder is nobody's until a claim concedes it, so the tab shows none.
    expect(
      acceptedPick({
        tabId: 7,
        cedida: null,
        bound: null,
        anchored: none,
        needsTui: false,
        tui: null,
        cwd: "/repo",
      }),
    ).toEqual({ session: null, why: "none" });
  });

  it("the mirror fills the gap only when asked, and a claude pick always wins", () => {
    const tui = { session: "tui-demo-real", forCwd: "/tmp/aba" };
    expect(
      acceptedPick({
        tabId: 7,
        cedida: null,
        bound: null,
        anchored: none,
        needsTui: true,
        tui,
        cwd: "/tmp/aba",
      }),
    ).toEqual({ session: "tui-demo-real", why: "tui-recente" });
    expect(
      acceptedPick({
        tabId: 7,
        cedida: null,
        bound: null,
        anchored,
        needsTui: true,
        tui,
        cwd: "/tmp/aba",
      }),
    ).toEqual(anchored);
    // Ambiguous stays ambiguous while the mirror is off.
    expect(
      acceptedPick({
        tabId: 7,
        cedida: null,
        bound: null,
        anchored: ambiguous,
        needsTui: false,
        tui: null,
        cwd: "/tmp/aba",
      }),
    ).toEqual(ambiguous);
  });

  it("a session not conceded yet never shows: the live finding is not an input", () => {
    // The claim of the focused pane mutates the tab; until it is granted the
    // tab has no session of its own and the pick is the anchored state.
    expect(
      acceptedPick({
        tabId: 7,
        cedida: null,
        bound: null,
        anchored: none,
        needsTui: false,
        tui: null,
        cwd: "/repo",
      }).session,
    ).toBeNull();
  });

  it("no tab, no pick", () => {
    expect(
      acceptedPick({
        tabId: null,
        cedida: null,
        bound: null,
        anchored,
        needsTui: false,
        tui: null,
        cwd: null,
      }),
    ).toEqual({ session: null, why: "none" });
  });
});

describe("scopeTabId", () => {
  const term = (id: number) => ({ id, kind: "terminal" }) as Tab;
  const editor = (id: number) => ({ id, kind: "editor" }) as Tab;

  it("is the active tab when that is a terminal", () => {
    expect(scopeTabId({ id: 7, kind: "terminal" }, 3)).toBe(7);
  });

  it("stays on the last terminal tab while a file tab is active", () => {
    expect(scopeTabId({ id: 9, kind: "editor" }, 3)).toBe(3);
    expect(scopeTabId(undefined, 3)).toBe(3);
  });

  it("falls to the FIRST terminal of the saved order when none was ever active (texto (a))", () => {
    const tabs = [editor(9), term(4), term(6)];
    expect(scopeTabId({ id: 9, kind: "editor" }, null, tabs)).toBe(4);
    expect(scopeTabId(undefined, null, tabs)).toBe(4);
    // A terminal active wins over the saved order, as before.
    expect(scopeTabId({ id: 6, kind: "terminal" }, null, tabs)).toBe(6);
    // Only with no terminal at all is the panel's "none open" the truth.
    expect(scopeTabId({ id: 9, kind: "editor" }, null, [editor(9)])).toBeNull();
    // Without the tabs the old answer stands (callers that don't pass them).
    expect(scopeTabId({ id: 9, kind: "editor" }, null)).toBeNull();
  });

  it("is nothing when no terminal tab was ever active", () => {
    expect(scopeTabId({ id: 9, kind: "editor" }, null)).toBeNull();
    expect(scopeTabId(undefined, null)).toBeNull();
  });
});

describe("scopeTabName (o nome da aba que o cabeçalho do painel leva)", () => {
  let next = 0;
  const allocId = () => ++next;
  /** A tab restored the way the app restores it, from what the spaces file holds. */
  const restaurada = (s: SerializedTab): TerminalTab =>
    hydrateTabs([s], "default", allocId)[0] as TerminalTab;
  const comNome = () =>
    restaurada({
      kind: "terminal",
      tree: { kind: "leaf", cwd: "/home/u/alfa" },
      customTitle: "Servidor Alfa",
    });
  const semNome = (cwd = "/home/u/beta") =>
    restaurada({ kind: "terminal", tree: { kind: "leaf", cwd } });

  it("a tab with a name of its own is named by it, as the tab lists do", () => {
    const tab = comNome();
    expect(scopeTabName([tab], tab.id)).toBe("Servidor Alfa");
    expect(scopeTabName([tab], tab.id)).toBe(labelFor(tab));
  });

  it("a tab without a name of its own is named by its directory, as the tab lists do", () => {
    const tab = semNome();
    expect(scopeTabName([tab], tab.id)).toBe("beta");
    expect(scopeTabName([tab], tab.id)).toBe(labelFor(tab));
  });

  it("after a cd it is the directory the tab is in now, not the one it was opened in", () => {
    const aberta = semNome("/home/u/antigo");
    // What setLeafCwd does on the shell's OSC 7: the tab's cwd follows.
    const depoisDoCd = { ...aberta, cwd: "/home/u/novo" };
    // The name the header used to read: the day's directory, never updated.
    expect(aberta.title).toBe("antigo");
    expect(scopeTabName([depoisDoCd], aberta.id)).toBe("novo");
    expect(scopeTabName([depoisDoCd], aberta.id)).toBe(labelFor(depoisDoCd));
  });

  it("a name the person cleared does not stay in the header", () => {
    const tab = comNome();
    // What updateTab does to an empty rename: the name is unset, the title
    // stays (it is the restored name).
    const limpa = { ...tab, customTitle: undefined };
    expect(limpa.title).toBe("Servidor Alfa");
    expect(scopeTabName([limpa], tab.id)).toBe("alfa");
    expect(scopeTabName([limpa], tab.id)).toBe(labelFor(limpa));
  });

  it("a split tab is named by the directory of its focused pane, as the lists show it", () => {
    const tab = restaurada({
      kind: "terminal",
      tree: {
        kind: "split",
        dir: "row",
        children: [
          { kind: "leaf", cwd: "/home/u/delta", active: true },
          { kind: "leaf", cwd: "/home/u/epsilon" },
        ],
      },
    });
    const outro = tab.paneTree as { kind: "split"; children: { id: number }[] };
    expect(scopeTabName([tab], tab.id)).toBe("delta");
    // What focusPane does when the other pane takes the focus.
    const focado = {
      ...tab,
      activeLeafId: outro.children[1].id,
      cwd: "/home/u/epsilon",
    };
    expect(scopeTabName([focado], tab.id)).toBe("epsilon");
    expect(scopeTabName([focado], tab.id)).toBe(labelFor(focado));
  });

  it("it is whatever the tab lists say, tab by tab", () => {
    const casos: TerminalTab[] = [
      comNome(),
      semNome(),
      { ...semNome("/home/u/projeto"), cwd: "C:\\Users\\me\\proj" },
      { ...semNome("/home/u/projeto"), cwd: "/" },
      restaurada({ kind: "terminal", tree: { kind: "leaf" } }),
      { ...semNome(), private: true, title: "private" },
      // An agent tab: the agent's name is both its title and its own name.
      {
        id: allocId(),
        kind: "terminal",
        spaceId: "default",
        title: "Agente",
        customTitle: "Agente",
        cwd: "/home/u/x",
        paneTree: { kind: "leaf", id: allocId() },
        activeLeafId: allocId(),
      },
      { ...comNome(), customTitle: undefined },
      { ...semNome("/home/u/antigo"), cwd: "/home/u/novo" },
      { ...comNome(), customTitle: "Nome Novo" },
    ];
    for (const tab of casos)
      expect(scopeTabName([tab], tab.id), tab.title).toBe(labelFor(tab));
  });

  it("never another tab's name: the tab is the one its id says, whatever the order", () => {
    const alfa = comNome();
    const beta = semNome();
    const gama = restaurada({
      kind: "terminal",
      tree: { kind: "leaf", cwd: "/home/u/gama" },
      customTitle: "Projeto Gama",
    });
    const arquivo = hydrateTabs(
      [{ kind: "editor", path: "/home/u/leia.md" }],
      "default",
      allocId,
    )[0];
    const tabs: Tab[] = [gama, arquivo, beta, alfa];
    expect(scopeTabName(tabs, alfa.id)).toBe("Servidor Alfa");
    expect(scopeTabName(tabs, beta.id)).toBe("beta");
    // A file tab is not a host; a tab that is gone names nothing; nor does no tab.
    expect(scopeTabName(tabs, arquivo.id)).toBeNull();
    expect(scopeTabName([gama, beta], alfa.id)).toBeNull();
    expect(scopeTabName(tabs, 999999)).toBeNull();
    expect(scopeTabName(tabs, null)).toBeNull();
  });

  it("two tabs in the same directory are told apart by their ids", () => {
    const com = comNome();
    const sem = semNome("/home/u/alfa");
    const tabs: Tab[] = [sem, com];
    expect(scopeTabName(tabs, com.id)).toBe("Servidor Alfa");
    expect(scopeTabName(tabs, sem.id)).toBe("alfa");
  });

  it("follows the tab in the same render: a rename is read at once, a clearing too", () => {
    const tab = semNome();
    const renomeada = { ...tab, customTitle: "Nome Novo" };
    expect(scopeTabName([renomeada], tab.id)).toBe("Nome Novo");
    expect(
      scopeTabName([{ ...renomeada, customTitle: undefined }], tab.id),
    ).toBe("beta");
  });
});

describe("pickWithTuiFallback", () => {
  const SEM_SESSAO = { session: null, why: "none" } as const;

  it("a sessao TUI do espelho so preenche a ausencia de sessao Claude", () => {
    const tui = { session: "tui-demo-real", forCwd: "/tmp/aba" };
    expect(pickWithTuiFallback(SEM_SESSAO, true, tui, "/tmp/aba")).toEqual({
      session: "tui-demo-real",
      why: "tui-recente",
    });
    // Uma sessao Claude decide, mesmo com a TUI disponivel.
    expect(
      pickWithTuiFallback(
        {
          session: "11111111-2222-3333-4444-555555555555",
          why: "focused-leaf",
        },
        true,
        tui,
        "/tmp/aba",
      ).session,
    ).toBe("11111111-2222-3333-4444-555555555555");
  });

  it("sem pedido (aba inativa, sem diretorio) o espelho nunca decide", () => {
    const tui = { session: "tui-demo-real", forCwd: "/tmp/aba" };
    expect(pickWithTuiFallback(SEM_SESSAO, false, tui, "/tmp/aba").why).toBe(
      "none",
    );
    expect(pickWithTuiFallback(SEM_SESSAO, true, tui, null).why).toBe("none");
    // Resultado de outra diretorio nao vaza para esta aba.
    expect(pickWithTuiFallback(SEM_SESSAO, true, tui, "/tmp/outro").why).toBe(
      "none",
    );
  });
});

describe("a sessão de outra aba não aparece, não é oferecida e tem nome", () => {
  const X = "0a1b2c3d-1a2b-4c3d-8e4f-001122334455";
  const Y = "11223344-5566-4777-8899-aabbccddeeff";
  const aba = (id: number, extra: Partial<TerminalTab> = {}): TerminalTab => ({
    id,
    kind: "terminal",
    spaceId: "s",
    title: "shell",
    paneTree: { kind: "leaf", id: 100 + id },
    activeLeafId: 100 + id,
    ...extra,
  });
  const dona2 = (id: string) => (id === X ? 2 : null);

  it("a amarra da aba vence a âncora de um painel", () => {
    expect(
      acceptedPick({
        tabId: 1,
        cedida: null,
        bound: X,
        anchored: { session: Y, why: "focused-leaf" },
        needsTui: false,
        tui: null,
        cwd: "/p",
      }),
    ).toEqual({ session: X, why: "amarrada" });
  });

  it("âncora de sessão que é de outra aba não mostra nada", () => {
    const pick: SessionPick = { session: X, why: "focused-leaf" };
    expect(anchoredHere(pick, 1, dona2)).toEqual({
      session: null,
      why: "none",
    });
    expect(anchoredHere(pick, 2, dona2)).toBe(pick);
    expect(anchoredHere(pick, 1, () => null)).toBe(pick);
    expect(anchoredHere(pick, 1, undefined)).toBe(pick);
  });

  it("Trocar sessão só oferece a livre e a da própria aba", () => {
    expect(offeredSessions([X, Y], 1, dona2)).toEqual([Y]);
    expect(offeredSessions([X, Y], 2, dona2)).toEqual([X, Y]);
  });

  it("o aviso nomeia a dona, e some quando não há mais dona", () => {
    const eu = aba(1, { sessaoCedida: X });
    const dona = aba(2, { sessao: X, customTitle: "Estacao5" });
    expect(noticeOf([eu, dona], eu, new Map())).toEqual({
      session: X,
      dona: "Estacao5",
    });
    expect(noticeOf([eu], eu, new Map())).toBeNull();
    expect(noticeOf([eu, dona], dona, new Map())).toBeNull();
    expect(noticeOf([eu, dona], null, new Map())).toBeNull();
  });

  it("o espelho só corre com a preferência e uma única aba do Cavalo TUI", () => {
    const um = aba(1, { customTitle: "CavaloTUI" });
    const dois = aba(2, { customTitle: "Cavalo TUI" });
    expect(mirrorRuns([um, aba(3)], true)).toBe(true);
    expect(mirrorRuns([um, dois], true)).toBe(false);
    expect(mirrorRuns([aba(3)], true)).toBe(false);
    expect(mirrorRuns([um], false)).toBe(false);
  });
});
