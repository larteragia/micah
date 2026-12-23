/**
 * Whether a tab's icon glows in the column of tabs: its AI is at work or
 * waiting for the person. Two sources light it, the ones the app already
 * reads for the tab, and the glow never invents a third: the detector of
 * agents (the same reading the icon makes) and the session's transcripts
 * (the same reading the AI at Work panel makes).
 */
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
 */
export type TabWork =
  | { state: "live" }
  | { state: "open"; fresh: boolean }
  | { state: "quiet" };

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

/**
 * Whether the icon glows.
 *
 * Only a terminal of the person's own: a private one is never asked, and
 * no other kind of tab has a session.
 *
 * "Precisa de você" always lights it: the AI stopped for the person.
 * With no transcript read for the tab, the detector's word is all there is.
 * With one, the transcript decides whether the session is at work: a
 * detector that says `working` over a session whose turn closed is a TUI
 * sitting at its prompt (armed by the shell, without the hooks that would
 * say it finished), and an idle tab does not glow.
 */
export function tabGlows(input: {
  tab: Tab;
  signal: AgentTabStatus["state"];
  work: TabWork | null;
}): boolean {
  const { tab, signal, work } = input;
  if (tab.kind !== "terminal" || tab.private) return false;
  if (signal === "attention") return true;
  if (work === null) return signal === "working";
  if (work.state === "live") return true;
  if (work.state === "open") return signal === "working" || work.fresh;
  return false;
}

/**
 * The owner's semaphore (23/12, card fix-typing-latency-0846): the tile
 * wears ORANGE once the tab's work ended completely — a turn that closed
 * ("quiet") on a terminal tab with a session. Never a third invented
 * state: working keeps the lime, nothing at all keeps nothing.
 */
export function tabFinished(input: {
  tab: Tab;
  work: TabWork | null;
}): boolean {
  const { tab, work } = input;
  if (tab.kind !== "terminal" || tab.private) return false;
  return work !== null && work.state === "quiet";
}
