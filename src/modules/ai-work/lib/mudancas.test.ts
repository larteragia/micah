import { describe, expect, it } from "vitest";
import type { JanelaMudanca, Mudancas } from "./atencao";
import type { WorkItem } from "./fold";
import { linhasDeComando } from "./mudancas";

const T = (n: number) =>
  `2026-12-24T10:00:${String(n).padStart(2, "0")}.000Z`;
const BASE = Date.parse(T(0));

const SESSAO = "0a1b2c3d-1a2b-4c3d-8e4f-001122334455";
const OUTRA = "11223344-5566-4777-8899-aabbccddeeff";

const bash = (o: Partial<WorkItem> = {}): WorkItem => ({
  id: o.id ?? "main:1",
  // The call at T(2); its result at T(5) when the test says one.
  ts: o.ts ?? T(2),
  kind: "tool",
  tool: "Bash",
  title: "Rodou sed -i x",
  status: "done",
  input: "",
  output: "",
  toolUseId: "tu-1",
  ...o,
});

const janela = (o: Partial<JanelaMudanca> = {}): JanelaMudanca => ({
  id: "tu-1",
  pasta: "/r",
  de: BASE - 2000,
  ate: BASE + 6000,
  dur: 5000,
  arquivos: [],
  ...o,
});

const payload = (o: Partial<Mudancas> = {}): Mudancas => ({
  v: 1,
  sessoes: { [SESSAO]: { janelas: [janela()] } },
  ...o,
});

