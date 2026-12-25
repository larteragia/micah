import { describe, expect, it } from "vitest";
import type { ItemStatus } from "./fold";
import { PORCENTO_TETO } from "./declaracao";
import {
  entregaDaAI,
  estimateLabel,
  GATES_CLOSED,
  remainingText,
  requestProgress,
} from "./progress";

const T0 = Date.UTC(2026, 11, 23, 13, 0, 0); // 10:00 in São Paulo
const MIN = 60_000;
const ALL: ItemStatus[] = ["running", "done", "error", "interrupted", "stale"];
const ABERTOS = { validacao: false, entrega: false, teste: false };

describe("requestProgress: what was declared, and nothing of the clock", () => {
  it("no request: nothing to show", () => {
    expect(requestProgress({ status: null })).toEqual({
      state: "none",
      percent: null,
    });
  });

  it("without a declaration there is no number, whatever the state", () => {
    for (const status of ALL)
      expect(requestProgress({ status }), status).toEqual({
        state: "undeclared",
        percent: null,
      });
  });

  it("the declared percent moves while it runs and holds once it stops", () => {
    for (const status of ALL)
      expect(
        requestProgress({ status, declarado: { porcento: 40, atMs: T0 } }),
        status,
      ).toEqual({ state: status === "running" ? "running" : "held", percent: 40 });
  });

  it("the three gates over a reply are the only way to 100", () => {
    const declarado = { porcento: 99, atMs: T0 };
    expect(requestProgress({ status: "done", gates: GATES_CLOSED })).toEqual({
      state: "done",
      percent: 100,
    });
    for (const gates of [
      undefined,
      { ...GATES_CLOSED, validacao: false },
      { ...GATES_CLOSED, entrega: false },
      { ...GATES_CLOSED, teste: false },
    ])
      expect(requestProgress({ status: "done", gates, declarado }).percent).toBe(99);
    for (const args of [
      { status: "running" },
      { status: "error" },
      { status: "interrupted" },
      { status: "stale" },
      { status: "done", unanswered: true },
    ] as const)
      expect(
        requestProgress({ ...args, gates: GATES_CLOSED, declarado }).percent,
      ).toBe(99);
  });
});

describe("entregaDaAI: the ONE rule of the delivery (card 5, H3)", () => {
  const entrega = (over: {
    status?: ItemStatus | null;
    semResposta?: boolean;
    segundoPlano?: boolean;
    porcento?: number;
    gates?: typeof GATES_CLOSED | typeof ABERTOS | null;
    testeEm?: number | null;
    fimTurnoMs?: number | null;
  }) =>
    entregaDaAI({
      status: over.status === undefined ? "done" : over.status,
      semResposta: over.semResposta,
      segundoPlano: over.segundoPlano,
      porcento: over.porcento,
      gates: over.gates ?? null,
      testeEm: over.testeEm ?? null,
      fimTurnoMs: over.fimTurnoMs ?? null,
    });

  it("the AI's own ceiling declared and answered is a delivery, without any gate", () => {
    expect(PORCENTO_TETO).toBe(99);
    expect(
      entrega({ porcento: 99, fimTurnoMs: T0, gates: ABERTOS }),
    ).toEqual({
      motivo: "a AI entregou: falta você validar",
      entregueEm: T0,
    });
  });

  it("below the ceiling, or without a declaration, only the person's gates deliver", () => {
    expect(entrega({ porcento: 80, fimTurnoMs: T0, gates: ABERTOS })).toBeNull();
    expect(entrega({ fimTurnoMs: T0, gates: ABERTOS })).toBeNull();
    // With the three closed the delivery stands whatever the AI said: the
    // clicks are the law of the 100.
    expect(entrega({ porcento: 80, gates: GATES_CLOSED, testeEm: T0 })).toEqual({
      motivo: "pronta: os três portões fechados",
      entregueEm: T0,
    });
    expect(entrega({ gates: GATES_CLOSED, testeEm: T0 })).toEqual({
      motivo: "pronta: os três portões fechados",
      entregueEm: T0,
    });
    // The ceiling with the three closed names the pronta, not the wait.
    expect(entrega({ porcento: 99, gates: GATES_CLOSED, testeEm: T0 })?.motivo).toBe(
      "pronta: os três portões fechados",
    );
  });

  it("only a done request delivers, and a closed window never does", () => {
    for (const status of ["running", "error", "interrupted", "stale"] as const)
      expect(entrega({ status, porcento: 99, fimTurnoMs: T0 }), status).toBeNull();
    expect(entrega({ status: null, porcento: 99, fimTurnoMs: T0 })).toBeNull();
    expect(
      entrega({ porcento: 99, fimTurnoMs: T0, semResposta: true, gates: GATES_CLOSED }),
    ).toBeNull();
  });

  it("nothing alive in the background box while the tile would say otherwise", () => {
    expect(
      entrega({ porcento: 99, fimTurnoMs: T0, segundoPlano: true, gates: GATES_CLOSED }),
    ).toBeNull();
  });

  it("the instant is the newer of the turn's own end and the teste gate", () => {
    expect(
      entrega({
        porcento: 99,
        fimTurnoMs: T0 + 10 * MIN,
        testeEm: T0,
        gates: ABERTOS,
      })?.entregueEm,
    ).toBe(T0 + 10 * MIN);
    expect(
      entrega({
        gates: GATES_CLOSED,
        fimTurnoMs: T0,
        testeEm: T0 + 10 * MIN,
      })?.entregueEm,
    ).toBe(T0 + 10 * MIN);
    // No instant ever stamped: no delivery.
    expect(entrega({ porcento: 99, gates: ABERTOS })).toBeNull();
  });
});

