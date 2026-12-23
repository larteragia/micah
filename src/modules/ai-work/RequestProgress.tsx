/**
 * The estimate of the last request, drawn the way the owner asked. The bar
 * of 20/12 and 21/12 (orange, under the number) is gone: on 22/12 the owner
 * asked for the percent a little higher with, at its side, a lime green bar
 * ("uma barra verde limão pulsante igual ao símbolo dos ícones nas abas")
 * that runs left to right as the percent rises, 2 px tall — the same lime
 * and the same breathing as the glow of the tabs (globals.css). What the bar
 * shows is decided in lib/progress.ts; this only puts it on screen. The
 * number and the bar are one unit, on one line now: the number is the bar's
 * own reading, the bar is the number's length. With no request there is no
 * number to write: the layer stays empty, as it was.
 *
 * This draws and reads; it owns no clock. The tick lives one flight up
 * (HeaderFacts), running only while the request runs, so a request that
 * stops without delivering holds here with the clock. The moment the panel
 * first saw the request is resolved there too (`startedMs`, for a session
 * whose carimbos cannot time one — the Cavalo mirror): the bar then counts
 * from there, which is never more than the truth.
 */
import { cn } from "@/lib/utils";
import type { LastRequest } from "./lib/header";
import type { Palette } from "./lib/palette";
import type { RequestGates } from "./lib/requestGates";
import { requestProgress } from "./lib/progress";

/** How the open request reads, for whoever cannot see the bar. */
const CLOSED = "requisição encerrada";

export function RequestProgress({
  request,
  startedMs,
  now,
  palette,
  gates,
}: {
  request: LastRequest | null;
  /** When the bar counts from: the carimbo, else the moment the panel first saw it. */
  startedMs: number | null;
  /** The reading of the clock the parent holds; frozen when the request stops. */
  now: number;
  palette: Palette;
  /** The owner's gates (card fix-typing-latency-0846): a done request with
   * one open holds under 100 — the 100 is the whole set's word. */
  gates?: RequestGates | null;
}) {
  const progress = requestProgress({
    status: request?.status ?? null,
    startedMs,
    nowMs: now,
    bgPending: request?.bgPending === true,
    unanswered: request?.unanswered === true,
    gates: gates ?? request?.gates,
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
      aria-valuenow={progress.state === "none" ? undefined : progress.percent}
      aria-valuetext={valueText}
      data-ai-work-progress={progress.state}
      data-ai-work-progress-percent={progress.percent}
      className="flex h-full w-full flex-col justify-start"
    >
      {/* The percent and the bar on one line, the number first, the bar at
          its side running left to right (owner, 22/12). The fill's width is
          the percent of the room the number leaves it, so at 100 it reaches
          the right edge. The lime, the 2 px and the breathing are the glow of
          the tabs' own (globals.css); no color by hand here. No request, no
          number: nothing false is written. */}
      {progress.state !== "none" ? (
        <div
          data-ai-work-progress-text="true"
          className="flex w-full items-center gap-2 pt-px"
        >
          <span
            className={cn(
              "shrink-0 text-[11px] leading-none tabular-nums",
              palette.metaSurface,
            )}
          >
            {progress.percent}%
          </span>
          <span className="min-w-0 flex-1">
            <span
              data-ai-work-progress-fill="true"
              style={{ width: `${progress.percent}%` }}
              className="block h-[2px] shrink-0 transition-[width] duration-[var(--dur-base)] ease-linear"
            />
          </span>
        </div>
      ) : null}
    </div>
  );
}
