import { describe, expect, it } from "vitest";
import { createFold, pushLine } from "./fold";

const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const ts = (n: number) =>
  new Date(Date.UTC(2026, 11, 19, 12, 0, n)).toISOString();

const pedido = (text: string, n: number) =>
  line({
    type: "user",
    timestamp: ts(n),
    message: { role: "user", content: text },
  });
const resposta = (text: string, n: number) =>
  line({
    type: "assistant",
    timestamp: ts(n),
    message: {
      role: "assistant",
      model: "glm-5.3-flash",
      stop_reason: "end_turn",
      content: [{ type: "text", text }],
    },
  });
const erroApi = (text: string, n: number) =>
  line({
    type: "assistant",
    isApiErrorMessage: true,
    timestamp: ts(n),
    message: {
      role: "assistant",
      content: [{ type: "text", text }],
    },
  });
const interrompido = (n: number) =>
  line({
    type: "user",
    timestamp: ts(n),
    message: {
      role: "user",
      content: "[Request interrupted by user for tool use]",
    },
  });

const statuses = (fold: ReturnType<typeof createFold>) =>
  fold.items.filter((i) => i.kind === "prompt").map((i) => [i.title, i.status]);

describe("o estado honesto de cada pedido (Requisições)", () => {
  it("um pedido em aberto está em andamento e responde quando o turno termina", () => {
    const fold = createFold();
    pushLine(fold, pedido("conserta a aba", 1));
    expect(statuses(fold)).toEqual([["Pedido: conserta a aba", "running"]]);
    pushLine(fold, resposta("pronto", 2));
    expect(statuses(fold)).toEqual([["Pedido: conserta a aba", "done"]]);
  });

  it("erro de API (cota, outage) é falhou, nunca feito", () => {
    const fold = createFold();
    pushLine(fold, pedido("gera o relatório", 1));
    pushLine(fold, erroApi("API Error: credit balance too low", 2));
    expect(statuses(fold)).toEqual([["Pedido: gera o relatório", "error"]]);
    // Um pedido depois do erro não herda a falha.
    pushLine(fold, pedido("tenta de novo", 3));
    pushLine(fold, resposta("ok", 4));
    expect(statuses(fold)).toEqual([
      ["Pedido: gera o relatório", "error"],
      ["Pedido: tenta de novo", "done"],
    ]);
  });

  it("a interrupção marca o pedido, e o pedido seguinte fecha o anterior", () => {
    const fold = createFold();
    pushLine(fold, pedido("faz A", 1));
    pushLine(fold, interrompido(2));
    expect(statuses(fold)).toEqual([["Pedido: faz A", "interrupted"]]);
    pushLine(fold, pedido("faz B", 3));
    expect(statuses(fold)).toEqual([
      ["Pedido: faz A", "interrupted"],
      ["Pedido: faz B", "running"],
    ]);
  });

  it("o erro vence a interrupção no fechamento do pedido", () => {
    const fold = createFold();
    pushLine(fold, pedido("faz A", 1));
    pushLine(fold, interrompido(2));
    pushLine(fold, erroApi("API Error: overloaded", 3));
    pushLine(fold, pedido("faz B", 4));
    expect(statuses(fold)).toEqual([
      ["Pedido: faz A", "error"],
      ["Pedido: faz B", "running"],
    ]);
  });

  it("o pedido do sub-agente fica na forma simples: é o eco da delegação", () => {
    const fold = createFold("agent-00000000aaaa");
    pushLine(fold, pedido("revise o plano", 1));
    pushLine(fold, resposta("feito", 2));
    expect(statuses(fold)).toEqual([["Pedido: revise o plano", "done"]]);
    pushLine(fold, interrompido(3));
    expect(statuses(fold)).toEqual([["Pedido: revise o plano", "done"]]);
  });
});
