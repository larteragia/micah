import {
  clearClaudeResume,
  peekClaudeResume,
} from "@/modules/terminal/lib/claudeResume";
import {
  collectLeafResumes,
  findLeafResume,
} from "@/modules/terminal/lib/panes";
import type { Tab } from "@/modules/tabs";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { separarDuplicatas } from "./duplicatasBoot";
import { hydrateTabs, type SerializedTab } from "./serialize";
import {
  clearRecomecarErro,
  collectResumeLeaves,
  dropResumeLeaves,
  dropRecomecando,
  dropRecomecandoVivos,
  forgetMissingAnchor,
  isRecomecando,
  materializarSessao,
  missingAnchors,
  missingAnchorsVersion,
  noteRecomecando,
  prepareClaudeResumes,
  RECOMECAR_TIMEOUT_MS,
  recomecarErroOf,
  recomecandoVersion,
  registrarRessonarVivos,
  resetMissingAnchors,
  resetRecomecando,
  resetRecomecarTimers,
  ressonarAncorasAusentes,
  setRecomecarTimersForTests,
  subscribeMissingAnchors,
  subscribeRecomecando,
  type ProbeReport,
  type SessionProbe,
} from "./claudeResumeBoot";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

const UUID_A = "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e42";
const UUID_B = "94144000-8101-401c-808b-f7c2291aa747";

function term(
  id: number,
  leafId: number,
  resume?: string,
  spaceId = "s1",
): Tab {
  return {
    id,
    kind: "terminal",
    spaceId,
    title: "shell",
    paneTree: { kind: "leaf", id: leafId, cwd: "/a", ...(resume && { resume }) },
    activeLeafId: leafId,
  } as Tab;
}

const folhasDeTeste: number[] = [];

afterEach(() => {
  invokeMock.mockReset();
  for (const leafId of [11, 21, 31, ...folhasDeTeste]) clearClaudeResume(leafId);
  folhasDeTeste.length = 0;
  resetMissingAnchors();
  resetRecomecando();
  resetRecomecarTimers();
  registrarRessonarVivos(null);
});

describe("collectResumeLeaves", () => {
  it("collects only leaves carrying a valid anchor", () => {
    const tabs = [
      term(1, 11, UUID_A),
      term(2, 21),
      term(3, 31, "not-a-uuid"),
    ];
    expect(collectResumeLeaves(tabs)).toEqual([
      { leafId: 11, spaceId: "s1", sessionId: UUID_A },
    ]);
  });
});

describe("dropResumeLeaves", () => {
  it("strips anchors for dead leaves and keeps identity otherwise", () => {
    const tabs = [term(1, 11, UUID_A), term(2, 21, UUID_B)];
    const out = dropResumeLeaves(tabs, new Set([11]));
    const t1 = out[0];
    const t2 = out[1];
    if (t1.kind !== "terminal" || t2.kind !== "terminal")
      throw new Error("bad shape");
    expect(findLeafResume(t1.paneTree, 11)).toBeUndefined();
    expect(findLeafResume(t2.paneTree, 21)).toBe(UUID_B);
    expect(t2).toBe(tabs[1]);
    expect(dropResumeLeaves(tabs, new Set())).toBe(tabs);
  });
});

// What the backend answers for an anchor, in the shape of claude_sessions_probe.
function probe(
  sessionId: string,
  over: Partial<SessionProbe> = {},
): SessionProbe {
  return {
    session_id: sessionId,
    alive: true,
    config_dir: "C:/Users/x/.claude",
    cwd: "C:/proj",
    end: "finished",
    permission_mode: "bypassPermissions",
    ...over,
  };
}

const HOME_DIR = "C:/Users/x/.claude";

function answer(
  sessions: SessionProbe[],
  over: Partial<ProbeReport> = {},
) {
  invokeMock.mockImplementation((_cmd, args) => {
    const { ids } = args as { ids: string[] };
    return Promise.resolve({
      home_default_dir: HOME_DIR,
      app_config_dir: null,
      can_unset_env: true,
      ...over,
      sessions: sessions.filter((s) => ids.includes(s.session_id)),
    });
  });
}

