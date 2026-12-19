import { describe, expect, it, vi } from "vitest";
import { CavaloReader } from "./cavaloReader";
import { pushLine, createFold } from "./fold";

type TailResponse = {
  found: boolean;
  parse_error?: boolean;
  data: string;
  next_offset: number;
  has_more: boolean;
  total: number;
  size_bytes: number;
  mtime_ms?: number | null;
  head?: string;
  created_at?: string | null;
};

const MSG = (text: string) => JSON.stringify({ role: "user", content: text });

function response(over: Partial<TailResponse>): TailResponse {
  return {
    found: true,
    data: "",
    next_offset: 0,
    has_more: false,
    total: 0,
    size_bytes: 10,
    mtime_ms: 1000,
    head: MSG("primeira"),
    created_at: "2026-12-16T18:00:00.000Z",
    ...over,
  };
}

const fakeCall = (answers: unknown[]) =>
  vi.fn(() => Promise.resolve(answers.shift()));

async function linesOf(chunk: Awaited<ReturnType<CavaloReader["tail"]>>) {
  const fold = createFold("main");
  for (const line of chunk.data.split("\n")) {
    if (line !== "") pushLine(fold, line);
  }
  return fold;
}

describe("cavaloReader", () => {
  it("serves the first read whole and answers an unchanged poll with nothing", async () => {
    const call = fakeCall([
      response({
        data: `${MSG("a")}\n${MSG("b")}\n`,
        total: 2,
        next_offset: 2,
        size_bytes: 20,
      }),
      response({ data: "", total: 2, next_offset: 2, size_bytes: 20 }),
    ]);
    const reader = new CavaloReader(
      call as unknown as typeof import("@tauri-apps/api/core").invoke,
    );
    const first = await reader.tail("tui-demo-real", null, null);
    expect(first.found).toBe(true);
    expect(first.total).toBe(2);
    expect(first.data.split("\n").filter(Boolean)).toHaveLength(2);
    const fold = await linesOf(first);
    expect(fold.items).toHaveLength(2);
    expect(fold.items[0].ts).toBe("2026-12-16T18:00:00.000Z");
    // Nothing changed and the caller is at the end: no bytes cross again.
    const again = await reader.tail("tui-demo-real", 2, null);
    expect(again.data).toBe("");
    expect(again.has_more).toBe(false);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("serves only the new messages on an append", async () => {
    const call = fakeCall([
      response({
        data: `${MSG("a")}\n`,
        total: 1,
        next_offset: 1,
        size_bytes: 20,
      }),
      response({
        data: `${MSG("b")}\n`,
        total: 2,
        next_offset: 2,
        size_bytes: 30,
        mtime_ms: 2000,
      }),
    ]);
    const reader = new CavaloReader(
      call as unknown as typeof import("@tauri-apps/api/core").invoke,
    );
    await reader.tail("tui-demo-real", null, null);
    const second = await reader.tail("tui-demo-real", 1, null);
    const parsed = second.data
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    expect(parsed).toHaveLength(1);
    // The line is in the feed contract, not the raw message shape.
    expect(parsed[0].message.content[0].text).toBe("b");
    expect(second.mtime_ms).toBe(2000);
  });

  it("restarts when the history moved under an already-consumed index", async () => {
    const call = fakeCall([
      response({
        data: `${MSG("a")}\n${MSG("b")}\n`,
        total: 2,
        next_offset: 2,
        size_bytes: 20,
      }),
      // Same count, different head: a trim at the cap. The reader says
      // restart, the feed resets and asks from 0.
      response({ total: 2, size_bytes: 21, head: MSG("z"), mtime_ms: 3000 }),
      response({
        data: `${MSG("z")}\n${MSG("b")}\n`,
        total: 2,
        next_offset: 2,
        size_bytes: 21,
        head: MSG("z"),
        mtime_ms: 3000,
      }),
    ]);
    const reader = new CavaloReader(
      call as unknown as typeof import("@tauri-apps/api/core").invoke,
    );
    await reader.tail("tui-demo-real", null, null);
    const restart = await reader.tail("tui-demo-real", 2, null);
    expect(restart.data).toBe("");
    expect(restart.total).toBe(0);
    expect(restart.next_offset).toBe(0);
    expect(restart.has_more).toBe(true);
    const served = await reader.tail("tui-demo-real", 0, null);
    expect(served.data.split("\n").filter(Boolean)).toHaveLength(2);
  });

  it("restarts when the array shrank past the caller", async () => {
    const call = fakeCall([
      response({
        data: `${MSG("a")}\n`.repeat(5),
        total: 5,
        next_offset: 5,
        size_bytes: 50,
      }),
      response({ total: 2, size_bytes: 21 }),
    ]);
    const reader = new CavaloReader(
      call as unknown as typeof import("@tauri-apps/api/core").invoke,
    );
    await reader.tail("tui-demo-real", null, null);
    const restart = await reader.tail("tui-demo-real", 5, null);
    expect(restart.total).toBe(2);
    expect(restart.next_offset).toBe(0);
    expect(restart.has_more).toBe(true);
  });

  it("keeps the last good view on a torn copy", async () => {
    const call = fakeCall([
      response({
        data: `${MSG("a")}\n`,
        total: 1,
        next_offset: 1,
        size_bytes: 20,
      }),
      response({
        parse_error: true,
        total: 0,
        data: "",
        size_bytes: 22,
        mtime_ms: 4000,
      }),
      response({ data: "", total: 1, size_bytes: 20, mtime_ms: 1000 }),
    ]);
    const reader = new CavaloReader(
      call as unknown as typeof import("@tauri-apps/api/core").invoke,
    );
    await reader.tail("tui-demo-real", null, null);
    const torn = await reader.tail("tui-demo-real", 1, null);
    expect(torn.found).toBe(true);
    expect(torn.data).toBe("");
    expect(torn.total).toBe(1);
    // The cache was not refreshed by the torn read: the poll after the copy
    // finished sees the good file again and answers normally.
    const recovered = await reader.tail("tui-demo-real", 1, null);
    expect(recovered.total).toBe(1);
    expect(recovered.data).toBe("");
  });

  it("gives a sub-agent stream the session carimbo even without its own metadata", async () => {
    const call = fakeCall([
      response({
        created_at: "2026-12-16T18:00:00.000Z",
        data: `${MSG("pergunta")}\n`,
        total: 1,
        next_offset: 1,
      }),
      response({
        created_at: null,
        head: MSG("tarefa"),
        data: `${MSG("tarefa")}\n`,
        total: 1,
        next_offset: 1,
      }),
    ]);
    const reader = new CavaloReader(
      call as unknown as typeof import("@tauri-apps/api/core").invoke,
    );
    await reader.tail("tui-demo-real", null, null);
    const agent = await reader.tail(
      "tui-demo-real",
      null,
      "subagent-tui-demo-real-1797293917948",
    );
    const fold = await linesOf(agent);
    expect(fold.items[0].ts).toBe("2026-12-16T18:00:00.000Z");
    expect(call).toHaveBeenCalledWith("cavalo_session_tail", {
      sessionId: "tui-demo-real",
      offset: 0,
      agent: "subagent-tui-demo-real-1797293917948",
    });
  });

  it("maps the sub-agent listing to the reader contract", async () => {
    const call = vi.fn(() =>
      Promise.resolve([
        {
          agent_id: "subagent-tui-demo-real-1797293917948",
          size_bytes: 2,
          mtime_ms: 1234,
        },
      ]),
    );
    const reader = new CavaloReader(
      call as unknown as typeof import("@tauri-apps/api/core").invoke,
    );
    const listed = await reader.subagents("tui-demo-real");
    expect(listed).toEqual([
      {
        agent_id: "subagent-tui-demo-real-1797293917948",
        size_bytes: 2,
        mtime_ms: 1234,
        tool_use_id: null,
        finished: null,
        meta_mtime_ms: null,
      },
    ]);
  });

  it("forgets a session when asked", async () => {
    const call = fakeCall([
      response({ created_at: "2026-12-16T18:00:00.000Z", total: 1 }),
      response({ created_at: "2026-12-16T18:00:00.000Z", total: 1 }),
    ]);
    const reader = new CavaloReader(
      call as unknown as typeof import("@tauri-apps/api/core").invoke,
    );
    await reader.tail("tui-demo-real", null, null);
    reader.forget("tui-demo-real");
    // The cache (and with it the carimbo learned from the session) is gone:
    // the next read starts over.
    const chunk = await reader.tail("tui-demo-real", null, null);
    expect(chunk.total).toBe(1);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it("never invents lines: the adapted data is what the fold can parse", async () => {
    const memory = [
      { role: "user", content: "liste os arquivos desta pasta" },
      { role: "assistant", content: "pronto" },
    ];
    const data = `${memory.map((m) => JSON.stringify(m)).join("\n")}\n`;
    const call = fakeCall([response({ data, total: 2, next_offset: 2 })]);
    const reader = new CavaloReader(
      call as unknown as typeof import("@tauri-apps/api/core").invoke,
    );
    const chunk = await reader.tail("tui-demo-real", null, null);
    const fold = createFold("main");
    for (const line of chunk.data.split("\n")) {
      if (line !== "") pushLine(fold, line);
    }
    expect(fold.items.map((i) => i.kind)).toEqual(["prompt", "say"]);
  });
});
