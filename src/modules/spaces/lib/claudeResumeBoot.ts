import {
  isClaudeSessionId,
  queueClaudeResume,
} from "@/modules/terminal/lib/claudeResume";
import {
  collectLeafResumes,
  hasLeaf,
  isLeaf,
  type PaneNode,
  setLeafResume,
} from "@/modules/terminal/lib/panes";
import type { Tab } from "@/modules/tabs/lib/useTabs";
import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";

export type ResumeLeaf = {
  leafId: number;
  spaceId: string;
  sessionId: string;
};

export function collectResumeLeaves(tabs: Tab[]): ResumeLeaf[] {
  const out: ResumeLeaf[] = [];
  const walk = (n: PaneNode, spaceId: string) => {
    if (isLeaf(n)) {
      if (isClaudeSessionId(n.resume)) {
        out.push({ leafId: n.id, spaceId, sessionId: n.resume });
      }
      return;
    }
    for (const c of n.children) walk(c, spaceId);
  };
  for (const t of tabs) {
    if (t.kind === "terminal") walk(t.paneTree, t.spaceId);
  }
  return out;
}

export function dropResumeLeaves(
  tabs: Tab[],
  deadLeafIds: ReadonlySet<number>,
): Tab[] {
  if (deadLeafIds.size === 0) return tabs;
  return tabs.map((t) => {
    if (t.kind !== "terminal") return t;
    let paneTree = t.paneTree;
    for (const leafId of deadLeafIds) {
      paneTree = setLeafResume(paneTree, leafId, null);
    }
    return paneTree === t.paneTree ? t : { ...t, paneTree };
  });
}

/**
 * A tab whose `sessao` names a conversation no pane anchors: the old pruning
 * (out of the boot since the etapa 2) erased the pane's `resume` and left the
 * tab's binding behind (L1). At the boot, such a tab wears its `sessao` again
 * — on the ACTIVE pane only, and only when no pane holds any anchor, so the
 * owner rule and the duplicate separation that ran before keep ruling (a tab
 * that lost its session to the dona has no `sessao` left to wear). A `sessao`
 * one tab already claimed in this same pass is left alone: a failed or
 * skipped separation must not queue one conversation twice. Nor does a
 * `sessao` whose conversation another tab's panes already anchor — `taken`
 * starts seeded with every anchor every tab wears, whatever the saved order.
 */
export function materializarSessao(tabs: ReadonlyArray<Tab>): Tab[] {
  let changed = false;
  const taken = new Set<string>();
  for (const tab of tabs) {
    if (tab.kind !== "terminal") continue;
    for (const r of collectLeafResumes(tab.paneTree))
      taken.add(r.resume.toLowerCase());
  }
  const next = tabs.map((tab) => {
    if (tab.kind !== "terminal") return tab;
    const sessao = tab.sessao;
    if (sessao === undefined || !isClaudeSessionId(sessao)) return tab;
    const key = sessao.toLowerCase();
    if (
      taken.has(key) ||
      collectLeafResumes(tab.paneTree).length > 0 ||
      !hasLeaf(tab.paneTree, tab.activeLeafId)
    )
      return tab;
    taken.add(key);
    const paneTree = setLeafResume(tab.paneTree, tab.activeLeafId, key);
    if (paneTree === tab.paneTree) return tab;
    changed = true;
    return { ...tab, paneTree };
  });
  return changed ? next : (tabs as Tab[]);
}

export type SessionEnd =
  | "finished"
  | "in_task"
  | "user_interrupted"
  | "unknown";

/** One anchor as the backend read it from its transcript. */
export type SessionProbe = {
  session_id: string;
  alive: boolean;
  /** Config dir the transcript lives under; null when not alive. */
  config_dir: string | null;
  cwd: string | null;
  end: SessionEnd;
  permission_mode: string | null;
};

export type ProbeReport = {
  home_default_dir: string | null;
  app_config_dir: string | null;
  can_unset_env: boolean;
  /** Roots the backend could not list (a NAS away, a permission). With one
   * of these, `alive: false` is an unread answer, not an absence. */
  unreadable_roots?: number;
  sessions: SessionProbe[];
};

/**
 * The anchors the backend answered for and did not find in any bank it could
 * read (etapa 2 do card 7). Memory of one app run, like liveSessions: the
 * tab wears the lilás while its leaf is here, with the panel open or closed.
 * Nothing writes it but the boot's answer; the button ("Começar outra
 * conversa") is the only writer that forgets.
 *
 * It is also a store (L5): the tile reads it during the render, so every
 * change bumps a version through `useSyncExternalStore`'s own contract —
 * the lilás lights the moment the boot answers and goes the moment the
 * button's hand succeeds, with no other event to lean on.
 */
