import {
  clearClaudeResume,
  peekClaudeResume,
  queueClaudeResume,
} from "@/modules/terminal/lib/claudeResume";
import {
  respawnSession,
  warmLeafSession,
  whenSessionReady,
  writeToSession,
} from "@/modules/terminal/lib/useTerminalSession";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NAS_WAIT_MS } from "./esperarPastas";
import {
  missingAnchors,
  prepareClaudeResumes,
  resetMissingAnchors,
  ressonarAncorasAusentes,
} from "@/modules/spaces/lib/claudeResumeBoot";
import {
  abaAfterExit,
  abaBootQueue,
  abaBootSweep,
  abaRegistrarRessonancia,
  abaResumeWarm,
  abaRessonorVivos,
  resetAbaAutoresumeForTests,
  setTabsAgoraForTests,
} from "./useAbaAutoresume";
import type { Tab } from "./useTabs";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/modules/terminal/lib/useTerminalSession", () => ({
  warmLeafSession: vi.fn().mockResolvedValue(true),
  whenSessionReady: vi.fn().mockResolvedValue(undefined),
  writeToSession: vi.fn(() => true),
  submitToLeaf: vi.fn(),
  respawnSession: vi.fn().mockResolvedValue(undefined),
}));

const invokeMock = vi.mocked(invoke);
const warmMock = vi.mocked(warmLeafSession);
const readyMock = vi.mocked(whenSessionReady);
const writeMock = vi.mocked(writeToSession);
const respawnMock = vi.mocked(respawnSession);

const KEY_A = "d9b4e1aa-7c2b-4f6e-9a5d-3f8c1e2b4a70";
const KEY_B = "94144000-8101-401c-808b-f7c2291aa747";
const SESSION = "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e42";
const OTHER = "016b7206-5274-47cd-b445-1dee5aa815f4";

let next = 200;
const term = (
  o: { cold?: boolean; aba?: string; blocks?: boolean; resume?: string } = {},
): Tab => {
  next++;
  return {
    id: next,
    kind: "terminal",
    spaceId: "s1",
    title: "t",
    paneTree: {
      kind: "leaf",
      id: next + 1,
      cwd: `/p${next}`,
      ...(o.aba && { aba: o.aba }),
      ...(o.resume && { resume: o.resume }),
    },
    activeLeafId: next + 1,
    ...(o.cold && { cold: true }),
    ...(o.blocks && { blocks: true }),
  } as Tab;
};
const leafOf = (tab: Tab) => (tab as { paneTree: { id: number } }).paneTree.id;

const settle = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  resetAbaAutoresumeForTests();
  invokeMock.mockReset();
  warmMock.mockClear();
  readyMock.mockClear();
  writeMock.mockClear();
  respawnMock.mockClear();
  warmMock.mockResolvedValue(true);
  readyMock.mockResolvedValue(undefined);
  writeMock.mockReturnValue(true);
});

afterEach(() => {
  for (const id of [201, 202, 203, 204, 205, 206, 207, 208, 209, 210, 211, 212])
    clearClaudeResume(id);
  resetMissingAnchors();
});

describe("the boot sweep", () => {
  it("asks the status of every tab once, answers the live ones and resumes the cut turns one at a time", async () => {
    const live = term({ aba: KEY_A, resume: SESSION });
    const cut = term({ aba: KEY_B, cold: true, resume: OTHER });
    const idle = term({ aba: KEY_B, cold: true, resume: OTHER });
    const [l, c, i] = [live, cut, idle].map(leafOf);
    queueClaudeResume(l, SESSION);
    queueClaudeResume(c, OTHER, { inTask: true });
    queueClaudeResume(i, OTHER, { inTask: true });
    const free = {
      session: true,
      claude: false,
      cwd: "/p",
      claude_session: null,
    };
    const byKey: Record<string, unknown> = {
      [KEY_A]: { ...free, claude: true, claude_session: SESSION },
    };
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "pty_aba_status")
        return ((args as { keys: string[] }).keys ?? []).map(
          (k) => byKey[k] ?? free,
        );
      if (cmd === "pty_aba_answer") return "none";
      if (cmd === "pty_aba_resume")
        return { state: "ended:retomada e nudge digitado" };
      return null;
    });
    await abaBootSweep([live, cut, idle]);
    await abaBootQueue();
    await settle();
    const calls = invokeMock.mock.calls.map(([cmd, args]) => {
      const a = args as { key?: string; wait?: boolean; keys?: string[] };
      const parts = [String(cmd)];
      if (a.keys) parts.push(`${a.keys.length} keys`);
      if (a.key) parts.push(a.key);
      if (a.wait === true) parts.push("wait");
      return parts.join(":");
    });
    // One status call for both keys, then the live one answered, then the
    // folders checked, then the two cut turns: each reads its own gate and
    // waits for its own end.
    expect(calls).toEqual([
      "pty_aba_status:2 keys",
      `pty_aba_answer:${KEY_A}`,
      "fs_stat",
      "fs_stat",
      "pty_aba_status:1 keys",
      `pty_aba_resume:${KEY_B}:wait`,
      "pty_aba_status:1 keys",
      `pty_aba_resume:${KEY_B}:wait`,
    ]);
    // A cold tab is opened first so the client reaches the aba session.
    expect(warmMock).toHaveBeenCalledTimes(2);
    expect(peekClaudeResume(l)).toBeNull();
    expect(peekClaudeResume(c)).toBeNull();
  });

  it("a backend that answers nothing leaves the pane alone", async () => {
    const cut = term({ aba: KEY_A, cold: true, resume: OTHER });
    const c = leafOf(cut);
    queueClaudeResume(c, OTHER, { inTask: true });
    invokeMock.mockRejectedValue(new Error("no backend"));
    // No PTY either: the cold tab is not opened, so nothing is typed.
    warmMock.mockResolvedValue(false);
    await abaBootSweep([cut]);
    await abaBootQueue();
    await settle();
    // The folder question fails with the backend: the tab waits outside the
    // chain, its anchor intact for the next boot. The second ask is the
    // watcher's first probe.
    expect(invokeMock.mock.calls.map(([cmd]) => cmd)).toEqual([
      "pty_aba_status",
      "fs_stat",
      "fs_stat",
    ]);
    expect(readyMock).not.toHaveBeenCalled();
    expect(peekClaudeResume(c)?.sessionId).toBe(OTHER);
  });
});

