import { describe, expect, it } from "vitest";
import {
  formatClock,
  idleHours,
  partsAtUtc3,
  SAO_PAULO_TZ,
  ageText,
  runningFor,
} from "./clock";

/** 02:22:02Z is 23:22:02 of the day before in São Paulo: the last carimbo of the agent that was stopped. */
const TS = Date.UTC(2026, 11, 9, 2, 22, 2);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe("formatClock", () => {
  it("today: only the time", () => {
    // 02:59Z is still 23:59 of the same day in São Paulo.
    expect(formatClock(TS, Date.UTC(2026, 11, 9, 2, 59, 0))).toBe("23:22:02");
    expect(formatClock(TS, TS)).toBe("23:22:02");
  });

  it("yesterday: ontem and the time", () => {
    // 13:00Z on the 9th is 10:00 in São Paulo: the carimbo is from yesterday.
    expect(formatClock(TS, Date.UTC(2026, 11, 9, 13, 0, 0))).toBe(
      "ontem 23:22:02",
    );
  });

  it("before yesterday: day, month and the time", () => {
    expect(formatClock(TS, Date.UTC(2026, 11, 11, 15, 0, 0))).toBe(
      "08/12 23:22:02",
    );
    // Two midnights later in São Paulo, so no longer "ontem".
    expect(formatClock(TS, Date.UTC(2026, 11, 11, 2, 59, 59))).toBe(
      "08/12 23:22:02",
    );
    // 12:00Z is 09:00 in São Paulo, a year earlier.
    expect(
      formatClock(Date.UTC(2025, 0, 5, 12, 0, 0), Date.UTC(2026, 11, 9, 15)),
    ).toBe("05/01 09:00:00");
  });

  it("midnight is São Paulo's, 03:00Z, not UTC's", () => {
    expect(formatClock(TS, Date.UTC(2026, 11, 9, 2, 59, 59, 999))).toBe(
      "23:22:02",
    );
    expect(formatClock(TS, Date.UTC(2026, 11, 9, 3, 0, 0))).toBe(
      "ontem 23:22:02",
    );
    // Midnight itself in São Paulo is 00:00:00, never 24:00:00.
    const midnight = Date.UTC(2026, 11, 9, 3, 0, 0);
    expect(formatClock(midnight, midnight)).toBe("00:00:00");
    // 23:59:59 of the same day in São Paulo is still today.
    expect(formatClock(midnight, Date.UTC(2026, 11, 10, 2, 59, 59))).toBe(
      "00:00:00",
    );
    // One second past São Paulo's midnight it is yesterday.
    expect(formatClock(midnight, Date.UTC(2026, 11, 10, 3, 0, 1))).toBe(
      "ontem 00:00:00",
    );
    expect(formatClock(midnight, Date.UTC(2026, 11, 11, 3, 0, 0))).toBe(
      "09/12 00:00:00",
    );
  });

  it("a carimbo that is not one gives nothing", () => {
    const now = Date.UTC(2026, 11, 9, 13);
    expect(formatClock(Number.NaN, now)).toBe("");
    expect(formatClock(null, now)).toBe("");
    expect(formatClock(undefined, now)).toBe("");
    expect(formatClock(Number.POSITIVE_INFINITY, now)).toBe("");
  });

  it("without a usable now the day is never said to be today", () => {
    expect(formatClock(TS, Number.NaN)).toBe("08/12 23:22:02");
    expect(formatClock(TS, Number.NEGATIVE_INFINITY)).toBe("08/12 23:22:02");
  });

  it("gives the same whatever zone the machine is in", () => {
    const saved = process.env.TZ;
    const now = Date.UTC(2026, 11, 9, 13, 0, 0);
    const zones = [
      "UTC",
      "America/Sao_Paulo",
      "Asia/Tokyo",
      "Asia/Kolkata",
      "Pacific/Kiritimati",
      "America/Los_Angeles",
    ];
    try {
      const out = new Set<string>();
      for (const tz of zones) {
        process.env.TZ = tz;
        out.add(
          [
            formatClock(TS, now),
            formatClock(TS, TS),
            formatClock(TS, Date.UTC(2026, 11, 11, 15)),
            formatClock(Number.NaN, now),
          ].join("|"),
        );
      }
      expect([...out]).toEqual(["ontem 23:22:02|23:22:02|08/12 23:22:02|"]);
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
  });
});

describe("the fallback where Intl has no zones", () => {
  const two = (n: number) => String(n).padStart(2, "0");
  const timeOf = (parts: ReturnType<typeof partsAtUtc3>) =>
    `${two(parts.hour)}:${two(parts.minute)}:${two(parts.second)}`;

  it("reads a clock held at UTC-3", () => {
    expect(SAO_PAULO_TZ).toBe("America/Sao_Paulo");
    expect(partsAtUtc3(TS)).toEqual({
      year: 2026,
      month: 12,
      day: 8,
      hour: 23,
      minute: 22,
      second: 2,
      // 20795 days since the epoch: the 8th, counted from São Paulo's midnight.
      dayNumber: Math.floor((TS - 3 * HOUR) / DAY),
    });
    // A day is counted in São Paulo: 03:00Z starts it, at 00:00:00.
    const before = partsAtUtc3(Date.UTC(2026, 11, 9, 2, 59, 59));
    const after = partsAtUtc3(Date.UTC(2026, 11, 9, 3, 0, 0));
    expect([before.hour, before.minute, before.second]).toEqual([23, 59, 59]);
    expect([
      after.dayNumber - before.dayNumber,
      after.hour,
      after.minute,
      after.second,
    ]).toEqual([1, 0, 0, 0]);
  });

  it("agrees with the zone on every day of 2026", () => {
    // Read against itself a carimbo is always "today": only the time comes
    // out, which is what the fixed reading gives wherever the zone is honored.
    for (let day = 0; day < 365; day++) {
      for (const hour of [0, 2, 3, 12, 22]) {
        const ms = Date.UTC(2026, 0, 1, 0, 0, 7) + day * DAY + hour * HOUR;
        expect(formatClock(ms, ms), new Date(ms).toISOString()).toBe(
          timeOf(partsAtUtc3(ms)),
        );
      }
    }
  });
});

describe("idleHours", () => {
  it("is whole hours, and never less than one", () => {
    expect(idleHours(61 * 60_000)).toBe(1);
    expect(idleHours(119 * 60_000)).toBe(1);
    expect(idleHours(120 * 60_000)).toBe(2);
    expect(idleHours(5 * HOUR + 59 * 60_000)).toBe(5);
    expect(idleHours(0)).toBe(1);
    expect(idleHours(-HOUR)).toBe(1);
    expect(idleHours(Number.NaN)).toBe(1);
  });
});

describe("idades curtas (faixa e cronometro)", () => {
  it("ageText diz agora, minutos, horas e dias", () => {
    expect(ageText(null)).toBe("");
    expect(ageText(0)).toBe("agora");
    expect(ageText(59_000)).toBe("agora");
    expect(ageText(120_000)).toBe("há 2 min");
    expect(ageText(3 * 3_600_000)).toBe("há 3 h");
    expect(ageText(2 * 24 * 3_600_000)).toBe("há 2 d");
    expect(ageText(-5)).toBe("");
  });
  it("runningFor cronometra sem minuto zero", () => {
    expect(runningFor(30_000)).toBe("agora");
    expect(runningFor(12 * 60_000)).toBe("12 min");
    expect(runningFor(65 * 60_000)).toBe("1 h 05");
  });
});