const missing = new Set<number>();
let missingVersion = 0;
const missingListeners = new Set<() => void>();

function emitMissing(): void {
  missingVersion++;
  for (const listener of missingListeners) listener();
}

export function missingAnchors(): ReadonlySet<number> {
  return missing;
}

export function subscribeMissingAnchors(listener: () => void): () => void {
  missingListeners.add(listener);
  return () => missingListeners.delete(listener);
}

export function missingAnchorsVersion(): number {
  return missingVersion;
}

/** The tile's read: subscribes once, answers the leaf's cause. */
export function useAncoraAusenteStore(): number {
  return useSyncExternalStore(
    subscribeMissingAnchors,
    missingAnchorsVersion,
    missingAnchorsVersion,
  );
}

/** The person's hand (the button): the link is erased, the warning goes. */
export function forgetMissingAnchor(leafId: number): void {
  if (!missing.delete(leafId)) return;
  emitMissing();
}

export function resetMissingAnchors(): void {
  if (missing.size === 0) return;
  missing.clear();
  emitMissing();
}

/** What the re-asked probe hands the resume door: one leaf the backend
 * found alive, with the flags the boot itself would have queued. */
export type VivoRessonado = {
  leafId: number;
  sessionId: string;
  inTask: boolean;
  plainDefault: boolean;
};

/**
 * The door the re-ask's "alive" goes through, registered by the tabs'
 * autoresume once the app runs: the panel knows the marks and the query,
 * and the tabs module owns the way back (`restoreGate` needs its tabs).
 * Until the door is registered nothing hands over — a trigger can only
 * fire with tabs on screen, which the hook has already seen.
 */
type EntradaRessonancia = (vivos: VivoRessonado[]) => void;
let entrarRessonancia: EntradaRessonancia | null = null;

export function registrarRessonarVivos(
  entrar: EntradaRessonancia | null,
): void {
  entrarRessonancia = entrar;
}

/**
 * The leaves whose boot's missing answer is being asked again right now:
 * a second trigger while one is in flight is the same question — it adds
 * no probe and no hand-over (2f: nunca duas retomadas, sem consulta por
 * render). The mark's own absence makes every later trigger find nothing.
 */
const ressonando = new Set<number>();

/**
 * The boot said "gone from every bank" and the transcript came back with
 * the app open (a NAS mounted, a restored file): the tile would wear the
 * lilás until the next boot (C1). The panel calls this when it finds the
 * leaf's conversation again (its feed left `missing`) or when the person
 * activates a marked tab — for THOSE leaves only, with the boot's own
 * query (`claude_sessions_probe`, batched). Alive with every bank
 * readable: the mark goes (the store emits, the tile relights) and the
 * resume enters by the usual path, once. Inconclusive — `alive: false`
 * with a bank unreadable, an id the backend never answered for, a probe
 * that failed: nothing changes, the boot's doubt stands. No clock of its
 * own and no query without a trigger.
 */
export async function ressonarAncorasAusentes(
  leaves: ReadonlyArray<{ leafId: number; sessionId: string }>,
): Promise<void> {
  const perguntar = leaves.filter(
    (l) => missing.has(l.leafId) && !ressonando.has(l.leafId),
  );
  if (perguntar.length === 0) return;
  for (const l of perguntar) ressonando.add(l.leafId);
  try {
    const probed = await probeAnchors([
      ...new Set(perguntar.map((l) => l.sessionId)),
    ]);
    const unreadable = probed?.report.unreadable_roots ?? 0;
    const vivos: VivoRessonado[] = [];
    for (const l of perguntar) {
      // The person's hand may have erased the mark while the probe ran:
      // the link is the person's to erase, and the door works for the boot's
      // answer only.
      if (!missing.has(l.leafId)) continue;
      const found = probed?.byId.get(l.sessionId);
      if (found?.alive !== true || unreadable !== 0) continue;
      if (missing.delete(l.leafId)) emitMissing();
      vivos.push({
        leafId: l.leafId,
        sessionId: l.sessionId,
        inTask: found.end === "in_task",
        plainDefault:
          found.config_dir === probed?.report.home_default_dir &&
          probed.report.app_config_dir === null,
      });
    }
    if (vivos.length > 0) entrarRessonancia?.(vivos);
  } finally {
    for (const l of perguntar) ressonando.delete(l.leafId);
  }
}

