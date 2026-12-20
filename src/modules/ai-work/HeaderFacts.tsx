/**
 * The second line of the header: the model of the tab's session and the last
 * request the person made, with how it stands. What it says is decided
 * outside React (lib/header.ts); this only puts it on screen, and says
 * nothing while the session has neither yet.
 *
 * The label of the request hides in a narrow panel (a container query), where
 * it would leave the request itself no room; the tooltip keeps it.
 */
import { cn } from "@/lib/utils";
import { UserIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ItemStatus } from "./lib/fold";
import type { LastRequest } from "./lib/header";
import type { Palette } from "./lib/palette";

/** A request's state, in the tone its meaning already has in the lists. */
function stateTone(palette: Palette): Record<ItemStatus, string> {
  return {
    running: palette.running.pill,
    error: palette.error.pill,
    interrupted: palette.interrupted.pill,
    stale: palette.stale.pill,
    done: palette.pill,
  };
}

export function HeaderFacts({
  model,
  lastRequest,
  palette,
}: {
  model: string | null;
  lastRequest: LastRequest | null;
  palette: Palette;
}) {
  if (model === null && lastRequest === null) return null;
  const running = lastRequest?.status === "running";
  return (
    <div
      data-ai-work-facts=""
      className="@container flex min-w-0 shrink-0 items-center gap-2 px-1 pb-0.5"
    >
      {model !== null ? (
        <span
          data-ai-work-model-name={model}
          title={`Modelo da sessão: ${model}`}
          className={cn(
            "max-w-[45%] shrink-0 truncate rounded-full border px-2 py-px font-mono text-[11px]",
            palette.pill,
          )}
        >
          {model}
        </span>
      ) : null}
      {lastRequest !== null ? (
        <span
          data-ai-work-last-request={lastRequest.title}
          data-ai-work-last-request-status={lastRequest.status}
          title={`Última requisição: ${lastRequest.title}`}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-[11px]"
        >
          <HugeiconsIcon
            icon={UserIcon}
            size={12}
            className={cn("shrink-0", palette.metaSurface)}
          />
          <span className={cn("@max-md:hidden shrink-0", palette.metaSurface)}>
            Última requisição:
          </span>
          <span
            className={cn(
              "min-w-0 truncate",
              running ? "font-medium text-foreground" : palette.title,
            )}
          >
            {lastRequest.title}
          </span>
          <span
            className={cn(
              "shrink-0 rounded-full px-2 py-px font-medium whitespace-nowrap",
              stateTone(palette)[lastRequest.status],
            )}
          >
            {lastRequest.state}
          </span>
        </span>
      ) : null}
    </div>
  );
}
