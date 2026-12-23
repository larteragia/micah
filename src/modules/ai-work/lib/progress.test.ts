import { describe, expect, it } from "vitest";
import type { ItemStatus } from "./fold";
import type { RequestGates } from "./progress";
import {
  estimateLabel,
  fractionElapsed,
  PROGRESS_TICK_MS,
  remainingMs,
  remainingText,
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
const T0 = Date.UTC(2026, 11, 20, 15, 0, 0);
const at = (
  seconds: number,
  status: ItemStatus = "running",
  extra: {
    gates?: RequestGates;
    bgPending?: boolean;
    unanswered?: boolean;
  } = {},
) =>
  requestProgress({
    status,
    startedMs: T0,
    nowMs: T0 + seconds * 1000,
    ...extra,
  });

/** The first moment the bar reads `percent`. */
const firstMomentOf = (percent: number) => {
  for (let ms = 0; ms < 120_000; ms += 1)
    if (
      requestProgress({ status: "running", startedMs: T0, nowMs: T0 + ms })
        .percent === percent
    )
      return ms;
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
      expect(fractionElapsed(seconds * 1000), `${seconds} s`).toBeCloseTo(
        fraction,
        10,
      );
  });

  it("reads the decils where the measurement put them", () => {
    // From the P1 of the card: 10% at 1.2 s, 25% at 3.6 s, 50% at 9.6 s, 60% at
    // 15 s, 65% at 490.3 s, 70% at 750.2 s, and never 75%.
    for (const [percent, seconds] of [
      [10, 1.2],
      [25, 3.6],
      [50, 9.6],
      [60, 15],
      [65, 490.3],
      [70, 750.2],
    ] as const) {
      expect(
        fractionElapsed(seconds * 1000),
        `${percent}%`,
      ).toBeGreaterThanOrEqual(percent / 100 - 0.004);
      expect(
        fractionElapsed((seconds - 0.1) * 1000),
        `${percent}% before`,
      ).toBeLessThan(percent / 100);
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
    expect(
      requestProgress({ status: null, startedMs: null, nowMs: T0 }),
    ).toEqual({ state: "none", percent: 0 });
  });

  it("0% the moment the request begins", () => {
    expect(at(0)).toEqual({ state: "running", percent: 0 });
    // A carimbo in the future (a clock that moved) is the same as now.
    expect(
      requestProgress({
        status: "running",
        startedMs: T0 + 3600_000,
        nowMs: T0,
      }),
    ).toEqual({ state: "running", percent: 0 });
  });

  it("50% where the curve says so, and not one moment before", () => {
    const at50 = firstMomentOf(50);
    expect(at50).toBeGreaterThan(8_000);
    expect(at50).toBeLessThan(11_000);
    expect(
      requestProgress({ status: "running", startedMs: T0, nowMs: T0 + at50 }),
    ).toEqual({ state: "running", percent: 50 });
    expect(
      requestProgress({
        status: "running",
        startedMs: T0,
        nowMs: T0 + at50 - 1,
      }).percent,
    ).toBe(49);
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

  it("without activity the clock stopped with it: held, the percent where the clock left it, never moving", () => {
    // The clock that feeds the bar runs only while the request runs (the
    // owner's ask of 22/12: a renewal by restart must not keep counting), so
    // `stale` reads a frozen `nowMs`: the percent holds and the state says so.
    expect(
      requestProgress({ status: "stale", startedMs: T0, nowMs: T0 + 7200_000 }),
    ).toEqual({ state: "held", percent: 75 });
    expect(
      requestProgress({ status: "stale", startedMs: T0, nowMs: T0 + 60_000 }),
    ).toEqual({ state: "held", percent: 65 });
    // The same `nowMs` reads the same percent: nothing advances without the clock.
    expect(
      requestProgress({ status: "stale", startedMs: T0, nowMs: T0 + 60_000 }),
    ).toEqual(
      requestProgress({ status: "stale", startedMs: T0, nowMs: T0 + 60_000 }),
    );
  });

  it("delivered is 100 — and it is the only way to 100: the three gates closed, and nothing else", () => {
    // The house's law (owner, 22/12: "O 100% só se dá quando a requisição é
    // 100% cumprida, validada, testada e entregue"): an answered request with
    // a gate open holds the percent, whatever the clock did.
    const closed = { validacao: true, entrega: true, teste: true };
    expect(
      at(3, "done", { gates: closed }),
    ).toEqual({ state: "done", percent: 100 });
    expect(
      requestProgress({
        status: "done",
        startedMs: null,
        nowMs: T0,
        gates: closed,
      }),
    ).toEqual({ state: "done", percent: 100 });
    expect(
      requestProgress({
        status: "done",
        startedMs: T0,
        nowMs: Number.NaN,
        gates: closed,
      }),
    ).toEqual({ state: "done", percent: 100 });
    // Gates default open: a plain reply is none of the 100's business.
    expect(at(3, "done").state).toBe("held");
    expect(at(3, "done").percent).toBeLessThan(100);
    for (const gates of [
      { validacao: false, entrega: true, teste: true },
      { validacao: true, entrega: false, teste: true },
      { validacao: true, entrega: true, teste: false },
    ]) {
      const held = at(3, "done", { gates });
      expect(held.state, JSON.stringify(gates)).toBe("held");
      expect(held.percent, JSON.stringify(gates)).toBeLessThan(100);
    }
    // A stop is not a delivery: error and interrupted hold the percent, and it
    // is the curve's own, never the ceiling and never 100.
    for (const status of ["interrupted", "error", "stale"] as const) {
      const held = at(3, status, { gates: closed });
      expect(held.state, status).toBe("held");
      expect(held.percent, status).toBeLessThan(100);
      expect(held.percent, status).toBeGreaterThan(0);
    }
    for (const seconds of [0, 3, 60, 3600, 86_400, 86_400 * 365]) {
      const held = at(seconds, "error");
      expect(held.percent, `${seconds} s`).toBeLessThanOrEqual(75);
      expect(held.state, `${seconds} s`).toBe("held");
    }
    // A reply while a child is still out keeps the clock running.
    const bg = at(3, "running", { bgPending: true });
    expect(bg.state).toBe("running");
    expect(bg.percent).toBe(at(3, "running").percent);
    // A window closed with no reply is no delivery either.
    expect(at(3, "done", { unanswered: true, gates: closed }).state).toBe(
      "held",
    );
  });

  it("a request whose beginning is unknown counts from now: 0, never a guess", () => {
    expect(
      requestProgress({ status: "running", startedMs: null, nowMs: T0 }),
    ).toEqual({ state: "running", percent: 0 });
    expect(
      requestProgress({ status: "running", startedMs: Number.NaN, nowMs: T0 }),
    ).toEqual({ state: "running", percent: 0 });
    expect(
      requestProgress({
        status: "running",
        startedMs: T0 - 60_000,
        nowMs: Number.NaN,
      }),
    ).toEqual({ state: "running", percent: 0 });
    expect(
      requestProgress({ status: "error", startedMs: null, nowMs: T0 }),
    ).toEqual({ state: "held", percent: 0 });
  });
});

describe("remainingMs: the inverse of the very curve the bar moves by", () => {
  it("reads the whole the curve implies: t·(1−f)/f", () => {
    // At the knot 1.139 s (f = 0.095) the whole is 1.139/0.095 = 11.989 s,
    // so 10.850 s are still missing. Recomputed by hand on the table.
    expect(remainingMs(1.139 * 1000)).toBeCloseTo(10_850.5, -1);
    // At 490.3 s (f = 0.65): whole 754.3 s, left 264.008 s.
    expect(remainingMs(490.3 * 1000)).toBeCloseTo(264.0077 * 1000, -1);
    // At the last knot (f = 0.747): whole 15121.8 s, left 3825.82 s.
    expect(remainingMs(11296 * 1000)).toBeCloseTo(3825.8206 * 1000, -1);
  });

  it("under the first knot the whole is a constant 12 s: the estimate opens there", () => {
    // Straight from zero under 0.15 s: total 0.15/0.0125 = 12 s.
    expect(remainingMs(75)).toBeCloseTo(11_925, 0);
    expect(remainingMs(0)).toBeNull();
  });

  it("no reading where there is no time: null, never a guess, never negative", () => {
    expect(remainingMs(0)).toBeNull();
    expect(remainingMs(-5_000)).toBeNull();
    expect(remainingMs(Number.NaN)).toBeNull();
    expect(remainingMs(Number.NEGATIVE_INFINITY)).toBeNull();
    for (let step = 1; step <= 2_000; step++) {
      const ms = 0.001 * 100 ** (step / 200);
      const rest = remainingMs(ms);
      expect(rest, `${ms} ms`).not.toBeNull();
      expect(rest as number, `${ms} ms`).toBeGreaterThan(0);
    }
  });
});

describe("remainingText: the whole words, rounded up", () => {
  it("never promises less than the ceiling", () => {
    expect(remainingText(1.2)).toBe("~2s");
    expect(remainingText(59)).toBe("~59s");
    // 59.2 s ceil to 60, and 60 s reads as a minute.
    expect(remainingText(59.2)).toBe("~1 min");
    expect(remainingText(60)).toBe("~1 min");
    expect(remainingText(61)).toBe("~2 min");
    expect(remainingText(3599)).toBe("~1 h");
    expect(remainingText(3600)).toBe("~1 h");
    expect(remainingText(3601)).toBe("~1 h 1 min");
    expect(remainingText(7200)).toBe("~2 h");
    expect(remainingText(3825.8)).toBe("~1 h 4 min");
  });
});

describe("estimateLabel: the words where the model's name used to be", () => {
  const label = (
    seconds: number,
    status: ItemStatus = "running",
    extra: {
      gates?: RequestGates;
      bgPending?: boolean;
      unanswered?: boolean;
    } = {},
  ) =>
    estimateLabel({
      status,
      startedMs: T0,
      nowMs: T0 + seconds * 1000,
      ...extra,
    });
  const closed = { validacao: true, entrega: true, teste: true };

  it("running: pronta em ~X, updating with the clock", () => {
    expect(label(0)).toBeUndefined(); // no reading yet: writes nothing
    expect(label(1.139)).toBe("pronta em ~11s");
    expect(label(490.3)).toBe("pronta em ~5 min");
    expect(label(11296)).toBe("pronta em ~1 h 4 min");
    // A child still out is still work: the estimate runs the same.
    expect(label(490.3, "running", { bgPending: true })).toBe(
      "pronta em ~5 min",
    );
  });

  it("delivered with the three gates closed: pronta. An open gate, or no reply, writes nothing false", () => {
    expect(label(3, "done", { gates: closed })).toBe("pronta");
    // A reply alone is none of "pronta"'s business (owner, 22/12): the open
    // gate is what the line names now (owner, 23/12 — o que falta aparece).
    expect(label(3, "done")).toBe("falta validar");
    expect(
      label(3, "done", { gates: { validacao: true, entrega: true, teste: false } }),
    ).toBe("falta testar");
    expect(
      label(3, "done", { gates: { validacao: false, entrega: true, teste: true } }),
    ).toBe("falta validar");
    expect(
      label(3, "done", { gates: { validacao: true, entrega: false, teste: true } }),
    ).toBe("falta entregar");
    expect(label(3, "done", { unanswered: true, gates: closed })).toBeUndefined();
    expect(label(3, "error", { gates: closed })).toBeUndefined();
    expect(label(3600, "interrupted", { gates: closed })).toBeUndefined();
    expect(label(3600, "stale", { gates: closed })).toBeUndefined();
    expect(
      estimateLabel({ status: null, startedMs: null, nowMs: T0 }),
    ).toBeUndefined();
    expect(
      estimateLabel({ status: "running", startedMs: null, nowMs: T0 }),
    ).toBeUndefined();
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
