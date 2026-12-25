import { describe, expect, it } from "vitest";
import {
  type AgentSignal,
  type AgentState,
  type AgentView,
  backgroundTaskOf,
  buildStages,
  changedFiles,
  createFold,
  DETAIL_MAX,
  deriveAgentState,
  describeInput,
  type Fold,
  hasInterruptedCall,
  hasRunningTools,
  IDLE_SECONDS,
  isSettled,
  lineCount,
  loopDeFalhas,
  patchStats,
  pushLine,
  RESUME_GRACE_MS,
  shortAgent,
  stageAction,
  streamIdleSeconds,
  childrenOut,
  type WorkItem,
} from "./fold";

const T = (n: number) =>
  `2026-12-08T18:${String(42).padStart(2, "0")}:${String(n).padStart(2, "0")}.000Z`;
const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const prompt = (text: string, n = 1) =>
  line({
    type: "user",
    timestamp: T(n),
    message: { role: "user", content: text },
  });
const toolUse = (id: string, name: string, input: unknown, n = 2) =>
  line({
    type: "assistant",
    timestamp: T(n),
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
  n = 3,
) =>
  line({
    type: "user",
    timestamp: T(n),
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content }],
    },
    ...extra,
  });
const say = (text: string, stop: string, n = 4) =>
  line({
    type: "assistant",
    timestamp: T(n),
    message: {
      role: "assistant",
      model: "glm-5.4",
      stop_reason: stop,
      content: [{ type: "text", text }],
    },
  });

function feedOf(...lines: string[]): Fold {
  const fold = createFold();
  for (const l of lines) pushLine(fold, l);
  return fold;
}

describe("pushLine", () => {
  it("prompt, speech and tool calls become titled items in order", () => {
    const fold = feedOf(
      prompt("conserta a aba"),
      say("vou olhar", "tool_use"),
      toolUse("t1", "Read", { file_path: "/r/a.ts" }),
    );
    expect(fold.items.map((i) => i.title)).toEqual([
      "Pedido: conserta a aba",
      "Disse vou olhar",
      "Leu a.ts",
    ]);
    expect(fold.items.map((i) => i.kind)).toEqual(["prompt", "say", "tool"]);
    expect(fold.items.map((i) => i.id)).toEqual(["main:0", "main:1", "main:2"]);
    expect(fold.model).toBe("glm-5.4");
  });

  it("a call with no result yet is running; the result settles it as done or error", () => {
    const running = feedOf(toolUse("t1", "Bash", { command: "ls" }));
    expect(running.items[0].status).toBe("running");
    expect(hasRunningTools(running)).toBe(true);

    const done = feedOf(
      toolUse("t1", "Bash", { command: "ls" }),
      toolResult("t1", "a\nb"),
    );
    expect(done.items[0].status).toBe("done");
    expect(done.items[0].output).toBe("a\nb");
    expect(hasRunningTools(done)).toBe(false);

    const failed = feedOf(
      toolUse("t1", "Bash", { command: "ls" }),
      toolResult("t1", "boom"),
    );
    const withError = feedOf(
      toolUse("t1", "Bash", { command: "ls" }),
      line({
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "t1",
              content: "boom",
              is_error: true,
            },
          ],
        },
      }),
    );
    expect(failed.items[0].status).toBe("done");
    expect(withError.items[0].status).toBe("error");
  });

  it("a result for an unknown call is dropped", () => {
    const fold = feedOf(toolResult("nope", "x"));
    expect(fold.items).toEqual([]);
  });

  it("telemetry lines that repeat the same blocks never count twice", () => {
    const fold = feedOf(
      line({
        type: "api-request-blob",
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "t1",
              name: "Bash",
              input: { command: "ls" },
            },
          ],
        },
      }),
      toolUse("t1", "Bash", { command: "ls" }),
    );
    expect(fold.items).toHaveLength(1);
  });

  it("thinking blocks are not actions", () => {
    const fold = feedOf(
      line({
        type: "assistant",
        message: {
          role: "assistant",
          stop_reason: "tool_use",
          content: [{ type: "thinking", thinking: "hmm", signature: "s" }],
        },
      }),
    );
    expect(fold.items).toEqual([]);
  });
});

describe("file changes", () => {
  it("an Edit counts lines from the result patch and points at the first edited line", () => {
    const fold = feedOf(
      toolUse("t1", "Edit", {
        file_path: "/r/a.ts",
        old_string: "x",
        new_string: "y",
      }),
      toolResult("t1", "ok", {
        toolUseResult: {
          filePath: "/r/a.ts",
          structuredPatch: [
            {
              oldStart: 110,
              oldLines: 2,
              newLines: 2,
              lines: [" a", "-x", "+y", " b", "+c"],
            },
            { oldStart: 200, oldLines: 1, newLines: 0, lines: ["-d"] },
          ],
        },
      }),
    );
    const item = fold.items[0];
    expect(item.change).toEqual({ added: 2, removed: 2, created: false });
    // The hunk opens with a context line: the edit itself is one lower.
    expect(item.file).toEqual({ path: "/r/a.ts", line: 111 });
    expect(changedFiles(fold.items)).toEqual([
      expect.objectContaining({
        path: "/r/a.ts",
        name: "a.ts",
        added: 2,
        removed: 2,
        created: false,
        last: item,
      }),
    ]);
  });

  it("a batch of edits in one result adds up", () => {
    const stats = patchStats([
      { structuredPatch: [{ oldStart: 5, lines: ["+a"] }] },
      { structuredPatch: [{ oldStart: 9, lines: ["-b", "+c", "+d"] }] },
    ]);
    expect(stats).toEqual({ added: 3, removed: 1, line: 5 });
    expect(patchStats({})).toBeNull();
    expect(patchStats("x")).toBeNull();
  });

  it("a Write of a new file says so, and a later edit sums into the same file", () => {
    const fold = feedOf(
      toolUse("t1", "Write", { file_path: "/r/n.ts", content: "a\nb" }),
      toolResult("t1", "ok", {
        toolUseResult: {
          type: "create",
          structuredPatch: [{ oldStart: 0, lines: ["+a", "+b"] }],
        },
      }),
      toolUse("t2", "Edit", { file_path: "/r/n.ts" }, 5),
      toolResult(
        "t2",
        "ok",
        {
          toolUseResult: {
            structuredPatch: [{ oldStart: 2, lines: ["-b", "+B"] }],
          },
        },
        6,
      ),
    );
    expect(fold.items[0].change).toEqual({
      added: 2,
      removed: 0,
      created: true,
    });
    const files = changedFiles(fold.items);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ added: 3, removed: 1, created: true });
    expect(files[0].last).toBe(fold.items[1]);
  });

  it("a file the harness just created comes back with an EMPTY patch: its lines are the content", () => {
    // Shape measured on real sessions: 637 of 644 Write results that create
    // a file carry structuredPatch: [] and the content that was written.
    const fold = feedOf(
      toolUse("t1", "Write", { file_path: "/r/novo.ts", content: "a\nb\nc\n" }),
      toolResult("t1", "File created successfully at: /r/novo.ts", {
        toolUseResult: {
          type: "create",
          filePath: "/r/novo.ts",
          content: "a\nb\nc\n",
          originalFile: "",
          structuredPatch: [],
          userModified: false,
        },
      }),
    );
    expect(fold.items[0].change).toEqual({
      added: 3,
      removed: 0,
      created: true,
    });
  });

  it("a file rewritten in place is not new and keeps the patch count", () => {
    const fold = feedOf(
      toolUse("t1", "Write", { file_path: "/r/velho.ts", content: "a\nb\n" }),
      toolResult("t1", "ok", {
        toolUseResult: {
          type: "update",
          content: "a\nb\n",
          structuredPatch: [{ oldStart: 1, lines: ["-x", "+a", "+b"] }],
        },
      }),
    );
    expect(fold.items[0].change).toEqual({
      added: 2,
      removed: 1,
      created: false,
    });
  });

  it("titles never carry a secret", () => {
    const fold = feedOf(
      toolUse("t1", "Bash", {
        command:
          "curl -H 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123' x",
      }),
      toolUse("t2", "WebFetch", { url: "https://a.co/?token=abc" }),
    );
    expect(fold.items[0].title).toContain("<REDACTED");
    expect(fold.items[0].title).not.toContain("abcdefghijklmnopqrstuvwxyz0123");
    expect(fold.items[1].title).not.toContain("token=abc");
  });

  it("a key the cut would leave too short is masked, in the title and in the detail", () => {
    // The pattern needs 20 characters after `sk-ant-`: cut first, the 9 that
    // reach the title would not match and the prefix would show.
    const key = `sk-ant-${"k".repeat(40)}`;
    const lead = "x ".repeat(55);
    const command = `${lead}${key}${"y".repeat(143)}`;
    const fold = feedOf(
      toolUse("t1", "Bash", { command }),
      toolResult("t1", `${"o ".repeat(295)}${key}`),
    );
    expect(command).toHaveLength(300);
    expect(fold.items[0].title).toHaveLength("Rodou ".length + 120);
    expect(fold.items[0].title).not.toContain("sk-ant-");
    expect(fold.items[0].title).toContain(lead.trimEnd());
    expect(fold.items[0].title).toContain("<REDACTED");
    expect(fold.items[0].input).toContain("<REDACTED");
    expect(fold.items[0].input).not.toContain("sk-ant-");
    expect(fold.items[0].output).toContain("<REDACTED");
    expect(fold.items[0].output).not.toContain("sk-ant-");
    const said = feedOf(prompt(`${lead}${key}${"q".repeat(200)}`));
    expect(said.items[0].title).not.toContain("sk-ant-");
    expect(said.items[0].input).not.toContain("sk-ant-");
  });

  it("lineCount counts the way an editor does", () => {
    expect(lineCount("")).toBe(0);
    expect(lineCount(undefined)).toBe(0);
    expect(lineCount("a")).toBe(1);
    expect(lineCount("a\nb\n")).toBe(2);
    expect(lineCount("a\nb\n\n")).toBe(3);
  });

  it("a call that never got its patch reports zero lines", () => {
    const fold = feedOf(toolUse("t1", "Edit", { file_path: "/r/a.ts" }));
    expect(fold.items[0].change).toEqual({
      added: 0,
      removed: 0,
      created: false,
    });
  });
});