describe("prepareClaudeResumes", () => {
  it("queues the live anchors and marks the dead ones missing, keeping the link (etapa 2 do card 7)", async () => {
    answer([probe(UUID_A), probe(UUID_B, { alive: false, config_dir: null })]);
    const tabs = [term(1, 11, UUID_A), term(2, 21, UUID_B)];
    const out = await prepareClaudeResumes(tabs, "C:/Users/x", () => true);
    expect(peekClaudeResume(11)?.sessionId).toBe(UUID_A);
    // The dead one is NOT queued and NOT unlinked any more: the link stays,
    // the anchor is the person's to erase (the button).
    expect(peekClaudeResume(21)).toBeNull();
    expect(out).toBe(tabs);
    const t2 = out[1];
    if (t2.kind !== "terminal") throw new Error("bad shape");
    expect(findLeafResume(t2.paneTree, 21)).toBe(UUID_B);
    expect(missingAnchors().has(21)).toBe(true);
    expect(missingAnchors().has(11)).toBe(false);
    // The backend is asked once, for both ids, across every bank it knows.
    expect(invokeMock).toHaveBeenCalledTimes(1);
    const asked = invokeMock.mock.calls[0]?.[1] as { ids: string[] } | undefined;
    expect(asked?.ids).toEqual([UUID_A, UUID_B]);
  });

  it("keeps an anchor that lives in a bank other than the default one", async () => {
    // The micah wrapper's bank: with the old glob this anchor read as dead.
    answer([probe(UUID_A, { config_dir: "C:/Users/x/.claude-micah", end: "in_task" })]);
    const tabs = [term(1, 11, UUID_A)];
    const out = await prepareClaudeResumes(tabs, "C:/Users/x", () => true);
    expect(out).toBe(tabs);
    expect(peekClaudeResume(11)).toEqual({
      sessionId: UUID_A,
      inTask: true,
      plainDefault: false,
    });
  });

  it("says which anchors may take a plain resume and which have to resume at once", async () => {
    answer([
      probe(UUID_A, { end: "in_task" }),
      probe(UUID_B, { config_dir: "C:/Users/x/.claude-micah" }),
    ]);
    await prepareClaudeResumes(
      [term(1, 11, UUID_A), term(2, 21, UUID_B)],
      "C:/Users/x",
      () => true,
    );
    // Default bank and the app hands no bank down: a plain `claude --resume` lands there.
    expect(peekClaudeResume(11)?.plainDefault).toBe(true);
    expect(peekClaudeResume(11)?.inTask).toBe(true);
    // Another bank is never resumed with the tab's own environment.
    expect(peekClaudeResume(21)?.plainDefault).toBe(false);
    expect(peekClaudeResume(21)?.inTask).toBe(false);
  });

  it("no plain resume while the app itself carries another config dir", async () => {
    answer([probe(UUID_A)], { app_config_dir: "C:/Users/x/.claude-micah" });
    await prepareClaudeResumes([term(1, 11, UUID_A)], "C:/Users/x", () => true);
    expect(peekClaudeResume(11)?.plainDefault).toBe(false);
  });

  it("keeps anchors alive when the probe fails for unknown reasons", async () => {
    invokeMock.mockRejectedValue(new Error("probe exploded"));
    const tabs = [term(1, 11, UUID_A)];
    const out = await prepareClaudeResumes(tabs, "C:/Users/x", () => true);
    expect(peekClaudeResume(11)?.sessionId).toBe(UUID_A);
    expect(out).toBe(tabs);
  });

  it("keeps an anchor the backend did not answer for", async () => {
    answer([]);
    const tabs = [term(1, 11, UUID_A)];
    const out = await prepareClaudeResumes(tabs, "C:/Users/x", () => true);
    expect(out).toBe(tabs);
    expect(peekClaudeResume(11)?.sessionId).toBe(UUID_A);
  });

  it("keeps the anchor and marks it missing when no bank has the transcript", async () => {
    answer([probe(UUID_A, { alive: false, config_dir: null, cwd: null })]);
    const tabs = [term(1, 11, UUID_A)];
    const out = await prepareClaudeResumes(tabs, "C:/Users/x", () => true);
    expect(out).toBe(tabs);
    expect(peekClaudeResume(11)).toBeNull();
    expect(findLeafResume(
      (out[0] as Extract<Tab, { kind: "terminal" }>).paneTree,
      11,
    )).toBe(UUID_A);
    expect(missingAnchors().has(11)).toBe(true);
  });

  it("a bank the backend could not read is an unread answer, not a missing conversation", async () => {
    // A NAS away: one root failed its listing while the anchor was searched.
    // The `alive: false` is then about a bank that could not be read, not
    // about a transcript that is gone: no missing mark, the queue decides
    // again on the next boot.
    answer([probe(UUID_A, { alive: false, config_dir: null })], {
      unreadable_roots: 1,
    });
    const tabs = [term(1, 11, UUID_A)];
    const out = await prepareClaudeResumes(tabs, "C:/Users/x", () => true);
    expect(out).toBe(tabs);
    expect(missingAnchors().has(11)).toBe(false);
  });

  it("a transcript that comes back leaves the missing set and queues again", async () => {
    answer([probe(UUID_A, { alive: false, config_dir: null })]);
    await prepareClaudeResumes([term(1, 11, UUID_A)], "C:/Users/x", () => true);
    expect(missingAnchors().has(11)).toBe(true);
    answer([probe(UUID_A)]);
    await prepareClaudeResumes([term(1, 11, UUID_A)], "C:/Users/x", () => true);
    expect(missingAnchors().has(11)).toBe(false);
    expect(peekClaudeResume(11)?.sessionId).toBe(UUID_A);
  });

  it("a non-local space (WSL, ssh) never lights the missing warning", async () => {
    answer([probe(UUID_A, { alive: false, config_dir: null })]);
    const tabs = [term(1, 11, UUID_A, "wsl-space")];
    const out = await prepareClaudeResumes(tabs, "C:/Users/x", (id) =>
      id.startsWith("local") ? true : id === "s1",
    );
    expect(out).toBe(tabs);
    expect(missingAnchors().size).toBe(0);
  });

  it("the person's hand is the only writer of the missing set, and a restart waits for the new conversation", () => {
    missingAnchors().has(11);
    noteRecomecando(11);
    expect(isRecomecando(11)).toBe(true);
    expect(isRecomecando(21)).toBe(false);
    // The restart ends when a live claude answers for the leaf: not before.
    expect(
      dropRecomecandoVivos((leafId) => (leafId === 11 ? null : "x")),
    ).toBe(false);
    expect(isRecomecando(11)).toBe(true);
    expect(
      dropRecomecandoVivos((leafId) => (leafId === 11 ? UUID_A : null)),
    ).toBe(true);
    expect(isRecomecando(11)).toBe(false);
    // And the button is the only writer of the missing set too.
    forgetMissingAnchor(11);
    expect(missingAnchors().has(11)).toBe(false);
  });

  it("skips the probe for non-local spaces but still queues", async () => {
    const tabs = [term(1, 11, UUID_A, "wsl-space")];
    const out = await prepareClaudeResumes(tabs, "C:/Users/x", () => false);
    expect(invokeMock).not.toHaveBeenCalled();
    // Out of the backend's reach: the plain replay of before stands there.
    expect(peekClaudeResume(11)?.sessionId).toBe(UUID_A);
    expect(peekClaudeResume(11)?.plainDefault).toBe(true);
    expect(out).toBe(tabs);
  });

  it("queues without pruning when home is unknown", async () => {
    const tabs = [term(1, 11, UUID_A)];
    await prepareClaudeResumes(tabs, null, () => true);
    expect(invokeMock).not.toHaveBeenCalled();
    expect(peekClaudeResume(11)?.sessionId).toBe(UUID_A);
  });
});

