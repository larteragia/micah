import { describe, expect, it } from "vitest";
import {
  DECLARAR,
  type Declarado,
  darNotas,
  declarar,
  type Nota,
  notaDe,
  notaTexto,
} from "./declaracao";
import { createFold, pushLine } from "./fold";
import { headerFacts } from "./header";

const T0 = Date.UTC(2026, 11, 23, 13, 0, 0);
const MIN = 60_000;
const diz = (input: Record<string, unknown>, antes?: Declarado) =>
  declarar(antes, input, T0);

describe("declarar: o que a AI diz do pedido", () => {
  it("o que não é dito continua valendo; o prazo conta da própria declaração", () => {
    const um = diz({ resumo: "Arruma a barra", porcento: 10, faltam_min: 20 });
    expect(um).toEqual({
      resumo: "Arruma a barra",
      porcento: 10,
      fimMs: T0 + 20 * MIN,
      atMs: T0,
    });
    expect(declarar(um, { porcento: 30 }, T0 + 5 * MIN)).toMatchObject({
      resumo: "Arruma a barra",
      porcento: 30,
      fimMs: T0 + 20 * MIN,
      atMs: T0 + 5 * MIN,
    });
    expect(declarar(um, { faltam_min: 0 }, T0)?.fimMs).toBeUndefined();
  });

  it("o teto é 99, e o absurdo não muda nada", () => {
    expect(diz({ porcento: 100 })?.porcento).toBe(99);
    expect(diz({ porcento: 99.6 })?.porcento).toBe(99);
    const antes = { porcento: 40, fimMs: T0, atMs: 1 };
    for (const input of [
      { porcento: 140 },
      { porcento: -5 },
      { porcento: Number.NaN },
      { porcento: "metade" },
      { porcento: "" },
      { porcento: null },
      { faltam_min: -1 },
      { faltam_min: 1e9 },
      { resumo: 7 },
      { resumo: "  " },
      { etapas: "[" },
      { etapas: "null" },
      {},
    ])
      expect(diz(input, antes), JSON.stringify(input)).toBe(antes);
  });

  it("recuar vale, e fica dito; subir de novo apaga o recuo", () => {
    const recuou = diz({ porcento: 30 }, { porcento: 60, atMs: 1 });
    expect(recuou).toMatchObject({ porcento: 30, recuouDe: 60 });
    expect(diz({ porcento: 35 }, recuou)?.recuouDe).toBeUndefined();
    expect(diz({ resumo: "x" }, recuou)?.recuouDe).toBe(60);
  });

  it("aceita as formas em que um modelo erra o tipo", () => {
    expect(diz({ porcento: "40%", faltam_min: "2,5" })).toMatchObject({
      porcento: 40,
      fimMs: T0 + 2.5 * MIN,
    });
    const etapas = [
      { nome: "ler", feita: true },
      { nome: "provar", feita: false },
    ];
    expect(diz({ etapas: JSON.stringify(etapas) })?.etapas).toEqual(etapas);
    expect(diz({ etapas: ["ler", 3, null] })?.etapas).toEqual([
      { nome: "ler", feita: false },
    ]);
  });

  it("texto declarado é dado: mascarado antes do corte, numa linha e com limite", () => {
    const chave = `sk-ant-api03-${"a1B2".repeat(24)}`;
    const visto = (texto: string) => diz({ resumo: texto })?.resumo ?? "";
    expect(visto(`usa ${chave} já`)).not.toContain("a1B2");
    expect(visto(`${"x ".repeat(135)}${chave}`)).not.toContain("a1B2");
    // Um caractere que não aparece, no meio da chave, não a esconde da máscara.
    for (const some of ["\u200b", "\ufe0f", "\u034f", "\u3164", "\u2800", "\u{e0041}"])
      expect(
        visto(`usa ${chave.slice(0, 20)}${some}${chave.slice(20)}`),
        some.codePointAt(0)?.toString(16),
      ).not.toContain("a1B2");
    expect(visto("um\n\n  dois\u202e\u0007")).toBe("um dois");
    expect([...visto("á".repeat(900))]).toHaveLength(280);
    const muitas = Array.from({ length: 40 }, () => "e".repeat(300));
    const etapas = diz({ etapas: muitas })?.etapas ?? [];
    expect(etapas).toHaveLength(12);
    expect([...etapas[0].nome]).toHaveLength(80);
  });
});

describe("darNotas", () => {
  it("vale a última, pelo nome, de 0 a 10", () => {
    const notas = new Map<string, Nota>();
    darNotas(notas, {
      notas: [
        { agente: "Yaw", nota: 7 },
        { agente: " YAW ", nota: "8,55", motivo: "achou\no defeito" },
        { agente: "Stefan", nota: 11 },
        { agente: "Gunnar" },
        { nota: 9 },
        "x",
      ],
    });
    expect([...notas]).toEqual([["yaw", { nota: 8.6, motivo: "achou o defeito" }]]);
    const yaw = notaDe(notas, "Yaw");
    expect(yaw && notaTexto(yaw)).toBe("nota 8,6/10");
    expect(notaDe(notas, null)).toBeUndefined();
  });
});