describe("delegations", () => {
  it("keeps the prompt and, once the harness names it, the sub-agent id", () => {
    const fold = feedOf(
      toolUse("t1", "Agent", {
        description: "Revisa",
        prompt: "revise o plano",
        subagent_type: "general-purpose",
      }),
    );
    expect(fold.items[0].title).toBe("Delegou Revisa");
    expect(fold.items[0].delegation).toBe("revise o plano");
    pushLine(
      fold,
      toolResult("t1", "launched", {
        toolUseResult: {
          agentId: "agent-ae0f48925f8d67260",
          status: "async_launched",
        },
      }),
    );
    expect(fold.items[0].agentId).toBe("agent-ae0f48925f8d67260");
  });

  it("a sub-agent transcript starts with the delegation's prompt", () => {
    const fold = createFold("agent-ae0f48925f8d67260");
    pushLine(fold, prompt("revise o plano"));
    expect(fold.firstPrompt).toBe("revise o plano");
    pushLine(fold, toolUse("s1", "Read", { file_path: "/r/a.ts" }));
    expect(fold.items[1].id).toBe("agent-ae0f48925f8d67260:1");
  });

  it("is settled only after a turn that ends without calling anything", () => {
    const fold = createFold("agent-x");
    pushLine(fold, toolUse("s1", "Read", { file_path: "/r/a.ts" }));
    pushLine(fold, toolResult("s1", "ok"));
    pushLine(fold, say("pronto", "end_turn"));
    expect(isSettled(fold)).toBe(true);
    pushLine(fold, say("ainda nao", "tool_use"));
    expect(isSettled(fold)).toBe(false);
  });

  it("is not over while a call of the turn that ended is still waiting", () => {
    // Two lines of ONE message (`message.id`): the model's last word ends the
    // turn, and the call made with it has not been answered.
    const fold = createFold("agent-x");
    pushLine(
      fold,
      line({
        type: "assistant",
        timestamp: T(2),
        message: {
          id: "m1",
          role: "assistant",
          stop_reason: "tool_use",
          content: [{ type: "tool_use", id: "s1", name: "Read", input: {} }],
        },
      }),
    );
    pushLine(
      fold,
      line({
        type: "assistant",
        timestamp: T(3),
        message: {
          id: "m1",
          role: "assistant",
          stop_reason: "end_turn",
          content: [{ type: "text", text: "pronto" }],
        },
      }),
    );
    expect(fold.items[0].status).toBe("running");
    expect(isSettled(fold)).toBe(false);
    pushLine(fold, toolResult("s1", "ok"));
    expect(isSettled(fold)).toBe(true);
  });

  it("lines without message.id are messages of their own: the next one interrupts the call left behind", () => {
    // Old transcripts and fixtures carry no `message.id`.
    const fold = createFold("agent-x");
    pushLine(fold, toolUse("s1", "Read", { file_path: "/r/a.ts" }));
    pushLine(fold, say("pronto", "end_turn"));
    expect(fold.items[0].status).toBe("interrupted");
    expect(isSettled(fold)).toBe(true);
  });

  it("a turn stopped by a stop sequence ends the agent like end_turn", () => {
    const fold = createFold("agent-x");
    pushLine(fold, toolUse("s1", "Read", { file_path: "/r/a.ts" }));
    pushLine(fold, toolResult("s1", "ok"));
    pushLine(fold, say("", "stop_sequence"));
    expect(isSettled(fold)).toBe(true);
    pushLine(fold, say("seguindo", "max_tokens"));
    expect(isSettled(fold)).toBe(false);
  });

  it("rows carry the model that produced them", () => {
    const fold = feedOf(
      prompt("oi"),
      toolUse("t1", "Read", { file_path: "/r/a.ts" }),
      toolResult("t1", "ok"),
      say("feito", "end_turn"),
    );
    expect(fold.items.map((i) => i.model)).toEqual([
      undefined,
      "glm-5.4",
      "glm-5.4",
    ]);
  });

  it("a line the harness signs <synthetic> names no model: the last real one stays", () => {
    // Measured 19/12 in real transcripts: every API error line comes signed
    // "<synthetic>", and read as a model it replaced the session's own.
    const apiError = line({
      type: "assistant",
      isApiErrorMessage: true,
      timestamp: T(5),
      message: {
        role: "assistant",
        model: "<synthetic>",
        stop_reason: "stop_sequence",
        content: [{ type: "text", text: "API Error: credit balance too low" }],
      },
    });
    expect(feedOf(prompt("oi"), say("vou", "tool_use"), apiError).model).toBe(
      "glm-5.4",
    );
    expect(feedOf(prompt("oi"), apiError).model).toBeUndefined();
  });
});

describe("buildStages", () => {
  const A = "agent-ae0f48925f8d67260";
  const B = "agent-be0f48925f8d67260";
  const C = "agent-ce0f48925f8d67260";
  const row = (id: string, n: number, extra: Partial<WorkItem> = {}) =>
    ({
      id,
      ts: T(n),
      kind: "tool",
      title: id,
      status: "done",
      input: "",
      output: "",
      ...extra,
    }) satisfies WorkItem;
  const delegation = (
    id: string,
    n: number,
    title: string,
    status: WorkItem["status"] = "done",
    extra: Partial<WorkItem> = {},
  ) => row(id, n, { title, status, tool: "Agent", ...extra });
  const agentRow = (
    agent: string,
    n: number,
    parent: string | null,
    extra: Partial<WorkItem> = {},
  ) =>
    row(`${agent}:${n}`, n, { agent, ...(parent ? { parent } : {}), ...extra });

  /** The feed's word on an agent not tied to a call: settled, or still running. */
  const settled =
    (...over: string[]) =>
    (agent: string): AgentView =>
      over.includes(agent) ? { status: "done" } : { status: "running" };

  it("groups the rows by agent under their delegation, with its status and title", () => {
    const items = [
      delegation("main:0", 1, "Delegou Revisa o plano", "running"),
      row("main:1", 2),
      agentRow(A, 3, "main:0", {
        kind: "prompt",
        title: "Pedido: revise o plano",
      }),
      agentRow(A, 4, "main:0", {
        title: "Editou p.ts",
        file: { path: "/r/p.ts" },
        change: { added: 3, removed: 1, created: false },
        model: "glm-5.4",
      }),
    ];
    expect(buildStages(items, settled())).toEqual([
      {
        agent: A,
        delegation: "main:0",
        title: "Revisa o plano",
        status: "running",
        model: "glm-5.4",
        items: [items[2], items[3]],
        changes: [
          expect.objectContaining({
            path: "/r/p.ts",
            added: 3,
            removed: 1,
            last: items[3],
          }),
        ],
      },
    ]);
  });

  it("a failed delegation makes the stage an error", () => {
    const items = [
      delegation("main:0", 1, "Delegou Escreve testes", "error"),
      agentRow(A, 2, "main:0"),
    ];
    expect(buildStages(items, settled(A))[0]).toMatchObject({
      delegation: "main:0",
      title: "Escreve testes",
      status: "error",
    });
  });

  it("an agent not tied to a delegation is named by its id and over once the feed says it settled", () => {
    expect(buildStages([agentRow(A, 1, null)], settled())[0]).toMatchObject({
      delegation: null,
      title: "Sub-agente ae0f4892",
      status: "running",
    });
    expect(buildStages([agentRow(A, 1, null)], settled(A))[0]).toMatchObject({
      status: "done",
    });
    expect(shortAgent(B)).toBe("be0f4892");
  });

  it("a delegation whose agent was stopped makes the stage interrupted, and a stale one stale with its hours", () => {
    const stopped = [
      delegation("main:0", 1, "Delegou Captura o painel", "interrupted"),
      agentRow(A, 2, "main:0", { status: "interrupted" }),
    ];
    expect(buildStages(stopped, settled())[0]).toMatchObject({
      agent: A,
      status: "interrupted",
    });
    expect(buildStages(stopped, settled())[0]).not.toHaveProperty("staleHours");
    const stale = buildStages(
      [
        delegation("main:0", 1, "Delegou Captura o painel", "stale", {
          staleHours: 12,
        }),
        agentRow(A, 2, "main:0"),
      ],
      settled(),
    );
    expect(stale[0]).toMatchObject({
      agent: A,
      status: "stale",
      staleHours: 12,
    });
    // An agent with no card tied to a call takes the hours from the feed's word.
    const orphan = buildStages([agentRow(B, 1, null)], () => ({
      status: "stale",
      staleHours: 3,
    }));
    expect(orphan[0]).toMatchObject({
      agent: B,
      status: "stale",
      staleHours: 3,
    });
    // Interrupted and stale are not running: they sort with the finished ones.
    const order = buildStages(
      [
        delegation("main:0", 1, "Delegou X", "interrupted"),
        agentRow(A, 2, "main:0"),
        delegation("main:1", 3, "Delegou Y", "running"),
        agentRow(B, 4, "main:1"),
      ],
      settled(),
    );
    expect(order.map((s) => [s.agent, s.status])).toEqual([
      [B, "running"],
      [A, "interrupted"],
    ]);
  });

  it("rows of the main session are not a stage", () => {
    expect(
      buildStages(
        [
          row("main:0", 1),
          delegation("main:0", 1, "Delegou X"),
          row("main:1", 2),
        ],
        settled(),
      ),
    ).toEqual([]);
  });

  it("running stages come first, then the oldest", () => {
    const items = [
      delegation("main:0", 1, "Delegou A"),
      agentRow(A, 2, "main:0"),
      delegation("main:1", 3, "Delegou B", "running"),
      agentRow(B, 4, "main:1"),
      agentRow(C, 5, null),
    ];
    expect(
      buildStages(items, settled()).map((s) => [s.agent, s.status]),
    ).toEqual([
      [B, "running"],
      [C, "running"],
      [A, "done"],
    ]);
  });

  it("a delegation made by a sub-agent is the stage of the agent it launched", () => {
    const items = [
      delegation("main:0", 1, "Delegou Revisa o plano"),
      agentRow(A, 2, "main:0"),
      delegation(`${A}:3`, 3, "Delegou Confere os testes", "running"),
      agentRow(C, 4, `${A}:3`),
    ];
    expect(buildStages(items, settled(A))).toEqual([
      expect.objectContaining({
        agent: C,
        delegation: `${A}:3`,
        title: "Confere os testes",
        status: "running",
      }),
      expect.objectContaining({ agent: A, status: "done" }),
    ]);
  });

  it("stages that would read the same carry their agent's id", () => {
    const items = [
      delegation("main:0", 1, "Delegou Revisa o plano"),
      agentRow(A, 2, "main:0"),
      agentRow(B, 3, "main:0"),
      delegation("main:1", 4, "Delegou Escreve testes"),
      agentRow(C, 5, "main:1"),
    ];
    expect(buildStages(items, settled()).map((s) => s.title)).toEqual([
      `Revisa o plano · ${shortAgent(A)}`,
      `Revisa o plano · ${shortAgent(B)}`,
      "Escreve testes",
    ]);
  });
});

