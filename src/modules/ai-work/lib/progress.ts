/**
 * How far along the last request is, as a pure function of the clock.
 *
 * How long a request takes cannot be known from outside. Measured on 20/12
 * over the 2440 requests closed by `end_turn` in this machine's transcripts:
 * half a minute in the median, nine minutes at the 90th percentile, and no
 * signal the panel has predicts it (the steps the model took, the length of
 * the request, the durations of the session's earlier requests). What can be
 * said is calibrated: among the requests still running t seconds in, the
 * median of how much of their time had already passed. That curve, read off
 * the transcripts and made monotone, is the table below. It is exact at the
 * start and never claims the end: the request's own state is what says it is
 * over, and the bar follows it to 100%.
 *
 * The shape is the data's. Most requests are short, so the estimate rises
 * fast (half at 9.6 s); the long ones carry nothing that announces how long
 * they will be, so it crawls from there (65% at 8 min, ceiling 74.7%). The
 * two other readings were measured and lie worse: the share of requests
 * already over at t reads 90% for half of the life of a long request, and a
 * hyperbola 95% or more.
 *
 * The 100% is the delivery's, and only the delivery's (owner, 22/12: "O 100%
 * não deve acontecer só porque a AI responde qualquer merda ou renova com seu
 * reinício"): the one objective word the transcript offers that the request
 * was fulfilled, validated, tested and handed over is its own turn ending in
 * `done`. Every other way a request stops — an error, the person stopping it,
 * a session nobody has heard of for over an hour, a renewal by restart —
 * holds the percent where the clock left it and never paints 100. The clock
 * that feeds the bar runs only while the request is `running`, so a request
 * that stops without delivering freezes with the clock (owner's ask of the
 * same day, reaudit F2); held and percent therefore freeze on the same
 * reading, to the same tick.
 *
 * The rest of the ask of 22/12 is the estimate of how long the request still
 * has: the inverse of this very curve. In t seconds with the fraction f of
 * the request's time already passed, the whole reads t/f, so what is left is
 * t·(1−f)/f — the same curve that moves the bar, saying when it ends. Under
 * the first knot the total is a constant 12 s, so the estimate opens there
 * and only then; it is rounded up, never promising less.
 */
import type { ItemStatus } from "./fold";
import { firstOpenGate, GATE_LABEL, type RequestGates } from "./requestGates";

/**
 * The calibrated curve: seconds since the request began, and the fraction of
 * its time the estimate says has passed. Read straight between knots on the
 * logarithm of time, straight from zero under the first, flat over the last.
 */
const CURVE: readonly (readonly [seconds: number, fraction: number])[] = [
  [0.15, 0.0125],
  [1.139, 0.095],
  [2.278, 0.17],
  [3.221, 0.2225],
  [4.555, 0.3],
  [6.442, 0.39],
  [8.354, 0.4625],
  [10.834, 0.535],
  [12.884, 0.5825],
  [15.322, 0.6025],
  [18.221, 0.6325],
  [60.25, 0.6461],
  [490.3, 0.65],
  [583.1, 0.6675],
  [693.4, 0.6875],
  [824.6, 0.715],
  [1089, 0.7173],
  [1512, 0.7425],
  [11296, 0.747],
];

/** The share of the request's time the curve says has passed `elapsedMs` in. Never negative, never over the ceiling. */
export function fractionElapsed(elapsedMs: number): number {
  if (!(elapsedMs > 0)) return 0;
  const seconds = elapsedMs / 1000;
  const first = CURVE[0];
  if (seconds <= first[0]) return (first[1] * seconds) / first[0];
  let under = 0;
  while (under + 2 < CURVE.length && seconds > CURVE[under + 1][0]) under++;
  const [from, atFrom] = CURVE[under];
  const [to, atTo] = CURVE[under + 1];
  if (seconds > to) return atTo;
  const between = Math.log(seconds / from) / Math.log(to / from);
  return atFrom + between * (atTo - atFrom);
}

