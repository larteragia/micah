// Bringing each tab's Claude back with nobody at the keyboard.
//
// The backend does the delicate part (which bank, which keys, which screen
// is a dialog): this hook only decides WHEN a leaf is handed over and keeps
// each anchor a single shot.
//   - boot: one status call for every tab (where the backend also learns
//     each bank's launcher from the live Claudes), then a live Claude stuck
//     on a known screen has it answered, then every cold tab with an
//     anchored conversation resumes one at a time, each link of the queue
//     capped at 12 s: a shepherd that hangs (an unknown screen, long work)
//     releases the next tab and keeps going alone in the backend, so the
//     work goes on even if nobody ever clicks the tab. A tab whose folder
//     is still missing (a NAS coming up) waits OUTSIDE the chain, under the
//     boot's single folder watcher;
//   - activation: a warm tab with an anchor still owing resumes.
// A session alive with its Claude is never typed into.
//
// When the server of the tabs goes down with the app open, every client ends
// with it: instead of closing the panes (the tabs and their anchors would be
// gone for good), each one is opened again on the new server and its
// conversation resumed.

import {
  claudeResumeCommand,
  clearClaudeResume,
  isClaudeSessionId,
  peekClaudeResume,
  queueClaudeResume,
} from "@/modules/terminal/lib/claudeResume";
import {
  findLeafResume,
  indexLeafAbas,
  leafIds,
} from "@/modules/terminal/lib/panes";
import {
  registrarRessonarVivos,
  type VivoRessonado,
} from "@/modules/spaces/lib/claudeResumeBoot";
import {
  respawnSession,
  submitToLeaf,
  warmLeafSession,
  whenSessionReady,
  writeToSession,
} from "@/modules/terminal/lib/useTerminalSession";
import { invoke } from "@tauri-apps/api/core";
import { useEffect } from "react";
import {
  abaTargets,
  leavesOwing,
  queueOrder,
  type Owing,
} from "./abaAutoresumePlan";
import {
  esperarPastas,
  pastaExisteLogo,
  resetEsperarPastasForTests,
} from "./esperarPastas";
import { type AbaStatus, restoreGate } from "./abaGate";
import type { Tab } from "./useTabs";

/** Leaves already handed over in this app run: each anchor is a single shot. */
const inFlight = new Set<number>();
/** Boot resumes go one at a time: each waits for the one before it. */
let bootChain: Promise<void> = Promise.resolve();
/** The ceiling of ONE link of the boot queue, gate, terminal and shepherd
 * included: a link still running past it (a Claude that never reaches its
 * ready screen — the backend watches 120 s) releases the next tab instead
 * of holding every cold tab behind it. */
const ELO_MS = 12_000;
/** The exit codes the backend sends when a tab's client ended because the
 * server went down, or because only the client went away. */
const EXIT_SERVER_LOST = 250;
const EXIT_CLIENT_LOST = 251;
/** The aba keys this app run already asked the backend about. */
const sweptKeys = new Set<string>();
/** The tabs of the render in course (C1): the re-asked probe's hand-over
 * reads off them which leaves still exist, with which anchor. */
let tabsAgora: ReadonlyArray<Tab> = [];
/** The leaves this app run already handed over through the re-asked probe's
 * door (C1): one answer per leaf, and a second — or the same one twice,
 * while the first hand-over still walks the chain — adds nothing. */
const ressonadas = new Set<number>();
/** The leaves that still owe a resume RIGHT NOW, refreshed from the live
 * tabs on every render and at every sweep. The folder watcher's enqueue
 * reads it: a tab closed, or a conversation switched, while its folder was
 * missing owes nothing anymore and never gets a phantom pane. */
let devendoAgora = new Set<number>();

function indexDevendo(tabs: ReadonlyArray<Tab>): void {
  devendoAgora = new Set(leavesOwing(tabs, "any").map((o) => o.leafId));
}

