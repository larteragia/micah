/**
 * The agents a tool of the session launched in the background, in the shapes
 * the harness 2.1.354 writes (measured 21/12 over a real tab with two of
 * them). What the person sees in the TUI is three texts that never reach the
 * transcript: "Agent(<descrição>)" is the call and its placeholder answer,
 * "Backgrounded agent" is `status:"async_launched"`, and "Waiting for N
 * background agents to finish" is `pendingBackgroundAgentCount` at the end of
 * the turn. The box "Em segundo plano" is the zone "now" of the layout.
 */
import { describe, expect, it } from "vitest";
import { type Stage, stageAction } from "./fold";
import { splitZones, type TopItem } from "./layout";
import {
  type FeedSnapshot,
  type SubagentInfo,
  type TailChunk,
  type TailReader,
  WorkFeed,
} from "./useWorkFeed";

const SESSION = "37d07171-f30c-4c89-bead-defad0085523";
const CWD = "/home/u/projeto";
const CHUNK = 256 * 1024;

const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const ts = (n: number) => `2026-12-21T23:${String(n).padStart(2, "0")}:00.000Z`;

const ROOT = {
  parentUuid: null,
  isSidechain: false,
  userType: "external",
  entrypoint: "cli",
  cwd: CWD,
  sessionId: SESSION,
  version: "2.1.354",
  gitBranch: "main",
};

type Launch = {
  call: string;
  /** The harness names the agent without the `agent-` the transcript file wears. */
  agent: string;
  description: string;
  prompt: string;
};

const A: Launch = {
  call: "call_aaaaaaaa",
  agent: "5f1c0a9e7b3d2468",
  description: "Card 1 etapa A",
  prompt:
    "Voce e o executor da etapa A do Card 1. Rode o comando sleep 45 e responda pronto.",
};
const B: Launch = {
  call: "call_bbbbbbbb",
  agent: "c47e2b8d1f6a9053",
  description: "Card 1 etapa B",
  prompt:
    "Voce e o executor da etapa B do Card 1. Rode o comando sleep 600 e responda pronto.",
};

const ask = (text: string, n: number) =>
  line({
    ...ROOT,
    promptId: `p${n}`,
    type: "user",
    uuid: `u${n}`,
    timestamp: ts(n),
    permissionMode: "bypassPermissions",
    origin: { kind: "human" },
    promptSource: "typed",
    message: { role: "user", content: text },
  });

/** The call, and the placeholder the harness answers at once: the agent runs in the background. */
const launch = (l: Launch, n: number) =>
  line({
    ...ROOT,
    type: "assistant",
    uuid: `m${n}`,
    timestamp: ts(n),
    message: {
      id: `msg_${l.call}`,
      role: "assistant",
      model: "glm-5.4",
      stop_reason: "tool_use",
      content: [
        {
          type: "tool_use",
          id: l.call,
          name: "Agent",
          input: {
            description: l.description,
            prompt: l.prompt,
            subagent_type: "general-purpose",
            run_in_background: true,
          },
        },
      ],
    },
  }) +
  line({
    ...ROOT,
    type: "user",
    uuid: `r${n}`,
    timestamp: ts(n),
    message: {
      role: "user",
      content: [
        {
          tool_use_id: l.call,
          type: "tool_result",
          content: `Async agent launched successfully. (This tool result is internal metadata - never quote or paste any part of it, including the agentId below, into a user-facing reply.)\nagentId: ${l.agent} (internal ID - do not mention to user. Use SendMessage to: '${l.agent}', summary: '<5-10 word description>' to communicate with this agent.)`,
        },
      ],
    },
    toolUseResult: {
      isAsync: true,
      status: "async_launched",
      agentId: l.agent,
      description: l.description,
      resolvedModel: "glm-5.3-flash",
      prompt: l.prompt,
    },
  });

/** The end of a turn, where the harness counts the background agents it still waits for. */
const turnOver = (pending: number, n: number) =>
  line({
    parentUuid: `m${n}`,
    isSidechain: false,
    type: "system",
    subtype: "turn_duration",
    durationMs: 90120,
    messageCount: 169,
    pendingBackgroundAgentCount: pending,
    timestamp: ts(n),
    uuid: `t${n}`,
    isMeta: false,
    userType: "external",
    entrypoint: "cli",
    cwd: CWD,
    sessionId: SESSION,
    version: "2.1.354",
    gitBranch: "main",
  });

const says = (text: string, n: number) =>
  line({
    ...ROOT,
    type: "assistant",
    uuid: `s${n}`,
    timestamp: ts(n),
    message: {
      id: `msg_s${n}`,
      role: "assistant",
      model: "glm-5.4",
      stop_reason: "end_turn",
      content: [{ type: "text", text }],
    },
  });