describe("a call that never got its result", () => {
  /** An assistant line of message `message` calling `id`; no id makes the line a message of its own. */
  const call = (
    id: string,
    message?: string,
    n = 2,
    extra: Record<string, unknown> = {},
  ) =>
    line({
      type: "assistant",
      timestamp: T(n),
      ...extra,
      message: {
        id: message,
        role: "assistant",
        model: "glm-5.4",
        stop_reason: "tool_use",
        content: [
          { type: "tool_use", id, name: "Bash", input: { command: id } },
        ],
      },
    });
  const says = (message: string | undefined, n = 5, text = "seguindo") =>
    line({
      type: "assistant",
      timestamp: T(n),
      message: {
        id: message,
        role: "assistant",
        model: "glm-5.4",
        stop_reason: "end_turn",
        content: [{ type: "text", text }],
      },
    });
  const notice = (status: string, taskId = "a2a615c382cb2e500", n = 6) =>
    line({
      type: "user",
      timestamp: T(n),
      message: {
        role: "user",
        content: `<task-notification>\n<task-id>${taskId}</task-id>\n<status>${status}</status>\n<summary>x</summary>\n</task-notification>`,
      },
    });
  const interruptedNote = (n = 6) =>
    line({
      type: "user",
      timestamp: T(n),
      message: { role: "user", content: "[Request interrupted by user]" },
    });
  const statusOf = (fold: Fold) => fold.items.map((i) => i.status);

  it("two calls of one message, both answered, are both done", () => {
    const fold = feedOf(
      call("a", "m1"),
      call("b", "m1", 2.5),
      toolResult("a", "ok", {}, 3),
      toolResult("b", "ok", {}, 4),
    );
    expect(statusOf(fold)).toEqual(["done", "done"]);
    expect(hasRunningTools(fold)).toBe(false);
  });

  it("with the file at its end a call still waiting is running: nothing came after it", () => {
    expect(feedOf(call("a", "m1"), toolResult("a", "ok")).items[0].status).toBe(
      "done",
    );
    const waiting = feedOf(
      call("a", "m1"),
      call("b", "m1", 2.5),
      toolResult("a", "ok"),
    );
    expect(statusOf(waiting)).toEqual(["done", "running"]);
    expect(hasInterruptedCall(waiting)).toBe(false);
  });

  it("a line of the model from ANOTHER message after it makes it interrupted", () => {
    const fold = feedOf(
      call("a", "m1"),
      toolResult("outra", "ok de outra chamada"),
      says("m2"),
    );
    expect(fold.items[0].status).toBe("interrupted");
    expect(hasInterruptedCall(fold)).toBe(true);
    // The result of another call, on its own, proves nothing.
    expect(
      feedOf(call("a", "m1"), toolResult("outra", "ok")).items[0].status,
    ).toBe("running");
  });

  it("a call still waiting when the turn is interrupted, or when the person asks again, is interrupted", () => {
    expect(statusOf(feedOf(call("a", "m1"), interruptedNote()))).toEqual([
      "interrupted",
    ]);
    expect(feedOf(call("a", "m1"), prompt("de novo")).items[0].status).toBe(
      "interrupted",
    );
  });

  it("the harness's notes are not the model going on: the call stays running", () => {
    for (const note of [
      notice("stopped"),
      notice("completed"),
      notice("running"),
      line({
        type: "user",
        timestamp: T(6),
        message: {
          role: "user",
          content: "<local-command-stdout>ok</local-command-stdout>",
        },
      }),
    ]) {
      expect(feedOf(call("a", "m1"), note).items[0].status, note).toBe(
        "running",
      );
    }
    // Nor a line the harness injected as if the model had said it.
    const injected = (n: number) =>
      line({
        type: "assistant",
        isMeta: true,
        timestamp: T(n),
        message: {
          id: "m2",
          role: "assistant",
          stop_reason: "end_turn",
          content: [{ type: "text", text: "lembranca injetada" }],
        },
      });
    // The injected text is a row like any speech; the call before it is untouched.
    expect(
      statusOf(
        feedOf(
          call("a", "m1"),
          injected(5),
          call("meta", "m2", 6, { isMeta: true }),
        ),
      ),
    ).toEqual(["running", "done", "running"]);
    expect(feedOf(call("a", "m1"), injected(5)).afterModel).toBe("none");
  });

  it("a result that arrives late wins: the call goes back to done or error", () => {
    const fold = feedOf(call("a", "m1"), says("m2"));
    expect(fold.items[0].status).toBe("interrupted");
    pushLine(fold, toolResult("a", "chegou", {}, 7));
    expect(fold.items[0].status).toBe("done");
    expect(fold.items[0].output).toBe("chegou");
    expect(hasInterruptedCall(fold)).toBe(false);
    const failed = feedOf(call("b", "m1"), says("m2"));
    pushLine(
      failed,
      line({
        type: "user",
        timestamp: T(7),
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "b",
              content: "boom",
              is_error: true,
            },
          ],
        },
      }),
    );
    expect(failed.items[0].status).toBe("error");
    // A result that comes before anything interrupts it only settles it.
    expect(
      feedOf(call("c", "m1"), toolResult("c", "ok"), says("m2")).items[0]
        .status,
    ).toBe("done");
  });

  it("a line without message.id is a message of its own", () => {
    // Two calls in one line without id: one message, they wait together.
    const both = feedOf(
      line({
        type: "assistant",
        timestamp: T(2),
        message: {
          role: "assistant",
          stop_reason: "tool_use",
          content: [
            { type: "tool_use", id: "a", name: "Bash", input: {} },
            { type: "tool_use", id: "b", name: "Read", input: {} },
          ],
        },
      }),
    );
    expect(statusOf(both)).toEqual(["running", "running"]);
    // Another line without id is another message.
    expect(feedOf(call("a"), says(undefined)).items[0].status).toBe(
      "interrupted",
    );
    // The same message split over lines is still one message.
    expect(
      statusOf(
        feedOf(call("a", "m1"), call("b", "m1", 3), toolResult("a", "ok")),
      ),
    ).toEqual(["done", "running"]);
  });
});

describe("what a stream says about the agents it launched", () => {
  const notice = (status: string, n: number, taskId = "a2a615c382cb2e500") =>
    line({
      type: "user",
      timestamp: T(n),
      message: {
        role: "user",
        content: `<task-notification>\n<task-id>${taskId}</task-id>\n<status>${status}</status>\n<summary>x</summary>\n</task-notification>`,
      },
    });
  const stopCall = (n: number) =>
    line({
      type: "assistant",
      timestamp: T(n),
      message: {
        id: "m9",
        role: "assistant",
        stop_reason: "tool_use",
        content: [
          {
            type: "tool_use",
            id: "s1",
            name: "TaskStop",
            input: { task_id: "a2a615c382cb2e500" },
          },
        ],
      },
    });
  const stopResult = (
    toolUseResult: unknown,
    extra: Record<string, unknown> = {},
    n = 7,
  ) =>
    line({
      type: "user",
      timestamp: T(n),
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "s1",
            content:
              '{"message":"Successfully stopped task: a2a615c382cb2e500 (Capture current pane)","task_id":"a2a615c382cb2e500","task_type":"local_bash","command":"x"}',
            ...extra,
          },
        ],
      },
      toolUseResult,
    });

  it("a notification is a signal with the carimbo of its line, stopped or completed", () => {
    const fold = feedOf(
      notice("stopped", 3),
      notice("completed", 4, "be0f48925f8d67260"),
    );
    expect(fold.signals).toEqual([
      {
        kind: "notice-stopped",
        taskId: "a2a615c382cb2e500",
        atMs: Date.parse(T(3)),
      },
      {
        kind: "notice-completed",
        taskId: "be0f48925f8d67260",
        atMs: Date.parse(T(4)),
      },
    ]);
    // A status the harness invents, or a note without a task, says nothing.
    expect(feedOf(notice("running", 3)).signals).toEqual([]);
    expect(feedOf(notice("stopped", 3, "")).signals).toEqual([]);
  });

  it("a TaskStop that worked is a signal, with the carimbo of the line of its result", () => {
    // Shape measured on a real session: the result is a JSON string in the
    // content and an object in toolUseResult, with the id without `agent-`.
    const fold = feedOf(
      stopCall(6),
      stopResult({
        message: "Successfully stopped task: a2a615c382cb2e500 (Capture)",
        task_id: "a2a615c382cb2e500",
        task_type: "local_bash",
        command: "x",
      }),
    );
    expect(fold.signals).toEqual([
      {
        kind: "task-stop",
        taskId: "a2a615c382cb2e500",
        atMs: Date.parse(T(7)),
      },
    ]);
    // The call alone, still waiting, says nothing yet.
    expect(feedOf(stopCall(6)).signals).toEqual([]);
    // A stop that failed, or whose result names no task, says nothing.
    expect(
      feedOf(stopCall(6), stopResult(undefined, { is_error: true })).signals,
    ).toEqual([]);
    expect(
      feedOf(
        stopCall(6),
        stopResult("Could not stop task: not found", { is_error: true }),
      ).signals,
    ).toEqual([]);
    expect(feedOf(stopCall(6), stopResult({ stdout: "" })).signals).toEqual([]);
    expect(feedOf(stopCall(6), stopResult({ task_id: 42 })).signals).toEqual(
      [],
    );
    // The stop is also settled like any call, and does not touch the calls of another message.
    expect(fold.items[0].status).toBe("done");
  });

  it("the note that the turn was interrupted is a signal until the model or the person goes on", () => {
    const note = (n: number) =>
      line({
        type: "user",
        timestamp: T(n),
        message: { role: "user", content: "[Request interrupted by user]" },
      });
    const fold = feedOf(note(3));
    expect(fold.signals).toEqual([
      { kind: "interrupted-notice", atMs: Date.parse(T(3)) },
    ]);
    expect(fold.afterModel).toBe("interrupted");
    expect(fold.interruptions).toBe(1);
    // A result the harness writes late does not take it back.
    pushLine(fold, toolResult("x", "tarde", {}, 4));
    expect(fold.signals).toHaveLength(1);
    expect(fold.afterModel).toBe("interrupted");
    // The model speaking again does.
    pushLine(fold, say("seguindo", "end_turn", 5));
    expect(fold.signals).toEqual([]);
    expect(fold.afterModel).toBe("none");
    expect(fold.interruptions).toBe(1);

    const resumed = feedOf(note(3), prompt("de novo"));
    expect(resumed.signals).toEqual([]);
    expect(resumed.afterModel).toBe("request");
    // Without a carimbo the note still ends the calls; it is just no signal.
    const undated = feedOf(
      toolUse("t1", "Bash", {}, 2),
      line({
        type: "user",
        message: { role: "user", content: "[Request interrupted by user]" },
      }),
    );
    expect(undated.items[0].status).toBe("interrupted");
    expect(undated.signals).toEqual([]);
  });

  it("remembers the carimbo of its lines: the last one, and the last one the model or the person wrote", () => {
    const fold = feedOf(prompt("oi", 1), toolUse("t1", "Bash", {}, 2));
    expect(fold.lastLineMs).toBe(Date.parse(T(2)));
    expect(fold.newestSpokenMs).toBe(Date.parse(T(2)));
    pushLine(fold, toolResult("t1", "ok", {}, 9));
    expect(fold.lastLineMs).toBe(Date.parse(T(9)));
    expect(fold.newestSpokenMs).toBe(Date.parse(T(2)));
    pushLine(fold, toolUse("t2", "Bash", {}, 4));
    expect(fold.lastLineMs).toBe(Date.parse(T(4)));
    expect(fold.newestSpokenMs).toBe(Date.parse(T(4)));
    // A line without a carimbo moves neither; noise neither.
    pushLine(
      fold,
      line({ type: "user", message: { role: "user", content: "x" } }),
    );
    pushLine(fold, "lixo");
    expect(fold.lastLineMs).toBe(Date.parse(T(4)));
    expect(createFold().lastLineMs).toBeNull();
    expect(createFold().newestSpokenMs).toBeNull();
  });
});

