/**
 * Binds the open tab to the Claude session AI at Work follows.
 *
 * A tab that already has its session bound never re-resolves: the panel
 * follows the bound id and the only thing that can move it is the tab's own
 * focused pane (its Claude CLI named another session, or started writing a
 * new one after a /clear or a resume). A newer session of the same directory
 * can never cross in, because the directory lookup only runs while the tab
 * has no session yet.
 *
 * For an unbound tab, the first resolution binds it: the Claude CLI at the
 * terminal of the focused pane decides first (the session the harness's
 * registry says it drives, else the one named on its command line, else the
 * one it has written since it started), then the most recent real session of
 * the tab's directory across every transcript root, then the newest TUI
 * session of the mirror. Whatever the chain first resolves becomes the tab's
 * session and the lookups stop.
 *
 * The registry comes before what the CLI wrote because what it wrote is a
 * guess: measured 21/12, with two background agents running in a tab, a
 * sub-agent's tool launched a headless auditor in the same folder, its
 * transcript became the folder's newest, and the tab followed the auditor
 * (the box read 0). The host no longer lets that guess name a session born
 * headless either.
 */

import { ptyIdForLeaf } from "@/modules/terminal";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { isKnownMaintenance, pickRealSession } from "./maintenanceSession";
import {
  boundPick,
  firstBindDecision,
  pickAnchoredSession,
  reanchorDecision,
  pickWithTuiFallback,
  resolveSession,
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
  /** Rewrites the anchor of a pane with the session its own Claude drives. */
  anchorLeaf?: (leafId: number, session: string) => void;
  /** The session this tab is bound to, or null while the tab has none. */
  tabSessao: string | null;
  /** Binds the tab to a session: the first resolution, or a re-anchor that the tab's own pane caused. */
  bindSessao?: (tabId: number, session: string) => void;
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
 * born headless.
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

export async function recentSessionOf(cwd: string): Promise<string | null> {
  return pickRealSession(await recentSessionsOf(cwd));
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
 * Asked only when neither the harness's registry nor the command line says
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
 * Keeps "the most recent session of this directory" fresh for one directory
 * at a time, outside React so the timing can be tested: a lookup left behind
 * by a directory change never blocks or schedules anything.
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

  constructor(lookup: Lookup = recentSessionOf, timers: Timers = window) {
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
 * asked every few seconds whether or not the pane is anchored; the disk is
 * read only while a CLI is there and neither its registry nor its command
 * line names a session.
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
        // A lookup that failed leaves the pane to its anchor and its directory.
      }
      if (alive !== this.alive) return;
      this.timer = this.timers.setTimeout(() => void run(), wait);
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

/** What the Claude of a pane decides, when it is the pane on screen and its session is known. */
export function pickLive(
  live: LiveResolution | null,
  leafId: number | null,
): SessionPick | null {
  if (!live || leafId === null || live.leafId !== leafId) return null;
  if (live.session === null || live.why === null) return null;
  return { session: live.session, why: live.why };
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

/** The session whose arrival rewrites the focused pane's anchor: only a live one. */
export function anchorTarget(pick: SessionPick | null): string | null {
  if (pick === null) return null;
  return pick.why === "live-process" || pick.why === "live-recent"
    ? pick.session
    : null;
}

export function useSessionScope(
  scope: TabScope,
  active: boolean,
): { pick: SessionPick; resolving: boolean } {
  const { activeLeafId, anchoredLeaves, visibleLeafIds, resolveLeafResume } =
    scope;
  const bound = scope.tabSessao;
  const anchored = useMemo(
    () =>
      scope.tabId === null
        ? ({ session: null, why: "none" } satisfies SessionPick)
        : pickAnchoredSession({
            activeLeafId,
            resolveLeafResume,
            anchoredLeaves: [...anchoredLeaves],
            visibleLeafIds: [...visibleLeafIds],
          }),
    [
      scope.tabId,
      activeLeafId,
      anchoredLeaves,
      visibleLeafIds,
      resolveLeafResume,
    ],
  );

  const resolverRef = useRef<ScopeResolver | null>(null);
  if (!resolverRef.current) resolverRef.current = new ScopeResolver();
  const resolver = resolverRef.current;
  const cwd = scope.cwd;
  // The directory lookup exists to give an UNBOUND tab its first session
  // (and nothing else): a bound tab never re-resolves by directory, so no
  // newer session of the same project can ever cross into it.
  const needsAuto =
    active && cwd !== null && scope.tabId !== null && bound === null;

  // The lookup restarts whenever the tab stops or starts needing an automatic
  // match.
  useEffect(() => {
    if (needsAuto && cwd !== null) resolver.start(cwd);
    else resolver.stop();
    return () => resolver.stop();
  }, [resolver, needsAuto, cwd]);

  // The Claude of the focused pane is asked for while the tab is on screen,
  // bound or not: for an unbound tab its answer is the first binding; for a
  // bound one it only tells that THIS pane's own Claude moved to another
  // session (re-anchor), never a session from outside the tab.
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

  const resolution = useSyncExternalStore(
    resolver.subscribe,
    resolver.getSnapshot,
    resolver.getSnapshot,
  );
  const liveResolution = useSyncExternalStore(
    liveResolver.subscribe,
    liveResolver.getSnapshot,
    liveResolver.getSnapshot,
  );

  // The TUI of the Cavalo is the fallback when the directory has no Claude
  // session of its own: the mirror is one tree without a cwd of its own, so
  // its auto match is "the newest TUI session", read on the same cadence.
  const tuiRef = useRef<ScopeResolver | null>(null);
  if (!tuiRef.current) tuiRef.current = new ScopeResolver(recentTuiSession);
  const tuiResolver = tuiRef.current;
  const needsTui = needsAuto && resolution.session === null;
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

  const livePick = pickLive(liveResolution, activeLeafId);
  const chainPick = pickWithMaintenance(
    livePick ??
      resolveSession(
        anchored,
        resolution.forCwd === null
          ? null
          : { session: resolution.session, forCwd: resolution.forCwd },
        needsAuto ? cwd : null,
      ),
  );
  // A session is only ever the fallback: a Claude pick (including none,
  // which stays none with its own reasons) always wins over the mirror.
  const chainWithTui = pickWithTuiFallback(
    chainPick,
    needsTui,
    tuiResolution,
    cwd,
  );
  // The binding IS the pick: once the tab has a session, the panel follows
  // it and nothing from the outside moves it.
  const pick =
    bound !== null ? pickWithMaintenance(boundPick(bound)) : chainWithTui;

  // The anchor of a pane is "the Claude session living in it": once its own
  // Claude says which, the anchor says so too, and the pane keeps following
  // that conversation after the CLI is gone. A bound tab still writes its
  // own pane's anchor (the resume on restore reads it), it just never lets
  // the pick follow it silently.
  const anchorLeaf = scope.anchorLeaf;
  const liveSession = anchorTarget(bound !== null ? livePick : pick);
  useEffect(() => {
    if (!anchorLeaf || liveSession === null || activeLeafId === null) return;
    if (resolveLeafResume(activeLeafId) === liveSession) return;
    anchorLeaf(activeLeafId, liveSession);
  }, [anchorLeaf, liveSession, activeLeafId, resolveLeafResume]);

  // First binding: whatever the chain first resolved for the tab becomes its
  // permanent session, and the resolvers above stop on the next render.
  const bindSessao = scope.bindSessao;
  const firstFound = firstBindDecision(bound, chainWithTui);
  useEffect(() => {
    if (bindSessao === undefined || scope.tabId === null || firstFound === null)
      return;
    bindSessao(scope.tabId, firstFound);
  }, [bindSessao, scope.tabId, firstFound]);

  // Re-anchor: only a session this tab's own focused pane moved to. A newer
  // session anywhere else on the machine can never reach this branch, because
  // the live resolution reads the pane's own PTY tree and the directory
  // lookup is off for a bound tab.
  const reanchor = reanchorDecision(bound, livePick);
  useEffect(() => {
    if (bindSessao === undefined || scope.tabId === null || reanchor === null)
      return;
    bindSessao(scope.tabId, reanchor);
  }, [bindSessao, scope.tabId, reanchor]);

  return { pick, resolving: needsAuto && resolution.resolving };
}
