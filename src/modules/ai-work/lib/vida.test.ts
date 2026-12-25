import { describe, expect, it } from "vitest";
import {
  type FeedSnapshot,
  type SubagentInfo,
  type TailChunk,
  WorkFeed,
} from "./useWorkFeed";
import { splitZones } from "./layout";
import { agentAlive, type LiveWork, taskAlive } from "./vida";

const S = "aaaaaaaa-1111-4222-8333-444444444444";
const OTHER = "bbbbbbbb-1111-4222-8333-444444444444";
const NOW = Date.parse("2026-12-23T15:00:00.000Z");
const H = 3_600_000;
const iso = (agoMs: number) => new Date(NOW - agoMs).toISOString();

const nobody: LiveWork = {
  known: true,
  unnamed: false,
  drivers: [],
  tasks: [],
};
const driver = (startedAgo: number, shells: number[] = [], session = S) => ({
  session,
  started_ms: NOW - startedAgo,
  shells,
});

describe("what proves a work alive", () => {
  it("an agent lives while the CLI that ran it does", () => {
    const live = { ...nobody, drivers: [driver(5 * H)] };
    expect(agentAlive(live, S, NOW - 2 * H, NOW)).toBe("vivo");
    expect(agentAlive(live, OTHER, NOW - 2 * H, NOW)).toBe("morto");
    // The machine restarted, or the pid was reused: this CLI is newer than it.
    expect(
      agentAlive({ ...nobody, drivers: [driver(H)] }, S, NOW - 2 * H, NOW),
    ).toBe("morto");
    // A CLI nobody can name may be its.
    expect(agentAlive({ ...nobody, unnamed: true }, S, NOW - 2 * H, NOW)).toBe(
      "incerto",
    );
  });

  it("a command lives by its output file, or by the shell born with its call", () => {
    const task = {
      id: "b1",
      calledMs: NOW - 2 * H,
      answeredMs: NOW - 2 * H + 3000,
    };
    const file = {
      ...nobody,
      tasks: [{ id: "b1", session: null, started_ms: 1, foreground: false }],
    };
    expect(taskAlive(file, S, task, NOW)).toBe("vivo");
    const shell = (at: number) => ({
      ...nobody,
      drivers: [driver(5 * H, [at])],
    });
    expect(taskAlive(shell(task.calledMs + 50), S, task, NOW)).toBe("vivo");
    expect(taskAlive(shell(task.calledMs + 60_000), S, task, NOW)).toBe(
      "morto",
    );
    expect(taskAlive(nobody, S, task, NOW)).toBe("morto");
    // A monitor on a socket has no process of its own.
    const held = { ...task, heldUntilMs: NOW + H };
    expect(taskAlive(shell(1), S, held, NOW)).toBe("vivo");
    expect(taskAlive(shell(1), S, { ...held, heldUntilMs: NOW - 1 }, NOW)).toBe(
      "morto",
    );
  });
});

const line = (value: unknown) => `${JSON.stringify(value)}\n`;
const use = (id: string, name: string, input: object, ago: number) =>
  line({
    type: "assistant",
    timestamp: iso(ago),
    message: {
      id: `m-${id}`,
      role: "assistant",
      content: [{ type: "tool_use", id, name, input }],
    },
  });
const answer = (id: string, toolUseResult: object, ago: number) =>
  line({
    type: "user",
    timestamp: iso(ago),
    toolUseResult,
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content: "ok" }],
    },
  });
const ask = (text: string, ago: number) =>
  line({
    type: "user",
    timestamp: iso(ago),
    message: { role: "user", content: text },
  });
const command = (id: string, task: string, ago: number) =>
  use(id, "Bash", { command: task, description: `Comando ${task}` }, ago) +
  answer(id, { backgroundTaskId: task }, ago);
const agent = (id: string, hex: string, ago: number) =>
  use(id, "Agent", { description: `Agente ${hex}`, prompt: hex }, ago) +
  answer(id, { agentId: hex, status: "async_launched" }, ago);
const body = (id: string, status: string | null) =>
  `<task-notification>\n<task-id>${id}</task-id>\n${status === null ? "" : `<status>${status}</status>\n`}<summary>x</summary>\n</task-notification>`;
/** The shapes a note was seen in, in real conversations. */
const NOTES: Record<string, (id: string, status: string | null) => string> = {
  anexo: (id, status) =>
    line({
      type: "attachment",
      timestamp: iso(H),
      attachment: {
        type: "queued_command",
        commandMode: "task-notification",
        prompt: body(id, status),
      },
    }),
  linha: (id, status) => ask(body(id, status), H),
  meta: (id, status) =>
    line({
      type: "user",
      isMeta: true,
      timestamp: iso(H),
      message: {
        role: "user",
        content: `[SYSTEM NOTIFICATION - NOT USER INPUT]\nThis is an automated background-task event, NOT a message from the user.\n\n${body(id, status)}`,
      },
    }),
};

