/**
 * The global "Em segundo plano" box: the workers of EVERY session reach the
 * store, named by the same rule the box names its own, and leave when the
 * work ends. The fixtures carry the shapes measured on real transcripts
 * (22/12): a Bash dispatch the harness moved to the background (with the
 * call row that names it), its end note in the absorbed-attachment form the
 * parser already reads, an async agent launch (call row included — the fold
 * pairs call and result), and a session written recently enough to be in
 * the set. Timestamps are born relative to now: a dispatch five minutes old
 * is running, one two hours old is stale — the rule the box inherits.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GlobalWorkersWatch,
  GLOBAL_INPUT_DEFER_MS,
  globalReader,
  mergeStages,
  RECENT_WINDOW_MS,
  useGlobalWorkersStore,
  type ScanFn,
} from "./globalWorkers";
import { markInputActivity, resetInputActivity } from "../../../lib/inputActivity";
import { agentNamesFor } from "./agentNames";
import type { Stage } from "./fold";
import type { ExecutorInfo } from "./workers";
import type { TailChunk } from "./useWorkFeed";

const PANEL = "aaaaaaaa-1111-4222-8333-444444444444";
const OTHER = "bbbbbbbb-1111-4222-8333-444444444444";
const NEWER = "cccccccc-1111-4222-8333-444444444444";
const HEADLESS = "dddddddd-1111-4222-8333-444444444444";
const QUIET = "eeeeeeee-1111-4222-8333-444444444444";

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const ROOT = {
  parentUuid: null,
  isSidechain: false,
  userType: "external",
  cwd: "/home/u/projeto",
  version: "2.1.355",
};

const callRow = (session: string, call: string, description: string, minutes: number): string =>
  JSON.stringify({
    ...ROOT,
    sessionId: session,
    type: "assistant",
    uuid: `m-${call}`,
    timestamp: minutesAgo(minutes),
    message: {
      role: "assistant",
      content: [
        { type: "tool_use", id: call, name: "Bash", input: { command: "sleep 30", description } },
      ],
    },
  });

const dispatch = (session: string, task: string, call: string, minutes: number): string =>
  JSON.stringify({
    ...ROOT,
    sessionId: session,
    type: "user",
    uuid: `r-${task}`,
    timestamp: minutesAgo(minutes),
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: call }] },
    toolUseResult: {
      backgroundTaskId: task,
      backgroundOutputPath: `/tmp/claude-1001/x/tasks/${task}.output`,
    },
  });

/** The end note as the harness records it mid-turn: a queued-command
 * attachment whose prompt carries it (measured 22/12, 42f447c6/209713e1). */
const notice = (_session: string, task: string, call: string, minutes: number): string =>
  JSON.stringify({
    parentUuid: null,
    isSidechain: false,
    type: "attachment",
    timestamp: minutesAgo(minutes),
    attachment: {
      type: "queued_command",
      commandMode: "task-notification",
      prompt: `<task-notification>\n<task-id>${task}</task-id>\n<tool-use-id>${call}</tool-use-id>\n<output-file>/tmp/claude-1001/x/tasks/${task}.output</output-file>\n<status>completed</status>\n<summary>Background command completed</summary>\n</task-notification>`,
    },
  });

const agentCall = (session: string, minutes: number): string =>
  JSON.stringify({
    ...ROOT,
    sessionId: session,
    type: "assistant",
    uuid: "m-a1",
    timestamp: minutesAgo(minutes),
    message: {
      role: "assistant",
      content: [
        {
          type: "tool_use",
          id: "call_a1",
          name: "Agent",
          input: { description: "Executor da auditoria" },
        },
      ],
    },
  });

const agentLaunch = (session: string, minutes: number): string =>
  JSON.stringify({
    ...ROOT,
    sessionId: session,
    type: "user",
    uuid: "r-a1",
    timestamp: minutesAgo(minutes),
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: "call_a1" }] },
    toolUseResult: {
      isAsync: true,
      status: "async_launched",
      agentId: "abf0fa3c5da5dd021",
      description: "Executor da auditoria",
      prompt: "Você é o auditor.",
    },
  });

/** A byte-cursor scan over fixture lines, the way the Rust scan behaves. */
function scanOf(lines: Map<string, string[]>, log: string[][]): ScanFn {
  return async (sessionId: string, offset: number | null): Promise<TailChunk> => {
    const all = lines.get(sessionId) ?? [];
    const delivered: string[] = [];
    let cursor = 0;
    for (const data of all) {
      const start = cursor;
      cursor += data.length + 1;
      if (offset !== null && start < offset) continue;
      delivered.push(data);
    }
    log.push(delivered);
    return {
      found: true,
      data: delivered.length > 0 ? delivered.join("\n") + "\n" : "",
      next_offset: cursor,
      has_more: false,
      clipped: false,
      total: cursor,
      mtime_ms: Date.now(),
    };
  };
}

