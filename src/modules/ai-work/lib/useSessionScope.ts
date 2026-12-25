/**
 * Binds the open tab to the Claude session AI at Work follows, through the
 * owner rule (lib/sessionOwner.ts). Nothing here writes a binding directly:
 * the focused pane's Claude is asked for, its answer is a claim, and the
 * pick the panel shows is only the state the rule accepted (lib/sessionPick
 * acceptedPick). The directory of a tab binds nothing: a recent session of
 * the folder is nobody's until a claim concedes it, so two tabs in one
 * folder settle by the rule, not by who looked first.
 */

import { liveLeaves, noteLive } from "@/modules/tabs/lib/liveSessions";
import type { SessionClaim } from "@/modules/tabs/lib/sessionOwner";
import { ptyIdForLeaf } from "@/modules/terminal";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { isKnownMaintenance, pickRealSession } from "./maintenanceSession";
import {
  acceptedPick,
  anchoredHere,
  pickAnchoredSession,
  type SessionPick,
} from "./sessionPick";

/**
 * A TUI session of the mirror: the same listing the Rust command returns,
 * with the channel so only the TUI itself is ever picked (the mirror carries
 * every channel's sessions).
 */
export type TuiRecentSession = {
  session_id: string;
  mtime_ms: number;
  size_bytes: number;
  channel_type: string | null;
  created_at: string | null;
  last_activity_ms: number;
};

/** The newest TUI session of the mirror; null with no mirror or none in it. */
export async function recentTuiSession(): Promise<string | null> {
  const res = await invoke<TuiRecentSession[]>("cavalo_session_recent", {
    limit: LOOKUP_LIMIT,
  });
  for (const session of res) {
    if (session.channel_type === "tui") return session.session_id;
  }
  return null;
}

export type TabScope = {
  tabId: number | null;
  /** The tab's name as the tab lists show it (lib/sessionPick.ts: scopeTabName). */
  tabTitle: string | null;
  activeLeafId: number | null;
  /** Directory of the focused pane, else of the tab. */
  cwd: string | null;
  anchoredLeaves: ReadonlyArray<{ leafId: number; resume: string }>;
  visibleLeafIds: ReadonlyArray<number>;
  resolveLeafResume: (leafId: number) => string | null;
  /** The session this tab is bound to, or null while the tab has none. */
  tabSessao: string | null;
  /** The notice of whose conversation this tab shows, with the dona's name
   * resolved against the tabs and the live leaves. Null while the tab cites
   * none, and null too when the dona is gone: the panel then says the tab
   * has no session instead of naming a ghost. */
  cedida: { session: string; dona: string | null } | null;
  /** Settles one claim of a session by the owner rule. */
  claimSession?: (claim: SessionClaim) => void;
  /** The claude of a pane ended: hands the tab back to its own session. */
  claudeGone?: (leafId: number) => void;
  /** ownerOf bound to the app's tabs and the live snapshot: which tab owns
   * a session, so a chooser never offers another tab's conversation. */
  ownerOf?: (session: string) => number | null;
  /** The restart the button asked for is still standing on this tab: the
   * button stays until the new conversation begins, never before. */
  recomecando?: boolean;
  /** Why the last attempt to start THIS tab's leaf's new conversation typed
   * nothing (L2): the link stayed and the button is back — one short phrase,
   * resolved from the session the panel shows, per leaf. */
  recomecarErroDe?: (session: string | null) => string | null;
  /** The person's hand: starts a new conversation where the session the
   * notice names lived (etapa 2 do card 7). */
  onRecomecar?: (session: string) => void;
  /** A live claude of THIS tab demonstrably drives the session (the
   * process-grade proof of liveSessions): its conversation is being born and
   * has no transcript yet — never a lost one (etapa 2d). Read at render time;
   * the panel's own clock re-renders it, and a claude that died without ever
   * writing hands the notice back. */
  sessaoVivaDe?: (session: string | null) => boolean;
  /** The mirror of the Cavalo's TUI is on for this tab (the app turns it on
   * with the preference and this being the only Cavalo-named terminal). */
  espelhoTui: boolean;
};

export type RecentSession = {
  session_id: string;
  mtime_ms: number;
  size_bytes: number;
};

/** The Claude CLI at the terminal of a pane, as the host read it. */
export type ClaudeProcess = {
  pid: number;
  /** Session named on the command line; null when the CLI picks its own. */
  session: string | null;
  /**
   * The session the harness says the CLI drives now, from its own registry of
   * live processes (read by the host, verified against the process's start
   * time): it follows a `/clear` and a resume made inside the TUI, where the
   * command line keeps the one the CLI was started with. Absent when the host
   * or the harness does not say.
   */
  driving?: string | null;
  /** Its `CLAUDE_CONFIG_DIR`: the transcripts live under `<config_dir>/projects`. */
  config_dir: string | null;
  /** When the process started, in epoch milliseconds. */
  started_ms: number;
};

