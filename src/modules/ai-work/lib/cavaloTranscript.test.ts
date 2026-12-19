import fixture from "./__fixtures__/cavalo-session.json";
import { describe, expect, it } from "vitest";
import { isCavaloSessionId } from "./cavaloTranscript";
import {
  asCavaloMessage,
  cavaloMessageLines,
  cavaloMessagesToLines,
} from "./cavaloTranscript";
import { createFold, pushLine, type Fold } from "./fold";

const CREATED_AT = fixture.session.createdAt;
const foldOf = (messages: readonly unknown[]): Fold => {
  const fold = createFold("main");
  for (const line of cavaloMessagesToLines(messages, CREATED_AT)) {
    pushLine(fold, line);
  }
  return fold;
};

describe("cavaloTranscript", () => {
  it("session ids follow the slug whitelist", () => {
    for (const good of [
      "guardas-prod-e2",
      "lab-saude-tui-15out",
      "A1_b",
      "spawn-1797293917948",
    ]) {
      expect(isCavaloSessionId(good)).toBe(true);
    }
    for (const bad of [
      "",
      "a/b",
      "..",
      ".escondido",
      "a b",
      "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e42",
    ]) {
      expect(isCavaloSessionId(bad)).toBe(false);
    }
  });

  it("folds the real session shape into prompt, tool, say and dispatch items", () => {
    const fold = foldOf(fixture.memory);
    const kinds = fold.items.map((i) => i.kind);
    // The system message is housekeeping: it never becomes a row.
    expect(kinds).toEqual(["prompt", "tool", "say", "tool"]);
    const [prompt, shell, say, spawn] = fold.items;
    expect(prompt.title).toBe("Pedido: liste os arquivos desta pasta");
    expect(prompt.ts).toBe(CREATED_AT);
    expect(shell.tool).toBe("Bash");
    expect(shell.title).toContain("lista a pasta");
    expect(shell.status).toBe("done");
    expect(shell.output).toContain("arquivo-a.txt");
    expect(say.title).toContain("Tem dois arquivos aqui");
    // The dispatch names the model it went to, which is the doctrine made
    // visible, and carries the task as the delegation.
    expect(spawn.tool).toBe("Task");
    expect(spawn.title).toBe("Delegou zai/glm-5.3-flash");
    expect(spawn.delegation).toContain("verifique o arquivo-a.txt");
    expect(spawn.status).toBe("done");
    expect(spawn.output).toContain("[SubAgent zai/glm-5.3-flash]");
  });

  it("keeps the array order under the fixed carimbo", () => {
    const fold = foldOf(fixture.memory);
    const stamps = fold.items.map((i) => i.ts);
    for (const ts of stamps) expect(ts).toBe(CREATED_AT);
    expect(stamps.every((t) => t === CREATED_AT)).toBe(true);
    // Equal stamps: the stable sort of the feed never reorders them.
    const sorted = [...fold.items].sort((a, b) =>
      (a.ts ?? "") < (b.ts ?? "") ? -1 : (a.ts ?? "") > (b.ts ?? "") ? 1 : 0,
    );
    expect(sorted.map((i) => i.id)).toEqual(fold.items.map((i) => i.id));
  });

  it("marks a tool result written as an error", () => {
    const messages = [
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "call_x",
            type: "function",
            function: { name: "shell", arguments: '{"command":"x"}' },
          },
        ],
      },
      {
        role: "tool",
        content: "Error: estourou o prazo",
        name: "shell",
        tool_call_id: "call_x",
      },
    ];
    const fold = foldOf(messages);
    expect(fold.items[0].status).toBe("error");
  });

  it("keeps unknown tool names as they are", () => {
    const messages = [
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "call_y",
            type: "function",
            function: { name: "smartthings", arguments: "{}" },
          },
        ],
      },
    ];
    const fold = foldOf(messages);
    expect(fold.items[0].tool).toBe("smartthings");
    expect(fold.items[0].status).toBe("running");
  });

  it("drops messages that carry nothing visible", () => {
    expect(
      cavaloMessageLines({ role: "system", content: "x" }, CREATED_AT),
    ).toEqual([]);
    expect(
      cavaloMessageLines({ role: "assistant", content: "" }, CREATED_AT),
    ).toEqual([]);
    expect(
      cavaloMessageLines({ role: "user", content: "   " }, CREATED_AT),
    ).toEqual([]);
    expect(
      cavaloMessageLines(
        { role: "tool", content: "x", tool_call_id: "" },
        CREATED_AT,
      ),
    ).toEqual([]);
    expect(
      cavaloMessagesToLines(
        [null, 42, { role: "user", content: "oi" }],
        CREATED_AT,
      ),
    ).toHaveLength(1);
  });

  it("parses broken tool arguments into an empty input", () => {
    const messages = [
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "call_z",
            type: "function",
            function: { name: "shell", arguments: "{quebrado" },
          },
        ],
      },
    ];
    const fold = foldOf(messages);
    expect(fold.items[0].tool).toBe("Bash");
    expect(fold.items[0].input).toBe("{}");
  });

  it("carries the model when the message metadata names one", () => {
    const message = asCavaloMessage({
      role: "assistant",
      content: "feito",
      metadata: { model: "zai/glm-5.3-flash" },
    });
    if (!message) throw new Error("a mensagem sumiu");
    const line = cavaloMessageLines(message, CREATED_AT)[0];
    expect(JSON.parse(line).message.model).toBe("zai/glm-5.3-flash");
  });
});
