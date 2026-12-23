/**
 * The work of EVERY session, for the global "Em segundo plano" box (card
 * aiwork-caixa-global-segundo-plano-2026-12-22).
 *
 * The panel reads one session whole; this reads the others: every terminal
 * tab's session (bound now or bound later — the set is recomputed per sync)
 * plus the sessions written in the last two hours, mirror roots included.
 * What crosses for each is ONLY worker state: a Rust scan hands the worker
 * lines of the transcript (dispatches, end notes, async launches), and the
 * replay runs them through the same parser and fold the panel runs, so the
 * semantics of a dispatch, a notice and an end are ONE semantics — the one
 * the ghosts card fixed (transcript.ts). Live listings (sub-agents,
 * executors, task output) come from the same reader the panel uses.
 *
 * Nothing is written, nothing persists: the offsets are the feeds' own,
 * and a watch that starts again rescans whole, right, on the first tick.
 */
import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import type { Stage } from "./fold";
import { isCavaloSessionId } from "./cavaloTranscript";
import { defaultReader, type LiveReader, type TailChunk, type TailReader, WorkFeed } from "./useWorkFeed";
import { isUuid, type ExecutorInfo } from "./workers";
import { inputIdleMs } from "@/lib/inputActivity";

/** One Rust scan answer for one session (claude_worker_updates). */
export type WorkerScanResponse = {
  session_id: string;
  found: boolean;
  lines: { pos: number; data: string }[];
  next_offset: number;
  total: number;
  mtime_ms: number | null;
};

/** How often the global watch rounds (the tab watch's own cadence). */
export const GLOBAL_TICK_MS = 5000;
/** The sessions-written listing is asked this often (A2: no written-since). */
export const RECENT_EVERY_MS = 30_000;
/** How far back the recent listing reaches, filtered client-side by mtime. */
export const RECENT_WINDOW_MS = 2 * 60 * 60 * 1000;
/** The listing cap the host itself applies (claude_session.rs HARD_LIMIT=50). */
export const RECENT_LIMIT = 50;
/** An idle session is read whole every this many ticks (the watch's ratio). */
export const GLOBAL_FULL_EVERY = 12;
/** An idle session is read at all every this many ticks. */
export const GLOBAL_IDLE_EVERY = 3;
/** Whole first reads a round takes, the rest wait for the next (the watch's own cap). */
export const GLOBAL_FIRST_READS = 2;
/** A round is deferred while the user typed this recently: the keystroke
 * always wins the thread the watch would contend with (card
 * fix-typing-latency-0846-2026-12-23). The offsets stay where they are;
 * the round after the pause resumes incrementally, no rescan. */
export const GLOBAL_INPUT_DEFER_MS = 1500;

/** One scan ask, wrapped as the tail chunk the WorkFeed reads. */
async function scanTail(sessionId: string, offset: number | null): Promise<TailChunk> {
  const answers = await invoke<WorkerScanResponse[]>("claude_worker_updates", {
    sessions: [{ sessionId, offset }],
  });
  const scan = answers[0];
  if (scan === undefined) {
    return { found: false, data: "", next_offset: 0, has_more: false, clipped: false, total: 0 };
  }
  const data =
    scan.lines.length > 0
      ? scan.lines.map((line) => line.data).join("\n") + "\n"
      : "";
  return {
    found: scan.found,
    data,
    next_offset: scan.next_offset,
    has_more: false,
    clipped: false,
    total: scan.total,
    mtime_ms: scan.mtime_ms ?? null,
  };
}

export type ScanFn = (
  sessionId: string,
  offset: number | null,
) => Promise<TailChunk>;

/**
 * The reader of a global feed: the session's worker lines by scan, the
 * sub-agents' transcripts, the live listings and the task outputs by the
 * reader the panel itself uses. The offset is the feed's own bookkeeping —
 * a feed that starts again asks with `null` and rescans whole.
 */
export function globalReader(opts: {
  /** One live listing per round, for every feed of the round (N4). */
  executors?: () => Promise<ExecutorInfo[]>;
  /** The scan, injectable for the tests; the real one asks the host. */
  scan?: ScanFn;
} = {}): TailReader & LiveReader {
  const base: TailReader & LiveReader =
    opts.executors === undefined
      ? defaultReader
      : { ...defaultReader, executors: opts.executors };
  const scan = opts.scan ?? scanTail;
  return {
    tail: (sessionId, offset, agent) =>
      agent !== null ? base.tail(sessionId, offset, agent) : scan(sessionId, offset),
    subagents: (sessionId) => base.subagents(sessionId),
    executors: (sessionId) =>
      isCavaloSessionId(sessionId) ? Promise.resolve([]) : base.executors(sessionId),
    taskOutput: (sessionId, path) =>
      isCavaloSessionId(sessionId) ? Promise.resolve(null) : base.taskOutput(sessionId, path),
  };
}

/** The host's sessions-written listing (claude_sessions_recent). */
async function realRecent(): Promise<{ session_id: string; mtime_ms: number }[]> {
  return invoke<{ session_id: string; mtime_ms: number }[]>("claude_sessions_recent", {
    cwd: null,
    limit: RECENT_LIMIT,
  });
}

