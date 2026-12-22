/**
 * The ghost cards of the background box: a background Bash task the session
 * itself dispatched, whose end-of-task note the harness absorbed mid-turn and
 * so recorded ONLY as a queued-command attachment (never as a user line).
 * Measured 22/12 on a real session: 12 tasks, the 7 whose note came only in
 * an attachment stayed in "Em segundo plano" forever, because the parser
 * dropped the attachment line as noise; the 5 with a user-line note left
 * normally. The box is the zone "now" of the layout.
 */
import { describe, expect, it } from "vitest";
import { splitZones, type TopItem } from "./layout";
import {
  type FeedSnapshot,
  type TailChunk,
  type TailReader,
  WorkFeed,
} from "./useWorkFeed";

const SESSION = "ec247f58-4b16-8c78-4b16-a97e511dead00";
const CWD = "/home/u/projeto";
const CHUNK = 256 * 1024;

const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const ts = (n: number) => `2026-12-22T12:${String(n).padStart(2, "0")}:12.530Z`;

const ROOT = {
  parentUuid: null,
  isSidechain: false,
  userType: "external",
  entrypoint: "cli",
  cwd: CWD,
  sessionId: SESSION,
  version: "2.1.355",
  gitBranch: "main",
};

/** A Bash dispatch the session moved to the background, as the harness answers it. */
const dispatch = (
  call: string,
  task: string,
  description: string,
  command: string,
  n: number,
) =>
  line({
    ...ROOT,
    type: "assistant",
    uuid: `m${n}`,
    timestamp: ts(n),
    message: {
      id: `msg_${call}`,
      role: "assistant",
      model: "glm-5.3-flash",
      stop_reason: "tool_use",
      content: [
        {
          type: "tool_use",
          id: call,
          name: "Bash",
          input: { command, description },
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
          type: "tool_result",
          tool_use_id: call,
          content: `Command running in background with ID: ${task}. Output is being written to: /tmp/tasks/${task}.output`,
        },
      ],
    },
    toolUseResult: {
      stdout: "",
      stderr: "",
      interrupted: false,
      isImage: false,
      noOutputExpected: false,
      backgroundTaskId: task,
      backgroundOutputPath: `/tmp/tasks/${task}.output`,
    },
  });

/** The note the harness queues mid-turn: a queued-command attachment, never a user line. */
const attached = (task: string, status: string, n: number) =>
  line({
    ...ROOT,
    type: "attachment",
    parentUuid: "u1",
    uuid: `at${n}`,
    timestamp: ts(n),
    attachment: {
      type: "queued_command",
      prompt: `<task-notification>\n<task-id>${task}</task-id>\n<status>${status}</status>\n<summary>Background command "despache" ${status === "completed" ? "completed (exit code 0)" : status}</summary>\n</task-notification>`,
      source_uuid: `s${n}`,
      delivery_id: `d${n}`,
      commandMode: "task-notification",
      origin: { kind: "task-notification", producer: "session-task" },
      rowSource: "recorded",
      runId: `r${n}`,
      timestamp: ts(n),
    },
  });

/** The same note delivered between turns: a plain user line. */
const delivered = (task: string, status: string, n: number) =>
  line({
    ...ROOT,
    type: "user",
    uuid: `un${n}`,
    timestamp: ts(n),
    message: {
      role: "user",
      content: `<task-notification>\n<task-id>${task}</task-id>\n<status>${status}</status>\n<summary>Background command "despache" completed (exit code 0)</summary>\n</task-notification>`,
    },
  });

type File = { data: string };

