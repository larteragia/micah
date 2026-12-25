import { describe, expect, it } from "vitest";
import { LOOP_MINIMO, TRAVADO_SEG, semaforo } from "./semaforo";
import type { TabWork } from "./tabGlow";

/**
 * The one judge of a tab's color (card 5): each cause of the lilás with its
 * own reason, the order lilás > limão > laranja > nothing, and every gate
 * the audit and the host's emendations hung on the branches (A2 to A5, A12,
 * H1, H7).
 */
const AGORA = 1_800_000_000_000;
const MIN = 60_000;
const FECHADOS = { validacao: true, entrega: true, teste: true };
const ABERTOS = { validacao: false, entrega: false, teste: false };

const tab = { kind: "terminal" } as const;

/** As the feed publishes the write facts: the absolute instant of the last
 * write is what the semaforo measures from, and the idle seconds at the
 * publish's clock ride along only as the store's churn key. */
const escrito = (
  seg: number | null,
): { escritoEm: number | null; caladoSeg: number | null } => ({
  escritoEm: seg === null ? null : AGORA - seg * 1000,
  caladoSeg: seg,
});

const cor = (over: {
  signal?: "working" | "attention" | "finished" | null;
  work?: TabWork | null;
  atencao?: { pergunta?: number; permissao?: number } | null;
  gates?: typeof FECHADOS | typeof ABERTOS | null;
  entregueEm?: number | null;
  vistoEm?: number | null;
  respostaEm?: number | null;
  ancoraAusente?: boolean;
  agora?: number;
}) =>
  semaforo({
    tab,
    signal: over.signal ?? null,
    work: over.work ?? null,
    atencao: over.atencao ?? null,
    gates: over.gates ?? null,
    entregueEm: over.entregueEm ?? null,
    vistoEm: over.vistoEm ?? null,
    respostaEm: over.respostaEm,
    ancoraAusente: over.ancoraAusente,
    agora: over.agora ?? AGORA,
  });

const corDe = (over: Parameters<typeof cor>[0]) => cor(over).cor;
const motivoDe = (over: Parameters<typeof cor>[0]) => cor(over).motivo;

/** A quiet session whose last request was answered and closed. */
const pronto = (over: Partial<NonNullable<TabWork["pedido"]>> = {}): TabWork => ({
  state: "quiet",
  sessao: "s",
  pedido: {
    key: "u:k",
    status: "done",
    aberto: false,
    ...escrito(600),
    vida: "morto",
    ...over,
  },
});

describe("each cause of the lilás, with its reason", () => {
  it("the detector's attention is the AI needing the person", () => {
    expect(corDe({ signal: "attention", work: { state: "quiet" } })).toBe(
      "lilas",
    );
    expect(motivoDe({ signal: "attention", work: null })).toBe(
      "precisa de você",
    );
  });

  it("a permission the hook wrote, nothing of the session after it", () => {
    // The hook wrote 40 s ago; the session last wrote a minute ago.
    const at = AGORA - 40_000;
    expect(
      motivoDe({
        work: {
          state: "quiet",
          pedido: { status: "done", aberto: false, ...escrito(60), vida: "vivo" },
        },
        atencao: { permissao: at },
      }),
    ).toBe("espera permissão sua");
  });

  it("a question the hook wrote", () => {
    const at = AGORA - 40_000;
    expect(
      motivoDe({
        work: {
          state: "quiet",
          pedido: { status: "done", aberto: false, ...escrito(60), vida: "vivo" },
        },
        atencao: { pergunta: at },
      }),
    ).toBe("espera resposta sua");
  });

  it("both standing, the newer names the reason", () => {
    const work: TabWork = {
      state: "quiet",
      pedido: { status: "done", aberto: false, ...escrito(60), vida: "vivo" },
    };
    expect(
      motivoDe({
        work,
        atencao: { permissao: AGORA - 60_000, pergunta: AGORA - 40_000 },
      }),
    ).toBe("espera resposta sua");
    expect(
      motivoDe({
        work,
        atencao: { permissao: AGORA - 30_000, pergunta: AGORA - 40_000 },
      }),
    ).toBe("espera permissão sua");
  });

  it("an API error that stopped the work", () => {
    expect(
      motivoDe({
        work: {
          state: "quiet",
          pedido: { status: "error", aberto: false, ...escrito(120), vida: "vivo" },
        },
      }),
    ).toBe("erro de API parou o trabalho");
  });

  it("a process dead with the turn open, seen die recently", () => {
    expect(
      motivoDe({
        work: {
          state: "open",
          fresh: false,
          pedido: { status: "running", aberto: true, ...escrito(300), vida: "morto" },
        },
      }),
    ).toBe("o processo morreu com o pedido aberto");
  });

  it("a stall: alive and silent past the measured limit", () => {
    expect(
      motivoDe({
        work: {
          state: "open",
          fresh: true,
          pedido: {
            status: "running",
            aberto: true,
            ...escrito(25 * 60),
            vida: "vivo",
          },
        },
      }),
    ).toBe(`sem escrever há ${Math.floor((25 * 60) / 60)} min`);
    expect(TRAVADO_SEG).toBe(1200);
  });

  it("a loop of identical failing calls", () => {
    expect(LOOP_MINIMO).toBe(3);
    expect(
      motivoDe({
        work: {
          state: "open",
          fresh: true,
          pedido: {
            status: "running",
            aberto: true,
            repetidas: 4,
            ...escrito(10),
            vida: "vivo",
          },
        },
      }),
    ).toBe("a mesma chamada falhou 4 vezes seguidas");
  });
});

