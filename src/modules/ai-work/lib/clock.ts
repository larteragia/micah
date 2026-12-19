/**
 * The panel's clock. Every time it shows is São Paulo's, whatever zone the
 * machine is in, and it says the day whenever the day is not today: a time of
 * yesterday next to one of now reads as wrong without it.
 */

export const SAO_PAULO_TZ = "America/Sao_Paulo";

/** Brasília has stayed on UTC-3 all year since 2019. */
const SAO_PAULO_OFFSET_MS = -3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** 15:00Z is 12:00 in São Paulo on any day of 2026. */
const PROBE_MS = Date.UTC(2026, 11, 9, 15, 0, 0);

type Parts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** Days since the epoch, counted in São Paulo: yesterday is one less. */
  dayNumber: number;
};

const two = (n: number): string => String(n).padStart(2, "0");

function partsWith(fmt: Intl.DateTimeFormat, ms: number): Parts {
  const get = {} as Record<string, number>;
  for (const part of fmt.formatToParts(ms))
    if (part.type !== "literal") get[part.type] = Number(part.value);
  return {
    year: get.year,
    month: get.month,
    day: get.day,
    hour: get.hour,
    minute: get.minute,
    second: get.second,
    dayNumber: Math.floor(Date.UTC(get.year, get.month - 1, get.day) / DAY_MS),
  };
}

/** The same reading off a clock held at UTC-3, for where `Intl` has no zones. */
export function partsAtUtc3(ms: number): Parts {
  const local = ms + SAO_PAULO_OFFSET_MS;
  const date = new Date(local);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    second: date.getUTCSeconds(),
    dayNumber: Math.floor(local / DAY_MS),
  };
}

function detect(): (ms: number) => Parts {
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: SAO_PAULO_TZ,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    // An engine that ignores `timeZone` answers in the machine's zone.
    if (partsWith(fmt, PROBE_MS).hour === 12) return (ms) => partsWith(fmt, ms);
  } catch {
    // No `Intl` to use: the fixed offset below.
  }
  return partsAtUtc3;
}

const saoPauloParts: (ms: number) => Parts = detect();

/**
 * `HH:MM:SS` today, `ontem HH:MM:SS` yesterday, `dd/mm HH:MM:SS` before
 * that, with today and yesterday counted in São Paulo. Empty for a carimbo
 * that is not one.
 */
export function formatClock(
  tsMs: number | null | undefined,
  nowMs: number,
): string {
  if (tsMs === null || tsMs === undefined || !Number.isFinite(tsMs)) return "";
  const at = saoPauloParts(tsMs);
  const time = `${two(at.hour)}:${two(at.minute)}:${two(at.second)}`;
  // Without a usable now, the day is never said to be today: the fullest form.
  if (!Number.isFinite(nowMs)) return `${two(at.day)}/${two(at.month)} ${time}`;
  const dayNumber = saoPauloParts(nowMs).dayNumber;
  if (dayNumber === at.dayNumber) return time;
  if (dayNumber - at.dayNumber === 1) return `ontem ${time}`;
  return `${two(at.day)}/${two(at.month)} ${time}`;
}

/** Whole hours of an age, at least 1: the N of "sem atividade há N h". */
export function idleHours(ageMs: number): number {
  if (!(ageMs > 0)) return 1;
  return Math.max(1, Math.floor(ageMs / 3_600_000));
}

/**
 * A short age, said the way the panel speaks: "agora", "há 2 min", "há 3 h",
 * "há 2 d". Unknown (nothing was ever heard) is empty.
 */
export function ageText(ageMs: number | null | undefined): string {
  if (
    ageMs === null ||
    ageMs === undefined ||
    !Number.isFinite(ageMs) ||
    ageMs < 0
  )
    return "";
  if (ageMs < 60_000) return "agora";
  const minutes = Math.floor(ageMs / 60_000);
  if (minutes < 60) return `há ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `há ${hours} h`;
  return `há ${Math.floor(hours / 24)} d`;
}

/**
 * A running timer, said briefly: "12 min", "1 h 05", never "0 min" for
 * something that just started ("agora" until the first minute closes).
 */
export function runningFor(ageMs: number | null | undefined): string {
  if (
    ageMs === null ||
    ageMs === undefined ||
    !Number.isFinite(ageMs) ||
    ageMs < 0
  )
    return "";
  if (ageMs < 60_000) return "agora";
  const minutes = Math.floor(ageMs / 60_000);
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return `${minutes} min`;
  return `${hours} h ${two(minutes % 60)}`;
}
