/**
 * Which Claude session AI at Work follows, and for which tab.
 *
 * The binding between a tab and a session is, in this order: the session the
 * Claude CLI at the terminal of the focused pane drives (read by the host,
 * see useSessionScope); the focused pane of the tab is anchored to a session;
 * exactly one visible pane is; otherwise the most recent session whose own
 * cwd is inside the tab's directory. There is deliberately no global
 * fallback ("the freshest session anywhere"): the panel is about the open
 * tab or it is about nothing.
 */
import type { Tab } from "@/modules/tabs/lib/useTabs";

export type SessionPick = {
  session: string | null;
  why:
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
 * An anchor beats the automatic match. The automatic match only counts for
 * the directory it was looked up for: a result found for another tab must
 * never be shown in this one. Without a directory there is nothing to match.
 */
export function resolveSession(
  anchored: SessionPick,
  auto: { session: string | null; forCwd: string } | null,
  cwd: string | null,
): SessionPick {
  if (anchored.session) return anchored;
  if (cwd === null || !auto || auto.forCwd !== cwd || !auto.session) {
    return { session: null, why: "none" };
  }
  return { session: auto.session, why: "auto-recent" };
}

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
 * The tab the panel is about: the active tab when it is a terminal. A file
 * tab opened from the panel does not break the binding: the panel stays on
 * the last terminal tab that was active, so clicking a title and reading the
 * file in the middle keeps the list on screen.
 */
export function scopeTabId(
  activeTab: Pick<Tab, "id" | "kind"> | undefined,
  lastTerminalTabId: number | null,
): number | null {
  if (activeTab?.kind === "terminal") return activeTab.id;
  return lastTerminalTabId;
}

/**
 * Transcript not found mid-feed: a session that ALREADY synced keeps its
 * list on screen as "missing" (the transcript went away); a session never
 * seen is just "absent".
 */
export function absentStatus(synced: boolean): "missing" | "absent" {
  return synced ? "missing" : "absent";
}

export const ORIGIN_LABEL: Record<SessionPick["why"], string> = {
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
