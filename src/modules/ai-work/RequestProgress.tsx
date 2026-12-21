/**
 * The estimate of the last request, drawn the way the owner asked (20/12
 * 11:2x: "uma barra laranja de 2px de altura que corre na horizontal da
 * esquerda pra direita com a estimativa de 0 a 100% o tempo para finalizar a
 * última task"). What the bar shows is decided in lib/progress.ts; this only
 * reads the clock and draws the width.
 *
 * The clock is the bar's own and runs only while the request is open: a
 * request that is over, or none at all, has nothing to tick for. The parent
 * mounts one bar per request (by `key`), so the next request starts from 0
 * with no animation back from the previous one's end. The moment the bar
 * first saw the request is kept as its start for a session whose carimbos
 * cannot time one (the Cavalo mirror): the bar then counts from there, which
 * is never more than the truth.
 */
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import type { LastRequest } from "./lib/header";
import type { Palette } from "./lib/palette";
import { requestProgress, startProgressClock } from "./lib/progress";

/** How the open request reads, for whoever cannot see the bar. */
const CLOSED = "requisição encerrada";

export function RequestProgress({
  request,
  palette,
  clock = Date.now,
}: {
  request: LastRequest | null;
  palette: Palette;
  /** The time now, in epoch milliseconds; the system's unless a test holds it. */
  clock?: () => number;
}) {
  const open =
    request !== null &&
    (request.status === "running" || request.status === "stale");
  const [seenAt] = useState(() => clock());
  const [now, setNow] = useState(seenAt);
  useEffect(() => {
    if (!open) return;
    return startProgressClock(() => setNow(clock()));
  }, [open, clock]);
  const timed = request !== null && request.timed && request.startedMs !== null;
  const progress = requestProgress({
    status: request?.status ?? null,
    startedMs: timed ? request.startedMs : seenAt,
    nowMs: now,
  });
  const valueText =
    progress.state === "none"
      ? undefined
      : progress.state === "done"
        ? CLOSED
        : `${progress.percent}% do tempo estimado, ${request?.state ?? ""}`;
  return (
    <div
      role="progressbar"
      aria-label="Estimativa do tempo da última requisição"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={
        progress.state === "none" ? undefined : progress.percent
      }
      aria-valuetext={valueText}
      data-ai-work-progress={progress.state}
      data-ai-work-progress-percent={progress.percent}
      className="h-full w-full"
    >
      <div
        data-ai-work-progress-fill="true"
        style={{ width: `${progress.percent}%` }}
        className={cn(
          "h-full transition-[width] duration-[var(--dur-base)] ease-linear",
          palette.accent.bar,
        )}
      />
    </div>
  );
}
