import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  HARNESS_MODEL,
  isHarnessNotice,
  normalizeTs,
  parseTranscriptLine,
  toEpochMs,
} from "./transcript";

const TS = "2026-12-08T18:42:17.407Z";

describe("parseTranscriptLine", () => {
  it("a typed line with only the exact type counts", () => {
    const toolUse = {
      type: "api-request-blob",
      message: {
        role: "assistant",
        content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }],
      },
    };
    expect(parseTranscriptLine(JSON.stringify(toolUse))).toEqual({
      kind: "noise",
    });
    expect(
      parseTranscriptLine(JSON.stringify({ type: "mode", mode: "default" })),
    ).toEqual({
      kind: "noise",
    });
    expect(
      parseTranscriptLine(JSON.stringify({ type: "assistantx", message: {} })),
    ).toEqual({
      kind: "noise",
    });
  });

  it("garbage, non-objects and empty lines are noise", () => {
    for (const bad of ["", "not json", "[1,2]", "null", "42", "{", "{}"]) {
      expect(parseTranscriptLine(bad), bad).toEqual({ kind: "noise" });
    }
  });

  it("a tool call keeps its id, name and input", () => {
    const line = {
      type: "assistant",
      timestamp: TS,
      message: {
        role: "assistant",
        model: "glm-5.4",
        stop_reason: "tool_use",
        content: [
          {
            type: "tool_use",
            id: "toolu_1",
            name: "Edit",
            input: { file_path: "/a.ts" },
          },
        ],
      },
    };
    expect(parseTranscriptLine(JSON.stringify(line))).toEqual({
      kind: "turn",
      role: "assistant",
      model: "glm-5.4",
      stopReason: "tool_use",
      ts: TS,
      blocks: [
        {
          type: "tool_use",
          id: "toolu_1",
          name: "Edit",
          input: { file_path: "/a.ts" },
        },
      ],
    });
  });

  it("a line the harness signs <synthetic> carries no model", () => {
    const synthetic = {
      type: "assistant",
      isApiErrorMessage: true,
      timestamp: TS,
      message: {
        role: "assistant",
        model: "<synthetic>",
        stop_reason: "stop_sequence",
        content: [{ type: "text", text: "API Error: credit balance too low" }],
      },
    };
    const parsed = parseTranscriptLine(JSON.stringify(synthetic));
    expect(parsed).toMatchObject({
      kind: "turn",
      role: "assistant",
      apiError: true,
      stopReason: "stop_sequence",
      ts: TS,
    });
    expect((parsed as { model?: string }).model).toBeUndefined();
    // The same signature on a line that is not an API error (a notice the
    // harness writes as if the model had said it).
    const { isApiErrorMessage: _flag, ...notice } = synthetic;
    const asNotice = parseTranscriptLine(JSON.stringify(notice));
    expect(asNotice).toMatchObject({ kind: "turn", role: "assistant" });
    expect((asNotice as { model?: string }).model).toBeUndefined();
    // The signature is the one the harness writes; nothing else is dropped.
    expect(HARNESS_MODEL).toBe("<synthetic>");
    expect(
      (
        parseTranscriptLine(
          JSON.stringify({
            ...notice,
            message: { ...notice.message, model: "Synthetic" },
          }),
        ) as { model?: string }
      ).model,
    ).toBe("Synthetic");
  });

  it("a tool result is a user turn, with or without is_error, content string or array", () => {
    const mk = (content: unknown, is_error?: boolean) =>
      JSON.stringify({
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_1",
              content,
              ...(is_error !== undefined && { is_error }),
            },
          ],
        },
        toolUseResult: { stdout: "ok" },
      });
    const text = parseTranscriptLine(mk("ok", false)) as {
      kind: string;
      blocks: { content: unknown; is_error?: boolean }[];
      toolUseResult?: unknown;
    };
    expect(text.kind).toBe("turn");
    expect(text.blocks[0]).toEqual({
      type: "tool_result",
      tool_use_id: "toolu_1",
      content: "ok",
      is_error: false,
    });
    expect(text.toolUseResult).toEqual({ stdout: "ok" });
    const arr = parseTranscriptLine(mk([{ type: "text", text: "x" }])) as {
      blocks: { content: unknown; is_error?: boolean }[];
    };
    expect(arr.blocks[0].content).toEqual([{ type: "text", text: "x" }]);
    expect(arr.blocks[0]).not.toHaveProperty("is_error");
  });

  it("a person's message is a prompt; an injected one is not", () => {
    expect(
      parseTranscriptLine(
        JSON.stringify({
          type: "user",
          timestamp: TS,
          message: { role: "user", content: "conserta a aba" },
        }),
      ),
    ).toEqual({
      kind: "prompt",
      text: "conserta a aba",
      ts: TS,
    });
    expect(
      parseTranscriptLine(
        JSON.stringify({
          type: "user",
          isMeta: true,
          message: {
            role: "user",
            content: "<system-reminder>x</system-reminder>",
          },
        }),
      ),
    ).toEqual({
      kind: "turn",
      role: "user",
      isMeta: true,
      blocks: [{ type: "text", text: "<system-reminder>x</system-reminder>" }],
    });
  });

  it("exposes message.id on a turn and on a request, and says nothing when the line has none", () => {
    const turn = parseTranscriptLine(
      JSON.stringify({
        type: "assistant",
        timestamp: TS,
        message: {
          id: "msg_01HXYZ",
          role: "assistant",
          model: "glm-5.4",
          content: [{ type: "text", text: "oi" }],
        },
      }),
    );
    expect(turn).toMatchObject({ kind: "turn", messageId: "msg_01HXYZ" });
    expect(turn).not.toHaveProperty("isMeta");
    expect(
      parseTranscriptLine(
        JSON.stringify({
          type: "user",
          message: { id: "msg_01PROMPT", role: "user", content: "conserta" },
        }),
      ),
    ).toMatchObject({
      kind: "prompt",
      text: "conserta",
      messageId: "msg_01PROMPT",
    });
    // No id, an empty one, or one that is not a string: the line is a message of its own.
    for (const id of [undefined, "", 42]) {
      const line = parseTranscriptLine(
        JSON.stringify({
          type: "assistant",
          message: {
            id,
            role: "assistant",
            content: [{ type: "text", text: "oi" }],
          },
        }),
      );
      expect(line).not.toHaveProperty("messageId");
    }
  });

  it("lines the harness writes as the user are not a request", () => {
    // Measured on real sessions: about a fifth of the plain user lines.
    for (const text of [
      "<command-name>/clear</command-name>",
      "<local-command-stdout>ok</local-command-stdout>",
      "<bash-input>ls</bash-input>",
      "<bash-stdout>a</bash-stdout>",
      "  <command-message>pdi</command-message>",
    ]) {
      expect(
        parseTranscriptLine(
          JSON.stringify({
            type: "user",
            message: { role: "user", content: text },
          }),
        ),
        text,
      ).toMatchObject({ kind: "turn" });
    }
    expect(
      parseTranscriptLine(
        JSON.stringify({
          type: "user",
          message: { role: "user", content: "<b>conserta</b> a aba" },
        }),
      ),
    ).toMatchObject({ kind: "prompt" });
    expect(isHarnessNotice("<meuprompt>oi</meuprompt>")).toBe(false);
  });

  it("the interruption notes and the artifact marker are not a request", () => {
    // Written by the harness in the user's voice when the person stops a turn.
    const line = (content: unknown) =>
      parseTranscriptLine(
        JSON.stringify({ type: "user", message: { role: "user", content } }),
      );

    // The note that the person stopped the turn is typed: it ends calls and agents.
    for (const text of [
      "[Request interrupted by user]",
      "[Request interrupted by user for tool use]",
      "  [Request interrupted by user]\n<system-reminder>x</system-reminder>",
    ]) {
      expect(isHarnessNotice(text), text).toBe(true);
      expect(
        parseTranscriptLine(
          JSON.stringify({
            type: "user",
            timestamp: TS,
            message: { role: "user", content: text },
          }),
        ),
        text,
      ).toEqual({ kind: "notice", notice: "interrupted", ts: TS });
    }
    // As a block of text too, not only as a string.
    expect(
      line([{ type: "text", text: "[Request interrupted by user]" }]),
    ).toEqual({ kind: "notice", notice: "interrupted" });

    // The other harness notes stay plain user turns.
    for (const text of [
      "<artifact-content-authored-by-others/>",
      "<artifact-content-authored-by-others>",
    ]) {
      expect(isHarnessNotice(text), text).toBe(true);
      expect(line(text), text).toMatchObject({ kind: "turn" });
    }
    expect(isHarnessNotice("[Fix] the interrupt handler")).toBe(false);
  });

  it("the end of a background task, as the harness delivers it to a sub-agent, is a notice of its own", () => {
    // Shape measured 20/12 over every transcript of a machine: it comes only
    // to sub-agents, always as a meta line, opening with the harness's
    // preamble, the note a few lines in.
    const event = [
      "[SYSTEM NOTIFICATION - NOT USER INPUT]",
      "This is an automated background-task event, NOT a message from the user.",
      "Do NOT interpret this as user acknowledgement, confirmation, or response to any pending question.",
      "",
      "<task-notification>",
      "<task-id>bq92ks3c1</task-id>",
      "<tool-use-id>call_44429d</tool-use-id>",
      "<status>completed</status>",
      '<summary>Background command "Vigiar" completed (exit code 0)</summary>',
      "</task-notification>",
    ].join("\n");
    const line = (content: unknown, extra: Record<string, unknown> = {}) =>
      parseTranscriptLine(
        JSON.stringify({
          type: "user",
          timestamp: TS,
          message: { role: "user", content },
          ...extra,
        }),
      );
    const expected = {
      kind: "notice",
      notice: "task-notification",
      taskId: "bq92ks3c1",
      status: "completed",
      toolUseId: "call_44429d",
      ts: TS,
    };
    expect(line(event, { isMeta: true })).toEqual(expected);
    expect(line([{ type: "text", text: event }], { isMeta: true })).toEqual(
      expected,
    );
    // A preamble that carries no note is not an event.
    expect(
      line("[SYSTEM NOTIFICATION - NOT USER INPUT]\nNothing to announce.", {
        isMeta: true,
      }),
    ).toMatchObject({ kind: "turn", isMeta: true });
    // A preamble on a line that is not meta is not the event either.
    expect(line(event)).toMatchObject({ kind: "turn" });
    // A request that quotes an excerpt with notes in it is a request: it
    // does not open with the note. (Measured: hundreds of such requests.)
    expect(
      line(
        "Trecho de sessão do Claude Code (cwd: /r):\n<task-notification>\n<task-id>ae0f48925f8d67260</task-id>\n<status>completed</status>\n</task-notification>",
      ),
    ).toMatchObject({ kind: "prompt" });
  });

  it("the harness's note about a sub-agent is typed, as a string or as a block, and is never a request", () => {
    // Shape measured on a real session: one user line per agent that ended,
    // `<task-id>` without the `agent-` prefix, `<tool-use-id>` when it concluded.
    const stopped = [
      "<task-notification>",
      "<task-id>a2a615c382cb2e500</task-id>",
      "<status>stopped</status>",
      "<summary>The sub-agent was stopped...</summary>",
      "</task-notification>",
    ].join("\n");
    const completed = [
      "<task-notification>",
      "<task-id>ae0f48925f8d67260</task-id>",
      "<status>completed</status>",
      "<summary>Done.</summary>",
      "<tool-use-id>toolu_01ABC</tool-use-id>",
      "<result>ok</result>",
      "</task-notification>",
    ].join("\n");
    const line = (content: unknown, extra: Record<string, unknown> = {}) =>
      parseTranscriptLine(
        JSON.stringify({
          type: "user",
          timestamp: TS,
          message: { role: "user", content },
          ...extra,
        }),
      );

    const expectStopped = {
      kind: "notice",
      notice: "task-notification",
      taskId: "a2a615c382cb2e500",
      status: "stopped",
      ts: TS,
    };
    expect(line(stopped)).toEqual(expectStopped);
    // The same text in a text block.
    expect(line([{ type: "text", text: stopped }])).toEqual(expectStopped);
    // The notification can sit in a line that carries other fields.
    expect(line(stopped, { toolUseResult: { stdout: "" } })).toEqual(
      expectStopped,
    );
    // A line the harness injected as meta is not typed: like a meta request,
    // it proves nothing about what the person or the model did.
    expect(line(stopped, { isMeta: true })).toMatchObject({ kind: "turn" });
    expect(
      line("[Request interrupted by user]", { isMeta: true }),
    ).toMatchObject({
      kind: "turn",
      isMeta: true,
    });

    const expectCompleted = {
      kind: "notice",
      notice: "task-notification",
      taskId: "ae0f48925f8d67260",
      status: "completed",
      toolUseId: "toolu_01ABC",
      ts: TS,
    };
    expect(line(completed)).toEqual(expectCompleted);
    expect(line([{ type: "text", text: completed }])).toEqual(expectCompleted);

    // A status the harness invents is typed as it comes: the fold decides what counts.
    expect(
      line(
        "<task-notification><task-id>x1</task-id><status>running</status></task-notification>",
      ),
    ).toEqual({
      kind: "notice",
      notice: "task-notification",
      taskId: "x1",
      status: "running",
      ts: TS,
    });
    // Nothing typed is ever a request, whatever it says.
    for (const text of [stopped, completed, "[Request interrupted by user]"]) {
      expect(line(text).kind, text).not.toBe("prompt");
      expect(isHarnessNotice(text)).toBe(true);
    }
  });

  it("a carimbo with more than three decimal places is cut to milliseconds", () => {
    expect(normalizeTs("2026-12-09T02:22:02.123456Z")).toBe(
      "2026-12-09T02:22:02.123Z",
    );
    expect(normalizeTs("2026-12-09T02:22:02.1234+02:00")).toBe(
      "2026-12-09T02:22:02.123+02:00",
    );
    // Three, two or none stay as they are: they already read and sort.
    for (const ts of [
      "2026-12-09T02:22:02.123Z",
      "2026-12-09T02:22:02.12Z",
      "2026-12-09T02:22:02Z",
    ])
      expect(normalizeTs(ts)).toBe(ts);
    // Every carimbo the parser hands out is cut.
    expect(
      parseTranscriptLine(
        JSON.stringify({
          type: "assistant",
          timestamp: "2026-12-09T02:22:02.123456Z",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "oi" }],
          },
        }),
      ),
    ).toMatchObject({ kind: "turn", ts: "2026-12-09T02:22:02.123Z" });
    expect(toEpochMs("2026-12-09T02:22:02.123456Z")).toBe(
      Date.UTC(2026, 11, 9, 2, 22, 2, 123),
    );
    expect(toEpochMs(undefined)).toBeNull();
    expect(toEpochMs("amanhã")).toBeNull();
  });

  it("a leading byte-order mark does not hide a good line", () => {
    const line = JSON.stringify({
      type: "user",
      message: { role: "user", content: "oi" },
    });
    expect(parseTranscriptLine(`\uFEFF${line}`)).toMatchObject({
      kind: "prompt",
      text: "oi",
    });
  });

  it("a message without content is noise", () => {
    expect(
      parseTranscriptLine(
        JSON.stringify({ type: "assistant", message: { role: "assistant" } }),
      ),
    ).toEqual({
      kind: "noise",
    });
  });

  // The end of a background task of the session itself, absorbed mid-turn,
  // is recorded only as a queued-command attachment (measured 22/12: every
  // task whose note landed only here stayed in the background box forever).
  const attachment = (prompt: string, commandMode = "task-notification") =>
    JSON.stringify({
      type: "attachment",
      parentUuid: "u1",
      uuid: "a1",
      timestamp: TS,
      attachment: {
        type: "queued_command",
        prompt,
        source_uuid: "s1",
        delivery_id: "d1",
        commandMode,
        origin: { kind: "task-notification", producer: "session-task" },
        rowSource: "recorded",
        runId: "r1",
        timestamp: TS,
      },
    });

  it("a task notification absorbed mid-turn arrives as a queued-command attachment", () => {
    expect(
      parseTranscriptLine(
        attachment(
          `<task-notification>\n<task-id>bh5q69gu4</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n<output-file>/tmp/tasks/bh5q69gu4.output</output-file>\n<status>completed</status>\n<summary>Background command "tarefa" completed (exit code 0)</summary>\n</task-notification>`,
        ),
      ),
    ).toEqual({
      kind: "notice",
      notice: "task-notification",
      taskId: "bh5q69gu4",
      status: "completed",
      toolUseId: "toolu_1",
      ts: TS,
    });
  });

  it("the attachment prompt is read past a preamble, like the meta line's", () => {
    expect(
      parseTranscriptLine(
        attachment(
          `Aviso do sistema, não é mensagem do usuário.\n<task-notification>\n<task-id>bh5q69gu4</task-id>\n<status>killed</status>\n</task-notification>`,
        ),
      ),
    ).toEqual({
      kind: "notice",
      notice: "task-notification",
      taskId: "bh5q69gu4",
      status: "killed",
      ts: TS,
    });
  });

  it("an attachment that is not a task notification is noise", () => {
    // A queued person's prompt rides in the same line type.
    expect(
      parseTranscriptLine(attachment("olá, continue", "prompt")),
    ).toEqual({ kind: "noise" });
    expect(
      parseTranscriptLine(attachment("sem a nota do harness", "task-notification")),
    ).toEqual({ kind: "noise" });
    expect(parseTranscriptLine(attachment(""))).toEqual({ kind: "noise" });
  });

  it("a queue-operation line stays noise: the attachment already carries the note", () => {
    expect(
      parseTranscriptLine(
        JSON.stringify({
          type: "queue-operation",
          operation: "remove",
          timestamp: TS,
          content: "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>",
          reason: "absorbed_mid_turn",
        }),
      ),
    ).toEqual({ kind: "noise" });
  });
});

