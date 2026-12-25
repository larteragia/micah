import type { TabWork } from "@/modules/tabs/lib/tabGlow";
import { describe, expect, it, vi } from "vitest";
import { semaforo } from "@/modules/tabs/lib/semaforo";
import { splitZones } from "./layout";
import { editRowsFrom } from "./localizar";
import { isCavaloSessionId } from "./cavaloTranscript";
import {
  AGENTS_PER_TICK,
  defaultReader,
  type FeedOptions,
  type FeedSnapshot,
  type LiveReader,
  MAX_AGENT_READS,
  MAX_CHAIN,
  routingReader,
  type SubagentInfo,
  type TailChunk,
  type TailReader,
  WATCH_AGENTS_PER_TICK,
  WorkFeed,
} from "./useWorkFeed";
import type { ExecutorInfo, TaskOutput } from "./workers";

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

/**
 * What the live system says of the session's work in the background: the AI
 * sessions a tool launched, and what each task printed. Changed between
 * polls the way a machine changes (an executor that ends, a task that prints).
 */
type Live = {
  executors: ExecutorInfo[] | Error;
  outputs: Map<string, TaskOutput | null | Error>;
};

function fakeReader(
  files: Map<string, File>,
  listed: SubagentInfo[] = [],
  live?: Live,
) {
  const calls: Array<[string, number | null, string | null]> = [];
  const counted = { lists: 0, executors: 0, outputs: 0 };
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
  // A reader without `live` is one that cannot see the live system.
  if (live) {
    reader.executors = async () => {
      counted.executors++;
      if (live.executors instanceof Error) throw live.executors;
      return live.executors;
    };
    reader.taskOutput = async (_sessionId, path) => {
      counted.outputs++;
      const output = live.outputs.get(path);
      if (output instanceof Error) throw output;
      return output ?? null;
    };
  }
  return { reader, calls, counted };
}

const last = <T>(items: T[]): T | undefined => items[items.length - 1];

