import { describe, expect, it } from "vitest";
import { createFold, deriveAgentState, pushLine } from "./fold";
import { WorkFeed, type TailReader } from "./useWorkFeed";
import { splitZones } from "./layout";
import type { LiveWork } from "./vida";

const S = "0a1b2c3d-1a2b-4c3d-8e4f-001122334455";
const T0 = Date.parse("2026-12-24T10:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
let n = 0;
const j = (o: object) => `${JSON.stringify(o)}\n`;
const ask = (ms: number) =>
  j({
    type: "user",
    uuid: `u${++n}`,
    timestamp: iso(ms),
    message: { role: "user", content: "do it" },
  });
const cmd = (id: string, ms: number, resp = ms + 50) =>
  j({
    type: "assistant",
    uuid: `u${++n}`,
    timestamp: iso(ms),
    message: {
      id: `m${++n}`,
      role: "assistant",
      stop_reason: "tool_use",
      content: [
        {
          type: "tool_use",
          id: `t-${id}`,
          name: "Bash",
          input: {
            command: "sleep 9",
            description: id,
            run_in_background: true,
          },
        },
      ],
    },
  }) +
  j({
    type: "user",
    uuid: `u${++n}`,
    timestamp: iso(resp),
    toolUseResult: { backgroundTaskId: id },
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: `t-${id}`, content: "ok" }],
    },
  });
const launch = (id: string, ms: number) =>
  j({
    type: "assistant",
    uuid: `u${++n}`,
    timestamp: iso(ms),
    message: {
      id: `m${++n}`,
      role: "assistant",
      stop_reason: "tool_use",
      content: [
        {
          type: "tool_use",
          id: `t-${id}`,
          name: "Agent",
          input: {
            description: id,
            prompt: `faz ${id}`,
            run_in_background: true,
          },
        },
      ],
    },
  }) +
  j({
    type: "user",
    uuid: `u${++n}`,
    timestamp: iso(ms + 50),
    toolUseResult: { agentId: id, status: "async_launched" },
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: `t-${id}`, content: "ok" }],
    },
  });
const sub = (id: string, ms: number) =>
  j({
    type: "user",
    isSidechain: true,
    uuid: `u${++n}`,
    timestamp: iso(ms),
    message: { role: "user", content: `faz ${id}` },
  }) +
  j({
    type: "assistant",
    isSidechain: true,
    uuid: `u${++n}`,
    timestamp: iso(ms),
    message: {
      id: `m${++n}`,
      role: "assistant",
      stop_reason: "tool_use",
      content: [
        {
          type: "tool_use",
          id: `l${id}`,
          name: "Read",
          input: { file_path: "/x" },
        },
      ],
    },
  });