describe("the order: lilás > limão > laranja > nothing", () => {
  it("working with an unseen delivery keeps the lime", () => {
    expect(
      corDe({
        signal: "working",
        work: { state: "live", pedido: { status: "running", aberto: false } },
        gates: FECHADOS,
        entregueEm: AGORA - MIN,
        vistoEm: null,
      }),
    ).toBe("limao");
    expect(
      corDe({
        work: { state: "open", fresh: true },
        gates: FECHADOS,
        entregueEm: AGORA - MIN,
      }),
    ).toBe("limao");
  });

  it("the lilás of the hook over an agent alive in the background", () => {
    expect(
      corDe({
        work: {
          state: "live",
          pedido: { status: "running", aberto: false, ...escrito(60), vida: "vivo" },
        },
        atencao: { permissao: AGORA - 40_000 },
        entregueEm: AGORA - MIN,
      }),
    ).toBe("lilas");
  });
});

describe("what stays dark, and why", () => {
  it("a reply that still waits for a gate is no orange", () => {
    expect(
      corDe({
        work: pronto(),
        gates: ABERTOS,
        entregueEm: undefined,
      }),
    ).toBeNull();
    // The same with two gates closed: the panel names the missing one.
    expect(
      corDe({
        work: pronto(),
        gates: { validacao: true, entrega: true, teste: false },
      }),
    ).toBeNull();
  });

  it("interrupted is the person stopping, not a problem of the AI", () => {
    expect(
      corDe({ work: pronto({ status: "interrupted" }) }),
    ).toBeNull();
  });

  it("stale says nothing", () => {
    expect(
      corDe({
        work: {
          state: "quiet",
          pedido: { status: "stale", aberto: false, ...escrito(9000) },
        },
      }),
    ).toBeNull();
    expect(
      corDe({ work: { state: "open", fresh: false } }),
    ).toBeNull();
  });

  it("a foreground command with three hours of silence keeps the lime, and no stall", () => {
    const work: TabWork = {
      state: "live",
      pedido: {
        status: "running",
        aberto: true,
        ...escrito(3 * 3600),
        vida: "vivo",
        comandoVivo: true,
      },
    };
    expect(corDe({ signal: "working", work })).toBe("limao");
    expect(corDe({ work })).toBe("limao");
  });

  it("a Monitor the CLI holds is a healthy wait too", () => {
    expect(
      corDe({
        work: {
          state: "open",
          fresh: true,
          pedido: {
            status: "running",
            aberto: true,
            ...escrito(3 * 3600),
            vida: "vivo",
            monitorVivo: true,
          },
        },
      }),
    ).toBe("limao");
  });

  it("an incerto life lights nothing", () => {
    expect(
      corDe({
        work: {
          state: "open",
          fresh: false,
          pedido: {
            status: "running",
            aberto: true,
            ...escrito(TRAVADO_SEG + 100),
            vida: "incerto",
          },
        },
      }),
    ).toBeNull();
  });

  it("two identical failures are not a loop; three are", () => {
    // Open on a turn nobody writes to any more: the lime of work is out, so
    // the run of failures is the only thing left to speak.
    const com = (repetidas: number): TabWork => ({
      state: "open",
      fresh: false,
      pedido: {
        status: "running",
        aberto: true,
        repetidas,
        ...escrito(700),
        vida: "vivo",
      },
    });
    expect(corDe({ work: com(2) })).toBeNull();
    expect(corDe({ work: com(3) })).toBe("lilas");
  });

  it("an editor tab and a private terminal never light, whatever is said", () => {
    for (const kind of ["editor", "preview", "markdown"] as const) {
      expect(
        semaforo({
          tab: { kind },
          signal: "attention",
          work: { state: "live" },
          atencao: { permissao: AGORA },
          gates: FECHADOS,
          entregueEm: AGORA,
          agora: AGORA,
        }).cor,
      ).toBeNull();
    }
    expect(
      semaforo({
        tab: { kind: "terminal", private: true },
        signal: "attention",
        work: { state: "live" },
        atencao: { permissao: AGORA },
        gates: FECHADOS,
        entregueEm: AGORA,
        agora: AGORA,
      }).cor,
    ).toBeNull();
  });

  it("the gates closed with no ciência yet is the orange, with its reason", () => {
    expect(
      cor({
        work: pronto(),
        gates: FECHADOS,
        entregueEm: AGORA - 5 * MIN,
        vistoEm: null,
      }),
    ).toEqual({ cor: "laranja", motivo: "pronta: os três portões fechados" });
    expect(
      corDe({
        work: pronto(),
        gates: FECHADOS,
        entregueEm: AGORA - 5 * MIN,
        vistoEm: null,
      }),
    ).toBe("laranja");
  });

  it("seen before the delivery, or with no stamp of the teste gate, no orange", () => {
    expect(
      corDe({
        work: pronto(),
        gates: FECHADOS,
        entregueEm: AGORA - 5 * MIN,
        vistoEm: AGORA - MIN,
      }),
    ).toBeNull();
    expect(
      corDe({ work: pronto(), gates: FECHADOS, entregueEm: null }),
    ).toBeNull();
    // A closed window with no word over it is never a delivery.
    expect(
      corDe({
        work: pronto({ semResposta: true }),
        gates: FECHADOS,
        entregueEm: AGORA - 5 * MIN,
      }),
    ).toBeNull();
  });
});