describe("the boot queue with every cold anchor", () => {
  const cwdOf = (tab: Tab): string =>
    (tab as { paneTree: { cwd: string } }).paneTree.cwd;
  const resumedKeys = () =>
    invokeMock.mock.calls
      .filter(([cmd]) => cmd === "pty_aba_resume")
      .map(([, args]) => (args as { key: string }).key);

  it("a cold tab whose conversation is finished joins the boot queue", async () => {
    const done = term({ aba: KEY_A, cold: true, resume: OTHER });
    const d = leafOf(done);
    queueClaudeResume(d, OTHER);
    invokeMock.mockResolvedValue([
      { session: false, claude: false, cwd: null, claude_session: null },
    ]);
    await abaBootSweep([done]);
    await abaBootQueue();
    await settle();
    expect(invokeMock.mock.calls.map(([cmd]) => cmd)).toEqual([
      "pty_aba_status",
      "fs_stat",
      "pty_aba_status",
      "pty_aba_resume",
    ]);
    expect(invokeMock.mock.calls[3]?.[1]).toEqual({
      key: KEY_A,
      session: OTHER,
      wait: true,
    });
    expect(warmMock).toHaveBeenCalledTimes(1);
  });

  it("a finished tab whose tmux session is alive with its Claude is refused at its own gate and never typed", async () => {
    const done = term({ aba: KEY_A, cold: true, resume: OTHER });
    const vivo = term({ aba: KEY_B, resume: SESSION });
    queueClaudeResume(leafOf(done), OTHER);
    queueClaudeResume(leafOf(vivo), SESSION, { inTask: true });
    invokeMock.mockImplementation(async (_cmd, args) => {
      const keys = (args as { keys?: string[] }).keys ?? [];
      if (keys.length === 1 && keys[0] === KEY_A)
        return [{ session: true, claude: true, claude_session: null }];
      return [
        { session: true, claude: false, claude_session: null },
        { session: true, claude: true, claude_session: null },
      ];
    });
    await abaBootSweep([done, vivo]);
    await abaBootQueue();
    await settle();
    expect(resumedKeys()).toEqual([]);
    // The finished tab reached its own gate: live session, hands off.
    const gate = invokeMock.mock.calls.filter(
      ([cmd, args]) =>
        cmd === "pty_aba_status" &&
        ((args as { keys?: string[] }).keys?.length ?? 0) === 1,
    );
    expect(gate.map(([, args]) => (args as { keys: string[] }).keys[0])).toEqual(
      [KEY_A],
    );
  });

  it("a tab already in flight is not handed over twice by a later sweep", async () => {
    const done = term({ aba: KEY_A, cold: true, resume: OTHER });
    queueClaudeResume(leafOf(done), OTHER);
    invokeMock.mockResolvedValue([
      { session: false, claude: false, cwd: null, claude_session: null },
    ]);
    await abaBootSweep([done]);
    await abaBootSweep([done]);
    await abaBootQueue();
    await settle();
    expect(resumedKeys()).toEqual([KEY_A]);
    expect(warmMock).toHaveBeenCalledTimes(1);
  });

  it("a ready folder resumes at once while a missing one waits outside the chain and stays cold past the deadline", async () => {
    const pronta = term({ aba: KEY_A, cold: true, resume: OTHER });
    const ausente = term({ aba: KEY_B, cold: true, resume: SESSION });
    const a = leafOf(ausente);
    const cwdAusente = cwdOf(ausente);
    queueClaudeResume(leafOf(pronta), OTHER, { inTask: true });
    queueClaudeResume(a, SESSION);
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "fs_stat")
        return (args as { path: string }).path === cwdAusente
          ? Promise.reject(new Error("sumiu"))
          : Promise.resolve({});
      if (cmd === "pty_aba_status")
        return [{ session: false, claude: false, claude_session: null }];
      return { state: "ended:retomada" };
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.useFakeTimers();
    try {
      await abaBootSweep([pronta, ausente]);
      await abaBootQueue();
      await vi.advanceTimersByTimeAsync(50);
      // The ready one never waited behind the missing mount.
      expect(resumedKeys()).toEqual([KEY_A]);
      expect(warmMock).toHaveBeenCalledTimes(1);
      expect(peekClaudeResume(a)?.sessionId).toBe(SESSION);
      await vi.advanceTimersByTimeAsync(181_000);
      // One line, no resume, anchor intact: the next boot or a click with
      // the folder present takes it from here.
      expect(resumedKeys()).toEqual([KEY_A]);
      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(String(logSpy.mock.calls[0])).toContain(cwdAusente);
      expect(peekClaudeResume(a)?.sessionId).toBe(SESSION);
    } finally {
      vi.useRealTimers();
      logSpy.mockRestore();
    }
  });

  it("a folder that shows up at 20 s sends its tab to the end of the same chain", async () => {
    const atrasada = term({ aba: KEY_A, cold: true, resume: OTHER });
    queueClaudeResume(leafOf(atrasada), OTHER);
    let apareceu = false;
    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "fs_stat")
        return apareceu
          ? Promise.resolve({})
          : Promise.reject(new Error("ausente"));
      if (cmd === "pty_aba_status")
        return [{ session: false, claude: false, claude_session: null }];
      return { state: "ended:retomada" };
    });
    vi.useFakeTimers();
    try {
      await abaBootSweep([atrasada]);
      expect(resumedKeys()).toEqual([]);
      await vi.advanceTimersByTimeAsync(19_500);
      expect(resumedKeys()).toEqual([]);
      apareceu = true;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(resumedKeys()).toEqual([KEY_A]);
      expect(warmMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("an invoke that never answers is asked once per folder for the whole boot", async () => {
    const ausente = term({ aba: KEY_A, cold: true, resume: OTHER });
    const folha = leafOf(ausente);
    const pasta = cwdOf(ausente);
    queueClaudeResume(folha, OTHER);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "fs_stat") return new Promise(() => {});
      if (cmd === "pty_aba_status")
        return [{ session: false, claude: false, claude_session: null }];
      return { state: "ended:retomada" };
    });
    vi.useFakeTimers();
    try {
      const sweep = abaBootSweep([ausente]);
      await vi.advanceTimersByTimeAsync(2_500);
      await sweep;
      const perguntas = () =>
        invokeMock.mock.calls.filter(([c]) => c === "fs_stat").length;
      // The classification's call is still hung when the watcher starts: it
      // joins it instead of opening a second one.
      expect(perguntas()).toBe(1);
      await vi.advanceTimersByTimeAsync(NAS_WAIT_MS + 1_000);
      // Still one invoke for the boot; the ceiling freed only the waiter,
      // never re-issued the question.
      expect(perguntas()).toBe(1);
      expect(resumedKeys()).toEqual([]);
      expect(peekClaudeResume(folha)?.sessionId).toBe(OTHER);
      expect(logSpy).toHaveBeenCalledTimes(1);
      expect(String(logSpy.mock.calls[0])).toContain(pasta);
    } finally {
      vi.useRealTimers();
      logSpy.mockRestore();
    }
  });

  it("a folder shared by several tabs is asked about once at classification", async () => {
    const um = term({ aba: KEY_A, cold: true, resume: OTHER });
    const dois = term({ aba: KEY_B, cold: true, resume: SESSION });
    ((um as unknown as { paneTree: { cwd: string } }).paneTree).cwd =
      "/compartilhada";
    ((dois as unknown as { paneTree: { cwd: string } }).paneTree).cwd =
      "/compartilhada";
    queueClaudeResume(leafOf(um), OTHER, { inTask: true });
    queueClaudeResume(leafOf(dois), SESSION, { inTask: true });
    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "fs_stat") return Promise.resolve({});
      if (cmd === "pty_aba_status")
        return [{ session: false, claude: false, claude_session: null }];
      return { state: "ended:retomada" };
    });
    await abaBootSweep([um, dois]);
    await abaBootQueue();
    await settle();
    expect(
      invokeMock.mock.calls.filter(([c]) => c === "fs_stat"),
    ).toHaveLength(1);
    // And both tabs still resume, each with its own key.
    expect(resumedKeys()).toEqual([KEY_A, KEY_B]);
  });

  it("ready tabs keep the saved order even when their folders answer out of turn", async () => {
    const primeira = term({ aba: KEY_A, cold: true, resume: OTHER });
    const segunda = term({ aba: KEY_B, cold: true, resume: SESSION });
    const pastaLenta = cwdOf(primeira);
    queueClaudeResume(leafOf(primeira), OTHER, { inTask: true });
    queueClaudeResume(leafOf(segunda), SESSION, { inTask: true });
    invokeMock.mockImplementation(async (cmd, args) => {
      if (cmd === "fs_stat") {
        const path = (args as { path: string }).path;
        if (path === pastaLenta)
          return new Promise((r) => setTimeout(() => r({}), 30));
        return Promise.resolve({});
      }
      if (cmd === "pty_aba_status")
        return [{ session: false, claude: false, claude_session: null }];
      return { state: "ended:retomada" };
    });
    await abaBootSweep([primeira, segunda]);
    await abaBootQueue();
    await settle();
    // Both cut turns: the saved order decides, not the folder that answered
    // first.
    expect(resumedKeys()).toEqual([KEY_A, KEY_B]);
  });

  it("a tab closed while its folder is missing is never resumed by the watcher's enqueue", async () => {
    const fechada = term({ aba: KEY_A, cold: true, resume: OTHER });
    const viva = term({ aba: KEY_B, cold: true, resume: SESSION });
    const folhaFechada = leafOf(fechada);
    queueClaudeResume(folhaFechada, OTHER);
    queueClaudeResume(leafOf(viva), SESSION);
    let apareceu = false;
    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "fs_stat")
        return apareceu
          ? Promise.resolve({})
          : Promise.reject(new Error("sumiu"));
      if (cmd === "pty_aba_status")
        return [{ session: false, claude: false, claude_session: null }];
      return { state: "ended:retomada" };
    });
    vi.useFakeTimers();
    try {
      await abaBootSweep([fechada, viva]);
      expect(resumedKeys()).toEqual([]);
      // The person closes the first tab: the next render's sweep no longer
      // sees it, but its pending resume stays queued (the anchor outlives).
      await abaBootSweep([viva]);
      apareceu = true;
      await vi.advanceTimersByTimeAsync(6_500);
      expect(resumedKeys()).toEqual([KEY_B]);
      expect(warmMock).toHaveBeenCalledTimes(1);
      // Nothing reached the closed tab's conversation.
      expect(peekClaudeResume(folhaFechada)?.sessionId).toBe(OTHER);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a conversation switched while its folder is missing is not resumed either", async () => {
    const tab = term({ aba: KEY_A, cold: true, resume: SESSION });
    const folha = leafOf(tab);
    queueClaudeResume(folha, SESSION);
    let apareceu = false;
    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "fs_stat")
        return apareceu
          ? Promise.resolve({})
          : Promise.reject(new Error("sumiu"));
      if (cmd === "pty_aba_status")
        return [{ session: false, claude: false, claude_session: null }];
      return { state: "ended:retomada" };
    });
    vi.useFakeTimers();
    try {
      await abaBootSweep([tab]);
      expect(resumedKeys()).toEqual([]);
      // The conversation the leaf anchors changed (an owner claim moved the
      // session to another tab): the pending no longer matches the anchor.
      const arvore = (
        tab as unknown as { paneTree: Record<string, unknown> }
      ).paneTree;
      const trocada = {
        ...tab,
        paneTree: { ...arvore, resume: OTHER },
      } as unknown as Tab;
      await abaBootSweep([trocada]);
      apareceu = true;
      await vi.advanceTimersByTimeAsync(6_500);
      expect(resumedKeys()).toEqual([]);
      expect(warmMock).not.toHaveBeenCalled();
      expect(peekClaudeResume(folha)?.sessionId).toBe(SESSION);
    } finally {
      vi.useRealTimers();
    }
  });

  it("after the deadline a click on the cold tab gives the conversation back", async () => {
    const fria = term({ aba: KEY_A, cold: true, resume: OTHER });
    queueClaudeResume(leafOf(fria), OTHER);
    let apareceu = false;
    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "fs_stat")
        return apareceu
          ? Promise.resolve({})
          : Promise.reject(new Error("ausente"));
      if (cmd === "pty_aba_status")
        return [{ session: false, claude: false, claude_session: null }];
      return { state: "ended:retomada" };
    });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.useFakeTimers();
    try {
      await abaBootSweep([fria]);
      await vi.advanceTimersByTimeAsync(NAS_WAIT_MS + 1_000);
      expect(resumedKeys()).toEqual([]);
      expect(logSpy).toHaveBeenCalledTimes(1);
      const perguntasAteAqui =
        invokeMock.mock.calls.filter(([c]) => c === "fs_stat").length;
      // The click: the tab is warm now (the pane opened on activation), the
      // next sweep follows the tabs and the warm hand-over resumes — with
      // the folder present by now, and without asking it again.
      apareceu = true;
      const clicada = { ...fria } as Tab;
      delete (clicada as { cold?: boolean }).cold;
      await abaBootSweep([clicada]);
      abaResumeWarm([clicada]);
      await vi.advanceTimersByTimeAsync(50);
      expect(resumedKeys()).toEqual([KEY_A]);
      expect(warmMock).not.toHaveBeenCalled();
      expect(
        invokeMock.mock.calls.filter(([c]) => c === "fs_stat").length,
      ).toBe(perguntasAteAqui);
    } finally {
      vi.useRealTimers();
      logSpy.mockRestore();
    }
  });
});

