/**
 * The owner's law at the fold (card fix-typing-latency-0846 — the proof the
 * two prints of 23/12 demand): a turn that ends with background children
 * alive NEVER settles its request as done — the panel that said "100%
 * pronta" while Paloma and Sanni still ran lied by exactly this count. The
 * request parks running, and the LAST child's end (a task-notification, a
 * TaskStop, or the 4th form — the sub-agent's hand-back) is what completes
 * it. Shapes copied from the tests that already pass against the parser.
 */
import { describe, expect, it } from "vitest";
import { childrenOut, createFold, pushLine } from "./fold";

const line = (o: unknown) => JSON.stringify(o) + String.fromCharCode(10);
const ts = (n: number) => `2026-12-22T14:${String(n).padStart(2, "0")}:00.000Z`;

const ROOT = {
  parentUuid: null,
  isSidechain: false,
  userType: "external",
  cwd: "/home/u/projeto",
  sessionId: "aaaaaaaa-1111-4222-8333-444444444444",
  version: "2.1.354",
};

const AGENT = "5f1c0a9e7b3d2468";

const ask = (n: number) =>
  line({
    ...ROOT,
    promptId: `p${n}`,
    type: "user",
    uuid: `u${n}`,
    timestamp: ts(n),
    permissionMode: "bypassPermissions",
    origin: { kind: "human" },
    promptSource: "typed",
    message: { role: "user", content: "RODA em paralelo e me diz quando acabar" },
  });

const launch = (n: number) =>
  line({
    ...ROOT,
    type: "assistant",
    uuid: `m${n}`,
    timestamp: ts(n),
    message: {
      id: `msg_${n}`,
      role: "assistant",
      model: "glm-5.4",
      stop_reason: "tool_use",
      content: [
        {
          type: "tool_use",
          id: `call_${n}`,
          name: "Agent",
          input: { description: "Etapa A", run_in_background: true },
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
          tool_use_id: `call_${n}`,
          type: "tool_result",
          content: "Async agent launched successfully.",
        },
      ],
    },
    toolUseResult: { isAsync: true, status: "async_launched", agentId: AGENT },
  });

/** The turn ending of itself (end_turn): what settles the open request. */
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

/** The agent's end, as the harness delivers it: a plain user line. */
const noticeOf = (n: number) =>
  line({
    ...ROOT,
    type: "user",
    uuid: `un${n}`,
    timestamp: ts(n),
    message: {
      role: "user",
      content: `<task-notification>\n<task-id>${AGENT}</task-id>\n<status>completed</status>\n</task-notification>`,
    },
  });

/** The 4th form: the meta line that quotes the sub-agent's hand-back. */
const handbackOf = (n: number) =>
  line({
    parentUuid: null,
    isSidechain: false,
    type: "user",
    isMeta: true,
    uuid: `h${n}`,
    timestamp: ts(n),
    message: {
      role: "user",
      content: `<system-reminder id="x">Another Claude session sent a message while you were working:\n<agent-message from="${AGENT}">\n[Subagent hand-back] Etapa A pronta, auditoria 8/8.\n</agent-message></system-reminder>`,
    },
  });

const promptStatus = (blocks: string[]): string => {
  const fold = createFold();
  for (const block of blocks)
    for (const l of block.split("\n")) pushLine(fold, l);
  const item = fold.items.find((i) => i.kind === "prompt");
  return item?.status ?? "sem-prompt";
};

describe("a request with background children never lies as done (card fix-typing-latency-0846)", () => {
  it("turn over with the child alive: the request parks RUNNING (never done)", () => {
    expect(promptStatus([ask(1), launch(2), says("despachei", 3)])).toBe("running");
  });

  it("the last child's task-notification completes the parked request", () => {
    expect(
      promptStatus([ask(1), launch(2), says("despachei", 3), noticeOf(4)]),
    ).toBe("done");
  });

  it("the 4th form — the sub-agent's hand-back — completes it too", () => {
    expect(
      promptStatus([ask(1), launch(2), says("despachei", 3), handbackOf(4)]),
    ).toBe("done");
  });

  it("no background children: the turn settles done as it always did", () => {
    expect(promptStatus([ask(1), says("pronto", 2)])).toBe("done");
  });

  it("the children registry sees the parked launch and closes it by id", () => {
    const fold = createFold();
    for (const block of [ask(1), launch(2)])
      for (const l of block.split("\n")) pushLine(fold, l);
    const askId = fold.items.find((i) => i.kind === "prompt")?.id ?? "";
    expect(childrenOut(fold, askId)).toBe(1);
    pushLine(fold, noticeOf(3));
    expect(childrenOut(fold, askId)).toBe(0);
  });
});