function take(leafId: number): boolean {
  if (inFlight.has(leafId)) return false;
  inFlight.add(leafId);
  return true;
}

/** The resume of a tab with no tmux (Windows, WSL, blocks): the plain
 * replay of before, and only for an anchor the backend placed in the bank
 * `claude` uses there. */
async function plainResume(target: Owing): Promise<void> {
  const pending = peekClaudeResume(target.leafId);
  clearClaudeResume(target.leafId);
  if (!pending?.plainDefault) return;
  const command = claudeResumeCommand(pending.sessionId);
  if (command === null) return;
  await whenSessionReady(target.leafId, 8000);
  if (target.blocks) submitToLeaf(target.leafId, command);
  else writeToSession(target.leafId, `${command}\r`);
}

/**
 * Hand one leaf to the backend. A cold tab has no PTY yet: it is opened
 * first (the client creates or attaches the aba session), and the resume
 * waits for its own end — the queue caps the whole link at 12 s
 * (`eloDaFila`). A warm tab is handed over at once: the client may still be
 * creating the session.
 */
async function restore(target: Owing): Promise<void> {
  const pending = peekClaudeResume(target.leafId);
  if (!pending) return;
  if (target.key === null) {
    await plainResume(target);
    return;
  }
  const gate = await restoreGate(target.key);
  if (gate.state !== "free") {
    // The session outlived the app with its Claude: the reattach shows the
    // live context, so no replay. No answer in time: hands off all the same.
    if (gate.state === "live") clearClaudeResume(target.leafId);
    return;
  }
  clearClaudeResume(target.leafId);
  if (target.cold) {
    // The closed-tab guard, read again at opening time: a tab closed (or a
    // conversation switched) while it waited for its turn — the ceilings of
    // the links before it included — owes nothing anymore, so no phantom
    // pane is raised and no keystroke is typed into it.
    if (!devendoAgora.has(target.leafId)) return;
    // Nobody is looking at a cold tab: if its client ends while it is still
    // cold, this is the only place that can open it again.
    const warm = await warmLeafSession(
      target.leafId,
      target.cwd,
      target.blocks,
      (code) =>
        void abaAfterExit(
          target.leafId,
          target.key ?? "",
          pending.sessionId,
          code,
        ),
    );
    if (!warm) return;
  }
  // Not waited for the session to be "ready": that signal is the shell's
  // own, and it never crosses tmux. The shepherd waits for the session and
  // its idle prompt itself.
  await invoke("pty_aba_resume", {
    key: target.key,
    session: pending.sessionId,
    wait: target.cold,
  }).catch(() => null);
}

/**
 * One link of the boot queue: the hand-over raced against `ELO_MS`. Ended
 * or not, when the ceiling wins the next tab goes and this shepherd keeps
 * running alone in the backend — its per-aba lock already keeps two
 * shepherds off one key. An error settles the link all the same (one bad
 * elo never stops the queue), and the clock itself is cleared when the
 * link ends first, so no timer hangs on the queue.
 */
function eloDaFila(target: Owing): Promise<void> {
  let soltar = (): void => {};
  const teto = new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ELO_MS);
    soltar = () => {
      clearTimeout(t);
      resolve();
    };
  });
  void restore(target).then(soltar, soltar);
  return teto;
}

/**
 * A tab's client ended. When the server went down (250) or only the client
 * went away (251), the tab is opened again on the server the unit brought
 * back and its anchor is resumed, cut turn or not. Any other end is the
 * person closing the shell: `close` does what it always did.
 */
export async function abaAfterExit(
  leafId: number,
  key: string,
  anchor: string | null,
  code: number,
  close: () => void = () => {},
): Promise<void> {
  if (code !== EXIT_SERVER_LOST && code !== EXIT_CLIENT_LOST) {
    close();
    return;
  }
  const session = isClaudeSessionId(anchor) ? anchor : null;
  inFlight.delete(leafId);
  await respawnSession(leafId);
  if (session === null) return;
  await invoke("pty_aba_resume", {
    key,
    session,
    wait: true,
  }).catch(() => null);
}