// ---- 1c: o teto por elo da fila do boot ----

describe("o teto por elo da fila do boot (1c)", () => {
  const KEY_C = "b7e5c9a1-4d82-4f3b-a6e0-9c1d3f5a7b29";
  const fria = (key: string, resume: string) =>
    term({ aba: key, cold: true, resume });
  const resumedKeys = () =>
    invokeMock.mock.calls
      .filter(([cmd]) => cmd === "pty_aba_resume")
      .map(([, args]) => (args as { key: string }).key);
  const fundo = (pastor: (cmd: string) => unknown = () => null): void => {
    invokeMock.mockImplementation(async (cmd) => {
      if (cmd === "pty_aba_status")
        return [{ session: false, claude: false, claude_session: null }];
      if (cmd === "fs_stat") return {};
      return pastor(String(cmd));
    });
  };
  const pastorPreso = (): Promise<never> => new Promise(() => {});

  it("a primeira presa solta a segunda em até 12 s, e o pastor segue sozinho", async () => {
    const a = fria(KEY_A, OTHER);
    const b = fria(KEY_B, SESSION);
    queueClaudeResume(leafOf(a), OTHER);
    queueClaudeResume(leafOf(b), SESSION);
    fundo((cmd) => (cmd === "pty_aba_resume" ? pastorPreso() : null));
    vi.useFakeTimers();
    try {
      await abaBootSweep([a, b]);
      const fila = abaBootQueue();
      await vi.advanceTimersByTimeAsync(1);
      expect(resumedKeys()).toEqual([KEY_A]);
      await vi.advanceTimersByTimeAsync(11_000);
      // Antes do teto ninguém se move: a segunda espera a vez.
      expect(resumedKeys()).toEqual([KEY_A]);
      await vi.advanceTimersByTimeAsync(1_000);
      // 12 s: a segunda é digitada; o pastor da primeira segue no backend.
      expect(resumedKeys()).toEqual([KEY_A, KEY_B]);
      expect(warmMock).toHaveBeenCalledTimes(2);
      // A fila inteira resolve com os dois elos soltos pelo teto.
      await vi.advanceTimersByTimeAsync(12_500);
      await fila;
    } finally {
      vi.useRealTimers();
    }
  });

  it("três presas em sequência: cada uma entra quando o teto da anterior vence", async () => {
    const a = fria(KEY_A, OTHER);
    const b = fria(KEY_B, SESSION);
    const c = fria(KEY_C, OTHER);
    queueClaudeResume(leafOf(a), OTHER);
    queueClaudeResume(leafOf(b), SESSION);
    queueClaudeResume(leafOf(c), OTHER);
    fundo((cmd) => (cmd === "pty_aba_resume" ? pastorPreso() : null));
    vi.useFakeTimers();
    try {
      await abaBootSweep([a, b, c]);
      const fila = abaBootQueue();
      await vi.advanceTimersByTimeAsync(12_000);
      expect(resumedKeys()).toEqual([KEY_A, KEY_B]);
      await vi.advanceTimersByTimeAsync(12_000);
      expect(resumedKeys()).toEqual([KEY_A, KEY_B, KEY_C]);
      expect(warmMock).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(12_500);
      await fila;
    } finally {
      vi.useRealTimers();
    }
  });

  it("no caso normal segue serial, uma por vez, na ordem salva", async () => {
    const a = fria(KEY_A, OTHER);
    const b = fria(KEY_B, SESSION);
    const c = fria(KEY_C, OTHER);
    queueClaudeResume(leafOf(a), OTHER);
    queueClaudeResume(leafOf(b), SESSION);
    queueClaudeResume(leafOf(c), OTHER);
    fundo(() => ({ state: "ended:retomada" }));
    await abaBootSweep([a, b, c]);
    await abaBootQueue();
    await settle();
    expect(resumedKeys()).toEqual([KEY_A, KEY_B, KEY_C]);
    expect(warmMock).toHaveBeenCalledTimes(3);
  });

  it("um elo que rejeita não para a fila", async () => {
    const plano = term({ cold: true, blocks: true, resume: SESSION });
    const seguinte = fria(KEY_A, OTHER);
    queueClaudeResume(leafOf(plano), SESSION, {
      inTask: true,
      plainDefault: true,
    });
    queueClaudeResume(leafOf(seguinte), OTHER);
    readyMock.mockRejectedValue(new Error("shell morreu"));
    fundo(() => ({ state: "ended:retomada" }));
    await abaBootSweep([plano, seguinte]);
    await abaBootQueue();
    await settle();
    // A fila segue: o elo seguinte é digitado, e a fila não rejeita.
    expect(resumedKeys()).toEqual([KEY_A]);
    expect(warmMock).toHaveBeenCalledTimes(1);
  });

  it("a aba fechada enquanto espera a vez não ganha painel nem tecla", async () => {
    const presa = fria(KEY_A, OTHER);
    const daVez = fria(KEY_B, SESSION);
    queueClaudeResume(leafOf(presa), OTHER);
    queueClaudeResume(leafOf(daVez), SESSION);
    // O pastor da primeira acaba no WATCH do backend (120 s).
    fundo((cmd) =>
      cmd === "pty_aba_resume"
        ? new Promise((r) => setTimeout(() => r({ state: "ended" }), 120_000))
        : null,
    );
    vi.useFakeTimers();
    try {
      await abaBootSweep([presa, daVez]);
      await vi.advanceTimersByTimeAsync(1);
      // A pessoa fecha a segunda aba: o render seguinte já não a vê.
      await abaBootSweep([presa]);
      await vi.advanceTimersByTimeAsync(12_500);
      expect(resumedKeys()).toEqual([KEY_A]);
      // E quando o pastor da primeira enfim acaba, a fechada continua
      // sem painel e sem tecla — nem duplicada, nem fantasma.
      await vi.advanceTimersByTimeAsync(121_000);
      expect(resumedKeys()).toEqual([KEY_A]);
      expect(warmMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("nunca duas retomadas da mesma aba, nem com o teto já solto", async () => {
    const unica = fria(KEY_A, OTHER);
    queueClaudeResume(leafOf(unica), OTHER);
    fundo((cmd) => (cmd === "pty_aba_resume" ? pastorPreso() : null));
    vi.useFakeTimers();
    try {
      await abaBootSweep([unica]);
      await vi.advanceTimersByTimeAsync(12_500);
      await abaBootSweep([unica]);
      await vi.advanceTimersByTimeAsync(12_500);
      expect(resumedKeys()).toEqual([KEY_A]);
      expect(warmMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("o relógio do elo sai quando ele termina antes: nada pendurado", async () => {
    const unica = fria(KEY_A, OTHER);
    queueClaudeResume(leafOf(unica), OTHER);
    fundo(() => ({ state: "ended:retomada" }));
    vi.useFakeTimers();
    try {
      const base = vi.getTimerCount();
      await abaBootSweep([unica]);
      await abaBootQueue();
      // O elo acabou cedo; passados os prazos alheios (portão, pasta),
      // não sobra timer de elo nenhum.
      await vi.advanceTimersByTimeAsync(12_500);
      expect(vi.getTimerCount()).toBe(base);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the resume of a warm tab", () => {
  it("a session alive with its Claude gets no keystroke and loses its pending replay", async () => {
    const tab = term({ aba: KEY_A, resume: SESSION });
    const leaf = leafOf(tab);
    queueClaudeResume(leaf, SESSION, { inTask: true });
    invokeMock.mockResolvedValue([{ session: true, claude: true }]);
    abaResumeWarm([tab]);
    await settle();
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(peekClaudeResume(leaf)).toBeNull();
  });

  it("no answer in time: hands off, the anchor stays for the next run", async () => {
    const tab = term({ aba: KEY_A, resume: SESSION });
    const leaf = leafOf(tab);
    queueClaudeResume(leaf, SESSION);
    vi.useFakeTimers();
    try {
      invokeMock.mockImplementation(
        () =>
          new Promise((_r, reject) =>
            setTimeout(() => reject(new Error("late")), 6000),
          ),
      );
      abaResumeWarm([tab]);
      // The gate gives up after 4 s without an answer.
      await vi.advanceTimersByTimeAsync(4500);
    } finally {
      vi.useRealTimers();
    }
    expect(invokeMock.mock.calls.map(([cmd]) => cmd)).toEqual([
      "pty_aba_status",
    ]);
    expect(peekClaudeResume(leaf)?.sessionId).toBe(SESSION);
  });

  it("a free pane is handed to the backend, once, and never typed into by the frontend", async () => {
    const tab = term({ aba: KEY_A, resume: SESSION });
    const leaf = leafOf(tab);
    queueClaudeResume(leaf, SESSION, { inTask: true, plainDefault: true });
    invokeMock.mockResolvedValue([{ session: true, claude: false }]);
    abaResumeWarm([tab]);
    abaResumeWarm([tab]);
    await settle();
    expect(invokeMock.mock.calls.map(([cmd]) => cmd)).toEqual([
      "pty_aba_status",
      "pty_aba_resume",
    ]);
    const [cmd, args] = invokeMock.mock.calls[1];
    expect(cmd).toBe("pty_aba_resume");
    expect(args).toEqual({ key: KEY_A, session: SESSION, wait: false });
    expect(writeMock).not.toHaveBeenCalled();
    expect(warmMock).not.toHaveBeenCalled();
    // Not held back by the shell's own "ready" signal, which never crosses tmux.
    expect(readyMock).not.toHaveBeenCalled();
  });

  it("a tab with no tmux takes the plain replay only for the default bank", async () => {
    const here = term({ blocks: true, resume: SESSION });
    const elsewhere = term({ resume: OTHER });
    const h = leafOf(here);
    const e = leafOf(elsewhere);
    queueClaudeResume(h, SESSION, { plainDefault: true });
    queueClaudeResume(e, OTHER, { plainDefault: false });
    abaResumeWarm([here, elsewhere]);
    await settle();
    expect(invokeMock).not.toHaveBeenCalled();
    expect(writeMock).not.toHaveBeenCalled();
  });
});

// ---- 2f (C1): a retomada que entra pela resposta viva do re-sondar ----

describe("a porta do re-sondar (2f, C1)", () => {
  const vivoDe = (tab: Tab, inTask = false, plainDefault = false) => ({
    leafId: leafOf(tab),
    sessionId: SESSION,
    inTask,
    plainDefault,
  });

  it("folha quente ainda ancorada: pendência na fila e retomada pelo caminho de sempre, uma vez só", async () => {
    const tab = term({ aba: KEY_A, resume: SESSION });
    const folha = leafOf(tab);
    setTabsAgoraForTests([tab]);
    invokeMock.mockResolvedValue([{ session: true, claude: false }]);
    abaRessonorVivos([vivoDe(tab)]);
    abaRessonorVivos([vivoDe(tab)]);
    await settle();
    // O varrido pergunta a chave, o portão lê o seu, e a retomada é uma:
    // a segunda resposta achou a folha já entregue por esta porta.
    expect(
      invokeMock.mock.calls.map(([cmd]) => cmd),
    ).toEqual(["pty_aba_status", "pty_aba_status", "pty_aba_resume"]);
    expect(invokeMock.mock.calls[2]?.[1]).toEqual({
      key: KEY_A,
      session: SESSION,
      wait: false,
    });
    expect(peekClaudeResume(folha)).toBeNull();
  });

  it("a aba fechada durante a sonda: nada na fila, nada digitado", async () => {
    setTabsAgoraForTests([]);
    abaRessonorVivos([
      { leafId: 9001, sessionId: SESSION, inTask: false, plainDefault: true },
    ]);
    await settle();
    expect(invokeMock).not.toHaveBeenCalled();
    expect(peekClaudeResume(9001)).toBeNull();
  });

  it("a âncora mudou durante a sonda: a folha não é retomada com a sessão velha", async () => {
    const tab = term({ aba: KEY_A, resume: OTHER });
    setTabsAgoraForTests([tab]);
    abaRessonorVivos([vivoDe(tab)]);
    await settle();
    expect(invokeMock).not.toHaveBeenCalled();
    expect(peekClaudeResume(leafOf(tab))).toBeNull();
  });

  it("a sessão viva com claude no portão: nenhum toque, a pendência sai", async () => {
    const tab = term({ aba: KEY_A, resume: SESSION });
    setTabsAgoraForTests([tab]);
    invokeMock.mockResolvedValue([{ session: true, claude: true }]);
    abaRessonorVivos([vivoDe(tab)]);
    await settle();
    expect(
      invokeMock.mock.calls.filter(([cmd]) => cmd === "pty_aba_resume"),
    ).toHaveLength(0);
    expect(peekClaudeResume(leafOf(tab))).toBeNull();
  });

  it("a folha fria entra na corrente do boot pelo caminho de sempre", async () => {
    const fria = term({ aba: KEY_A, cold: true, resume: SESSION });
    setTabsAgoraForTests([fria]);
    invokeMock.mockResolvedValue([
      { session: false, claude: false, cwd: null, claude_session: null },
    ]);
    abaRessonorVivos([vivoDe(fria)]);
    await abaBootQueue();
    await settle();
    expect(invokeMock.mock.calls.filter(([c]) => c === "pty_aba_resume")).toEqual([
      ["pty_aba_resume", { key: KEY_A, session: SESSION, wait: true }],
    ]);
    expect(warmMock).toHaveBeenCalledTimes(1);
  });
});

// ---- 2f (C1): a corrente inteira, do re-sondar do painel à retomada ----

describe("re-sondar a retomada, ponta a ponta (2f, C1)", () => {
  it("o transcript voltou: a marca sai e a retomada entra pela porta registrada", async () => {
    abaRegistrarRessonancia();
    const tab = term({ aba: KEY_A, resume: SESSION });
    const folha = leafOf(tab);
    setTabsAgoraForTests([tab]);
    // O boot marca perdida; a sonda do painel lê viva (o transcript voltou).
    let voltou = false;
    invokeMock.mockImplementation((cmd, args) => {
      const { ids } = (args ?? {}) as { ids?: string[] };
      if (cmd === "claude_sessions_probe")
        return Promise.resolve({
          home_default_dir: "/home/u/.claude",
          app_config_dir: null,
          can_unset_env: true,
          unreadable_roots: 0,
          sessions: (ids ?? []).map((id) =>
            voltou
              ? {
                  session_id: id,
                  alive: true,
                  config_dir: "/home/u/.claude",
                  cwd: "/p",
                  end: "finished",
                  permission_mode: null,
                }
              : {
                  session_id: id,
                  alive: false,
                  config_dir: null,
                  cwd: null,
                  end: "unknown",
                  permission_mode: null,
                },
          ),
        });
      if (cmd === "pty_aba_status")
        return Promise.resolve([
          { session: true, claude: false, claude_session: null },
        ]);
      return Promise.resolve({ state: "ended:retomada" });
    });
    await prepareClaudeResumes([tab], "/home/u", () => true);
    expect(missingAnchors().has(folha)).toBe(true);
    // O painel re-sonda com a conversa de volta: a porta já está
    // registrada, e a resposta viva entra por ela.
    voltou = true;
    await ressonarAncorasAusentes([{ leafId: folha, sessionId: SESSION }]);
    await settle();
    expect(missingAnchors().has(folha)).toBe(false);
    expect(
      invokeMock.mock.calls.filter(([cmd]) => cmd === "pty_aba_resume"),
    ).toHaveLength(1);
    expect(peekClaudeResume(folha)).toBeNull();
  });

  it("a aba fechada durante a sonda: a resposta viva não retoma fantasma nenhum", async () => {
    abaRegistrarRessonancia();
    const tab = term({ aba: KEY_A, resume: SESSION });
    const folha = leafOf(tab);
    setTabsAgoraForTests([tab]);
    // O boot lê perdida; a sonda do painel, depois, lê viva (o transcript
    // voltou) — mas a folha já não existe quando a resposta chega.
    let voltou = false;
    invokeMock.mockImplementation((cmd, args) => {
      const { ids } = (args ?? {}) as { ids?: string[] };
      if (cmd === "claude_sessions_probe")
        return Promise.resolve({
          home_default_dir: "/home/u/.claude",
          app_config_dir: null,
          can_unset_env: true,
          unreadable_roots: 0,
          sessions: (ids ?? []).map((id) =>
            voltou
              ? {
                  session_id: id,
                  alive: true,
                  config_dir: "/home/u/.claude",
                  cwd: "/p",
                  end: "finished",
                  permission_mode: null,
                }
              : {
                  session_id: id,
                  alive: false,
                  config_dir: null,
                  cwd: null,
                  end: "unknown",
                  permission_mode: null,
                },
          ),
        });
      if (cmd === "pty_aba_status")
        return Promise.resolve([
          { session: true, claude: false, claude_session: null },
        ]);
      return Promise.resolve({ state: "ended:retomada" });
    });
    await prepareClaudeResumes([tab], "/home/u", () => true);
    expect(missingAnchors().has(folha)).toBe(true);
    // A aba fecha; a sonda do painel volta viva DEPOIS.
    setTabsAgoraForTests([]);
    voltou = true;
    await ressonarAncorasAusentes([{ leafId: folha, sessionId: SESSION }]);
    await settle();
    expect(missingAnchors().has(folha)).toBe(false);
    expect(
      invokeMock.mock.calls.filter(([cmd]) => cmd === "pty_aba_resume"),
    ).toHaveLength(0);
  });
});

describe("the sweep follows the tabs", () => {
  it("asks about the tabs of a boot when they arrive, and each key only once", async () => {
    const cut = term({ aba: KEY_A, cold: true, resume: OTHER });
    const c = leafOf(cut);
    queueClaudeResume(c, OTHER, { inTask: true });
    invokeMock.mockResolvedValue([
      { session: false, claude: false, cwd: null, claude_session: null },
    ]);
    // First render: no tab restored yet.
    await abaBootSweep([]);
    expect(invokeMock).not.toHaveBeenCalled();
    // The restored tabs arrive.
    await abaBootSweep([cut]);
    await abaBootQueue();
    await abaBootSweep([cut]);
    await settle();
    const statusCalls = invokeMock.mock.calls.filter(
      ([cmd]) => cmd === "pty_aba_status",
    );
    // Once for the sweep; the other is the resume reading its own gate.
    expect(statusCalls).toHaveLength(2);
    expect(invokeMock.mock.calls.map(([cmd]) => cmd)).toEqual([
      "pty_aba_status",
      "fs_stat",
      "pty_aba_status",
      "pty_aba_resume",
    ]);
    expect(warmMock).toHaveBeenCalledTimes(1);
  });
});

describe("the end of a tab's client", () => {
  it("a shell closed on purpose closes the pane, as it always did", async () => {
    const close = vi.fn();
    await abaAfterExit(1, KEY_A, SESSION, 0, close);
    await abaAfterExit(1, KEY_A, SESSION, 1, close);
    expect(close).toHaveBeenCalledTimes(2);
    expect(respawnMock).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("the server went down: the tab is opened again and its conversation resumed", async () => {
    const close = vi.fn();
    invokeMock.mockResolvedValue({ state: "ended:retomada e nudge digitado" });
    await abaAfterExit(1, KEY_A, SESSION, 250, close);
    expect(close).not.toHaveBeenCalled();
    expect(respawnMock).toHaveBeenCalledWith(1);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock.mock.calls[0]).toEqual([
      "pty_aba_resume",
      { key: KEY_A, session: SESSION, wait: true },
    ]);
  });

  it("only the client went away: the tab is reopened on the session that lives", async () => {
    const close = vi.fn();
    await abaAfterExit(1, KEY_A, null, 251, close);
    expect(close).not.toHaveBeenCalled();
    expect(respawnMock).toHaveBeenCalledWith(1);
    // No anchor to resume: nothing is typed.
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("a tab that comes back after the server went down can be handed over again", async () => {
    const cut = term({ aba: KEY_A, cold: true, resume: OTHER });
    const c = leafOf(cut);
    queueClaudeResume(c, OTHER, { inTask: true });
    invokeMock.mockResolvedValue([
      { session: false, claude: false, cwd: null, claude_session: null },
    ]);
    await abaBootSweep([cut]);
    await abaBootQueue();
    expect(respawnMock).not.toHaveBeenCalled();
    invokeMock.mockResolvedValue({ state: "ended:retomada, prompt pronto" });
    await abaAfterExit(c, KEY_A, OTHER, 250);
    expect(respawnMock).toHaveBeenCalledWith(c);
    expect(peekClaudeResume(c)).toBeNull();
  });
});
