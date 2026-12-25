// Owner rule of a Claude session shared by more than one tab, as pure
// functions: who owns a session (the strongest proof), what a claim grants,
// takes or refuses, and how a saved state with duplicates is untangled
// without dropping a tab or a chat. Only terminal tabs take part; ids are
// lowercase and validated; every function hands back the very same tabs
// reference when nothing really changed, or the caller's effect loops.

import { isClaudeSessionId } from "@/modules/terminal/lib/claudeResume";
import {
  collectLeafResumes,
  findLeafCwd,
  findLeafResume,
  hasLeaf,
  leafIds,
  setLeafResume,
} from "@/modules/terminal/lib/panes";
import type { Tab, TerminalTab } from "./useTabs";

export type SessionProof =
  | "processo"
  | "anuncio"
  | "escolha"
  | "ancora"
  | "palpite";

export type SessionClaim = {
  leafId: number;
  session: string;
  proof: SessionProof;
};

export type Cedida = {
  tabId: number;
  session: string;
  ownerTabId: number;
};

type Live = ReadonlyMap<number, string>;

function normSession(value: string | undefined): string | null {
  if (value === undefined || !isClaudeSessionId(value)) return null;
  return value.toLowerCase();
}

// The proof a tab carries for the session: 3 a live claude of its own drives
// it, 2 a pane of it holds the anchor, 1 it only says so. Higher wins, equal
// ranks go to the tab saved first.
function rankOf(tab: TerminalTab, session: string, live: Live): number {
  const anchored = collectLeafResumes(tab.paneTree).some(
    (r) => r.resume.toLowerCase() === session,
  );
  if (!anchored && normSession(tab.sessao) !== session) return 0;
  if (leafIds(tab.paneTree).some((leafId) => live.get(leafId) === session)) {
    return 3;
  }
  return anchored ? 2 : 1;
}

export function ownerOf(
  tabs: ReadonlyArray<Tab>,
  session: string,
  live: Live,
  exceptTabId?: number,
): number | null {
  const target = normSession(session);
  if (target === null) return null;
  let winner: TerminalTab | null = null;
  let winnerRank = 0;
  for (const tab of tabs) {
    if (tab.kind !== "terminal" || tab.id === exceptTabId) continue;
    const rank = rankOf(tab, target, live);
    if (rank > winnerRank) {
      winner = tab;
      winnerRank = rank;
    }
  }
  return winner?.id ?? null;
}

function terminalWithLeaf(
  tabs: ReadonlyArray<Tab>,
  leafId: number,
): TerminalTab | null {
  for (const tab of tabs) {
    if (tab.kind === "terminal" && hasLeaf(tab.paneTree, leafId)) return tab;
  }
  return null;
}

function othersCiting(
  tabs: ReadonlyArray<Tab>,
  claimant: TerminalTab,
  session: string,
  live: Live,
): TerminalTab[] {
  const out: TerminalTab[] = [];
  for (const tab of tabs) {
    if (tab.kind !== "terminal" || tab.id === claimant.id) continue;
    if (rankOf(tab, session, live) > 0) out.push(tab);
  }
  return out;
}

function sameFolderElsewhere(
  tabs: ReadonlyArray<Tab>,
  claimant: TerminalTab,
  leafId: number,
): boolean {
  const cwd = findLeafCwd(claimant.paneTree, leafId) ?? claimant.cwd;
  if (cwd === undefined) return true;
  const folder = cwd.replace(/[\\/]+$/, "");
  for (const tab of tabs) {
    if (tab.kind !== "terminal" || tab.id === claimant.id) continue;
    for (const other of leafIds(tab.paneTree)) {
      const paneCwd = findLeafCwd(tab.paneTree, other) ?? tab.cwd;
      if (paneCwd !== undefined && paneCwd.replace(/[\\/]+$/, "") === folder) {
        return true;
      }
    }
  }
  return false;
}

function withSessao(tab: TerminalTab, sessao: string | undefined): TerminalTab {
  if (sessao === tab.sessao) return tab;
  if (sessao === undefined) {
    const { sessao: _dropped, ...rest } = tab;
    return rest;
  }
  return { ...tab, sessao };
}

function dropSessaoCedida(tab: TerminalTab): TerminalTab {
  if (tab.sessaoCedida === undefined) return tab;
  const { sessaoCedida: _dropped, ...rest } = tab;
  return rest;
}