export const RESOLVE_RETRY_MS = 5000;
export const RESOLVE_RECHECK_MS = 20000;
/** How often the terminal of the pane is asked for its Claude: no disk, one walk of the job's processes. */
export const LIVE_RECHECK_MS = 5000;
/** A CLI that picks its own session has written no line for a moment after it starts: asked again until it has. */
export const LIVE_WAIT_MS = 1000;
/** The start of a process is known to the second and its file times to the millisecond. */
const START_SLACK_MS = 5000;

/**
 * The listing's own ceiling (claude_session.rs HARD_LIMIT): a burst of
 * extractor sessions between two real writes must not push the real one out
 * of the window the maintenance filter reads.
 */
const LOOKUP_LIMIT = 50;

/**
 * The sessions of a directory, newest first, as the host lists them. The
 * window over their ages is the caller's, read off the mtimes here on the
 * client: never the host's written-since filter, which drops the sessions
 * born headless. The watch reads this for the glow of a tab the panel is
 * not reading; it binds nothing.
 */
export async function recentSessionsOf(cwd: string): Promise<RecentSession[]> {
  return invoke<RecentSession[]>("claude_sessions_recent", {
    cwd,
    limit: LOOKUP_LIMIT,
    // A session another pane's live Claude is writing never feeds the
    // automatic match: the directory's newest file can be another tab's
    // conversation (incident of 19/12), and the host drops it.
    excludeLive: true,
  });
}

/** The Claude CLI in the foreground of a pane; null when the pane runs none. */
export async function claudeOfPane(
  leafId: number,
): Promise<ClaudeProcess | null> {
  const ptyId = ptyIdForLeaf(leafId);
  if (ptyId === null) return null;
  return (
    (await invoke<ClaudeProcess | null>("pty_claude_process", { id: ptyId })) ??
    null
  );
}

/**
 * The session the CLI of the pane is writing: the newest of its directory
 * written since the process started, under its own config dir only, that was
 * not born headless (the host drops those: a tool's `claude -p` in the same
 * folder is no session of the pane's CLI). Null while it has written none.
 * Asked only when neither the harness's registry nor the command line names
 * which session the CLI drives.
 */
export async function sessionWrittenBy(
  cwd: string,
  live: ClaudeProcess,
): Promise<string | null> {
  const res = await invoke<RecentSession[]>("claude_sessions_recent", {
    cwd,
    limit: LOOKUP_LIMIT,
    configDir: live.config_dir ?? undefined,
    writtenSinceMs: live.started_ms - START_SLACK_MS,
  });
  return pickRealSession(res);
}

export type Lookup = (cwd: string) => Promise<string | null>;