/**
 * The sweep of the tabs this app run has not asked about yet. Resolves when
 * the backend has answered for them: that answer is where each bank's
 * launcher is learned from the live Claudes, so no resume may be built
 * before it. Then EVERY cold leaf with an anchored conversation joins the
 * boot queue — cut turns first — one at a time (`abaBootQueue`); leaves
 * whose folder is still missing wait outside the chain (`esperarPastas`).
 */
export async function abaBootSweep(tabs: ReadonlyArray<Tab>): Promise<void> {
  // Fresh debt first: everything below, the watcher's enqueue included,
  // decides against the tabs of this moment.
  indexDevendo(tabs);
  const targets = abaTargets(tabs).filter((t) => !sweptKeys.has(t.key));
  const keys = [...new Set(targets.map((t) => t.key))];
  for (const key of keys) sweptKeys.add(key);
  let status: AbaStatus[] | null = null;
  if (keys.length > 0) {
    try {
      status = await invoke<AbaStatus[]>("pty_aba_status", { keys });
    } catch {
      status = null;
    }
  }
  if (status) {
    const answered = new Set<string>();
    for (const target of targets) {
      const answer = status[keys.indexOf(target.key)];
      if (!answer?.session) continue;
      // Alive with its Claude: the reattach shows the live context and
      // there is nothing to replay.
      if (!answer.claude) continue;
      clearClaudeResume(target.leafId);
      // Parked on a known screen (a resume the app was closed in the
      // middle of, a session recovered by hand): have it answered, once
      // per session.
      if (answered.has(target.key)) continue;
      answered.add(target.key);
      await invoke<string>("pty_aba_answer", { key: target.key }).catch(
        () => null,
      );
    }
  }
  const enfileirar = (prontas: Owing[]): void => {
    for (const target of queueOrder(prontas)) {
      // The watcher hands over leaves captured earlier: a tab closed or a
      // conversation switched since owes nothing anymore.
      if (!devendoAgora.has(target.leafId)) continue;
      if (!take(target.leafId)) continue;
      bootChain = bootChain.then(() => eloDaFila(target));
    }
  };
  // Two phases: a folder that exists NOW sends its tabs into the chain at
  // once, the batch decided inside a short window so no ready resume waits
  // behind a mount that never answers. Tabs of folders still missing go to
  // the boot's single watcher; if their folder shows up inside the shared
  // deadline they join the END of this same chain, their cut turns first.
  const alvos = leavesOwing(tabs, "cold-anchor").filter(
    (t) => !inFlight.has(t.leafId),
  );
  // ONE classification question per folder, however many tabs share it;
  // answers are read in `alvos` order, so the saved order reaches the queue
  // instead of the order the answers happened to arrive in.
  const porPasta = new Map<string, Promise<boolean>>();
  const decidido = alvos.map((target) => {
    if (target.cwd === undefined) return Promise.resolve(true);
    const feita = porPasta.get(target.cwd);
    if (feita) return feita;
    const nova = pastaExisteLogo(target.cwd);
    porPasta.set(target.cwd, nova);
    return nova;
  });
  // Bounded by the classification window: no ready resume waits behind a
  // mount that never answers.
  const respostas = await Promise.all(decidido);
  const prontas: Owing[] = [];
  const esperando: Owing[] = [];
  alvos.forEach((target, i) => {
    (respostas[i] ? prontas : esperando).push(target);
  });
  enfileirar(prontas);
  void esperarPastas(esperando, enfileirar).catch(() => {});
}

/** The boot queue: resolved when every link already chained has ended or
 * been released by its ceiling — a shepherd released past `ELO_MS` keeps
 * going outside it. Nobody in the app awaits this today; the tests do, to
 * hold the boot to its own promises. */
export function abaBootQueue(): Promise<void> {
  return bootChain;
}