describe("deriveAgentState", () => {
  const A = "agent-a2a615c382cb2e500";
  /** Seconds after 02:20:00Z of the day the real agent was stopped. */
  const iso = (s: number) =>
    new Date(Date.UTC(2026, 11, 9, 2, 20) + s * 1000).toISOString();
  const at = (s: number) => Date.UTC(2026, 11, 9, 2, 20) + s * 1000;
  /** Two calls of one message, in two lines, neither ever answered. */
  const stoppedMidTool = () => feedOf(callAt("s1", 34), callAt("s2", 73));
  const callAt = (id: string, s: number) =>
    line({
      type: "assistant",
      timestamp: iso(s),
      message: {
        id: "m1",
        role: "assistant",
        stop_reason: "tool_use",
        content: [
          { type: "tool_use", id, name: "Bash", input: { command: id } },
        ],
      },
    });
  const saysAt = (s: number, stop: string, message = "m2") =>
    line({
      type: "assistant",
      timestamp: iso(s),
      message: {
        id: message,
        role: "assistant",
        stop_reason: stop,
        content: [{ type: "text", text: "x" }],
      },
    });
  const resultAt = (id: string, s: number) =>
    line({
      type: "user",
      timestamp: iso(s),
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: id, content: "ok" }],
      },
    });
  const noteAt = (s: number) =>
    line({
      type: "user",
      timestamp: iso(s),
      message: { role: "user", content: "[Request interrupted by user]" },
    });
  /** The TaskStop of the real session: its result 17 s after the last line. */
  const stopped: AgentSignal = {
    kind: "notice-stopped",
    taskId: "a2a615c382cb2e500",
    atMs: at(82 + 17),
  };
  const finished: AgentSignal = { kind: "meta-finished", atMs: at(200) };

  it("without a signal the agent is running, even with calls still waiting", () => {
    expect(stoppedMidTool().items.map((i) => i.status)).toEqual([
      "running",
      "running",
    ]);
    expect(deriveAgentState(stoppedMidTool(), [])).toEqual({
      status: "running",
      why: "none",
    });
    // A call interrupted inside the transcript is not, by itself, the agent stopped.
    const moved = feedOf(callAt("s1", 10), saysAt(20, "tool_use"));
    expect(moved.items[0].status).toBe("interrupted");
    expect(deriveAgentState(moved, [])).toEqual({
      status: "running",
      why: "none",
    });
  });

  it("stopped by the session's notification", () => {
    expect(deriveAgentState(stoppedMidTool(), [stopped])).toEqual({
      status: "interrupted",
      why: "notice-stopped",
    });
  });

  it("stopped by a TaskStop that worked", () => {
    const taskStop: AgentSignal = { ...stopped, kind: "task-stop" };
    expect(deriveAgentState(stoppedMidTool(), [taskStop])).toEqual({
      status: "interrupted",
      why: "task-stop",
    });
    // A TaskStop that failed and a notification of a status nobody knows are
    // no signal: a session that says only that leaves the agent running.
    const session = feedOf(
      line({
        type: "assistant",
        timestamp: iso(98),
        message: {
          id: "m9",
          role: "assistant",
          stop_reason: "tool_use",
          content: [
            {
              type: "tool_use",
              id: "x",
              name: "TaskStop",
              input: { task_id: "a2a615c382cb2e500" },
            },
          ],
        },
      }),
      line({
        type: "user",
        timestamp: iso(99),
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "x",
              content: "Could not stop task",
              is_error: true,
            },
          ],
        },
        toolUseResult: { message: "Could not stop task", task_id: A },
      }),
      line({
        type: "user",
        timestamp: iso(100),
        message: {
          role: "user",
          content: `<task-notification>\n<task-id>a2a615c382cb2e500</task-id>\n<status>killed</status>\n</task-notification>`,
        },
      }),
    );
    // The failed stop says nothing; the note that it was killed does: without
    // it the agent would be a ghost, for silence alone ends nothing.
    expect(session.signals).toEqual([
      { kind: "notice-stopped", taskId: "a2a615c382cb2e500", atMs: Date.parse(iso(100)) },
    ]);
    expect(deriveAgentState(stoppedMidTool(), session.signals)).toMatchObject({
      status: "interrupted",
    });
  });

  it("stopped by the interruption note at the end of its own transcript", () => {
    const fold = feedOf(callAt("s1", 122), noteAt(150));
    expect(fold.items[0].status).toBe("interrupted");
    expect(deriveAgentState(fold, fold.signals)).toEqual({
      status: "interrupted",
      why: "interrupted-notice",
    });
  });

  it("finished in its meta file: done only when nothing in the transcript says interrupted", () => {
    // The real case of 17 agents in 264: finished without end_turn, and the
    // transcript ends with the note that the turn was interrupted.
    const withNote = feedOf(callAt("s1", 122), noteAt(150));
    expect(deriveAgentState(withNote, [finished])).toEqual({
      status: "interrupted",
      why: "meta-finished",
    });
    // With a call interrupted inside: interrupted as well.
    const withCall = feedOf(callAt("s1", 122), saysAt(150, "max_tokens"));
    expect(withCall.items[0].status).toBe("interrupted");
    expect(deriveAgentState(withCall, [finished])).toEqual({
      status: "interrupted",
      why: "meta-finished",
    });
    // Finished with nothing interrupted: done, even without end_turn.
    const clean = feedOf(
      callAt("s1", 122),
      resultAt("s1", 140),
      saysAt(150, "max_tokens"),
    );
    expect(deriveAgentState(clean, [finished])).toEqual({
      status: "done",
      why: "meta-finished",
    });
  });

  it("a turn that ended is done, and nothing else is consulted", () => {
    const fold = feedOf(
      callAt("s1", 122),
      resultAt("s1", 140),
      saysAt(150, "end_turn"),
    );
    expect(deriveAgentState(fold, [finished, stopped])).toEqual({
      status: "done",
      why: "turn-over",
    });
    // stop_sequence ends the turn like end_turn; max_tokens does not.
    expect(
      deriveAgentState(feedOf(saysAt(1, "stop_sequence")), []).status,
    ).toBe("done");
    expect(deriveAgentState(feedOf(saysAt(1, "max_tokens")), []).status).toBe(
      "running",
    );
    // An old end_turn does not count once a new request came, or once the note
    // that it was interrupted is its last line.
    const asked = feedOf(saysAt(10, "end_turn"), prompt("de novo"));
    expect(deriveAgentState(asked, [])).toEqual({
      status: "running",
      why: "none",
    });
    expect(isSettled(asked)).toBe(false);
    const noted = feedOf(saysAt(10, "end_turn"), noteAt(150));
    expect(isSettled(noted)).toBe(false);
    expect(deriveAgentState(noted, noted.signals)).toEqual({
      status: "interrupted",
      why: "interrupted-notice",
    });
  });

  it("an old signal does not count once the agent wrote more than a minute after it", () => {
    // The stopped agent of the real session was resumed: 139 lines after the note.
    const still = stoppedMidTool();
    expect(deriveAgentState(still, [stopped]).status).toBe("interrupted");
    // A line of the model 61 s after the signal: the agent went on.
    pushLine(still, callAt("s3", 82 + 17 + 61));
    expect(at(82 + 78) - stopped.atMs).toBe(RESUME_GRACE_MS + 1000);
    expect(deriveAgentState(still, [stopped])).toEqual({
      status: "running",
      why: "none",
    });
    // ...and it ends like any other agent.
    pushLine(still, resultAt("s3", 400));
    pushLine(still, saysAt(410, "end_turn"));
    expect(deriveAgentState(still, [stopped]).status).toBe("done");
  });

  it("a line up to a minute after the signal does not void it", () => {
    const edge = stoppedMidTool();
    pushLine(edge, saysAt(82 + 17 + 60, "tool_use"));
    expect(at(82 + 77) - stopped.atMs).toBe(RESUME_GRACE_MS);
    expect(deriveAgentState(edge, [stopped]).status).toBe("interrupted");
    pushLine(edge, saysAt(82 + 17 + 61, "tool_use"));
    expect(deriveAgentState(edge, [stopped]).status).toBe("running");
  });

  it("a result the harness writes late does not void a stop: the agent did not go on", () => {
    const fold = stoppedMidTool();
    pushLine(fold, resultAt("s1", 82 + 17 + 600));
    expect(fold.lastLineMs).toBe(at(82 + 617));
    expect(deriveAgentState(fold, [stopped])).toEqual({
      status: "interrupted",
      why: "notice-stopped",
    });
  });

  it("among the signals that count the newest wins", () => {
    const completed: AgentSignal = {
      kind: "notice-completed",
      taskId: A,
      atMs: at(300),
    };
    const agent = stoppedMidTool();
    expect(deriveAgentState(agent, [stopped, completed])).toEqual({
      status: "done",
      why: "notice-completed",
    });
    // The other way round: the stop came last.
    const early = { ...completed, atMs: at(50) };
    expect(deriveAgentState(agent, [early, stopped])).toEqual({
      status: "interrupted",
      why: "notice-stopped",
    });
    // The meta file written after a stop is the newest: it says done, and the
    // transcript here has nothing interrupted to contradict it.
    expect(deriveAgentState(agent, [stopped, finished])).toEqual({
      status: "done",
      why: "meta-finished",
    });
    // The meta file written before the stop: the stop wins.
    expect(
      deriveAgentState(agent, [{ ...finished, atMs: at(50) }, stopped]),
    ).toEqual({ status: "interrupted", why: "notice-stopped" });
    // Same instant: a stop beats an end, an end beats the meta file.
    expect(
      deriveAgentState(agent, [finished, { ...completed, atMs: finished.atMs }])
        .why,
    ).toBe("notice-completed");
    expect(
      deriveAgentState(agent, [finished, { ...stopped, atMs: finished.atMs }])
        .why,
    ).toBe("notice-stopped");
  });

  it("a stream with no carimbo at all cannot refute a signal", () => {
    const fold = createFold(A);
    pushLine(
      fold,
      line({
        type: "assistant",
        message: {
          id: "m1",
          role: "assistant",
          stop_reason: "tool_use",
          content: [{ type: "tool_use", id: "s1", name: "Bash", input: {} }],
        },
      }),
    );
    expect(fold.newestSpokenMs).toBeNull();
    expect(deriveAgentState(fold, [finished]).status).toBe("done");
  });
});

/**
 * A sub-agent that ended its turn with a command of its own still out in the
 * background. Measured 20/12 on a real session: the agent moved a watcher to
 * the background, closed its turn saying the watcher would wake it, was
 * derived "done" and left "Sendo feito agora", and fifty minutes later the
 * coordinator wrote to it and it worked again. The owner (00:07): "o Sendo
 * feito agora, nao aparece mais os agentes em execução".
 */