export type Timers = {
  setTimeout: (fn: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
};

export type Resolution = {
  /** The most recent session of the directory being looked up, or null. */
  session: string | null;
  /** Directory the session above was looked up for. */
  forCwd: string | null;
  resolving: boolean;
};

/**
 * Keeps one lookup fresh outside React so the timing can be tested: a
 * lookup left behind by a change never blocks or schedules anything. The
 * mirror of the Cavalo's TUI is its one user now: "the newest TUI session"
 * on the same cadence the directory lookup used to have.
 */
export class ScopeResolver {
  private readonly lookup: Lookup;
  private readonly timers: Timers;
  private readonly listeners = new Set<() => void>();
  private cwd: string | null = null;
  private alive = 0;
  private timer = 0;
  private resolution: Resolution = {
    session: null,
    forCwd: null,
    resolving: false,
  };

  constructor(lookup: Lookup, timers: Timers = window) {
    this.lookup = lookup;
    this.timers = timers;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): Resolution => this.resolution;

  start(cwd: string): void {
    if (this.cwd === cwd) return;
    this.stop();
    this.cwd = cwd;
    const alive = ++this.alive;
    let found = false;
    const run = async () => {
      if (alive !== this.alive) return;
      this.set({ ...this.resolution, resolving: true });
      try {
        const session = await this.lookup(cwd);
        if (alive !== this.alive) return;
        found = session !== null;
        this.set({ session, forCwd: cwd, resolving: false });
      } catch {
        if (alive !== this.alive) return;
        found = false;
        this.set({ session: null, forCwd: cwd, resolving: false });
      } finally {
        // Only the lookup still on screen owns the flag and the next run:
        // one left behind by a directory change must not block the new one.
        if (alive === this.alive) {
          this.timer = this.timers.setTimeout(
            () => void run(),
            found ? RESOLVE_RECHECK_MS : RESOLVE_RETRY_MS,
          );
        }
      }
    };
    void run();
  }

  stop(): void {
    this.alive++;
    this.cwd = null;
    this.timers.clearTimeout(this.timer);
    this.set({ session: null, forCwd: null, resolving: false });
  }

  private set(next: Resolution): void {
    this.resolution = next;
    for (const listener of this.listeners) listener();
  }
}

export type LiveLookups = {
  /** The Claude CLI at the terminal of a pane; null when the pane runs none. */
  process: (leafId: number) => Promise<ClaudeProcess | null>;
  /** The session that CLI has written since it started; null while it has written none. */
  written: (cwd: string, live: ClaudeProcess) => Promise<string | null>;
};

export type LiveWhy = "live-process" | "live-recent";

export type LiveResolution = {
  /** The pane the CLI was read from, or null when no pane is on screen. */
  leafId: number | null;
  /** The session the Claude of that pane drives, when known. */
  session: string | null;
  /** How it is known: named on the command line, or written since the process started. */
  why: LiveWhy | null;
};

const NO_LIVE: LiveResolution = { leafId: null, session: null, why: null };

/**
 * Keeps "the session the Claude of this pane drives" fresh for one pane at
 * a time, outside React so the timing can be tested. The pane's terminal is
 * asked every few seconds; the disk is read only while a CLI is there and
 * neither its registry nor its command line names a session.
 */
export class LiveResolver {
  private readonly lookups: LiveLookups;
  private readonly timers: Timers;
  private readonly listeners = new Set<() => void>();
  private leafId: number | null = null;
  private cwd: string | null = null;
  private alive = 0;
  private timer = 0;
  private resolution: LiveResolution = NO_LIVE;
  /** Told every answer that came, changed or not, and never a lookup that
   * failed. A claim is made of an answer: made of the state on screen it
   * would repeat, at any redraw, what the pane no longer runs. */
  onAnswer: ((answer: LiveResolution) => void) | null = null;

  constructor(
    lookups: LiveLookups = {
      process: claudeOfPane,
      written: sessionWrittenBy,
    },
    timers: Timers = window,
  ) {
    this.lookups = lookups;
    this.timers = timers;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): LiveResolution => this.resolution;

  start(leafId: number, cwd: string): void {
    if (this.leafId === leafId && this.cwd === cwd) return;
    this.stop();
    this.leafId = leafId;
    this.cwd = cwd;
    const alive = ++this.alive;
    const run = async () => {
      if (alive !== this.alive) return;
      let wait = LIVE_RECHECK_MS;
      const next: LiveResolution = { leafId, session: null, why: null };
      let answered = true;
      try {
        const live = await this.lookups.process(leafId);
        if (alive !== this.alive) return;
        // What the CLI drives now comes from the harness's registry, before
        // what its command line named at its start (measured 21/12: the
        // registry follows a `/clear` and a resume; the command line does not).
        const drives = live?.driving || live?.session || null;
        if (drives) {
          next.session = drives;
          next.why = "live-process";
        } else if (live) {
          const written = await this.lookups.written(cwd, live);
          if (alive !== this.alive) return;
          if (written !== null) {
            next.session = written;
            next.why = "live-recent";
          } else {
            wait = LIVE_WAIT_MS;
          }
        }
      } catch {
        // A lookup that failed says nothing of the pane.
        answered = false;
      }
      if (alive !== this.alive) return;
      this.timer = this.timers.setTimeout(() => void run(), wait);
      if (answered) this.onAnswer?.(next);
      const now = this.resolution;
      if (
        now.leafId === next.leafId &&
        now.session === next.session &&
        now.why === next.why
      ) {
        return;
      }
      this.resolution = next;
      for (const listener of this.listeners) listener();
    };
    void run();
  }

  stop(): void {
    this.alive++;
    this.leafId = null;
    this.cwd = null;
    this.timers.clearTimeout(this.timer);
    if (this.resolution === NO_LIVE) return;
    this.resolution = NO_LIVE;
    for (const listener of this.listeners) listener();
  }
}

/**
 * What one answer about a pane makes the app do: a process-grade id is noted
 * live and claimed as a process, one read off what the CLI wrote is only a
 * guess, and a pane that stopped naming the session this same reader noted
 * is cleared. `noted` is that memory: a proof that came from elsewhere (the
 * shell's announcement, on a host whose processes cannot be read) is not
 * this reader's to erase. Memory housekeeping claims nothing.
 */
export function settleLive(
  answer: LiveResolution,
  noted: Map<number, string>,
  apply: Pick<TabScope, "claimSession" | "claudeGone">,
): void {
  const { leafId, session, why } = answer;
  if (leafId === null) return;
  const before = noted.get(leafId);
  const id = session?.toLowerCase() ?? null;
  if (before !== undefined && (id !== before || why !== "live-process")) {
    noted.delete(leafId);
    if (liveLeaves().get(leafId) === before) {
      noteLive(leafId, null, "pty");
      apply.claudeGone?.(leafId);
    }
  }
  if (id === null || apply.claimSession === undefined) return;
  if (isKnownMaintenance(id)) return;
  if (why === "live-process") {
    noted.set(leafId, id);
    noteLive(leafId, id, "pty");
    apply.claimSession({ leafId, session: id, proof: "processo" });
  } else if (why === "live-recent") {
    apply.claimSession({ leafId, session: id, proof: "palpite" });
  }
}

export function useSessionScope(
  scope: TabScope,
  active: boolean,
): { pick: SessionPick; resolving: boolean } {
  const { activeLeafId, anchoredLeaves, visibleLeafIds, resolveLeafResume } =
    scope;
  const bound = scope.tabSessao;
  const cwd = scope.cwd;
  const ownerOf = scope.ownerOf;
  const anchored = useMemo<SessionPick>(() => {
    if (scope.tabId === null) return { session: null, why: "none" };
    const pick = pickAnchoredSession({
      activeLeafId,
      resolveLeafResume,
      anchoredLeaves: [...anchoredLeaves],
      visibleLeafIds: [...visibleLeafIds],
    });
    return anchoredHere(pick, scope.tabId, ownerOf);
  }, [
    ownerOf,
    scope.tabId,
    activeLeafId,
    anchoredLeaves,
    visibleLeafIds,
    resolveLeafResume,
  ]);

  // The Claude of the focused pane is asked for while the tab is on screen.
  // Its answer is never a pick: a process-grade answer is noted live and
  // claimed as a process, what the CLI wrote is a guess claimed as palpite,
  // and the grant of the rule is what the panel shows next.
  const liveRef = useRef<LiveResolver | null>(null);
  if (!liveRef.current) liveRef.current = new LiveResolver();
  const liveResolver = liveRef.current;
  const paneOnScreen =
    active && activeLeafId !== null && cwd !== null && scope.tabId !== null;
  useEffect(() => {
    if (paneOnScreen && activeLeafId !== null && cwd !== null) {
      liveResolver.start(activeLeafId, cwd);
    } else {
      liveResolver.stop();
    }
    return () => liveResolver.stop();
  }, [liveResolver, paneOnScreen, activeLeafId, cwd]);

  // One claim per answer, never per redraw: a refused pane asks again at the
  // next answer, and an answer already old never undoes a newer binding.
  const { claimSession, claudeGone } = scope;
  const notedRef = useRef<Map<number, string>>(new Map());
  useEffect(() => {
    liveResolver.onAnswer = (answer) =>
      settleLive(answer, notedRef.current, { claimSession, claudeGone });
    return () => {
      liveResolver.onAnswer = null;
    };
  }, [liveResolver, claimSession, claudeGone]);

  // A tab with no session of its own takes the one its anchor names, when no
  // other tab names it too (the rule refuses the claim otherwise).
  const anchorClaim =
    active && bound === null && scope.cedida === null ? anchored.session : null;
  useEffect(() => {
    if (anchorClaim === null || activeLeafId === null) return;
    if (isKnownMaintenance(anchorClaim)) return;
    claimSession?.({
      leafId: activeLeafId,
      session: anchorClaim,
      proof: "ancora",
    });
  }, [anchorClaim, activeLeafId, claimSession]);

  // The mirror of the Cavalo's TUI fills the gap of an unbound tab with no
  // anchor of its own, and only while the app turned it on for this tab.
  const tuiRef = useRef<ScopeResolver | null>(null);
  if (!tuiRef.current) tuiRef.current = new ScopeResolver(recentTuiSession);
  const tuiResolver = tuiRef.current;
  const needsTui =
    active &&
    scope.tabId !== null &&
    bound === null &&
    scope.espelhoTui &&
    anchored.session === null;
  useEffect(() => {
    if (needsTui && cwd !== null) tuiResolver.start(cwd);
    else tuiResolver.stop();
    return () => tuiResolver.stop();
  }, [tuiResolver, needsTui, cwd]);
  const tuiResolution = useSyncExternalStore(
    tuiResolver.subscribe,
    tuiResolver.getSnapshot,
    tuiResolver.getSnapshot,
  );

  // What shows is only the accepted state (lib/sessionPick.ts acceptedPick):
  // the notice of another tab's conversation, the binding, the tab's own
  // anchors with the mirror filling a gap, or none. Never a session before
  // its claim is granted.
  const pick = useMemo(
    () =>
      acceptedPick({
        tabId: scope.tabId,
        cedida: scope.cedida ?? null,
        bound,
        anchored,
        needsTui,
        tui: needsTui ? tuiResolution : null,
        cwd,
      }),
    [scope.tabId, scope.cedida, bound, anchored, needsTui, tuiResolution, cwd],
  );

  return { pick, resolving: needsTui && tuiResolution.resolving };
}
