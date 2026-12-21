/**
 * The last three layers of the header, in the order the owner fixed (20/12
 * 00:06 and 11:2x: "AI at Work, nome da aba exato, a última requisição se
 * aberto ou fechado"; "Abaixo disso uma barra laranja de 2px de altura ... com
 * a estimativa de 0 a 100% o tempo para finalizar a última task"; "Nome do
 * modelo; tudo em 200px de altura"; 21/12: "Acima da barra de progresso em
 * laranja quero o indicador de % de todo o progresso junto com a barra que
 * pode ter 1 px de altura"): the last request of the person, with how it
 * stands; the percent of the time estimate above its 1 px bar, right under
 * the field; and then the model. The two layers above (the title and the
 * tab's name) are AiWorkArea's; the five fill the header's fixed height
 * together.
 *
 * What the layers say is decided outside React (lib/header.ts); this only
 * puts it on screen. Both layers always exist, empty or not, so nothing moves
 * when the session's first line of the model or first request arrives. The
 * request is shown closed (respondido) as well as open (em andamento): the
 * state is what tells them apart.
 *
 * The call for attention ("Precisa de você") sits at the right end of the
 * model's line. It used to be on the title's, until the owner asked for
 * nothing written beside "AI at Work" (20/12 11:2x); it is the one thing in
 * the panel that says the agent of this tab is waiting for the person, so it
 * moved rather than left, and never next to the tab's name (19/12).
 */
import { cn } from "@/lib/utils";
import { Message02Icon, UserIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { RequestProgress } from "./RequestProgress";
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
  attention,
  palette,
}: {
  model: string | null;
  lastRequest: LastRequest | null;
  /** The agent of this tab asked for the person. */
  attention: boolean;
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
      {/* The percent above the 1 px bar, one unit (owner, 21/12), the whole
          width, one per request, so the next one starts from 0. */}
      <div
        data-ai-work-layer="progress"
        className="h-3.5 w-full shrink-0 overflow-hidden"
      >
        <RequestProgress
          key={lastRequest?.id ?? "none"}
          request={lastRequest}
          palette={palette}
        />
      </div>
      <div
        data-ai-work-layer="model"
        className="flex h-8 shrink-0 items-center overflow-hidden px-1"
      >
        {/* The name of the model gives way; the call for attention never does. */}
        {model !== null ? (
          <span
            data-ai-work-model-name={model}
            title={`Modelo da sessão: ${model}`}
            className={cn(
              "min-w-0 truncate rounded-full border px-2 py-px font-mono text-[11px]",
              palette.pill,
            )}
          >
            {model}
          </span>
        ) : null}
        {attention ? (
          <span
            data-ai-work-attention="1"
            className={cn(
              "ml-auto inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-px text-[11px] font-medium whitespace-nowrap",
              palette.attention.pill,
            )}
            title="O agente desta aba pediu sua atenção"
          >
            <HugeiconsIcon icon={Message02Icon} size={12} />
            Precisa de você
          </span>
        ) : null}
      </div>
    </>
  );
}
