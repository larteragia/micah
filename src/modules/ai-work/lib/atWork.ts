/**
 * Whether a session is at work, read the way the panel reads it: the box
 * "Em segundo plano" and the request the turn left open. A tab's icon asks
 * this of the same feed the panel shows, so the glow and the panel never
 * disagree about a session.
 */
import { type Fold, isSettled, type Stage, type WorkItem } from "./fold";

/**
 * How long after the session's last write an open turn still reads as work.
 * Past it, an open turn is the trace of a session that died mid-turn (a
 * reboot, a killed process), not an AI thinking between two calls.
 */
export const REQUEST_FRESH_SECONDS = 600;

/**
 * Something is in "Em segundo plano" now: a call of the session still
 * waiting for its result, or a card (a sub-agent, an executor, a task)
 * still running. The same answer as `splitZones(items, stages).now.length
 * > 0`, without ordering anything.
 */
export function atWork(
  items: readonly WorkItem[],
  stages: readonly Stage[],
): boolean {
  if (stages.some((stage) => stage.status === "running")) return true;
  return items.some(
    (item) =>
      item.agent === undefined &&
      item.kind === "tool" &&
      item.status === "running",
  );
}

/**
 * Whether the session's own turn is open. A fold read from the first byte
 * knows the request and its state. One read from the end of a long
 * transcript may hold no request at all, so what it does hold decides: a
 * turn that closed, an interruption or a failed answer end it; anything
 * else the model still has to answer keeps it open. Nothing read is
 * nothing known.
 */
export function turnOpen(fold: Fold): boolean {
  if (fold.stream !== "main") return false;
  // The carimbo is the trace a line leaves even when it adds no row (a
  // result of a call the fold never saw).
  const read =
    fold.lastLineMs !== null ||
    fold.items.length > 0 ||
    fold.lastStopReason !== undefined ||
    fold.pending.length > 0;
  if (!read) return false;
  if (isSettled(fold) || fold.promptFailed || fold.afterModel === "interrupted")
    return false;
  const open = fold.items.find((item) => item.id === fold.openPrompt);
  if (open !== undefined) return open.status === "running";
  // A request was read and none is open: the turn closed. With no request
  // in what was read, the turn may have begun before it.
  return !fold.items.some((item) => item.kind === "prompt");
}
