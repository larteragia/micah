import { describe, expect, it } from "vitest";
import type { ItemStatus } from "./fold";
import {
  fractionElapsed,
  PROGRESS_TICK_MS,
  requestProgress,
  startProgressClock,
} from "./progress";

/**
 * The estimate under the bar, as measured on 20/12 over the 2440 requests
 * closed by `end_turn` in this machine's transcripts (the card's P1). What is
 * pinned here is the table that came out of it: changing it is a new
 * measurement, not a fix.
 */

const KNOTS: readonly (readonly [seconds: number, fraction: number])[] = [
  [0.15, 0.0125], [1.139, 0.095], [2.278, 0.17], [3.221, 0.2225], [4.555, 0.3],
  [6.442, 0.39], [8.354, 0.4625], [10.834, 0.535], [12.884, 0.5825],
  [15.322, 0.6025], [18.221, 0.6325], [60.25, 0.6461], [490.3, 0.65],
  [583.1, 0.6675], [693.4, 0.6875], [824.6, 0.715], [1089, 0.7173],
  [1512, 0.7425], [11296, 0.747],
];
const T0 = Date.UTC(2026, 11, 20, 15, 0, 0);
const at = (seconds: number, status: ItemStatus = "running") =>
  requestProgress({ status, startedMs: T0, nowMs: T0 + seconds * 1000 });

/** The first moment the bar reads `percent`. */
const firstMomentOf = (percent: number) => {
  for (let ms = 0; ms < 120_000; ms += 1)
    if (requestProgress({ status: "running", startedMs: T0, nowMs: T0 + ms }).percent === percent) return ms;
  return -1;
};

describe("fractionElapsed: the calibrated curve", () => {
  it("is 0 at the start, before it, and for anything that is not a time", () => {
    expect(fractionElapsed(0)).toBe(0);
    expect(fractionElapsed(-5_000)).toBe(0);
    expect(fractionElapsed(Number.NaN)).toBe(0);
    expect(fractionElapsed(Number.NEGATIVE_INFINITY)).toBe(0);
    // Straight from zero under the first knot.
    expect(fractionElapsed(75)).toBeCloseTo(0.00625, 10);
  });

  it("passes through every knot of the measured table", () => {
    for (const [seconds, fraction] of KNOTS)
      expect(fractionElapsed(seconds * 1000), `${seconds} s`).toBeCloseTo(fraction, 10);
  });

  it("reads the decils where the measurement put them", () => {
    // From the P1 of the card: 10% at 1.2 s, 25% at 3.6 s, 50% at 9.6 s, 60% at
    // 15 s, 65% at 490.3 s, 70% at 750.2 s, and never 75%.
    for (const [percent, seconds] of [
      [10, 1.2], [25, 3.6], [50, 9.6], [60, 15], [65, 490.3], [70, 750.2],
    ] as const) {
      expect(fractionElapsed(seconds * 1000), `${percent}%`).toBeGreaterThanOrEqual(percent / 100 - 0.004);
      expect(fractionElapsed((seconds - 0.1) * 1000), `${percent}% before`).toBeLessThan(percent / 100);
    }
    expect(fractionElapsed(365 * 24 * 3600 * 1000)).toBeLessThan(0.75);
  });

  it("never recedes, whatever the clock does", () => {
    let previous = -1;
    for (let step = 0; step <= 2_000; step++) {
      const ms = step === 0 ? 0 : 0.001 * 100 ** (step / 200);
      const fraction = fractionElapsed(ms);
      expect(fraction).toBeGreaterThanOrEqual(previous);
      expect(fraction).toBeLessThanOrEqual(KNOTS[KNOTS.length - 1][1]);
      previous = fraction;
    }
  });

  it("stays flat over the last knot", () => {
    expect(fractionElapsed(11296_000)).toBeCloseTo(0.747, 10);
    expect(fractionElapsed(11296_000 * 1000)).toBeCloseTo(0.747, 10);
  });
});

