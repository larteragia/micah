/**
 * State of the left panel, which has a single surface (AI at Work): whether it
 * is showing and how wide the user last left it. The open flag keeps the key
 * the panel always used, and the width falls back to the one the browser
 * panel used to save, so an upgrade does not change what the user sees.
 */
export const AI_WORK_DEFAULT_WIDTH = 560;
export const AI_WORK_MIN_WIDTH = 320;
export const AI_WORK_MAX_WIDTH = 1600;

const WIDTH_KEY = "micah.aiWork.width.v1";
/** Written by builds that had the browser panel; read only when the key above is empty. */
const LEGACY_WIDTH_KEY = "micah.browser.width.v9";
const OPEN_KEY = "micah.leftPanel.open";

/**
 * Below this the panel group is not a real layout (bootstrap window, minimized
 * window, mid-restore frame), and a width sampled there is garbage: persisted
 * once, it comes back on every launch.
 */
const SANE_GROUP_MIN_WIDTH = 860;

export type PanelStorage = Pick<Storage, "getItem" | "setItem">;

export function clampAiWorkWidth(width: number): number {
  if (!Number.isFinite(width)) return AI_WORK_DEFAULT_WIDTH;
  return Math.min(
    AI_WORK_MAX_WIDTH,
    Math.max(AI_WORK_MIN_WIDTH, Math.round(width)),
  );
}

export function coerceAiWorkWidth(raw: string | null): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(parsed)
    ? clampAiWorkWidth(parsed)
    : AI_WORK_DEFAULT_WIDTH;
}

/** Only the literal "0" closes the panel; anything else (including no value) opens it. */
export function coerceAiWorkOpen(raw: string | null): boolean {
  return raw !== "0";
}

/** Whether a width measured in a group of this size is worth remembering. */
export function widthIsTrustworthy(width: number, groupWidth: number): boolean {
  return (
    width >= AI_WORK_MIN_WIDTH &&
    width <= AI_WORK_MAX_WIDTH &&
    groupWidth >= SANE_GROUP_MIN_WIDTH
  );
}

function readStored(storage: PanelStorage, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(storage: PanelStorage, key: string, value: string): void {
  try {
    storage.setItem(key, value);
  } catch {
    // storage can fail in private mode; the panel still works this session
  }
}

export function readAiWorkOpen(storage: PanelStorage): boolean {
  return coerceAiWorkOpen(readStored(storage, OPEN_KEY));
}

export function writeAiWorkOpen(storage: PanelStorage, open: boolean): void {
  writeStored(storage, OPEN_KEY, open ? "1" : "0");
}

export function readAiWorkWidth(storage: PanelStorage): number {
  const own = readStored(storage, WIDTH_KEY);
  return coerceAiWorkWidth(own ?? readStored(storage, LEGACY_WIDTH_KEY));
}

/** Remembers a width only when it was measured in a believable layout. */
export function writeAiWorkWidth(
  storage: PanelStorage,
  width: number,
  groupWidth: number,
): boolean {
  if (!widthIsTrustworthy(width, groupWidth)) return false;
  writeStored(storage, WIDTH_KEY, String(clampAiWorkWidth(width)));
  return true;
}
