import { describe, expect, it } from "vitest";
import type { ItemStatus } from "./fold";
import { type LastRequest, requestRowWord } from "./header";
import { requestReading } from "./requestReading";

const STATUSES: Record<ItemStatus, true> = {
  running: true,
  done: true,
  error: true,
  interrupted: true,
  stale: true,
};
const BOOL = [false, true];

const request = (o: Partial<LastRequest>): LastRequest => ({
  id: "main:0",
  title: "um pedido",
  state: "",
  phase: "",
  status: "done",
  ...o,
});

const read = (o: Partial<LastRequest>) =>
  requestReading({ request: request(o), nowMs: 60_000 });

describe("uma leitura só para status, palavra, % e estimativa", () => {
  it("100%, fase pronta, estimativa pronta e entregue são sempre os quatro ou nenhum", () => {
    let whole = 0;
    for (const status of Object.keys(STATUSES) as ItemStatus[])
      for (const bgPending of BOOL)
        for (const unanswered of BOOL)
          for (const validacao of BOOL)
            for (const entrega of BOOL)
              for (const teste of BOOL) {
                const r = read({
                  status,
                  ...(bgPending ? { bgPending } : {}),
                  ...(unanswered ? { unanswered } : {}),
                  gates: { validacao, entrega, teste },
                });
                const all = [
                  r.percent === 100,
                  r.phase === "pronta",
                  r.estimate === "pronta",
                  r.delivered,
                ];
                expect(new Set(all).size).toBe(1);
                if (r.delivered) whole++;
              }
    // Replied, answered, three gates closed; with or without a child out.
    expect(whole).toBe(2);
  });

  it("com um portão aberto, palavra e estimativa nomeiam o mesmo", () => {
    const r = read({
      gates: { validacao: true, entrega: true, teste: false },
    });
    expect(r.word).toBe("respondido · falta testar");
    expect(r.estimate).toBe("falta testar");
    expect(r.openGate).toBe("teste");
    expect(r.percent).toBeNull();
  });

  it("a linha de Requisições diz a palavra do cabeçalho; respondido cala os portões", () => {
    for (const status of Object.keys(STATUSES) as ItemStatus[])
      for (const bgPending of [undefined, true] as const)
        for (const unanswered of [undefined, true] as const) {
          const row = requestRowWord({ status, bgPending, unanswered });
          const { word, openGate } = read({ status, bgPending, unanswered });
          expect(row).toBe(
            word?.startsWith("respondido · falta") ? "respondido" : word,
          );
          // Only a replied request has a gate to close.
          expect(openGate !== null).toBe(status === "done" && !unanswered);
        }
  });

  it("sem pedido nada se afirma", () => {
    expect(
      requestReading({ request: null, nowMs: 0 }),
    ).toEqual({
      phase: null,
      word: null,
      bar: "none",
      percent: null,
      estimate: undefined,
      openGate: null,
      delivered: false,
    });
  });
});
