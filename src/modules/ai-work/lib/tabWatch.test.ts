import { create } from "zustand";
import { describe, expect, it, vi } from "vitest";
import { semaforo } from "@/modules/tabs/lib/semaforo";
import type { TabWork } from "@/modules/tabs/lib/tabGlow";
import type { Tab } from "@/modules/tabs/lib/useTabs";
import { cavaloReader } from "./cavaloReader";
import type { RecentSession } from "./useSessionScope";
import { defaultReader, type SubagentInfo } from "./useWorkFeed";
import type { ExecutorInfo } from "./workers";
import {
  TabWatch,
  WATCH_DIRECTORY_WINDOW_MS,
  WatchMount,
  watchedTabs,
  type WatchedTab,
} from "./tabWatch";

/**
 * The watch of the tabs the panel is not reading, driven by hand: a fake
 * reader, a fake clock and fake timers. It tells each tab what it read of
 * its session, the way the panel's feed tells the tab it shows.
 */
const SESS_A = "aaaaaaaa-1111-4222-8333-444444444444";
const SESS_B = "bbbbbbbb-1111-4222-8333-444444444444";
const SESS_C = "cccccccc-1111-4222-8333-444444444444";
const EXEC = "dddddddd-1111-4222-8333-444444444444";
const AGENT = "agent-0123456789abcdef01";
const MIN = 60_000;
const CHUNK = 256 * 1024;

let clock = Date.parse("2026-12-21T12:00:00.000Z");
const carimbo = (secondsAgo = 0) =>
  new Date(clock - secondsAgo * 1000).toISOString();
const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const ask = (text: string, ago = 0) =>
  line({
    type: "user",
    timestamp: carimbo(ago),
    message: { role: "user", content: text },
  });
const call = (id: string, name: string, input: unknown, ago = 0) =>
  line({
    type: "assistant",
    timestamp: carimbo(ago),
    message: {
      role: "assistant",
      model: "m",
      stop_reason: "tool_use",
      content: [{ type: "tool_use", id, name, input }],
    },
  });
const result = (id: string, extra: Record<string, unknown> = {}, ago = 0) =>
  line({
    type: "user",
    timestamp: carimbo(ago),
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content: "ok" }],
    },
    ...extra,
  });
const over = (ago = 0) =>
  line({
    type: "assistant",
    timestamp: carimbo(ago),
    message: {
      role: "assistant",
      model: "m",
      stop_reason: "end_turn",
      content: [{ type: "text", text: "pronto" }],
    },
  });
const launch = (id: string, agent: string) =>
  `${ask("revise o plano em segundo plano")}${call(id, "Agent", {
    description: "Revisa o plano",
    prompt: "revise o plano",
    run_in_background: true,
  })}${result(id, { toolUseResult: { agentId: agent, status: "async_launched" } })}${over()}`;

const WAITING = `${ask("roda a suite do Card 1")}${call("t1", "Read", { file_path: "/p/a.ts" })}`;
const QUIET = `${WAITING}${result("t1")}${over()}`;
/** A session at rest: everything it wrote goes back ten minutes. */
const REST = `${ask("roda a suite do Card 1", 600)}${call("t1", "Read", { file_path: "/p/a.ts" }, 600)}${result("t1", {}, 600)}${over(600)}`;

/**
 * The state a reading tells, matched on its own: what changed in the scene.
 * (The sessão and the pedido the semaforo reads come with it; the pedido is
 * asserted in whole where a test below leans on it.)
 */
const estado = (
  state: "live" | "open" | "quiet",
  over: Record<string, unknown> = {},
): Record<string, unknown> => expect.objectContaining({ state, ...over });

type File = { data: string; mtime_ms?: number; at?: number };

function fakeReader(
  files: Map<string, File>,
  listed: () => SubagentInfo[] = () => [],
  executors: () => ExecutorInfo[] = () => [],
) {
  const calls = {
    tail: [] as Array<[string, number | null, string | null]>,
    lists: 0,
    executors: 0,
    failNext: false,
    /** While set, every read waits for it: a host slow to answer. */
    gate: null as Promise<void> | null,
  };
  const reader = {
    tail: async (
      sessionId: string,
      offset: number | null,
      agent: string | null,
    ) => {
      calls.tail.push([sessionId, offset, agent]);
      if (calls.gate !== null) await calls.gate;
      if (calls.failNext) {
        calls.failNext = false;
        throw new Error("host fora");
      }
      const file = files.get(`${sessionId}/${agent ?? "main"}`);
      if (file === undefined)
        return {
          found: false,
          data: "",
          next_offset: 0,
          has_more: false,
          clipped: false,
          total: 0,
        };
      const total = file.data.length;
      const start =
        file.at ??
        (offset === null
          ? Math.max(0, total - CHUNK)
          : Math.min(offset, total));
      const end = Math.min(start + CHUNK, total);
      const data = file.data.slice(start, end);
      return {
        found: true,
        data,
        next_offset: end,
        has_more: end < total,
        clipped: start > 0,
        total,
        mtime_ms: file.mtime_ms,
      };
    },
    subagents: async () => {
      calls.lists++;
      return listed();
    },
    executors: async () => {
      calls.executors++;
      return executors();
    },
    taskOutput: async () => null,
  };
  return { reader, calls };
}

