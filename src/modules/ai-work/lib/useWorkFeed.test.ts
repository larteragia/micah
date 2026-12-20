import { describe, expect, it } from "vitest";
import { splitZones } from "./layout";
import {
  AGENTS_PER_TICK,
  type FeedSnapshot,
  MAX_CHAIN,
  type SubagentInfo,
  type TailChunk,
  type TailReader,
  WorkFeed,
} from "./useWorkFeed";

const SESSION = "37d07171-f30c-4c89-bead-defad0085523";
const OLD = "11111111-2222-3333-4444-555555555555";
const AGENT = "agent-ae0f48925f8d67260";

const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const ts = (n: number) => `2026-12-08T18:42:${String(n).padStart(2, "0")}.000Z`;
const at = (n: number) => Date.parse(ts(n));
const MIN = 60_000;

/** What the listing says of a sub-agent; no time and no `finished` unless given. */
const info = (
  agent_id: string,
  size_bytes: number,
  tool_use_id: string | null = null,
  times: {
    mtime_ms?: number;
    finished?: boolean | null;
    meta_mtime_ms?: number | null;
  } = {},
): SubagentInfo => ({
  agent_id,
  size_bytes,
  mtime_ms: times.mtime_ms ?? 0,
  tool_use_id,
  finished: times.finished ?? null,
  meta_mtime_ms: times.meta_mtime_ms ?? null,
});
const toolUse = (id: string, name: string, input: unknown, n = 1) =>
  line({
    type: "assistant",
    timestamp: ts(n),
    message: {
      role: "assistant",
      model: "glm-5.4",
      stop_reason: "tool_use",
      content: [{ type: "tool_use", id, name, input }],
    },
  });
const toolResult = (
  id: string,
  content: unknown,
  extra: Record<string, unknown> = {},
  n = 2,
) =>
  line({
    type: "user",
    timestamp: ts(n),
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content }],
    },
    ...extra,
  });
const endTurn = (n = 3) =>
  line({
    type: "assistant",
    timestamp: ts(n),
    message: {
      role: "assistant",
      model: "glm-5.4",
      stop_reason: "end_turn",
      content: [{ type: "text", text: "pronto" }],
    },
  });
const endTurnSilently = (n = 3) =>
  line({
    type: "assistant",
    timestamp: ts(n),
    message: {
      role: "assistant",
      model: "glm-5.4",
      stop_reason: "end_turn",
      content: [],
    },
  });

const CHUNK = 256 * 1024;

/** Stands in for the Rust reader: same offset contract, same 256 KB blocks. */
type File = { data: string; total?: number; mtime_ms?: number };

function fakeReader(files: Map<string, File>, listed: SubagentInfo[] = []) {
  const calls: Array<[string, number | null, string | null]> = [];
  const counted = { lists: 0 };
  const reader: TailReader = {
    tail: async (sessionId, offset, agent) => {
      calls.push([sessionId, offset, agent]);
      const file = files.get(`${sessionId}/${agent ?? "main"}`);
      if (!file)
        return {
          found: false,
          data: "",
          next_offset: 0,
          has_more: false,
          clipped: false,
          total: 0,
        };
      const len = file.data.length;
      const start =
        offset === null ? Math.max(0, len - CHUNK) : offset <= len ? offset : 0;
      const take = Math.min(len - start, CHUNK);
      const data = file.data.slice(start, start + take);
      const next = start + data.length;
      return {
        found: true,
        data,
        next_offset: next,
        has_more: next < len,
        // The reader's word for "not the start", as the real one gives it.
        clipped: (file.total ?? len) - take > 0,
        total: file.total ?? len,
        mtime_ms: file.mtime_ms,
      } satisfies TailChunk;
    },
    subagents: async () => {
      counted.lists++;
      return listed;
    },
  };
  return { reader, calls, counted };
}

const last = <T>(items: T[]): T | undefined => items[items.length - 1];