describe("the host's emends over the code (H3 to H6)", () => {
  /** A quiet session whose request was answered at `fimTurnoMs`. */
  const entregue = (over: Partial<NonNullable<TabWork["pedido"]>> = {}): TabWork =>
    pronto({ fimTurnoMs: AGORA - 10 * MIN, ...over });

  it("H3: the AI declared its ceiling and answered — the orange of the wait for the gates", () => {
    expect(
      cor({
        work: entregue({ porcento: 99 }),
        gates: ABERTOS,
        entregueEm: null,
        vistoEm: null,
      }),
    ).toEqual({ cor: "laranja", motivo: "a AI entregou: falta você validar" });
  });

  it("H3: below the ceiling, or without a declaration, a reply stays dark", () => {
    // The reply that waits for a gate (Decisão 2): the panel names what is
    // missing, and an orange there would be the defect this card fixes.
    expect(
      corDe({
        work: entregue({ porcento: 80 }),
        gates: ABERTOS,
        entregueEm: null,
      }),
    ).toBeNull();
    expect(
      corDe({
        work: entregue(),
        gates: ABERTOS,
        entregueEm: null,
      }),
    ).toBeNull();
  });

  it("H3: the person's three gates remain the delivery of their own", () => {
    expect(
      cor({
        work: entregue(),
        gates: FECHADOS,
        entregueEm: AGORA - 5 * MIN,
        vistoEm: null,
      }),
    ).toEqual({ cor: "laranja", motivo: "pronta: os três portões fechados" });
  });

  it("H3: a child alive in the background keeps the lime over any orange", () => {
    expect(
      corDe({
        work: {
          state: "live",
          sessao: "s",
          pedido: {
            key: "u:k",
            status: "done",
            aberto: false,
            porcento: 99,
            fimTurnoMs: AGORA - MIN,
            ...escrito(60),
            vida: "vivo",
          },
        },
        gates: FECHADOS,
        entregueEm: AGORA - MIN,
        vistoEm: null,
      }),
    ).toBe("limao");
  });

  it("H3: the instant is the newer of the turn's end and the teste gate", () => {
    // The gate was stamped before the visit, the turn ended after it: the
    // delivery is still unseen.
    expect(
      corDe({
        work: entregue({ fimTurnoMs: AGORA - 2 * MIN }),
        gates: FECHADOS,
        entregueEm: AGORA - 10 * MIN,
        vistoEm: AGORA - 5 * MIN,
      }),
    ).toBe("laranja");
  });

  it("H3: seen after the delivery is no orange, by either path", () => {
    expect(
      corDe({
        work: entregue({ porcento: 99 }),
        gates: ABERTOS,
        entregueEm: null,
        vistoEm: AGORA - 5 * MIN,
      }),
    ).toBeNull();
    expect(
      corDe({
        work: entregue(),
        gates: FECHADOS,
        entregueEm: AGORA - 10 * MIN,
        vistoEm: AGORA - 5 * MIN,
      }),
    ).toBeNull();
  });

  it("H3: a reply of the window closed without a word is no delivery either way", () => {
    expect(
      corDe({
        work: entregue({ porcento: 99, semResposta: true }),
        gates: ABERTOS,
        entregueEm: null,
      }),
    ).toBeNull();
    expect(
      corDe({
        work: entregue({ semResposta: true }),
        gates: FECHADOS,
        entregueEm: AGORA - MIN,
      }),
    ).toBeNull();
  });

  it("H5: a question of a dead process waits for nobody", () => {
    expect(
      corDe({
        work: {
          state: "quiet",
          pedido: {
            status: "running",
            aberto: true,
            perguntaAberta: true,
            ...escrito(3 * 3600),
            vida: "morto",
          },
        },
      }),
    ).toBeNull();
    // And with the process alive it stands, as A2 kept it.
    expect(
      motivoDe({
        work: {
          state: "quiet",
          pedido: {
            status: "running",
            aberto: true,
            perguntaAberta: true,
            ...escrito(3 * 3600),
            vida: "vivo",
          },
        },
      }),
    ).toBe("espera resposta sua");
  });

  it("H6: a stall is not a stall over a child confirmed alive in the background", () => {
    const calado = 25 * 60;
    // The lilás of the stall would outrun the lime of the box ("live"): the
    // child alive is work, not a stall — the tile keeps the lime.
    expect(
      corDe({
        work: {
          state: "live",
          pedido: {
            status: "running",
            aberto: true,
            ...escrito(calado),
            vida: "vivo",
          },
        },
      }),
    ).toBe("limao");
    // Without the child the same silence is the measured stall.
    expect(
      corDe({
        work: {
          state: "open",
          fresh: true,
          pedido: {
            status: "running",
            aberto: true,
            ...escrito(calado),
            vida: "vivo",
          },
        },
      }),
    ).toBe("lilas");
  });
});
describe("the visits, and the waits that outrun them", () => {
  it("visiting does not clear the lilás", () => {
    const at = AGORA - 40_000;
    expect(
      corDe({
        work: {
          state: "quiet",
          pedido: { status: "done", aberto: false, ...escrito(60), vida: "vivo" },
        },
        atencao: { permissao: at },
        vistoEm: AGORA - 1000,
      }),
    ).toBe("lilas");
  });
});