// Conceder: the claimant shows the session. The anchor follows the claim
// unless the proof already lives in a pane (an anchor) or came from the
// person's own pick.
function grant(
  claimant: TerminalTab,
  claim: SessionClaim,
  session: string,
): TerminalTab {
  const bindsTab =
    claim.leafId === claimant.activeLeafId || claimant.sessao === undefined;
  const bound = bindsTab ? withSessao(claimant, session) : claimant;
  const unmarked =
    bindsTab || claimant.sessaoCedida === session
      ? dropSessaoCedida(bound)
      : bound;
  if (claim.proof === "escolha" || claim.proof === "ancora") return unmarked;
  const paneTree = setLeafResume(unmarked.paneTree, claim.leafId, session);
  if (paneTree === unmarked.paneTree) return unmarked;
  return { ...unmarked, paneTree };
}

// Tomar: the tab that loses the session drops the anchor from every pane
// and falls back to the anchor of its active pane, else the first one left,
// else nothing; the notice of whose session it was stays on the tab.
// Returns null when nothing really changed.
function take(loser: TerminalTab, session: string): TerminalTab | null {
  let changed = false;
  let paneTree = loser.paneTree;
  for (const { leafId, resume } of collectLeafResumes(loser.paneTree)) {
    if (resume.toLowerCase() !== session) continue;
    const next = setLeafResume(paneTree, leafId, null);
    if (next !== paneTree) {
      changed = true;
      paneTree = next;
    }
  }
  const hadSession = normSession(loser.sessao) === session;
  let sessao = loser.sessao;
  if (hadSession) {
    const active = normSession(findLeafResume(paneTree, loser.activeLeafId));
    const firstLeft = collectLeafResumes(paneTree)
      .map((r) => normSession(r.resume))
      .find((s): s is string => s !== null);
    sessao = active ?? firstLeft;
    if (sessao !== loser.sessao) changed = true;
  }
  if (!changed) return null;
  const freed = withSessao(loser, sessao);
  const withTree = paneTree === freed.paneTree ? freed : { ...freed, paneTree };
  if (!hadSession && sessao !== undefined) return withTree;
  return { ...withTree, sessaoCedida: session };
}

// Recusar: the session is alive in the tab that owns it, so the claimant
// only learns whose conversation it is and keeps its own.
function refuse(
  tabs: ReadonlyArray<Tab>,
  claimant: TerminalTab,
  leafId: number,
  session: string,
): Tab[] {
  // Whoever is refused stops naming the session.
  const freed = take(claimant, session) ?? claimant;
  const shows = leafId === freed.activeLeafId || freed.sessao === undefined;
  const marked =
    shows && freed.sessaoCedida !== session
      ? { ...freed, sessaoCedida: session }
      : freed;
  if (marked === claimant) return tabs as Tab[];
  return tabs.map((tab) => (tab.id === claimant.id ? marked : tab));
}

export function claimSession(
  tabs: ReadonlyArray<Tab>,
  claim: SessionClaim,
  live: Live,
): Tab[] {
  const session = normSession(claim.session);
  if (session === null) return tabs as Tab[];
  const claimant = terminalWithLeaf(tabs, claim.leafId);
  if (claimant === null) return tabs as Tab[];

  const others = othersCiting(tabs, claimant, session, live);
  if (others.length > 0) {
    if (claim.proof !== "processo" && claim.proof !== "anuncio") {
      return tabs as Tab[];
    }
    const anyLive = others.some((other) =>
      leafIds(other.paneTree).some((leafId) => live.get(leafId) === session),
    );
    if (anyLive) return refuse(tabs, claimant, claim.leafId, session);
  } else if (claim.proof === "palpite") {
    if (claimant.sessao !== undefined) return tabs as Tab[];
    if (sameFolderElsewhere(tabs, claimant, claim.leafId)) {
      return tabs as Tab[];
    }
  }

  let changed = false;
  const next = tabs.map((tab) => {
    if (tab.kind !== "terminal") return tab;
    if (tab.id === claimant.id) {
      const granted = grant(tab, claim, session);
      if (granted !== tab) changed = true;
      return granted;
    }
    if (!others.some((other) => other.id === tab.id)) return tab;
    const taken = take(tab, session);
    if (taken === null) return tab;
    changed = true;
    return taken;
  });
  return changed ? next : (tabs as Tab[]);
}

