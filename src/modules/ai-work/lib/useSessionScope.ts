/**
 * Binds the open tab to the Claude session AI at Work follows.
 *
 * The Claude CLI at the terminal of the focused pane decides first: the
 * session named on its command line, else the one it has written since it
 * started. A pane's anchor is announced by whoever launched the CLI and
 * outlives it, so it can be a conversation the pane no longer runs; the
 * process at the terminal cannot. Whatever the CLI turns out to drive
 * becomes the pane's anchor.
 *
 * With no Claude in the pane, a pane that is anchored to a session resolves
 * with no disk access. Without an anchor the binding is "the most recent
 * session of the tab's directory", looked up when the tab, its directory or
 * its anchors change. The lookup reads directories, so it is repeated only
 * while the tab still has no session (every 5 s), and afterwards only now
 * and then (every 20 s), so a session started later in the same tab is
 * still picked up. Never per poll.
 */
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ptyIdForLeaf } from "@/modules/terminal";
import {
  type SessionPick,
  pickAnchoredSession,
  resolveSession,
} from "./sessionPick";

export type TabScope = {
  tabId: number | null;
  tabTitle: string | null;
  activeLeafId: number | null;
  /** Directory of the focused pane, else of the tab. */
  cwd: string | null;
  anchoredLeaves: ReadonlyArray<{ leafId: number; resume: string }>;
  visibleLeafIds: ReadonlyArray<number>;
  resolveLeafResume: (leafId: number) => string | null;
  /** Rewrites the anchor of a pane with the session its own Claude drives. */
  anchorLeaf?: (leafId: number, session: string) => void;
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

export async function recentSessionOf(cwd: string): Promise<string | null> {
  const res = await invoke<RecentSession[]>("claude_sessions_recent", {
    cwd,
    limit: 1,
  });
  return res[0]?.session_id ?? null;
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
 * written since the process started, under its own config dir only. Null
 * while it has written none.
 */
export async function sessionWrittenBy(
  cwd: string,
  live: ClaudeProcess,
): Promise<string | null> {
  const res = await invoke<RecentSession[]>("claude_sessions_recent", {
    cwd,
    limit: 1,
    configDir: live.config_dir ?? undefined,
    writtenSinceMs: live.started_ms - START_SLACK_MS,
  });
  return res[0]?.session_id ?? null;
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
 * read only while a CLI is there and names no session.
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
        if (live?.session) {
          next.session = live.session;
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

export function useSessionScope(
  scope: TabScope,
  active: boolean,
): { pick: SessionPick; resolving: boolean } {
  const { activeLeafId, anchoredLeaves, visibleLeafIds, resolveLeafResume } =
    scope;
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
  const needsAuto =
    active && !anchored.session && cwd !== null && scope.tabId !== null;

  // The lookup restarts whenever the tab stops or starts needing an automatic
  // match: an anchored session makes the result moot, so nothing is read.
  useEffect(() => {
    if (needsAuto && cwd !== null) resolver.start(cwd);
    else resolver.stop();
    return () => resolver.stop();
  }, [resolver, needsAuto, cwd]);

  // The Claude of the focused pane is asked for while the tab is on screen,
  // anchored or not: its answer outranks the anchor.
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
  const pick =
    pickLive(liveResolution, activeLeafId) ??
    resolveSession(
      anchored,
      resolution.forCwd === null
        ? null
        : { session: resolution.session, forCwd: resolution.forCwd },
      needsAuto ? cwd : null,
    );

  // The anchor of a pane is "the Claude session living in it": once its own
  // Claude says which, the anchor says so too, and the pane keeps following
  // that conversation after the CLI is gone.
  const anchorLeaf = scope.anchorLeaf;
  const liveSession =
    pick.why === "live-process" || pick.why === "live-recent"
      ? pick.session
      : null;
  useEffect(() => {
    if (!anchorLeaf || liveSession === null || activeLeafId === null) return;
    if (resolveLeafResume(activeLeafId) === liveSession) return;
    anchorLeaf(activeLeafId, liveSession);
  }, [anchorLeaf, liveSession, activeLeafId, resolveLeafResume]);
  return { pick, resolving: needsAuto && resolution.resolving };
}