/** A base reader whose live listings see nothing: the scan is the only word. */
const silentExecutors = async (): Promise<ExecutorInfo[]> => [];

describe("GlobalWorkersWatch", () => {
  let log: string[][];
  let lines: Map<string, string[]>;
  let watch: GlobalWorkersWatch;

  beforeEach(() => {
    useGlobalWorkersStore.setState({ bySession: {} });
    log = [];
    lines = new Map();
    lines.set(OTHER, [callRow(OTHER, "call_t1", "Rodar a verificação", 5), dispatch(OTHER, "bt1", "call_t1", 5)]);
    lines.set(NEWER, [agentCall(NEWER, 2), agentLaunch(NEWER, 2)]);
    lines.set(QUIET, [
      callRow(QUIET, "call_t9", "Vigiar a entrega", 130),
      dispatch(QUIET, "bt9", "call_t9", 130),
    ]);
    watch = new GlobalWorkersWatch(
      globalReader({ scan: scanOf(lines, log), executors: silentExecutors }),
    );
  });

  afterEach(() => {
    watch.stop();
    useGlobalWorkersStore.setState({ bySession: {} });
  });

  /** Rounds the watch by hand until the condition holds (the cadence in production is 5s ticks). */
  const settle = async (cond: () => boolean, rounds = 12): Promise<void> => {
    for (let i = 0; i < rounds && !cond(); i++) await watch.tick();
    expect(cond()).toBe(true);
  };

  it("brings the running workers of the OTHER sessions into the store (a)", async () => {
    watch.sync([OTHER, NEWER], PANEL);
    await settle(() => {
      const bySession = useGlobalWorkersStore.getState().bySession;
      return Object.keys(bySession).includes(OTHER) && Object.keys(bySession).includes(NEWER);
    });
  });

  it("the panel's own session is never in the set (d)", async () => {
    lines.set(
      PANEL,
      [callRow(PANEL, "call_t1", "Rodar a verificação", 5), dispatch(PANEL, "bt1", "call_t1", 5)],
    );
    watch.sync([PANEL, OTHER], PANEL);
    await settle(() => Object.keys(useGlobalWorkersStore.getState().bySession).includes(OTHER));
    expect(useGlobalWorkersStore.getState().bySession[PANEL]).toBeUndefined();
  });

  it("a session whose work ended leaves the store on the next tick (b, ≤60s)", async () => {
    watch.sync([OTHER], PANEL);
    await settle(() => useGlobalWorkersStore.getState().bySession[OTHER]?.length === 1);
    // the end note arrives in the next scan; one tick later the stage is gone
    // (a tick is 5 s in production — well inside the 60 s the card fixes)
    lines.set(OTHER, [
      callRow(OTHER, "call_t1", "Rodar a verificação", 5),
      dispatch(OTHER, "bt1", "call_t1", 5),
      notice(OTHER, "bt1", "call_t1", 1),
    ]);
    await settle(() => useGlobalWorkersStore.getState().bySession[OTHER] === undefined);
    // and the call row crossed exactly once across the whole sequence (N5/g)
    const rows = log.flat().filter((line) => line.includes('"id":"call_t1"'));
    expect(rows.length).toBe(1);
  });

  it("a tab bound LATER joins the set without any reload (c)", async () => {
    watch.sync([OTHER], PANEL);
    await settle(() => useGlobalWorkersStore.getState().bySession[OTHER]?.length === 1);
    watch.sync([OTHER, NEWER], PANEL);
    await settle(() => useGlobalWorkersStore.getState().bySession[NEWER]?.length === 1);
  });

  it("a quiet worker (no note, an hour silent) never enters the box (e)", async () => {
    watch.sync([QUIET], PANEL);
    for (let i = 0; i < 6; i++) await watch.tick();
    expect(useGlobalWorkersStore.getState().bySession[QUIET] ?? []).toHaveLength(0);
  });

  it("every stage the store holds is nameable by the acervo rule (f)", async () => {
    watch.sync([OTHER, NEWER], PANEL);
    await settle(() => {
      const all = Object.values(useGlobalWorkersStore.getState().bySession).flat();
      return all.length >= 2;
    });
    const all = Object.values(useGlobalWorkersStore.getState().bySession).flat();
    const names = agentNamesFor(all.map((stage) => stage.agent));
    for (const stage of all) expect(names.get(stage.agent) ?? "").not.toBe("");
    // the async launch of NEWER is a card of its own, wearing the stream id
    const newer = useGlobalWorkersStore.getState().bySession[NEWER] ?? [];
    expect(newer.map((stage) => stage.agent)).toContain("agent-abf0fa3c5da5dd021");
  });

  it("a session written recently enough joins via the recent listing (h)", async () => {
    lines.set(HEADLESS, [
      callRow(HEADLESS, "call_t7", "Rodar o build", 3),
      dispatch(HEADLESS, "bt7", "call_t7", 3),
    ]);
    const listRecent = async () => [
      { session_id: HEADLESS, mtime_ms: Date.now() - 60_000 },
      { session_id: PANEL, mtime_ms: Date.now() - 60_000 },
      {
        session_id: "00000000-1111-4222-8333-444444444444",
        mtime_ms: Date.now() - RECENT_WINDOW_MS - 1000,
      },
    ];
    const fresh = new GlobalWorkersWatch(
      globalReader({ scan: scanOf(lines, log), executors: silentExecutors }),
      listRecent,
    );
    fresh.sync([], PANEL); // no tabs bound: the recent listing is the set
    const keys = () => Object.keys(useGlobalWorkersStore.getState().bySession);
    for (let i = 0; i < 8 && !keys().includes(HEADLESS); i++) await fresh.tick();
    expect(keys()).toContain(HEADLESS);
    // the panel's own session never enters, and the 2h window cut the stale one
    expect(keys()).not.toContain(PANEL);
    expect(keys()).not.toContain("00000000-1111-4222-8333-444444444444");
    fresh.stop();
  });
});