describe("remainingText: the whole words, rounded up", () => {
  it("never promises less than the ceiling", () => {
    expect(remainingText(1.2)).toBe("~2s");
    expect(remainingText(59)).toBe("~59s");
    // 59.2 s ceil to 60, and 60 s reads as a minute.
    expect(remainingText(59.2)).toBe("~1 min");
    expect(remainingText(61)).toBe("~2 min");
    expect(remainingText(3600)).toBe("~1 h");
    expect(remainingText(3601)).toBe("~1 h 1 min");
    expect(remainingText(7200)).toBe("~2 h");
  });
});

describe("estimateLabel", () => {
  const label = (args: Partial<Parameters<typeof estimateLabel>[0]>) =>
    estimateLabel({ status: "running", nowMs: T0, ...args });
  const declarado = { fimMs: T0 + 20 * MIN, atMs: T0 };

  it("nothing declared: sem estimativa, also when only the percent was", () => {
    expect(label({})).toBe("sem estimativa");
    expect(label({ declarado: { porcento: 40, atMs: T0 } })).toBe(
      "sem estimativa",
    );
    for (const status of ["error", "interrupted", "stale"] as const)
      expect(label({ status }), status).toBe("sem estimativa");
    expect(label({ status: "done", unanswered: true })).toBe("sem estimativa");
  });

  it("the declared end stands still, and past it the line says it is late", () => {
    expect(label({ declarado })).toBe("pronta em ~20 min (até 10:20)");
    // The panel's clock is some seconds behind the declaration.
    expect(label({ declarado, nowMs: T0 - 4000 })).toBe(
      "pronta em ~20 min (até 10:20)",
    );
    expect(label({ declarado, nowMs: T0 + 15 * MIN })).toBe(
      "pronta em ~5 min (até 10:20)",
    );
    expect(label({ declarado, nowMs: T0 + 20 * MIN })).toBe(
      "atrasou: era até 10:20",
    );
    expect(label({ declarado, nowMs: T0 + 24 * 60 * MIN })).toBe(
      "atrasou: era até ontem 10:20",
    );
  });

  it("stopped, there is nothing to wait for", () => {
    for (const status of ["error", "interrupted", "stale"] as const)
      expect(label({ status, declarado }), status).toBeUndefined();
    expect(label({ status: null })).toBeUndefined();
  });

  it("replied, it names the gate that is missing; with the three closed, pronta", () => {
    const done = (gates?: typeof GATES_CLOSED) =>
      label({ status: "done", gates, declarado });
    expect(done()).toBe("falta validar");
    expect(done({ ...GATES_CLOSED, entrega: false })).toBe("falta entregar");
    expect(done({ ...GATES_CLOSED, teste: false })).toBe("falta testar");
    expect(done(GATES_CLOSED)).toBe("pronta");
  });
});