function feedOf(
  files: Record<string, string>,
  state: { live: LiveWork | null },
  extra: Partial<TailChunk> = {},
  options: { watch?: boolean } = {},
) {
  let now = NOW;
  const listed = (): SubagentInfo[] =>
    Object.keys(files)
      .filter((id) => id !== "main")
      .map((agent_id) => ({
        agent_id,
        size_bytes: files[agent_id].length,
        mtime_ms: NOW - 2 * H,
        tool_use_id: null,
        finished: null,
        meta_mtime_ms: null,
      }));
  const feed = new WorkFeed(
    {
      tail: async (_s, offset, who) => {
        const data = files[who ?? "main"] ?? "";
        const from = Math.max(0, offset ?? 0);
        return {
          found: true,
          data: data.slice(from),
          next_offset: data.length,
          has_more: false,
          clipped: false,
          total: data.length,
          mtime_ms: NOW - 2 * H,
          ...extra,
        };
      },
      subagents: async () => listed(),
      executors: async () => [],
      taskOutput: async () => null,
      live: async () => state.live,
    },
    () => now,
    options,
  );
  feed.start(S);
  return {
    feed,
    pass: async (ms: number) => {
      now += ms;
      await feed.tick();
      return feed.getSnapshot();
    },
  };
}
const nowOf = (snap: FeedSnapshot) =>
  splitZones(
    snap.items.filter((i) => !i.agent),
    snap.stages,
  ).now.map((t) => (t.kind === "stage" ? t.stage.agent : t.item.title));

const A = "a1111111111111111";
const B = "a2222222222222222";
const alive = (...tasks: string[]): LiveWork => ({
  known: true,
  unnamed: false,
  drivers: [driver(5 * H)],
  tasks: tasks.map((id) => ({
    id,
    session: S,
    started_ms: NOW - 2 * H,
    foreground: false,
  })),
});