/** The warm tabs that still owe a resume: each handed over once. */
export function abaResumeWarm(tabs: ReadonlyArray<Tab>): void {
  for (const target of leavesOwing(tabs, "warm")) {
    if (!take(target.leafId)) continue;
    void restore(target);
  }
}

/**
 * Registers the re-asked probe's door on this module (idempotent). Kept out
 * of the hook so the seam stands alone: the panel re-asks the boot's
 * missing answer (claudeResumeBoot), and what comes back alive enters the
 * resume by this door — the usual path, with its own gate and its once.
 */
export function abaRegistrarRessonancia(): void {
  registrarRessonarVivos(abaRessonorVivos);
}

/** Whether a leaf of the tabs of this moment still anchors this session
 * (C1): the tab may have closed, or the conversation moved, while the
 * probe ran — neither leaf is this answer's to resume. */
function aindaAncorada(leafId: number, sessionId: string): boolean {
  for (const tab of tabsAgora) {
    if (tab.kind !== "terminal") continue;
    if (!leafIds(tab.paneTree).includes(leafId)) continue;
    const resume = findLeafResume(tab.paneTree, leafId);
    return resume?.toLowerCase() === sessionId.toLowerCase();
  }
  return false;
}

/**
 * The re-asked probe said alive (C1): the pending resume is queued again —
 * only for a leaf of this moment that still anchors this conversation and
 * that this door has not handed over yet — and the resume enters by the
 * usual path: the boot chain for a cold leaf, the warm hand-over for the
 * rest. The gate (`restoreGate`, inside `restore`) is what refuses a
 * session alive with its Claude, and `take` keeps every hand-over a
 * single shot of this app run.
 */
export function abaRessonorVivos(vivos: VivoRessonado[]): void {
  let entrou = false;
  for (const vivo of vivos) {
    if (ressonadas.has(vivo.leafId)) continue;
    if (inFlight.has(vivo.leafId)) continue;
    if (!aindaAncorada(vivo.leafId, vivo.sessionId)) continue;
    ressonadas.add(vivo.leafId);
    queueClaudeResume(vivo.leafId, vivo.sessionId, {
      inTask: vivo.inTask,
      plainDefault: vivo.plainDefault,
    });
    entrou = true;
  }
  if (!entrou) return;
  void abaBootSweep(tabsAgora).then(() => abaResumeWarm(tabsAgora));
}

export function useAbaAutoresume(tabs: Tab[]): void {
  // The tabs of this moment: the re-asked probe's hand-over reads them.
  tabsAgora = tabs;
  // The re-ask's door is this module's; the panel needs only the marks.
  abaRegistrarRessonancia();
  // Feeds pty_open for this commit's spawns; idempotent, also called by App.
  indexLeafAbas(tabs);
  // Refreshes who still owes a resume; the watcher's enqueue reads it.
  indexDevendo(tabs);
  useEffect(() => {
    // The tabs of a boot arrive after the first render: the sweep follows
    // every tab this run has not asked about yet, and no resume of a warm
    // tab goes before the launchers are learned.
    void abaBootSweep(tabs).then(() => abaResumeWarm(tabs));
  }, [tabs]);
}

/** Whether a leaf is still waiting for its hand-over in this app run. */
export function resumeInFlight(leafId: number): boolean {
  return inFlight.has(leafId);
}

/** Test seam: the module-level state of one app run. */
export function resetAbaAutoresumeForTests(): void {
  inFlight.clear();
  bootChain = Promise.resolve();
  sweptKeys.clear();
  devendoAgora = new Set();
  tabsAgora = [];
  ressonadas.clear();
  registrarRessonarVivos(null);
  resetEsperarPastasForTests();
}

/** Test seam: hand the module the tabs of this moment, as the render would. */
export function setTabsAgoraForTests(tabs: ReadonlyArray<Tab>): void {
  tabsAgora = tabs;
}
