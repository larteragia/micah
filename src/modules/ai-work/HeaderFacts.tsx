/**
 * The last three layers of the header, as the owner rearranged them (22/12):
 * the last request of the person, in the AI's summary when it gave one, with
 * how it stands; the percent the AI declared with, at its side, the lime bar
 * running left to right as it rises (lib/progress.ts reads it); and, where the
 * model's name used to sit, the end the AI declared ("pronta em ~X (até
 * HH:MM)"; "sem estimativa" when it declared none; delivered, "pronta"). The model's name moved up to the title's
 * line, at the panel's right edge (AiWorkArea). The two layers above (the
 * title and the tab's name) are AiWorkArea's; the five fill the header's
 * fixed height together.
 *
 * What the layers say is decided outside React (lib/header.ts, lib/progress.ts):
 * no number of theirs comes from the time gone by, a request that stops holds
 * the percent it had, and 100 comes only with the delivery (owner, 22/12).
 * Both layers always exist, empty or not, so nothing moves when the session's
 * first request arrives. The request is shown closed (respondido) as well as
 * open (em andamento): the state is what tells them apart.
 *
 * The call for attention ("Precisa de você") sits at the right end of the
 * estimate's line, where it sat when the line was the model's (20/12 11:2x).
 * It is the one thing in the panel that says the agent of this tab is waiting
 * for the person, and never next to the tab's name (19/12).
 */