describe("H7: the wait and the silence measured from the instant of the write", () => {
  // The defect this closes: the conversation wrote at T, the hook of the
  // permission stamped T+9 s, and the feed published at T — it only
  // republishes on the minute's turn. A wait measured from the publish's
  // clock judged the permission older than nothing and blinked on and off
  // by itself as the readings arrived late. The work below is the one the
  // feed published at T, read again later by whatever clock arrives.
  const T = AGORA - 60_000;
  const permissao = T + 9_000;
  const calada = (caladoSeg: number): TabWork => ({
    state: "quiet",
    sessao: "s",
    pedido: {
      status: "done",
      aberto: false,
      escritoEm: T,
      caladoSeg,
      vida: "vivo",
    },
  });
  const le = (agora: number, work: TabWork = calada(0)) =>
    cor({ work, atencao: { permissao }, agora });

  it("permission 9 s after the last write, read 8 s later with the publish frozen at the write: lilás", () => {
    expect(le(T + 17_000)).toEqual({
      cor: "lilas",
      motivo: "espera permissão sua",
    });
  });

  it("the same wait re-read at 20, 55, 61 and 115 s stands in all — no blink", () => {
    for (const s of [20, 55, 61, 115]) {
      expect(le(T + s * 1000)).toEqual({
        cor: "lilas",
        motivo: "espera permissão sua",
      });
    }
    // Even the re-reads whose work the feed republished on the minute's
    // turn (a fresh caladoSeg beside the same escritoEm) stand.
    expect(le(T + 61_000, calada(61))).toEqual({
      cor: "lilas",
      motivo: "espera permissão sua",
    });
    expect(le(T + 115_000, calada(115))).toEqual({
      cor: "lilas",
      motivo: "espera permissão sua",
    });
  });

  it("a write newer than the permission puts the wait out", () => {
    const escritaDepois: TabWork = {
      state: "quiet",
      sessao: "s",
      pedido: {
        status: "done",
        aberto: false,
        escritoEm: T + 10_000,
        caladoSeg: 20,
        vida: "vivo",
      },
    };
    expect(le(T + 20_000, escritaDepois).cor).toBeNull();
  });

  it("the silence of the death and of the stall also read the absolute instant", () => {
    // The dead one: fresh a minute after the write (A5's window), stale only
    // past the ten minutes — at any reading's clock.
    const morto: TabWork = {
      state: "open",
      fresh: false,
      pedido: { status: "running", aberto: true, escritoEm: T, vida: "morto" },
    };
    expect(motivoDe({ work: morto, agora: T + 60_000 })).toBe(
      "o processo morreu com o pedido aberto",
    );
    expect(corDe({ work: morto, agora: T + 11 * MIN })).toBeNull();
    // The stall: nothing written past twenty minutes, named at whatever
    // clock the reading arrives.
    const calado: TabWork = {
      state: "open",
      fresh: true,
      pedido: { status: "running", aberto: true, escritoEm: T, vida: "vivo" },
    };
    expect(motivoDe({ work: calado, agora: T + 25 * MIN })).toBe(
      "sem escrever há 25 min",
    );
    expect(corDe({ work: calado, agora: T + 10 * MIN })).toBe("limao");
  });

  it("no instant that can be trusted: nothing is claimed (A12)", () => {
    const semTempo: TabWork = {
      state: "quiet",
      sessao: "s",
      pedido: {
        status: "done",
        aberto: false,
        escritoEm: null,
        caladoSeg: null,
        vida: "vivo",
      },
    };
    expect(le(T + 17_000, semTempo).cor).toBeNull();
  });
});

