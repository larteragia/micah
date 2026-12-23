/**
 * When the user last typed, for the global watch to step aside (card
 * fix-typing-latency-0846-2026-12-23): every byte written to a pane marks
 * the moment, and the watch defers its round while the typing is fresh.
 * A number in a module, not a store: nothing on the render path reads it,
 * so marking costs nothing but the assignment.
 */
let lastInputAt = 0;

/** The user typed now: a keystroke, a paste, a submit into a pane. */
export function markInputActivity(now: number = Date.now()): void {
  if (now > lastInputAt) lastInputAt = now;
}

/** Ms since the last input; forever when nothing was typed yet. */
export function inputIdleMs(now: number = Date.now()): number {
  return lastInputAt === 0 ? Number.MAX_SAFE_INTEGER : now - lastInputAt;
}

/** Tests only: forget that anything was typed. */
export function resetInputActivity(): void {
  lastInputAt = 0;
}
