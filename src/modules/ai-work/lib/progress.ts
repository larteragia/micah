/**
 * How far along the last request is: what the AI of the tab declared, and
 * nothing the panel made up. Until 23/12 the percent and the estimate came
 * out of a curve over the time gone by, and said 75% beside "sem atividade"
 * and "pronta em ~2 h" beside "respondido" (owner's order: no number comes
 * from the clock). Without a declaration there is no number and no bar, and
 * the estimate reads "sem estimativa".
 *
 * The 100% is the delivery's, and only of the whole delivery (owner, 22/12:
 * "O 100% só se dá quando a requisição é 100% cumprida, validada, testada e
 * entregue"): the three gates, closed by the person. Whatever the AI says
 * stops at 99, and a request that stops holds the percent it had.
 */
import { formatClock } from "./clock";
import { PORCENTO_TETO, type Declarado } from "./declaracao";
import type { ItemStatus } from "./fold";

export type RequestProgressState =
  /** No request at all. */
  | "none"
  /** A request nobody declared anything of. */
  | "undeclared"
  /** Still open and at work. */
  | "running"
  /** Stopped, or answered with a gate open: the percent holds. */
  | "held"
  /** Delivered: the three gates closed, the only way to 100. */
  | "done";

/** The three gates of the house law: validation, delivery, test. */
export type RequestGates = {
  validacao: boolean;
  entrega: boolean;
  teste: boolean;
};

/** All gates closed; the only reading the 100% answers to. */
export const GATES_CLOSED: RequestGates = {
  validacao: true,
  entrega: true,
  teste: true,
};

/** All gates open: what an unmarked request reads as, so no 100 is ever false. */
export const GATES_OPEN: RequestGates = {
  validacao: false,
  entrega: false,
  teste: false,
};

export type RequestProgress = {
  state: RequestProgressState;
  /** What the bar shows, 0 to 100; null when nobody said. */
  percent: number | null;
};

type Standing = {
  /** How the last request stands; null with no request at all. */
  status: ItemStatus | null;
  /** The request's window closed with no reply over it: never a delivery. */
  unanswered?: boolean;
  /** The house's three gates; absent reads all open. */
  gates?: RequestGates;
  declarado?: Declarado;
};

export function requestProgress({
  status,
  unanswered,
  gates = GATES_OPEN,
  declarado,
}: Standing): RequestProgress {
  if (status === null) return { state: "none", percent: null };
  if (
    status === "done" &&
    unanswered !== true &&
    gates.validacao &&
    gates.entrega &&
    gates.teste
  )
    return { state: "done", percent: 100 };
  const percent = declarado?.porcento;
  if (percent === undefined) return { state: "undeclared", percent: null };
  return { state: status === "running" ? "running" : "held", percent };
}

/** The delivery the tile names, and the instant the visit reads. */
export type EntregaDaAI = {
  motivo: string;
  /** The instant of the delivery, in ms of the machine's one clock. */
  entregueEm: number;
};

/**
 * THE one rule of the delivery (H3): the last request answered, with
 * nothing alive in "Em segundo plano", and either the AI declared its own
 * ceiling (99 — declarar never says more) or the person closed the three
 * gates. The instant of the delivery is the newer of the turn's own end
 * and the `teste` gate's stamp. The tile's orange AND the ciência (the
 * visit) both answer to this alone — one rule, one place, two readers.
 */
export function entregaDaAI(args: {
  /** The last request's state; anything not done is not a delivery. */
  status: ItemStatus | null;
  /** The window closed with no word of the host over it: never a delivery. */
  semResposta?: boolean;
  /** Something confirmed alive in the background box (`work.state === "live"`). */
  segundoPlano?: boolean;
  /** What the AI declared of the request, 0 to 99. */
  porcento?: number;
  /** The person's three gates; absent reads all open. */
  gates?: RequestGates | null;
  /** The `teste` gate's stamp. */
  testeEm?: number | null;
  /** The turn's own end (the fold's newest spoken carimbo). */
  fimTurnoMs?: number | null;
}): EntregaDaAI | null {
  if (args.status !== "done") return null;
  if (args.semResposta === true || args.segundoPlano === true) return null;
  const fechados =
    args.gates?.validacao === true &&
    args.gates?.entrega === true &&
    args.gates?.teste === true;
  if (args.porcento !== PORCENTO_TETO && !fechados) return null;
  const entregueEm = Math.max(args.testeEm ?? 0, args.fimTurnoMs ?? 0);
  // No instant, no delivery: nothing was ever stamped for it.
  if (entregueEm <= 0) return null;
  return {
    motivo: fechados
      ? "pronta: os três portões fechados"
      : "a AI entregou: falta você validar",
    entregueEm,
  };
}

/** The whole words of the remaining time, rounded up: never promises less. */
export function remainingText(seconds: number): string {
  const whole = Math.ceil(seconds);
  if (whole < 60) return `~${whole}s`;
  const minutes = Math.ceil(whole / 60);
  if (minutes < 60) return `~${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes - hours * 60;
  return rest === 0 ? `~${hours} h` : `~${hours} h ${rest} min`;
}

/** The word "pronta" says the request was delivered — the 100%'s own. */
const DELIVERED = "pronta";
export const NO_ESTIMATE = "sem estimativa";

/**
 * The line under the bar: while it runs, the end the AI declared, with its
 * hour, and once that hour passed, that it is late; replied, the gate that is
 * missing; delivered, "pronta"; stopped, nothing more to wait for.
 */
export function estimateLabel({
  status,
  unanswered,
  gates = GATES_OPEN,
  declarado,
  nowMs,
}: Standing & { nowMs: number }): string | undefined {
  if (status === null) return undefined;
  if (status === "done" && unanswered !== true) {
    // O que falta é o que a linha escreve (owner, 23/12): nomear o portão,
    // nunca fingir que o passo seguinte já foi dado.
    if (!gates.validacao) return "falta validar";
    if (!gates.entrega) return "falta entregar";
    return gates.teste ? DELIVERED : "falta testar";
  }
  if (status !== "running")
    return declarado === undefined ? NO_ESTIMATE : undefined;
  const fim = declarado?.fimMs;
  if (fim === undefined) return NO_ESTIMATE;
  // The panel's clock moves every few seconds and may be behind the line.
  const now = Math.max(nowMs, declarado?.atMs ?? 0);
  const hora = formatClock(fim, now).slice(0, -3);
  return fim > now
    ? `pronta em ${remainingText((fim - now) / 1000)} (até ${hora})`
    : `atrasou: era até ${hora}`;
}
