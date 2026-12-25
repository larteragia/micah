/**
 * What a tab's icon reads for its color: the detector of agents (the state
 * the icon shows) and the session's transcripts (the same reading the AI at
 * Work panel makes), both from what the app already reads for the tab. The
 * color and the reason are decided in one place, lib/semaforo; nothing
 * here judges.
 */
import type { ItemStatus } from "@/modules/ai-work/lib/fold";
import {
  type AgentTabStatus,
  tabAgentStatus,
} from "@/modules/terminal/lib/agentActivity";
import type { Tab } from "./useTabs";

/**
 * What the transcripts say of a tab's session, by the panel's own reading.
 *
 * - `live`: something is in "Em segundo plano" (a call still waiting, a
 *   sub-agent, an executor, a task).
 * - `open`: nothing in the box, but the turn is open (the AI is thinking
 *   between two calls). `fresh` says the session was written to recently:
 *   an open turn that nobody writes to any more is a session that died.
 * - `quiet`: neither.
 *
 * `sessao` names the session the reading read: the gates of delivery and
 * the file of attention key by it. `pedido` is what the last request of
 * the main stream says — the semaforo's word on a problem, a wait and the
 * delivery.
 */
export type TabWork = {
  state: "live" | "open" | "quiet";
  fresh?: boolean;
  /** The session the reading read; the gates and the attention key by it. */
  sessao?: string;
  /** The last request of the main stream, when anything is known of one. */
  pedido?: {
    /** requestKey: the name the gates recorded on disk answer to. */
    key?: string;
    status: ItemStatus;
    /** turnOpen(fold): the turn is still open. */
    aberto: boolean;
    /** The request's window closed with no word of the host over it. */
    semResposta?: true;
    /** An AskUserQuestion was called and its result never came (A2). */
    perguntaAberta?: true;
    /** An ExitPlanMode was called and its approval never came (S2, H15). */
    planoAberto?: true;
    /** What the AI declared of the request, 0 to the ceiling of 99 (H3). */
    porcento?: number;
    /** The turn's own end: the fold's newest spoken carimbo, when the request closed (H3). */
    fimTurnoMs?: number;
    /** The model spoke after the newest API error (A4): the error did not stop the work. */
    erroRecuperado?: true;
    /** Run of identical calls answered with an error, ending at the newest row. */
    repetidas?: number;
    /**
     * The absolute instant (ms) of the session's newest write — its
     * transcript, a sub-agent's, an executor's, a task's output; null when
     * none can be trusted (a carimbo ahead of the clock says nothing —
     * A12). The wait and the silence are both measured from it at the
     * render's own clock (H7): a reading that arrives late cannot make a
     * standing wait blink.
     */
    escritoEm?: number | null;
    /**
     * The oldest "newest write" among the flows that hold a tool call still
     * without its result (H8) — the main stream, a sub-agent's, an
     * executor's, none confirmed dead or over. The semaforo pairs it with
     * the hook's stamp: the flow silent since the stamp is the one waiting
     * for it, whatever the other flows wrote after. Absent when no flow
     * holds one, or when the flow's own instant cannot be trusted (A12).
     */
    chamadaParadaDesde?: number;
    /**
     * Seconds since the newest write, read at the publish's own clock,
     * minute-keyed by the feed and the store so a publish happens on the
     * minute's turn (the stall lights and the "há N min" walks). Nothing
     * judges by it: the semaforo measures from `escritoEm`.
     */
    caladoSeg?: number | null;
    /** What the live system says of the session's own turn. */
    vida?: "vivo" | "morto" | "incerto";
    /** This app saw the session's CLI alive since it opened (H1). */
    vistoVivo?: true;
    /** A foreground command of the session is alive (`claude_live_work`). */
    comandoVivo?: boolean;
    /** A Monitor the CLI holds stands in the future. */
    monitorVivo?: boolean;
  };
};

/**
 * What the detector of agents says of the tab's panes (`tabPtyIds`), the
 * state its icon shows. Null for a tab that has nothing to ask (an editor,
 * a private terminal).
 */
export function tabSignal(
  tab: Tab,
  ptyIds: readonly number[],
  phases: Parameters<typeof tabAgentStatus>[0],
  agents: Parameters<typeof tabAgentStatus>[1],
): AgentTabStatus["state"] {
  if (tab.kind !== "terminal" || tab.private) return null;
  return tabAgentStatus(phases, agents, ptyIds).state;
}