describe("linhasDeComando: a janela do comando vira linha de Modificações (card 6 etapa 4)", () => {
  it("a window whose id is a Bash call of the feed gains one row per file", () => {
    const rows = linhasDeComando(
      [bash()],
      payload({
        sessoes: {
          [SESSAO]: {
            janelas: [
              janela({
                arquivos: [
                  { p: "/r/a.ts", m: BASE + 3000, a: 3, r: 1, l: 12 },
                  { p: "/r/b.ts", m: BASE + 4000 },
                ],
              }),
            ],
          },
        },
      }),
      SESSAO,
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      comando: true,
      key: "cmd:tu-1:/r/a.ts",
      path: "/r/a.ts",
      name: "a.ts",
      line: 12,
      added: 3,
      removed: 1,
      commit: false,
      titulo: "Rodou sed -i x",
    });
    expect(rows[1]?.added).toBeUndefined();
    expect(rows[1]?.removed).toBeUndefined();
    expect(rows[1]?.name).toBe("b.ts");
    // The row's clock is the window's end: the hora of the command.
    expect(Date.parse(rows[0]?.ts ?? "")).toBe(BASE + 6000);
  });

  it("an id with no live line in the feed gains nothing (limite declarado)", () => {
    const rows = linhasDeComando(
      [bash({ toolUseId: "tu-outro" })],
      payload({
        sessoes: {
          [SESSAO]: { janelas: [janela({ arquivos: [{ p: "/r/a.ts", m: BASE + 3000 }] })] },
        },
      }),
      SESSAO,
    );
    expect(rows).toEqual([]);
  });

  it("H7: a file stays with the call whose interval holds m: between the call, to the second, and the result plus 1 s", () => {
    const rows = linhasDeComando(
      [bash({ resultMs: BASE + 5000 })],
      payload({
        sessoes: {
          [SESSAO]: {
            janelas: [
              janela({
                arquivos: [
                  { p: "/r/antes.ts", m: BASE + 1999 },
                  { p: "/r/dentro.ts", m: BASE + 2000 },
                  { p: "/r/no-fim.ts", m: BASE + 6000 },
                  { p: "/r/tarde.ts", m: BASE + 6001 },
                ],
              }),
            ],
          },
        },
      }),
      SESSAO,
    );
    expect(rows.map((r) => r.name).sort()).toEqual([
      "dentro.ts",
      "no-fim.ts",
    ]);
  });

  it("U2: the claim is path AND mtime — two commands on the same file at different hours are two rows; the same m in two windows is one", () => {
    const items = [
      bash({ toolUseId: "tu-1" }),
      bash({ id: "main:2", toolUseId: "tu-2", ts: T(30) }),
    ];
    const janelaDe = (
      id: string,
      de: number,
      ate: number,
      m: number,
    ): JanelaMudanca =>
      janela({
        id,
        de,
        ate,
        dur: ate - de,
        arquivos: [{ p: "/r/a.ts", m }],
      });
    const duas = linhasDeComando(
      items,
      payload({
        sessoes: {
          [SESSAO]: {
            janelas: [
              janelaDe("tu-1", BASE - 2000, BASE + 6000, BASE + 3000),
              janelaDe("tu-2", BASE + 28000, BASE + 36000, BASE + 31000),
            ],
          },
        },
      }),
      SESSAO,
    );
    expect(duas.map((r) => r.key)).toEqual([
      "cmd:tu-1:/r/a.ts",
      "cmd:tu-2:/r/a.ts",
    ]);
    const uma = linhasDeComando(
      items,
      payload({
        sessoes: {
          [SESSAO]: {
            janelas: [
              janelaDe("tu-1", BASE - 2000, BASE + 6000, BASE + 3000),
              janelaDe("tu-2", BASE - 2000, BASE + 6000, BASE + 3000),
            ],
          },
        },
      }),
      SESSAO,
    );
    expect(uma).toHaveLength(1);
    expect(uma[0]?.key).toBe("cmd:tu-1:/r/a.ts");
  });

  it("H7: a file in two windows of the session appears once, in the first that holds it", () => {
    const rows = linhasDeComando(
      [
        bash({ toolUseId: "tu-1" }),
        bash({ id: "main:2", toolUseId: "tu-2", ts: T(3) }),
      ],
      payload({
        sessoes: {
          [SESSAO]: {
            janelas: [
              janela({
                id: "tu-1",
                arquivos: [{ p: "/r/a.ts", m: BASE + 3000 }],
              }),
              janela({
                id: "tu-2",
                de: BASE + 2500,
                ate: BASE + 4000,
                dur: 1500,
                arquivos: [{ p: "/r/a.ts", m: BASE + 3000 }],
              }),
            ],
          },
        },
      }),
      SESSAO,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.key).toBe("cmd:tu-1:/r/a.ts");
  });

  it("H2: a file an Edit of the same session made inside the window does not repeat; alone, the window gains no row", () => {
    const edit = (path: string, at: string): WorkItem => ({
      id: `e:${path}`,
      ts: at,
      kind: "tool",
      tool: "Edit",
      title: `Editou ${path}`,
      status: "done",
      input: "",
      output: "",
      file: { path },
      change: { added: 1, removed: 0, created: false },
    });
    const items = [
      bash(),
      // Inside the window without the folga [ate − dur, ate]: dedup.
      edit("/r/feita.ts", new Date(BASE + 2000).toISOString()),
      // Before the window's start: the command's row stands beside the edit's.
      edit("/r/antiga.ts", new Date(BASE - 1000).toISOString()),
    ];
    const arquivos = [
      { p: "/r/feita.ts", m: BASE + 3000 },
      { p: "/r/antiga.ts", m: BASE + 3500 },
    ];
    const rows = linhasDeComando(
      items,
      payload({ sessoes: { [SESSAO]: { janelas: [janela({ arquivos })] } } }),
      SESSAO,
    );
    // The command's row for the older file, and the summary of the file the
    // edit already owns (it counts in the "+N arquivos" of the command).
    expect(rows.map((r) => r.name)).toEqual(["antiga.ts", "+1 arquivos"]);
    expect(rows[0]?.mais).toBe(1);
    // Nothing left to say: the window says nothing at all.
    const sozinha = linhasDeComando(
      items,
      payload({
        sessoes: {
          [SESSAO]: {
            janelas: [janela({ arquivos: [{ p: "/r/feita.ts", m: BASE + 3000 }] })],
          },
        },
      }),
      SESSAO,
    );
    expect(sozinha).toEqual([]);
  });

  it("U3: the doubt is by FILE — the same folder alone is none; the same root, or the file listed, is", () => {
    const arquivos = [{ p: "/r/a.ts", m: BASE + 3000 }];
    const cruzando = { id: "tu-x", de: BASE, ate: BASE + 5500, dur: 5000 };
    // Same folder, no root of its own, the file not listed: no doubt.
    const pelaPasta = linhasDeComando(
      [bash()],
      payload({
        sessoes: {
          [SESSAO]: { janelas: [janela({ arquivos })] },
          [OUTRA]: { janelas: [janela({ ...cruzando })] },
        },
      }),
      SESSAO,
    );
    expect(pelaPasta[0]?.incerta).toBe(false);
    // The same root: doubt, though the folders differ.
    const pelaRaiz = linhasDeComando(
      [bash()],
      payload({
        sessoes: {
          [SESSAO]: { janelas: [janela({ arquivos, raiz: "/repo" })] },
          [OUTRA]: { janelas: [janela({ ...cruzando, pasta: "/outra", raiz: "/repo" })] },
        },
      }),
      SESSAO,
    );
    expect(pelaRaiz[0]?.incerta).toBe(true);
    // The other window lists the file: doubt, folder and root aside.
    const peloArquivo = linhasDeComando(
      [bash()],
      payload({
        sessoes: {
          [SESSAO]: { janelas: [janela({ arquivos, pasta: "/r", raiz: "/repo" })] },
          [OUTRA]: {
            janelas: [
              janela({
                ...cruzando,
                pasta: "/outro",
                raiz: "/outro",
                arquivos: [{ p: "/r/a.ts", m: BASE + 3000 }],
              }),
            ],
          },
        },
      }),
      SESSAO,
    );
    expect(peloArquivo[0]?.incerta).toBe(true);
    // The other tab reads the same honest doubt about its own row.
    const dela = linhasDeComando(
      [bash({ id: "x:1", toolUseId: "tu-x" })],
      payload({
        sessoes: {
          [SESSAO]: { janelas: [janela({ arquivos, pasta: "/r", raiz: "/repo" })] },
          [OUTRA]: {
            janelas: [
              janela({
                ...cruzando,
                pasta: "/outro",
                raiz: "/outro",
                arquivos: [{ p: "/r/a.ts", m: BASE + 3000 }],
              }),
            ],
          },
        },
      }),
      OUTRA,
    );
    expect(dela[0]?.incerta).toBe(true);
    // Time counts: the same root, but the file's m an hour away from the
    // other window's bare interval is no doubt.
    const horas = linhasDeComando(
      [bash()],
      payload({
        sessoes: {
          [SESSAO]: { janelas: [janela({ arquivos, raiz: "/repo" })] },
          [OUTRA]: {
            janelas: [
              janela({
                ...cruzando,
                de: BASE + 30000,
                ate: BASE + 36000,
                raiz: "/repo",
              }),
            ],
          },
        },
      }),
      SESSAO,
    );
    expect(horas[0]?.incerta).toBe(false);
  });

  it("U3: a parallel window of the own session that lists the file is doubt too; a distant folder is not", () => {
    const arquivos = [{ p: "/r/a.ts", m: BASE + 3000 }];
    const paralela = linhasDeComando(
      [bash(), bash({ id: "main:2", toolUseId: "tu-2", ts: T(20) })],
      payload({
        sessoes: {
          [SESSAO]: {
            janelas: [
              janela({ arquivos }),
              janela({
                id: "tu-2",
                de: BASE,
                ate: BASE + 5500,
                dur: 5000,
                arquivos: [{ p: "/r/a.ts", m: BASE + 3000 }],
              }),
            ],
          },
        },
      }),
      SESSAO,
    );
    expect(paralela[0]?.incerta).toBe(true);
    const longe = linhasDeComando(
      [bash()],
      payload({
        sessoes: {
          [SESSAO]: { janelas: [janela({ arquivos, pasta: "/r", raiz: "/repo" })] },
          [OUTRA]: {
            janelas: [
              janela({ id: "tu-x", pasta: "/fora", raiz: "/outro", de: BASE, ate: BASE + 5500, dur: 5000 }),
            ],
          },
        },
      }),
      SESSAO,
    );
    expect(longe[0]?.incerta).toBe(false);
  });

  it("U4: an edit another session made of the same file within 1 s is doubt; the own session's edits are not", () => {
    const arquivos = [{ p: "/r/a.ts", m: BASE + 3000, a: 1, r: 0 }];
    const comAlheia = (m: number) =>
      linhasDeComando(
        [bash()],
        payload({
          sessoes: {
            [SESSAO]: { janelas: [janela({ arquivos })] },
            [OUTRA]: { edicoes: [{ p: "/r/a.ts", m }] },
          },
        }),
        SESSAO,
      );
    expect(comAlheia(BASE + 3500)[0]?.incerta).toBe(true);
    expect(comAlheia(BASE + 4500)[0]?.incerta).toBe(false);
    const própria = linhasDeComando(
      [bash()],
      payload({
        sessoes: {
          [SESSAO]: {
            janelas: [janela({ arquivos })],
            edicoes: [{ p: "/r/a.ts", m: BASE + 3000 }],
          },
        },
      }),
      SESSAO,
    );
    expect(própria[0]?.incerta).toBe(false);
    // The doubt rides the file: another file of mine stays sure.
    const outroArquivo = linhasDeComando(
      [bash()],
      payload({
        sessoes: {
          [SESSAO]: { janelas: [janela({ arquivos })] },
          [OUTRA]: { edicoes: [{ p: "/r/outro.ts", m: BASE + 3000 }] },
        },
      }),
      SESSAO,
    );
    expect(outroArquivo[0]?.incerta).toBe(false);
    // Etapa 7b: the hook's record and the window's file meet by ONE
    // spelling even when the recorded text spells it the other way.
    const outraGrafia = linhasDeComando(
      [bash()],
      payload({
        sessoes: {
          [SESSAO]: { janelas: [janela({ arquivos: [{ p: "C:/r/a.ts", m: BASE + 3000 }] })] },
          [OUTRA]: { edicoes: [{ p: "C:\\r\\a.ts", m: BASE + 3500 }] },
        },
      }),
      SESSAO,
    );
    expect(outraGrafia[0]?.incerta).toBe(true);
  });

  it("etapa 7b: the feed's spelling and the hook's of the same edit are one line — Windows bar, macOS /private/tmp; a Linux name with a \\ stands whole", () => {
    const edit = (path: string): WorkItem => ({
      id: `e:${path}`,
      ts: new Date(BASE + 2000).toISOString(),
      kind: "tool",
      tool: "Edit",
      title: `Editou ${path}`,
      status: "done",
      input: "",
      output: "",
      file: { path },
      change: { added: 1, removed: 0, created: false },
    });
    const numaSó = (caminhoDoFeed: string, caminhoDoGancho: string) =>
      linhasDeComando(
        [bash(), edit(caminhoDoFeed)],
        payload({
          sessoes: {
            [SESSAO]: {
              janelas: [
                janela({
                  arquivos: [
                    { p: caminhoDoGancho, m: BASE + 3000 },
                    { p: "/r/outra.ts", m: BASE + 3500 },
                  ],
                }),
              ],
            },
          },
        }),
        SESSAO,
      );
    // Windows: the transcript holds the backslash, the hook the bar — the
    // edited file folds into the "+N", it is no second line of its own.
    expect(numaSó("C:\\r\\a.ts", "C:/r/a.ts").map((r) => r.name)).toEqual([
      "outra.ts",
      "+1 arquivos",
    ]);
    // macOS: the transcript holds the /private prefix, the hook folds it.
    expect(
      numaSó("/private/tmp/r/a.ts", "/tmp/r/a.ts").map((r) => r.name),
    ).toEqual(["outra.ts", "+1 arquivos"]);
    // Alone, the same edition is no command row at all: one line, the edit's.
    const sozinhaNuma = linhasDeComando(
      [bash(), edit("/private/tmp/r/a.ts")],
      payload({
        sessoes: {
          [SESSAO]: {
            janelas: [janela({ arquivos: [{ p: "/tmp/r/a.ts", m: BASE + 3000 }] })],
          },
        },
      }),
      SESSAO,
    );
    expect(sozinhaNuma).toEqual([]);
    // Linux: a `\` inside a name is a name — the same text on both sides
    // dedups, and the row's own path keeps it on display.
    expect(numaSó("/r/a\\b.ts", "/r/a\\b.ts").map((r) => r.name)).toEqual([
      "outra.ts",
      "+1 arquivos",
    ]);
    const inteira = linhasDeComando(
      [bash()],
      payload({
        sessoes: {
          [SESSAO]: { janelas: [janela({ arquivos: [{ p: "/r/a\\b.ts", m: BASE + 3000 }] })] },
        },
      }),
      SESSAO,
    );
    expect(inteira[0]?.path).toBe("/r/a\\b.ts");
  });

  it("U6: the agent rides the row, not a name lookup; the fields say their word: novo, apagado, commit, mais, corte", () => {
    const rows = linhasDeComando(
      [bash()],
      payload({
        sessoes: {
          [SESSAO]: {
            janelas: [
              janela({
                agente: "agent-aaaaaaaaaaaaaaaa",
                corte: true,
                mais: 4,
                arquivos: [
                  { p: "/r/novo.ts", m: BASE + 3000, n: true, a: 9 },
                  { p: "/r/apagado.ts", m: BASE + 3000, d: true },
                  { p: "/r/commit.ts", m: BASE + 3000, c: true, a: 2, r: 5, l: 3 },
                  { p: "/r/sems.ts", m: BASE + 3000 },
                ],
              }),
            ],
          },
        },
      }),
      SESSAO,
    );
    const porNome = new Map(rows.map((r) => [r.name, r]));
    expect(porNome.get("novo.ts")).toMatchObject({
      created: true,
      agente: "agent-aaaaaaaaaaaaaaaa",
    });
    expect(porNome.get("apagado.ts")).toMatchObject({ deleted: true });
    expect(porNome.get("commit.ts")).toMatchObject({ commit: true, line: 3 });
    const sems = porNome.get("sems.ts");
    expect(sems?.added).toBeUndefined();
    expect(sems?.removed).toBeUndefined();
    expect(sems?.commit).toBe(false);
    const mais = rows.find((r) => r.key === "cmd:tu-1:mais");
    expect(mais).toMatchObject({ name: "+4 arquivos", path: "" });
    expect(rows.every((r) => r.corte === true)).toBe(true);
    // No `agente` in the window: the feed row's agent stands in (a sub-agent's Bash).
    const doFeed = linhasDeComando(
      [bash({ agent: "agent-bbbbbbbbbbbbbbbb" })],
      payload({
        sessoes: {
          [SESSAO]: {
            janelas: [janela({ arquivos: [{ p: "/r/a.ts", m: BASE + 3000 }] })],
          },
        },
      }),
      SESSAO,
    );
    expect(doFeed[0]?.agente).toBe("agent-bbbbbbbbbbbbbbbb");
  });

  it("G8: a file marked u is doubt by itself, with no other session at all; without u and without a crossing it is sure", () => {
    const arquivos = [
      { p: "/r/tardia.ts", m: BASE + 3000, u: true },
      { p: "/r/certa.ts", m: BASE + 3000 },
    ];
    const rows = linhasDeComando(
      [bash()],
      // A session alone: no other window to cross, no other session's edit.
      payload({ sessoes: { [SESSAO]: { janelas: [janela({ arquivos })] } } }),
      SESSAO,
    );
    const porNome = new Map(rows.map((r) => [r.name, r]));
    expect(porNome.get("tardia.ts")?.incerta).toBe(true);
    expect(porNome.get("certa.ts")?.incerta).toBe(false);
  });

  it("nothing to join: no payload, another version, another session, or an empty window list", () => {
    const items = [bash()];
    expect(linhasDeComando(items, null, SESSAO)).toEqual([]);
    expect(linhasDeComando(items, { v: 2, sessoes: {} }, SESSAO)).toEqual([]);
    expect(linhasDeComando(items, payload(), null)).toEqual([]);
    expect(
      linhasDeComando(items, payload({ sessoes: { [OUTRA]: { janelas: [janela()] } } }), SESSAO),
    ).toEqual([]);
    expect(linhasDeComando(items, payload(), SESSAO)).toEqual([]);
  });
});