/** The transcript of a sub-agent: its first line is the prompt it was given. */
const agentAt = (l: Launch, command: string, n: number) =>
  line({
    parentUuid: null,
    isSidechain: true,
    promptId: `ap${n}`,
    agentId: l.agent,
    type: "user",
    message: { role: "user", content: l.prompt },
    timestamp: ts(n),
  }) +
  line({
    ...ROOT,
    type: "assistant",
    uuid: `aw${n}`,
    timestamp: ts(n + 1),
    message: {
      id: `msg_aw${n}`,
      role: "assistant",
      model: "glm-5.3-flash",
      stop_reason: "tool_use",
      content: [
        {
          type: "tool_use",
          id: `w_${l.agent}`,
          name: "Bash",
          input: { command, description: `Esperar a ${l.description}` },
        },
      ],
    },
  });

/** The harness announcing, in the session, that a background agent is over. */
const notice = (l: Launch, status: "completed" | "stopped", n: number) =>
  line({
    ...ROOT,
    promptId: `n${n}`,
    type: "user",
    uuid: `an${n}`,
    timestamp: ts(n),
    permissionMode: "bypassPermissions",
    origin: { kind: "task-notification", producer: "session-task" },
    promptSource: "system",
    turnOrigin: "task_notification",
    rowSource: "recorded",
    message: {
      role: "user",
      content: `<task-notification>\n<task-id>${l.agent}</task-id>\n<tool-use-id>${l.call}</tool-use-id>\n<output-file>/tmp/claude-1000/-home-u-projeto/${SESSION}/tasks/${l.agent}.output</output-file>\n<status>${status}</status>\n<summary>Agent "${l.description}" ${status === "completed" ? "finished" : "was stopped"}</summary>\n<note>A task-notification fires each time this agent stops with no live background children of its own. The user can send it another message and resume it, so the same task-id may notify more than once.</note>\n<result>pronto</result>\n<usage><subagent_tokens>134560</subagent_tokens><tool_uses>88</tool_uses><duration_ms>2002047</duration_uses></usage>\n</task-notification>`,
    },
  });

type File = { data: string };

/** Stands in for the Rust reader: same offset contract, same 256 KB blocks. */
function reader(
  files: Map<string, File>,
  listing: () => SubagentInfo[],
): TailReader {
  return {
    tail: async (sessionId, offset, agent) => {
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
      const data = file.data.slice(start, start + CHUNK);
      const next = start + data.length;
      return {
        found: true,
        data,
        next_offset: next,
        has_more: next < len,
        clipped: start > 0,
        total: len,
        mtime_ms: undefined,
      } satisfies TailChunk;
    },
    subagents: async () => listing(),
  };
}

/** What the harness said it was waiting for, the last time the session's turn ended. */
const waitingFor = (main: string): number => {
  const counts = [...main.matchAll(/"pendingBackgroundAgentCount":(\d+)/g)];
  const last = counts[counts.length - 1];
  return last ? Number(last[1]) : 0;
};

/** A session with the two background agents of the real tab, both alive. */
function twoAgents() {
  const files = new Map<string, File>([
    [
      `${SESSION}/main`,
      {
        data:
          ask("Lanca os dois executores do Card 1 em segundo plano.", 1) +
          launch(A, 2) +
          turnOver(1, 3) +
          launch(B, 5) +
          says("Dois agentes no circuito: A e B. Fico aqui.", 6) +
          turnOver(2, 6),
      },
    ],
    [`${SESSION}/agent-${A.agent}`, { data: agentAt(A, "sleep 45", 3) }],
    [`${SESSION}/agent-${B.agent}`, { data: agentAt(B, "sleep 600", 5) }],
  ]);
  let closed: string[] = [];
  const listing = (): SubagentInfo[] =>
    [A, B].map((l) => ({
      agent_id: `agent-${l.agent}`,
      size_bytes: files.get(`${SESSION}/agent-${l.agent}`)?.data.length ?? 0,
      mtime_ms: Date.parse(ts(7)),
      tool_use_id: l.call,
      finished: closed.includes(l.agent) ? true : null,
      meta_mtime_ms: closed.includes(l.agent) ? Date.parse(ts(9)) : null,
    }));
  return {
    files,
    listing,
    /** The harness closes an agent once it is over: `finished` in its meta file. */
    close: (...agents: string[]) => {
      closed = closed.concat(agents);
    },
  };
}

/** Reads the session to the end, on the cadence of the panel (1 s reads, 4 s listings). */
async function read(feed: WorkFeed): Promise<FeedSnapshot> {
  feed.start(SESSION);
  for (let i = 0; i < 6; i++) await feed.tick();
  return feed.getSnapshot();
}

const titles = (tops: TopItem[]) =>
  tops.map((top) => (top.kind === "row" ? top.item.title : top.stage.title));
const stages = (tops: TopItem[]): Stage[] =>
  tops.flatMap((top) => (top.kind === "stage" ? [top.stage] : []));

