/**
 * Which Claude session AI at Work follows, and for which tab.
 *
 * The binding between a tab and a session is, in this order: the session the
 * Claude CLI at the terminal of the focused pane drives (read by the host,
 * see useSessionScope); the most recent real session of the tab's directory
 * across every transcript root; a pane's anchor only fills the gap when the
 * directory has nothing of its own to show. There is deliberately no global
 * fallback ("the freshest session anywhere"): the panel is about the open
 * tab or it is about nothing.
 */
import { labelFor } from "@/modules/tabs/lib/tabLabel";
import type { Tab } from "@/modules/tabs/lib/useTabs";

export type SessionPick = {
  session: string | null;
  why:
    | "amarrada"
    | "focused-leaf"
    | "single-anchored"
    | "ambiguous"
    | "live-process"
    | "live-recent"
    | "auto-recent"
    | "tui-recente"
    | "maintenance"
    | "none";
};

/** The pick of a tab that already has its session bound: it never re-resolves. */
export function boundPick(session: string): SessionPick {
  return { session, why: "amarrada" };
}

/**
 * The focused pane of the tab decides; with no resolvable focus, exactly one
 * anchored visible pane still wins; two or more is ambiguous.
 */
export function pickAnchoredSession(args: {
  activeLeafId?: number | null;
  resolveLeafResume?: (leafId: number) => string | null;
  anchoredLeaves?: { leafId: number; resume: string }[];
  visibleLeafIds?: number[];
}): SessionPick {
  const { activeLeafId, resolveLeafResume, anchoredLeaves, visibleLeafIds } =
    args;
  if (activeLeafId != null && resolveLeafResume) {
    const resume = resolveLeafResume(activeLeafId);
    if (resume) return { session: resume, why: "focused-leaf" };
  }
  const inScope = (leafId: number) =>
    visibleLeafIds === undefined || visibleLeafIds.includes(leafId);
  const anchored = (anchoredLeaves ?? [])
    .filter((a) => inScope(a.leafId) && a.resume)
    .sort((a, b) => a.leafId - b.leafId);
  if (anchored.length === 1)
    return { session: anchored[0].resume, why: "single-anchored" };
  if (anchored.length > 1) return { session: null, why: "ambiguous" };
  return { session: null, why: "none" };
}

/**
 * The most recent session of the directory (the union of both transcript
 * roots) decides; an anchor only fills the gap when the directory has
 * nothing real to show, and the anchor's own why survives that gap (a
 * two-pane ambiguous tab stays ambiguous). The automatic match only counts
 * for the directory it was looked up for: a result found for another tab
 * must never be shown in this one. Without a directory there is nothing to
 * match, never a global guess.
 */
export function resolveSession(
  anchored: SessionPick,
  auto: { session: string | null; forCwd: string } | null,
  cwd: string | null,
): SessionPick {
  if (cwd !== null && auto && auto.forCwd === cwd && auto.session) {
    return { session: auto.session, why: "auto-recent" };
  }
  return anchored;
}

import { isClaudeSessionId } from "@/modules/terminal/lib/claudeResume";

/**
 * A TUI session of the mirror is the fallback when the tab has no Claude
 * session of its own: the mirror has no cwd to be scoped by, so its auto
 * match is "the newest TUI session", and it only ever fills a gap (a Claude
 * pick, including its honest none, always wins).
 */
export function pickWithTuiFallback(
  claude: SessionPick,
  needsTui: boolean,
  tui: { session: string | null; forCwd: string | null },
  cwd: string | null,
): SessionPick {
  if (
    claude.session === null &&
    needsTui &&
    tui.forCwd === cwd &&
    tui.session !== null
  ) {
    return { session: tui.session, why: "tui-recente" };
  }
  return claude;
}

/**
 * The project a directory names, so an empty panel can say where it looked
 * ("Conversa entre Pais" of "/mnt/dsm-documents/Ana Maria/Conversa entre
 * Pais"). The last non-empty segment wins; a bare drive keeps its own name.
 */
export function projectLabel(cwd: string): string {
  const last = cwd
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .filter(Boolean)
    .pop();
  return last ?? cwd;
}