// ---- L1: a bare `sessao` wears the active pane again at the boot ----

describe("materializarSessao", () => {
  it("a tab with a bare sessao and no anchored pane anchors its ACTIVE pane", () => {
    const tabs = [term(1, 11)];
    const t = tabs[0] as Extract<Tab, { kind: "terminal" }>;
    t.sessao = UUID_A;
    const out = materializarSessao(tabs);
    expect(out).not.toBe(tabs);
    expect(
      findLeafResume((out[0] as Extract<Tab, { kind: "terminal" }>).paneTree, 11),
    ).toBe(UUID_A.toLowerCase());
    // A second pass changes nothing: the pane holds the anchor now.
    expect(materializarSessao(out)).toBe(out);
  });

  it("a tab with more than one pane and none anchored: only the active one", () => {
    const tabs = [
      {
        id: 1,
        kind: "terminal",
        spaceId: "s1",
        title: "shell",
        sessao: UUID_A,
        paneTree: {
          kind: "split",
          id: 99,
          dir: "row",
          children: [
            { kind: "leaf", id: 11, cwd: "/a" },
            { kind: "leaf", id: 12, cwd: "/b" },
          ],
        },
        activeLeafId: 12,
      } as Tab,
    ];
    const out = materializarSessao(tabs);
    const tree = (out[0] as Extract<Tab, { kind: "terminal" }>).paneTree;
    expect(findLeafResume(tree, 11)).toBeUndefined();
    expect(findLeafResume(tree, 12)).toBe(UUID_A.toLowerCase());
  });

  it("a pane that already holds an anchor is left to the rules that ran before", () => {
    const tabs = [term(1, 11, UUID_B)];
    const t = tabs[0] as Extract<Tab, { kind: "terminal" }>;
    t.sessao = UUID_A;
    expect(materializarSessao(tabs)).toBe(tabs);
  });

  it("a sessao that is not a session id anchors nothing", () => {
    const tabs = [term(1, 11)];
    const t = tabs[0] as Extract<Tab, { kind: "terminal" }>;
    t.sessao = "lixo";
    expect(materializarSessao(tabs)).toBe(tabs);
    expect(collectLeafResumes(t.paneTree)).toEqual([]);
  });

  it("one bare sessao claimed by two tabs is worn by the first saved only", () => {
    const a = term(1, 11);
    const b = term(2, 21);
    (a as Extract<Tab, { kind: "terminal" }>).sessao = UUID_A.toUpperCase();
    (b as Extract<Tab, { kind: "terminal" }>).sessao = UUID_A;
    const out = materializarSessao([a, b]);
    expect(
      findLeafResume((out[0] as Extract<Tab, { kind: "terminal" }>).paneTree, 11),
    ).toBe(UUID_A.toLowerCase());
    expect(
      findLeafResume((out[1] as Extract<Tab, { kind: "terminal" }>).paneTree, 21),
    ).toBeUndefined();
  });

  it("a bare sessao whose conversation another tab already anchors wears nothing, in either order (M2)", () => {
    // Case-insensitive on purpose: the saved file may name the session in
    // any case, the anchor the panes wear is one conversation all the same.
    const solta = term(2, 21);
    (solta as Extract<Tab, { kind: "terminal" }>).sessao =
      UUID_A.toUpperCase();
    // The anchored tab stands BEFORE the loose one in the saved order.
    const antes = materializarSessao([term(1, 11, UUID_A), solta]);
    expect(
      collectLeafResumes(
        (antes[1] as Extract<Tab, { kind: "terminal" }>).paneTree,
      ),
    ).toEqual([]);
    // ...and AFTER it: the reversed order answers the same — the anchored
    // tab stands after the loose one this time. Both readings failed while
    // `taken` knew only what this same pass had dressed.
    const solta2 = term(3, 31);
    (solta2 as Extract<Tab, { kind: "terminal" }>).sessao = UUID_A;
    const depois = materializarSessao([solta2, term(4, 41, UUID_A)]);
    expect(
      collectLeafResumes(
        (depois[0] as Extract<Tab, { kind: "terminal" }>).paneTree,
      ),
    ).toEqual([]);
  });
});

