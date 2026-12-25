import { describe, expect, it } from "vitest";
import type { WorkItem } from "./fold";
import type { LastRequest } from "./header";
import { leituraDoCabecalho, leituraDoItem } from "./leitura";
import { requestReading } from "./requestReading";

const item = (over: Partial<WorkItem>): WorkItem => ({
  id: "main:0",
  kind: "tool",
  title: "Rodou x",
  status: "done",
  input: "",
  output: "",
  ...over,
});
const longo = `${"palavra ".repeat(6000)}FIM`;

describe("leituraDoItem", () => {
  it("a request brings its state and the whole ask", () => {
    const { blocos } = leituraDoItem(
      item({ kind: "prompt", title: "Pedido: p", input: longo }),
    );
    expect(blocos).toEqual([
      { rotulo: "Situação", texto: "respondido" },
      { rotulo: "Pedido", texto: longo },
    ]);
  });

  it("a call brings the file, what went in and all that came out", () => {
    const { titulo, blocos } = leituraDoItem(
      item({ file: { path: "/a/b.ts" }, input: "ls", output: longo }),
    );
    expect(titulo).toBe("Rodou x");
    expect(blocos.map((b) => b.rotulo)).toEqual([
      "Arquivo",
      "Entrada",
      "Saída",
    ]);
    expect(blocos[2].texto).toBe(longo);
  });

  it("no output yet is not the same as an empty one", () => {
    const saida = (status: WorkItem["status"]) =>
      leituraDoItem(item({ status })).blocos.slice(-1)[0]?.texto;
    expect(saida("running")).toBe("Ainda sem saída.");
    expect(saida("done")).toBe("Sem texto.");
  });
});

describe("leituraDoCabecalho", () => {
  const pedido = {
    id: "main:0",
    title: "p",
    state: "respondido · falta entregar",
    phase: "respondido_aguardando_entrega",
    status: "done",
    gates: { validacao: true, entrega: false, teste: false },
    declarado: {
      resumo: "Fazer P",
      porcento: 60,
      recuouDe: 80,
      etapas: [
        { nome: "ler", feita: true },
        { nome: "provar", feita: false },
      ],
      atMs: Date.UTC(2026, 11, 23, 13, 0, 0),
    },
  } satisfies LastRequest;
  const de = {
    modelo: "claude-opus-5-6",
    aba: "Pentium",
    pasta: "/p",
    sessao: null,
    pedido,
    leitura: requestReading({ request: pedido, nowMs: 60_000 }),
    agora: Date.UTC(2026, 11, 23, 13, 5, 0),
  };

  it("the progress says the word, the percent and each gate, never 100% with one open", () => {
    const blocos = Object.fromEntries(
      leituraDoCabecalho("progresso", de).blocos.map((b) => [
        b.rotulo,
        b.texto,
      ]),
    );
    expect(blocos.Situação).toBe("respondido · falta entregar");
    expect(blocos.Progresso).toBe("60% (recuou de 80%)");
    expect(blocos["Resumo da AI"]).toBe("Fazer P");
    expect(blocos["Etapas: 1 de 2"]).toBe("✓ ler\n○ provar");
    expect(blocos["Declarado pela AI"]).toBe("10:00:00");
    expect(blocos.Entrega).toBe(
      "validar: feito\nentregar: falta\ntestar: falta",
    );
  });

  it("with nothing declared the reading says who did not say it", () => {
    const mudo = { ...pedido, declarado: undefined };
    const { blocos } = leituraDoCabecalho("progresso", {
      ...de,
      pedido: mudo,
      leitura: requestReading({ request: mudo, nowMs: 60_000 }),
    });
    expect(blocos.map((b) => b.rotulo)).toEqual([
      "Situação",
      "Progresso",
      "Estimativa",
      "Entrega",
    ]);
    expect(blocos[1].texto).toBe("A AI desta aba não declarou.");
  });

  it("a tab with no session says so", () => {
    expect(leituraDoCabecalho("aba", de).blocos.slice(-1)[0]?.texto).toBe(
      "Nenhuma sessão nesta aba.",
    );
  });
});
