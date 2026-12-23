/**
 * The last three layers of the header, as the owner rearranged them (22/12):
 * the last request of the person, with how it stands; the percent of the
 * time estimate with, at its side, the lime bar of the estimate running left
 * to right as the percent rises (lib/progress.ts draws and reads it); and,
 * where the model's name used to sit, the estimate of how long the request
 * still has ("pronta em ~X", updating as the request advances; delivered,
 * "pronta"; stopped short, nothing). The model's name moved up to the title's
 * line, at the panel's right edge (AiWorkArea). The two layers above (the
 * title and the tab's name) are AiWorkArea's; the five fill the header's
 * fixed height together.
 *
 * What the layers say is decided outside React (lib/header.ts, lib/progress.ts);
 * this holds the one clock the bar and the words read, and it runs only while
 * the request is running: a request that stops without delivering — an error,
 * the person stopping it, a session gone quiet, a renewal by restart — freezes
 * here with the clock, and 100 comes only with the delivery (owner, 22/12).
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
import { useRef } from "react";
import type { ItemStatus } from "./lib/fold";
import type { LastRequest } from "./lib/header";
import { requestStart } from "./lib/header";
import type { Palette } from "./lib/palette";
import { estimateLabel } from "./lib/progress";
import {
  firstOpenGate,
  GATE_LABEL,
  type RequestGateName,
  type RequestGates,
} from "./lib/requestGates";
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
  clock = Date.now,
  gates,
  onCloseGate,
}: {
  lastRequest: LastRequest | null;
  /** The agent of this tab asked for the person. */
  attention: boolean;
  palette: Palette;
  /** The time now, in epoch milliseconds; the system's unless a test holds it. */
  clock?: () => number;
  /** The owner's gates of this request (card fix-typing-latency-0846). */
  gates?: RequestGates | null;
  /** Closes one gate (the human's word: validou / entregou / testou). */
  onCloseGate?: (requestId: string, gate: RequestGateName) => void;
}) {
  // The tick runs only while the request runs (owner, 22/12): a stop without
  // a delivery freezes with it — the held percent and the held words are the
  // same last reading.
  const running = lastRequest?.status === "running";
  const seenAt = clock();
  // The estimate reads the clock at render (owner, 23/12: "de tempos em
  // tempos"): the feed's own publishes re-render while bytes arrive, and a
  // quiet request freezes — the held rule. No timer of its own.
  const now = clock();

  // When the bar counts from (lib/header.ts): the request's carimbo, else the
  // moment the panel first saw THAT request — kept per request, so the next
  // one starts fresh and the current one keeps its anchor across the ticks.
  // The bar and the words read the same `now`, so they never diverge.
  const seen = useRef<{ id: string; at: number } | null>(null);
  if (lastRequest !== null) {
    if (seen.current === null || seen.current.id !== lastRequest.id)
      seen.current = { id: lastRequest.id, at: clock() };
  }
  const startedMs = requestStart(lastRequest, seen.current?.at ?? seenAt);
  // The gates the screen reads: the parent's set (the human's marks), else
  // the request's own — the one reading the estimate and the bar already use,
  // so the chips can never disagree with the words beside them.
  const gateSet = gates ?? lastRequest?.gates ?? null;
  const openGate = lastRequest?.status === "done" ? firstOpenGate(gateSet) : null;
  const estimate =
    lastRequest === null
      ? undefined
      : estimateLabel({
          status: lastRequest.status,
          startedMs,
          nowMs: now,
          bgPending: lastRequest.bgPending === true,
          unanswered: lastRequest.unanswered === true,
          gates: gates ?? lastRequest.gates,
        });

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
      {/* The percent with the lime bar at its side, one unit (owner, 22/12),
          the whole width, one per request, so the next one starts from 0. A
          little higher than it stood (the line of 14 px became one of 12).
          The line of the number and this layer sum to the same 12 px, so the
          old `h-3` + `overflow-hidden` left the glyphs no room: when the
          webview zooms, the rasterized digits reach past the layer's edge and
          lost their feet (owner, 23/12: "ao dar zoom o % vai sumindo, precisa
          subir ele"). So the layer holds a `min-h-3` and clips nothing: at
          100 % the content still fills exactly 12 px and the header measures
          the same; at any zoom the ink is painted whole, one pixel of ink
          giving onto the empty top of the estimate's line below — the number
          never loses a piece again. */}
      <div data-ai-work-layer="progress" className="min-h-3 w-full shrink-0">
        <RequestProgress
          key={lastRequest?.id ?? "none"}
          request={lastRequest}
          startedMs={startedMs}
          now={now}
          palette={palette}
          gates={gates}
        />
        {lastRequest !== null && lastRequest.status === "done" && openGate !== null && onCloseGate !== undefined ? (
          <span
            data-ai-work-gates=""
            className="flex w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 pt-0.5"
          >
            {(["validacao", "entrega", "teste"] as const)
              .filter((gate) => !gateSet?.[gate])
              .map((gate) => (
                <button
                  key={gate}
                  type="button"
                  data-ai-work-gate={gate}
                  title={`Marca a requisição como ${GATE_LABEL[gate]}`}
                  onClick={() => onCloseGate(lastRequest.id, gate)}
                  className="shrink-0 whitespace-nowrap rounded-full border border-border/60 px-1.5 py-px text-[11px] font-medium text-muted-foreground outline-none hover:border-primary/60 hover:text-foreground"
                >
                  {GATE_LABEL[gate]} ✓
                </button>
              ))}
          </span>
        ) : null}
      </div>
      <div
        data-ai-work-layer="estimate"
        className="flex h-8 shrink-0 items-center overflow-hidden px-1"
      >
        {/* Where the model's name used to be: how long the request still
            has, updating as it advances (owner, 22/12). No request, or one
            that stopped short of the delivery, writes nothing. */}
        {estimate !== undefined ? (
          <span
            data-ai-work-estimate={estimate}
            title="Estimativa de quanto tempo falta para a requisição ficar pronta"
            className={cn(
              "shrink-0 text-[11px] tabular-nums",
              palette.metaSurface,
            )}
          >
            {estimate}
          </span>
        ) : null}
        {/* The call for attention keeps this line's right end, as it kept the
            model's. */}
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