/**
 * A sanitized copy of the file the person has today (22/12): ten terminal
 * tabs and two file tabs. Four terminals carry `sessao` AND a pane anchor;
 * six carry `sessao` alone — the old pruning erased the pane's anchor and
 * left the binding. Of those six, one (Aba 6) has its conversation alive in
 * the banks the backend reads, four are gone from every bank, and one (Aba
 * 1) shares its session with the anchored Aba 2. Names and ids here are
 * synthetic; the shape is the file's.
 */
const SESSAO_DA = (n: number): string =>
  `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const arquivoDaPessoa = (): SerializedTab[] => {
  const chave = (n: number) =>
    `b0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const terminal = (
    n: number,
    sessao: string,
    over: { resume?: string; cwd?: string; title?: string } = {},
  ): SerializedTab => ({
    kind: "terminal",
    ...(over.title !== undefined && { customTitle: over.title }),
    sessao,
    tree: {
      kind: "leaf",
      aba: chave(n),
      active: true,
      cwd: over.cwd ?? "/home/u",
      ...(over.resume !== undefined && { resume: over.resume }),
    },
  });
  return [
    terminal(1, SESSAO_DA(1), { title: "Aba 1" }),
    terminal(2, SESSAO_DA(1), { resume: SESSAO_DA(1), title: "Aba 2" }),
    terminal(3, SESSAO_DA(2), {
      resume: SESSAO_DA(2),
      title: "Aba 3",
      cwd: "/home/u/docs",
    }),
    terminal(4, SESSAO_DA(3), { resume: SESSAO_DA(3), title: "Aba 4" }),
    terminal(5, SESSAO_DA(4), { cwd: "/mnt/projetos/um", title: "Aba 5" }),
    terminal(6, SESSAO_DA(5), { cwd: "/mnt/projetos/dois", title: "Aba 6" }),
    terminal(7, SESSAO_DA(6), { cwd: "/mnt/projetos/tres", title: "Aba 7" }),
    terminal(8, SESSAO_DA(7), { cwd: "/mnt/projetos/quatro", title: "Aba 8" }),
    terminal(9, SESSAO_DA(8), { cwd: "/mnt/projetos/cinco", title: "Aba 9" }),
    terminal(10, SESSAO_DA(9), {
      resume: SESSAO_DA(9),
      cwd: "/home/u/tv",
      title: "Aba 10",
    }),
    { kind: "editor", path: "/home/u/anotacoes.md" },
    { kind: "markdown", path: "/home/u/texto.md" },
  ];
};

