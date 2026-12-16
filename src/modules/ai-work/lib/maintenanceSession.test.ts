import { describe, expect, it } from "vitest";
import {
  firstPromptOf,
  type HeaderReader,
  isKnownMaintenance,
  isMaintenancePrompt,
  MAINTENANCE_PROMPT_MARKER,
  MAINTENANCE_PROMPT_PREFIX,
  pickRealSession,
} from "./maintenanceSession";

const extractor = (cwd: string, body: string) =>
  `${MAINTENANCE_PROMPT_PREFIX} ${cwd}). ${MAINTENANCE_PROMPT_MARKER}:\n\n${body}`;

describe("isMaintenancePrompt", () => {
  it("the extractor's first prompt matches, whatever cwd it quotes", () => {
    expect(
      isMaintenancePrompt(extractor("/repo/a", "<trecho sintetico>")),
    ).toBe(true);
    expect(
      isMaintenancePrompt(
        extractor("/home/u/projeto b", "trecho de sessao sintetico"),
      ),
    ).toBe(true);
  });

  it("a prompt the person typed never matches", () => {
    expect(isMaintenancePrompt("conserte o bug do painel")).toBe(false);
    expect(isMaintenancePrompt("")).toBe(false);
    expect(isMaintenancePrompt(`${MAINTENANCE_PROMPT_PREFIX} /repo)`)).toBe(
      false,
    );
  });

  it("the phrase without the prefix is not enough", () => {
    expect(
      isMaintenancePrompt(
        `por favor, ${MAINTENANCE_PROMPT_MARKER} desse arquivo`,
      ),
    ).toBe(false);
    expect(isMaintenancePrompt(MAINTENANCE_PROMPT_MARKER)).toBe(false);
  });
});

describe("firstPromptOf", () => {
  it("reads the first prompt the person asked, skipping meta lines", () => {
    const jsonl = [
      JSON.stringify({ type: "summary", summary: "resumo" }),
      JSON.stringify({
        type: "user",
        isMeta: true,
        message: { role: "user", content: "meta do harness" },
      }),
      JSON.stringify({
        type: "user",
        message: {
          role: "user",
          content: [{ type: "text", text: "pedido de trabalho real" }],
        },
      }),
      JSON.stringify({ type: "assistant", message: { role: "assistant" } }),
    ].join("\n");
    expect(firstPromptOf(jsonl)).toBe("pedido de trabalho real");
  });

  it("bytes without a prompt yield null, which counts as real work", () => {
    expect(firstPromptOf("")).toBeNull();
    expect(firstPromptOf('linha solta sem json\n{"type":"x"}')).toBeNull();
    expect(firstPromptOf('{"type":"user","message":{"role":"user"')).toBeNull();
  });
});

const readerOf = (headers: Record<string, string>) => {
  const asked: string[] = [];
  const read: HeaderReader = async (id) => {
    asked.push(id);
    const header = headers[id];
    if (header === undefined) throw new Error("io");
    return header;
  };
  return { read, asked: () => asked };
};

describe("pickRealSession", () => {
  it("with a real session in the list, it is followed and the extractor marked", async () => {
    const { read } = readerOf({
      ext: extractor("/repo", "trecho sintetico"),
      real: "pedido de trabalho real",
    });
    expect(
      await pickRealSession(
        [{ session_id: "ext" }, { session_id: "real" }],
        read,
      ),
    ).toBe("real");
    expect(isKnownMaintenance("ext")).toBe(true);
    expect(isKnownMaintenance("real")).toBe(false);
  });

  it("when every candidate is maintenance, the newest is kept and marked", async () => {
    const { read } = readerOf({
      "ext-1": extractor("/repo", "trecho sintetico"),
      "ext-2": extractor("/repo", "trecho sintetico"),
    });
    expect(
      await pickRealSession(
        [{ session_id: "ext-2" }, { session_id: "ext-1" }],
        read,
      ),
    ).toBe("ext-2");
    expect(isKnownMaintenance("ext-2")).toBe(true);
    expect(isKnownMaintenance("ext-1")).toBe(true);
  });

  it("the header of an id is read once, even across polls", async () => {
    const { read, asked } = readerOf({
      "memo-ext": extractor("/repo", "trecho sintetico"),
      "memo-real": "pedido de trabalho real",
    });
    const candidates = [
      { session_id: "memo-ext" },
      { session_id: "memo-real" },
    ];
    await pickRealSession(candidates, read);
    expect(await pickRealSession(candidates, read)).toBe("memo-real");
    expect(asked()).toEqual(["memo-ext", "memo-real"]);
  });

  it("a header that fails to read is real work (fail-open), an empty list is none", async () => {
    const { read, asked } = readerOf({});
    expect(await pickRealSession([{ session_id: "falha" }], read)).toBe(
      "falha",
    );
    expect(isKnownMaintenance("falha")).toBe(false);
    expect(await pickRealSession([], read)).toBeNull();
    expect(asked()).toEqual(["falha"]);
  });
});
