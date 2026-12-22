import { describe, expect, it } from "vitest";
import { atWork, REQUEST_FRESH_SECONDS, turnOpen } from "./atWork";
import {
  createFold,
  type Fold,
  type ItemStatus,
  pushLine,
  type Stage,
  type WorkItem,
} from "./fold";
import { splitZones } from "./layout";

/**
 * What a tab's icon asks of a session, read the way the panel reads it. The
 * three kinds of work are the three things the box "Em segundo plano" holds:
 * a call of the session still waiting, a sub-agent, an executor or a task.
 */
const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const ts = (n: number) => `2026-12-21T10:00:${String(n).padStart(2, "0")}.000Z`;
const prompt = (text: string, n = 1) =>
  line({
    type: "user",
    timestamp: ts(n),
    message: { role: "user", content: text },
  });
const call = (id: string, n = 2, name = "Read") =>
  line({
    type: "assistant",
    timestamp: ts(n),
    message: {
      role: "assistant",
      model: "m",
      stop_reason: "tool_use",
      content: [{ type: "tool_use", id, name, input: { file_path: "/p/a.ts" } }],
    },
  });
const result = (id: string, n = 3) =>
  line({
    type: "user",
    timestamp: ts(n),
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content: "ok" }],
    },
  });
const answer = (n = 4) =>
  line({
    type: "assistant",
    timestamp: ts(n),
    message: {
      role: "assistant",
      model: "m",
      stop_reason: "end_turn",
      content: [{ type: "text", text: "pronto" }],
    },
  });
const failed = (n = 3) =>
  line({
    type: "assistant",
    timestamp: ts(n),
    isApiErrorMessage: true,
    message: {
      role: "assistant",
      model: "<synthetic>",
      content: [{ type: "text", text: "API Error: 529" }],
    },
  });
const interrupted = (n = 3) =>
  line({
    type: "user",
    timestamp: ts(n),
    message: { role: "user", content: "[Request interrupted by user]" },
  });

function read(...lines: string[]): Fold {
  const fold = createFold();
  for (const l of lines) pushLine(fold, l);
  return fold;
}
const rows = (...lines: string[]): WorkItem[] => read(...lines).items;

const stage = (
  status: ItemStatus,
  extra: Partial<Stage> = {},
): Stage => ({
  agent: "agent-0123456789abcdef01",
  delegation: null,
  title: "Sub-agente 01234567",
  status,
  items: [],
  changes: [],
  ...extra,
});

const ASKED = prompt("roda a suite do Card 1");
const CLOSED = ASKED + call("t1") + result("t1") + answer();
const SESSION_B = "11111111-2222-4333-8444-555555555555";

describe("atWork: is anything in Em segundo plano", () => {
  it("a call of the session still waiting for its result (the agent, a tool in course)", () => {
    expect(atWork(rows(ASKED, call("t1")), [])).toBe(true);
  });

  it("a sub-agent still running (agents in the background)", () => {
    expect(atWork(rows(CLOSED), [stage("running")])).toBe(true);
  });

  it("an executor still alive, and a task still out (work the session launched)", () => {
    const executor = stage("running", {
      worker: { kind: "executor", session: SESSION_B },
    });
    const task = stage("running", {
      worker: { kind: "task", taskId: "b1" },
    });
    expect(atWork(rows(CLOSED), [executor])).toBe(true);
    expect(atWork(rows(CLOSED), [task])).toBe(true);
  });

  it("nothing waiting and nothing running", () => {
    expect(atWork(rows(CLOSED), [])).toBe(false);
    expect(atWork(rows(CLOSED), [stage("done")])).toBe(false);
    expect(atWork(rows(CLOSED), [stage("interrupted"), stage("stale")])).toBe(
      false,
    );
    expect(atWork([], [])).toBe(false);
  });

  it("the same answer as the box gives, whatever the rows and the cards", () => {
    const SESSIONS = [
      [ASKED],
      [ASKED, call("t1")],
      [ASKED, call("t1"), result("t1")],
      [CLOSED],
      [CLOSED, prompt("de novo", 5), call("t2", 6)],
      [CLOSED, prompt("de novo", 5), call("t2", 6), result("t2", 7), failed(8)],
      [CLOSED, interrupted(5)],
    ].map((lines) => rows(...lines));
    const launch = rows(ASKED, call("a1", 2, "Agent"))[1];
    const CARDS = [
      [],
      [stage("running")],
      [stage("done")],
      [stage("stale", { staleHours: 2 })],
      [stage("running", { delegation: launch.id })],
      [stage("done", { delegation: launch.id })],
    ];
    for (const items of SESSIONS)
      for (const stages of CARDS) {
        const expected = splitZones(items, stages).now.length > 0;
        expect(atWork(items, stages)).toBe(expected);
      }
  });
});

describe("turnOpen: is the session's turn still open", () => {
  it("open from the request until the model's answer that closes it", () => {
    expect(turnOpen(read(ASKED))).toBe(true);
    expect(turnOpen(read(ASKED, call("t1")))).toBe(true);
    expect(turnOpen(read(ASKED, call("t1"), result("t1")))).toBe(true);
    expect(turnOpen(read(CLOSED))).toBe(false);
    expect(turnOpen(read(CLOSED, prompt("de novo", 5)))).toBe(true);
  });

  it("closed by the person, closed by a failed answer", () => {
    expect(turnOpen(read(ASKED, call("t1"), interrupted()))).toBe(false);
    expect(turnOpen(read(ASKED, call("t1"), failed()))).toBe(false);
  });

  it("a fold that read no request (the end of a long transcript) goes by what it holds", () => {
    expect(turnOpen(read(call("t9", 40)))).toBe(true);
    expect(turnOpen(read(result("t9", 41)))).toBe(true);
    expect(turnOpen(read(answer(42)))).toBe(false);
    expect(turnOpen(read(answer(42), prompt("de novo", 43)))).toBe(true);
    expect(turnOpen(read(failed(42)))).toBe(false);
    expect(turnOpen(read(interrupted(42)))).toBe(false);
  });

  it("nothing read is nothing known, and a sub-agent has no turn of the session", () => {
    expect(turnOpen(createFold())).toBe(false);
    const agent = createFold("agent-0123456789abcdef01");
    pushLine(agent, call("t1"));
    expect(turnOpen(agent)).toBe(false);
  });
});

describe("how long an open turn stays fresh", () => {
  it("ten minutes: a turn nobody writes to any more is a session that died", () => {
    expect(REQUEST_FRESH_SECONDS).toBe(600);
  });
});
