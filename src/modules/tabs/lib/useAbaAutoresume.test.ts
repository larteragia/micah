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
import {
  abaAfterExit,
  abaBootQueue,
  abaBootSweep,
  abaResumeWarm,
  resetAbaAutoresumeForTests,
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
  o: { cold?: boolean; aba?: string; blocks?: boolean } = {},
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
});

describe("the boot sweep", () => {
  it("asks the status of every tab once, answers the live ones and resumes the cut turns one at a time", async () => {
    const live = term({ aba: KEY_A });
    const cut = term({ aba: KEY_B, cold: true });
    const idle = term({ aba: KEY_B, cold: true });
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
    // two cut turns: each reads its own gate and waits for its own end.
    expect(calls).toEqual([
      "pty_aba_status:2 keys",
      `pty_aba_answer:${KEY_A}`,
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
    const cut = term({ aba: KEY_A, cold: true });
    const c = leafOf(cut);
    queueClaudeResume(c, OTHER, { inTask: true });
    invokeMock.mockRejectedValue(new Error("no backend"));
    // No PTY either: the cold tab is not opened, so nothing is typed.
    warmMock.mockResolvedValue(false);
    await abaBootSweep([cut]);
    await abaBootQueue();
    await settle();
    expect(invokeMock.mock.calls.map(([cmd]) => cmd)).toEqual([
      "pty_aba_status",
      "pty_aba_status",
    ]);
    expect(readyMock).not.toHaveBeenCalled();
    expect(peekClaudeResume(c)).toBeNull();
  });
});

describe("the resume of a warm tab", () => {
  it("a session alive with its Claude gets no keystroke and loses its pending replay", async () => {
    const tab = term({ aba: KEY_A });
    const leaf = leafOf(tab);
    queueClaudeResume(leaf, SESSION, { inTask: true });
    invokeMock.mockResolvedValue([{ session: true, claude: true }]);
    abaResumeWarm([tab]);
    await settle();
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(peekClaudeResume(leaf)).toBeNull();
  });

  it("no answer in time: hands off, the anchor stays for the next run", async () => {
    const tab = term({ aba: KEY_A });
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
    const tab = term({ aba: KEY_A });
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
    const here = term({ blocks: true });
    const elsewhere = term({});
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

describe("the sweep follows the tabs", () => {
  it("asks about the tabs of a boot when they arrive, and each key only once", async () => {
    const cut = term({ aba: KEY_A, cold: true });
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
    const cut = term({ aba: KEY_A, cold: true });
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