type GlobalWorkersStore = {
  /** By session: the worker stages still running there (stale never enters). */
  bySession: Readonly<Record<string, Stage[]>>;
  setStages: (sessionId: string, stages: Stage[]) => void;
  forget: (sessionId: string) => void;
};

export const useGlobalWorkersStore = create<GlobalWorkersStore>((set) => ({
  bySession: {},
  setStages: (sessionId, stages) =>
    set((s) => {
      const current = s.bySession[sessionId];
      if (current === undefined && stages.length === 0) return s;
      if (current !== undefined && sameStages(current, stages)) return s;
      const bySession = { ...s.bySession };
      if (stages.length === 0) delete bySession[sessionId];
      else bySession[sessionId] = stages;
      return { bySession };
    }),
  forget: (sessionId) =>
    set((s) => {
      if (s.bySession[sessionId] === undefined) return s;
      const bySession = { ...s.bySession };
      delete bySession[sessionId];
      return { bySession };
    }),
}));

const sameStages = (a: readonly Stage[], b: readonly Stage[]): boolean => {
  if (a.length !== b.length) return false;
  return a.every((stage, i) => {
    const other = b[i];
    return (
      stage.agent === other.agent &&
      stage.status === other.status &&
      stage.title === other.title &&
      (stage.waiting ?? false) === (other.waiting ?? false) &&
      (stage.staleHours ?? 0) === (other.staleHours ?? 0) &&
      (stage.worker?.output ?? "") === (other.worker?.output ?? "") &&
      stage.items.length === other.items.length &&
      stage.items.every((item, j) => item.id === other.items[j]?.id && item.status === other.items[j]?.status)
    );
  });
};

type Entry = {
  feed: WorkFeed;
  ticks: number;
  /** Whether the session was asked once. */
  read: boolean;
};

/**
 * The watch itself: one feed per session in the set, one round at a time,
 * the running worker stages handed to the store when they change. The set
 * is the tab sessions (now, and any bound later) plus the sessions written
 * in the last two hours, minus the session the panel itself reads and the
 * Cavalo TUI's (a mirror window, not a session of this machine's banks).
 */
export class GlobalWorkersWatch {
  private readonly reader: TailReader & LiveReader;
  private readonly entries = new Map<string, Entry>();
  /** The live listing asked once per round and shared by every feed (N4). */
  private listing: Promise<ExecutorInfo[]> | null = null;
  private recent: ReadonlySet<string> = new Set();
  private tabSessions: readonly string[] = [];
  private panelSession: string | null = null;
  private lastRecentAt = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inRound = false;

  constructor(
    reader: TailReader & LiveReader = globalReader(),
    /** The sessions-written listing, injectable for the tests (A2: no written-since). */
    private readonly listRecentFn: () => Promise<
      { session_id: string; mtime_ms: number }[]
    > = realRecent,
  ) {
    this.reader = reader;
  }

  /** The reader the feeds of this watch share, its listing asked once per round. */
  private readerFor(): TailReader & LiveReader {
    return { ...this.reader, executors: () => this.sharedListing() };
  }

  /** The set to read, recomputed as the tabs and the panel say. */
  sync(tabSessions: readonly string[], panelSession: string | null): void {
    this.tabSessions = tabSessions.filter(
      (s) => isUuid(s) && !isCavaloSessionId(s) && s.toLowerCase() !== panelSession?.toLowerCase(),
    );
    this.panelSession = panelSession;
    this.apply();
  }

  private apply(): void {
    const keep = new Set<string>(this.tabSessions);
    for (const s of this.recent) keep.add(s);
    if (this.panelSession !== null) keep.delete(this.panelSession.trim().toLowerCase());
    for (const [session, entry] of this.entries) {
      if (keep.has(session)) continue;
      entry.feed.stop();
      this.entries.delete(session);
      useGlobalWorkersStore.getState().forget(session);
    }
    for (const session of keep) {
      if (this.entries.has(session)) continue;
      const feed = new WorkFeed(this.readerFor(), Date.now, { watch: true });
      feed.start(session);
      this.entries.set(session, { feed, ticks: 0, read: false });
    }
  }

  /** The executors listing is asked once per round, for every feed (N4). */
  private sharedListing(): Promise<ExecutorInfo[]> {
    return (this.listing ??= this.reader.executors(""));
  }