function porTitulo(
  tabs: ReadonlyArray<Tab>,
  titulo: string,
): Extract<Tab, { kind: "terminal" }> {
  const t = tabs.find(
    (tab): tab is Extract<Tab, { kind: "terminal" }> =>
      tab.kind === "terminal" && tab.customTitle === titulo,
  );
  if (t === undefined) throw new Error(`sem a aba ${titulo}`);
  return t;
}

describe("the person's own file today, sanitized (L1)", () => {
  it("every bare sessao wears its pane; the live one queues, the gone ones wear the lilás, and the one that lost its session to the dona gains nothing", async () => {
    // The boot's order, exactly as useSpacesBoot runs it: the duplicate
    // separation first (its backend answer never comes in the test), then
    // the resume prep.
    let n = 500;
    const alloc = (): number => {
      folhasDeTeste.push(n);
      return n++;
    };
    const restored = hydrateTabs(arquivoDaPessoa(), "default", alloc);

    // Aba 1 named the session Aba 2 anchors: the rule hands it to the dona
    // BEFORE anything wears a pane — Aba 1 is left with nothing to wear
    // (CavaloTUI never gains Estacao5's conversation).
    const separadas = (
      await separarDuplicatas(restored, async () => [])
    ).tabs;
    const aba1 = porTitulo(separadas, "Aba 1");
    expect(aba1.sessao).toBeUndefined();
    expect(aba1.sessaoCedida).toBe(SESSAO_DA(1));
    expect(collectLeafResumes(aba1.paneTree)).toEqual([]);

    // The probe answers: Aba 6's conversation is alive, every other is gone
    // from every bank the backend could read.
    invokeMock.mockImplementation((_cmd, args) => {
      const { ids } = args as { ids: string[] };
      return Promise.resolve({
        home_default_dir: "/home/u/.claude",
        app_config_dir: null,
        can_unset_env: true,
        unreadable_roots: 0,
        sessions: ids.map((id) =>
          id === SESSAO_DA(5)
            ? probe(id)
            : probe(id, { alive: false, config_dir: null, cwd: null }),
        ),
      });
    });

    const finais = await prepareClaudeResumes(
      [...separadas],
      "/home/u",
      () => true,
    );

    // The four anchored tabs keep their anchors, read as gone: lilás.
    for (const titulo of ["Aba 2", "Aba 3", "Aba 4", "Aba 10"]) {
      const t = porTitulo(finais, titulo);
      const [r] = collectLeafResumes(t.paneTree);
      expect(r.resume, titulo).toBe(t.sessao);
      expect(missingAnchors().has(r.leafId), titulo).toBe(true);
      expect(peekClaudeResume(r.leafId), titulo).toBeNull();
    }
    // Four of the six bare ones wear the session and read as gone: lilás,
    // nothing queued — the conversation is nowhere to resume.
    for (const [titulo, sessao] of [
      ["Aba 5", SESSAO_DA(4)],
      ["Aba 7", SESSAO_DA(6)],
      ["Aba 8", SESSAO_DA(7)],
      ["Aba 9", SESSAO_DA(8)],
    ] as const) {
      const t = porTitulo(finais, titulo);
      const [r] = collectLeafResumes(t.paneTree);
      expect(r.resume, titulo).toBe(sessao);
      expect(missingAnchors().has(r.leafId), titulo).toBe(true);
      expect(peekClaudeResume(r.leafId), titulo).toBeNull();
    }
    // Aba 6 (the live conversation) wears its pane and enters the resume
    // queue like any anchored tab, with no warning.
    const aba6 = porTitulo(finais, "Aba 6");
    const [r6] = collectLeafResumes(aba6.paneTree);
    expect(r6.resume).toBe(SESSAO_DA(5));
    expect(missingAnchors().has(r6.leafId)).toBe(false);
    expect(peekClaudeResume(r6.leafId)?.sessionId).toBe(SESSAO_DA(5));
    // And Aba 1 gained nothing: not an anchor, not a queue entry, not a
    // warning.
    expect(collectLeafResumes(porTitulo(finais, "Aba 1").paneTree)).toEqual([]);
    expect(missingAnchors().size).toBe(8);
  });
});