describe("an agent that ended its turn waiting for a command of its own", () => {
  /** Seconds after 20:30Z of 19/12. */
  const D = (s: number) =>
    new Date(Date.UTC(2026, 11, 19, 20, 30) + s * 1000).toISOString();
  const ms = (s: number) => Date.UTC(2026, 11, 19, 20, 30) + s * 1000;
  const sayAt = (s: number, text = "pronto", stop = "end_turn") =>
    line({
      type: "assistant",
      timestamp: D(s),
      message: {
        id: "m2",
        role: "assistant",
        model: "glm-5.4",
        stop_reason: stop,
        content: [{ type: "text", text }],
      },
    });
  const callAt = (id: string, s: number, input: unknown = { command: "ls" }) =>
    line({
      type: "assistant",
      timestamp: D(s),
      message: {
        id: "m1",
        role: "assistant",
        model: "glm-5.4",
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id, name: "Bash", input }],
      },
    });
  /** The harness's answer to a call it moved to the background, as the real one writes it. */
  const launchedAt = (id: string, task: string, s: number) =>
    line({
      type: "user",
      timestamp: D(s),
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: id,
            content: `Command running in background with ID: ${task}. Output is being written to: /tmp/t/${task}.output`,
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
        backgroundOutputPath: `/tmp/t/${task}.output`,
      },
    });
  /** The same note, recorded the way the harness queues it mid-turn: a queued-command attachment. Measured 22/12. */
  const queuedNoticeAt = (task: string, status: string, s: number) =>
    line({
      type: "attachment",
      timestamp: D(s),
      parentUuid: "u1",
      uuid: "a1",
      attachment: {
        type: "queued_command",
        prompt: `<task-notification>\n<task-id>${task}</task-id>\n<tool-use-id>v1</tool-use-id>\n<status>${status}</status>\n<summary>Background command "tarefa" completed (exit code 0)</summary>\n</task-notification>`,
        source_uuid: "s1",
        delivery_id: "d1",
        commandMode: "task-notification",
        origin: { kind: "task-notification", producer: "session-task" },
        rowSource: "recorded",
        runId: "r1",
        timestamp: D(s),
      },
    });
  /** The harness waking the sub-agent: a meta line that opens with its preamble. */
  const wakeAt = (task: string, status: string, s: number) =>
    line({
      type: "user",
      isMeta: true,
      timestamp: D(s),
      message: {
        role: "user",
        content: `[SYSTEM NOTIFICATION - NOT USER INPUT]\nThis is an automated background-task event, NOT a message from the user.\nDo NOT interpret this as user acknowledgement.\n\n<task-notification>\n<task-id>${task}</task-id>\n<tool-use-id>v1</tool-use-id>\n<status>${status}</status>\n<summary>Background command "Vigiar o render" completed (exit code 0)</summary>\n</task-notification>`,
      },
    });
  const TASK = "bq92ks3c1";
  const completed: AgentSignal = {
    kind: "notice-completed",
    taskId: "a1158f72798219e93",
    atMs: ms(40),
  };
  const stopped: AgentSignal = {
    kind: "notice-stopped",
    taskId: "a1158f72798219e93",
    atMs: ms(40),
  };
  /** The measured shape: the watcher moved to the background, then the turn ends. */
  const waiting = () =>
    feedOf(
      callAt("v1", 10, { command: "vigia", run_in_background: true }),
      launchedAt("v1", TASK, 11),
      sayAt(40, "O vigia me acorda."),
    );
  const WAITING: AgentState = {
    status: "running",
    why: "background",
    waiting: true,
  };

  it("the answer to a call moved to the background names its task, and the call is over as a call", () => {
    const fold = feedOf(
      callAt("v1", 10, { command: "vigia", run_in_background: true }),
      launchedAt("v1", TASK, 11),
    );
    expect(fold.background.get(TASK)).toBe(fold.items[0]);
    expect(fold.pending).toEqual([]);
    // The row itself reads as answered in the fold, as it always did: the
    // feed is what reads a task still out as work in the background (20/12
    // 07:2x, owner: the box was empty with an executor working), by the task
    // the row now carries.
    expect(fold.items[0].status).toBe("done");
    expect(fold.items[0].backgroundTask).toEqual({
      id: TASK, answeredMs: ms(11),
      output: `/tmp/t/${TASK}.output`,
    });
    expect(backgroundTaskOf({ backgroundTaskId: TASK })).toBe(TASK);
    for (const none of [
      {},
      { backgroundTaskId: "" },
      { backgroundTaskId: 5 },
      null,
      "x",
      [{ backgroundTaskId: TASK }],
    ])
      expect(backgroundTaskOf(none)).toBeNull();
  });

  it("the end of a background task absorbed mid-turn arrives as an attachment, and clears the background", () => {
    // The shape the 22/12 measurement caught: the note rides a queued-command
    // attachment, never a user line, and today's parser dropped it as noise —
    // the task stayed out in the background until an hour of idleness.
    const fold = feedOf(
      callAt("v1", 10, { command: "vigia", run_in_background: true }),
      launchedAt("v1", TASK, 11),
      queuedNoticeAt(TASK, "completed", 40),
    );
    expect(fold.background.size).toBe(0);
    expect(fold.signals).toEqual([
      { kind: "notice-completed", taskId: TASK, atMs: ms(40) },
    ]);
    // A killed task leaves the background too, and reads as stopped.
    const killed = feedOf(
      callAt("v1", 10, { command: "vigia", run_in_background: true }),
      launchedAt("v1", TASK, 11),
      queuedNoticeAt(TASK, "killed", 40),
    );
    expect(killed.background.size).toBe(0);
    expect(killed.signals).toEqual([
      { kind: "notice-stopped", taskId: TASK, atMs: ms(40) },
    ]);
  });

  it("a task without an output path, or with one of another kind, is still a task; the raw command is kept apart, for ties only", () => {
    // The real answer of 20/12 names the output file; an older harness may not.
    const noPath = feedOf(
      callAt("v1", 10, { command: "vigia", run_in_background: true }),
      toolResult(
        "v1",
        "Command running in background with ID: bq92ks3c1",
        {
          toolUseResult: {
            backgroundTaskId: TASK,
            backgroundOutputPath: 42,
          },
        },
        11,
      ),
    );
    expect(noPath.items[0].backgroundTask?.id).toBe(TASK);
    expect(noPath.items[0].backgroundTask).not.toHaveProperty("output");
    expect(noPath.background.has(TASK)).toBe(true);
    // The raw command: whole and unmasked, never what a title is made of.
    const long = `claude -p "faça a E01"; curl "https://x.test/v1?api_key=abc123def456" # ${"x".repeat(2000)}`;
    const launch = feedOf(
      toolUse("m9", "Bash", { command: long, description: "Disparar o executor" }, 10),
      toolUse("r1", "Read", { file_path: "/r/a.ts" }, 10),
      toolUse("w1", "Write", { file_path: "/r/a.ts", content: "corpo" }, 10),
    );
    expect(launch.commands.get("main:0")).toBe(long);
    expect(launch.commands.size).toBe(1);
    expect(launch.items[0].input).not.toBe(long);
    expect(launch.items[0].input).toContain("<REDACTED>");
    // A stream starts with no command and loses none.
    expect(createFold().commands.size).toBe(0);
  });

  it("the turn ended with the command still out: the agent is running and waiting, not done", () => {
    const fold = waiting();
    expect(isSettled(fold)).toBe(true);
    expect(fold.background.size).toBe(1);
    expect(deriveAgentState(fold, [])).toEqual(WAITING);
    // Without the command it is done, as it always was.
    const over = feedOf(callAt("c1", 10), sayAt(40));
    expect(deriveAgentState(over, [])).toEqual({
      status: "done",
      why: "turn-over",
    });
  });

  it("the session's note that the turn ended does not end the agent", () => {
    // Measured: four such notes came while the agent went on living.
    expect(deriveAgentState(waiting(), [completed])).toEqual(WAITING);
    expect(deriveAgentState(waiting(), [completed], false)).toEqual(WAITING);
  });

  it("closed by the harness, it is done: `finished` is its word", () => {
    expect(deriveAgentState(waiting(), [completed], true)).toEqual({
      status: "done",
      why: "turn-over",
    });
    expect(deriveAgentState(waiting(), [], true)).toEqual({
      status: "done",
      why: "turn-over",
    });
  });

  it("stopped: interrupted wins over the wait", () => {
    expect(deriveAgentState(waiting(), [stopped])).toEqual({
      status: "interrupted",
      why: "notice-stopped",
    });
    const taskStop: AgentSignal = { ...stopped, kind: "task-stop" };
    expect(deriveAgentState(waiting(), [taskStop])).toEqual({
      status: "interrupted",
      why: "task-stop",
    });
    // The agent's own note that it was interrupted, at the end of its transcript.
    const own = feedOf(
      callAt("v1", 10, { command: "vigia", run_in_background: true }),
      launchedAt("v1", TASK, 11),
      sayAt(40, "espero", "end_turn"),
      line({
        type: "user",
        timestamp: D(45),
        message: { role: "user", content: "[Request interrupted by user]" },
      }),
    );
    expect(
      deriveAgentState(own, [{ kind: "interrupted-notice", atMs: ms(45) }]),
    ).toEqual({
      status: "interrupted",
      why: "interrupted-notice",
    });
  });

  it("the harness waking it ends the wait", () => {
    const woken = feedOf(
      callAt("v1", 10, { command: "vigia", run_in_background: true }),
      launchedAt("v1", TASK, 11),
      sayAt(40, "O vigia me acorda."),
      wakeAt(TASK, "completed", 60),
    );
    expect(woken.background.size).toBe(0);
    // Its wake is a line of its stream: the hour of silence counts from it.
    expect(woken.lastLineMs).toBe(ms(60));
    expect(deriveAgentState(woken, [])).toEqual({
      status: "done",
      why: "turn-over",
    });
    expect(woken.items.map((i) => i.kind)).toEqual(["tool", "say"]);
  });

  it("woken and working again: running, and no longer waiting", () => {
    const again = feedOf(
      callAt("v1", 10, { command: "vigia", run_in_background: true }),
      launchedAt("v1", TASK, 11),
      sayAt(40, "O vigia me acorda."),
      wakeAt(TASK, "completed", 60),
      callAt("v2", 61),
    );
    expect(deriveAgentState(again, [])).toEqual({
      status: "running",
      why: "none",
    });
    expect(again.lastLineMs).toBe(ms(61));
  });

  it("a new request after the turn ended, before the first line: waiting, never done", () => {
    // The coordinator wrote to the agent; it has not answered yet.
    const asked = feedOf(
      callAt("v1", 10, { command: "vigia", run_in_background: true }),
      launchedAt("v1", TASK, 11),
      sayAt(40, "O vigia me acorda."),
      prompt("continua", 50),
    );
    expect(deriveAgentState(asked, [completed])).toEqual(WAITING);
  });

  it("still working, with a command out too: running, not waiting", () => {
    const working = feedOf(
      callAt("c1", 10, { command: "baixa", run_in_background: true }),
      launchedAt("c1", "t1", 11),
      callAt("c2", 12),
    );
    expect(deriveAgentState(working, [])).toEqual({
      status: "running",
      why: "none",
    });
  });

  it("two commands out: both have to be announced", () => {
    const fold = feedOf(
      callAt("a", 10, { command: "x", run_in_background: true }),
      launchedAt("a", "t1", 11),
      callAt("b", 12, { command: "y", run_in_background: true }),
      launchedAt("b", "t2", 13),
      sayAt(40),
      wakeAt("t1", "completed", 50),
    );
    expect(deriveAgentState(fold, [])).toEqual(WAITING);
    expect(fold.background.has("t2")).toBe(true);
  });

  it("the session's own command: its end, as the session receives it, clears the book", () => {
    // In the session the note is not a meta line and opens with the tag.
    const fold = feedOf(
      callAt("v1", 10, { command: "vigia", run_in_background: true }),
      launchedAt("v1", TASK, 11),
      line({
        type: "user",
        timestamp: D(50),
        message: {
          role: "user",
          content: `<task-notification>\n<task-id>${TASK}</task-id>\n<status>completed</status>\n</task-notification>`,
        },
      }),
    );
    expect(fold.background.size).toBe(0);
    expect(fold.items[0].status).toBe("done");
  });

  it("a note about another task leaves the book alone", () => {
    const fold = feedOf(
      callAt("v1", 10, { command: "vigia", run_in_background: true }),
      launchedAt("v1", TASK, 11),
      wakeAt("zzzzzzzzz", "completed", 50),
    );
    expect(fold.background.size).toBe(1);
  });

  it("what the card says the agent is doing: the call it waits for, else its last line that is not a request", () => {
    const mk = (o: Partial<WorkItem>): WorkItem => ({
      id: o.id ?? "x",
      ts: D(1),
      kind: "tool",
      title: "Ação",
      status: "done",
      input: "",
      output: "",
      ...o,
    });
    const working = {
      items: [
        mk({ id: "p", kind: "prompt", title: "Pedido: revise" }),
        mk({ id: "a", title: "Leu a.md" }),
        mk({ id: "b", title: "Rodou vigia", status: "running" }),
        mk({ id: "c", kind: "say", title: "Disse vou" }),
      ],
    };
    expect(stageAction(working)?.id).toBe("b");
    // Waiting: nothing is open; the last thing it said is where it says so.
    const waitingStage = {
      items: [
        mk({ id: "p", kind: "prompt", title: "Pedido: revise" }),
        mk({ id: "a", title: "Rodou vigia" }),
        mk({ id: "b", kind: "say", title: "Disse O vigia me acorda." }),
      ],
    };
    expect(stageAction(waitingStage)?.id).toBe("b");
    // A request that arrived after is not what it does.
    expect(
      stageAction({
        items: [...waitingStage.items, mk({ id: "q", kind: "prompt" })],
      })?.id,
    ).toBe("b");
    expect(stageAction({ items: [mk({ kind: "prompt" })] })).toBeUndefined();
    expect(stageAction({ items: [] })).toBeUndefined();
  });

  it("the card carries the wait from its delegation, or from what the feed derived", () => {
    const delegation: WorkItem = {
      id: "main:0",
      ts: D(1),
      kind: "tool",
      title: "Agent(Vigiar)",
      status: "running",
      waiting: true,
      input: "",
      output: "",
      tool: "Agent",
    };
    const rows: WorkItem[] = [
      {
        ...delegation,
        id: "ag:0",
        title: "Pedido: vigie",
        kind: "prompt",
        status: "done",
        agent: "ag",
        parent: "main:0",
        tool: undefined,
        waiting: undefined,
      },
    ];
    const [tied] = buildStages([delegation, ...rows], (agent) =>
      agent === "loose"
        ? { status: "running", waiting: true }
        : { status: "running" },
    );
    expect(tied.status).toBe("running");
    expect(tied.waiting).toBe(true);
    const untied = buildStages(
      [{ ...rows[0], id: "loose:0", agent: "loose", parent: undefined }],
      (agent) =>
        agent === "loose"
          ? { status: "running", waiting: true }
          : { status: "running" },
    );
    expect(untied[0].waiting).toBe(true);
    // Working, or over: no wait to carry.
    const work = buildStages(
      [{ ...delegation, waiting: undefined }, ...rows],
      () => ({ status: "running" }),
    );
    expect(work[0].waiting).toBeUndefined();
    const done = buildStages(
      [{ ...delegation, status: "done", waiting: undefined }, ...rows],
      () => ({ status: "done" }),
    );
    expect(done[0].status).toBe("done");
    expect(done[0].waiting).toBeUndefined();
    // Stale outranks the wait: the card says it has gone quiet.
    const stale = buildStages(
      [
        { ...delegation, status: "stale", staleHours: 2, waiting: true },
        ...rows,
      ],
      () => ({ status: "stale", staleHours: 2 }),
    );
    expect(stale[0].status).toBe("stale");
    expect(stale[0].waiting).toBeUndefined();
  });
});