/** A feed over fake files. The clock starts at the epoch unless the test gives it a time. */
function harness(
  files: Map<string, File>,
  listed: SubagentInfo[] = [],
  now?: number,
) {
  const { reader, calls, counted } = fakeReader(files, listed);
  let clock = now ?? 1_000_000;
  const snapshots: FeedSnapshot[] = [];
  const feed = new WorkFeed(reader, () => clock);
  feed.subscribe(() => snapshots.push(feed.getSnapshot()));
  return {
    feed,
    calls,
    snapshots,
    /** `tail` calls that read a sub-agent's transcript. */
    agentCalls: () => calls.filter((c) => c[2] !== null).length,
    lists: () => counted.lists,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("WorkFeed", () => {
  it("reads a session from its first byte, however many blocks it takes, in one poll", async () => {
    const padding = line({
      type: "assistant",
      timestamp: ts(0),
      message: {
        role: "assistant",
        content: [{ type: "text", text: "p".repeat(200_000) }],
      },
    });
    const data =
      line({
        type: "user",
        timestamp: ts(0),
        message: { role: "user", content: "primeiro pedido" },
      }) +
      padding.repeat(4) +
      toolUse("t9", "Read", { file_path: "/r/z.ts" }, 9);
    const h = harness(new Map([[`${SESSION}/main`, { data }]]));
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(snap.phase).toBe("live");
    expect(snap.items[0].kind).toBe("prompt");
    expect(snap.items[snap.items.length - 1]?.title).toBe("Leu z.ts");
    expect(snap.truncated).toBe(false);
    expect(snap.sessionId).toBe(SESSION);
    expect(snap.lastActivityAt).toBe(1_000_000);
  });

  it("a line cut by a block boundary waits for the rest of it", async () => {
    const whole = toolUse("t1", "Bash", { command: "ls" });
    const files = new Map([[`${SESSION}/main`, { data: whole.slice(0, 20) }]]);
    const h = harness(files);
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(h.feed.getSnapshot().items).toEqual([]);
    files.set(`${SESSION}/main`, { data: whole });
    h.calls.length = 0;
    await h.feed.tick();
    // only the bytes after the cut cross the reader
    expect(h.calls).toEqual([[SESSION, 20, null]]);
    expect(h.feed.getSnapshot().items.map((i) => i.title)).toEqual([
      "Rodou ls",
    ]);
  });

  it("asks only for the bytes it has not read", async () => {
    const data = toolUse("t1", "Bash", { command: "ls" });
    const h = harness(new Map([[`${SESSION}/main`, { data }]]));
    h.feed.start(SESSION);
    await h.feed.tick();
    h.calls.length = 0;
    await h.feed.tick();
    expect(h.calls).toEqual([[SESSION, data.length, null]]);
  });

  it("a session whose transcript is not there is missing, never another session", async () => {
    const h = harness(new Map());
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(h.feed.getSnapshot()).toMatchObject({
      phase: "missing",
      sessionId: SESSION,
      items: [],
    });
  });

  it("a transcript that was replaced is read again from its start", async () => {
    const files = new Map([
      [
        `${SESSION}/main`,
        { data: toolUse("t1", "Read", { file_path: "/r/old.ts" }) },
      ],
    ]);
    const h = harness(files);
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(h.feed.getSnapshot().items.map((i) => i.title)).toEqual([
      "Leu old.ts",
    ]);
    files.set(`${SESSION}/main`, {
      data: toolUse("t2", "Read", { file_path: "/n.ts" }),
    });
    await h.feed.tick();
    expect(h.feed.getSnapshot().items.map((i) => i.title)).toEqual([
      "Leu n.ts",
    ]);
  });

  it("an oversized session starts at the cap and says so", async () => {
    const h = harness(
      new Map([
        [
          `${SESSION}/main`,
          {
            data: `${line({ type: "user", timestamp: ts(1), message: { role: "user", content: "corte" } })}${toolUse("t2", "Read", { file_path: "/r/z.ts" }, 2)}`,
            total: 70 * 1024 * 1024,
          },
        ],
      ]),
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(snap.truncated).toBe(true);
    expect(h.calls[1][1]).toBeGreaterThan(0);
    expect(snap.items[snap.items.length - 1]?.title).toBe("Leu z.ts");
  });

  it("switching sessions drops a read of the previous one that lands late", async () => {
    let release: (v: TailChunk) => void = () => {};
    const slow: TailReader = {
      tail: async (sessionId) => {
        if (sessionId === "11111111-2222-3333-4444-555555555555") {
          return new Promise<TailChunk>((resolve) => {
            release = resolve;
          });
        }
        return {
          found: true,
          data: toolUse("t1", "Read", { file_path: "/r/nova.ts" }),
          next_offset: 999,
          has_more: false,
          clipped: false,
          total: 999,
        };
      },
      subagents: async () => [],
    };
    const feed = new WorkFeed(slow);
    const OLD = "11111111-2222-3333-4444-555555555555";
    feed.start(OLD);
    const pending = feed.tick();
    feed.start(SESSION);
    await feed.tick();
    release({
      found: true,
      data: toolUse("t9", "Read", { file_path: "/r/velha.ts" }),
      next_offset: 999,
      has_more: false,
      clipped: false,
      total: 999,
    });
    await pending;
    expect(feed.getSnapshot().items.map((i) => i.title)).toEqual([
      "Leu nova.ts",
    ]);
    expect(feed.getSnapshot().sessionId).toBe(SESSION);
  });

  it("a reader failure keeps the last good list and flags the state", async () => {
    let fail = false;
    const reader: TailReader = {
      tail: async () => {
        if (fail) throw new Error("io");
        return {
          found: true,
          data: toolUse("t1", "Read", { file_path: "/r/a.ts" }),
          next_offset: 999,
          has_more: false,
          clipped: false,
          total: 999,
        };
      },
      subagents: async () => [],
    };
    const feed = new WorkFeed(reader);
    feed.start(SESSION);
    await feed.tick();
    expect(feed.getSnapshot().phase).toBe("live");
    fail = true;
    await feed.tick();
    expect(feed.getSnapshot()).toMatchObject({ phase: "error", error: "io" });
    expect(feed.getSnapshot().items).toHaveLength(1);
  });

  it("stop empties the panel and no read happens afterwards", async () => {
    const h = harness(
      new Map([
        [
          `${SESSION}/main`,
          { data: toolUse("t1", "Read", { file_path: "/r/a.ts" }) },
        ],
      ]),
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    h.feed.stop();
    h.calls.length = 0;
    await h.feed.tick();
    expect(h.calls).toEqual([]);
    expect(h.feed.getSnapshot().phase).toBe("idle");
  });

  it("two ticks at once do not read the file twice", async () => {
    const h = harness(
      new Map([
        [
          `${SESSION}/main`,
          { data: toolUse("t1", "Read", { file_path: "/r/a.ts" }) },
        ],
      ]),
    );
    h.feed.start(SESSION);
    await Promise.all([h.feed.tick(), h.feed.tick()]);
    expect(h.calls.filter((c) => c[2] === null)).toHaveLength(1);
  });
});

describe("WorkFeed with sub-agents", () => {
  const parent = `${toolUse("a1", "Agent", { description: "Revisa o plano", prompt: "revise o plano", run_in_background: true })}${toolResult("a1", "lançado", { toolUseResult: { agentId: AGENT, status: "async_launched" } })}`;
  const child = `${line({ type: "user", timestamp: ts(1), message: { role: "user", content: "revise o plano" } })}${toolUse("c1", "Read", { file_path: "/r/p.ts" }, 2)}${toolResult("c1", "ok", {}, 3)}${endTurn(4)}`;
  const working = child.replace(endTurn(4), "");
  const agentId = (i: number) => `agent-${String(i).padStart(8, "0")}aaaa`;

  /** `n` sub-agents on disk and in the listing, each with its transcript's exact size. */
  function crowd(
    files: Map<string, File>,
    n: number,
    data: (i: number) => string = (i) =>
      child.replace("revise o plano", `tarefa ${i}`),
  ): SubagentInfo[] {
    return Array.from({ length: n }, (_, i) => {
      const text = data(i);
      files.set(`${SESSION}/${agentId(i)}`, { data: text });
      return info(agentId(i), text.length, null);
    });
  }

  const padding = line({
    type: "assistant",
    timestamp: ts(5),
    message: {
      role: "assistant",
      content: [{ type: "text", text: "p".repeat(200_000) }],
    },
  });
  /** A transcript over two blocks. */
  const big = (i: number) =>
    `${child.replace("revise o plano", `tarefa ${i}`)}${padding.repeat(2)}`;

  it("lists the sub-agent, reads it and ties its rows to the delegation by agent id", async () => {
    const h = harness(
      new Map([
        [`${SESSION}/main`, { data: parent }],
        [`${SESSION}/${AGENT}`, { data: child }],
      ]),
      [info(AGENT, 10)],
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    // The sub-agent finished its turn: nothing is running in the background.
    expect(snap.backgroundAgents).toBe(0);
    const rows = snap.items.map((i) => [i.title, i.status, i.parent ?? null]);
    expect(rows[0]).toEqual(["Agent(Revisa o plano)", "done", null]);
    expect(rows[1]).toEqual(["Pedido: revise o plano", "done", "main:0"]);
    expect(rows[2]).toEqual(["Leu p.ts", "done", "main:0"]);
    expect(snap.items[1].id).toBe(`${AGENT}:0`);
    expect(h.calls.some((c) => c[2] === AGENT)).toBe(true);
  });

  it("ties by the meta file's toolUseId, then by the prompt when neither names the agent", async () => {
    const byMeta = harness(
      new Map([
        [
          `${SESSION}/main`,
          { data: toolUse("a1", "Agent", { description: "X", prompt: "p1" }) },
        ],
        [
          `${SESSION}/${AGENT}`,
          { data: child.replace("revise o plano", "p1") },
        ],
      ]),
      [info(AGENT, 1, "a1")],
    );
    byMeta.feed.start(SESSION);
    await byMeta.feed.tick();
    expect(last(byMeta.feed.getSnapshot().items)?.parent).toBe("main:0");

    const byPrompt = harness(
      new Map([
        [
          `${SESSION}/main`,
          {
            data: toolUse("a1", "Agent", {
              description: "X",
              prompt: "revise o plano",
            }),
          },
        ],
        [`${SESSION}/${AGENT}`, { data: child }],
      ]),
      [info(AGENT, 1)],
    );
    byPrompt.feed.start(SESSION);
    await byPrompt.feed.tick();
    expect(last(byPrompt.feed.getSnapshot().items)?.parent).toBe("main:0");
  });

  it("a delegation whose sub-agent is still working reads as running", async () => {
    const h = harness(
      new Map([
        [`${SESSION}/main`, { data: parent }],
        [`${SESSION}/${AGENT}`, { data: working }],
      ]),
      [info(AGENT, 1)],
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(h.feed.getSnapshot().items[0]).toMatchObject({
      title: "Agent(Revisa o plano)",
      status: "running",
    });
    expect(h.feed.getSnapshot().backgroundAgents).toBe(1);
  });

  it("rows the sub-agent writes AFTER the tie keep the tie", async () => {
    const files = new Map([
      [`${SESSION}/main`, { data: parent }],
      [
        `${SESSION}/${AGENT}`,
        {
          data: working.slice(
            0,
            working.indexOf(toolResult("c1", "ok", {}, 3)),
          ),
        },
      ],
    ]);
    const h = harness(files, [info(AGENT, 1)]);
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(h.feed.getSnapshot().backgroundAgents).toBe(1);
    files.set(`${SESSION}/${AGENT}`, {
      data: `${working}${toolUse("c9", "Edit", { file_path: "/r/q.ts" }, 9)}`,
    });
    await h.feed.tick();
    const rows = h.feed.getSnapshot().items;
    expect(rows[rows.length - 1]).toMatchObject({
      title: "Editou q.ts",
      parent: "main:0",
      agent: AGENT,
    });
    // The rows read before the growth keep their agent as well.
    expect(rows.filter((r) => r.id.startsWith(`${AGENT}:`))).toHaveLength(3);
    for (const r of rows) {
      expect(r.agent).toBe(r.id.startsWith(`${AGENT}:`) ? AGENT : undefined);
    }
    expect(h.feed.getSnapshot().stages).toEqual([
      expect.objectContaining({
        agent: AGENT,
        delegation: "main:0",
        title: "Agent(Revisa o plano)",
        status: "running",
      }),
    ]);
  });

  it("every sub-agent listed gets a stage of its own", async () => {
    const OTHER = "agent-be0f48925f8d67260";
    const main = `${parent}${toolUse("a2", "Agent", { description: "Escreve testes", prompt: "escreva testes" }, 5)}${toolResult("a2", "lançado", { toolUseResult: { agentId: OTHER, status: "async_launched" } }, 6)}`;
    const h = harness(
      new Map([
        [`${SESSION}/main`, { data: main }],
        [`${SESSION}/${AGENT}`, { data: child }],
        [
          `${SESSION}/${OTHER}`,
          { data: child.replace("revise o plano", "escreva testes") },
        ],
      ]),
      [info(AGENT, 1), info(OTHER, 1)],
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    const stages = snap.stages.map((s) => [
      s.agent,
      s.delegation,
      s.title,
      s.status,
    ]);
    // Both are settled (their turns ended), so the oldest comes first.
    expect(stages).toEqual([
      [AGENT, "main:0", "Agent(Revisa o plano)", "done"],
      [OTHER, "main:1", "Agent(Escreve testes)", "done"],
    ]);
    expect(snap.stages.map((s) => s.items.map((i) => i.id))).toEqual([
      [`${AGENT}:0`, `${AGENT}:1`, `${AGENT}:2`],
      [`${OTHER}:0`, `${OTHER}:1`, `${OTHER}:2`],
    ]);
    // The main list keeps only the main session's rows.
    expect(snap.items.filter((i) => !i.agent).map((i) => i.id)).toEqual([
      "main:0",
      "main:1",
    ]);
  });

  it("a poll that reads nothing new does not rebuild the snapshot", async () => {
    const h = harness(
      new Map([
        [
          `${SESSION}/main`,
          { data: toolUse("t1", "Read", { file_path: "/r/a.ts" }) },
        ],
      ]),
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    await h.feed.tick();
    const before = h.snapshots.length;
    const snapshot = h.feed.getSnapshot();
    await h.feed.tick();
    expect(h.snapshots).toHaveLength(before);
    expect(h.feed.getSnapshot()).toBe(snapshot);
  });

  it("a poll left over from a switched session does not let two polls overlap", async () => {
    let release: (v: TailChunk) => void = () => {};
    const reads: string[] = [];
    const slow: TailReader = {
      tail: async (sessionId) => {
        reads.push(sessionId);
        if (sessionId === OLD)
          return new Promise<TailChunk>((resolve) => {
            release = resolve;
          });
        return {
          found: true,
          data: "",
          next_offset: 5,
          has_more: false,
          clipped: false,
          total: 5,
        };
      },
      subagents: async () => [],
    };
    const feed = new WorkFeed(slow);
    feed.start(OLD);
    const pending = feed.tick();
    feed.start(SESSION);
    await feed.tick();
    release({
      found: true,
      data: "",
      next_offset: 5,
      has_more: false,
      clipped: false,
      total: 5,
    });
    await pending;
    reads.length = 0;
    await Promise.all([feed.tick(), feed.tick()]);
    expect(reads).toEqual([SESSION]);
  });

  it("a first block with accents is not mistaken for a partial file", async () => {
    const data = line({
      type: "user",
      timestamp: ts(1),
      message: { role: "user", content: "olá ação" },
    });
    const h = harness(new Map([[`${SESSION}/main`, { data }]]));
    h.feed.start(SESSION);
    await h.feed.tick();
    // one read for the size, none to go back to the start
    expect(h.calls.map((c) => c[1])).toEqual([null]);
    expect(h.feed.getSnapshot().items).toHaveLength(1);
  });

  it("a sub-agent that is gone from disk stops counting and is not read again", async () => {
    const files = new Map([
      [`${SESSION}/main`, { data: parent }],
      [`${SESSION}/${AGENT}`, { data: working }],
    ]);
    const h = harness(files, [info(AGENT, 1)]);
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(h.feed.getSnapshot().backgroundAgents).toBe(1);
    files.delete(`${SESSION}/${AGENT}`);
    h.advance(10_000);
    await h.feed.tick();
    expect(h.feed.getSnapshot().backgroundAgents).toBe(0);
  });

  it("sub-agents are listed on a slow cadence, not on every poll", async () => {
    const files = new Map([[`${SESSION}/main`, { data: parent }]]);
    const counted = { tail: 0, lists: 0 };
    const { reader, calls } = fakeReader(files);
    const counting: TailReader = {
      tail: (...args) => {
        counted.tail++;
        return reader.tail(...args);
      },
      subagents: (...args) => {
        counted.lists++;
        return reader.subagents(...args);
      },
    };
    const clock = { now: 1_000_000 };
    const feed = new WorkFeed(counting, () => clock.now);
    feed.start(SESSION);
    await feed.tick();
    await feed.tick();
    await feed.tick();
    expect(counted.tail).toBe(3);
    expect(calls.filter((c) => c[2] === null)).toHaveLength(3);
    expect(counted.lists).toBe(1);
    clock.now += 10_000;
    await feed.tick();
    expect(counted.lists).toBe(2);
  });

  it("a result and a silent turn's end add no row, yet settle the sub-agent, count as activity and go out", async () => {
    const pending = working.slice(
      0,
      working.indexOf(toolResult("c1", "ok", {}, 3)),
    );
    const files = new Map([
      [`${SESSION}/main`, { data: parent }],
      [`${SESSION}/${AGENT}`, { data: pending }],
    ]);
    const h = harness(files, [info(AGENT, pending.length)]);
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(h.feed.getSnapshot()).toMatchObject({
      backgroundAgents: 1,
      lastActivityAt: 1_000_000,
    });
    expect(last(h.feed.getSnapshot().items)).toMatchObject({
      title: "Leu p.ts",
      status: "running",
    });

    // The call's result, then a turn that ends without a word: neither adds a row.
    files.set(`${SESSION}/${AGENT}`, {
      data: `${pending}${toolResult("c1", "ok", {}, 3)}${endTurnSilently(4)}`,
    });
    h.advance(5000);
    const before = h.snapshots.length;
    await h.feed.tick();
    expect(h.snapshots).toHaveLength(before + 1);
    expect(h.feed.getSnapshot()).toMatchObject({
      backgroundAgents: 0,
      lastActivityAt: 1_005_000,
    });
    expect(h.feed.getSnapshot().items.map((i) => [i.title, i.status])).toEqual([
      ["Agent(Revisa o plano)", "done"],
      ["Pedido: revise o plano", "done"],
      ["Leu p.ts", "done"],
    ]);
    expect(h.feed.getSnapshot().stages[0]).toMatchObject({
      agent: AGENT,
      status: "done",
    });
  });

  it("an agent launched by a sub-agent hangs under the call in that sub-agent's transcript", async () => {
    const INNER = "agent-ce0f48925f8d67260";
    const outer = `${line({ type: "user", timestamp: ts(1), message: { role: "user", content: "revise o plano" } })}${toolUse("c1", "Agent", { description: "Confere os testes", prompt: "confira os testes", run_in_background: true }, 2)}${toolResult("c1", "lançado", { toolUseResult: { agentId: INNER, status: "async_launched" } }, 3)}${endTurn(4)}`;
    const files = new Map([
      [`${SESSION}/main`, { data: parent }],
      [`${SESSION}/${AGENT}`, { data: outer }],
      [
        `${SESSION}/${INNER}`,
        { data: child.replace("revise o plano", "confira os testes") },
      ],
    ]);
    // Whichever of the two the listing names first, the tie is made.
    for (const order of [
      [AGENT, INNER],
      [INNER, AGENT],
    ]) {
      const h = harness(files, [info(order[0], 1), info(order[1], 1)]);
      h.feed.start(SESSION);
      await h.feed.tick();
      const snap = h.feed.getSnapshot();
      expect(
        snap.items.filter((i) => i.agent === INNER).map((i) => i.parent),
        order.join(","),
      ).toEqual([`${AGENT}:1`, `${AGENT}:1`, `${AGENT}:1`]);
      expect(snap.stages.find((s) => s.agent === INNER)).toMatchObject({
        delegation: `${AGENT}:1`,
        title: "Agent(Confere os testes)",
        status: "done",
      });
      expect(snap.backgroundAgents).toBe(0);
    }

    // Still working: the inner agent keeps the outer one's call running.
    const h = harness(
      new Map([
        [`${SESSION}/main`, { data: parent }],
        [`${SESSION}/${AGENT}`, { data: outer }],
        [
          `${SESSION}/${INNER}`,
          { data: working.replace("revise o plano", "confira os testes") },
        ],
      ]),
      [info(AGENT, 1), info(INNER, 1)],
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(h.feed.getSnapshot().backgroundAgents).toBe(1);
    expect(
      h.feed.getSnapshot().items.find((i) => i.id === `${AGENT}:1`),
    ).toMatchObject({ title: "Agent(Confere os testes)", status: "running" });
    expect(h.feed.getSnapshot().stages.map((s) => [s.agent, s.status])).toEqual(
      [
        [INNER, "running"],
        [AGENT, "done"],
      ],
    );
  });

  it("a listing does not read again the agents it already read to the end", async () => {
    const files = new Map([[`${SESSION}/main`, { data: parent }]]);
    const h = harness(files, crowd(files, 20));
    h.feed.start(SESSION);
    for (let i = 0; i < 8; i++) {
      h.advance(1000);
      await h.feed.tick();
    }
    expect(h.feed.getSnapshot().stages).toHaveLength(20);

    h.calls.length = 0;
    h.advance(1000);
    await h.feed.tick();
    const common = h.agentCalls();
    const lists = h.lists();
    expect(common).toBeLessThanOrEqual(AGENTS_PER_TICK);

    h.calls.length = 0;
    h.advance(5000);
    await h.feed.tick();
    expect(h.lists()).toBe(lists + 1);
    expect(h.agentCalls()).toBe(common);
  });

  it("the main list goes out before the sub-agents, which are read within a budget per poll", async () => {
    const files = new Map([
      [
        `${SESSION}/main`,
        {
          data: `${line({ type: "user", timestamp: ts(1), message: { role: "user", content: "conserta a aba" } })}${parent}`,
        },
      ],
    ]);
    const listed = crowd(files, 10, big);
    const { reader } = fakeReader(files, listed);
    const snapshots: FeedSnapshot[] = [];
    let listOutBeforeAnyAgentRead: boolean | null = null;
    let blocks = 0;
    const feed = new WorkFeed(
      {
        tail: async (sessionId, offset, agent) => {
          if (agent !== null && listOutBeforeAnyAgentRead === null)
            listOutBeforeAnyAgentRead = snapshots.some((s) =>
              s.items.some((i) => i.kind === "prompt"),
            );
          const chunk = await reader.tail(sessionId, offset, agent);
          if (agent !== null && chunk.data !== "") blocks++;
          return chunk;
        },
        subagents: reader.subagents,
      },
      () => 1_000_000,
    );
    feed.subscribe(() => snapshots.push(feed.getSnapshot()));
    /** Blocks of a sub-agent's transcript that carried bytes. */
    const agentBlocks = () => blocks;

    feed.start(SESSION);
    await feed.tick();
    const stagesAfter: number[] = [feed.getSnapshot().stages.length];
    expect(agentBlocks()).toBe(MAX_CHAIN);
    expect(listOutBeforeAnyAgentRead).toBe(true);
    expect(feed.getSnapshot().items.map((i) => i.title)).toContain(
      "Pedido: conserta a aba",
    );

    for (let i = 0; i < 3; i++) {
      blocks = 0;
      await feed.tick();
      stagesAfter.push(feed.getSnapshot().stages.length);
      expect(agentBlocks()).toBeLessThanOrEqual(MAX_CHAIN);
    }
    // Three two-block agents per poll: they come in over the following ones.
    expect(stagesAfter).toEqual([3, 6, 9, 10]);
  });

  it("a finished agent whose transcript grew again is read ahead of the finished ones' turn", async () => {
    const files = new Map([[`${SESSION}/main`, { data: parent }]]);
    const listed = crowd(files, 12);
    const h = harness(files, listed);
    h.feed.start(SESSION);
    await h.feed.tick();
    h.advance(1000);
    await h.feed.tick();
    h.advance(1000);
    await h.feed.tick();
    expect(h.feed.getSnapshot().stages).toHaveLength(12);

    // The listing brings three new long agents, which use up the whole
    // budget, and a new row on the last of the known ones, listed after them.
    const grown = agentId(11);
    const grownData = `${child.replace("revise o plano", "tarefa 11")}${toolUse("c7", "Edit", { file_path: "/r/q.ts" }, 7)}`;
    files.set(`${SESSION}/${grown}`, { data: grownData });
    listed[11].size_bytes = grownData.length;
    for (let i = 12; i < 15; i++) {
      files.set(`${SESSION}/${agentId(i)}`, { data: big(i) });
      listed.push(info(agentId(i), big(i).length, null));
    }
    listed.push(...listed.splice(11, 1));
    h.calls.length = 0;
    h.advance(5000);
    await h.feed.tick();
    expect(h.lists()).toBe(2);
    expect(h.agentCalls()).toBe(MAX_CHAIN);
    expect(h.feed.getSnapshot().stages).toHaveLength(15);
    expect(
      h.feed
        .getSnapshot()
        .items.filter((i) => i.agent === grown)
        .map((i) => i.title),
    ).not.toContain("Editou q.ts");

    // Next poll, with no listing: the grown one is the first agent read.
    h.calls.length = 0;
    h.advance(1000);
    await h.feed.tick();
    expect(h.lists()).toBe(2);
    expect(h.calls.find((c) => c[2] !== null)?.[2]).toBe(grown);
    expect(
      h.feed
        .getSnapshot()
        .items.filter((i) => i.agent === grown)
        .map((i) => i.title),
    ).toContain("Editou q.ts");
  });

  it("rows of a sub-agent reach every snapshot as the same objects", async () => {
    const files = new Map([
      [`${SESSION}/main`, { data: parent }],
      [`${SESSION}/${AGENT}`, { data: working }],
    ]);
    const h = harness(files, [info(AGENT, 1)]);
    h.feed.start(SESSION);
    await h.feed.tick();
    const rows = h.feed.getSnapshot().items.filter((i) => i.agent === AGENT);
    expect(rows).toHaveLength(2);

    files.set(`${SESSION}/main`, {
      data: `${parent}${toolUse("t5", "Read", { file_path: "/r/b.ts" }, 5)}`,
    });
    await h.feed.tick();
    const again = h.feed.getSnapshot().items.filter((i) => i.agent === AGENT);
    expect(again).toHaveLength(rows.length);
    for (let i = 0; i < rows.length; i++) expect(again[i]).toBe(rows[i]);
  });

  it("a meta file pointing at a call that is not a delegation ties nothing", async () => {
    const h = harness(
      new Map([
        [
          `${SESSION}/main`,
          {
            data: `${toolUse("t1", "Read", { file_path: "/r/a.ts" }, 1)}${toolResult("t1", "ok", {}, 2)}`,
          },
        ],
        [`${SESSION}/${AGENT}`, { data: child }],
      ]),
      [info(AGENT, child.length, "t1")],
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(snap.items.filter((i) => i.agent === AGENT)).toHaveLength(3);
    for (const row of snap.items.filter((i) => i.agent === AGENT))
      expect(row.parent).toBeUndefined();
    expect(snap.stages[0]).toMatchObject({
      agent: AGENT,
      delegation: null,
      title: "Sub-agente ae0f4892",
      status: "done",
    });
  });

  // -----------------------------------------------------------------------
  // The state of an agent, from what the data says (never from arrival)
  // -----------------------------------------------------------------------

  /** The harness's end-of-agent note, as the real session writes it: the id without `agent-`. */
  const TASK = AGENT.slice("agent-".length);
  const notice = (status: string, n: number, taskId = TASK) =>
    line({
      type: "user",
      timestamp: ts(n),
      message: {
        role: "user",
        content: `<task-notification>\n<task-id>${taskId}</task-id>\n<status>${status}</status>\n<summary>x</summary>\n</task-notification>`,
      },
    });
  const interruptedNote = (n: number) =>
    line({
      type: "user",
      timestamp: ts(n),
      message: { role: "user", content: "[Request interrupted by user]" },
    });
  const stopCall = (n: number, taskId = TASK) =>
    toolUse("stop1", "TaskStop", { task_id: taskId }, n);
  const STOPPED = `Successfully stopped task: ${TASK} (Revisa o plano)`;
  const stopWorked = (n: number, taskId = TASK) =>
    toolResult(
      "stop1",
      JSON.stringify({
        message: `Successfully stopped task: ${taskId} (Revisa o plano)`,
        task_id: taskId,
      }),
      {
        toolUseResult: {
          message: STOPPED,
          task_id: taskId,
          task_type: "local_bash",
        },
      },
      n,
    );
  const stopFailed = (n: number) =>
    line({
      type: "user",
      timestamp: ts(n),
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "stop1",
            content: "Could not stop task: not found",
            is_error: true,
          },
        ],
      },
      toolUseResult: {
        message: "Could not stop task: not found",
        task_id: TASK,
      },
    });
  /** `ts(n)` moved `minutes` ahead. */
  const later = (n: number, minutes: number) =>
    new Date(at(n) + minutes * MIN).toISOString();
  const callAt = (
    id: string,
    name: string,
    input: unknown,
    timestamp: string,
    message?: string,
  ) =>
    line({
      type: "assistant",
      timestamp,
      message: {
        id: message,
        role: "assistant",
        model: "glm-5.4",
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id, name, input }],
      },
    });
  const resultAt = (id: string, timestamp: string) =>
    line({
      type: "user",
      timestamp,
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: id, content: "ok" }],
      },
    });
  const turnEndsAt = (timestamp: string) =>
    line({
      type: "assistant",
      timestamp,
      message: {
        role: "assistant",
        model: "glm-5.4",
        stop_reason: "end_turn",
        content: [{ type: "text", text: "pronto" }],
      },
    });
  /** The sub-agent's transcript up to its call, whose result never came. */
  const pending = working.slice(
    0,
    working.indexOf(toolResult("c1", "ok", {}, 3)),
  );
  const row = (snap: FeedSnapshot, id: string) =>
    snap.items.find((i) => i.id === id);
  const stoppedSession = () =>
    new Map<string, File>([
      [`${SESSION}/main`, { data: `${parent}${notice("stopped", 7)}` }],
      [`${SESSION}/${AGENT}`, { data: pending }],
    ]);

  it("an agent the session says was stopped is interrupted: its card, its delegation and its waiting row", async () => {
    const h = harness(stoppedSession(), [info(AGENT, pending.length)]);
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(snap.stages).toEqual([
      expect.objectContaining({
        agent: AGENT,
        delegation: "main:0",
        title: "Agent(Revisa o plano)",
        status: "interrupted",
      }),
    ]);
    expect(snap.stages[0]).not.toHaveProperty("staleHours");
    expect(row(snap, "main:0")).toMatchObject({
      title: "Agent(Revisa o plano)",
      status: "interrupted",
    });
    expect(row(snap, `${AGENT}:1`)).toMatchObject({
      title: "Leu p.ts",
      status: "interrupted",
    });
    expect(row(snap, `${AGENT}:0`)?.status).toBe("done");
    expect(snap.backgroundAgents).toBe(0);
    // The same by the note that it was interrupted, at the end of its own transcript.
    const own = harness(
      new Map<string, File>([
        [`${SESSION}/main`, { data: parent }],
        [`${SESSION}/${AGENT}`, { data: `${pending}${interruptedNote(4)}` }],
      ]),
      [info(AGENT, pending.length)],
    );
    own.feed.start(SESSION);
    await own.feed.tick();
    expect(own.feed.getSnapshot().stages[0]).toMatchObject({
      agent: AGENT,
      status: "interrupted",
    });
    expect(own.feed.getSnapshot().backgroundAgents).toBe(0);
  });

  it("stopped by a TaskStop that worked; one that failed, or that names another task, leaves it running", async () => {
    const run = async (main: string) => {
      const h = harness(
        new Map<string, File>([
          [`${SESSION}/main`, { data: main }],
          [`${SESSION}/${AGENT}`, { data: pending }],
        ]),
        [info(AGENT, pending.length)],
      );
      h.feed.start(SESSION);
      await h.feed.tick();
      const snap = h.feed.getSnapshot();
      return [
        snap.stages[0]?.status,
        row(snap, "main:0")?.status,
        snap.backgroundAgents,
      ];
    };
    // The real case: the stop answered 17 s after the agent's last line.
    expect(await run(`${parent}${stopCall(7)}${stopWorked(8)}`)).toEqual([
      "interrupted",
      "interrupted",
      0,
    ]);
    expect(await run(`${parent}${stopCall(7)}${stopFailed(8)}`)).toEqual([
      "running",
      "running",
      1,
    ]);
    // The call still waiting says nothing yet.
    expect(await run(`${parent}${stopCall(7)}`)).toEqual([
      "running",
      "running",
      1,
    ]);
    // Another agent's stop, and a notification of a status nobody knows.
    expect(
      await run(
        `${parent}${stopCall(7, "ff48925f8d672600")}${stopWorked(8, "ff48925f8d672600")}`,
      ),
    ).toEqual(["running", "running", 1]);
    expect(await run(`${parent}${notice("killed", 7)}`)).toEqual([
      "running",
      "running",
      1,
    ]);
  });

  it("finished in the meta file: interrupted when its transcript ends with the note, done when its turn ended", async () => {
    const noted = harness(
      new Map<string, File>([
        [`${SESSION}/main`, { data: parent }],
        [`${SESSION}/${AGENT}`, { data: `${pending}${interruptedNote(4)}` }],
      ]),
      [
        info(AGENT, pending.length, null, {
          finished: true,
          meta_mtime_ms: at(9),
        }),
      ],
    );
    noted.feed.start(SESSION);
    await noted.feed.tick();
    expect(noted.feed.getSnapshot().stages[0]).toMatchObject({
      status: "interrupted",
    });
    expect(row(noted.feed.getSnapshot(), "main:0")?.status).toBe("interrupted");

    const ended = harness(
      new Map<string, File>([
        [`${SESSION}/main`, { data: parent }],
        [`${SESSION}/${AGENT}`, { data: child }],
      ]),
      [
        info(AGENT, child.length, null, {
          finished: true,
          meta_mtime_ms: at(9),
        }),
      ],
    );
    ended.feed.start(SESSION);
    await ended.feed.tick();
    expect(ended.feed.getSnapshot().stages[0]).toMatchObject({
      status: "done",
    });

    // `finished: false` is no signal, and neither is a meta file with no time.
    const working2 = harness(
      new Map<string, File>([
        [`${SESSION}/main`, { data: parent }],
        [`${SESSION}/${AGENT}`, { data: pending }],
      ]),
      [
        info(AGENT, pending.length, null, {
          finished: false,
          meta_mtime_ms: at(9),
        }),
      ],
    );
    working2.feed.start(SESSION);
    await working2.feed.tick();
    expect(working2.feed.getSnapshot().stages[0]).toMatchObject({
      status: "running",
    });
  });

  it("a stop the agent wrote long after does not count: it is running again, and done once its turn ends", async () => {
    const files = stoppedSession();
    const listed = [info(AGENT, pending.length)];
    const h = harness(files, listed);
    const grow = async (more: string) => {
      const data = files.get(`${SESSION}/${AGENT}`)?.data ?? "";
      files.set(`${SESSION}/${AGENT}`, { data: data + more });
      await h.feed.tick();
      return h.feed.getSnapshot();
    };

    // One minute after the stop, to the second: the agent is still held stopped.
    h.feed.start(SESSION);
    files.set(`${SESSION}/${AGENT}`, {
      data: `${pending}${callAt("c9", "Edit", { file_path: "/r/q.ts" }, later(7, 1))}`,
    });
    await h.feed.tick();
    expect(h.feed.getSnapshot().stages[0]).toMatchObject({
      status: "interrupted",
    });

    // Two minutes after it: the agent went on, the stop is behind.
    const resumed = await grow(
      callAt("c10", "Read", { file_path: "/r/b.ts" }, later(7, 2)),
    );
    expect(resumed.stages[0]).toMatchObject({ status: "running" });
    expect(resumed.backgroundAgents).toBe(1);

    // ...and it ends like any other agent.
    const ended = await grow(
      `${resultAt("c10", later(7, 3))}${turnEndsAt(later(7, 4))}`,
    );
    expect(ended.stages[0]).toMatchObject({ status: "done" });
    expect(ended.backgroundAgents).toBe(0);
  });

  it("a call of the session left behind by a line of another message is interrupted", async () => {
    const h = harness(
      new Map<string, File>([
        [
          `${SESSION}/main`,
          {
            data: `${callAt("a", "Bash", { command: "ls" }, ts(1), "m1")}${callAt("b", "Read", { file_path: "/r/b.ts" }, ts(2), "m2")}${resultAt("b", ts(3))}`,
          },
        ],
      ]),
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(row(snap, "main:0")).toMatchObject({
      title: "Rodou ls",
      status: "interrupted",
    });
    expect(row(snap, "main:1")).toMatchObject({
      title: "Leu b.ts",
      status: "done",
    });
    expect(row(snap, "main:0")).not.toHaveProperty("staleHours");
  });

  it("a start in the middle of the file marks nothing", async () => {
    // The cut lands after a call: the call is never read, so the line of
    // another message that follows cannot mark it.
    const data = `${callAt("cut", "Bash", { command: "ls" }, ts(1), "m1")}${callAt("b", "Read", { file_path: "/r/b.ts" }, ts(2), "m2")}${resultAt("cut", ts(3))}`;
    const h = harness(
      new Map<string, File>([
        [`${SESSION}/main`, { data, total: 70 * 1024 * 1024 }],
      ]),
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(snap.truncated).toBe(true);
    expect(snap.items.map((i) => i.status)).toEqual(["running"]);
    expect(snap.items.map((i) => i.title)).toEqual(["Leu b.ts"]);
  });

  // -----------------------------------------------------------------------
  // Without activity: by the carimbo of the data, never by the arrival
  // -----------------------------------------------------------------------

  /** A pending call in the session and a sub-agent waiting for its result, both read to their end. */
  const quietFiles = (agentMtime?: number, mainMtime?: number) =>
    new Map<string, File>([
      [
        `${SESSION}/main`,
        {
          data: `${parent}${toolUse("t1", "Bash", { command: "sleep" }, 1)}`,
          mtime_ms: mainMtime,
        },
      ],
      [`${SESSION}/${AGENT}`, { data: pending, mtime_ms: agentMtime }],
    ]);

  it("an hour without a line makes the waiting call, the card and its delegation stale, out of every count", async () => {
    const h = harness(
      quietFiles(),
      [info(AGENT, pending.length)],
      at(3) + 61 * MIN,
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(row(snap, "main:1")).toMatchObject({
      status: "stale",
      staleHours: 1,
    });
    expect(row(snap, "main:0")).toMatchObject({
      title: "Agent(Revisa o plano)",
      status: "stale",
      staleHours: 1,
    });
    expect(row(snap, `${AGENT}:1`)).toMatchObject({
      status: "stale",
      staleHours: 1,
    });
    expect(row(snap, `${AGENT}:0`)?.status).toBe("done");
    expect(snap.stages[0]).toMatchObject({
      agent: AGENT,
      status: "stale",
      staleHours: 1,
    });
    expect(snap.backgroundAgents).toBe(0);
    // The fold was not touched: the states are derived at each publication.
    expect(h.feed.getSnapshot().stages[0]).toBe(snap.stages[0]);

    // Hours, whole: nine and a half hours without a line read "há 9 h".
    const late = harness(
      quietFiles(),
      [info(AGENT, pending.length)],
      at(2) + 9.5 * 60 * MIN,
    );
    late.feed.start(SESSION);
    await late.feed.tick();
    expect(late.feed.getSnapshot().stages[0]).toMatchObject({
      status: "stale",
      staleHours: 9,
    });
  });

  it("fifty-nine minutes is still running, and the state turns stale with the clock alone", async () => {
    const files = quietFiles();
    const h = harness(files, [info(AGENT, pending.length)], at(2) + 59 * MIN);
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(h.feed.getSnapshot().stages[0]).toMatchObject({ status: "running" });
    expect(h.feed.getSnapshot().backgroundAgents).toBe(1);

    // Two minutes pass and nothing is written: a poll that reads nothing still publishes.
    h.advance(2 * MIN);
    const before = h.snapshots.length;
    await h.feed.tick();
    expect(h.snapshots).toHaveLength(before + 1);
    expect(h.feed.getSnapshot().stages[0]).toMatchObject({
      status: "stale",
      staleHours: 1,
    });
    expect(row(h.feed.getSnapshot(), "main:1")).toMatchObject({
      status: "stale",
      staleHours: 1,
    });
    // Another poll that changes nothing does not publish again.
    const after = h.snapshots.length;
    await h.feed.tick();
    expect(h.snapshots).toHaveLength(after);

    // A line of the agent, now: it goes back to running, and its row with it.
    const now = at(2) + 61 * MIN;
    files.set(`${SESSION}/${AGENT}`, {
      data: `${pending}${callAt("c9", "Edit", { file_path: "/r/q.ts" }, new Date(now - MIN).toISOString())}`,
    });
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(snap.stages[0]).toMatchObject({ status: "running" });
    expect(snap.stages[0]).not.toHaveProperty("staleHours");
    expect(row(snap, "main:0")?.status).toBe("running");
    expect(snap.backgroundAgents).toBe(1);
  });

  it("the file's last write counts with the last line: whichever is newer", async () => {
    // The lines are five hours old; the file was written half an hour ago.
    const now = at(2) + 5 * 60 * MIN;
    const written = now - 30 * MIN;
    const fresh = harness(
      quietFiles(written, now),
      [info(AGENT, pending.length, null, { mtime_ms: written })],
      now,
    );
    fresh.feed.start(SESSION);
    await fresh.feed.tick();
    expect(fresh.feed.getSnapshot().stages[0]).toMatchObject({
      status: "running",
    });
    expect(row(fresh.feed.getSnapshot(), "main:1")?.status).toBe("running");

    // The same lines, a file nobody wrote to for an hour and a minute.
    const old = now - 61 * MIN;
    const stale = harness(
      quietFiles(old, old),
      [info(AGENT, pending.length, null, { mtime_ms: old })],
      now,
    );
    stale.feed.start(SESSION);
    await stale.feed.tick();
    expect(stale.feed.getSnapshot().stages[0]).toMatchObject({
      status: "stale",
      staleHours: 1,
    });
    expect(row(stale.feed.getSnapshot(), "main:1")).toMatchObject({
      status: "stale",
      staleHours: 1,
    });
  });

  // -----------------------------------------------------------------------
  // The last action, by the data
  // -----------------------------------------------------------------------

  it("the last action is the newest carimbo of a line over every stream, not the arrival of bytes", async () => {
    const twoHoursAfter = at(4) + 2 * 60 * MIN;
    const h = harness(
      new Map<string, File>([
        [`${SESSION}/main`, { data: parent }],
        [`${SESSION}/${AGENT}`, { data: child }],
      ]),
      [info(AGENT, child.length)],
      twoHoursAfter,
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    // The recovery read of the old session arrives now...
    expect(snap.lastActivityAt).toBe(twoHoursAfter);
    // ...and still says when the session last acted.
    expect(snap.lastActionMs).toBe(at(4));
    expect(twoHoursAfter - (snap.lastActionMs ?? 0)).toBe(2 * 60 * MIN);
  });

  it("a session that is not running counts nothing as running, stopped or not", async () => {
    const h = harness(stoppedSession(), [info(AGENT, pending.length)]);
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(
      h.feed.getSnapshot().items.filter((i) => i.status === "running"),
    ).toEqual([]);
    expect(h.feed.getSnapshot().backgroundAgents).toBe(0);
  });

  it("the row of a stopped agent that writes again shows on the next poll, and the stop holds within the minute", async () => {
    const files = stoppedSession();
    const h = harness(files, [info(AGENT, pending.length)]);
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(h.feed.getSnapshot().stages[0]?.status).toBe("interrupted");

    files.set(`${SESSION}/${AGENT}`, {
      data: `${pending}${callAt("c9", "Edit", { file_path: "/r/q.ts" }, ts(5))}`,
    });
    h.advance(1000);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(
      snap.items
        .filter((i) => i.agent === AGENT)
        .map((i) => [i.title, i.status]),
    ).toEqual([
      ["Pedido: revise o plano", "done"],
      ["Leu p.ts", "interrupted"],
      ["Editou q.ts", "interrupted"],
    ]);
    // The new line is 2 s before the stop (ts 5 against ts 7): still stopped.
    expect(snap.stages[0]?.status).toBe("interrupted");
  });

  // -----------------------------------------------------------------------
  // Background launches the transcript alone proves
  // -----------------------------------------------------------------------

  it("an async launch counts before any sub-agent transcript is read", async () => {
    // Cold attach: no listing, no agent file — the transcript is the proof.
    const h = harness(new Map([[`${SESSION}/main`, { data: parent }]]));
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(row(snap, "main:0")).toMatchObject({
      title: "Agent(Revisa o plano)",
      status: "running",
    });
    expect(snap.backgroundAgents).toBe(1);
  });

  it("two launches the transcript proves count twice", async () => {
    const second = `${toolUse(
      "a2",
      "Agent",
      {
        description: "Escreve testes",
        prompt: "escreva testes",
        run_in_background: true,
      },
      5,
    )}${toolResult(
      "a2",
      "lançado",
      {
        toolUseResult: {
          agentId: "be0f48925f8d67260",
          status: "async_launched",
        },
      },
      6,
    )}`;
    const h = harness(
      new Map([[`${SESSION}/main`, { data: `${parent}${second}` }]]),
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(snap.backgroundAgents).toBe(2);
    expect(
      snap.items.filter((i) => i.status === "running").map((i) => i.title),
    ).toEqual(["Agent(Revisa o plano)", "Agent(Escreve testes)"]);
  });

  it("a completed notification the transcript alone proves ends the launch", async () => {
    const h = harness(
      new Map([
        [`${SESSION}/main`, { data: `${parent}${notice("completed", 7)}` }],
      ]),
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(row(snap, "main:0")).toMatchObject({ status: "done" });
    expect(snap.backgroundAgents).toBe(0);
  });

  it("a stopped notification ends the launch as interrupted", async () => {
    const h = harness(
      new Map([
        [`${SESSION}/main`, { data: `${parent}${notice("stopped", 7)}` }],
      ]),
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(row(snap, "main:0")).toMatchObject({ status: "interrupted" });
    expect(snap.backgroundAgents).toBe(0);
  });

  it("a launch whose agent is known by stream and row counts once", async () => {
    const h = harness(
      new Map([
        [`${SESSION}/main`, { data: parent }],
        [`${SESSION}/${AGENT}`, { data: working }],
      ]),
      [info(AGENT, 1)],
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(h.feed.getSnapshot().backgroundAgents).toBe(1);
  });

  it("an unproved launch goes stale with the session's silence and leaves the count", async () => {
    const h = harness(
      new Map([[`${SESSION}/main`, { data: parent, mtime_ms: at(2) }]]),
      [],
      at(2) + 61 * MIN,
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(row(snap, "main:0")).toMatchObject({
      status: "stale",
      staleHours: 1,
    });
    expect(snap.backgroundAgents).toBe(0);
  });

  // -----------------------------------------------------------------------
  // An agent that ended its turn with a command of its own still out in the
  // background (owner, 20/12 00:07: "o Sendo feito agora, nao aparece mais os
  // agentes em execução e o que eles estao fazendo")
  // -----------------------------------------------------------------------

  /** A call the harness moved to the background, and its answer, as the real ones write them. */
  const bgCall = (id: string, n: number) =>
    `${toolUse(id, "Bash", { command: "vigia", description: "Vigiar o render", run_in_background: true }, n)}${toolResult(
      id,
      `Command running in background with ID: bq92ks3c1. Output is being written to: /tmp/t/bq92ks3c1.output`,
      {
        toolUseResult: {
          stdout: "",
          stderr: "",
          interrupted: false,
          isImage: false,
          noOutputExpected: false,
          backgroundTaskId: "bq92ks3c1",
        },
      },
      n,
    )}`;
  /** The harness waking the sub-agent over its own command: a meta line that opens with its preamble. */
  const wake = (n: number) =>
    line({
      type: "user",
      isMeta: true,
      timestamp: ts(n),
      message: {
        role: "user",
        content: `[SYSTEM NOTIFICATION - NOT USER INPUT]\nThis is an automated background-task event, NOT a message from the user.\n\n<task-notification>\n<task-id>bq92ks3c1</task-id>\n<status>completed</status>\n<summary>Background command "Vigiar o render" completed (exit code 0)</summary>\n</task-notification>`,
      },
    });
  /** The measured shape: the agent moved its watcher to the background and ended its turn. */
  const waitingAgent = `${line({ type: "user", timestamp: ts(1), message: { role: "user", content: "revise o plano" } })}${bgCall("c9", 2)}${line(
    {
      type: "assistant",
      timestamp: ts(4),
      message: {
        role: "assistant",
        model: "glm-5.4",
        stop_reason: "end_turn",
        content: [{ type: "text", text: "O vigia me acorda." }],
      },
    },
  )}`;
  /** What the session's panel puts in "Sendo feito agora". */
  const nowOf = (snap: FeedSnapshot) =>
    splitZones(
      snap.items.filter((i) => !i.agent),
      snap.stages,
    ).now.map((t) =>
      t.kind === "stage" ? `stage:${t.stage.agent}` : `row:${t.item.id}`,
    );

  it("an agent that ended its turn with a command of its own still out stays in the box, waiting", async () => {
    // The session already said the turn ended; the harness did not close the agent.
    const h = harness(
      new Map<string, File>([
        [`${SESSION}/main`, { data: `${parent}${notice("completed", 5)}` }],
        [`${SESSION}/${AGENT}`, { data: waitingAgent }],
      ]),
      [info(AGENT, waitingAgent.length)],
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(snap.stages[0]).toMatchObject({
      agent: AGENT,
      status: "running",
      waiting: true,
    });
    expect(row(snap, "main:0")).toMatchObject({
      status: "running",
      waiting: true,
    });
    expect(snap.backgroundAgents).toBe(1);
    expect(nowOf(snap)).toEqual([`stage:${AGENT}`]);
  });

  it("closed by the harness, it is done and out of the box", async () => {
    const h = harness(
      new Map<string, File>([
        [`${SESSION}/main`, { data: `${parent}${notice("completed", 5)}` }],
        [`${SESSION}/${AGENT}`, { data: waitingAgent }],
      ]),
      [
        info(AGENT, waitingAgent.length, null, {
          finished: true,
          meta_mtime_ms: at(5),
        }),
      ],
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(snap.stages[0]).toMatchObject({ agent: AGENT, status: "done" });
    expect(snap.stages[0]).not.toHaveProperty("waiting");
    expect(snap.backgroundAgents).toBe(0);
    expect(nowOf(snap)).toEqual([]);
  });

  it("stopped by the coordinator: interrupted, and out of the box", async () => {
    const h = harness(
      new Map<string, File>([
        [
          `${SESSION}/main`,
          { data: `${parent}${stopCall(6)}${stopWorked(6)}` },
        ],
        [`${SESSION}/${AGENT}`, { data: waitingAgent }],
      ]),
      [info(AGENT, waitingAgent.length)],
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(snap.stages[0]).toMatchObject({
      agent: AGENT,
      status: "interrupted",
    });
    expect(row(snap, "main:0")).toMatchObject({ status: "interrupted" });
    expect(nowOf(snap)).toEqual([]);
  });

  it("the harness waking it ends the wait; its turn over again, it is done and out", async () => {
    const h = harness(
      new Map<string, File>([
        [`${SESSION}/main`, { data: `${parent}${notice("completed", 5)}` }],
        [
          `${SESSION}/${AGENT}`,
          { data: `${waitingAgent}${wake(6)}${endTurn(7)}` },
        ],
      ]),
      [info(AGENT, waitingAgent.length)],
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(snap.stages[0]).toMatchObject({ agent: AGENT, status: "done" });
    expect(snap.stages[0]).not.toHaveProperty("waiting");
    expect(nowOf(snap)).toEqual([]);
  });

  it("woken and working: it is running, and no longer waiting", async () => {
    const h = harness(
      new Map<string, File>([
        [`${SESSION}/main`, { data: `${parent}${notice("completed", 5)}` }],
        [
          `${SESSION}/${AGENT}`,
          {
            // Woken, and working again two minutes after the session's note
            // (a note holds for a minute, by an older rule that is not this one's).
            data: `${waitingAgent}${wake(6)}${callAt("c10", "Read", { file_path: "/r/p.ts" }, later(7, 2))}`,
          },
        ],
      ]),
      [info(AGENT, 10)],
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(snap.stages[0]).toMatchObject({ agent: AGENT, status: "running" });
    expect(snap.stages[0]).not.toHaveProperty("waiting");
    expect(nowOf(snap)).toEqual([`stage:${AGENT}`]);
  });

  it("an hour of silence takes it out of the box, like anything at rest", async () => {
    const h = harness(
      new Map<string, File>([
        [`${SESSION}/main`, { data: `${parent}${notice("completed", 5)}` }],
        [`${SESSION}/${AGENT}`, { data: waitingAgent }],
      ]),
      [info(AGENT, waitingAgent.length)],
      at(4) + 61 * MIN,
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(snap.stages[0]).toMatchObject({
      agent: AGENT,
      status: "stale",
      staleHours: 1,
    });
    expect(snap.backgroundAgents).toBe(0);
    expect(nowOf(snap)).toEqual([]);
  });

  it("the session's own command left in the background reads done at its answer, as before: it is not a row of the box", async () => {
    // Measured 20/12: 8 of 100 of those ends are never announced (lost when
    // the claude restarts); a row that waited for them would never leave.
    const h = harness(
      new Map<string, File>([
        [`${SESSION}/main`, { data: `${parent}${bgCall("m9", 4)}` }],
      ]),
      [],
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(row(snap, "main:1")).toMatchObject({
      title: "Rodou Vigiar o render",
      status: "done",
    });
    expect(nowOf(snap)).toEqual([`row:main:0`]);
  });

  it("a wake that names another task leaves the wait where it is", async () => {
    const h = harness(
      new Map<string, File>([
        [`${SESSION}/main`, { data: parent }],
        [
          `${SESSION}/${AGENT}`,
          {
            data: `${waitingAgent}${wake(6).split("bq92ks3c1").join("zzzzzzzzz")}`,
          },
        ],
      ]),
      [info(AGENT, 10)],
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    // Its own command is still out: it keeps waiting.
    expect(h.feed.getSnapshot().stages[0]).toMatchObject({
      status: "running",
      waiting: true,
    });
    expect(nowOf(h.feed.getSnapshot())).toEqual([`stage:${AGENT}`]);
  });
});