describe("H8: the wait stands over the flow that holds the outstanding call", () => {
  // The defect: escritoEm is the newest write of EVERYTHING — a sub-agent or
  // an executor writing after the hook's stamp put the wait out, though the
  // permission kept waiting for the main's own call. The feed names the flow
  // that went silent at the stamp (chamadaParadaDesde) and the branch pairs
  // it with the stamp (desde < at): it is that flow who waits.
  const T = AGORA - 60_000;
  const permissao = T + 9_000;
  const trabalho = (
    desde: number | undefined,
    escrito: number,
    over: Partial<NonNullable<TabWork["pedido"]>> = {},
  ): TabWork => ({
    state: "quiet",
    sessao: "s",
    pedido: {
      status: "done",
      aberto: false,
      escritoEm: escrito,
      caladoSeg: Math.max(0, Math.round((AGORA - escrito) / 1000)),
      vida: "vivo",
      ...(desde === undefined ? {} : { chamadaParadaDesde: desde }),
      ...over,
    },
  });
  const le = (work: TabWork) => cor({ work, atencao: { permissao }, agora: AGORA });

  it("an agent wrote after the stamp, but the main's call is the one waiting: lilás", () => {
    expect(le(trabalho(T, T + 20_000))).toEqual({
      cor: "lilas",
      motivo: "espera permissão sua",
    });
  });

  it("no flow silent since the stamp: the wait is out", () => {
    // The flow holding the call wrote after the stamp itself: nobody waits.
    expect(le(trabalho(T + 30_000, T + 20_000)).cor).toBeNull();
    // And with no flow to name, (1) alone decides: someone wrote after.
    expect(le(trabalho(undefined, T + 20_000)).cor).toBeNull();
  });

  it("nothing written after the stamp still stands on its own (1)", () => {
    expect(le(trabalho(undefined, T))).toEqual({
      cor: "lilas",
      motivo: "espera permissão sua",
    });
  });

  it("the question stands the same way, and names itself", () => {
    const work = trabalho(T, T + 20_000);
    expect(
      cor({
        work,
        atencao: { pergunta: permissao },
        agora: AGORA,
      }).motivo,
    ).toBe("espera resposta sua");
  });

  it("A3 unchanged: a foreground command granted keeps the branch dark", () => {
    expect(
      le(trabalho(T, T + 20_000, { comandoVivo: true })).cor,
    ).toBeNull();
  });

  it("an instant of the flow ahead of the clock is none (A12)", () => {
    // desde behind the stamp by a clock that disagrees says nothing: the
    // branch falls back to (1), and someone wrote after the stamp.
    expect(le(trabalho(AGORA + 10 * MIN, T + 20_000)).cor).toBeNull();
  });
});