/**
 * As formas de fim de um filho, lidas de TRECHOS SINTÉTICOS com a MESMA FORMA
 * do transcript vivo (o original media uma sessão real; card
 * aiwork-portoes-transcript-2026-12-23): os arquivos em __fixtures__ são
 * linhas no formato do transcript, com o corpo do relatório cortado (a
 * cabeça está byte a byte). Medido no vivo: o fim do
 * sub-agente chega por task-notification (linha do usuário, meta-linha com o
 * preâmbulo do harness, attachment na fila) e pelo relatório emoldurado
 * (meta-linha "Another Claude session sent a message:" e attachment na fila
 * com `prompt`), e nenhum deles pode virar pedido nem noise.
 */
describe("os fins de um sub-agente (trechos sintéticos no formato do vivo)", () => {
  const real = (name: string): string =>
    readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");

  it("a 4ª forma, o hand-back emoldurado em meta-linha, é notice do agente que termina", () => {
    const line = parseTranscriptLine(real("transcript-handback-meta.jsonl"));
    expect(line).toMatchObject({
      kind: "notice",
      notice: "handback",
      taskId: "0b2c3d4e5f607182",
      status: "handback",
      ts: "2026-12-23T02:41:32.503Z",
    });
    // O relatório citando outra sessão não vira notice de outra: o from é o
    // que nomeia o filho.
    expect(
      parseTranscriptLine(
        JSON.stringify({
          type: "user",
          isMeta: true,
          timestamp: TS,
          message: {
            role: "user",
            content:
              'Another Claude session sent a message:\n<agent-message from="0d4e5f60718293a4">\n[Subagent hand-back] relatório citando 0b2c3d4e5f607182',
          },
        }),
      ),
    ).toMatchObject({ taskId: "0d4e5f60718293a4" });
  });

  it("o mesmo hand-back em attachment na fila (commandMode prompt) é notice, não noise", () => {
    const line = parseTranscriptLine(
      real("transcript-handback-attachment.jsonl"),
    );
    expect(line).toMatchObject({
      kind: "notice",
      notice: "handback",
      status: "handback",
    });
    expect(String("taskId" in line ? line.taskId : "")).toMatch(
      /^[a-f0-9]{16,}$/,
    );
  });

  it("as formas de task-notification reais continuam notice, com o id sem o prefixo", () => {
    expect(
      parseTranscriptLine(real("transcript-notice-plain.jsonl")),
    ).toMatchObject({ kind: "notice", notice: "task-notification" });
    const attached = parseTranscriptLine(
      real("transcript-notice-attachment.jsonl"),
    );
    // Na attachment da fila o `background` é palavra só da meta-linha do
    // preâmbulo: aqui o que vale é a notice com o id da tarefa.
    expect(attached).toMatchObject({
      kind: "notice",
      notice: "task-notification",
    });
    expect(String("taskId" in attached ? attached.taskId : "")).not.toBe("");
  });

  it("um hand-back que o harness não assina isMeta é um pedido de quem fala, nunca notice", () => {
    expect(
      parseTranscriptLine(
        JSON.stringify({
          type: "user",
          timestamp: TS,
          message: {
            role: "user",
            content:
              'Another Claude session sent a message:\n<agent-message from="0d4e5f60718293a4">\n[Subagent hand-back] colado pelo usuário',
          },
        }),
      ),
    ).toMatchObject({ kind: "prompt" });
    // O frame sem o agente nomeado não fecha filho nenhum.
    expect(
      parseTranscriptLine(
        JSON.stringify({
          type: "user",
          isMeta: true,
          timestamp: TS,
          message: {
            role: "user",
            content: "[Subagent hand-back] sem agent-message nenhum",
          },
        }),
      ),
    ).toMatchObject({ kind: "turn", isMeta: true });
  });

  it("o carimbo do fim pode chegar fora de ordem: o que fecha é o id, não o relógio", () => {
    // Medido no vivo: o notice do filho anexa ao pedido SEGUINTE com carimbo
    // anterior ao do lançamento. O parser não olha o relógio: devolve o id.
    expect(
      parseTranscriptLine(
        JSON.stringify({
          type: "user",
          isMeta: true,
          timestamp: "2026-12-22T02:41:30.000Z",
          message: {
            role: "user",
            content:
              'Another Claude session sent a message:\n<agent-message from="0b2c3d4e5f607182">\n[Subagent hand-back] fim',
          },
        }),
      ),
    ).toMatchObject({ kind: "notice", taskId: "0b2c3d4e5f607182" });
  });
});