const driver = (ms: number, shells: number[] = []) => ({
  session: S,
  started_ms: ms,
  shells,
});
const task = (id: string, ms: number, session: string | null = S) => ({
  id,
  session,
  started_ms: ms,
  foreground: false,
});
function setup(watch = false) {
  const w = {
    now: T0,
    main: "",
    subs: new Map<string, string>(),
    live: { known: true, unnamed: false, drivers: [], tasks: [] } as LiveWork,
    onLive: async () => {},
  };
  const reader: TailReader = {
    tail: async (_s, off, ag) => {
      const d = ag ? (w.subs.get(ag) ?? "") : w.main;
      return {
        found: true,
        data: d.slice(off ?? 0),
        next_offset: d.length,
        has_more: false,
        clipped: false,
        total: d.length,
        mtime_ms: null,
      };
    },
    subagents: async () =>
      [...w.subs].map(([id, d]) => ({
        agent_id: id,
        size_bytes: d.length,
        mtime_ms: w.now,
        tool_use_id: `t-${id.slice(6)}`,
        finished: null,
        meta_mtime_ms: null,
      })) as never,
    executors: async () => [],
    live: async () => {
      const look = structuredClone(w.live);
      await w.onLive();
      return look;
    },
  };
  const feed = new WorkFeed(reader, () => w.now, { watch });
  feed.start(S);
  const zones = () => {
    const s = feed.getSnapshot();
    return splitZones(s.items, s.stages);
  };
  const pass = async (ms: number, times = 1) => {
    for (let i = 0; i < times; i++) {
      w.now += ms;
      await feed.tick();
    }
  };
  const box = () =>
    JSON.stringify(
      zones().now.map((x) => ("stage" in x ? x.stage.agent : x.item.id)),
    );
  return { w, feed, pass, box };
}
const A1 = "a00000000000000a1";
describe("alive or over, look by look", () => {
  it("a command launched while the look was under way is not given as over", async () => {
    const { w, pass, box } = setup();
    w.main = ask(T0 - 1000);
    w.live.drivers = [driver(T0 - 9e6)];
    await pass(10);
    w.onLive = async () => {
      if (w.main.includes("bnovo")) return;
      w.main += cmd("bnovo", w.now + 5, w.now + 20);
      w.live.tasks = [task("bnovo", w.now + 6)];
      w.now += 60;
    };
    await pass(7000);
    await pass(100, 3);
    expect(box()).toContain("task-bnovo");
    await pass(7000, 4);
    expect(box()).toContain("task-bnovo");
  });
  it("a command given as over whose process is there after all comes back", async () => {
    const { w, pass, box } = setup();
    w.main = ask(T0 - 9000) + cmd("b1", T0 - 8000);
    w.live.drivers = [driver(T0 - 9e6)];
    w.live.tasks = [task("b1", T0 - 8000)];
    await pass(7000, 2);
    expect(box()).toContain("task-b1");
    w.live.tasks = [];
    await pass(7000, 4);
    expect(box()).not.toContain("task-b1");
    w.live.tasks = [task("b1", T0 - 8000)];
    await pass(7000, 2);
    expect(box()).toContain("task-b1");
  });
  it("an agent whose CLI is seen again comes back", async () => {
    const { w, pass, box } = setup();
    w.main = ask(T0 - 9000) + launch(A1, T0 - 8000);
    w.subs.set(`agent-${A1}`, sub(A1, T0 - 7000));
    w.live.drivers = [driver(T0 - 9e6)];
    await pass(7000, 2);
    expect(box()).toContain(A1);
    w.live.drivers = [];
    await pass(40000, 4);
    expect(box()).not.toContain(A1);
    w.live.drivers = [driver(T0 - 9e6)];
    await pass(7000, 2);
    expect(box()).toContain(A1);
  });
  it("a line dated hours ahead holds no agent whose process is gone", async () => {
    const { w, pass, box } = setup();
    w.main = ask(T0 - 9000) + launch(A1, T0 + 3 * 36e5);
    w.subs.set(`agent-${A1}`, sub(A1, T0 + 3 * 36e5));
    w.live.drivers = [];
    await pass(7000, 6);
    expect(box()).not.toContain(A1);
  });
  it("a machine asleep for hours ends nothing", async () => {
    const { w, pass, box } = setup();
    w.main = ask(T0 - 9000) + cmd("b1", T0 - 8000) + launch(A1, T0 - 8000);
    w.subs.set(`agent-${A1}`, sub(A1, T0 - 7000));
    w.live.drivers = [driver(T0 - 9e6)];
    w.live.tasks = [task("b1", T0 - 8000)];
    await pass(7000, 2);
    await pass(8 * 36e5, 1);
    expect(box()).toContain("task-b1");
    expect(box()).toContain(A1);
  });
  it("looks that could not be made end nothing", async () => {
    const { w, pass, box } = setup();
    w.main = ask(T0 - 9000) + cmd("b1", T0 - 8000);
    w.live.drivers = [driver(T0 - 9e6)];
    w.live.tasks = [task("b1", T0 - 8000)];
    await pass(7000, 2);
    const l = w.live;
    w.live = { ...l, known: false, drivers: [], tasks: [] };
    await pass(7000, 5);
    expect(box()).toContain("task-b1");
    w.live = l;
    await pass(7000, 2);
    expect(box()).toContain("task-b1");
  });
  it("a command alive under a CLI that moved to another session stays", async () => {
    const { w, pass, box } = setup();
    w.main = ask(T0 - 9000) + cmd("b1", T0 - 8000);
    w.live.drivers = [
      { ...driver(T0 - 9e6), session: "11223344-5566-4777-8899-aabbccddeeff" },
    ];
    w.live.tasks = [
      task("b1", T0 - 8000, "11223344-5566-4777-8899-aabbccddeeff"),
    ];
    await pass(7000, 3);
    expect(box()).toContain("task-b1");
  });
  it("a command that outlived its CLI stays under the resumed one", async () => {
    const { w, pass, box } = setup();
    w.main = ask(T0 - 9e6) + cmd("b1", T0 - 8.9e6);
    w.live.drivers = [driver(T0 - 1000)];
    w.live.tasks = [task("b1", T0 - 8.9e6)];
    await pass(7000, 3);
    expect(box()).toContain("task-b1");
  });
  it("in a watch, a silent agent glows while its CLI lives and only then", async () => {
    const { w, pass, feed } = setup(true);
    w.main = ask(T0 - 9e6) + launch(A1, T0 - 8.9e6);
    w.subs.set(`agent-${A1}`, sub(A1, T0 - 8.8e6));
    w.live.drivers = [driver(T0 - 9.9e6)];
    await pass(7000, 2);
    expect(feed.work()?.state).toBe("live");
    w.live.drivers = [];
    await pass(7000, 4);
    expect(feed.work()?.state).not.toBe("live");
  });
  it("a command the turn waits for is not one in the background", async () => {
    const { w, pass, box } = setup();
    w.main = ask(T0 - 9e5);
    w.live.drivers = [driver(T0 - 9e6)];
    w.live.tasks = [
      { ...task("bfrente", T0 - 8e5), foreground: true },
      task("bfundo", T0 - 8e5),
    ];
    await pass(7000, 3);
    expect(box()).not.toContain("task-bfrente");
    expect(box()).toContain("task-bfundo");
  });
  it("a command says how it ended: failed, stopped or done", async () => {
    const { w, pass, box, feed } = setup();
    const note = (id: string, status: string) =>
      j({
        type: "attachment",
        timestamp: iso(T0 - 1000),
        attachment: {
          type: "queued_command",
          commandMode: "task-notification",
          prompt: `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>x</summary>\n</task-notification>`,
        },
      });
    const ends = ["failed", "killed", "stopped", "completed"];
    w.main = ask(T0 - 9000) + ends.map((e) => cmd(`b${e}`, T0 - 8000)).join("");
    w.live.drivers = [driver(T0 - 9e6)];
    w.live.tasks = ends.map((e) => task(`b${e}`, T0 - 8000));
    await pass(7000, 2);
    expect(box()).toContain("task-bfailed");
    w.main += ends.map((e) => note(`b${e}`, e)).join("");
    await pass(7000, 2);
    expect(box()).toBe("[]");
    const said = feed
      .getSnapshot()
      .items.filter((item) => item.tool === "Bash")
      .map((item) => item.status);
    expect(said).toEqual(["error", "interrupted", "interrupted", "done"]);
  });
  it("an answered request with nothing out but what nobody can prove is not at work", async () => {
    const { w, pass, feed } = setup();
    const said = j({
      type: "assistant",
      uuid: "fim",
      timestamp: iso(T0 - 60_000),
      message: {
        id: "mfim",
        role: "assistant",
        stop_reason: "end_turn",
        content: [{ type: "text", text: "ok" }],
      },
    });
    w.main = ask(T0 - 9e6) + cmd("b1", T0 - 8.9e6) + said;
    const asked = () =>
      feed.getSnapshot().items.find((item) => item.kind === "prompt")?.status;
    w.live.drivers = [driver(T0 - 9.9e6)];
    w.live.tasks = [task("b1", T0 - 8.9e6)];
    await pass(7000, 2);
    expect(asked()).toBe("running");
    w.live = { ...w.live, known: false, drivers: [], tasks: [] };
    await pass(7000, 2);
    expect(asked()).toBe("stale");
  });
  it("a Monitor launched in the same message holds no command that is over", async () => {
    const { w, pass, box } = setup();
    w.main = ask(T0 - 9000) + cmd("b1", T0 - 8000);
    w.live.drivers = [driver(T0 - 9e6, [T0 - 8000])];
    w.live.tasks = [task("b1", T0 - 8000)];
    await pass(7000, 2);
    expect(box()).toContain("task-b1");
    w.live.tasks = [];
    await pass(7000, 3);
    expect(box()).toBe("[]");
  });
  it("a command stopped in the background does not make its agent interrupted", () => {
    const fold = createFold(A1);
    const note = {
      type: "user",
      isMeta: true,
      timestamp: iso(T0 - 5000),
      message: {
        role: "user",
        content:
          "[SYSTEM NOTIFICATION - NOT USER INPUT]\nThis is an automated background-task event, NOT a message from the user.\n\n<task-notification>\n<task-id>b1</task-id>\n<status>killed</status>\n<summary>x</summary>\n</task-notification>",
      },
    };
    for (const line of (cmd("b1", T0 - 8000) + j(note)).trim().split("\n"))
      pushLine(fold, line);
    expect(fold.items[0].status).toBe("interrupted");
    expect(
      deriveAgentState(fold, [{ kind: "meta-finished", atMs: T0 }], true)
        .status,
    ).toBe("done");
  });
});