// ---- L5: the stores the render reads are stores ----

describe("the missing and restarting stores are observable", () => {
  it("the boot's answer alone makes the lilás tick: the store emits when it marks", async () => {
    answer([probe(UUID_A, { alive: false, config_dir: null, cwd: null })]);
    const versions: number[] = [];
    const ouvir = subscribeMissingAnchors(() =>
      versions.push(missingAnchorsVersion()),
    );
    try {
      await prepareClaudeResumes([term(1, 11, UUID_A)], "/home/u", () => true);
      // The listener fired during the boot itself: the tile, a
      // useSyncExternalStore reader of this store, re-renders now — no
      // other event involved.
      expect(versions.length).toBe(1);
      expect(missingAnchors().has(11)).toBe(true);
      // The button's hand alone puts it out, and the store emits again.
      forgetMissingAnchor(11);
      expect(versions.length).toBe(2);
      expect(missingAnchors().has(11)).toBe(false);
    } finally {
      ouvir();
    }
  });

  it("the restart store: the click, its failure and its ceiling are all emissions", () => {
    let agendado: (() => void) | undefined;
    let limpo = 0;
    setRecomecarTimersForTests({
      set: (fn) => {
        agendado = fn;
        return agendado;
      },
      clear: () => {
        limpo++;
      },
    });
    const tiques: number[] = [];
    const ouvir = subscribeRecomecando(() =>
      tiques.push(recomecandoVersion()),
    );
    try {
      noteRecomecando(11);
      expect(isRecomecando(11)).toBe(true);
      expect(tiques.length).toBe(1);
      // The ceiling is armed with the click: one timeout, RECOMECAR_TIMEOUT_MS.
      expect(typeof agendado).toBe("function");
      expect(limpo).toBe(0);
      // A second click reads as no: nothing is emitted twice.
      noteRecomecando(11);
      expect(tiques.length).toBe(1);
      // The restart failed: the button comes back now, the timer is gone.
      dropRecomecando(11);
      expect(isRecomecando(11)).toBe(false);
      expect(tiques.length).toBe(2);
      expect(limpo).toBe(1);
      // A silent ceiling: no new claude in time, the store drops and emits
      // by itself.
      noteRecomecando(21);
      folhasDeTeste.push(21);
      const agendado21 = agendado as (() => void) | undefined;
      expect(typeof agendado21).toBe("function");
      (agendado21 as () => void)();
      expect(isRecomecando(21)).toBe(false);
      expect(tiques.length).toBe(4);
    } finally {
      ouvir();
    }
  });

  it("a live claude answering for the leaf ends the restart, and the store says so", () => {
    const tiques: number[] = [];
    const ouvir = subscribeRecomecando(() => tiques.push(recomecandoVersion()));
    try {
      noteRecomecando(11);
      expect(tiques.length).toBe(1);
      expect(
        dropRecomecandoVivos((leafId) => (leafId === 11 ? null : "x")),
      ).toBe(false);
      expect(tiques.length).toBe(1);
      expect(
        dropRecomecandoVivos((leafId) => (leafId === 11 ? UUID_A : null)),
      ).toBe(true);
      expect(isRecomecando(11)).toBe(false);
      expect(tiques.length).toBe(2);
    } finally {
      ouvir();
    }
  });

  it("the ceiling is a minute (L2)", () => {
    expect(RECOMECAR_TIMEOUT_MS).toBe(60_000);
  });

  it("the failure phrase is one leaf's alone: two tabs, two panels (M1)", () => {
    // The restart of tab A's leaf failed: the phrase is kept for its leaf.
    noteRecomecando(11);
    dropRecomecando(11, "Não começou: o terminal não abriu");
    expect(recomecarErroOf(11)).toBe("Não começou: o terminal não abriu");
    // Tab B's panel reads its own leaf: no other tab's failure on it.
    expect(recomecarErroOf(21)).toBeNull();
    // A new click on the same leaf clears it — and only it.
    noteRecomecando(11);
    expect(recomecarErroOf(11)).toBeNull();
    expect(recomecarErroOf(21)).toBeNull();
    // A failure on tab B now stands on B alone.
    noteRecomecando(21);
    dropRecomecando(21, "Não começou: o micah interno não respondeu");
    expect(recomecarErroOf(21)).toBe("Não começou: o micah interno não respondeu");
    expect(recomecarErroOf(11)).toBeNull();
    // The cure is whole: the conversation was born, the phrase goes.
    clearRecomecarErro(21);
    expect(recomecarErroOf(21)).toBeNull();
  });

  it("the phrase lands as an emission, and the same phrase again is silence", () => {
    const tiques: number[] = [];
    const ouvir = subscribeRecomecando(() => tiques.push(recomecandoVersion()));
    try {
      noteRecomecando(11);
      dropRecomecando(11, "frase");
      const comFrase = recomecandoVersion();
      expect(tiques.length).toBe(2);
      // Writing the very same phrase again is no emission.
      dropRecomecando(11, "frase");
      expect(recomecandoVersion()).toBe(comFrase);
      expect(tiques.length).toBe(2);
      // A new click clears the phrase as part of its own emission.
      noteRecomecando(11);
      expect(recomecarErroOf(11)).toBeNull();
      expect(recomecandoVersion()).toBe(comFrase + 1);
    } finally {
      ouvir();
    }
  });
});