describe("requestProgress: what the bar shows", () => {
  it("no request: nothing to show", () => {
    expect(requestProgress({ status: null, startedMs: null, nowMs: T0 })).toEqual({ state: "none", percent: 0 });
  });

  it("0% the moment the request begins", () => {
    expect(at(0)).toEqual({ state: "running", percent: 0 });
    // A carimbo in the future (a clock that moved) is the same as now.
    expect(requestProgress({ status: "running", startedMs: T0 + 3600_000, nowMs: T0 })).toEqual({ state: "running", percent: 0 });
  });

  it("50% where the curve says so, and not one moment before", () => {
    const at50 = firstMomentOf(50);
    expect(at50).toBeGreaterThan(8_000);
    expect(at50).toBeLessThan(11_000);
    expect(requestProgress({ status: "running", startedMs: T0, nowMs: T0 + at50 })).toEqual({ state: "running", percent: 50 });
    expect(requestProgress({ status: "running", startedMs: T0, nowMs: T0 + at50 - 1 }).percent).toBe(49);
  });

  it("a request open for as long as you like never reads 100, and never over the ceiling of the curve: 75", () => {
    // What the curve reads at each of those times, rounded for the bar: 60 s
    // is 64.6% (between the knots 18.221 s and 60.25 s), an hour is 74.4%,
    // and past the last knot (11296 s) it is flat at 74.7% -> 75. The end is
    // the session's word, never the estimate's: 100 only comes with `done`.
    for (const [seconds, percent] of [
      [60, 65],
      [3600, 74],
      [86400, 75],
      [86400 * 365, 75],
    ] as const) {
      expect(at(seconds).percent, `${seconds} s`).toBe(percent);
      expect(at(seconds).percent, `${seconds} s`).toBeLessThanOrEqual(75);
      expect(at(seconds).state).toBe("running");
    }
  });

  it("without activity it is still open: the word changes in the pill, the bar keeps its place", () => {
    expect(requestProgress({ status: "stale", startedMs: T0, nowMs: T0 + 7200_000 })).toEqual({ state: "running", percent: 75 });
    expect(requestProgress({ status: "stale", startedMs: T0, nowMs: T0 + 60_000 })).toEqual({ state: "running", percent: 65 });
  });

  it("over is 100, however it ended", () => {
    for (const status of ["done", "interrupted", "error"] as const)
      expect(at(3, status), status).toEqual({ state: "done", percent: 100 });
    expect(requestProgress({ status: "done", startedMs: null, nowMs: T0 })).toEqual({ state: "done", percent: 100 });
  });

  it("a request whose beginning is unknown counts from now: 0, never a guess", () => {
    expect(requestProgress({ status: "running", startedMs: null, nowMs: T0 })).toEqual({ state: "running", percent: 0 });
    expect(requestProgress({ status: "running", startedMs: Number.NaN, nowMs: T0 })).toEqual({ state: "running", percent: 0 });
    expect(requestProgress({ status: "running", startedMs: T0 - 60_000, nowMs: Number.NaN })).toEqual({ state: "running", percent: 0 });
  });
});

describe("the bar's clock", () => {
  it("is one interval of 250 ms, from the start call to the stop call", () => {
    let ticking: (() => void) | null = null;
    let period = 0;
    let stopped = 0;
    const timers = {
      setInterval: (fn: () => void, ms: number) => {
        ticking = fn;
        period = ms;
        return 7;
      },
      clearInterval: (id: number) => {
        expect(id).toBe(7);
        stopped++;
        ticking = null;
      },
    };
    // Nothing ticks before the start call. (`toBeNull` would narrow `ticking`
    // to `null` for the rest of the block; the comparison reads the same.)
    expect(ticking === null).toBe(true);
    let ticks = 0;
    const stop = startProgressClock(() => ticks++, timers);
    expect(period).toBe(250);
    expect(PROGRESS_TICK_MS).toBe(250);
    // The tick the interval received: TS narrows `ticking` to `null` after the
    // initializer (the assignment happens inside the timers object), so the
    // call goes through an explicit read of what the interval stored.
    const fire = ticking as (() => void) | null;
    fire?.();
    fire?.();
    expect(ticks).toBe(2);
    stop();
    expect(ticking).toBeNull();
    expect(stopped).toBe(1);
  });
});
