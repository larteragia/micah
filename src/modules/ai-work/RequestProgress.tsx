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
 * number to write, and none with a request the AI declared nothing of: the
 * layer stays empty. No clock moves it, only the next declaration.
 */
import { cn } from "@/lib/utils";
import type { LastRequest } from "./lib/header";
import type { Palette } from "./lib/palette";
import { NO_ESTIMATE } from "./lib/progress";
import { requestReading } from "./lib/requestReading";

/** How the open request reads, for whoever cannot see the bar. */
const CLOSED = "requisição encerrada";

export function RequestProgress({
  request,
  palette,
}: {
  request: LastRequest | null;
  palette: Palette;
}) {
  const reading = requestReading({ request, nowMs: 0 });
  const valueText =
    reading.bar === "none"
      ? undefined
      : reading.bar === "done"
        ? CLOSED
        : `${reading.percent === null ? NO_ESTIMATE : `${reading.percent}% declarado`}, ${reading.word ?? ""}`;
  return (
    <div
      role="progressbar"
      aria-label="Progresso da última requisição"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={reading.percent ?? undefined}
      aria-valuetext={valueText}
      data-ai-work-progress={reading.bar}
      data-ai-work-progress-tom={palette.variant}
      data-ai-work-progress-percent={reading.percent ?? undefined}
      className="flex w-full flex-col justify-start"
    >
      {/* The percent and the bar on one line, the number first, the bar at
          its side running left to right (owner, 22/12). The fill's width is
          the percent of the room the number leaves it, so at 100 it reaches
          the right edge. The lime, the 2 px and the breathing are the glow of
          the tabs' own (globals.css); no color by hand here. No request, or
          nothing declared of it, no number: nothing false is written. */}
      {reading.percent !== null ? (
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
            {reading.percent}%
          </span>
          <span className="min-w-0 flex-1">
            <span
              data-ai-work-progress-fill="true"
              style={{ width: `${reading.percent}%` }}
              className="block h-[2px] shrink-0 transition-[width] duration-[var(--dur-base)] ease-linear"
            />
          </span>
        </div>
      ) : null}
    </div>
  );
}