/** Stands in for the Rust reader: same offset contract, same 256 KB blocks. */
function reader(files: Map<string, File>): TailReader {
  return {
    tail: async (sessionId, offset) => {
      const file = files.get(`${sessionId}/main`);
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
    subagents: async () => [],
  };
}

/** Reads the session to the end, on the cadence of the panel. */
async function read(feed: WorkFeed): Promise<FeedSnapshot> {
  feed.start(SESSION);
  for (let i = 0; i < 6; i++) await feed.tick();
  return feed.getSnapshot();
}

const zonesOf = (snapshot: FeedSnapshot) =>
  splitZones(snapshot.items, snapshot.stages);
const stageStatuses = (tops: TopItem[]): string[] =>
  tops.flatMap((top) => (top.kind === "stage" ? [top.stage.status] : []));
const stageTitles = (tops: TopItem[]): string[] =>
  tops.flatMap((top) => (top.kind === "stage" ? [top.stage.title] : []));

describe("a background task the harness absorbed mid-turn leaves 'Em segundo plano'", () => {
  it("the six absorbed notes do not haunt the box: every finished task is out, the live one stays", async () => {
    // The measured morning: six dispatches, five notes absorbed mid-turn and
    // one between turns; a sixth task still out for real.
    const files = new Map<string, File>([
      [
        `${SESSION}/main`,
        {
          data:
            dispatch("c1", "bh1aaaaa", "Despachar auditor um em fundo", "despache um em fundo", 2) +
            attached("bh1aaaaa", "completed", 3) +
            dispatch("c2", "bh2bbbbb", "Despachar auditor dois em fundo", "despache dois em fundo", 4) +
            attached("bh2bbbbb", "completed", 5) +
            dispatch("c3", "bh3ccccc", "Despachar auditor tres em fundo", "despache tres em fundo", 6) +
            attached("bh3ccccc", "completed", 7) +
            dispatch("c4", "bh4ddddd", "Despachar auditor quatro em fundo", "despache quatro em fundo", 8) +
            attached("bh4ddddd", "completed", 9) +
            dispatch("c5", "bh5eeeee", "Despachar auditor cinco em fundo", "despache cinco em fundo", 10) +
            attached("bh5eeeee", "completed", 11) +
            dispatch("c6", "bh6fffff", "Despachar auditor seis em fundo", "despache seis em fundo", 12) +
            delivered("bh6fffff", "completed", 13) +
            dispatch("c7", "bh7ggggg", "Despachar auditor sete em fundo", "despache sete em fundo", 14),
        },
      ],
    ]);
    const feed = new WorkFeed(reader(files), () => Date.parse(ts(15)));
    const snapshot = await read(feed);
    const zones = zonesOf(snapshot);
    // Only the task still out for real is in the box, on top of nothing.
    expect(zones.now).toHaveLength(1);
    expect(snapshot.backgroundAgents).toBe(1);
    expect(stageStatuses(zones.now)).toEqual(["running"]);
    expect(stageTitles(zones.now)).toEqual(["Despachar auditor sete em fundo"]);
    // The finished ones went to "Feito" with the rows that were read.
    const doneTitles = zones.done.map((top) =>
      top.kind === "row" ? top.item.title : top.stage.title,
    );
    for (const description of [
      "Despachar auditor um em fundo",
      "Despachar auditor dois em fundo",
      "Despachar auditor tres em fundo",
      "Despachar auditor quatro em fundo",
      "Despachar auditor cinco em fundo",
      "Despachar auditor seis em fundo",
    ])
      expect(doneTitles.join("\n")).toContain(description);
    // The newest stays on top everywhere: launched at 14, alone in "now".
    expect(zones.now[0]).toEqual({
      kind: "stage",
      stage: expect.objectContaining({ title: "Despachar auditor sete em fundo" }),
    });
  });

  it("the note lands one tick after the task ends: out of the box within the poll (≤60 s)", async () => {
    const files = new Map<string, File>([
      [
        `${SESSION}/main`,
        {
          data: dispatch("c1", "bh1aaaaa", "Despachar auditor unico em fundo", "despache unico em fundo", 2),
        },
      ],
    ]);
    let clock = Date.parse(ts(10));
    const feed = new WorkFeed(reader(files), () => clock);
    feed.start(SESSION);
    for (let i = 0; i < 4; i++) await feed.tick();
    // Alive: the box holds it.
    expect(zonesOf(feed.getSnapshot()).now).toHaveLength(1);
    // The task ends; the harness records the note as an attachment.
    files.get(`${SESSION}/main`)!.data += attached("bh1aaaaa", "completed", 11);
    clock = Date.parse(ts(12)); // one poll later (POLL_MS = 1000)
    await feed.tick();
    const zones = zonesOf(feed.getSnapshot());
    expect(zones.now).toHaveLength(0);
    expect(feed.getSnapshot().backgroundAgents).toBe(0);
    // The launch row itself is over, with the task it carried.
    const row = feed.getSnapshot().items.find((item) => item.tool === "Bash");
    expect(row?.status).toBe("done");
    expect(row?.backgroundTask?.id).toBe("bh1aaaaa");
  });

  it("a killed task leaves the box too, with no stop signal", async () => {
    const files = new Map<string, File>([
      [
        `${SESSION}/main`,
        {
          data:
            dispatch("c1", "bh1aaaaa", "Despachar auditor morto em fundo", "despache morto em fundo", 2) +
            attached("bh1aaaaa", "killed", 3),
        },
      ],
    ]);
    const feed = new WorkFeed(reader(files), () => Date.parse(ts(10)));
    const snapshot = await read(feed);
    expect(zonesOf(snapshot).now).toHaveLength(0);
    expect(snapshot.backgroundAgents).toBe(0);
  });
});
