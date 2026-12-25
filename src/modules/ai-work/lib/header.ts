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
import type { Declarado } from "./declaracao";
import type { ItemStatus, WorkItem } from "./fold";
import { displayTitle, epochOf } from "./layout";
import type { RequestGates } from "./progress";
import { requestSummary, truncate } from "./titles";

/** How a request of the person stands, in the words of the panel. */
export const REQUEST_STATE: Record<string, string> = {
  running: "em andamento",
  done: "respondido",
  interrupted: "interrompido",
  error: "falhou",
};

/**
 * How a request stands against the house's law of the whole delivery (owner,
 * 22/12: "100% é só quando estiver validade, entregue, testado"): the names
 * the mensurador speaks, and the words the header shows. A reply with a gate
 * open names the gate; only the whole set reads pronta.
 */
export const REQUEST_PHASE: Record<string, string> = {
  em_andamento: "em andamento",
  respondido_bg_pendente: "respondido · em 2º plano",
  respondido_aguardando_validacao: "respondido · falta validar",
  respondido_aguardando_entrega: "respondido · falta entregar",
  respondido_aguardando_teste: "respondido · falta testar",
  pronta: "pronta",
  encerrada_sem_resposta: "encerrada sem resposta",
};

/** A request still open in a stream nobody heard of for over an hour. */
const STALE_STATE = "sem atividade";

/** Runes of a request on screen: more than two lines of the widest panel hold,
 * so the ellipsis is the screen's. A click opens the whole of it. */
const REQUEST_MAX = 600;

export type LastRequest = {
  /** `<stream>:<n>` of the request's row: what tells one request from the next. */
  id: string;
  /** With `sessionId`, what the request's marks are kept under. */
  requestKey?: string;
  /** The session the feed read, never the tab's. */
  sessionId?: string;
  /** The AI's summary of the ask, else the ask without its "Pedido:" verb, cut to fit. */
  title: string;
  /** How it stands. */
  state: string;
  /**
   * How it stands in the mensurador's own names (em_andamento,
   * respondido_bg_pendente, respondido_aguardando_*, pronta,
   * encerrada_sem_resposta), so tests and screens read one vocabulary.
   */
  phase: string;
  status: ItemStatus;
  /** The host answered with a child of the request still out. */
  bgPending?: true;
  /** The request's window closed with no reply over it. */
  unanswered?: true;
  /** The three gates of the delivery, as they stand (absent reads all open). */
  gates?: RequestGates;
  /** What the AI of the tab declared of it. */
  declarado?: Declarado;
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
 * How a request stands against the gates and its children: the mensurador's
 * names. A reply is not a delivery: with a child out it reads as pending on
 * the background, with a gate open it names the gate, and with all three
 * closed, and only then, it reads pronta. A window closed with no reply is
 * an unanswered close, and the stops keep their own words.
 */
export function requestPhase(args: {
  status: ItemStatus;
  bgPending?: boolean;
  unanswered?: boolean;
  gates?: RequestGates;
}): string {
  if (args.unanswered === true) return "encerrada_sem_resposta";
  if (args.status === "running")
    return args.bgPending === true ? "respondido_bg_pendente" : "em_andamento";
  if (args.status === "done") {
    if (args.gates?.validacao !== true)
      return "respondido_aguardando_validacao";
    if (args.gates?.entrega !== true) return "respondido_aguardando_entrega";
    if (args.gates?.teste !== true) return "respondido_aguardando_teste";
    return "pronta";
  }
  return args.status;
}

/** The words of a phase, as the header writes them. */
export const requestWord = (phase: string): string =>
  REQUEST_PHASE[phase] ?? requestState(phase as ItemStatus);

/**
 * The words of a request's row in "Requisições": the header's own, except
 * that a replied request reads "respondido" there whatever its gates say.
 */
export function requestRowWord(
  item: Pick<WorkItem, "status" | "bgPending" | "unanswered">,
): string {
  const phase = requestPhase(item);
  return phase.startsWith("respondido_aguardando_")
    ? REQUEST_STATE.done
    : requestWord(phase);
}

/**
 * `items` are what the feed read, in any order. `sessionId` is the session
 * the panel reads: with the request's key, it names the request on disk.
 * `gates` are the three of the house law; absent reads all open, so an
 * answered request never reads pronta before the whole delivery is in.
 */
export function headerFacts(args: {
  model?: string;
  items: readonly WorkItem[];
  sessionId?: string | null;
  gates?: RequestGates;
}): HeaderFacts {
  const ask = lastRequestOf(args.items);
  const gates = args.gates ?? {
    validacao: false,
    entrega: false,
    teste: false,
  };
  const phase =
    ask === undefined
      ? "em_andamento"
      : requestPhase({
          status: ask.status,
          bgPending: ask.bgPending === true,
          unanswered: ask.unanswered === true,
          gates,
        });
  return {
    model: sessionModel(args.model),
    lastRequest:
      ask === undefined
        ? null
        : {
            id: ask.id,
            ...(ask.requestKey !== undefined && args.sessionId
              ? { requestKey: ask.requestKey, sessionId: args.sessionId }
              : {}),
            title:
              ask.declarado?.resumo ||
              requestSummary(ask.input, REQUEST_MAX) ||
              truncate(displayTitle(ask), REQUEST_MAX),
            state: requestWord(phase),
            phase,
            status: ask.status,
            ...(ask.bgPending === true ? { bgPending: true } : {}),
            ...(ask.unanswered === true ? { unanswered: true } : {}),
            gates,
            ...(ask.declarado === undefined
              ? {}
              : { declarado: ask.declarado }),
          },
  };
}