export function claudeGone(tabs: ReadonlyArray<Tab>, leafId: number): Tab[] {
  let changed = false;
  const next = tabs.map((tab) => {
    if (tab.kind !== "terminal" || !hasLeaf(tab.paneTree, leafId)) return tab;
    if (tab.activeLeafId !== leafId) return tab;
    if (tab.sessaoCedida === undefined || tab.sessao === undefined) return tab;
    changed = true;
    return dropSessaoCedida(tab);
  });
  return changed ? next : (tabs as Tab[]);
}

/**
 * The person's own hand to start over (etapa 2 do card 7): the only writer
 * that erases the link to a conversation that was not found. The anchor of
 * the pane goes when it names the very conversation asked for (L4: a pane
 * already anchored to another conversation keeps it), and the tab's binding
 * to that same session goes with it; every other tab, pane and binding is
 * left alone. Pure: the caller (useTabs) takes the leaf out of the missing
 * set after the new conversation was actually started.
 */
export function recomecar(
  tabs: ReadonlyArray<Tab>,
  leafId: number,
  session: string,
): Tab[] {
  const target = normSession(session);
  if (target === null) return tabs as Tab[];
  let changed = false;
  const next = tabs.map((tab) => {
    if (tab.kind !== "terminal" || !hasLeaf(tab.paneTree, leafId)) return tab;
    let current = tab;
    if (normSession(findLeafResume(current.paneTree, leafId)) === target) {
      const paneTree = setLeafResume(current.paneTree, leafId, null);
      if (paneTree !== current.paneTree) {
        changed = true;
        current = { ...current, paneTree };
      }
    }
    if (current.sessao?.toLowerCase() === target) {
      changed = true;
      current = withSessao(current, undefined);
    }
    return current;
  });
  return changed ? next : (tabs as Tab[]);
}

// Inside the owner one anchor for the session: the active pane's, else the
// first in tree order.
function keepOneAnchor(dona: TerminalTab, session: string): TerminalTab {
  const anchored = collectLeafResumes(dona.paneTree).filter(
    (r) => r.resume.toLowerCase() === session,
  );
  if (anchored.length <= 1) return dona;
  const keep =
    anchored.find((r) => r.leafId === dona.activeLeafId) ?? anchored[0];
  let paneTree = dona.paneTree;
  for (const r of anchored) {
    if (r.leafId === keep.leafId) continue;
    paneTree = setLeafResume(paneTree, r.leafId, null);
  }
  if (paneTree === dona.paneTree) return dona;
  return { ...dona, paneTree };
}

export function resolveDuplicates(
  tabs: ReadonlyArray<Tab>,
  live: Live,
): { tabs: Tab[]; cedidas: Cedida[] } {
  const cited = new Map<string, number>();
  const perTab = new Set<string>();
  for (const tab of tabs) {
    if (tab.kind !== "terminal") continue;
    // A session a tab names twice (two panes of a split) is one citant:
    // a conflict needs two tabs.
    perTab.clear();
    const sessao = normSession(tab.sessao);
    if (sessao !== null) perTab.add(sessao);
    for (const r of collectLeafResumes(tab.paneTree)) {
      const resume = normSession(r.resume);
      if (resume !== null) perTab.add(resume);
    }
    for (const session of perTab) {
      cited.set(session, (cited.get(session) ?? 0) + 1);
    }
  }
  const conflicts = [...cited.entries()]
    .filter(([, n]) => n > 1)
    .map(([session]) => session);
  const cedidas: Cedida[] = [];
  if (conflicts.length === 0) return { tabs: tabs as Tab[], cedidas };

  const owners = new Map<string, number>();
  for (const session of conflicts) {
    const owner = ownerOf(tabs, session, live);
    if (owner !== null) owners.set(session, owner);
  }

  let changed = false;
  const next = tabs.map((tab) => {
    if (tab.kind !== "terminal") return tab;
    let current = tab;
    for (const session of conflicts) {
      const owner = owners.get(session);
      if (owner === undefined) continue;
      if (tab.id === owner) {
        const kept = keepOneAnchor(current, session);
        if (kept !== current) changed = true;
        current = kept;
      } else if (rankOf(current, session, live) > 0) {
        const taken = take(current, session);
        if (taken !== null) {
          current = taken;
          changed = true;
          cedidas.push({ tabId: tab.id, session, ownerTabId: owner });
        }
      }
    }
    if (current !== tab) changed = true;
    return current;
  });
  return { tabs: changed ? next : (tabs as Tab[]), cedidas };
}