describe("a stream without activity", () => {
  const H = 3_600_000;
  const now = Date.parse("2026-12-09T15:00:00.000Z");

  it("is the time since the newest of the last line and the file's last write", () => {
    expect(streamIdleSeconds(now - 61 * 60_000, null, now)).toBe(61 * 60);
    expect(streamIdleSeconds(now - 59 * 60_000, null, now)).toBe(59 * 60);
    // A write newer than the last line is what counts.
    expect(streamIdleSeconds(now - 5 * H, now - 30 * 60_000, now)).toBe(
      30 * 60,
    );
    expect(streamIdleSeconds(now - 30 * 60_000, now - 5 * H, now)).toBe(
      30 * 60,
    );
    // Neither known, or a carimbo ahead of the clock: never idle.
    expect(streamIdleSeconds(null, null, now)).toBe(0);
    expect(streamIdleSeconds(null, 0, now)).toBe(0);
    expect(streamIdleSeconds(now + H, null, now)).toBe(0);
  });

  it("is without activity only past sixty minutes", () => {
    const idle = (last: number | null, mtime: number | null) =>
      streamIdleSeconds(last, mtime, now) > IDLE_SECONDS;
    expect(idle(now - 61 * 60_000, null)).toBe(true);
    expect(idle(null, now - 61 * 60_000)).toBe(true);
    expect(idle(now - 60 * 60_000, null)).toBe(false);
    expect(idle(now - 59 * 60_000, null)).toBe(false);
    expect(idle(now - 5 * H, now - 59 * 60_000)).toBe(false);
    expect(idle(null, null)).toBe(false);
    expect(IDLE_SECONDS).toBe(3600);
  });
});

describe("detail", () => {
  it("input and output are whole in the panel, and capped only in the fold of a watch", () => {
    const big = "x".repeat(40_000);
    const lines = [
      toolUse("t1", "Bash", { command: big }),
      toolResult("t1", big),
      prompt(big),
    ];
    const fold = feedOf(...lines);
    expect(fold.items[0].input).toHaveLength(40_000);
    expect(fold.items[0].output).toHaveLength(40_000);
    expect(fold.items[1].input).toHaveLength(40_000);
    const watch = createFold("main", DETAIL_MAX);
    for (const line of lines) pushLine(watch, line);
    expect(watch.items[0].input).toHaveLength(DETAIL_MAX);
    expect(watch.items[0].output).toHaveLength(DETAIL_MAX);
    const p = fold.items[1];
    expect(p.title).toBe(`Pedido: ${"x".repeat(119)}…`);
  });

  it("describeInput reads like what was asked", () => {
    expect(
      describeInput("Write", { file_path: "/a", content: " corpo " }),
    ).toBe(" corpo ");
    expect(describeInput("Edit", { old_string: "a", new_string: "b" })).toBe(
      "a\n-- vira --\nb",
    );
    expect(describeInput("Bash", { command: "ls -la" })).toBe("ls -la");
    expect(describeInput("Outro", { n: 1 })).toBe('{\n "n": 1\n}');
    expect(describeInput("Ciclico", {})).toBe("{}");
  });
});

describe("a failed answer", () => {
  const apiError = line({
    type: "assistant",
    isApiErrorMessage: true,
    timestamp: T(5),
    message: {
      role: "assistant",
      model: "<synthetic>",
      stop_reason: "stop_sequence",
      content: [{ type: "text", text: "API Error: credit balance too low" }],
    },
  });
  it("fails the turn with or without a request in the fold: a read from the end may hold none", () => {
    expect(feedOf(prompt("oi"), say("vou", "tool_use"), apiError).promptFailed).toBe(true);
    expect(feedOf(apiError).promptFailed).toBe(true);
  });
  it("the next request starts clean", () => {
    expect(feedOf(prompt("oi"), apiError, prompt("de novo")).promptFailed).toBe(false);
  });
});

/**
 * A lei do domínio no fold (card aiwork-portoes-transcript-2026-12-23): a
 * resposta do host não é a entrega — um filho de fundo do pedido segura o
 * pedido em running (bgPending) até o último dele fechar, onde quer que o
 * fim chegue no transcript (global por id, fora de ordem inclusive), e o
 * 100 do painel é decisão do header/progress a partir daí.
 */
