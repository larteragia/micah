import { afterEach, describe, expect, it, vi } from "vitest";
import { editRowsFrom, localizar, NAS_MS, type Stat } from "./localizar";
import type { WorkItem } from "./fold";

const T = (n: number) => `2026-12-08T18:${String(42).padStart(2, "0")}:${String(n).padStart(2, "0")}.000Z`;

const item = (o: Partial<WorkItem>): WorkItem => ({
  id: o.id ?? "main:1",
  ts: T(1),
  kind: "tool",
  tool: "Edit",
  title: "Editou a.ts",
  status: "done",
  input: "",
  output: "",
  ...o,
});

const stat = (o: Partial<Stat> = {}): Stat => ({ size: 100, kind: "file", ...o });
const path = "/r/a.ts";

describe("localizar: the click finds the place of today (card 6 etapa 3)", () => {
  afterEach(() => vi.useRealTimers());

  it("an intact snippet displaced 3 lines opens at the new line", async () => {
    const text = Array.from({ length: 20 }, (_, i) => `linha ${i + 1}`).join("\n");
    // The edit said line 4; somebody inserted 3 lines above, the anchor is at 7.
    const found = await localizar(path, { line: 4, anchor: "linha 7" }, {
      stat: async () => stat(),
      read: async () => ({ text: `${text}\n` }),
    });
    expect(found).toEqual({ line: 7, leitor: false });
  });

  it("a snippet an edit later removed falls back to the original line", async () => {
    const text = Array.from({ length: 40 }, (_, i) => `linha ${i + 1}`).join("\n");
    const found = await localizar(path, { line: 12, anchor: "linha que era a doze" }, {
      stat: async () => stat(),
      read: async () => ({ text }),
    });
    expect(found).toEqual({ line: 12, leitor: false });
  });

  it("an original line past the end opens at the last line", async () => {
    const text = "uma\nduas\ntrês\n";
    const found = await localizar(path, { line: 50, anchor: "nada disso está aqui" }, {
      stat: async () => stat(),
      read: async () => ({ text }),
    });
    expect(found).toEqual({ line: 3, leitor: false });
  });

  it("no line but an anchor searches the whole file (H4)", async () => {
    const text = `${Array.from({ length: 30 }, (_, i) => `x${i}`).join("\n")}\nalvo aqui\ndepois\n`;
    const found = await localizar(path, { line: null, anchor: "alvo aqui" }, {
      stat: async () => stat(),
      read: async () => ({ text }),
    });
    expect(found).toEqual({ line: 31, leitor: false });
  });

  it("an ambiguous snippet opens at the occurrence closest to the original", async () => {
    const text = ["um", "repete", "dois", "tres", "repete", "cinco"].join("\n");
    const found = await localizar(path, { line: 5, anchor: "repete" }, {
      stat: async () => stat(),
      read: async () => ({ text }),
    });
    expect(found).toEqual({ line: 5, leitor: false });
  });

  it("a pure deletion with a line opens at it; without line or snippet, the start with the reason (H4)", async () => {
    const text = "um\ndois\ntrês\n";
    const comLinha = await localizar(path, { line: 2, anchor: undefined }, {
      stat: async () => stat(),
      read: async () => ({ text }),
    });
    expect(comLinha).toEqual({ line: 2, leitor: false });
    const semNada = await localizar(path, { line: null, anchor: undefined }, {
      stat: async () => stat(),
      read: async () => ({ text }),
    });
    expect(semNada).toEqual({ line: null, leitor: false, why: "sem-referencia" });
  });

  it("over 1 MB there is no read: gotoLine without finding, selo says why", async () => {
    const read = vi.fn(async () => ({ text: "x" }));
    const found = await localizar(path, { line: 9, anchor: "a" }, {
      stat: async () => stat({ size: 1024 * 1024 + 1 }),
      read,
    });
    expect(found).toEqual({ line: 9, leitor: false, why: "binario" });
    expect(read).not.toHaveBeenCalled();
  });

  it("a NUL at the start of the text is a binary: no finding", async () => {
    const found = await localizar(path, { line: 3, anchor: "a" }, {
      stat: async () => stat(),
      read: async () => ({ text: "\0PNG começa aqui" }),
    });
    expect(found).toEqual({ line: 3, leitor: false, why: "binario" });
  });

  it("a stat that fails is not the word of gone: the read decides (REESCRITO T9)", async () => {
    // Permission refused on the stat: the read is asked, and it finds the file.
    const achou = await localizar(path, { line: 5, anchor: "x" }, {
      stat: async () => {
        throw new Error("Permission denied (os error 13)");
      },
      read: async () => ({ text: "um\nx\ntrês\n" }),
    });
    expect(achou).toEqual({ line: 2, leitor: false });
    // The read refusing with "missing" is the only absence: the Leitor.
    const apagado = await localizar(path, { line: 5, anchor: "x" }, {
      stat: async () => null,
      read: async () => null,
    });
    expect(apagado).toEqual({ line: 5, leitor: true, why: "apagado" });
    // A read refused by permission is not gone: the editor at the old line.
    const recusa = await localizar(path, { line: 5, anchor: "x" }, {
      stat: async () => null,
      read: async () => ({ binary: true }),
    });
    expect(recusa).toEqual({ line: 5, leitor: false, why: "binario" });
    const naoArquivo = await localizar(path, { line: 5, anchor: "a" }, {
      stat: async () => stat({ kind: "dir" }),
      read: async () => ({ text: "x" }),
    });
    expect(naoArquivo).toEqual({ line: 5, leitor: true, why: "apagado" });
  });

  it("an invoke 5 s late against the NAS falls back at 3 s to the original line", async () => {
    vi.useFakeTimers();
    const lento = {
      stat: () => new Promise<Stat | null>(() => {}),
      read: () => new Promise<{ text: string }>(() => {}),
    };
    const pendurada = localizar(path, { line: 8, anchor: "a" }, lento);
    const expectativa = expect(pendurada).resolves.toEqual({ line: 8, leitor: false });
    await vi.advanceTimersByTimeAsync(NAS_MS);
    await expectativa;
  });
});