/** A feed over fake files. The clock starts at the epoch unless the test gives it a time. */
function harness(
  files: Map<string, File>,
  listed: SubagentInfo[] = [],
  now?: number,
  live?: Live,
  options: FeedOptions = {},
) {
  const { reader, calls, counted } = fakeReader(files, listed, live);
  let clock = now ?? 1_000_000;
  const snapshots: FeedSnapshot[] = [];
  const feed = new WorkFeed(reader, () => clock, options);
  feed.subscribe(() => snapshots.push(feed.getSnapshot()));
  return {
    feed,
    calls,
    snapshots,
    /** `tail` calls that read a sub-agent's transcript. */
    agentCalls: () => calls.filter((c) => c[2] !== null).length,
    lists: () => counted.lists,
    /** How many times the live system was asked. */
    counted,
    /** The clock the feed reads. */
    now: () => clock,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("the reader of the panel asks the live system for a session of this machine, never for the Cavalo's", () => {
  // The Cavalo's session runs on another machine: its executors are no process of
  // this machine, and its task files are not here. (Measured the wrong way
  // first, on the proof of 20/12: the box showed the tasks and never an
  // executor, because the router answered nothing for every session.)
  const CAVLO = "cavalo-abc123";
  it("forwards both asks of a Claude session, and answers nothing for the Cavalo's", async () => {
    expect(isCavaloSessionId(CAVLO)).toBe(true);
    expect(isCavaloSessionId(SESSION)).toBe(false);
    const visto: string[] = [];
    const espiado = vi.spyOn(defaultReader, "executors");
    const espiadoSaida = vi.spyOn(defaultReader, "taskOutput");
    espiado.mockImplementation(async (sessionId) => {
      visto.push(sessionId);
      return [];
    });
    espiadoSaida.mockImplementation(async (sessionId) => {
      visto.push(`saida:${sessionId}`);
      return null;
    });
    const roteado: LiveReader = routingReader;
    try {
      await roteado.executors(SESSION);
      await roteado.taskOutput(SESSION, "/tmp/claude-1000/x.output");
      await roteado.executors(CAVLO);
      await roteado.taskOutput(CAVLO, "/tmp/claude-1000/x.output");
    } finally {
      espiado.mockRestore();
      espiadoSaida.mockRestore();
    }
    expect(visto).toEqual([SESSION, `saida:${SESSION}`]);
  });
});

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

  it("a transcript being born: the next poll finds it with no restart (2d)", async () => {
    const files = new Map<string, { data: string }>();
    const h = harness(files);
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(h.feed.getSnapshot().phase).toBe("missing");
    // The claude writes its first line only at the first pedido: the poll
    // that follows must pick it up on its own — no session switch, no click.
    files.set(`${SESSION}/main`, {
      data: toolUse("t1", "Read", { file_path: "/r/z.ts" }),
    });
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(snap.phase).toBe("live");
    expect(snap.items.map((i) => i.title)).toEqual(["Leu z.ts"]);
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
    let bytes = 0;
    const feed = new WorkFeed(
      {
        tail: async (sessionId, offset, agent) => {
          if (agent !== null && listOutBeforeAnyAgentRead === null)
            listOutBeforeAnyAgentRead = snapshots.some((s) =>
              s.items.some((i) => i.kind === "prompt"),
            );
          const chunk = await reader.tail(sessionId, offset, agent);
          if (agent !== null) bytes += chunk.data.length;
          return chunk;
        },
        subagents: reader.subagents,
      },
      () => 1_000_000,
    );
    feed.subscribe(() => snapshots.push(feed.getSnapshot()));
    /** The budget, and the block that was on its way when it ran out. */
    const BUDGET = (MAX_CHAIN + 1) * 256 * 1024;

    feed.start(SESSION);
    await feed.tick();
    const stagesAfter: number[] = [feed.getSnapshot().stages.length];
    expect(bytes).toBeLessThanOrEqual(BUDGET);
    expect(listOutBeforeAnyAgentRead).toBe(true);
    expect(feed.getSnapshot().items.map((i) => i.title)).toContain(
      "Pedido: conserta a aba",
    );

    for (let i = 0; i < 3; i++) {
      bytes = 0;
      await feed.tick();
      stagesAfter.push(feed.getSnapshot().stages.length);
      expect(bytes).toBeLessThanOrEqual(BUDGET);
    }
    // Agents of two blocks each: they come in over the following polls.
    expect(stagesAfter).toEqual([4, 8, 10, 10]);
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

    // The listing brings five new long agents, which use up the whole
    // budget, and a new row on the last of the known ones, listed after them.
    const grown = agentId(11);
    const grownData = `${child.replace("revise o plano", "tarefa 11")}${toolUse("c7", "Edit", { file_path: "/r/q.ts" }, 7)}`;
    files.set(`${SESSION}/${grown}`, { data: grownData });
    listed[11].size_bytes = grownData.length;
    for (let i = 12; i < 17; i++) {
      files.set(`${SESSION}/${agentId(i)}`, { data: big(i) });
      listed.push(info(agentId(i), big(i).length, null));
    }
    listed.push(...listed.splice(11, 1));
    h.calls.length = 0;
    h.advance(5000);
    await h.feed.tick();
    expect(h.lists()).toBe(2);
    expect(h.agentCalls()).toBeLessThanOrEqual(MAX_AGENT_READS);
    expect(h.feed.getSnapshot().stages).toHaveLength(16);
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
    // Another agent's stop leaves it running; the note of a kill does not.
    expect(
      await run(
        `${parent}${stopCall(7, "ff48925f8d672600")}${stopWorked(8, "ff48925f8d672600")}`,
      ),
    ).toEqual(["running", "running", 1]);
    for (const [word, said] of [
      ["killed", "interrupted"],
      ["failed", "error"],
    ])
      expect(await run(`${parent}${notice(word, 7)}`)).toEqual([
        said,
        said,
        0,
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

  it("an edit already done keeps done when the agent ends, is stopped, or goes stale: Modificações keeps it (U10)", async () => {
    const editFeito = `${toolUse(
      "c2",
      "Edit",
      { file_path: "/r/q.ts", old_string: "velho", new_string: "novo" },
      2,
    )}${toolResult(
      "c2",
      "ok",
      {
        toolUseResult: {
          filePath: "/r/q.ts",
          structuredPatch: [{ oldStart: 4, lines: ["+novo", "-velho"] }],
        },
      },
      3,
    )}`;
    const promptDoAgente = line({
      type: "user",
      timestamp: ts(1),
      message: { role: "user", content: "revise o plano" },
    });
    // a) The agent ended: finished in the meta file, its turn over.
    const minha = `${promptDoAgente}${editFeito}${endTurn(4)}`;
    const fim = harness(
      new Map<string, File>([
        [`${SESSION}/main`, { data: parent }],
        [`${SESSION}/${AGENT}`, { data: minha }],
      ]),
      [info(AGENT, minha.length, null, { finished: true, meta_mtime_ms: at(9) })],
    );
    fim.feed.start(SESSION);
    await fim.feed.tick();
    let snap = fim.feed.getSnapshot();
    expect(snap.stages[0]).toMatchObject({ status: "done" });
    expect(row(snap, `${AGENT}:1`)).toMatchObject({ status: "done" });
    expect(
      editRowsFrom(snap.items).filter((r) => r.path === "/r/q.ts"),
    ).toHaveLength(1);

    // b) The session says the agent was stopped: the card is interrupted, the
    // edit already answered keeps done.
    const parado = harness(
      new Map<string, File>([
        [`${SESSION}/main`, { data: `${parent}${notice("stopped", 7)}` }],
        [`${SESSION}/${AGENT}`, { data: `${promptDoAgente}${editFeito}` }],
      ]),
      [info(AGENT, `${promptDoAgente}${editFeito}`.length)],
    );
    parado.feed.start(SESSION);
    await parado.feed.tick();
    snap = parado.feed.getSnapshot();
    expect(snap.stages[0]).toMatchObject({ status: "interrupted" });
    expect(row(snap, `${AGENT}:1`)).toMatchObject({ status: "done" });
    expect(
      editRowsFrom(snap.items).filter((r) => r.path === "/r/q.ts"),
    ).toHaveLength(1);

    // c) Nobody heard of the agent for over an hour: the call still waiting
    // goes stale, the finished edit beside it does not.
    const velho = harness(
      new Map<string, File>([
        [`${SESSION}/main`, { data: parent }],
        [
          `${SESSION}/${AGENT}`,
          {
            data: `${promptDoAgente}${editFeito}${callAt("c3", "Bash", { command: "lento" }, ts(4))}`,
          },
        ],
      ]),
      [info(AGENT, 1)],
      at(4) + 61 * MIN,
    );
    velho.feed.start(SESSION);
    await velho.feed.tick();
    snap = velho.feed.getSnapshot();
    expect(snap.stages[0]).toMatchObject({ status: "stale", staleHours: 1 });
    expect(row(snap, `${AGENT}:2`)).toMatchObject({ status: "stale" });
    expect(row(snap, `${AGENT}:1`)).toMatchObject({ status: "done" });
    expect(
      editRowsFrom(snap.items).filter((r) => r.path === "/r/q.ts"),
    ).toHaveLength(1);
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
  const cardOf = (snap: FeedSnapshot, id: string) =>
    snap.stages.find((stage) => stage.agent === id);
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
    expect(cardOf(snap, AGENT)).toMatchObject({
      agent: AGENT,
      status: "running",
      waiting: true,
    });
    expect(row(snap, "main:0")).toMatchObject({
      status: "running",
      waiting: true,
    });
    expect(snap.backgroundAgents).toBe(2);
    expect(nowOf(snap)).toEqual(["stage:task-bq92ks3c1", `stage:${AGENT}`]);
  });

  it("closed by the harness, it is done and out of the box; its command, still out, is there on its own", async () => {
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
    expect(cardOf(snap, AGENT)).toMatchObject({ status: "done" });
    expect(cardOf(snap, AGENT)).not.toHaveProperty("waiting");
    expect(snap.backgroundAgents).toBe(1);
    expect(nowOf(snap)).toEqual(["stage:task-bq92ks3c1"]);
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
    expect(cardOf(snap, AGENT)).toMatchObject({
      agent: AGENT,
      status: "interrupted",
    });
    expect(row(snap, "main:0")).toMatchObject({ status: "interrupted" });
    expect(nowOf(snap)).toEqual(["stage:task-bq92ks3c1"]);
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

  it("an hour of silence with nothing to prove it alive keeps it in the box, out of the count, saying so", async () => {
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
    expect(cardOf(snap, AGENT)).toMatchObject({
      agent: AGENT,
      unproved: true,
      status: "stale",
      staleHours: 1,
    });
    expect(snap.backgroundAgents).toBe(0);
    expect(nowOf(snap)).toEqual(["stage:task-bq92ks3c1", `stage:${AGENT}`]);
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
    expect(cardOf(h.feed.getSnapshot(), AGENT)).toMatchObject({
      status: "running",
      waiting: true,
    });
    expect(nowOf(h.feed.getSnapshot())).toEqual([
      "stage:task-bq92ks3c1",
      `stage:${AGENT}`,
    ]);
  });

  // -----------------------------------------------------------------------
  // The work the SESSION left in the background (owner, 20/12 07:2x, over the
  // installed 0.8.32: box 0 and "Feito 247" with an executor really working;
  // it takes back what the H3 decided for the session's own command on
  // 20/12 00:10, by this later order)
  // -----------------------------------------------------------------------

  const TASK_BG = "bikt9guhh";
  const OUT = `/tmp/claude-1000/-home-u-proj/${SESSION}/tasks/${TASK_BG}.output`;
  const ESESSION = "7c1d2e3f-4a5b-4c6d-8e9f-00112233aabb";
  const EID = `exec-${ESESSION}`;
  const TASK_ID = `task-${TASK_BG}`;
  const E_PROMPT =
    "Leia o brief do Card 1 e execute a missão inteira dele, à risca. Zero perguntas.";
  /** The session's own request, before it launched anything. */
  const own = line({
    type: "user",
    timestamp: ts(0),
    message: { role: "user", content: "faça a E01 do Card 1" },
  });
  /**
   * A call that launches something, in the shape the real ones have (20/12
   * 10:16:51Z): moved to the background, the result is a placeholder with the
   * task's id and output path; in the foreground, it is the command's answer.
   */
  const launch = (
    id: string,
    description: string,
    command: string,
    taskId: string | null,
    n: number,
    answer = "E01 LANÇADA",
  ) =>
    `${toolUse(id, "Bash", { command, description, ...(taskId ? { run_in_background: true } : {}) }, n)}${toolResult(
      id,
      taskId
        ? `Command running in background with ID: ${taskId}. Output is being written to: ${OUT}. You will be notified when it completes`
        : answer,
      {
        toolUseResult: {
          stdout: taskId ? "" : answer,
          stderr: "",
          interrupted: false,
          isImage: false,
          noOutputExpected: false,
          ...(taskId
            ? { backgroundTaskId: taskId, backgroundOutputPath: OUT }
            : {}),
        },
      },
      n,
    )}`;
  const DISP = "Disparar o executor Opus 5.5 para a E01+E02 do Card 1";
  /** The prompt is written in the command itself: both measured launches of 20/12 do it. */
  const LAUNCHER = `cd /home/u/micah && claude -p "${E_PROMPT}" > exec.log 2>&1`;
  /** The executor's own session: its request (the call's prompt), a call it finished, one it is waiting for. */
  const executorSession = `${line({
    type: "user",
    timestamp: later(4, 1),
    message: { role: "user", content: E_PROMPT },
  })}${callAt("e1", "Read", { file_path: "/r/brief.md" }, later(4, 2))}${resultAt("e1", later(4, 2))}${callAt(
    "e2",
    "Bash",
    { command: "git status --short", description: "Ver o estado da árvore" },
    later(4, 3),
  )}`;
  const liveOf = (executors: ExecutorInfo[] | Error = []): Live => ({
    executors,
    outputs: new Map(),
  });
  const executorInfo = (over: Partial<ExecutorInfo> = {}): ExecutorInfo => ({
    pid: 3452190,
    started_ms: at(4) + 500,
    session: ESESSION,
    config_dir: "/home/u/.claude",
    cwd: "/home/u/micah",
    launcher: SESSION,
    headless: true,
    ...over,
  });
  /** What "Feito" holds, cards and rows, newest on top as it reads. */
  const doneOf = (snap: FeedSnapshot) =>
    splitZones(
      snap.items.filter((i) => !i.agent),
      snap.stages,
    ).done.map((t) =>
      t.kind === "stage" ? `stage:${t.stage.agent}` : `row:${t.item.id}`,
    );
  /** A session that launched the executor in the background, with the executor alive and read. */
  function launched(executors: ExecutorInfo[] = [executorInfo()]) {
    const live = liveOf(executors);
    const files = new Map<string, File>([
      [
        `${SESSION}/main`,
        {
          data: `${own}${launch("m9", DISP, LAUNCHER, TASK_BG, 4)}${endTurn(5)}`,
        },
      ],
      [`${ESESSION}/main`, { data: executorSession }],
    ]);
    return { live, files, h: harness(files, [], undefined, live) };
  }

  it("a command the session left in the background is a card of the box: its task, and what it printed", async () => {
    // Measured on the real session: "Rodou Vigiar a entrega da E01…" read done at its
    // placeholder while the command was out. It is work in the background now.
    const live = liveOf();
    live.outputs.set(OUT, {
      tail: "poll 1: E01=nao\npoll 2: E01=nao\n",
      mtime_ms: at(6),
    });
    const h = harness(
      new Map<string, File>([
        [
          `${SESSION}/main`,
          {
            data: `${own}${launch("m9", "Vigiar a entrega da E01 pelo executor Opus", "for i in $(seq 1 60); do sleep 60; done", TASK_BG, 4)}${endTurn(5)}`,
          },
        ],
      ]),
      [],
      undefined,
      live,
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    const card = cardOf(snap, TASK_ID);
    expect(card).toMatchObject({
      delegation: "main:1",
      title: "Vigiar a entrega da E01 pelo executor Opus",
      status: "running",
      waiting: true,
      worker: {
        kind: "task",
        taskId: TASK_BG,
        since: ts(4),
        output: "poll 2: E01=nao",
      },
    });
    expect(card?.items).toHaveLength(1);
    // The row of the call reads as running, and the card takes its place in the zone.
    expect(row(snap, "main:1")).toMatchObject({
      title: "Rodou Vigiar a entrega da E01 pelo executor Opus",
      status: "running",
      waiting: true,
      backgroundTask: { id: TASK_BG, output: OUT },
    });
    expect(nowOf(snap)).toEqual([`stage:${TASK_ID}`]);
    expect(doneOf(snap)).not.toContain("row:main:1");
    expect(snap.backgroundAgents).toBe(1);
  });

  it("the harness announcing the end takes the card out of the box, and the row is back in Feito, done", async () => {
    const files = new Map<string, File>([
      [
        `${SESSION}/main`,
        {
          data: `${own}${launch("m9", "Vigiar a entrega da E01 pelo executor Opus", "vigia", TASK_BG, 4)}${endTurn(5)}${notice("completed", 8, TASK_BG)}`,
        },
      ],
    ]);
    const live = liveOf();
    live.outputs.set(OUT, { tail: "E01 PRONTO\n", mtime_ms: at(8) });
    const h = harness(files, [], undefined, live);
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(cardOf(snap, TASK_ID)).toBeUndefined();
    expect(row(snap, "main:1")).toMatchObject({ status: "done" });
    expect(row(snap, "main:1")).not.toHaveProperty("waiting");
    expect(nowOf(snap)).toEqual([]);
    expect(doneOf(snap)).toContain("row:main:1");
    expect(snap.backgroundAgents).toBe(0);
  });

  it("an hour with nothing of its own and nothing to prove it alive is unproved, still in the box; fifty-nine minutes is still running", async () => {
    const files = new Map<string, File>([
      [
        `${SESSION}/main`,
        {
          data: `${own}${launch("m9", "Vigiar a entrega da E01 pelo executor Opus", "vigia", TASK_BG, 4)}${endTurn(5)}`,
        },
      ],
    ]);
    // Nothing printed: the clock runs from the launch.
    const quiet = harness(files, [], at(4) + 59 * MIN, liveOf());
    quiet.feed.start(SESSION);
    await quiet.feed.tick();
    expect(cardOf(quiet.feed.getSnapshot(), TASK_ID)).toMatchObject({
      status: "running",
    });
    expect(nowOf(quiet.feed.getSnapshot())).toEqual([`stage:${TASK_ID}`]);
    const old = harness(files, [], at(4) + 61 * MIN, liveOf());
    old.feed.start(SESSION);
    await old.feed.tick();
    const snap = old.feed.getSnapshot();
    expect(cardOf(snap, TASK_ID)).toMatchObject({
      status: "stale",
      staleHours: 1,
    });
    expect(cardOf(snap, TASK_ID)).not.toHaveProperty("waiting");
    expect(nowOf(snap)).toEqual([`stage:${TASK_ID}`]);
    expect(row(snap, "main:1")).toMatchObject({ status: "stale" });
    expect(snap.backgroundAgents).toBe(0);
    // What it printed keeps it at work: written half an hour in, it is an hour old at 1 h 31.
    const live = liveOf();
    live.outputs.set(OUT, { tail: "poll 30: E01=nao\n", mtime_ms: at(4) + 30 * MIN });
    const writing = harness(files, [], at(4) + 90 * MIN, live);
    writing.feed.start(SESSION);
    await writing.feed.tick();
    expect(cardOf(writing.feed.getSnapshot(), TASK_ID)).toMatchObject({
      status: "running",
    });
  });

  it("the state turns stale with the clock alone, and what a task printed is read on the slow cadence; a reader that cannot read it says nothing", async () => {
    const files = new Map<string, File>([
      [
        `${SESSION}/main`,
        {
          data: `${own}${launch("m9", "Vigiar a entrega da E01 pelo executor Opus", "vigia", TASK_BG, 4)}${endTurn(5)}`,
        },
      ],
    ]);
    const live = liveOf();
    const h = harness(files, [], at(4) + 59 * MIN, live);
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(h.counted.outputs).toBe(1);
    expect(cardOf(h.feed.getSnapshot(), TASK_ID)?.worker).not.toHaveProperty("output");
    // The clock alone moves the state: no byte arrived.
    h.advance(2 * MIN);
    h.snapshots.length = 0;
    await h.feed.tick();
    expect(cardOf(h.feed.getSnapshot(), TASK_ID)?.status).toBe("stale");
    expect(h.snapshots).toHaveLength(1);
    // A task that prints: read again four seconds on, and it is back at work.
    live.outputs.set(OUT, { tail: "poll 60: E01=nao\n", mtime_ms: h.now() });
    h.advance(4_000);
    await h.feed.tick();
    expect(cardOf(h.feed.getSnapshot(), TASK_ID)).toMatchObject({
      status: "running",
      worker: { output: "poll 60: E01=nao" },
    });
    // The reader failing or answering null changes nothing of what is shown.
    live.outputs.set(OUT, new Error("io"));
    h.advance(4_000);
    await h.feed.tick();
    expect(h.feed.getSnapshot().phase).toBe("live");
    expect(cardOf(h.feed.getSnapshot(), TASK_ID)).toMatchObject({
      worker: { output: "poll 60: E01=nao" },
    });
    live.outputs.set(OUT, null);
    h.advance(4_000);
    await h.feed.tick();
    expect(cardOf(h.feed.getSnapshot(), TASK_ID)?.worker).toMatchObject({
      output: "poll 60: E01=nao",
    });
  });

  it("an AI a tool of the session launched is a card of the box: tied to the call that launched it, doing what its own session does now", async () => {
    // Measured on the real machine: the executor is another session of the harness
    // (`claude -p`), found by the session its environment names.
    const { h, files } = launched();
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    const card = cardOf(snap, EID);
    expect(card).toMatchObject({
      delegation: "main:1",
      title: DISP,
      status: "running",
      waiting: true,
      model: "glm-5.4",
      worker: { kind: "executor", since: ts(4), session: ESESSION },
    });
    // Its rows come from ITS session, tied below the launching call, newest last.
    const ownRows = snap.items.filter((i) => i.agent === EID);
    expect(ownRows.map((i) => i.title)).toEqual([
      "Pedido: Leia o brief do Card 1 e execute a missão inteira dele, à risca. Zero perguntas.",
      "Leu brief.md",
      "Rodou Ver o estado da árvore",
    ]);
    for (const r of ownRows) expect(r.parent).toBe("main:1");
    expect(ownRows[2]).toMatchObject({ status: "running" });
    expect(card?.items).toEqual(ownRows);
    // The executor IS what the task is: one card, and one in the count.
    expect(snap.stages.map((st) => st.agent)).toEqual([EID]);
    expect(nowOf(snap)).toEqual([`stage:${EID}`]);
    expect(snap.backgroundAgents).toBe(1);
    // Its session is read as a session of its own, from its first byte.
    expect(h.calls.filter((c) => c[0] === ESESSION).map((c) => c[2])).toEqual([
      null,
    ]);
    expect(files.get(`${ESESSION}/main`)?.data).toContain("git status");
  });

  it("the executor's process over: its card goes down to Feito with the rows that were read, the call it waited for reads interrupted", async () => {
    const { h, live } = launched();
    h.feed.start(SESSION);
    await h.feed.tick();
    // The live system no longer lists it.
    live.executors = [];
    h.advance(4_000);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(cardOf(snap, EID)).toMatchObject({ status: "done" });
    expect(cardOf(snap, EID)).not.toHaveProperty("waiting");
    expect(cardOf(snap, EID)?.worker?.kind).toBe("executor");
    expect(snap.items.find((i) => i.id === `${EID}:2`)).toMatchObject({
      status: "interrupted",
    });
    expect(nowOf(snap)).not.toContain(`stage:${EID}`);
    expect(doneOf(snap)[0]).toBe(`stage:${EID}`);
    // The row of the launching call gives way to the card in the same zone.
    expect(doneOf(snap)).not.toContain("row:main:1");
    // The task is still out with no executor alive under it: it has its card now.
    expect(cardOf(snap, TASK_ID)).toMatchObject({ status: "running" });
    expect(snap.backgroundAgents).toBe(1);
  });

  it("an executor launched by a command that answered at once (nothing left in the transcript) is in the box all the same", async () => {
    // Measured: how every stage of this card is launched (`setsid nohup … &` in a
    // foreground call, answer "0.8.33 LANÇADA", no task id).
    const live = liveOf([executorInfo()]);
    const h = harness(
      new Map<string, File>([
        [
          `${SESSION}/main`,
          {
            data: `${own}${launch("m9", "Lançar a E01 do Card 1", `cd /home/u/micah && setsid nohup claude -p "${E_PROMPT}" > /tmp/e1.log 2>&1 < /dev/null & sleep 5; pgrep -f claude`, null, 4)}${endTurn(5)}`,
          },
        ],
        [`${ESESSION}/main`, { data: executorSession }],
      ]),
      [],
      undefined,
      live,
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(cardOf(snap, EID)).toMatchObject({
      delegation: "main:1",
      title: "Lançar a E01 do Card 1",
      status: "running",
    });
    expect(nowOf(snap)).toEqual([`stage:${EID}`]);
    // The call did its work and said so: its row stays in Feito, done.
    expect(row(snap, "main:1")).toMatchObject({ status: "done" });
    expect(doneOf(snap)).toContain("row:main:1");
    expect(snap.backgroundAgents).toBe(1);
  });

  it("only the ones THIS session launched: an executor of another session is never a card here", async () => {
    const { h, live, files } = launched();
    live.executors = [executorInfo({ launcher: OLD })];
    files.set(
      `${SESSION}/main`,
      { data: `${own}${launch("m9", DISP, LAUNCHER, TASK_BG, 4)}${endTurn(5)}` },
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(snap.stages.map((st) => st.agent)).toEqual([TASK_ID]);
    expect(snap.items.some((i) => i.agent === EID)).toBe(false);
    // No executor under the task: its card is the task's own.
    expect(nowOf(snap)).toEqual([`stage:${TASK_ID}`]);
  });

  it("an executor the harness has not named a session for yet is in the box just the same; the rows come when it does", async () => {
    const live = liveOf([executorInfo({ session: null })]);
    const h = harness(
      new Map<string, File>([
        [
          `${SESSION}/main`,
          {
            data: `${own}${launch("m9", DISP, LAUNCHER, TASK_BG, 4)}${endTurn(5)}`,
          },
        ],
        [`${ESESSION}/main`, { data: executorSession }],
      ]),
      [],
      undefined,
      live,
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const id = "exec-pid-3452190";
    // Nothing read of it yet: its birth alone ties it to the call before it, so
    // the task of that call is not a second card of the same work.
    expect(cardOf(h.feed.getSnapshot(), id)).toMatchObject({
      delegation: "main:1",
      title: DISP,
      status: "running",
      items: [],
    });
    expect(nowOf(h.feed.getSnapshot())).toEqual([`stage:${id}`]);
    // The registry names it a few seconds later: same process, same card (and name).
    live.executors = [executorInfo()];
    h.advance(4_000);
    await h.feed.tick();
    const card = cardOf(h.feed.getSnapshot(), id);
    expect(card).toMatchObject({
      title: DISP,
      status: "running",
      worker: { session: ESESSION },
    });
    expect(card?.items.map((i) => i.title)).toContain("Leu brief.md");
    expect(nowOf(h.feed.getSnapshot())).toEqual([`stage:${id}`]);
  });

  it("an executor the live system lists is at work however long its session is silent", async () => {
    const live = liveOf([executorInfo()]);
    const late = harness(
      new Map<string, File>([
        [
          `${SESSION}/main`,
          {
            data: `${own}${launch("m9", DISP, LAUNCHER, TASK_BG, 4)}${endTurn(5)}`,
          },
        ],
        // Its last line is three minutes after the launch: an hour old at 1 h 04.
        [`${ESESSION}/main`, { data: executorSession }],
      ]),
      [],
      at(4) + 64 * MIN,
      live,
    );
    late.feed.start(SESSION);
    await late.feed.tick();
    const snap = late.feed.getSnapshot();
    expect(cardOf(snap, EID)).toMatchObject({
      status: "running",
      quietSince: Date.parse(later(4, 3)),
    });
    expect(nowOf(snap)).toEqual([`stage:${EID}`]);
    expect(snap.backgroundAgents).toBe(1);
  });

  it("without the prompt in the command, the last call before the executor that launches an AI names its card; with none, the executor's own request does", async () => {
    const live = liveOf([executorInfo()]);
    const fromFile = launch(
      "m9",
      "Lançar a E01 pelo brief",
      `cd /home/u/micah && claude -p "$(cat /tmp/brief.md)" > /tmp/e1.log 2>&1`,
      null,
      4,
    );
    const h = harness(
      new Map<string, File>([
        [
          `${SESSION}/main`,
          {
            data: `${own}${toolUse("m8", "Bash", { command: "ls -la /tmp/brief.md", description: "Ver o brief" }, 2)}${toolResult("m8", "ok", {}, 2)}${fromFile}${endTurn(5)}`,
          },
        ],
        [`${ESESSION}/main`, { data: executorSession }],
      ]),
      [],
      undefined,
      live,
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(cardOf(h.feed.getSnapshot(), EID)).toMatchObject({
      delegation: "main:2",
      title: "Lançar a E01 pelo brief",
    });
    // Born long after every call that launches an AI: nothing names it but its own request.
    const stray = liveOf([executorInfo({ started_ms: at(4) + 60 * MIN })]);
    const other = harness(
      new Map<string, File>([
        [
          `${SESSION}/main`,
          {
            data: `${own}${toolUse("m8", "Bash", { command: "sleep 1", description: "Esperar" }, 2)}${toolResult("m8", "ok", {}, 2)}`,
          },
        ],
        [`${ESESSION}/main`, { data: executorSession }],
      ]),
      [],
      at(4) + 61 * MIN,
      stray,
    );
    other.feed.start(SESSION);
    await other.feed.tick();
    expect(cardOf(other.feed.getSnapshot(), EID)).toMatchObject({
      delegation: null,
      title: E_PROMPT,
    });
    expect(nowOf(other.feed.getSnapshot())).toEqual([`stage:${EID}`]);
  });

  it("an executor is never tied to a delegation whose prompt reads like its own request: only its launching call", async () => {
    // The session asked a sub-agent for something in the background (never
    // tied by id) and then gave the same text to an executor of its own. The
    // sub-agent's call is not what launched the executor.
    const pedidoIgual = "Revise o plano do Card 1 e escreva o relatório na pasta dele.";
    const files = new Map<string, File>([
      [
        `${SESSION}/main`,
        {
          data: `${own}${toolUse("a1", "Agent", { description: "Revisa o plano", prompt: pedidoIgual, run_in_background: true }, 1)}${toolResult("a1", "lançado", { toolUseResult: { status: "async_launched" } }, 1)}${launch("m9", "Lançar a revisão num executor", `claude -p "${pedidoIgual}" > /tmp/rev.log 2>&1`, null, 4)}${endTurn(5)}`,
        },
      ],
      [
        `${ESESSION}/main`,
        {
          data: `${line({ type: "user", timestamp: later(4, 1), message: { role: "user", content: pedidoIgual } })}${callAt("e1", "Read", { file_path: "/r/plano.md" }, later(4, 2))}`,
        },
      ],
    ]);
    const h = harness(files, [], undefined, liveOf([executorInfo()]));
    h.feed.start(SESSION);
    await h.feed.tick();
    const card = cardOf(h.feed.getSnapshot(), EID);
    expect(card).toMatchObject({
      delegation: "main:2",
      title: "Lançar a revisão num executor",
      worker: { kind: "executor" },
    });
    // The delegation keeps its own row and learns no agent from the executor.
    expect(row(h.feed.getSnapshot(), "main:1")).toMatchObject({ title: "Agent(Revisa o plano)" });
    expect(row(h.feed.getSnapshot(), "main:1")?.agentId).toBeUndefined();
    expect(
      h.feed.getSnapshot().items.filter((i) => i.agent === EID).every((i) => i.parent === "main:2"),
    ).toBe(true);
  });

  it("the live system is one more source: a listing that fails, or a reader that cannot see it, leaves the panel as it was", async () => {
    const files = new Map<string, File>([
      [
        `${SESSION}/main`,
        {
          data: `${own}${launch("m9", DISP, LAUNCHER, TASK_BG, 4)}${endTurn(5)}`,
        },
      ],
    ]);
    const broken = liveOf(new Error("sem /proc"));
    const h = harness(files, [], undefined, broken);
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(h.feed.getSnapshot().phase).toBe("live");
    expect(nowOf(h.feed.getSnapshot())).toEqual([`stage:${TASK_ID}`]);
    // No such reader at all (the Cavalo's session): the tasks are still cards.
    const blind = harness(files);
    blind.feed.start(SESSION);
    await blind.feed.tick();
    expect(nowOf(blind.feed.getSnapshot())).toEqual([`stage:${TASK_ID}`]);
    expect(blind.feed.getSnapshot().backgroundAgents).toBe(1);
    // A listing with dirt in it: only what names a session and a process counts.
    const dirty = liveOf([
      { ...executorInfo(), launcher: "main" },
      { ...executorInfo(), pid: "x" },
    ] as unknown as ExecutorInfo[]);
    const d = harness(files, [], undefined, dirty);
    d.feed.start(SESSION);
    await d.feed.tick();
    expect(d.feed.getSnapshot().stages.map((st) => st.agent)).toEqual([TASK_ID]);
  });

  it("executors are listed on the slow cadence, and a new one is read within the budget of the poll", async () => {
    const { h, live } = launched([]);
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(h.counted.executors).toBe(1);
    expect(nowOf(h.feed.getSnapshot())).toEqual([`stage:${TASK_ID}`]);
    // Not four seconds yet: the live system is not asked again.
    await h.feed.tick();
    expect(h.counted.executors).toBe(1);
    live.executors = [executorInfo()];
    h.advance(4_000);
    await h.feed.tick();
    expect(h.counted.executors).toBe(2);
    expect(nowOf(h.feed.getSnapshot())).toEqual([`stage:${EID}`]);
  });

  it("a sub-agent's own command in the background is a card of its own, that says whose it is", async () => {
    // Owner, 23/12: "exibir absolutamente todas as ações em segundo plano sem
    // ocultar nada".
    const live = liveOf();
    const h = harness(
      new Map<string, File>([
        [
          `${SESSION}/main`,
          { data: `${parent}${launch("m9", "Vigiar a entrega da E01 pelo executor Opus", "vigia", "bmain0001", 4)}` },
        ],
        [`${SESSION}/${AGENT}`, { data: waitingAgent }],
      ]),
      [info(AGENT, waitingAgent.length)],
      undefined,
      live,
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    // Newest on top: the command the session launched later reads first.
    expect(nowOf(snap)).toEqual([
      "stage:task-bmain0001",
      "stage:task-bq92ks3c1",
      `stage:${AGENT}`,
    ]);
    expect(cardOf(snap, "task-bmain0001")?.worker).not.toHaveProperty("owner");
    expect(cardOf(snap, "task-bq92ks3c1")?.worker?.owner).toBe(AGENT);
    expect(snap.backgroundAgents).toBe(3);
  });
});

describe("what the icon of the tab reads of a session", () => {
  // Three kinds of work light an icon, the three things the box "Em segundo
  // plano" holds: a call of the session still waiting, a sub-agent, an
  // executor. The feed tells the tab at every change (`onWork`), from the
  // same reading the panel shows.
  const ask = (text: string, n = 1) =>
    line({
      type: "user",
      timestamp: ts(n),
      message: { role: "user", content: text },
    });
  const WAITING = `${ask("roda a suite do Card 1")}${toolUse("t1", "Read", { file_path: "/r/z.ts" })}`;
  const ANSWERED = `${WAITING}${toolResult("t1", "ok")}${endTurn()}`;
  const UNANSWERED = `${WAITING}${toolResult("t1", "ok")}`;
  const ESESSION = "22222222-3333-4444-8555-666666666666";
  const executorInfo = (over: Partial<ExecutorInfo> = {}): ExecutorInfo => ({
    pid: 3452190,
    started_ms: at(4) + 500,
    session: ESESSION,
    config_dir: "/home/u/.claude",
    cwd: "/home/u/projeto",
    launcher: SESSION,
    headless: true,
    ...over,
  });
  /** A feed that hands its state to a tab, as the panel's does. */
  function watched(
    data: string,
    times: { now?: number; mtime_ms?: number } = {},
    live?: Live,
  ) {
    const h = harness(
      new Map([[`${SESSION}/main`, { data, mtime_ms: times.mtime_ms }]]),
      [],
      times.now,
      live,
    );
    const told: Array<TabWork | null> = [];
    h.feed.onWork = (work) => told.push(work);
    return { ...h, told };
  }

  it("tells nothing until the transcript was read, then that a call is still waiting", async () => {
    const h = watched(WAITING);
    h.feed.start(SESSION);
    expect(h.told).toEqual([null]);
    await h.feed.tick();
    expect(h.told).toEqual([null, expect.objectContaining({ state: "live" })]);
  });

  it("quiet once the turn is over, and a failed answer is no open turn", async () => {
    const quiet = watched(ANSWERED);
    quiet.feed.start(SESSION);
    await quiet.feed.tick();
    expect(last(quiet.told)).toEqual(expect.objectContaining({ state: "quiet" }));
    const failed = watched(
      `${UNANSWERED}${line({
        type: "assistant",
        timestamp: ts(4),
        isApiErrorMessage: true,
        message: {
          role: "assistant",
          model: "<synthetic>",
          content: [{ type: "text", text: "API Error: 529" }],
        },
      })}`,
    );
    failed.feed.start(SESSION);
    await failed.feed.tick();
    expect(last(failed.told)).toEqual(
      expect.objectContaining({ state: "quiet" }),
    );
  });

  it("H3: the pedido of a delivered request carries the declaration and the turn's own end, and a new request starts its own", async () => {
    const entregue = `${WAITING}${toolResult("t1", "ok")}${toolUse(
      "d1",
      "mcp__plugin_micah_painel__declarar",
      { porcento: 99 },
      3,
    )}${toolResult("d1", "ok", {}, 4)}${endTurn(5)}`;
    const h = watched(entregue);
    h.feed.start(SESSION);
    await h.feed.tick();
    const pedido = last(h.told)?.pedido;
    expect(pedido).toEqual(
      expect.objectContaining({
        status: "done",
        porcento: 99,
        fimTurnoMs: at(5),
      }),
    );
    // A request asked after the delivery is its own pedido: nothing of the
    // old one follows it, and the old orange does not come along.
    const depois = watched(`${entregue}${ask("outro pedido", 6)}`);
    depois.feed.start(SESSION);
    await depois.feed.tick();
    const novo = last(depois.told)?.pedido;
    expect(novo?.status).toBe("running");
    expect(novo?.porcento).toBeUndefined();
    expect(novo?.fimTurnoMs).toBeUndefined();
    expect(novo?.key).not.toBe(pedido?.key);
  });

  it("a launch in the background counts at once, before any sub-agent is listed", async () => {
    // The decision of 19/12: a background agent is in the box the moment
    // the transcript says it was launched.
    const launched = `${ask("revise o plano")}${toolUse("a1", "Agent", { description: "Revisa o plano", prompt: "revise o plano", run_in_background: true })}${toolResult("a1", "lançado", { toolUseResult: { agentId: AGENT, status: "async_launched" } })}${endTurn()}`;
    const h = watched(launched);
    h.feed.start(SESSION);
    await h.feed.tick();
    // No sub-agent is on disk yet: the row of the launch is what counts.
    expect(h.feed.getSnapshot().stages).toEqual([]);
    expect(last(h.told)).toEqual(expect.objectContaining({ state: "live" }));
  });

  it("an executor the session launched and that is still alive", async () => {
    const files = new Map<string, File>([
      [
        `${SESSION}/main`,
        {
          data: `${ask("revisa o plano no executor")}${toolUse("m9", "Bash", { command: 'claude -p "revise o plano" > exec.log 2>&1', description: "Lança o executor" }, 2)}${toolResult("m9", "lançado", {}, 3)}${endTurn(4)}`,
        },
      ],
      [
        `${ESESSION}/main`,
        {
          data: `${ask("revise o plano")}${toolUse("e1", "Read", { file_path: "/r/brief.md" }, 2)}`,
        },
      ],
    ]);
    const h = harness(files, [], undefined, {
      executors: [executorInfo()],
      outputs: new Map(),
    });
    const told: Array<TabWork | null> = [];
    h.feed.onWork = (work) => told.push(work);
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(h.feed.getSnapshot().stages.length).toBeGreaterThan(0);
    expect(last(told)).toEqual(expect.objectContaining({ state: "live" }));
    // Stopping the reading forgets the tab.
    h.feed.stop();
    expect(last(told)).toBeNull();
  });

  it("an open turn is fresh while the session was written to in the last ten minutes", async () => {
    const NOW = 5_000_000;
    const h = watched(UNANSWERED, { now: NOW, mtime_ms: NOW - 9 * MIN });
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(h.told).toEqual([
      null,
      expect.objectContaining({ state: "open", fresh: true }),
    ]);
    // Nine minutes more and nothing was written: with no byte arriving, the
    // clock alone turns it (a turn nobody writes to is a session that died).
    h.advance(9 * MIN);
    await h.feed.tick();
    expect(h.told).toEqual([
      null,
      expect.objectContaining({ state: "open", fresh: true }),
      expect.objectContaining({ state: "open", fresh: false }),
    ]);
    // A tick that changes nothing tells nothing.
    await h.feed.tick();
    expect(h.told).toHaveLength(3);
  });

  it("without a time that can be trusted, an open turn is not fresh", async () => {
    // No file time, and the lines' carimbos are decades ahead of the clock.
    const h = watched(UNANSWERED);
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(h.feed.writtenIdleSeconds()).toBeNull();
    expect(last(h.told)).toEqual(
      expect.objectContaining({ state: "open", fresh: false }),
    );
  });

  it("a carimbo ahead of the clock is a clock that disagrees, not a write just made", async () => {
    const NOW = 5_000_000;
    const h = watched(UNANSWERED, { now: NOW, mtime_ms: NOW + 30 * MIN });
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(h.feed.writtenIdleSeconds()).toBeNull();
    expect(last(h.told)).toEqual(
      expect.objectContaining({ state: "open", fresh: false }),
    );
  });

  it("seconds since the newest write over everything the session wrote", async () => {
    const NOW = 5_000_000;
    const h = watched(ANSWERED, { now: NOW, mtime_ms: NOW - 2 * MIN });
    h.feed.start(SESSION);
    await h.feed.tick();
    expect(h.feed.writtenIdleSeconds()).toBe(120);
  });

  it("H7: the pedido carries the instant of the write, and a wait stands over late re-reads", async () => {
    // The defect: the conversation wrote at T, the hook of the permission
    // stamped T+9 s, the feed published at T and only republishes on the
    // minute's turn — a wait measured from the publish's clock blinked the
    // lilás on and off by itself as late readings arrived. Here the tile
    // judges with the work published at T, exactly as it holds it, over the
    // clock of each re-read.
    const T = at(3); // the conversation's newest carimbo is the publish's clock too
    const files = new Map([[`${SESSION}/main`, { data: ANSWERED, mtime_ms: T }]]);
    const h = harness(files, [], T);
    const told: Array<TabWork | null> = [];
    h.feed.onWork = (work) => told.push(work);
    h.feed.start(SESSION);
    await h.feed.tick();
    const publicado = last(told);
    expect(publicado).toEqual(
      expect.objectContaining({
        state: "quiet",
        pedido: expect.objectContaining({ escritoEm: T, caladoSeg: 0 }),
      }),
    );
    const atencao = { permissao: T + 9_000 };
    const espera = (agora: number) =>
      semaforo({
        tab: { kind: "terminal" },
        signal: null,
        work: last(told) ?? null,
        atencao,
        gates: null,
        entregueEm: null,
        vistoEm: null,
        agora,
      });
    // 8 s after the permission, then 20, 55, 61 and 115 s after the write,
    // with no new byte: the wait stands in every re-read, no blink. The
    // 61st second republishes (the minute's turn), the others do not.
    let agora = T;
    for (const [passo, publicacoes] of [
      [17, 2],
      [3, 2],
      [35, 2],
      [6, 3],
      [54, 3],
    ] as const) {
      agora += passo * 1000;
      h.advance(passo * 1000);
      await h.feed.tick();
      expect(told).toHaveLength(publicacoes);
      expect(espera(agora)).toEqual(
        expect.objectContaining({ cor: "lilas" }),
      );
    }
    // The 61st second republished on the minute's turn (the stall lights,
    // the "há N min" walks) beside the same instant of the write.
    expect(last(told)?.pedido).toEqual(
      expect.objectContaining({ escritoEm: T, caladoSeg: 61 }),
    );
    for (const s of [17, 20, 55, 61, 115]) {
      expect(espera(T + s * 1000)).toEqual({
        cor: "lilas",
        motivo: "espera permissão sua",
      });
    }
    // A write newer than the permission puts the wait out, and the publish
    // of the new instant happens (a new write is a new write of truth).
    const f = files.get(`${SESSION}/main`);
    if (!f) throw new Error("o arquivo da sessão sumiu");
    f.data = ANSWERED + endTurn(45);
    f.mtime_ms = T + 120_000;
    h.advance(10_000);
    await h.feed.tick();
    expect(told).toHaveLength(4);
    expect(last(told)?.pedido).toEqual(
      expect.objectContaining({ escritoEm: T + 120_000 }),
    );
    expect(espera(T + 125_000).cor).toBeNull();
  });

  describe("H8: the flow holding the outstanding call is who waits", () => {
    // escritoEm is the newest write of everything — an agent writing after
    // the hook's stamp used to put the main's wait out. The feed names the
    // flow that went silent at the stamp (chamadaParadaDesde, the oldest
    // newest-write among the flows holding a call that counts) and the
    // semaforo pairs it with the stamp (desde < at). These run the real
    // feed: they fail without the field.
    const texto = (n: number) =>
      line({
        type: "assistant",
        timestamp: ts(n),
        message: {
          role: "assistant",
          model: "glm-5.4",
          content: [{ type: "text", text: `linha ${n}` }],
        },
      });
    const cadeia = (id: string) =>
      line({
        type: "user",
        timestamp: ts(1),
        isSidechain: true,
        uuid: id,
        message: { role: "user", content: "faz" },
      });
    const julga = (work: TabWork | null, agora: number, atencao: { permissao: number }) =>
      semaforo({
        tab: { kind: "terminal" },
        signal: null,
        work,
        atencao,
        gates: null,
        entregueEm: null,
        vistoEm: null,
        agora,
      });

    it("a sub-agent writing after the stamp does not put the main's wait out", async () => {
      // The main's Bash waits for its permission (no result, no process);
      // the sub-agent writes five lines after the hook stamped. The flow
      // silent since the stamp is the main: the wait stands in every read.
      const chama = `${ask("roda a suite do card", 1)}${toolUse("t1", "Bash", { command: "sleep 900" }, 2)}`;
      const files = new Map<string, File>([
        [`${SESSION}/main`, { data: chama }],
        [`${SESSION}/${AGENT}`, { data: `${cadeia("a1")}${texto(10)}${texto(11)}${texto(12)}${texto(13)}${texto(14)}`, mtime_ms: at(14) }],
      ]);
      const h = harness(files, [info(AGENT, 4000, null, { mtime_ms: at(14) })], at(14));
      const told: Array<TabWork | null> = [];
      h.feed.onWork = (work) => told.push(work);
      h.feed.start(SESSION);
      await h.feed.tick();
      const atencao = { permissao: at(9) };
      // (1) is dead — the agent wrote after the stamp. The main's own
      // instant is what names the waiting flow.
      expect(last(told)?.pedido).toEqual(
        expect.objectContaining({ chamadaParadaDesde: at(2), escritoEm: at(14) }),
      );
      for (const s of [17, 20, 55, 115]) {
        expect(julga(last(told) ?? null, at(14) + s * 1000, atencao)).toEqual({
          cor: "lilas",
          motivo: "espera permissão sua",
        });
      }
      // The main receives the result: it leaves the candidates and the wait
      // goes out — lime, with the agent still alive in the background.
      const f = files.get(`${SESSION}/main`);
      if (!f) throw new Error("o arquivo da sessão sumiu");
      f.data = `${chama}${toolResult("t1", "ok", {}, 15)}`;
      f.mtime_ms = at(15);
      h.advance(6_000);
      await h.feed.tick();
      expect(last(told)?.pedido?.chamadaParadaDesde).toBeUndefined();
      expect(julga(last(told) ?? null, at(20), atencao).cor).toBe("limao");
    });

    it("the sub-agent's own permission waits, whatever the other agent writes", async () => {
      // A holds a call of its own without a result (its permission) and went
      // silent at the stamp; B writes after it. A is who waits: lilás — and
      // when A's result arrives, the wait is out (the main's own launch of
      // A in the foreground waits for its agent, never for the person).
      const lança = `${ask("revisa o plano", 1)}${toolUse("a1", "Agent", { description: "A", prompt: "faz" }, 2)}`;
      const A = `${SESSION}/agent-b000000000000000a`;
      const B = `${SESSION}/agent-c000000000000000b`;
      const files = new Map<string, File>([
        [`${SESSION}/main`, { data: lança }],
        [A, { data: `${cadeia("b1")}${toolUse("b2", "Read", { file_path: "/r/a.md" }, 5)}`, mtime_ms: at(5) }],
        [B, { data: `${cadeia("c1")}${texto(10)}${texto(11)}`, mtime_ms: at(11) }],
      ]);
      const h = harness(
        files,
        [
          info("agent-b000000000000000a", 900, "a1", { mtime_ms: at(5) }),
          info("agent-c000000000000000b", 900, "a1", { mtime_ms: at(11) }),
        ],
        at(11),
      );
      const told: Array<TabWork | null> = [];
      h.feed.onWork = (work) => told.push(work);
      h.feed.start(SESSION);
      await h.feed.tick();
      const atencao = { permissao: at(9) };
      expect(last(told)?.pedido).toEqual(
        expect.objectContaining({ chamadaParadaDesde: at(5) }),
      );
      expect(julga(last(told) ?? null, at(12), atencao)).toEqual({
        cor: "lilas",
        motivo: "espera permissão sua",
      });
      // A's result arrives (the permission was granted and it went on): A's
      // own newest write is past the stamp, B is not waiting on anything and
      // the main's pending launch is a delegation — nothing waits. What is
      // left of the session's color is the work itself, not a wait.
      const a = files.get(A);
      if (!a) throw new Error("o arquivo do agente A sumiu");
      a.data = `${a.data}${toolResult("b2", "ok", {}, 12)}${texto(13)}`;
      a.mtime_ms = at(13);
      h.advance(3_000);
      await h.feed.tick();
      expect(last(told)?.pedido?.chamadaParadaDesde).toBeUndefined();
      expect(julga(last(told) ?? null, at(14), atencao).cor).toBe("limao");
    });

    it("an agent the harness closed, with an old call still pending, waits for nobody", async () => {
      // The main went on writing after the stamp (so (1) is dead) and the
      // agent's own newest write predates it — but the harness said it
      // closed the agent: an over flow holds no wait, however old its
      // pending call is.
      const files = new Map<string, File>([
        [`${SESSION}/main`, { data: `${ask("revisa o plano", 1)}${endTurn(2)}${endTurn(10)}` }],
        [`${SESSION}/${AGENT}`, { data: `${cadeia("a1")}${toolUse("a2", "Read", { file_path: "/r/a.md" }, 5)}`, mtime_ms: at(5) }],
      ]);
      const h = harness(
        files,
        [info(AGENT, 900, null, { mtime_ms: at(5), finished: true })],
        at(14),
      );
      const told: Array<TabWork | null> = [];
      h.feed.onWork = (work) => told.push(work);
      h.feed.start(SESSION);
      await h.feed.tick();
      expect(last(told)?.pedido?.chamadaParadaDesde).toBeUndefined();
      // The wait is out: what the closed agent leaves behind is its work in
      // the box (lime), never a lilás held by its old pending call.
      expect(
        julga(last(told) ?? null, at(14), { permissao: at(9) }).cor,
      ).toBe("limao");
    });
  });
});

function executor(launcher: string): ExecutorInfo {
  return {
    pid: 3452190,
    started_ms: at(4) + 500,
    session: OLD,
    config_dir: "/home/u/.claude",
    cwd: "/home/u/projeto",
    launcher,
    headless: true,
  };
}

describe("the watch reading of a feed", () => {
  // The watch of a tab reads what may be at work, never the whole transcript
  // (lib/tabWatch). Same reader, same fold, same answers as the panel's.
  const ask = (text: string, n = 1) =>
    line({
      type: "user",
      timestamp: ts(n),
      message: { role: "user", content: text },
    });
  const WAITING = `${ask("roda a suite do Card 1")}${toolUse("t1", "Read", { file_path: "/r/z.ts" })}`;
  const speech = (size: number, n = 0) =>
    line({
      type: "assistant",
      timestamp: ts(n),
      message: {
        role: "assistant",
        model: "glm-5.4",
        stop_reason: "end_turn",
        content: [{ type: "text", text: "p".repeat(size) }],
      },
    });
  const mains = (h: ReturnType<typeof harness>) =>
    h.calls.filter((c) => c[0] === SESSION && c[2] === null);

  it("the first read is the end the reader answered: one ask, never the whole transcript", async () => {
    const data = speech(300_000) + WAITING;
    const watch = harness(
      new Map([[`${SESSION}/main`, { data }]]),
      [],
      undefined,
      undefined,
      { watch: true },
    );
    watch.feed.start(SESSION);
    await watch.feed.tick();
    expect(mains(watch)).toHaveLength(1);
    expect(mains(watch)[0][1]).toBeNull();
    expect(watch.feed.getSnapshot().truncated).toBe(true);
    expect(watch.feed.work()).toEqual(
      expect.objectContaining({ state: "live" }),
    );
    expect(watch.feed.readBytes()).toBe(CHUNK);
    // The panel reads it all: the end first, then from the first byte on,
    // block by block.
    const panel = harness(new Map([[`${SESSION}/main`, { data }]]));
    panel.feed.start(SESSION);
    await panel.feed.tick();
    expect(mains(panel).map((c) => c[1])).toEqual([null, 0, CHUNK]);
    expect(panel.feed.getSnapshot().truncated).toBe(false);
  });

  it("a line of one megabyte cut by the first read: the fragment is dropped and what follows is read", async () => {
    const data = speech(1_100_000) + WAITING;
    const h = harness(
      new Map([[`${SESSION}/main`, { data }]]),
      [],
      undefined,
      undefined,
      { watch: true },
    );
    h.feed.start(SESSION);
    await h.feed.tick();
    const snap = h.feed.getSnapshot();
    expect(snap.phase).toBe("live");
    expect(snap.items.map((i) => `${i.kind}:${i.status}`)).toEqual([
      "prompt:running",
      "tool:running",
    ]);
    expect(h.feed.work()).toEqual(
      expect.objectContaining({ state: "live" }),
    );
  });

  it("asking for the transcript alone lists nothing and reads no sub-agent", async () => {
    const files = new Map<string, File>([
      [`${SESSION}/main`, { data: WAITING }],
      [
        `${SESSION}/${AGENT}`,
        {
          data: `${ask("revise o plano", 4)}${toolUse("s1", "Read", { file_path: "/r/b.md" }, 5)}`,
        },
      ],
    ]);
    const live: Live = { executors: [executor(SESSION)], outputs: new Map() };
    const h = harness(
      files,
      [info(AGENT, 10, "a1", { mtime_ms: at(5) })],
      undefined,
      live,
      { watch: true },
    );
    h.feed.start(SESSION);
    await h.feed.tick({ mainOnly: true });
    expect(h.lists()).toBe(0);
    expect(h.counted.executors).toBe(0);
    expect(h.agentCalls()).toBe(0);
    expect(h.feed.work()).toEqual(
      expect.objectContaining({ state: "live" }),
    );
    // A whole poll reads the rest.
    await h.feed.tick();
    expect(h.lists()).toBe(1);
    expect(h.counted.executors).toBe(1);
    expect(h.agentCalls()).toBeGreaterThan(0);
  });

  it("a sub-agent silent for over an hour is not read, and its launch reads stale, as in the panel", async () => {
    const launched = `${ask("revise o plano em segundo plano")}${toolUse("a1", "Agent", { description: "Revisa o plano", prompt: "revise o plano", run_in_background: true })}${toolResult("a1", "lançado", { toolUseResult: { agentId: AGENT, status: "async_launched" } })}${endTurn()}`;
    const files = () =>
      new Map<string, File>([
        [`${SESSION}/main`, { data: launched, mtime_ms: at(10) }],
        [
          `${SESSION}/${AGENT}`,
          {
            data: `${ask("revise o plano", 4)}${endTurn(5)}`,
            mtime_ms: at(10) - 2 * 3_600_000,
          },
        ],
      ]);
    const listed = [
      info(AGENT, 40, "a1", { mtime_ms: at(10) - 2 * 3_600_000 }),
    ];
    const watch = harness(files(), listed, at(10), undefined, { watch: true });
    watch.feed.start(SESSION);
    await watch.feed.tick();
    expect(watch.agentCalls()).toBe(0);
    expect(watch.feed.work()).toEqual(
      expect.objectContaining({ state: "quiet" }),
    );
    const row = watch.feed.getSnapshot().items.find((i) => i.tool === "Agent");
    expect(row?.status).toBe("stale");
    // The panel reads the agent: settled, so the launch is over there too.
    const panel = harness(files(), listed, at(10));
    panel.feed.start(SESSION);
    await panel.feed.tick();
    expect(panel.agentCalls()).toBeGreaterThan(0);
    expect(panel.feed.work()).toEqual(
      expect.objectContaining({ state: "quiet" }),
    );
  });

  it("an executor's transcript too is read from the end: one ask", async () => {
    const files = new Map<string, File>([
      [`${SESSION}/main`, { data: WAITING }],
      [`${OLD}/main`, { data: speech(300_000) + WAITING }],
    ]);
    const live: Live = { executors: [executor(SESSION)], outputs: new Map() };
    const h = harness(files, [], at(10), live, { watch: true });
    h.feed.start(SESSION);
    await h.feed.tick();
    const ofExecutor = h.calls.filter((c) => c[0] === OLD);
    expect(ofExecutor.map((c) => c[1])).toEqual([null]);
    expect(h.feed.getSnapshot().stages.length).toBeGreaterThan(0);
  });

  it("at most four new sub-agents are read in one poll; the rest wait for the next", async () => {
    const agents = ["a1", "b2", "c3", "d4", "e5", "f6"].map(
      (c) => `agent-0123456789abcde${c}`,
    );
    const files = new Map<string, File>([[`${SESSION}/main`, { data: WAITING }]]);
    const listed: SubagentInfo[] = [];
    for (const agent of agents) {
      const data = `${ask("revise o plano", 4)}${toolUse("s1", "Read", { file_path: `/r/${agent}.md` }, 5)}`;
      files.set(`${SESSION}/${agent}`, { data, mtime_ms: at(5) });
      listed.push(info(agent, data.length, null, { mtime_ms: at(5) }));
    }
    const watch = harness(files, listed, at(10), undefined, { watch: true });
    watch.feed.start(SESSION);
    await watch.feed.tick();
    expect(watch.agentCalls()).toBe(WATCH_AGENTS_PER_TICK);
    await watch.feed.tick();
    expect(watch.feed.getSnapshot().stages).toHaveLength(agents.length);
    expect(watch.feed.work()).toEqual(
      expect.objectContaining({ state: "live" }),
    );
    // The panel reads them all in one poll.
    const panel = harness(files, listed, at(10));
    panel.feed.start(SESSION);
    await panel.feed.tick();
    expect(panel.agentCalls()).toBe(agents.length);
  });
});