describe("H10: the answer typed in the tab's own terminal ends the hook's wait", () => {
  // The defect (AX1): a permission granted for a slow tool that writes
  // nothing (a WebFetch, an MCP call) kept the lilás up for the tool's
  // whole life — comandoVivo only covers a command with a child process.
  // When the person answered in the tab's terminal, the wait was over;
  // the capture (respostaPessoa) keeps that instant in memory only.
  const T = AGORA - 60_000;
  const permissao = T + 9_000;
  const calada = (
    over: Partial<NonNullable<TabWork["pedido"]>> = {},
  ): TabWork => ({
    state: "quiet",
    sessao: "s",
    pedido: {
      status: "done",
      aberto: false,
      escritoEm: T,
      caladoSeg: 60,
      vida: "vivo",
      ...over,
    },
  });
  const le = (
    respostaEm: number | null | undefined,
    work: TabWork = calada(),
  ) => cor({ work, atencao: { permissao }, respostaEm, agora: AGORA });

  it("answered 10 s after the stamp: the wait never stands again", () => {
    expect(le(T + 19_000).cor).toBeNull();
    // The answer also ends the flow's silence (H8): the granted call that
    // waits on nobody is the answer already given.
    expect(le(T + 19_000, calada({ chamadaParadaDesde: T })).cor).toBeNull();
  });

  it("a permission stamped after the answer stands again", () => {
    expect(
      motivoDe({
        work: calada(),
        atencao: { permissao: T + 25_000 },
        respostaEm: T + 19_000,
        agora: AGORA,
      }),
    ).toBe("espera permissão sua");
  });

  it("a wait the person has not answered keeps standing", () => {
    expect(motivoDe({ work: calada(), atencao: { permissao }, agora: AGORA })).toBe(
      "espera permissão sua",
    );
    expect(motivoDe({ work: calada(), respostaEm: null, atencao: { permissao }, agora: AGORA })).toBe(
      "espera permissão sua",
    );
  });
});

describe("H15: the plan waiting for its approval is the person's wait", () => {
  // A dead one keeps the same word as the question's (H5): the silence of
  // three hours leaves nothing for it to answer to, and the fresh-death
  // branch is another cause's to name.
  const comPlano = (
    over: Partial<NonNullable<TabWork["pedido"]>> = {},
  ): TabWork => ({
    state: "open",
    fresh: false,
    pedido: {
      status: "running",
      aberto: true,
      ...escrito(3 * 3600),
      vida: "vivo",
      ...over,
    },
  });

  it("S2: a pending ExitPlanMode of the main stream names itself", () => {
    expect(motivoDe({ work: comPlano({ planoAberto: true }) })).toBe(
      "espera você aprovar o plano",
    );
  });

  it("a dead process waits for nobody (H5), and the plan names itself over the hook's stamp", () => {
    expect(corDe({ work: comPlano({ planoAberto: true, vida: "morto" }) })).toBeNull();
    expect(
      motivoDe({
        work: comPlano({ planoAberto: true }),
        atencao: { permissao: AGORA - 40_000 },
      }),
    ).toBe("espera você aprovar o plano");
  });
});