describe("os portões do pedido: filhos de fundo e o settle honesto", () => {
  const asyncLaunch = (id: string, n = 2) =>
    toolResult(
      "call_ag1",
      { status: "async_launched", agentId: id },
      { toolUseResult: { status: "async_launched", agentId: id } },
      n,
    );
  const agentCall = () =>
    toolUse("call_ag1", "Agent", { prompt: "audite o card" }, 2);
  const handback = (id: string, n = 9) =>
    line({
      type: "user",
      isMeta: true,
      timestamp: T(n),
      message: {
        role: "user",
        content: `Another Claude session sent a message:\n<agent-message from="${id}">\n[Subagent hand-back] relatório final`,
      },
    });
  const notification = (id: string, status: string, n = 9) =>
    line({
      type: "user",
      timestamp: T(n),
      message: {
        role: "user",
        content: `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n</task-notification>`,
      },
    });

  it("resposta com filho vivo não é done: o pedido fica running com bgPending", () => {
    const fold = feedOf(
      prompt("audite o card", 1),
      agentCall(),
      asyncLaunch("ae1c8bdc2c5a0210b", 3),
      say("lançado, aguardo o relatório", "end_turn", 4),
    );
    const ask = fold.items.find((item) => item.kind === "prompt");
    expect(ask?.status).toBe("running");
    expect(ask?.bgPending).toBe(true);
    expect(childrenOut(fold, ask?.id ?? "")).toBe(1);
  });

  it("o hand-back fecha o filho, mesmo chegando depois de outro pedido e com carimbo fora de ordem", () => {
    const fold = feedOf(
      prompt("audite o card", 1),
      agentCall(),
      asyncLaunch("ae1c8bdc2c5a0210b", 3),
      say("lançado", "end_turn", 4),
      prompt("outro pedido enquanto o filho trabalha", 5),
      // O fim do filho do pedido 1 chega anexado ao pedido 2, com carimbo
      // anterior ao do lançamento (medido no vivo): o que fecha é o id.
      line({
        type: "user",
        isMeta: true,
        timestamp: T(2),
        message: {
          role: "user",
          content:
            'Another Claude session sent a message:\n<agent-message from="ae1c8bdc2c5a0210b">\n[Subagent hand-back] relatório',
        },
      }),
    );
    const first = fold.items.find((item) => item.id === "main:0");
    expect(first?.bgPending).toBeUndefined();
    expect(first?.status).toBe("done");
    expect(childrenOut(fold, "main:0")).toBe(0);
    // O pedido novo continua em andamento.
    expect(fold.items.find((item) => item.id === "main:3")?.status).toBe(
      "running",
    );
  });

  it("o fim por task-notification (as três outras formas) fecha o mesmo registro", () => {
    const fold = feedOf(
      prompt("roda em fundo", 1),
      agentCall(),
      asyncLaunch("ae1c8bdc2c5a0210b", 3),
      say("lançado", "end_turn", 4),
      notification("ae1c8bdc2c5a0210b", "completed", 6),
    );
    expect(fold.items.find((item) => item.id === "main:0")?.status).toBe("done");
    // O fim vira sinal de conclusão: o launch nunca fica zumbi.
    expect(fold.signals).toEqual([
      { kind: "notice-completed", taskId: "ae1c8bdc2c5a0210b", atMs: Date.parse(T(6)) },
    ]);
  });

  it("o fim em PARES de end_turn não reabre nem conta segunda passada", () => {
    const fold = feedOf(
      prompt("faz A", 1),
      say("resposta", "end_turn", 2),
      say("a segunda linha do mesmo fim", "end_turn", 3),
    );
    const ask = fold.items.find((item) => item.kind === "prompt");
    expect(ask?.status).toBe("done");
    expect(ask?.unanswered).toBeUndefined();
    // O pedido seguinte não herda nada do settle do par.
    const fold2 = feedOf(
      prompt("faz A", 1),
      say("resposta", "end_turn", 2),
      say("segunda linha", "end_turn", 3),
      prompt("faz B", 5),
    );
    expect(fold2.items.find((item) => item.id === "main:0")?.status).toBe("done");
    expect(fold2.items.find((item) => item.id === "main:3")?.status).toBe("running");
  });

  it("janela fechada pelo pedido seguinte sem resposta nenhuma é encerrada sem resposta", () => {
    const fold = feedOf(prompt("faz A", 1), prompt("faz B", 5));
    const first = fold.items.find((item) => item.id === "main:0");
    expect(first?.status).toBe("done");
    expect(first?.unanswered).toBe(true);
  });

  it("o host falando depois do fim reabre o pedido que segurou para o filho", () => {
    const fold = feedOf(
      prompt("faz A", 1),
      agentCall(),
      asyncLaunch("ae1c8bdc2c5a0210b", 3),
      say("lançado", "end_turn", 4),
      // O resultado atrasado chega e o modelo volta a falar: trabalho, não
      // resposta entregue. O pedido reabre e o próximo fim assenta de novo.
      toolResult("call_t1", "stdout do comando", {}, 5),
      say("continuando o trabalho", "end_turn", 6),
      say("e o fim de verdade", "end_turn", 7),
    );
    const ask = fold.items.find((item) => item.id === "main:0");
    expect(ask?.bgPending).toBe(true);
    expect(ask?.status).toBe("running");
    // Fechando o filho, o pedido assenta: done, sem marca.
    fold && pushLine(fold, handback("ae1c8bdc2c5a0210b", 8));
    expect(ask?.status).toBe("done");
    expect(ask?.bgPending).toBeUndefined();
  });

  it("a ordem de chegada do fim não decide o estado: o id fecha o filho em qualquer posição", () => {
    // O fim chega antes de o fold ler o launch (leitura por blocos): o
    // registro vem no launch, não no fim, e o pedido de nenhuma janela.
    const fold = feedOf(
      prompt("faz A", 1),
      agentCall(),
      asyncLaunch("ae1c8bdc2c5a0210b", 3),
      say("lançado", "end_turn", 4),
      notification("ae1c8bdc2c5a0210b", "completed", 5),
      prompt("faz B", 6),
    );
    expect(fold.items.find((item) => item.id === "main:0")?.status).toBe("done");
    expect(fold.items.find((item) => item.id === "main:3")?.status).toBe(
      "running",
    );
    expect(childrenOut(fold, "main:0")).toBe(0);
  });

  it("a TaskStop fecha o filho que ela parou", () => {
    const fold = createFold();
    pushLine(fold, prompt("roda em fundo", 1));
    pushLine(fold, toolUse("call_ag1", "Agent", { prompt: "x" }, 2));
    pushLine(
      fold,
      toolResult(
        "call_ag1",
        { status: "async_launched", agentId: "ae1c8bdc2c5a0210b" },
        { toolUseResult: { status: "async_launched", agentId: "ae1c8bdc2c5a0210b" } },
        3,
      ),
    );
    pushLine(fold, say("lançado", "end_turn", 4));
    expect(
      fold.items.find((item) => item.kind === "prompt")?.bgPending,
    ).toBe(true);
    pushLine(fold, toolUse("call_stop", "TaskStop", { task_id: "ae1c8bdc2c5a0210b" }, 5));
    // O stop depois do fim é trabalho novo: o pedido reabriu (o fim do
    // modelo acordou o turno de novo), e o filho já não está lá.
    expect(
      fold.items.find((item) => item.kind === "prompt")?.status,
    ).toBe("running");
    expect(
      fold.items.find((item) => item.kind === "prompt")?.bgPending,
    ).toBeUndefined();
    pushLine(
      fold,
      toolResult(
        "call_stop",
        { task_id: "ae1c8bdc2c5a0210b" },
        { toolUseResult: { task_id: "ae1c8bdc2c5a0210b" } },
        6,
      ),
    );
    // O turno do stop acaba: o assento final vê o filho fechado e entrega.
    pushLine(fold, say("parado", "end_turn", 7));
    expect(
      fold.items.find((item) => item.kind === "prompt")?.status,
    ).toBe("done");
    expect(
      fold.items.find((item) => item.kind === "prompt")?.bgPending,
    ).toBeUndefined();
  });
});

describe("loopDeFalhas", () => {
  /** A call and its result of error, as two lines: feedOf reads one per argument. */
  const erro = (id: string, name: string, input: unknown, n: number): string[] => [
    toolUse(id, name, input, n),
    line({
      type: "user",
      timestamp: T(n),
      message: {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: id, content: "boom", is_error: true },
        ],
      },
    }),
  ];

  it("counts the run of identical failing calls that ends at the newest row", () => {
    const fold = feedOf(
      prompt("roda"),
      ...erro("t1", "Bash", { command: "pnpm test" }, 2),
      ...erro("t2", "Bash", { command: "pnpm test" }, 3),
      ...erro("t3", "Bash", { command: "pnpm test" }, 4),
    );
    const pedido = fold.items.find((i) => i.kind === "prompt");
    expect(loopDeFalhas(fold, pedido?.id)).toBe(3);
  });

  it("the model's word between the attempts does not break the run (H12, AX3)", () => {
    // Narrating between two retries was what kept the looping from ever
    // lighting: the run broke on the speech and stayed lime.
    const fold = feedOf(
      prompt("roda"),
      ...erro("t1", "Bash", { command: "pnpm test" }, 2),
      say("ainda não, tento de novo", "end_turn", 3),
      ...erro("t2", "Bash", { command: "pnpm test" }, 4),
      say("de novo falhou, mais uma", "end_turn", 5),
      ...erro("t3", "Bash", { command: "pnpm test" }, 6),
    );
    const pedido = fold.items.find((i) => i.kind === "prompt");
    expect(loopDeFalhas(fold, pedido?.id)).toBe(3);
  });

  it("two are no loop; a different call, a success or a speech after closes the run", () => {
    const base = (after: string[]) =>
      feedOf(
        prompt("roda"),
        ...erro("t1", "Bash", { command: "pnpm test" }, 2),
        ...erro("t2", "Bash", { command: "pnpm test" }, 3),
        ...after,
      );
    const pedido = (fold: Fold) =>
      fold.items.find((i) => i.kind === "prompt")?.id;
    expect(loopDeFalhas(base([]), pedido(base([])))).toBe(2);
    expect(
      loopDeFalhas(
        base([toolUse("t3", "Bash", { command: "pnpm lint" }, 4)]),
        pedido(base([toolUse("t3", "Bash", { command: "pnpm lint" }, 4)])),
      ),
    ).toBe(0);
    expect(
      loopDeFalhas(
        base([
          toolUse("t3", "Bash", { command: "pnpm test" }, 4),
          toolResult("t3", "ok", {}, 5),
        ]),
        pedido(
          base([
            toolUse("t3", "Bash", { command: "pnpm test" }, 4),
            toolResult("t3", "ok", {}, 5),
          ]),
        ),
      ),
    ).toBe(0);
    expect(
      loopDeFalhas(
        base([say("desisto", "end_turn", 4)]),
        pedido(base([say("desisto", "end_turn", 4)])),
      ),
    ).toBe(0);
  });

  it("same tool with a different input is not the same call", () => {
    const fold = feedOf(
      prompt("roda"),
      ...erro("t1", "Bash", { command: "pnpm test" }, 2),
      ...erro("t2", "Bash", { command: "pnpm test --u" }, 3),
    );
    expect(loopDeFalhas(fold, fold.items[0].id)).toBe(1);
  });

  it("a call before the request named does not count", () => {
    const fold = feedOf(
      prompt("antes"),
      ...erro("t1", "Bash", { command: "pnpm test" }, 2),
      prompt("de novo", 3),
      ...erro("t2", "Bash", { command: "pnpm test" }, 4),
      ...erro("t3", "Bash", { command: "pnpm test" }, 5),
    );
    expect(loopDeFalhas(fold, "main:2")).toBe(2);
    expect(loopDeFalhas(fold, "main:naoexiste")).toBe(0);
    expect(loopDeFalhas(fold, null)).toBe(2);
  });
});

