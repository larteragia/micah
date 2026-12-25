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
import { ownerOf } from "@/modules/tabs/lib/sessionOwner";
import type { Tab, TerminalTab } from "@/modules/tabs/lib/useTabs";

export type SessionPick = {
  session: string | null;
  why:
    | "amarrada"
    | "focused-leaf"
    | "single-anchored"
    | "ambiguous"
    | "live-process"
    | "live-recent"
    | "de-outra-aba"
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
 * What the panel shows of a tab is only the state the owner rule accepted:
 * the notice of another tab's conversation wins over everything; a bound tab
 * shows its binding; an unbound tab shows its own anchors, with the mirror
 * of the Cavalo filling a gap only when the app turned it on. A session the
 * focused pane's claude names is never shown here: the claim has to be
 * granted first, and the grant is what turns into the binding the pick
 * reads. The directory of a tab binds nothing any more (etapa 2 do card
 * aiwork-048-1): a recent session of the folder is nobody's until a claim
 * concedes it.
 */
export function acceptedPick(args: {
  tabId: number | null;
  cedida: { session: string; dona: string | null } | null;
  bound: string | null;
  anchored: SessionPick;
  needsTui: boolean;
  tui: { session: string | null; forCwd: string | null } | null;
  cwd: string | null;
}): SessionPick {
  if (args.tabId === null) return { session: null, why: "none" };
  if (args.cedida !== null) return { session: null, why: "de-outra-aba" };
  if (args.bound !== null) return pickWithMaintenance(boundPick(args.bound));
  return pickWithMaintenance(
    pickWithTuiFallback(args.anchored, args.needsTui, args.tui, args.cwd),
  );
}

type OwnerLookup = (session: string) => number | null;

const isElsewhere = (
  session: string,
  tabId: number | null,
  owner: OwnerLookup | undefined,
): boolean => {
  const dona = owner?.(session) ?? null;
  return dona !== null && dona !== tabId;
};

/** An anchor on a session the owner rule gives to another tab shows nothing here. */
export function anchoredHere(
  pick: SessionPick,
  tabId: number | null,
  owner: OwnerLookup | undefined,
): SessionPick {
  return pick.session !== null && isElsewhere(pick.session, tabId, owner)
    ? { session: null, why: "none" }
    : pick;
}

/** What "Trocar sessão" may offer: never a session of another tab. */
export function offeredSessions(
  sessions: readonly string[],
  tabId: number | null,
  owner: OwnerLookup | undefined,
): string[] {
  return sessions.filter((id) => !isElsewhere(id, tabId, owner));
}

/**
 * The notice of a tab: whose conversation it is. Null while the tab cites
 * none, and null too once the rule finds no dona any more (E6).
 */
export function noticeOf(
  tabs: readonly Tab[],
  tab: TerminalTab | null,
  live: ReadonlyMap<number, string>,
): { session: string; dona: string | null } | null {
  const session = tab?.sessaoCedida;
  if (session === undefined) return null;
  const donaId = ownerOf(tabs, session, live);
  return donaId === null ? null : { session, dona: scopeTabName(tabs, donaId) };
}

/**
 * The mirror of the Cavalo's TUI runs only with the preference on and
 * exactly one terminal of the app named for it.
 */
export function mirrorRuns(tabs: readonly Tab[], enabled: boolean): boolean {
  if (!enabled) return false;
  return (
    tabs.filter(
      (t) => t.kind === "terminal" && isCavaloTuiTab(labelFor(t), "none"),
    ).length === 1
  );
}

/**
 * A session known to be maintenance keeps its pick but takes the maintenance
 * why, replacing the live and automatic ones: only a live why rewrites an
 * anchor, so the housekeeping never anchors a pane, even when it is all
 * there is to follow.
 */
export function pickWithMaintenance(pick: SessionPick): SessionPick {
  if (pick.session !== null && isKnownMaintenance(pick.session)) {
    return { session: pick.session, why: "maintenance" };
  }
  return pick;
}

import { isKnownMaintenance } from "./maintenanceSession";

/**
 * A TUI session of the mirror is the fallback when the tab has no Claude
 * session of its own: the mirror has no cwd to be scoped by, so its auto
 * match is "the newest TUI session", and it only ever fills a gap (a Claude
 * pick, including its honest none, always wins).
 */
export function pickWithTuiFallback(
  claude: SessionPick,
  needsTui: boolean,
  tui: { session: string | null; forCwd: string | null } | null,
  cwd: string | null,
): SessionPick {
  if (
    claude.session === null &&
    needsTui &&
    tui !== null &&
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
 * file in the middle keeps the list on screen. A media tab is a project of its
 * own: while it is active the panel is about no terminal. And when no
 * terminal was ever active (a boot that opened on a file tab), the panel
 * falls to the FIRST terminal in the saved order — "Nenhuma aba de terminal
 * aberta." is only the truth when no terminal exists at all (texto (a) do
 * card 7).
 */
export function scopeTabId(
  activeTab: Pick<Tab, "id" | "kind"> | undefined,
  lastTerminalTabId: number | null,
  tabs?: ReadonlyArray<Tab>,
): number | null {
  if (activeTab?.kind === "terminal") return activeTab.id;
  if (activeTab?.kind === "media") return null;
  if (lastTerminalTabId !== null) return lastTerminalTabId;
  return tabs?.find((t) => t.kind === "terminal")?.id ?? null;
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
 * The Cavalo tab: the gateway TUI of the Cavalo lives on another machine, so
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
  "de-outra-aba": "conversa que é de outra aba",
  "tui-recente": "sessão TUI do Cavalo mais recente (espelho)",
  maintenance: "manutenção de memória",
  none: "sem sessão",
};