describe("mergeStages: o escopo da caixa é a aba (palavra do dono, 23/12)", () => {
  const ownStage = {
    agent: "task-bt2",
    delegation: "main:42",
    title: "Local",
    status: "running" as const,
    items: [],
  };
  const foreignStage = {
    agent: "task-bt1",
    delegation: "main:42", // the SAME per-fold id, by accident
    title: "Debugar api.nexusmods.com",
    status: "running" as const,
    items: [],
  };

  it("filho de sessão estranha NUNCA entra na caixa da aba", () => {
    expect(mergeStages([], { s9: [foreignStage as unknown as Stage] }, null)).toEqual([]);
    expect(
      mergeStages([ownStage as unknown as Stage], { s9: [foreignStage as unknown as Stage] }, null),
    ).toEqual([ownStage as unknown as Stage]);
    // Nem a sessão do próprio painel, nem as das outras abas, nem as escritas
    // há pouco: o merge que as trazia foi revogado pelo dono.
    expect(
      mergeStages([], { [PANEL]: [foreignStage as unknown as Stage] }, PANEL),
    ).toEqual([]);
  });

  it("o filho da própria sessão aparece: o fold da aba é a fonte da caixa", () => {
    const second = { ...ownStage, agent: "agent-ae1c8bdc2c5a0210b", delegation: null };
    expect(mergeStages([ownStage as unknown as Stage])).toEqual([
      ownStage as unknown as Stage,
    ]);
    expect(
      mergeStages([ownStage as unknown as Stage, second as unknown as Stage], undefined, null),
    ).toEqual([ownStage as unknown as Stage, second as unknown as Stage]);
  });

  it("a união global de muitas sessões não ressuscita", () => {
    const many = {
      s1: [foreignStage as unknown as Stage],
      s2: [{ ...foreignStage, agent: "task-x2" } as unknown as Stage],
      [PANEL]: [ownStage as unknown as Stage],
    };
    expect(mergeStages([], many, null)).toEqual([]);
  });
});

describe("GlobalWorkersWatch — defer enquanto o usuário digita (card fix-typing-latency-0846)", () => {
  let log: string[][];
  let lines: Map<string, string[]>;
  let watch: GlobalWorkersWatch;

  beforeEach(() => {
    useGlobalWorkersStore.setState({ bySession: {} });
    log = [];
    lines = new Map();
    lines.set(OTHER, [callRow(OTHER, "call_t1", "Rodar a verificação", 5), dispatch(OTHER, "bt1", "call_t1", 5)]);
    watch = new GlobalWorkersWatch(
      globalReader({ scan: scanOf(lines, log), executors: silentExecutors }),
    );
    resetInputActivity();
  });

  afterEach(() => {
    watch.stop();
    resetInputActivity();
    useGlobalWorkersStore.setState({ bySession: {} });
  });

  it("a round typed into is not run at all (nothing is asked)", async () => {
    markInputActivity(Date.now() - 200);
    watch.sync([OTHER], PANEL);
    await watch.tick();
    expect(log.length).toBe(0);
    expect(useGlobalWorkersStore.getState().bySession[OTHER]).toBeUndefined();
  });

  it("after the typing goes stale the round runs and delivers as before", async () => {
    markInputActivity(Date.now() - GLOBAL_INPUT_DEFER_MS - 100);
    watch.sync([OTHER], PANEL);
    await watch.tick();
    expect(log.length).toBeGreaterThan(0);
    expect(Object.keys(useGlobalWorkersStore.getState().bySession)).toContain(OTHER);
    expect(log[0].join("\n")).toContain("Rodar a verificação");
  });

  it("with no input ever marked, rounds run as they always did", async () => {
    watch.sync([OTHER], PANEL);
    await watch.tick();
    expect(log.length).toBeGreaterThan(0);
  });
});