/**
 * The tab the panel is about: the active tab when it is a terminal. A file
 * tab opened from the panel does not break the binding: the panel stays on
 * the last terminal tab that was active, so clicking a title and reading the
 * file in the middle keeps the list on screen. A media tab is a project of its
 * own: while it is active the panel is about no terminal.
 */
export function scopeTabId(
  activeTab: Pick<Tab, "id" | "kind"> | undefined,
  lastTerminalTabId: number | null,
): number | null {
  if (activeTab?.kind === "terminal") return activeTab.id;
  if (activeTab?.kind === "media") return null;
  return lastTerminalTabId;
}

/**
 * The name the header of the panel carries for the tab the panel is about
 * (`scopeTabId` says which): the one the tab lists show for that same tab,
 * read through their own function (`labelFor`). The name the person gave the
 * tab when there is one, else the directory the tab is in now.
 *
 * A terminal tab's `title` is what it was called when it was opened or
 * restored (that moment's directory, or a name the person cleared since) and
 * never follows a cd: the lists show it only for a tab without a directory,
 * so neither can the header (owner, 19/12 22:2x: "tem que levar o nome exato
 * da aba que está conectada"). A tab that is not a terminal, or that is not
 * in the list anymore, names nothing.
 */
export function scopeTabName(
  tabs: readonly Tab[],
  tabId: number | null,
): string | null {
  if (tabId === null) return null;
  const tab = tabs.find((t) => t.id === tabId);
  return tab?.kind === "terminal" ? labelFor(tab) : null;
}

/**
 * Transcript not found mid-feed: a session that ALREADY synced keeps its
 * list on screen as "missing" (the transcript went away); a session never
 * seen is just "absent".
 */
export function absentStatus(synced: boolean): "missing" | "absent" {
  return synced ? "missing" : "absent";
}

/**
 * The session a tab WITHOUT a binding adopts as its first one: whatever the
 * chain resolved, as long as it is a real Claude session id. A binding is
 * permanent, so a mirror slug (the Cavalo TUI) is never bound - the mirror
 * is a live window, not a conversation of this tab.
 */
export function firstBindDecision(
  bound: string | null,
  chain: SessionPick,
): string | null {
  if (bound !== null) return null;
  if (chain.session === null || !isClaudeSessionId(chain.session)) return null;
  return chain.session.toLowerCase();
}

/**
 * The session a BOUND tab moves to when its own focused pane says so: the
 * session its Claude now drives, only when it is not the one already bound.
 * Anything else on the machine - a newer transcript of the same directory,
 * another pane's claude - never reaches this decision, because a bound tab
 * runs no directory lookup and the live resolution reads the pane's own
 * PTY tree.
 */
export function reanchorDecision(
  bound: string | null,
  live: SessionPick | null,
): string | null {
  if (bound === null || live === null || live.session === null) return null;
  if (!isClaudeSessionId(live.session)) return null;
  const next = live.session.toLowerCase();
  return next !== bound ? next : null;
}

/**
 * The Cavalo tab: the gateway TUI of the Cavalo lives on the santiago, so
 * its sessions are outside every transcript root this machine reads. The
 * panel says so honestly (the central panel is another card) and reads no
 * remote bank. A tab is the Cavalo's when the mirror picked its session
 * (why tui-recente) or when its title says so (the mirror being off leaves
 * the pick empty, and the title is then the only sign).
 */
export function isCavaloTuiTab(
  title: string | null,
  why: SessionPick["why"],
): boolean {
  if (why === "tui-recente") return true;
  if (title === null) return false;
  const t = title
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  return t.includes("cavalo") && t.includes("tui");
}

export const ORIGIN_LABEL: Record<SessionPick["why"], string> = {
  amarrada: "sessão amarrada à aba",
  "focused-leaf": "sessão ancorada no painel focado",
  "single-anchored": "sessão ancorada na aba",
  ambiguous: "dois painéis com sessão e nenhum focado",
  "live-process": "sessão que o Claude rodando no painel retomou",
  "live-recent": "sessão que o Claude rodando no painel está escrevendo",
  "auto-recent": "sessão mais recente deste diretório",
  "tui-recente": "sessão TUI do Cavalo mais recente (espelho)",
  maintenance: "manutenção de memória",
  none: "sem sessão",
};
