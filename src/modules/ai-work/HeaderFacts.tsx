/**
 * The last two layers of the header, in the order the owner fixed on 20/12
 * at 00:06 ("AI at Work, nome da aba exato, a última requisição se aberto ou
 * fechado, nome do modelo; tudo em 200px de altura"): the last request of the
 * person, with how it stands, and then the model. The two layers above (the
 * title and the tab's name) are AiWorkArea's; the four fill the header's
 * fixed height together.
 *
 * What the layers say is decided outside React (lib/header.ts); this only
 * puts it on screen. Both layers always exist, empty or not, so nothing moves
 * when the session's first line of the model or first request arrives. The
 * request is shown closed (respondido) as well as open (em andamento): the
 * state is what tells them apart.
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
  const running = lastRequest?.status === "running";
  return (
    <>
      <div
        data-ai-work-layer="request"
        data-ai-work-facts={
          model !== null || lastRequest !== null ? "" : undefined
        }
        title={
          lastRequest === null
            ? undefined
            : `Última requisição: ${lastRequest.title}`
        }
        className="flex min-h-0 flex-1 flex-col justify-center gap-0.5 overflow-hidden px-1"
      >
        {lastRequest !== null ? (
          <>
            <span className="flex min-w-0 items-center gap-1.5 text-[11px]">
              <HugeiconsIcon
                icon={UserIcon}
                size={12}
                className={cn("shrink-0", palette.metaSurface)}
              />
              <span className={cn("shrink-0", palette.metaSurface)}>
                Última requisição:
              </span>
              <span
                data-ai-work-last-request-state={lastRequest.state}
                className={cn(
                  "ml-auto shrink-0 rounded-full px-2 py-px font-medium whitespace-nowrap",
                  stateTone(palette)[lastRequest.status],
                )}
              >
                {lastRequest.state}
              </span>
            </span>
            <span
              data-ai-work-last-request={lastRequest.title}
              data-ai-work-last-request-status={lastRequest.status}
              className={cn(
                "line-clamp-2 min-w-0 break-words text-xs",
                running ? "font-medium text-foreground" : palette.title,
              )}
            >
              {lastRequest.title}
            </span>
          </>
        ) : null}
      </div>
      <div
        data-ai-work-layer="model"
        className="flex h-8 shrink-0 items-center overflow-hidden px-1"
      >
        {model !== null ? (
          <span
            data-ai-work-model-name={model}
            title={`Modelo da sessão: ${model}`}
            className={cn(
              "max-w-full shrink-0 truncate rounded-full border px-2 py-px font-mono text-[11px]",
              palette.pill,
            )}
          >
            {model}
          </span>
        ) : null}
      </div>
    </>
  );
}