describe("what an edit says (card 6 etapa 1)", () => {
  it("a MultiEdit of 3 parts becomes 3 patch entries with today's totals", () => {
    const fold = feedOf(
      toolUse("t1", "MultiEdit", { file_path: "/r/a.ts", edits: [] }),
      toolResult("t1", "ok", {
        toolUseResult: [
          { filePath: "/r/a.ts", structuredPatch: [{ oldStart: 10, lines: ["-x", "+y"] }] },
          { filePath: "/r/a.ts", structuredPatch: [{ oldStart: 20, lines: ["-p", "+q", "+r"] }] },
          { filePath: "/r/a.ts", structuredPatch: [{ oldStart: 30, lines: ["-s"] }] },
        ],
      }),
    );
    const item = fold.items[0];
    expect(item.patch).toEqual([
      [10, 1, 1],
      [20, 2, 1],
      [30, 0, 1],
    ]);
    expect(item.change).toEqual({ added: 3, removed: 3, created: false });
    expect(item.file).toEqual({ path: "/r/a.ts", line: 10 });
  });

  it("one Edit result is one patch entry", () => {
    const fold = feedOf(
      toolUse("t1", "Edit", { file_path: "/r/a.ts", old_string: "x", new_string: "y" }),
      toolResult("t1", "ok", {
        toolUseResult: {
          filePath: "/r/a.ts",
          structuredPatch: [{ oldStart: 7, lines: [" c", "-x", "+y"] }],
        },
      }),
    );
    expect(fold.items[0].patch).toEqual([[8, 1, 1]]);
  });

  it("no structuredPatch but originalFile and oldString: the line comes from where old_string sat", () => {
    const fold = feedOf(
      toolUse("t1", "Edit", { file_path: "/r/a.ts", old_string: "alvo", new_string: "novo" }),
      toolResult("t1", "ok", {
        toolUseResult: {
          filePath: "/r/a.ts",
          oldString: "alvo",
          newString: "novo",
          replacements: 1,
          originalFile: "um\ndois\ntrês\nalvo\ncinco\n",
        },
      }),
    );
    const item = fold.items[0];
    expect(item.lineFrom).toBe(4);
    // The anchor comes from the INPUT: it lives even without a patch (H4/X4).
    expect(item.anchor).toBe("novo");
  });

  it("neither patch nor originalFile: no line, and the input's anchor stays alive", () => {
    const fold = feedOf(
      toolUse("t1", "Edit", { file_path: "/r/a.ts", old_string: "x", new_string: "primeira linha\nsegunda" }),
      toolResult("t1", "ok", { toolUseResult: { filePath: "/r/a.ts", replacements: 1 } }),
    );
    const item = fold.items[0];
    expect(item.lineFrom).toBeUndefined();
    expect(item.patch).toBeUndefined();
    expect(item.anchor).toBe("primeira linha");
  });

  it("the anchor is the first non-empty + line of the patch, not the first of new_string (T2)", () => {
    const fold = feedOf(
      toolUse("t1", "Edit", {
        file_path: "/r/a.ts",
        old_string: "x",
        new_string: "contexto que ficou\ny",
      }),
      toolResult("t1", "ok", {
        toolUseResult: {
          filePath: "/r/a.ts",
          structuredPatch: [{ oldStart: 3, lines: [" contexto", "+y"] }],
        },
      }),
    );
    expect(fold.items[0].anchors).toEqual(["y"]);
    // The patch won: no anchor of the input stands beside it.
    expect(fold.items[0].anchor).toBeUndefined();
  });

  it("a Write that rewrites the file anchors at the first + line, not at line 1 (T2)", () => {
    const fold = feedOf(
      toolUse("t1", "Write", { file_path: "/r/a.ts", content: "l1\nl2\nNOVO\nl4\n" }),
      toolResult("t1", "ok", {
        toolUseResult: {
          filePath: "/r/a.ts",
          structuredPatch: [{ oldStart: 1, lines: [" l1", " l2", "+NOVO", "+l4"] }],
        },
      }),
    );
    expect(fold.items[0].anchors).toEqual(["NOVO"]);
  });

  it("each part of a MultiEdit carries the anchor of its own patch (T2)", () => {
    const fold = feedOf(
      toolUse("t1", "MultiEdit", { file_path: "/r/a.ts", edits: [] }),
      toolResult("t1", "ok", {
        toolUseResult: [
          { structuredPatch: [{ oldStart: 10, lines: ["-a", "+b"] }] },
          { structuredPatch: [{ oldStart: 20, lines: ["-p", "+q"] }] },
          { structuredPatch: [{ oldStart: 30, lines: ["-s"] }] },
        ],
      }),
    );
    const item = fold.items[0];
    expect(item.anchors).toEqual(["b", "q", undefined]);
    // The patch won: no anchor of the input stands beside it.
    expect(item.anchor).toBeUndefined();
  });

  it("no patch: the anchor is the first new_string line the old_string does not hold (T2)", () => {
    const fold = feedOf(
      toolUse("t1", "Edit", {
        file_path: "/r/a.ts",
        old_string: "um\ndois",
        new_string: "um\ndois\nTRÊS\num",
      }),
      toolResult("t1", "ok", { toolUseResult: { filePath: "/r/a.ts" } }),
    );
    expect(fold.items[0].anchor).toBe("TRÊS");
  });

  it("an old_string that starts mid-line counts the line breaks before it (T3)", () => {
    const fold = feedOf(
      toolUse("t1", "Edit", { file_path: "/r/a.ts", old_string: "foo", new_string: "bar" }),
      toolResult("t1", "ok", {
        toolUseResult: {
          filePath: "/r/a.ts",
          oldString: "foo",
          newString: "bar",
          originalFile: "l1\nl2\n  foo\n",
        },
      }),
    );
    expect(fold.items[0].lineFrom).toBe(3);
  });

  it("an anchor holding a key comes out masked", () => {
    const key = `sk-ant-${"k".repeat(40)}`;
    const fold = feedOf(
      toolUse("t1", "Edit", { file_path: "/r/a.ts", old_string: "x", new_string: `${key}\nresto` }),
      toolResult("t1", "ok", { toolUseResult: { filePath: "/r/a.ts" } }),
    );
    expect(fold.items[0].anchor).toContain("<REDACTED");
    expect(fold.items[0].anchor).not.toContain("sk-ant-");
  });

  it("an anchor is at most 60 runes and skips leading empty lines", () => {
    const long = "ç".repeat(80);
    const fold = feedOf(
      toolUse("t1", "Edit", { file_path: "/r/a.ts", old_string: "x", new_string: `\n  \n${long}` }),
      toolResult("t1", "ok", { toolUseResult: { filePath: "/r/a.ts" } }),
    );
    expect(Array.from(fold.items[0].anchor ?? "")).toHaveLength(60);
    const empty = feedOf(
      toolUse("t2", "Edit", { file_path: "/r/a.ts", old_string: "x", new_string: "" }),
      toolResult("t2", "ok", { toolUseResult: { filePath: "/r/a.ts" } }),
    );
    expect(empty.items[0].anchor).toBeUndefined();
  });

  it("a Write of a new file carries no anchor: it opens at the start (REESCRITO T2)", () => {
    const fold = feedOf(
      toolUse("t1", "Write", { file_path: "/r/n.ts", content: "\n\ncomeço aqui\n" }),
      toolResult("t1", "ok", {
        toolUseResult: {
          type: "create",
          structuredPatch: [],
          content: "\n\ncomeço aqui\n",
        },
      }),
    );
    expect(fold.items[0].anchor).toBeUndefined();
    expect(fold.items[0].change).toEqual({ added: 3, removed: 0, created: true });
  });

  it("req points at the open request and moves with the next one", () => {
    const fold = feedOf(
      prompt("pedido um"),
      toolUse("t1", "Edit", { file_path: "/r/a.ts", old_string: "x", new_string: "y" }),
      toolResult("t1", "ok", { toolUseResult: { filePath: "/r/a.ts", oldString: "x", newString: "y", originalFile: "x\ny\n" } }),
      prompt("pedido dois", 4),
      toolUse("t2", "Edit", { file_path: "/r/b.ts", old_string: "x", new_string: "y" }, 5),
    );
    expect(fold.items[0].id).toBe("main:0");
    expect(fold.items[1].req).toBe("main:0");
    // The prompt itself is the group, not a member of one.
    expect(fold.items[2].req).toBeUndefined();
    expect(fold.items[3].req).toBe("main:2");
  });

  it("a request held open by its child keeps stamping what is born in it", () => {
    // The turn ended over a child still out (bgPending): the request stays
    // the open one, and what is born then belongs to it — the honest group.
    const fold = feedOf(
      prompt("pedido"),
      toolUse("t1", "Agent", { description: "Delega", prompt: "faça" }),
      toolResult("t1", "launched", {
        toolUseResult: { agentId: "agent-abc", status: "async_launched" },
      }),
      say("encerrando o turno", "end_turn", 3),
      toolUse("t2", "Edit", { file_path: "/r/a.ts", old_string: "x", new_string: "y" }, 4),
    );
    // The turn's end settles first: the closing word is born with the
    // request already closed (the group falls back by arrival); what the
    // reopened request births after carries it again.
    expect(fold.items[2].req).toBeUndefined();
    expect(fold.items[3].req).toBe("main:0");
  });

  it("a say under a request carries the request too", () => {
    const fold = feedOf(prompt("pedido"), say("vou olhar", "tool_use", 2));
    expect(fold.items[1].req).toBe("main:0");
  });

  it("a sub-agent line ties to its delegator, whose req is the request (H3)", () => {
    const fold = feedOf(
      prompt("pedido um"),
      toolUse("t1", "Agent", { description: "Revisa", prompt: "revise" }),
    );
    const delegation = fold.items[1];
    expect(delegation.req).toBe("main:0");
    // The sub-agent's rows carry the delegation call's id; the group key of
    // the card is the delegator's req (join in the panel, etapa 2).
    const agentFold = createFold("agent-abc");
    pushLine(agentFold, prompt("revise"));
    pushLine(agentFold, toolUse("s1", "Edit", { file_path: "/r/a.ts", old_string: "x", new_string: "y" }));
    expect(agentFold.items[1].parent).toBeUndefined();
    agentFold.items[1].parent = delegation.id;
    expect(agentFold.items[1].parent).toBe("main:1");
    expect(fold.items.find((i) => i.id === agentFold.items[1].parent)?.req).toBe("main:0");
  });
});

describe("ultimoErroMs and the recovery the semaforo reads", () => {
  const apiError = (n: number, text = "API Error: 529") =>
    line({
      type: "assistant",
      timestamp: T(n),
      isApiErrorMessage: true,
      message: {
        role: "assistant",
        model: "<synthetic>",
        content: [{ type: "text", text }],
      },
    });

  it("the newest API-error carimbo is kept, wherever the request stands", () => {
    const fold = feedOf(prompt("roda"), apiError(2));
    expect(fold.ultimoErroMs).toBe(Date.parse(T(2)));
    expect(fold.promptFailed).toBe(true);
    const mais = feedOf(prompt("roda"), apiError(2), apiError(5));
    expect(mais.ultimoErroMs).toBe(Date.parse(T(5)));
  });

  it("a model line after the error says the work went on past it", () => {
    const recuperou = feedOf(prompt("roda"), apiError(2), say("voltei", "end_turn", 4));
    expect(recuperou.ultimoErroMs).toBe(Date.parse(T(2)));
    expect(recuperou.newestSpokenMs).toBe(Date.parse(T(4)));
    expect(recuperou.newestSpokenMs as number).toBeGreaterThan(
      recuperou.ultimoErroMs as number,
    );
  });
});
