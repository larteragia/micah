/**
 * What the header of the panel says about the tab's session, as a pure
 * function of what the feed has.
 *
 * The header is about ONE tab, the one the panel is bound to, and its name
 * is the scope's own (AiWorkArea reads it straight from the tab). These are
 * the other two things the owner asked for on 19/12 at 21:2x, over a header
 * that had neither: "o nome do modelo, última requisição trabalhada, o nome
 * da aba respectiva apenas e não de todas". So the model that answers the
 * session, and the last request the person made with how it stands. There is
 * deliberately no list of tabs in here: a chip for every other tab of the
 * space was what the owner rejected in that same word.
 */
import { isCavaloSessionId } from "./cavaloTranscript";
import type { ItemStatus, WorkItem } from "./fold";
import { displayTitle, epochOf } from "./layout";
import { truncate } from "./titles";

/** How a request of the person stands, in the words of the panel. */
export const REQUEST_STATE: Record<string, string> = {
  running: "em andamento",
  done: "respondido",
  interrupted: "interrompido",
  error: "falhou",
};

/** A request still open in a stream nobody heard of for over an hour. */
const STALE_STATE = "sem atividade";

/** Runes of a request on screen; the whole of it is the tooltip. */
const REQUEST_MAX = 90;

export type LastRequest = {
  /** `<stream>:<n>` of the request's row: what tells one request from the next. */
  id: string;
  /** The ask without its "Pedido:" verb, cut to fit a line. */
  title: string;
  /** How it stands. */
  state: string;
  status: ItemStatus;
  /** Epoch milliseconds of the request's carimbo; null when the row has none that can be read. */
  startedMs: number | null;
  /**
   * False when the session's carimbos cannot time a request. The mirror of
   * the Cavalo's TUI gives every line the session's own creation time
   * (lib/cavaloTranscript.ts): there the bar of the estimate counts from the
   * moment the panel first saw the request instead.
   */
  timed: boolean;
};

export type HeaderFacts = {
  /** The model as the session's transcript names it; null until a line of the model says it. */
  model: string | null;
  /** The person's newest request of the session; null before the first one. */
  lastRequest: LastRequest | null;
};

/** The model as the transcript says it, without the edges; never an empty string. */
export function sessionModel(model: string | undefined): string | null {
  const name = model?.trim();
  return name ? name : null;
}

/**
 * The state word of a request. The four the panel speaks, and for a request
 * nobody heard of in over an hour the panel's own words for that.
 */
export function requestState(status: ItemStatus): string {
  if (status === "stale") return STALE_STATE;
  return REQUEST_STATE[status] ?? status;
}

/**
 * When the bar and the words of the estimate count from: the request's own
 * carimbo when the carimbos can time it, else the moment the panel first saw
 * THAT request (owner's ask of 20/12, kept by the card of 22/12) — which is
 * never more than the truth. Null only with no request at all.
 */
export function requestStart(
  request: LastRequest | null,
  seenAt: number,
): number | null {
  if (request === null) return null;
  if (request.timed && request.startedMs !== null) return request.startedMs;
  return seenAt;
}

/**
 * The person's last request among what the feed read: the newest by its
 * carimbo, and on the same carimbo (or with none) the one that came later.
 * Only the main session's asks count: a sub-agent's prompt is the echo of a
 * delegation.
 *
 * The box of "Requisições" keeps the arrival order on equal carimbos, which
 * reads the oldest first in a transcript whose rows all share one time (the
 * TUI mirror's). The header cannot say the oldest request is the last one,
 * so it does not go through that list.
 */
export function lastRequestOf(
  items: readonly WorkItem[],
): WorkItem | undefined {
  let last: WorkItem | undefined;
  /** Carimbo of `last`; on an equal one, the request read after it wins. */
  let best = Number.NEGATIVE_INFINITY;
  /** The last usable carimbo read: where a request without one stands. */
  let seen = Number.NEGATIVE_INFINITY;
  for (const item of items) {
    if (item.kind !== "prompt" || item.agent !== undefined) continue;
    const own = epochOf(item.ts);
    if (own !== null) seen = own;
    if (last === undefined || (own ?? seen) >= best) {
      last = item;
      best = own ?? seen;
    }
  }
  return last;
}

/**
 * `items` are what the feed read, in any order. `sessionId` is the session
 * the panel reads: its shape says whether its carimbos can time a request.
 */
export function headerFacts(args: {
  model?: string;
  items: readonly WorkItem[];
  sessionId?: string | null;
}): HeaderFacts {
  const ask = lastRequestOf(args.items);
  return {
    model: sessionModel(args.model),
    lastRequest:
      ask === undefined
        ? null
        : {
            id: ask.id,
            title: truncate(displayTitle(ask), REQUEST_MAX),
            state: requestState(ask.status),
            status: ask.status,
            startedMs: epochOf(ask.ts),
            timed: !isCavaloSessionId(args.sessionId ?? ""),
          },
  };
}