/**
 * How long a restart may stand without its new claude: past it, the button
 * comes back (L2) — a click that went nowhere never takes the button away
 * for good.
 */
export const RECOMECAR_TIMEOUT_MS = 60_000;

type RecomecarTimers = {
  set: (fn: () => void, ms: number) => unknown;
  clear: (id: unknown) => void;
};

const wallTimers: RecomecarTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};
let recomecarTimers: RecomecarTimers = wallTimers;

/** Test seam: hand the store a clock that does not run in real time. */
export function setRecomecarTimersForTests(timers: RecomecarTimers): void {
  recomecarTimers = timers;
}
export function resetRecomecarTimers(): void {
  recomecarTimers = wallTimers;
}

/**
 * The leaves whose restart was asked for and whose new conversation has not
 * begun yet. The button stays while a leaf is here — it goes away when a
 * live claude answers for the leaf, when the click failed, or after
 * RECOMECAR_TIMEOUT_MS with no new claude — and the click reads it first,
 * so a conversation is started once.
 */
const recomecando = new Set<number>();
const recomecandoTimers = new Map<number, unknown>();
let recomecandoVersao = 0;
const recomecandoListeners = new Set<() => void>();

/**
 * Why a leaf's last restart typed nothing (L2), one phrase per leaf: the
 * failure of one tab never stands on another tab's panel. The same version
 * and listeners as `recomecando` — the phrase lands when the button comes
 * back, and the panel reads only the focused tab's leaf's.
 */
const recomecarErros = new Map<number, string>();

/** The phrase this leaf's failed restart left, or null. */
export function recomecarErroOf(leafId: number): string | null {
  return recomecarErros.get(leafId) ?? null;
}

/** The conversation was born (the cure): the phrase goes with the link. */
export function clearRecomecarErro(leafId: number): void {
  if (!recomecarErros.delete(leafId)) return;
  emitRecomecando();
}

function emitRecomecando(): void {
  recomecandoVersao++;
  for (const listener of recomecandoListeners) listener();
}

export function subscribeRecomecando(listener: () => void): () => void {
  recomecandoListeners.add(listener);
  return () => recomecandoListeners.delete(listener);
}

export function recomecandoVersion(): number {
  return recomecandoVersao;
}

export function isRecomecando(leafId: number): boolean {
  return recomecando.has(leafId);
}

/** The click's own hand, before anything is typed: the restart stands, the
 * button lays itself aside, and the ceiling of RECOMECAR_TIMEOUT_MS is
 * armed — no claude novo in time, the button comes back by itself. */
export function noteRecomecando(leafId: number): void {
  // A new attempt on the same leaf forgets the last failure's phrase.
  recomecarErros.delete(leafId);
  if (recomecando.has(leafId)) return;
  recomecando.add(leafId);
  const anterior = recomecandoTimers.get(leafId);
  if (anterior !== undefined) recomecarTimers.clear(anterior);
  recomecandoTimers.set(
    leafId,
    recomecarTimers.set(() => {
      recomecandoTimers.delete(leafId);
      if (recomecando.delete(leafId)) emitRecomecando();
    }, RECOMECAR_TIMEOUT_MS),
  );
  emitRecomecando();
}

function disarmRecomecando(leafId: number): boolean {
  const armado = recomecandoTimers.get(leafId);
  if (armado !== undefined) recomecarTimers.clear(armado);
  recomecandoTimers.delete(leafId);
  return recomecando.delete(leafId);
}

/** The restart failed (L2): the link stays, the button comes back now, and
 * the phrase is kept for this leaf's panel alone. */
export function dropRecomecando(leafId: number, frase?: string): void {
  const antes = recomecarErros.get(leafId);
  if (frase === undefined) recomecarErros.delete(leafId);
  else recomecarErros.set(leafId, frase);
  const falou = recomecarErros.get(leafId) !== antes;
  // The mark comes off and its timer is disarmed in every case — a failure
  // always brings the button back, whatever the phrase did.
  const caiu = disarmRecomecando(leafId);
  if (!falou && !caiu) return;
  emitRecomecando();
}

/** Drops the leaves a live claude now answers for. True when it dropped one:
 * the new conversation began, the button goes away. */
export function dropRecomecandoVivos(
  live: (leafId: number) => string | null,
): boolean {
  let dropped = false;
  for (const leafId of [...recomecando]) {
    if (live(leafId) === null) continue;
    if (disarmRecomecando(leafId)) dropped = true;
  }
  if (dropped) emitRecomecando();
  return dropped;
}