describe("the gates the audit hung on the branches", () => {
  it("A3: attention standing with a foreground command does not light", () => {
    expect(
      corDe({
        work: {
          state: "quiet",
          pedido: {
            status: "done",
            aberto: false,
            ...escrito(3 * 3600),
            vida: "vivo",
            comandoVivo: true,
          },
        },
        atencao: { permissao: AGORA - 40_000 },
      }),
    ).toBeNull();
  });

  it("A4: a model that spoke after the error takes the lilás away", () => {
    expect(
      corDe({
        work: {
          state: "quiet",
          pedido: {
            status: "error",
            aberto: false,
            ...escrito(120),
            vida: "vivo",
            erroRecuperado: true,
          },
        },
      }),
    ).toBeNull();
  });

  it("A5: an open turn of an old dead session lights nothing; a fresh death does", () => {
    const morto = (seg: number): TabWork => ({
      state: "open",
      fresh: false,
      pedido: { status: "running", aberto: true, ...escrito(seg), vida: "morto" },
    });
    expect(corDe({ work: morto(3 * 3600) })).toBeNull();
    expect(corDe({ work: morto(5 * 60) })).toBe("lilas");
  });

  it("H1: a death this app saw happen stays lit past any limit", () => {
    expect(
      corDe({
        work: {
          state: "open",
          fresh: false,
          pedido: {
            status: "running",
            aberto: true,
            ...escrito(8 * 3600),
            vida: "morto",
            vistoVivo: true,
          },
        },
      }),
    ).toBe("lilas");
  });

  it("A2: the transcript's own question lights, and goes out with its result", () => {
    const com = (perguntaAberta?: true): TabWork => ({
      state: "open",
      fresh: true,
      pedido: {
        status: "running",
        aberto: true,
        perguntaAberta,
        ...escrito(null),
        vida: "vivo",
      },
    });
    expect(motivoDe({ work: com(true) })).toBe("espera resposta sua");
    expect(corDe({ work: com(undefined) })).toBe("limao");
  });

  it("A12: a stamp more than a minute ahead is no wait", () => {
    expect(
      corDe({
        work: {
          state: "quiet",
          pedido: { status: "done", aberto: false, ...escrito(30), vida: "vivo" },
        },
        atencao: { permissao: AGORA + 2 * MIN },
      }),
    ).toBeNull();
  });

  it("A12: a wait a day old is no wait", () => {
    expect(
      corDe({
        work: {
          state: "quiet",
          pedido: { status: "done", aberto: false, ...escrito(30), vida: "vivo" },
        },
        atencao: { permissao: AGORA - 25 * 3600 * 1000 },
      }),
    ).toBeNull();
  });

  it("A12: no trustworthy instant keeps every branch that leans on it dark", () => {
    const at = AGORA - 40_000;
    // The hook's wait leans on it.
    expect(
      corDe({
        work: {
          state: "quiet",
          pedido: {
            status: "done",
            aberto: false,
            escritoEm: null,
            caladoSeg: null,
            vida: "vivo",
          },
        },
        atencao: { permissao: at, pergunta: at },
      }),
    ).toBeNull();
    // So does the fresh death, without the memory of H1.
    expect(
      corDe({
        work: {
          state: "open",
          fresh: false,
          pedido: {
            status: "running",
            aberto: true,
            escritoEm: null,
            caladoSeg: null,
            vida: "morto",
          },
        },
      }),
    ).toBeNull();
    // And the stall.
    expect(
      corDe({
        work: {
          state: "open",
          fresh: false,
          pedido: {
            status: "running",
            aberto: true,
            escritoEm: null,
            caladoSeg: null,
            vida: "vivo",
          },
        },
      }),
    ).toBeNull();
  });
});

describe("the missing anchor, one more cause of the lilás (card 7, X2)", () => {
  it("a missing anchor lights the lilás with its own reason", () => {
    expect(corDe({ ancoraAusente: true })).toBe("lilas");
    expect(motivoDe({ ancoraAusente: true })).toBe(
      "conversa não encontrada em lugar nenhum",
    );
  });

  it("the anchor's lilás beats the limão of work", () => {
    expect(corDe({ work: { state: "live" }, ancoraAusente: true })).toBe(
      "lilas",
    );
  });

  it("a visit does not put it out: lilás only leaves when the cause leaves", () => {
    expect(
      corDe({ ancoraAusente: true, vistoEm: AGORA - MIN }),
    ).toBe("lilas");
  });

  it("no anchor missing, no color from this branch", () => {
    expect(corDe({ work: { state: "live" }, ancoraAusente: false })).toBe(
      "limao",
    );
    expect(corDe({})).toBeNull();
  });
});