describe("the agents a tool launched in the background are in 'Em segundo plano'", () => {
  it("both are there, the newest on top, each with the task it was given and what it does now", async () => {
    const world = twoAgents();
    const feed = new WorkFeed(reader(world.files, world.listing), () =>
      Date.parse(ts(8)),
    );
    const snapshot = await read(feed);
    const zones = splitZones(snapshot.items, snapshot.stages);
    // "Waiting for 2 background agents to finish": the box holds what the harness waits for.
    expect(waitingFor(world.files.get(`${SESSION}/main`)?.data ?? "")).toBe(2);
    expect(zones.now).toHaveLength(2);
    expect(snapshot.backgroundAgents).toBe(2);
    // Launched first (23:02), second (23:05): the newest reads on top.
    expect(titles(zones.now)).toEqual([
      "Agent(Card 1 etapa B)",
      "Agent(Card 1 etapa A)",
    ]);
    const [b, a] = stages(zones.now);
    if (!a || !b) throw new Error("os dois sao cartoes, nao linhas");
    expect([a.status, b.status]).toEqual(["running", "running"]);
    // The card is tied to the call that launched it: the task of the parent session.
    expect([a.delegation, b.delegation]).toEqual(["main:1", "main:2"]);
    // What each does now: the call it waits for, from its own transcript.
    expect(stageAction(a)?.title).toBe("Rodou Esperar a Card 1 etapa A");
    expect(stageAction(b)?.title).toBe("Rodou Esperar a Card 1 etapa B");
    expect(stageAction(a)?.status).toBe("running");
    // Nothing of them is done yet.
    expect(stages(zones.done)).toEqual([]);
  });

  it("the harness announcing the end of one takes it to 'Feito', and the count goes down", async () => {
    const world = twoAgents();
    const feed = new WorkFeed(reader(world.files, world.listing), () =>
      Date.parse(ts(8)),
    );
    await read(feed);
    // The short one is over: the harness writes the notification in the session, then closes the agent.
    const main = world.files.get(`${SESSION}/main`);
    if (!main) throw new Error("sessao ausente");
    main.data += notice(A, "completed", 9);
    let snapshot = await read(feed);
    let zones = splitZones(snapshot.items, snapshot.stages);
    expect(titles(zones.now)).toEqual(["Agent(Card 1 etapa B)"]);
    expect(snapshot.backgroundAgents).toBe(1);
    world.close(A.agent);
    snapshot = await read(feed);
    zones = splitZones(snapshot.items, snapshot.stages);
    // In "Feito" the card sits among the rows by its first row's timestamp
    // (lib/layout.ts): where the agent began, under what the session said since.
    expect(
      stages(zones.done).map((stage) => [stage.agent, stage.status]),
    ).toEqual([[`agent-${A.agent}`, "done"]]);
    expect(
      zones.done
        .map((top) => (top.kind === "row" ? top.item.title : top.stage.title))
        .slice(0, 2),
    ).toEqual([
      "Disse Dois agentes no circuito: A e B. Fico aqui.",
      "Agent(Card 1 etapa A)",
    ]);
    // The session's own count, had the turn ended then: 1.
    main.data += turnOver(1, 10);
    expect(waitingFor(main.data)).toBe(1);
    expect(zones.now).toHaveLength(1);
  });

  it("an agent the harness stopped leaves the box as interrupted, not as done", async () => {
    const world = twoAgents();
    const feed = new WorkFeed(reader(world.files, world.listing), () =>
      Date.parse(ts(8)),
    );
    await read(feed);
    const main = world.files.get(`${SESSION}/main`);
    if (!main) throw new Error("sessao ausente");
    main.data += notice(B, "stopped", 9);
    const snapshot = await read(feed);
    const zones = splitZones(snapshot.items, snapshot.stages);
    expect(titles(zones.now)).toEqual(["Agent(Card 1 etapa A)"]);
    expect(stages(zones.done)[0]?.status).toBe("interrupted");
  });

  it("without the agents' transcripts the launches are in the box as rows, named by their task", async () => {
    // Another machine, or the listing that has not come yet: the session's
    // transcript alone proves both launches.
    const world = twoAgents();
    const feed = new WorkFeed(
      reader(world.files, () => []),
      () => Date.parse(ts(8)),
    );
    const snapshot = await read(feed);
    const zones = splitZones(snapshot.items, snapshot.stages);
    expect(snapshot.stages).toEqual([]);
    expect(zones.now.map((top) => top.kind)).toEqual(["row", "row"]);
    expect(titles(zones.now)).toEqual([
      "Agent(Card 1 etapa B)",
      "Agent(Card 1 etapa A)",
    ]);
    expect(
      zones.now.flatMap((top) => (top.kind === "row" ? [top.item.status] : [])),
    ).toEqual(["running", "running"]);
    // Known by the transcript alone, each counted once.
    expect(snapshot.backgroundAgents).toBe(2);
  });
});