// ---- 2f (C1): a marca do boot é re-sondada quando a conversa volta ----

describe("ressonarAncorasAusentes (2f, C1)", () => {
  const marcou = async (): Promise<void> => {
    answer([probe(UUID_A, { alive: false, config_dir: null, cwd: null })]);
    await prepareClaudeResumes([term(1, 11, UUID_A)], "/home/u", () => true);
    expect(missingAnchors().has(11)).toBe(true);
    invokeMock.mockClear();
  };

  it("o transcript voltou com o app aberto: a marca sai pela loja e a retomada é entregue, com as bandeiras do boot", async () => {
    await marcou();
    answer([probe(UUID_A)]);
    const entrar = vi.fn();
    registrarRessonarVivos(entrar);
    const versoes: number[] = [];
    const ouvir = subscribeMissingAnchors(() =>
      versoes.push(missingAnchorsVersion()),
    );
    try {
      await ressonarAncorasAusentes([{ leafId: 11, sessionId: UUID_A }]);
    } finally {
      ouvir();
    }
    expect(missingAnchors().has(11)).toBe(false);
    // A loja emite: o azulejo relê pelo useSyncExternalStore, sozinho.
    expect(versoes.length).toBe(1);
    expect(entrar).toHaveBeenCalledTimes(1);
    expect(entrar.mock.calls[0][0]).toEqual([
      { leafId: 11, sessionId: UUID_A, inTask: false, plainDefault: true },
    ]);
  });

  it("a mesma consulta do boot, uma vez, só pelos ids marcados", async () => {
    await marcou();
    answer([probe(UUID_A)]);
    registrarRessonarVivos(vi.fn());
    await ressonarAncorasAusentes([{ leafId: 11, sessionId: UUID_A }]);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock.mock.calls[0][0]).toBe("claude_sessions_probe");
    expect(invokeMock.mock.calls[0][1]).toEqual({ ids: [UUID_A] });
  });

  it("o gatilho repetido depois do vivo não pergunta nem entrega de novo", async () => {
    await marcou();
    answer([probe(UUID_A)]);
    const entrar = vi.fn();
    registrarRessonarVivos(entrar);
    await ressonarAncorasAusentes([{ leafId: 11, sessionId: UUID_A }]);
    expect(entrar).toHaveBeenCalledTimes(1);
    invokeMock.mockClear();
    entrar.mockClear();
    await ressonarAncorasAusentes([{ leafId: 11, sessionId: UUID_A }]);
    expect(invokeMock).not.toHaveBeenCalled();
    expect(entrar).not.toHaveBeenCalled();
  });

  it("dois gatilhos com a sonda a caminho perguntam uma vez e entregam uma vez", async () => {
    await marcou();
    let soltar!: (valor: unknown) => void;
    invokeMock.mockImplementation(
      () =>
        new Promise((resolver) => {
          soltar = resolver;
        }),
    );
    const entrar = vi.fn();
    registrarRessonarVivos(entrar);
    const primeira = ressonarAncorasAusentes([{ leafId: 11, sessionId: UUID_A }]);
    const segunda = ressonarAncorasAusentes([{ leafId: 11, sessionId: UUID_A }]);
    soltar({
      home_default_dir: HOME_DIR,
      app_config_dir: null,
      can_unset_env: true,
      unreadable_roots: 0,
      sessions: [probe(UUID_A)],
    });
    await Promise.all([primeira, segunda]);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(entrar).toHaveBeenCalledTimes(1);
  });

  it("sonda inconclusiva: a marca fica, nada é entregue — e um gatilho depois pode perguntar de novo", async () => {
    await marcou();
    const entrar = vi.fn();
    registrarRessonarVivos(entrar);
    // (a) morta com um banco ilegível: a resposta não é uma ausência;
    answer([probe(UUID_A, { alive: false, config_dir: null, cwd: null })], {
      unreadable_roots: 1,
    });
    await ressonarAncorasAusentes([{ leafId: 11, sessionId: UUID_A }]);
    expect(missingAnchors().has(11)).toBe(true);
    // (b) a sonda em si falhou: o mesmo silêncio;
    invokeMock.mockRejectedValue(new Error("fora"));
    await ressonarAncorasAusentes([{ leafId: 11, sessionId: UUID_A }]);
    expect(missingAnchors().has(11)).toBe(true);
    // (c) morta conclusiva: a marca era a verdade do boot, nada muda;
    answer([probe(UUID_A, { alive: false, config_dir: null, cwd: null })]);
    await ressonarAncorasAusentes([{ leafId: 11, sessionId: UUID_A }]);
    expect(missingAnchors().has(11)).toBe(true);
    expect(entrar).not.toHaveBeenCalled();
    // (d) e o gatilho de seguinte ainda pergunta de novo (a dúvida ficou).
    answer([probe(UUID_A)]);
    await ressonarAncorasAusentes([{ leafId: 11, sessionId: UUID_A }]);
    expect(missingAnchors().has(11)).toBe(false);
    expect(entrar).toHaveBeenCalledTimes(1);
  });

  it("a mão da pessoa apagando a marca com a sonda a caminho: a resposta não entrega nada", async () => {
    await marcou();
    let soltar!: (valor: unknown) => void;
    invokeMock.mockImplementation(
      () =>
        new Promise((resolver) => {
          soltar = resolver;
        }),
    );
    const entrar = vi.fn();
    registrarRessonarVivos(entrar);
    const sonda = ressonarAncorasAusentes([{ leafId: 11, sessionId: UUID_A }]);
    forgetMissingAnchor(11);
    soltar({
      home_default_dir: HOME_DIR,
      app_config_dir: null,
      can_unset_env: true,
      unreadable_roots: 0,
      sessions: [probe(UUID_A)],
    });
    await sonda;
    expect(entrar).not.toHaveBeenCalled();
  });
});