export type RequestProgressState =
  /** No request at all. */
  | "none"
  /** Still open and at work: the bar moves with the clock. */
  | "running"
  /** Stopped without delivering: the percent holds where the clock left it. */
  | "held"
  /** Delivered: the request's own word, the only way to 100. */
  | "done";

export type RequestProgress = {
  /** No request at all, one at work, one stopped short, or one delivered. */
  state: RequestProgressState;
  /** What the bar shows, 0 to 100. */
  percent: number;
};

/**
 * Never 100 before the request itself is over: the end is the session's
 * word, not the estimate's. The curve stops at 75, so this only matters if
 * the table ever changes.
 */
const RUNNING_CEILING = 99;

/** The percent of the curve at `elapsedMs`, rounded for the bar. */
const curvePercent = (elapsedMs: number): number =>
  Math.min(RUNNING_CEILING, Math.round(fractionElapsed(elapsedMs) * 100));

export function requestProgress(args: {
  /** How the last request stands; null with no request at all. */
  status: ItemStatus | null;
  /** When it began: its carimbo, else when the panel first saw it. Null counts as now. */
  startedMs: number | null;
  nowMs: number;
  /** The owner's gates (card fix-typing-latency-0846): a done request with
   * one open holds under 100 — pronta is the whole set's word. */
  gates?: RequestGates | null;
}): RequestProgress {
  if (args.status === null) return { state: "none", percent: 0 };
  if (args.status === "done") {
    const gate = firstOpenGate(args.gates);
    if (gate === null) return { state: "done", percent: 100 };
    // Respondido, mas o portão segue aberto: trava sob o 100 e espera o
    // humano — nunca o número mente que validou, entregou e testou.
    return { state: "held", percent: 99 };
  }
  const elapsed = args.startedMs === null ? 0 : args.nowMs - args.startedMs;
  const percent = curvePercent(elapsed);
  // The clock behind the bar runs only while the request runs; a status that
  // stops without delivering reads the same `nowMs` from then on, so the
  // percent holds where the clock left it — a stop is not a delivery.
  if (args.status === "running") return { state: "running", percent };
  return { state: "held", percent };
}

/**
 * What is still left of the request, by the inverse of the very curve the
 * bar moves by: t·(1−f)/f. Null while there is no reading yet (at and under
 * the start, a carimbo in the future, a clock that moved) — never a guess.
 */
export function remainingMs(elapsedMs: number): number | null {
  const fraction = fractionElapsed(elapsedMs);
  if (!(fraction > 0)) return null;
  return (elapsedMs * (1 - fraction)) / fraction;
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

/**
 * The line the header writes where the model's name used to be (owner, 22/12:
 * "uma estimativa de quanto tempo a requisição acima ficará pronta", updating
 * as the request advances): running, "pronta em ~X"; delivered, "pronta";
 * anything else, nothing — a stop is not a delivery, and an empty line writes
 * nothing false. The same reading the bar draws (the same `nowMs`, the same
 * `startedMs`), so number and words never diverge.
 */
export function estimateLabel(args: {
  status: ItemStatus | null;
  startedMs: number | null;
  nowMs: number;
  gates?: RequestGates | null;
}): string | undefined {
  if (args.status === null) return undefined;
  if (args.status === "done") {
    const gate = firstOpenGate(args.gates);
    if (gate === null) return DELIVERED;
    return `falta ${GATE_LABEL[gate]}`;
  }
  if (args.status !== "running") return undefined;
  const elapsed = args.startedMs === null ? 0 : args.nowMs - args.startedMs;
  const rest = remainingMs(elapsed);
  if (rest === null) return undefined;
  return `pronta em ${remainingText(rest / 1000)}`;
}

/** How often the bar reads the clock while a request is running. */
export const PROGRESS_TICK_MS = 250;

type Timers = {
  setInterval: (fn: () => void, ms: number) => number;
  clearInterval: (id: number) => void;
};

/** The bar's clock: one interval, and what stops it. Nothing ticks when it is not started. */
export function startProgressClock(
  tick: () => void,
  timers: Timers = window,
): () => void {
  const id = timers.setInterval(tick, PROGRESS_TICK_MS);
  return () => timers.clearInterval(id);
}