export function resetRecomecando(): void {
  for (const leafId of [...recomecando]) disarmRecomecando(leafId);
  recomecarErros.clear();
  emitRecomecando();
}

type Probed = { report: ProbeReport; byId: Map<string, SessionProbe> };

/** The backend answers for at most this many ids per call. */
const PROBE_BATCH = 64;

/**
 * Ask the backend where each anchor's transcript lives, across every bank
 * it knows. `null` when it did not answer: then nothing is pruned, because
 * a missing answer is not a missing transcript.
 */
async function probeAnchors(sessionIds: string[]): Promise<Probed | null> {
  if (sessionIds.length === 0) return null;
  const byId = new Map<string, SessionProbe>();
  let report: ProbeReport | null = null;
  // The unread roots of the whole answer: each batch lists the banks it
  // knows and counts its own, so a bank unreadable in ANY batch leaves the
  // whole answer in doubt — `alive: false` would be an unread answer, not
  // an absence (2f). `home_default_dir` and `app_config_dir` are the app's
  // one configuration: the first batch's answer is theirs.
  let unreadable = 0;
  try {
    for (let i = 0; i < sessionIds.length; i += PROBE_BATCH) {
      const batch = sessionIds.slice(i, i + PROBE_BATCH);
      const answer = await invoke<ProbeReport>("claude_sessions_probe", {
        ids: batch,
      });
      if (!answer || !Array.isArray(answer.sessions)) return null;
      unreadable += answer.unreadable_roots ?? 0;
      report ??= answer;
      for (const probe of answer.sessions) byId.set(probe.session_id, probe);
    }
  } catch {
    return null;
  }
  if (!report) return null;
  return {
    report: { ...report, unreadable_roots: unreadable },
    byId,
  };
}

/**
 * Boot step: queue the anchors whose transcript exists for the resume on tab
 * activation, and mark the ones gone from every bank the backend could read
 * as missing — never unlinking them (the pod of before is out of the boot):
 * the transcript may come back (a NAS mounted, a restored file), and the
 * anchor is the person's to erase, through the button. Only `alive === false`
 * with every bank readable marks missing: an `alive: false` answered while a
 * bank could not be listed is an unread answer, not a gone conversation, so
 * it queues nothing and warns nothing — the next boot decides again. Panes in
 * non-local (WSL) spaces skip the probe: their transcripts live in the
 * distro's filesystem, out of the backend's reach, and never light the
 * warning.
 */
export async function prepareClaudeResumes(
  tabs: Tab[],
  home: string | null,
  isLocalSpace: (spaceId: string) => boolean,
): Promise<Tab[]> {
  // The tabs the old pruning left with a bare `sessao` wear it again as the
  // active pane's anchor (L1), before anything is probed: the rules that ran
  // before the boot already decided whose session is whose.
  const current = materializarSessao(tabs);
  const leaves = collectResumeLeaves(current);
  if (leaves.length === 0) return current;

  let probed: Probed | null = null;
  if (home) {
    const localIds = [
      ...new Set(
        leaves.filter((l) => isLocalSpace(l.spaceId)).map((l) => l.sessionId),
      ),
    ];
    probed = await probeAnchors(localIds);
  }
  const unreadable = probed?.report.unreadable_roots ?? 0;

  for (const l of leaves) {
    const found = isLocalSpace(l.spaceId) ? probed?.byId.get(l.sessionId) : undefined;
    // An id the backend never answered for is never read as dead, and a
    // `alive: false` it answered while a bank stood unreadable is
    // inconclusive: the conversation may live in the bank that failed.
    if (found?.alive === false && unreadable === 0) {
      if (!missing.has(l.leafId)) {
        missing.add(l.leafId);
        emitMissing();
      }
      continue;
    }
    // Queued again: whether the transcript is back or the answer was never
    // conclusive, the cause of the warning is gone either way.
    if (missing.delete(l.leafId)) emitMissing();
    queueClaudeResume(l.leafId, l.sessionId, {
      inTask: found?.end === "in_task",
      // A WSL tab keeps the plain replay of before: its transcripts live in
      // the distro, where this backend cannot read a bank to compare with.
      plainDefault:
        !isLocalSpace(l.spaceId) ||
        (found?.alive === true &&
          found.config_dir === probed?.report.home_default_dir &&
          probed.report.app_config_dir === null),
    });
  }
  return current;
}