describe("a declaração na conversa", () => {
  const ts = (n: number) => new Date(T0 + n * 1000).toISOString();
  const pedido = (text: string, n: number) =>
    JSON.stringify({
      type: "user",
      timestamp: ts(n),
      message: { role: "user", content: text },
    });
  const chamada = (id: string, input: unknown, n: number) =>
    JSON.stringify({
      type: "assistant",
      timestamp: ts(n),
      message: {
        id: `m-${id}`,
        role: "assistant",
        model: "glm-5.3-flash",
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id, name: DECLARAR, input }],
      },
    });
  const resposta = (id: string, n: number, erro = false) =>
    JSON.stringify({
      type: "user",
      timestamp: ts(n),
      message: {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: id, content: "ok", is_error: erro },
        ],
      },
    });
  const ler = (stream: string, ...linhas: string[]) => {
    const fold = createFold(stream);
    for (const linha of linhas) pushLine(fold, linha);
    return fold;
  };

  it("vale para o pedido em que foi feita, sem virar linha; o pedido novo começa sem nada", () => {
    const linhas = [
      pedido("faz A", 0),
      chamada("t1", { resumo: "Fazer A", porcento: 40 }, 1),
      resposta("t1", 2),
    ];
    const fold = ler("main", ...linhas);
    expect(fold.items).toHaveLength(1);
    expect(fold.pending).toHaveLength(0);
    expect(headerFacts({ items: fold.items }).lastRequest).toMatchObject({
      title: "Fazer A",
      declarado: { porcento: 40, atMs: T0 + 1000 },
    });
    pushLine(fold, pedido("faz B", 3));
    const novo = headerFacts({ items: fold.items }).lastRequest;
    expect(novo?.title).toBe("faz B");
    expect(novo?.declarado).toBeUndefined();
  });

  it("a que atravessa a chegada de um pedido novo fica no de antes", () => {
    const fold = ler(
      "main",
      pedido("faz A", 0),
      chamada("t1", { porcento: 90 }, 1),
      pedido("faz B", 2),
      resposta("t1", 3),
    );
    expect(fold.items.map((i) => i.declarado?.porcento)).toEqual([90, undefined]);
  });

  it("recusada, sem resposta ou de um sub-agente, não conta", () => {
    const nota = { porcento: 50, notas: [{ agente: "Yaw", nota: 10 }] };
    for (const fold of [
      ler("main", pedido("faz A", 0), chamada("t1", nota, 1), resposta("t1", 2, true)),
      ler("main", pedido("faz A", 0), chamada("t1", nota, 1)),
      ler("agent-a1", pedido("faz A", 0), chamada("t1", nota, 1), resposta("t1", 2)),
    ]) {
      expect(fold.items[0].declarado).toBeUndefined();
      expect(fold.notas.size).toBe(0);
    }
  });

  const fala = (n: number) =>
    JSON.stringify({
      type: "assistant",
      timestamp: ts(n),
      message: {
        id: `f-${n}`,
        role: "assistant",
        stop_reason: "end_turn",
        content: [{ type: "text", text: "pronto" }],
      },
    });

  it("a conversa compactada no meio do pedido continua no mesmo pedido", () => {
    const fold = ler(
      "main",
      pedido("faz A", 0),
      chamada("t1", { resumo: "Fazer A", porcento: 40 }, 1),
      resposta("t1", 2),
      // Como o Claude Code 2.1.354 grava: linha de usuário, sem isMeta.
      JSON.stringify({
        type: "user",
        timestamp: ts(3),
        isCompactSummary: true,
        isVisibleInTranscriptOnly: true,
        message: {
          role: "user",
          content: "This session is being continued from a previous conversation",
        },
      }),
      chamada("t2", { porcento: 60 }, 4),
      resposta("t2", 5),
    );
    expect(headerFacts({ items: fold.items }).lastRequest).toMatchObject({
      title: "Fazer A",
      status: "running",
      declarado: { porcento: 60 },
    });
  });

  it("a % só anda com o pedido andando: declarar depois do fim o reabre até o próximo fim", () => {
    const fold = ler(
      "main",
      pedido("faz A", 0),
      chamada("t1", { porcento: 40 }, 1),
      resposta("t1", 2),
      fala(3),
    );
    const estado = () => [fold.items[0].status, fold.items[0].declarado?.porcento];
    expect(estado()).toEqual(["done", 40]);
    // Só a nota: não diz nada do pedido, que continua respondido.
    pushLine(fold, chamada("t2", { notas: [{ agente: "Yaw", nota: 9 }] }, 4));
    pushLine(fold, resposta("t2", 5));
    expect(estado()).toEqual(["done", 40]);
    pushLine(fold, chamada("t3", { porcento: 80 }, 6));
    pushLine(fold, resposta("t3", 7));
    expect(estado()).toEqual(["running", 80]);
    pushLine(fold, fala(8));
    expect(estado()).toEqual(["done", 80]);
  });
});