describe("the box: alive and silent stays, over leaves", () => {
  const working =
    ask("faça", 2 * H) + use("r", "Read", { file_path: "/a" }, 2 * H);

  it("two hours of silence hide nothing whose process is there, and say so", async () => {
    const h = feedOf(
      {
        main:
          ask("vai", 2 * H) +
          command("t1", "bvivo", 2 * H) +
          agent("t2", A, 2 * H),
        [`agent-${A}`]: working,
      },
      { live: alive("bvivo") },
    );
    const snap = await h.pass(0);
    expect(nowOf(snap).sort()).toEqual([`agent-${A}`, "task-bvivo"]);
    for (const stage of snap.stages) {
      expect(stage.status).toBe("running");
      expect(NOW - (stage.quietSince ?? NOW)).toBeGreaterThanOrEqual(2 * H);
    }
    expect(snap.backgroundAgents).toBe(2);
  });

  for (const [shape, note] of Object.entries(NOTES))
    for (const status of ["completed", "failed", "killed", "stopped"])
      it(`the end told by ${shape}, ${status}, takes both out, even with the CLI alive`, async () => {
        const h = feedOf(
          {
            main:
              ask("vai", 2 * H) +
              command("t1", "bfim", 2 * H) +
              agent("t2", A, 2 * H) +
              note("bfim", status) +
              note(A, status),
            [`agent-${A}`]: working,
          },
          { live: alive() },
        );
        const snap = await h.pass(0);
        expect(nowOf(snap)).toEqual([]);
        expect(snap.backgroundAgents).toBe(0);
      });

  it("with no note at all, the process gone takes them out at the first reading, and says so", async () => {
    const h = feedOf(
      {
        main:
          ask("vai", 2 * H) +
          command("t1", "bmorto", 2 * H) +
          agent("t2", A, 2 * H),
        [`agent-${A}`]: working,
      },
      { live: nobody },
    );
    const seen: string[][] = [];
    h.feed.subscribe(() => seen.push(nowOf(h.feed.getSnapshot())));
    const snap = await h.pass(0);
    // Not for one frame: the first list is already right.
    expect(seen.flat()).toEqual([]);
    expect(snap.stages.map((s) => [s.agent, s.status, s.unproved])).toEqual([
      [`agent-${A}`, "stale", undefined],
      ["task-bmorto", "stale", undefined],
    ]);
  });

  it("one seen alive leaves at the second listing without it; a late note says how it ended", async () => {
    const state = { live: alive("b1") };
    const files = { main: ask("vai", 2 * H) + command("t1", "b1", 2 * H) };
    const h = feedOf(files, state);
    expect(nowOf(await h.pass(0))).toEqual(["task-b1"]);
    state.live = alive();
    expect(nowOf(await h.pass(4000))).toEqual(["task-b1"]);
    expect(nowOf(await h.pass(4000))).toEqual([]);
    expect(h.feed.getSnapshot().stages[0].status).toBe("stale");
    files.main += NOTES.anexo("b1", "completed");
    const snap = await h.pass(1000);
    expect(snap.stages).toEqual([]);
    expect(snap.items.find((i) => i.tool === "Bash")?.status).toBe("done");
  });

  it("an event of a monitor does not end it", async () => {
    const h = feedOf(
      {
        main:
          ask("vai", 2 * H) +
          use(
            "t1",
            "Monitor",
            { command: "tail -f x", description: "Vigia" },
            2 * H,
          ) +
          answer(
            "t1",
            { taskId: "bmon", timeoutMs: 9 * H, persistent: false },
            2 * H,
          ) +
          NOTES.anexo("bmon", null),
      },
      { live: { ...nobody, drivers: [driver(5 * H, [NOW - 2 * H])] } },
    );
    expect(nowOf(await h.pass(0))).toEqual(["task-bmon"]);
  });

  it("where nothing can say, it stays and says it, out of the count", async () => {
    for (const [live, extra] of [
      [null, {}],
      [{ ...nobody, known: false }, {}],
      [nobody, { away: true }],
    ] as const) {
      const h = feedOf(
        { main: ask("vai", 2 * H) + command("t1", "b1", 2 * H) },
        { live },
        extra,
      );
      const snap = await h.pass(0);
      expect(nowOf(snap)).toEqual(["task-b1"]);
      expect(snap.stages[0]).toMatchObject({ status: "stale", unproved: true });
      expect(snap.backgroundAgents).toBe(0);
    }
  });

  it("commands of an agent and of an agent of that agent are cards, each with whose it is; one of another session is not", async () => {
    const h = feedOf(
      {
        main: ask("vai", 2 * H) + agent("t1", A, 2 * H),
        [`agent-${A}`]:
          ask("faça", 2 * H) +
          command("c1", "bfilho", 2 * H) +
          agent("c2", B, 2 * H),
        [`agent-${B}`]: ask("faça", 2 * H) + command("d1", "bneto", 2 * H),
      },
      {
        live: {
          ...alive("bfilho", "bneto", "bsolto"),
          tasks: [
            ...alive("bfilho", "bneto", "bsolto").tasks,
            { id: "balheio", session: OTHER, started_ms: 1, foreground: false },
          ],
        },
      },
    );
    const snap = await h.pass(0);
    const owner = (id: string) =>
      snap.stages.find((s) => s.agent === id)?.worker?.owner;
    expect(owner("task-bfilho")).toBe(`agent-${A}`);
    expect(owner("task-bneto")).toBe(`agent-${B}`);
    // Alive under this session with no call read: shown all the same.
    expect(nowOf(snap)).toContain("task-bsolto");
    expect(nowOf(snap)).not.toContain("task-balheio");
    expect(nowOf(snap)).toHaveLength(5);
  });

  it("three hundred agents alive are three hundred cards within seconds", async () => {
    const hex = (i: number) => `a${i.toString(16).padStart(16, "0")}`;
    const files: Record<string, string> = { main: ask("vai", 2 * H) };
    for (let i = 0; i < 300; i++) {
      files.main += agent(`t${i}`, hex(i), 2 * H);
      files[`agent-${hex(i)}`] = working;
    }
    const h = feedOf(files, { live: alive() });
    let ticks = 0;
    while (ticks < 20 && h.feed.getSnapshot().stages.length < 300) {
      await h.pass(1000);
      ticks++;
    }
    expect(ticks).toBeLessThanOrEqual(5);
    expect(nowOf(h.feed.getSnapshot())).toHaveLength(300);
    expect(h.feed.getSnapshot().backgroundAgents).toBe(300);
  });

  it("the watch of a tab nobody opened tells a silent agent alive from a dead one", async () => {
    const files = {
      main: ask("vai", 2 * H) + agent("t1", A, 2 * H),
      [`agent-${A}`]: working,
    };
    for (const [live, state] of [
      [alive(), "live"],
      [nobody, "open"],
    ] as const) {
      const h = feedOf(files, { live }, {}, { watch: true });
      await h.pass(0);
      expect(h.feed.work()).toMatchObject({ state });
    }
  });
});