describe("editRowsFrom: one row per edit, in the order they happened (card 6 etapa 3)", () => {
  it("only an edit that ended well is a row: error, running and interrupted stay out (T1)", () => {
    const change = { added: 1, removed: 1, created: false };
    const rows = editRowsFrom([
      item({ id: "e1", status: "error", file: { path }, change }),
      item({ id: "e2", status: "running", file: { path }, change }),
      item({ id: "e3", status: "interrupted", file: { path }, change }),
      item({ id: "ok", status: "done", file: { path }, change }),
    ]);
    expect(rows.map((r) => r.key)).toEqual(["ok"]);
  });

  it("each part of a MultiEdit carries the anchor of its own patch (T2)", () => {
    const rows = editRowsFrom([
      item({
        file: { path },
        change: { added: 2, removed: 2, created: false },
        patch: [
          [10, 1, 1],
          [20, 1, 1],
        ],
        anchors: ["b", undefined],
      }),
    ]);
    expect(rows[0]?.anchor).toBe("b");
    expect(rows[1]?.anchor).toBeUndefined();
  });
  it("two edits of the same file are two rows in occurrence order", () => {
    const rows = editRowsFrom([
      item({
        id: "main:1",
        file: { path, line: 10 },
        change: { added: 1, removed: 1, created: false },
        patch: [[10, 1, 1]],
      }),
      item({
        id: "main:2",
        ts: T(2),
        file: { path, line: 40 },
        change: { added: 2, removed: 0, created: false },
        patch: [[40, 2, 0]],
      }),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.line)).toEqual([10, 40]);
    expect(rows.map((r) => r.key)).toEqual(["main:1", "main:2"]);
  });

  it("a MultiEdit of 3 parts is 3 rows, one per part", () => {
    const rows = editRowsFrom([
      item({
        file: { path },
        change: { added: 3, removed: 2, created: false },
        patch: [
          [10, 1, 1],
          [20, 2, 0],
          [null, 0, 1],
        ],
      }),
    ]);
    expect(rows.map((r) => [r.line, r.added, r.removed])).toEqual([
      [10, 1, 1],
      [20, 2, 0],
      [null, 0, 1],
    ]);
  });

  it("no patch: the line comes from where old_string sat; a create carries novo, nothing to say says why", () => {
    const rows = editRowsFrom([
      item({
        id: "main:1",
        file: { path },
        change: { added: 1, removed: 1, created: false },
        lineFrom: 7,
        anchor: "novo texto",
      }),
      item({
        id: "main:2",
        file: { path: "/r/novo.ts" },
        change: { added: 3, removed: 0, created: true },
        anchor: "começo",
      }),
      item({
        id: "main:3",
        file: { path: "/r/sem-nada.ts" },
        change: { added: 0, removed: 0, created: false },
      }),
    ]);
    expect(rows[0]).toMatchObject({ line: 7 });
    expect(rows[1]).toMatchObject({ line: null, created: true });
    expect(rows[2]).toMatchObject({ line: null, why: "sem-referencia" });
    expect(rows[0]?.why).toBeUndefined();
    expect(rows[1]?.why).toBeUndefined();
  });
});