// ---- 2f (C2): banco ilegível em QUALQUER lote é inconclusivo ----

describe("o lote 65+ da sonda (2f, C2)", () => {
  const sessao = (n: number): string =>
    `b0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

  it("um banco ilegível no SEGUNDO lote deixa a resposta inteira em dúvida", async () => {
    const ids = Array.from({ length: 65 }, (_, i) => sessao(i));
    const tabs = ids.map((id, i) => term(300 + i, 400 + i, id));
    folhasDeTeste.push(...ids.map((_, i) => 400 + i));
    invokeMock.mockImplementation((_cmd, args) => {
      const { ids: pedidos } = args as { ids: string[] };
      const segundo = pedidos.length === 1;
      return Promise.resolve({
        home_default_dir: "/home/u/.claude",
        app_config_dir: null,
        can_unset_env: true,
        // A raiz ilegível é do segundo lote — era dela que o primeiro
        // lote não sabia, e o `alive: false` dele saía conclusivo.
        unreadable_roots: segundo ? 1 : 0,
        sessions: pedidos.map((id) =>
          segundo
            ? probe(id, { alive: false, config_dir: null, cwd: null })
            : probe(id),
        ),
      });
    });
    const out = await prepareClaudeResumes(tabs, "/home/u", () => true);
    expect(out).toBe(tabs);
    expect(invokeMock).toHaveBeenCalledTimes(2);
    // Nenhuma marca: o `alive: false` do segundo lote veio com um banco
    // ilegível, e a soma dos lotes é a resposta inteira.
    expect(missingAnchors().size).toBe(0);
  });
});