import { cn } from "@/lib/utils";
import { Message02Icon, UserIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ItemStatus } from "./lib/fold";
import type { LastRequest } from "./lib/header";
import type { Alvo } from "./lib/leitura";
import { FOCO, type Palette } from "./lib/palette";
import { GATE_LABEL, type RequestGateName } from "./lib/requestGates";
import { requestReading } from "./lib/requestReading";
import { RequestProgress } from "./RequestProgress";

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
  lastRequest,
  attention,
  palette,
  now,
  onCloseGate,
  onAbrir,
  cor = null,
  motivo = null,
}: {
  lastRequest: LastRequest | null;
  /** The agent of this tab asked for the person. */
  attention: boolean;
  palette: Palette;
  /** The panel's clock, in epoch milliseconds: how long to the declared end. */
  now: number;
  /** Closes one gate (the human's word: validou / entregou / testou). */
  onCloseGate?: (
    sessionId: string,
    requestKey: string,
    gate: RequestGateName,
  ) => void;
  /** Opens the whole of what was clicked in the reading pane. */
  onAbrir?: (alvo: Alvo) => void;
  /** The tab's semaphore (card 5): its color, the tile's own. */
  cor?: "lilas" | "limao" | "laranja" | null;
  /** What the color says, in words: the tile's title, the panel's chip. */
  motivo?: string | null;
}) {
  const running = lastRequest?.status === "running";
  // State, chips and estimate are one reading (lib/requestReading.ts).
  const { word, estimate, openGate } = requestReading({
    request: lastRequest,
    nowMs: now,
  });

  // No buttons for a request that has no name on disk.
  const sessionId = lastRequest?.sessionId;
  const requestKey = lastRequest?.requestKey;
  const portoes: RequestGateName[] =
    openGate !== null && onCloseGate !== undefined && sessionId && requestKey
      ? (["validacao", "entrega", "teste"] as const).filter(
          (gate) => !lastRequest?.gates?.[gate],
        )
      : [];
  const abrirProgresso = () => {
    if (lastRequest !== null)
      onAbrir?.({
        tipo: "progresso",
        pedido: lastRequest.id,
      });
  };

  return (
    <>
      <div
        data-ai-work-layer="request"
        data-ai-work-facts={lastRequest !== null ? "" : undefined}
        title={
          lastRequest === null
            ? undefined
            : `Última requisição: ${lastRequest.title}`
        }
        className="mt-4 h-[50px] shrink-0 overflow-hidden"
      >
        {lastRequest !== null ? (
          <button
            type="button"
            onClick={() => onAbrir?.({ tipo: "item", id: lastRequest.id })}
            className={cn("block w-full rounded-md px-1 text-left", FOCO)}
          >
            <span className="flex h-[18px] min-w-0 items-center gap-1.5 text-[11px]">
              <HugeiconsIcon
                icon={UserIcon}
                size={12}
                className={cn("shrink-0", palette.metaSurface)}
              />
              <span className={cn("min-w-0 truncate", palette.metaSurface)}>
                Última requisição:
              </span>
              <span
                data-ai-work-last-request-state={word ?? ""}
                className={cn(
                  "ml-auto shrink-0 rounded-full px-2 py-px font-medium whitespace-nowrap",
                  stateTone(palette)[lastRequest.status],
                )}
              >
                {word}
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
          </button>
        ) : null}
      </div>
      {/* The percent with the lime bar at its side, one unit (owner, 22/12),
          one per request, so the next one starts from 0. It clips nothing: the
          digits lost their feet in the zoom (owner, 23/12) because WebKitGTK
          does not scale rem lengths under CSS zoom. The panel's --spacing is
          in px for that. */}
      <div data-ai-work-layer="progress" className="min-h-3 relative mt-4 w-full shrink-0 px-1">
        <RequestProgress
          key={lastRequest?.id ?? "none"}
          request={lastRequest}
          palette={palette}
        />
        {lastRequest !== null ? (
          <button
            type="button"
            aria-label="Ver o progresso da requisição"
            onClick={abrirProgresso}
            className={cn("absolute -inset-x-1 -inset-y-1 rounded-md", FOCO)}
          />
        ) : null}
      </div>
      <div
        data-ai-work-layer="estimate"
        className="mt-0.5 flex h-[18px] shrink-0 items-center gap-2 overflow-hidden"
      >
        {/* Where the model's name used to be: how long the request still
            has, as the AI declared it (owner, 23/12); "sem estimativa" when
            it did not. No request writes nothing. */}
        {estimate !== undefined ? (
          <button
            type="button"
            data-ai-work-estimate={estimate}
            title="Quanto falta, pelo que a AI desta aba declarou"
            onClick={abrirProgresso}
            className={cn(
              "min-w-0 truncate rounded-md px-1 text-[11px] tabular-nums",
              FOCO,
              palette.metaSurface,
            )}
          >
            {estimate}
          </button>
        ) : null}
        {/* The semaphore's reason (card 5): what the tile's title says, the
            panel names here — the lilás of the agents' role, the "pronta" in
            the created orange. */}
        {motivo !== null ? (
          <span
            data-ai-work-motivo={motivo}
            className={cn(
              "min-w-0 shrink-0 truncate rounded-full px-2 py-px text-[11px] font-medium whitespace-nowrap",
              cor === "laranja" ? palette.created.pill : palette.agent.pill,
            )}
          >
            {motivo}
          </span>
        ) : null}
        {/* The call for attention keeps this line's right end, as it kept the
            model's. */}
        {attention ? (
          <button
            type="button"
            onClick={() => onAbrir?.({ tipo: "atencao" })}
            data-ai-work-attention="1"
            className={cn(
              "ml-auto inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-px text-[11px] font-medium whitespace-nowrap",
              FOCO,
              palette.attention.pill,
            )}
            title="O agente desta aba pediu sua atenção"
          >
            <HugeiconsIcon icon={Message02Icon} size={12} />
            Precisa de você
          </button>
        ) : null}
      </div>
      <div
        data-ai-work-gates={portoes.length > 0 ? "" : undefined}
        className="flex h-5 shrink-0 items-center gap-x-1.5 px-1"
      >
        {portoes.map((gate) => (
          <button
            key={gate}
            type="button"
            data-ai-work-gate={gate}
            title={`Falta ${GATE_LABEL[gate]}. Clique quando estiver feito.`}
            onClick={() => {
              if (sessionId && requestKey)
                onCloseGate?.(sessionId, requestKey, gate);
            }}
            className={cn(
              "shrink-0 whitespace-nowrap rounded-full border border-border/60 px-1.5 text-[11px] font-medium leading-4 text-muted-foreground hover:border-primary/60 hover:text-foreground",
              FOCO,
            )}
          >
            {/* ○ is what the reading pane writes of a step still to do; ✓, of one done. */}
            <span aria-hidden="true">○ </span>
            {GATE_LABEL[gate]}
          </button>
        ))}
      </div>
    </>
  );
}
