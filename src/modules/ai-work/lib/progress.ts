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
 */
import type { ItemStatus } from "./fold";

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

export type RequestProgress = {
  /** No request at all, one still open (with or without activity), or one that is over. */
  state: "none" | "running" | "done";
  /** What the bar shows, 0 to 100. */
  percent: number;
};

/**
 * Never 100 before the request itself is over: the end is the session's
 * word, not the estimate's. The curve stops at 75, so this only matters if
 * the table ever changes.
 */
const RUNNING_CEILING = 99;

export function requestProgress(args: {
  /** How the last request stands; null with no request at all. */
  status: ItemStatus | null;
  /** When it began: its carimbo, else when the panel first saw it. Null counts as now. */
  startedMs: number | null;
  nowMs: number;
}): RequestProgress {
  if (args.status === null) return { state: "none", percent: 0 };
  const open = args.status === "running" || args.status === "stale";
  if (!open) return { state: "done", percent: 100 };
  const elapsed =
    args.startedMs === null ? 0 : args.nowMs - args.startedMs;
  return {
    state: "running",
    percent: Math.min(RUNNING_CEILING, Math.round(fractionElapsed(elapsed) * 100)),
  };
}

/** How often the bar reads the clock while a request is open. */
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