  start(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => void this.tick(), GLOBAL_TICK_MS);
    void this.tick();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    for (const [session, entry] of this.entries) {
      entry.feed.stop();
      useGlobalWorkersStore.getState().forget(session);
    }
    this.entries.clear();
    this.recent = new Set();
    this.lastRecentAt = 0;
  }

  /** One round: the recent listing when due, then every session at its own pace. */
  async tick(): Promise<void> {
    if (this.inRound) return;
    if (inputIdleMs() < GLOBAL_INPUT_DEFER_MS) return;
    this.inRound = true;
    this.listing = null;
    try {
      if (Date.now() - this.lastRecentAt >= RECENT_EVERY_MS) {
        this.lastRecentAt = Date.now();
        await this.listRecent();
        this.apply();
      }
      let firstReads = 0;
      for (const [session, entry] of this.entries) {
        entry.ticks++;
        // the first read of a session is whole (the listings start with it),
        // but only a few per round: an opening with many sessions does not
        // burst the host (the watch's own cap, A1 da auditoria E2+E3)
        const first = !entry.read;
        const whole = first || entry.ticks % GLOBAL_FULL_EVERY === 0 || this.isHot(entry);
        if (first && firstReads >= GLOBAL_FIRST_READS) continue;
        if (first) firstReads++;
        if (entry.read && !whole && entry.ticks % GLOBAL_IDLE_EVERY !== 0) continue;
        try {
          await entry.feed.tick({ mainOnly: !whole });
          entry.read = true;
          this.publish(session, entry.feed);
        } catch {
          // a failed ask leaves the store with what it was last told
        }
      }
    } finally {
      this.inRound = false;
    }
  }

  /** A session is read as if at work while its own work is fresh. */
  private isHot(entry: Entry): boolean {
    const work = entry.feed.work();
    if (work?.state === "live") return true;
    if (work?.state === "open" && work.fresh) return true;
    const idle = entry.feed.writtenIdleSeconds();
    return idle !== null && idle <= 180;
  }

  private async listRecent(): Promise<void> {
    try {
      // A2: no written_since_ms — that filter folds the answer down to one
      // session; the window is the client's, by mtime.
      const listed = await this.listRecentFn();
      const floor = Date.now() - RECENT_WINDOW_MS;
      this.recent = new Set(
        listed
          .filter((s) => isUuid(s.session_id) && s.mtime_ms >= floor)
          .map((s) => s.session_id.toLowerCase()),
      );
    } catch {
      // the listing failing keeps the set it last knew
    }
  }

  /**
   * The still-running workers of the session, to the store, only on change:
   * the feed's worker stages, plus a card for an async launch the transcript
   * proves whose agent stream has not been listed yet — the placeholder
   * result is not the agent's work, and waiting for the listing would hide
   * it. Its id wears the stream's own shape (`agent-<hex>`), so one agent
   * known by two names never shows twice.
   */
  private publish(session: string, feed: WorkFeed): void {
    const snapshot = feed.getSnapshot();
    const stages = snapshot.stages.filter((stage) => stage.status === "running");
    const seen = new Set(stages.map((stage) => stage.agent));
    for (const item of snapshot.items) {
      if (item.agent !== undefined) continue;
      if (item.asyncLaunch !== true || item.status !== "running") continue;
      const raw = item.agentId ?? "";
      const agent = raw.startsWith("agent-") ? raw : `agent-${raw}`;
      if (agent === "agent-" || seen.has(agent)) continue;
      seen.add(agent);
      stages.push({
        agent,
        delegation: item.id,
        title: item.title,
        status: "running",
        items: [item],
        changes: [],
      });
    }
    useGlobalWorkersStore.getState().setStages(session, stages);
  }
}

/**
 * The box's stages: the panel's own, then the still-running ones of every
 * other session, deduped by stage id (a task id names its card everywhere,
 * and two sessions holding the same id wear the same name by the same
 * hash). A global stage's delegation is cut at the merge (A3): item ids
 * are per-fold (`<stream>:<n>`), so a global stage keeping its delegation
 * could suppress an UNRELATED local row of the same id in splitZones. The
 * panel's own session is never merged: its feed shows it whole.
 */
export function mergeStages(
  own: readonly Stage[],
  global: Readonly<Record<string, Stage[]>>,
  panelSession: string | null,
): Stage[] {
  const out: Stage[] = [...own];
  const seen = new Set(own.map((stage) => stage.agent));
  for (const session of Object.keys(global).sort()) {
    if (panelSession !== null && session.toLowerCase() === panelSession.toLowerCase()) continue;
    for (const stage of global[session]) {
      if (seen.has(stage.agent)) continue;
      seen.add(stage.agent);
      out.push({ ...stage, delegation: null });
    }
  }
  return out;
}

/**
 * The watch of the panel's window: runs while the panel is open (the panel
 * unmounts when closed, and this with it), resynced as the tabs and the
 * followed session move.
 */
export function useGlobalWorkersWatch(args: {
  active: boolean;
  tabSessions: readonly string[];
  panelSession: string | null;
  watch?: GlobalWorkersWatch;
}): void {
  const watch = args.watch ?? globalWatch();
  const { active, panelSession, tabSessions } = args;
  const sessionsKey = tabSessions.join("\n");
  useEffect(() => {
    if (!active) {
      watch.stop();
      return;
    }
    watch.start();
  }, [active, watch]);
  useEffect(() => {
    if (!active) return;
    watch.sync(tabSessions, panelSession);
  }, [active, watch, panelSession, sessionsKey, tabSessions]);
  useEffect(
    () => () => {
      watch.stop();
    },
    [watch],
  );
}

let singleton: GlobalWorkersWatch | null = null;
export const globalWatch = (): GlobalWorkersWatch => {
  if (singleton === null) singleton = new GlobalWorkersWatch();
  return singleton;
};