function fakeTimers() {
  const intervals: Array<() => void> = [];
  const timeouts: Array<() => void> = [];
  return {
    timers: {
      setInterval: ((fn: () => void) => {
        intervals.push(fn);
        return intervals.length;
      }) as unknown as Window["setInterval"],
      clearInterval: ((id: number) => {
        intervals[id - 1] = () => {};
      }) as unknown as Window["clearInterval"],
      setTimeout: ((fn: () => void) => {
        timeouts.push(fn);
        return timeouts.length;
      }) as unknown as Window["setTimeout"],
      clearTimeout: ((id: number) => {
        timeouts[id - 1] = () => {};
      }) as unknown as Window["clearTimeout"],
    },
    timeouts,
  };
}

type State = {
  phases: Record<number, "working" | "attention" | "idle">;
  agents: Record<number, string>;
};

function arena(
  files: Map<string, File>,
  extra: {
    listed?: () => SubagentInfo[];
    executors?: () => ExecutorInfo[];
    process?: (leafId: number) => Promise<{
      pid: number;
      session: string | null;
      config_dir: string | null;
      started_ms: number;
    } | null>;
    written?: (cwd: string, live: unknown) => Promise<string | null>;
    recent?: (cwd: string) => Promise<RecentSession[]>;
    /** The leaves' live pty registry, as the moment of the signal reads it. */
    ptys?: (tabId: number) => readonly number[];
  } = {},
) {
  clock = Date.parse("2026-12-21T12:00:00.000Z");
  const { reader, calls } = fakeReader(files, extra.listed, extra.executors);
  const { timers, timeouts } = fakeTimers();
  const activity = create<State>(() => ({ phases: {}, agents: {} }));
  const told: Array<[number, TabWork | null]> = [];
  const watch = new TabWatch({
    reader,
    now: () => clock,
    timers,
    activity,
    process: extra.process ?? (async () => null),
    written: extra.written ?? (async () => null),
    recent: extra.recent ?? (async () => []),
    ...(extra.ptys && { ptys: extra.ptys }),
    setWork: (tabId, work) => told.push([tabId, work]),
  });
  const lastOf = (tabId: number): TabWork | null => {
    for (let i = told.length - 1; i >= 0; i--)
      if (told[i][0] === tabId) return told[i][1];
    return undefined as never;
  };
  return {
    watch,
    calls,
    told,
    lastOf,
    activity,
    timeouts,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const bound = (tabId: number, session: string, pty = tabId): WatchedTab => ({
  tabId,
  session,
  ptyIds: [pty],
  leafId: null,
  cwd: null,
});
const tabOf = (tabId: number): Tab =>
  ({
    id: tabId,
    kind: "terminal",
    spaceId: "default",
    title: "shell",
    paneTree: { kind: "leaf", id: tabId },
    activeLeafId: tabId,
  }) as Tab;
const young = (agent: string): SubagentInfo => ({
  agent_id: agent,
  size_bytes: 0,
  mtime_ms: clock,
  tool_use_id: null,
  finished: null,
  meta_mtime_ms: null,
});
const executorOf = (launcher: string, session: string): ExecutorInfo => ({
  pid: 4242,
  started_ms: clock,
  session,
  config_dir: "/home/u/.claude",
  cwd: "/home/u/projeto",
  launcher,
  headless: true,
});

describe("the watch reads, for their icons, the tabs the panel is not reading", () => {
  it("a call of the session still waiting lights the tab, with the panel closed", async () => {
    const h = arena(new Map([[`${SESS_A}/main`, { data: WAITING }]]));
    h.watch.sync([bound(1, SESS_A)], null, []);
    await h.watch.tick();
    expect(h.lastOf(1)).toEqual(estado("live"));
  });

  it("what it tells is the whole reading the semaforo leans on", async () => {
    const h = arena(new Map([[`${SESS_A}/main`, { data: WAITING }]]));
    h.watch.sync([bound(1, SESS_A)], null, []);
    await h.watch.tick();
    expect(h.lastOf(1)).toEqual({
      state: "live",
      sessao: SESS_A,
      pedido: {
        key: expect.any(String),
        status: "running",
        aberto: true,
        escritoEm: expect.any(Number),
        chamadaParadaDesde: expect.any(Number),
        caladoSeg: 0,
        vida: "incerto",
      },
    });
  });

  it("a sub-agent in the background lights it, and an executor alive too", async () => {
    const files = new Map<string, File>([
      [`${SESS_B}/main`, { data: launch("a1", AGENT) }],
      [
        `${SESS_B}/${AGENT}`,
        {
          data: `${ask("revise o plano")}${call("s1", "Read", { file_path: "/p/b.md" })}`,
        },
      ],
      [
        `${SESS_C}/main`,
        {
          data: `${ask("revisa no executor")}${call("m9", "Bash", { command: 'claude -p "revise o plano de novo" > exec.log 2>&1', description: "Lança o executor" })}${result("m9")}${over()}`,
        },
      ],
      [
        `${EXEC}/main`,
        {
          data: `${ask("revise o plano de novo")}${call("e1", "Read", { file_path: "/p/brief.md" })}`,
        },
      ],
    ]);
    const h = arena(files, {
      listed: () => [young(AGENT)],
      executors: () => [executorOf(SESS_C, EXEC)],
    });
    h.watch.sync([bound(2, SESS_B), bound(3, SESS_C)], null, []);
    // First round: both transcripts are read; the launch counts at once.
    await h.watch.tick();
    expect(h.lastOf(2)).toEqual(estado("live"));
    // The executor is listed on a whole read: the tab is at work, so the next round is whole.
    h.advance(1000);
    await h.watch.tick();
    expect(h.calls.executors).toBe(1);
    expect(h.lastOf(3)).toEqual(estado("live"));
    expect(
      semaforo({
        tab: { kind: "terminal" },
        signal: null,
        work: h.lastOf(2),
        atencao: null,
        agora: clock,
      }).cor,
    ).toBe("limao");
    expect(
      semaforo({
        tab: { kind: "terminal" },
        signal: null,
        work: h.lastOf(3),
        atencao: null,
        agora: clock,
      }).cor,
    ).toBe("limao");
  });

  it("a tab at rest is asked only its transcript every third round, and read whole every twelfth", async () => {
    const old = { mtime_ms: clock - 10 * MIN };
    const h = arena(new Map([[`${SESS_A}/main`, { data: REST, ...old }]]));
    h.watch.sync([bound(1, SESS_A)], null, []);
    const tails = () =>
      h.calls.tail.filter((c) => c[0] === SESS_A && c[2] === null).length;
    await h.watch.tick();
    expect(h.lastOf(1)).toEqual(estado("quiet"));
    expect(tails()).toBe(1);
    for (let round = 2; round <= 11; round++) {
      h.advance(5000);
      await h.watch.tick();
      expect(tails(), `rodada ${round}`).toBe(1 + Math.floor(round / 3));
      // The first read was whole: only it shows a quiet agent of a tab nobody visited.
      expect(h.calls.lists).toBe(1);
      expect(h.calls.executors).toBe(1);
    }
    // Twelfth: whole.
    h.advance(5000);
    await h.watch.tick();
    expect(tails()).toBe(5);
    expect(h.calls.lists).toBe(2);
    expect(h.calls.executors).toBe(2);
  });

  it("a tab at work is read whole every round, and the walk of processes is once for all tabs", async () => {
    const h = arena(
      new Map([
        [`${SESS_A}/main`, { data: WAITING }],
        [`${SESS_B}/main`, { data: WAITING }],
      ]),
    );
    h.watch.sync([bound(1, SESS_A), bound(2, SESS_B)], null, []);
    for (let round = 1; round <= 3; round++) {
      h.advance(5000);
      await h.watch.tick();
      expect(h.calls.executors, `rodada ${round}`).toBe(round);
    }
    // The listing of sub-agents is a directory each feed reads for its own session.
    expect(h.calls.lists).toBe(6);
    expect(h.lastOf(1)).toEqual(estado("live"));
    expect(h.lastOf(2)).toEqual(estado("live"));
  });

  it("the tab the panel reads is not watched", async () => {
    const h = arena(
      new Map([
        [`${SESS_A}/main`, { data: WAITING }],
        [`${SESS_B}/main`, { data: WAITING }],
      ]),
    );
    h.watch.sync([bound(1, SESS_A), bound(2, SESS_B)], 1, []);
    await h.watch.tick();
    expect(h.calls.tail.some((c) => c[0] === SESS_A)).toBe(false);
    expect(h.lastOf(1)).toBeUndefined();
    expect(h.lastOf(2)).toEqual(estado("live"));
  });

  it("the panel opens on a watched tab: it is forgotten; the panel leaves: it is read again", async () => {
    const h = arena(new Map([[`${SESS_A}/main`, { data: WAITING }]]));
    h.watch.sync([bound(1, SESS_A)], null, []);
    await h.watch.tick();
    expect(h.lastOf(1)).toEqual(estado("live"));
    h.watch.sync([bound(1, SESS_A)], 1, []);
    expect(h.lastOf(1)).toBeNull();
    const antes = h.calls.tail.length;
    await h.watch.tick();
    expect(h.calls.tail.length).toBe(antes);
    h.watch.sync([bound(1, SESS_A)], null, []);
    await h.watch.tick();
    expect(h.lastOf(1)).toEqual(estado("live"));
    expect(h.calls.tail.length).toBe(antes + 1);
  });

  it("a closed tab is forgotten, and its reading with it", async () => {
    const h = arena(new Map([[`${SESS_A}/main`, { data: WAITING }]]));
    h.watch.sync([bound(1, SESS_A)], null, []);
    await h.watch.tick();
    h.watch.sync([], null, []);
    expect(h.lastOf(1)).toBeNull();
  });

  it("two tabs with no session, each with a Claude of its own, read their own sessions and nothing is written", async () => {
    const files = new Map([
      [`${SESS_A}/main`, { data: WAITING }],
      [`${SESS_B}/main`, { data: QUIET }],
    ]);
    const asked: number[] = [];
    const writtenFor: string[] = [];
    const h = arena(files, {
      process: async (leafId) => {
        asked.push(leafId);
        return {
          pid: 100 + leafId,
          session: null,
          config_dir: "/home/u/.claude",
          started_ms: clock - MIN,
        };
      },
      written: async (cwd) => {
        writtenFor.push(cwd);
        return cwd === "/p/a" ? SESS_A : SESS_B;
      },
    });
    const loose = (tabId: number, leafId: number, cwd: string): WatchedTab => ({
      tabId,
      session: null,
      ptyIds: [leafId],
      leafId,
      cwd,
    });
    h.watch.sync([loose(1, 11, "/p/a"), loose(2, 12, "/p/b")], null, []);
    await h.watch.tick();
    // Each pane was asked by its own leaf, each directory by its own path.
    expect(asked).toEqual([11, 12]);
    expect(writtenFor).toEqual(["/p/a", "/p/b"]);
    expect(h.lastOf(1)).toEqual(estado("live"));
    expect(h.lastOf(2)).toEqual(estado("quiet"));
    // The watch has no way to bind a tab: the entries it was given are as they came.
    expect(loose(1, 11, "/p/a").session).toBeNull();
  });

  it("a CLI the harness says drives a session is read by that one, as the panel would, before its command line", async () => {
    const files = new Map([
      [`${SESS_A}/main`, { data: WAITING }],
      [`${SESS_B}/main`, { data: REST }],
    ]);
    const writtenFor: string[] = [];
    const h = arena(files, {
      process: async () => ({
        pid: 5,
        driving: SESS_A,
        session: SESS_B,
        config_dir: "/home/u/.claude",
        started_ms: clock,
      }),
      written: async (cwd) => {
        writtenFor.push(cwd);
        return SESS_B;
      },
    });
    h.watch.sync(
      [{ tabId: 1, session: null, ptyIds: [1], leafId: 11, cwd: "/p/a" }],
      null,
      [],
    );
    await h.watch.tick();
    expect(h.calls.tail.map((c) => c[0])).toEqual([SESS_A]);
    expect(h.lastOf(1)).toEqual(estado("live"));
    // Neither the command line nor the guess is asked.
    expect(writtenFor).toEqual([]);
  });

  it("with no word from the harness, the command line names the session; without it, what the CLI wrote", async () => {
    const files = new Map([
      [`${SESS_A}/main`, { data: WAITING }],
      [`${SESS_B}/main`, { data: REST }],
    ]);
    let daVez: "linha" | "escrita" = "linha";
    const h = arena(files, {
      process: async () => ({
        pid: 5,
        driving: null,
        session: daVez === "linha" ? SESS_B : null,
        config_dir: "/home/u/.claude",
        started_ms: clock,
      }),
      written: async () => SESS_B,
    });
    h.watch.sync(
      [{ tabId: 1, session: null, ptyIds: [1], leafId: 11, cwd: "/p/a" }],
      null,
      [],
    );
    await h.watch.tick();
    expect(h.calls.tail.map((c) => c[0])).toEqual([SESS_B]);
    daVez = "escrita";
    for (let round = 0; round < 3; round++) {
      h.advance(5000);
      await h.watch.tick();
    }
    expect(h.calls.tail.map((c) => c[0])).toEqual([SESS_B, SESS_B]);
    expect(h.lastOf(1)).toEqual(estado("quiet"));
  });

  it("a tab with no session and no Claude in its pane reads nothing", async () => {
    const h = arena(new Map());
    h.watch.sync(
      [{ tabId: 1, session: null, ptyIds: [1], leafId: 11, cwd: "/p/a" }],
      null,
      [],
    );
    await h.watch.tick();
    expect(h.calls.tail).toEqual([]);
    expect(h.lastOf(1)).toBeUndefined();
  });

  it("a session of the mirror goes through the mirror's reader, never the Claude one", async () => {
    // The watch with the reader of the panel: a slug is the mirror's, a uuid the Claude CLI's.
    clock = Date.parse("2026-12-21T12:00:00.000Z");
    const vazio = async () => ({
      found: false,
      data: "",
      next_offset: 0,
      has_more: false,
      clipped: false,
      total: 0,
    });
    const claude = vi.spyOn(defaultReader, "tail").mockImplementation(vazio);
    const espelho = vi.spyOn(cavaloReader, "tail").mockImplementation(vazio);
    try {
      const { timers } = fakeTimers();
      const activity = create<State>(() => ({ phases: {}, agents: {} }));
      const told: Array<[number, TabWork | null]> = [];
      const watch = new TabWatch({
        now: () => clock,
        timers,
        activity,
        process: async () => null,
        written: async () => null,
        setWork: (tabId, work) => told.push([tabId, work]),
      });
      watch.sync([bound(1, "cavalo-abc123"), bound(2, SESS_A)], null, []);
      await watch.tick();
      expect(claude).toHaveBeenCalledTimes(1);
      expect(claude).toHaveBeenCalledWith(SESS_A, null, null);
      expect(espelho).toHaveBeenCalledTimes(1);
      expect(espelho).toHaveBeenCalledWith("cavalo-abc123", null, null);
    } finally {
      claude.mockRestore();
      espelho.mockRestore();
    }
  });

  it("an open turn with no carimbo, or with one ahead of the clock, does not light the tab", async () => {
    const open = `${line({ type: "user", message: { role: "user", content: "roda a suite do Card 1" } })}${line(
      {
        type: "assistant",
        message: {
          role: "assistant",
          stop_reason: "tool_use",
          content: [{ type: "tool_use", id: "t1", name: "Read", input: {} }],
        },
      },
    )}${line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } })}`;
    const h = arena(new Map([[`${SESS_A}/main`, { data: open }]]));
    h.watch.sync([bound(1, SESS_A)], null, []);
    await h.watch.tick();
    expect(h.lastOf(1)).toEqual(estado("open", { fresh: false }));
    expect(
      semaforo({
        tab: { kind: "terminal" },
        signal: null,
        work: h.lastOf(1),
        atencao: null,
        agora: clock,
      }).cor,
    ).toBeNull();

    const ahead = arena(
      new Map([[`${SESS_A}/main`, { data: open, mtime_ms: clock + 30 * MIN }]]),
    );
    ahead.watch.sync([bound(1, SESS_A)], null, []);
    await ahead.watch.tick();
    expect(ahead.lastOf(1)).toEqual(estado("open", { fresh: false }));
  });

  it("the detector waking a tab reads it at once, and keeps it at work for a while", async () => {
    const files = new Map([
      [`${SESS_A}/main`, { data: QUIET, mtime_ms: clock - 10 * MIN }],
    ]);
    // The pty registry stands in: the tab of the test is not in the app's
    // own list the default read walks (2f, C3).
    const h = arena(files, { ptys: (tabId) => [tabId] });
    h.watch.sync([bound(1, SESS_A)], null, []);
    h.watch.start();
    await h.watch.tick();
    expect(h.lastOf(1)).toEqual(estado("quiet"));
    // The person submits a prompt: the harness writes it, then the marker.
    files.set(`${SESS_A}/main`, {
      data: `${QUIET}${ask("de novo")}${call("t2", "Read", { file_path: "/p/b.ts" })}`,
      mtime_ms: clock,
    });
    h.activity.setState({ phases: { 1: "working" }, agents: { 1: "claude" } });
    for (let i = 0; i < 12; i++) await Promise.resolve();
    expect(h.lastOf(1)).toEqual(estado("live"));
    expect(
      h.told.filter(([tabId]) => tabId === 1).length,
    ).toBeGreaterThanOrEqual(2);
    // Still read as at work a while later even if nothing else says so.
    h.advance(100 * 1000);
    await h.watch.tick();
    expect(h.calls.lists).toBeGreaterThanOrEqual(1);
    // One read at once, and one more a moment later (after the first round's own).
    expect(h.timeouts.length).toBe(2);
  });

  it("two tabs take their first read per round, and the rounds come fast until all were read", async () => {
    const files = new Map();
    for (let n = 1; n <= 5; n++)
      files.set(`s${n}/main`, { data: REST, mtime_ms: clock - 10 * MIN });
    const h = arena(files);
    h.watch.sync(
      [1, 2, 3, 4, 5].map((n) => bound(n, `s${n}`)),
      null,
      [],
    );
    const readSoFar = () => new Set(h.calls.tail.map((c) => c[0])).size;
    await h.watch.tick();
    expect(readSoFar()).toBe(2);
    // Two are still waiting: a round is called for soon.
    expect(h.timeouts).toHaveLength(1);
    await h.timeouts[0]();
    expect(readSoFar()).toBe(4);
    expect(h.timeouts).toHaveLength(2);
    await h.timeouts[1]();
    expect(readSoFar()).toBe(5);
    // Nobody waiting: no round is called for.
    expect(h.timeouts).toHaveLength(2);
  });

  it("a tab with no Claude to read is not asked again every round", async () => {
    const asked: number[] = [];
    const h = arena(new Map(), {
      process: async (leafId) => {
        asked.push(leafId);
        return null;
      },
    });
    h.watch.sync(
      [{ tabId: 1, session: null, ptyIds: [1], leafId: 11, cwd: "/p/a" }],
      null,
      [],
    );
    await h.watch.tick();
    expect(asked).toEqual([11]);
    // Nothing is waiting: no round is called for soon (it would never end).
    expect(h.timeouts).toHaveLength(0);
    h.advance(5000);
    await h.watch.tick();
    h.advance(5000);
    await h.watch.tick();
    expect(asked).toEqual([11, 11]);
  });

  it("a tab whose turn is open and was written to five minutes ago is still read whole every round", async () => {
    // Past the three minutes that keep a tab at work by its writing alone,
    // inside the ten that an open turn stays fresh.
    const ago = 300;
    const files = new Map([
      [
        `${SESS_A}/main`,
        {
          data: `${ask("roda", ago)}${call("t1", "Read", {}, ago)}${result("t1", {}, ago)}`,
          mtime_ms: clock - ago * 1000,
        },
      ],
    ]);
    const h = arena(files);
    h.watch.sync([bound(1, SESS_A)], null, []);
    await h.watch.tick();
    expect(h.lastOf(1)).toEqual(estado("open", { fresh: true }));
    const lists = () => h.calls.lists;
    expect(lists()).toBe(1);
    h.advance(5000);
    await h.watch.tick();
    expect(lists()).toBe(2);
    h.advance(5000);
    await h.watch.tick();
    expect(lists()).toBe(3);
  });

  it("a tab that leaves while its transcript is being read is told nothing more", async () => {
    const h = arena(new Map([[`${SESS_A}/main`, { data: WAITING }]]));
    h.watch.sync([bound(1, SESS_A)], null, []);
    let release: () => void = () => {};
    h.calls.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const round = h.watch.tick();
    await Promise.resolve();
    // The panel opens on the tab while the host has not answered.
    h.watch.sync([bound(1, SESS_A)], 1, []);
    expect(h.lastOf(1)).toBeNull();
    h.calls.gate = null;
    release();
    await round;
    expect(h.told).toEqual([[1, null]]);
    // Back to the watch, it is read again as if new.
    h.watch.sync([bound(1, SESS_A)], null, []);
    await h.watch.tick();
    expect(h.lastOf(1)).toEqual(estado("live"));
  });

  it("a tab that leaves while its pane is being asked reads nothing and is told nothing more", async () => {
    const files = new Map([[`${SESS_A}/main`, { data: WAITING }]]);
    let answer: (
      live: {
        pid: number;
        session: string | null;
        config_dir: string | null;
        started_ms: number;
      } | null,
    ) => void = () => {};
    const h = arena(files, {
      process: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
      written: async () => SESS_A,
    });
    h.watch.sync(
      [{ tabId: 1, session: null, ptyIds: [1], leafId: 11, cwd: "/p/a" }],
      null,
      [],
    );
    const round = h.watch.tick();
    await Promise.resolve();
    h.watch.sync([], null, []);
    answer({
      pid: 5,
      session: null,
      config_dir: "/home/u/.claude",
      started_ms: clock,
    });
    await round;
    expect(h.calls.tail).toEqual([]);
    expect(h.told).toEqual([[1, null]]);
  });

  it("a read that fails leaves the tab with what it was last told", async () => {
    const h = arena(new Map([[`${SESS_A}/main`, { data: WAITING }]]));
    h.watch.sync([bound(1, SESS_A)], null, []);
    await h.watch.tick();
    const antes = h.told.length;
    h.calls.failNext = true;
    h.advance(5000);
    await h.watch.tick();
    expect(h.told.length).toBe(antes);
    expect(h.lastOf(1)).toEqual(estado("live"));
  });

  it("stop forgets every tab and reads nothing more", async () => {
    const h = arena(new Map([[`${SESS_A}/main`, { data: WAITING }]]));
    h.watch.sync([bound(1, SESS_A)], null, []);
    h.watch.start();
    await h.watch.tick();
    expect(h.lastOf(1)).toEqual(estado("live"));
    h.watch.stop();
    expect(h.lastOf(1)).toBeNull();
    const antes = h.calls.tail.length;
    await h.watch.tick();
    h.activity.setState({ phases: { 1: "working" }, agents: {} });
    expect(h.calls.tail.length).toBe(antes);
  });
});

describe("a session of hours", () => {
  it("past two megabytes read since the first read, the reading starts again from the end, and the tab does not blink", async () => {
    const files = new Map([[`${SESS_A}/main`, { data: WAITING }]]);
    const h = arena(files);
    h.watch.sync([bound(1, SESS_A)], null, []);
    await h.watch.tick();
    expect(h.lastOf(1)).toEqual(estado("live"));
    const said = h.told.length;
    // The session goes on for hours.
    const big = line({
      type: "assistant",
      timestamp: carimbo(),
      message: {
        role: "assistant",
        model: "m",
        stop_reason: "end_turn",
        content: [{ type: "text", text: "p".repeat(500_000) }],
      },
    });
    files.set(`${SESS_A}/main`, { data: WAITING + big.repeat(5) + WAITING });
    for (let round = 0; round < 6; round++) {
      h.advance(5000);
      await h.watch.tick();
    }
    expect(h.lastOf(1)).toEqual(estado("live"));
    // Nobody told the tab it stopped glowing.
    expect(h.told.slice(said).filter(([, work]) => work === null)).toEqual([]);
    // And the reading began again from the end of the file: after reads by
    // offset, one more without it.
    const offsets = h.calls.tail.map((c) => c[1]);
    expect(offsets[0]).toBeNull();
    const again = offsets.indexOf(null, 1);
    expect(again).toBeGreaterThan(4);
    expect(offsets.slice(1, again).every((offset) => offset !== null)).toBe(
      true,
    );
  });
});

describe("which tabs the column hands to the watch", () => {
  it("the terminals that are the person's own, each with its panes, its binding and the directory of its focused pane", () => {
    const tabs = [
      {
        id: 1,
        kind: "terminal",
        spaceId: "default",
        title: "a",
        cwd: "/p/aba",
        paneTree: { kind: "leaf", id: 11 },
        activeLeafId: 11,
        sessao: SESS_A,
      },
      {
        id: 2,
        kind: "terminal",
        spaceId: "default",
        title: "b",
        cwd: "/p/aba",
        paneTree: { kind: "leaf", id: 21, cwd: "/p/folha" },
        activeLeafId: 21,
      },
      {
        id: 3,
        kind: "terminal",
        spaceId: "default",
        title: "c",
        cwd: "/p/privada",
        paneTree: { kind: "leaf", id: 31 },
        activeLeafId: 31,
        private: true,
        sessao: SESS_B,
      },
      {
        id: 4,
        kind: "editor",
        spaceId: "default",
        title: "d.ts",
        path: "/p/d.ts",
        dirty: false,
        preview: false,
      },
      {
        id: 5,
        kind: "markdown",
        spaceId: "default",
        title: "e.md",
        path: "/p/e.md",
      },
    ] as unknown as Tab[];
    expect(watchedTabs(tabs)).toEqual([
      { tabId: 1, session: SESS_A, ptyIds: [], leafId: 11, cwd: "/p/aba" },
      { tabId: 2, session: null, ptyIds: [], leafId: 21, cwd: "/p/folha" },
    ]);
  });
});

describe("the tab with no Claude of its own, read by its directory", () => {
  const loose = (
    tabId: number,
    leafId: number,
    cwd: string | null,
  ): WatchedTab => ({
    tabId,
    session: null,
    ptyIds: [leafId],
    leafId,
    cwd,
  });

  it("glows for the newest session of its directory, a headless one included, and nothing is bound", async () => {
    const files = new Map([[`${SESS_A}/main`, { data: WAITING }]]);
    const asked: string[] = [];
    const h = arena(files, {
      recent: async (cwd) => {
        asked.push(cwd);
        return [{ session_id: SESS_A, mtime_ms: clock, size_bytes: 120 }];
      },
    });
    const tab = loose(1, 11, "/p/a");
    h.watch.sync([tab], null, []);
    await h.watch.tick();
    expect(asked).toEqual(["/p/a"]);
    expect(h.calls.tail.map((c) => c[0])).toEqual([SESS_A]);
    expect(h.lastOf(1)).toEqual(estado("live"));
    expect(
      semaforo({
        tab: { kind: "terminal" },
        signal: null,
        work: h.lastOf(1),
        atencao: null,
        agora: clock,
      }).cor,
    ).toBe("limao");
    // The watch has no way to bind a tab: the entry it was given is as it came.
    expect(tab.session).toBeNull();
  });

  it("a directory whose newest writing is older than the quarter of an hour lights nothing", async () => {
    const h = arena(new Map(), {
      recent: async () => [
        {
          session_id: SESS_A,
          mtime_ms: clock - WATCH_DIRECTORY_WINDOW_MS - 1,
          size_bytes: 120,
        },
      ],
    });
    h.watch.sync([loose(1, 11, "/p/a")], null, []);
    await h.watch.tick();
    expect(h.calls.tail).toEqual([]);
    expect(h.lastOf(1)).toBeUndefined();
  });

  it("two tabs in one directory read nothing: the directory is not one tab's alone", async () => {
    const asked: string[] = [];
    const h = arena(new Map([[`${SESS_A}/main`, { data: WAITING }]]), {
      recent: async (cwd) => {
        asked.push(cwd);
        return [{ session_id: SESS_A, mtime_ms: clock, size_bytes: 120 }];
      },
    });
    h.watch.sync([loose(1, 11, "/p/a"), loose(2, 12, "/p/a")], null, []);
    await h.watch.tick();
    expect(asked).toEqual([]);
    expect(h.calls.tail).toEqual([]);
  });

  it("the panel's tab in the same folder counts: the directory is not this tab's alone", async () => {
    // The panel reads its own tab; the watch counts it anyway when it says
    // whether a folder is one tab's alone.
    const asked: string[] = [];
    const h = arena(new Map([[`${SESS_A}/main`, { data: WAITING }]]), {
      recent: async (cwd) => {
        asked.push(cwd);
        return [{ session_id: SESS_A, mtime_ms: clock, size_bytes: 120 }];
      },
    });
    const painel = { ...tabOf(9), cwd: "/p/a" };
    h.watch.sync([loose(1, 11, "/p/a")], 9, [tabOf(1), painel]);
    await h.watch.tick();
    expect(asked).toEqual([]);
    expect(h.calls.tail).toEqual([]);
  });

  it("a session another tab owns is not read, bound or found", async () => {
    // Tab 2 owns SESS_A (it cites it); tab 1's pane claude names SESS_A:
    // the watch leaves it to the owner and reads nothing for tab 1.
    const files = new Map([[`${SESS_A}/main`, { data: WAITING }]]);
    const h = arena(files, {
      process: async () => ({
        pid: 5,
        driving: SESS_A,
        session: null,
        config_dir: "/home/u/.claude",
        started_ms: clock,
      }),
    });
    const dona = { ...tabOf(2), sessao: SESS_A };
    h.watch.sync([loose(1, 11, "/p/a")], null, [tabOf(1), dona]);
    await h.watch.tick();
    expect(h.calls.tail).toEqual([]);
    expect(h.lastOf(1)).toBeUndefined();
  });

  it("the tab that owns the session keeps reading it", async () => {
    const h = arena(new Map([[`${SESS_A}/main`, { data: WAITING }]]));
    h.watch.sync([bound(2, SESS_A)], null, [
      tabOf(1),
      { ...tabOf(2), sessao: SESS_A } as Tab,
    ]);
    await h.watch.tick();
    expect(h.lastOf(2)).toEqual(estado("live"));
  });

  it("a pane of a split counts by its own folder, not by its tab's", async () => {
    const asked: string[] = [];
    const h = arena(new Map(), {
      recent: async (cwd) => {
        asked.push(cwd);
        return [];
      },
    });
    const outra = {
      ...tabOf(9),
      cwd: "/p/b",
      paneTree: { kind: "leaf", id: 9, cwd: "/p/a" },
    } as Tab;
    h.watch.sync([loose(1, 11, "/p/a")], null, [tabOf(1), outra]);
    await h.watch.tick();
    expect(asked).toEqual([]);
  });

  it("a Claude of the pane's own wins over the directory, the day one arrives", async () => {
    const files = new Map([
      [`${SESS_A}/main`, { data: WAITING }],
      [`${SESS_B}/main`, { data: WAITING }],
    ]);
    let daVez = false;
    const h = arena(files, {
      process: async () =>
        daVez
          ? {
              pid: 5,
              driving: SESS_B,
              session: null,
              config_dir: "/home/u/.claude",
              started_ms: clock,
            }
          : null,
      recent: async () => [
        { session_id: SESS_A, mtime_ms: clock, size_bytes: 120 },
      ],
    });
    h.watch.sync([loose(1, 11, "/p/a")], null, []);
    await h.watch.tick();
    expect(h.calls.tail.map((c) => c[0])).toEqual([SESS_A]);
    daVez = true;
    h.advance(5000);
    await h.watch.tick();
    expect(h.calls.tail.map((c) => c[0])).toEqual([SESS_A, SESS_B]);
  });

  it("a tab with no directory of its own asks nothing", async () => {
    const asked: string[] = [];
    const h = arena(new Map(), {
      recent: async (cwd) => {
        asked.push(cwd);
        return [];
      },
    });
    h.watch.sync([loose(1, 11, null)], null, []);
    await h.watch.tick();
    expect(asked).toEqual([]);
    expect(h.calls.tail).toEqual([]);
  });
});

describe("the mount of the watch at the root of the app", () => {
  it("reads, without the column of tabs, the tabs the panel is not reading", async () => {
    const files = new Map([
      [`${SESS_A}/main`, { data: WAITING }],
      [`${SESS_B}/main`, { data: WAITING }],
    ]);
    const h = arena(files);
    const mount = new WatchMount(() => h.watch);
    mount.sync([bound(1, SESS_A), bound(2, SESS_B)], 1, []);
    await h.watch.tick();
    expect(h.calls.tail.map((c) => c[0])).toEqual([SESS_B]);
    expect(h.lastOf(1)).toBeUndefined();
    // The panel moves to the other tab: the one it left is read again, and
    // the one it took is forgotten (told so, never read).
    mount.sync([bound(1, SESS_A), bound(2, SESS_B)], 2, []);
    h.advance(5000);
    await h.watch.tick();
    expect(h.calls.tail.map((c) => c[0])).toEqual([SESS_B, SESS_A]);
    expect(h.lastOf(1)).toEqual(estado("live"));
    expect(h.lastOf(2)).toBeNull();
  });

  it("starts with the first terminal of the person's own and stops with the last", async () => {
    const h = arena(new Map([[`${SESS_A}/main`, { data: WAITING }]]));
    const mount = new WatchMount(() => h.watch);
    mount.sync([], null, []);
    await h.watch.tick();
    expect(h.calls.tail).toEqual([]);
    mount.sync([bound(1, SESS_A)], null, []);
    await h.watch.tick();
    expect(h.lastOf(1)).toEqual(estado("live"));
    mount.sync([], null, []);
    expect(h.lastOf(1)).toBeNull();
    await h.watch.tick();
    expect(h.calls.tail).toHaveLength(1);
  });

  it("the mount ending stops the watch: every tab is forgotten", async () => {
    const h = arena(new Map([[`${SESS_A}/main`, { data: WAITING }]]));
    const mount = new WatchMount(() => h.watch);
    mount.sync([bound(1, SESS_A)], null, []);
    mount.unmount();
    expect(h.lastOf(1)).toBeNull();
    await h.watch.tick();
    expect(h.calls.tail).toEqual([]);
  });

  it("a window that is not the one on screen pauses every round and every wake", async () => {
    const h = arena(new Map([[`${SESS_A}/main`, { data: WAITING }]]));
    h.watch.sync([bound(1, SESS_A)], null, []);
    h.watch.start();
    vi.stubGlobal("document", { visibilityState: "hidden" });
    try {
      await h.watch.tick();
      h.activity.setState({
        phases: { 1: "working" },
        agents: { 1: "claude" },
      });
      for (let i = 0; i < 12; i++) await Promise.resolve();
      expect(h.calls.tail).toEqual([]);
      expect(h.lastOf(1)).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
    // Back on screen, the readings pick up where they left.
    await h.watch.tick();
    expect(h.lastOf(1)).toEqual(estado("live"));
  });
});

// ---- 2f (C3): o sinal é julgado pelos ptys do momento ----

describe("os ptys do sinal (2f, C3)", () => {
  const silenciosa = (): Map<string, File> =>
    new Map([[`${SESS_A}/main`, { data: QUIET, mtime_ms: Date.parse("2026-12-21T12:00:00.000Z") - 10 * MIN }]]);

  it("o pty nascido depois do último sync é o que o sinal alcança", async () => {
    const files = silenciosa();
    const vivos = new Map<number, number[]>();
    const h = arena(files, { ptys: (tabId) => vivos.get(tabId) ?? [] });
    // O sync congelou a lista vazia: o pty não existia ainda.
    h.watch.sync(
      [{ tabId: 1, session: SESS_A, ptyIds: [], leafId: null, cwd: null }],
      null,
      [],
    );
    h.watch.start();
    await h.watch.tick();
    expect(h.lastOf(1)).toEqual(estado("quiet"));
    // A pessoa submete o pedido: o transcript cresce. O pty (7) nasce; nenhum
    // render correu. O sinal chega nele — e acorda.
    files.set(`${SESS_A}/main`, {
      data: `${QUIET}${ask("de novo")}${call("t2", "Read", { file_path: "/p/b.ts" })}`,
      mtime_ms: clock,
    });
    vivos.set(1, [7]);
    h.activity.setState({ phases: { 7: "working" }, agents: { 7: "claude" } });
    for (let i = 0; i < 12; i++) await Promise.resolve();
    expect(h.lastOf(1)).toEqual(estado("live"));
    // O do primeiro tique (o start) e o da releitura do despertar.
    expect(h.timeouts.length).toBe(2);
  });

  it("a lista congelada não julga mais: sinal no pty velho não acorda", async () => {
    const vivos = new Map<number, number[]>([[1, [7]]]);
    const h = arena(silenciosa(), { ptys: (tabId) => vivos.get(tabId) ?? [] });
    // O sync congelou [5]: o pty de antes, já substituído pelo 7.
    h.watch.sync(
      [{ tabId: 1, session: SESS_A, ptyIds: [5], leafId: null, cwd: null }],
      null,
      [],
    );
    h.watch.start();
    await h.watch.tick();
    expect(h.lastOf(1)).toEqual(estado("quiet"));
    h.activity.setState({ phases: { 5: "working" }, agents: { 5: "claude" } });
    for (let i = 0; i < 12; i++) await Promise.resolve();
    expect(h.lastOf(1)).toEqual(estado("quiet"));
    // Só o tique do start: nada acordou.
    expect(h.timeouts.length).toBe(1);
  });
});
