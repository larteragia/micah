/**
 * The live list of what the session's model is doing, read from the session
 * transcript by offset: only new bytes cross IPC, and nothing is re-read.
 *
 * The reading is a small state machine kept out of React so it can be driven
 * by a fake reader in tests: `start`, `tick` (one poll) and `stop`.
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { TabWork } from "@/modules/tabs/lib/tabGlow";
import { atWork, REQUEST_FRESH_SECONDS, turnOpen } from "./atWork";
import { idleHours } from "./clock";
import { isCavaloSessionId } from "./cavaloTranscript";
import { toEpochMs } from "./transcript";
import { cavaloReader } from "./cavaloReader";
import {
  type AgentSignal,
  type AgentView,
  buildStages,
  type ChangedFile,
  changedFiles,
  createFold,
  DELEGATE_TOOLS,
  deriveAgentState,
  type Fold,
  IDLE_SECONDS,
  type ItemStatus,
  isSettled,
  pushLine,
  type Stage,
  streamIdleSeconds,
  type WorkItem,
} from "./fold";
import {
  callForExecutor,
  type ExecutorInfo,
  executorId,
  executorTitle,
  isUuid,
  type LaunchCall,
  outputLine,
  type TaskOutput,
  taskWorkerId,
  workerTitle,
} from "./workers";

export type TailChunk = {
  found: boolean;
  data: string;
  next_offset: number;
  has_more: boolean;
  clipped: boolean;
  total: number;
  /** Last write of the file, in ms; absent when the reader does not say. */
  mtime_ms?: number | null;
};

export type SubagentInfo = {
  agent_id: string;
  size_bytes: number;
  /** Last write of the sub-agent's transcript, in ms. */
  mtime_ms: number;
  tool_use_id: string | null;
  /** `finished` of the agent's meta file: `true` once the harness closed it. */
  finished: boolean | null;
  /** Last write of that meta file, in ms: the carimbo of `finished`. */
  meta_mtime_ms: number | null;
};

export type TailReader = {
  tail(
    sessionId: string,
    offset: number | null,
    agent: string | null,
  ): Promise<TailChunk>;
  subagents(sessionId: string): Promise<SubagentInfo[]>;
  /**
   * Every AI session a tool launched, alive now, for the session the panel
   * reads. Absent on a reader that cannot see the live system: no executor
   * is known then, and the tasks still are.
   */
  executors?(sessionId: string): Promise<ExecutorInfo[]>;
  /**
   * The end of the output file of a background task of the harness; null
   * when the path is not one the harness wrote.
   */
  taskOutput?(sessionId: string, path: string): Promise<TaskOutput | null>;
};

/** A reader that sees the live system: the default one's type, where the asks are forwarded. */
export type LiveReader = Required<Pick<TailReader, "executors" | "taskOutput">>;

export const defaultReader: TailReader & LiveReader = {
  tail: (sessionId, offset, agent) =>
    invoke("claude_session_tail", { sessionId, offset, agent }),
  subagents: (sessionId) => invoke("claude_session_subagents", { sessionId }),
  executors: () => invoke("claude_executors"),
  taskOutput: (_sessionId, path) =>
    invoke("claude_task_output", { path }),
};

/** The default reader's word on the live system: what a session of this machine is answered with. */
const local: LiveReader = defaultReader;

/**
 * One reader for both sources: a TUI session id (a slug, never a uuid) is
 * the Cavalo mirror's, everything else stays on the Claude Code path
 * untouched.
 */
export const routingReader: TailReader & LiveReader = {
  tail: (sessionId, offset, agent) =>
    isCavaloSessionId(sessionId)
      ? cavaloReader.tail(sessionId, offset, agent)
      : defaultReader.tail(sessionId, offset, agent),
  subagents: (sessionId) =>
    isCavaloSessionId(sessionId)
      ? cavaloReader.subagents(sessionId)
      : defaultReader.subagents(sessionId),
  // A session of this machine asks the live system. The Cavalo's executors run
  // on another machine: none is a process of this one, and nothing here is
  // one of its task files.
  executors: (sessionId) =>
    isCavaloSessionId(sessionId) ? Promise.resolve([]) : local.executors(sessionId),
  taskOutput: (sessionId, path) =>
    isCavaloSessionId(sessionId)
      ? Promise.resolve(null)
      : local.taskOutput(sessionId, path),
};

/** How often the transcript is asked for new bytes while the panel is open. */
export const POLL_MS = 1000;
/** Listing sub-agents reads a directory; it does not need the 1 s cadence. */
export const SUBAGENTS_POLL_MS = 4000;
/**
 * A session is read from its first byte so every change is listed. Above
 * this, the list starts at the last 64 MB and says so.
 */
export const MAX_START_BYTES = 64 * 1024 * 1024;
/**
 * Blocks of 256 KB read back to back per poll while catching up. The same
 * number caps what one poll reads of every sub-agent together; the rest
 * waits for the next poll, working agents first.
 */
export const MAX_CHAIN = 6;
/** Finished sub-agents read per poll, in turn. */
export const AGENTS_PER_TICK = 8;
/** Sub-agents a watch reads for the first time in one poll: the rest wait for the next. */
export const WATCH_AGENTS_PER_TICK = 4;

export type Phase = "idle" | "loading" | "live" | "missing" | "error";

export type FeedSnapshot = {
  phase: Phase;
  sessionId: string | null;
  model?: string;
  /** First request of the session: what the header describes, when unnamed. */
  firstPrompt: string | null;
  /** Every action, oldest first; sub-agent rows carry `parent` and `agent`. */
  items: WorkItem[];
  /** Sub-agent rows, one stage per sub-agent. */
  stages: Stage[];
  changes: ChangedFile[];
  /** Clock of the last byte that arrived, in ms. */
  lastActivityAt: number | null;
  /**
   * Newest carimbo of a line read, over every stream: when the session last
   * acted, by the session's own clock. The recovery read of an old session
   * moves the other clock, never this one.
   */
  lastActionMs: number | null;
  truncated: boolean;
  error: string | null;
  /** Sub-agents still working, plus the work of the session still out in the background. */
  backgroundAgents: number;
};

type Stream = {
  agentId: string | null;
  fold: Fold;
  offset: number | null;
  /** Where the reading began; a feed measures what it read since (`readBytes`). */
  start?: number;
  carry: string;
  /** Item id of the delegation this stream answers to, once linked. */
  parent: string | null;
  /** Size the last listing gave the file; other than `offset`, bytes are unread. */
  listedSize: number | null;
  /** Last write of the file, in ms, as the reader or the listing told of it. */
  fileMtimeMs: number | null;
  /** What the meta file said at the last listing. */
  meta: { finished: boolean | null; mtimeMs: number | null };
  /**
   * An executor's stream: the session whose transcript it reads is not the
   * panel's but the executor's own (null while the harness has not said
   * which). Never a sub-agent of the panel's session: tied below the call
   * that launched it, and read as the executor's.
   */
  foreign?: string | null;
  /** The executor's process, and when it was born: what the listings match on. */
  pid?: number;
  startedMs?: number;
  /** The live system stopped listing the executor: its process is over. */
  ended?: boolean;
  /** Until when a stream is read on after the executor ended, for its last lines. */
  readUntilMs?: number;
  /**
   * The call that launched the executor was tied for good, by its first
   * request. Before that the tie is by the birth alone, and is looked for
   * again whenever the session makes another call.
   */
  linked?: boolean;
  tiedCalls?: number;
};

type Listener = () => void;

/** A carimbo this far ahead of the clock is a clock that disagrees, not a write just made. */
const FUTURE_SLACK_MS = 5 * 60_000;

/** How a stream's idle time reads in the stale states: whole hours, 0 when it is not stale. */
const idleMark = (seconds: number): number =>
  seconds > IDLE_SECONDS ? idleHours(seconds * 1000) : 0;

const IDLE: FeedSnapshot = {
  phase: "idle",
  sessionId: null,
  firstPrompt: null,
  items: [],
  stages: [],
  changes: [],
  lastActivityAt: null,
  lastActionMs: null,
  truncated: false,
  error: null,
  backgroundAgents: 0,
};

const createStream = (agentId: string | null, fromEnd: boolean): Stream => ({
  agentId,
  fold: createFold(agentId ?? "main"),
  // A sub-agent is read from its first byte: its transcript is short and all
  // of it belongs to the stage, so there is no end to ask for first. A watch
  // reads every stream from the end of the file.
  offset: agentId === null || fromEnd ? null : 0,
  carry: "",
  parent: null,
  listedSize: null,
  fileMtimeMs: null,
  meta: { finished: null, mtimeMs: null },
});

/**
 * How a feed reads. The panel reads a session whole; the watch of a tab
 * (lib/tabWatch) reads only what is recent enough to be at work.
 */
export type FeedOptions = {
  /**
   * The watch: the first read of a stream is the end the reader answers,
   * never the whole transcript; a sub-agent silent for over an hour is not
   * read and reads as stale; a poll can ask for the session's transcript
   * alone.
   */
  watch?: boolean;
};

export class WorkFeed {
  private readonly reader: TailReader;
  private readonly options: FeedOptions;
  private readonly listeners = new Set<Listener>();
  private readonly now: () => number;
  private sessionId: string | null = null;
  private main: Stream | null = null;
  private readonly agents = new Map<string, Stream>();
  /**
   * Launches whose agent transcript was listed and then vanished from disk:
   * the file going away is the proof the harness gives that the agent is no
   * longer there, so the launch does not count as running any more.
   */
  private readonly vanished = new Set<string>();
  /** A watch: the sub-agents listed with an hour gone by since their last write. */
  private readonly pastHour = new Set<string>();
  /**
   * The AI sessions a tool of this session launched, by the id of their
   * cards. They stay after the process ends: the card of one that is over
   * goes down to "Feito" with the rows that were read, like a sub-agent's.
   */
  private readonly executors = new Map<string, Stream>();
  /** What each background task printed last, by task id: its action on the card. */
  private readonly outputs = new Map<string, TaskOutput>();
  private generation = 0;
  private inFlight = false;
  private lastSubagentsAt = 0;
  private lastExecutorsAt = 0;
  private agentTurn = 0;
  /** Sub-agent blocks read in the poll being run. */
  private agentBlocks = 0;
  private phase: Phase = "idle";
  private error: string | null = null;
  private lastActivityAt: number | null = null;
  private truncated = false;
  /** State of every sub-agent as the last snapshot derived it. */
  private readonly views = new Map<string, AgentView>();
  /** Which streams were without activity in the last snapshot: it changes with the clock, not with the data. */
  private publishedIdle = "";
  private synced = false;
  /** Something changed since the last snapshot was built. */
  private dirty = false;
  private snapshot: FeedSnapshot = IDLE;
  /** The state last handed to `onWork`, so it is told only of a change. */
  private publishedWork = "";
  /**
   * Told, at every change, whether the session is at work (lib/atWork):
   * what the icon of the tab reads. Null until there is nothing to tell.
   */
  onWork: ((work: TabWork | null) => void) | null = null;

  constructor(
    reader: TailReader = routingReader,
    now: () => number = Date.now,
    options: FeedOptions = {},
  ) {
    this.reader = reader;
    this.now = now;
    this.options = options;
  }

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): FeedSnapshot => this.snapshot;

  start(sessionId: string): void {
    if (sessionId === this.sessionId) return;
    this.stop();
    this.sessionId = sessionId;
    this.main = createStream(null, this.options.watch === true);
    this.phase = "loading";
    this.dirty = true;
    this.publish();
  }

  stop(): void {
    this.generation++;
    this.sessionId = null;
    this.main = null;
    this.agents.clear();
    this.executors.clear();
    this.outputs.clear();
    this.vanished.clear();
    this.inFlight = false;
    this.lastSubagentsAt = 0;
    this.lastExecutorsAt = 0;
    this.agentTurn = 0;
    this.agentBlocks = 0;
    this.phase = "idle";
    this.error = null;
    this.lastActivityAt = null;
    this.truncated = false;
    this.synced = false;
    this.views.clear();
    this.pastHour.clear();
    this.dirty = true;
    this.publish();
  }

  /**
   * One poll. Safe to call while a previous one is still running: it no-ops.
   * `mainOnly` asks for the session's own transcript alone: what a watch
   * does with a tab at rest.
   */
  async tick(options: { mainOnly?: boolean } = {}): Promise<void> {
    const main = this.main;
    if (!main || !this.sessionId || this.inFlight) return;
    this.inFlight = true;
    const generation = this.generation;
    this.agentBlocks = 0;
    try {
      await this.readStream(main);
      if (generation !== this.generation) return;
      // Dozens of sub-agents take seconds to read: the main list goes out
      // before them, not after.
      if (this.dirty) this.publish();
      if (options.mainOnly === true) {
        this.syncWork();
        return;
      }
      await this.readWorkingAgents(generation);
      if (generation !== this.generation) return;
      await this.readLiveExecutors(generation);
      if (generation !== this.generation) return;
      await this.refreshSubagents(generation);
      if (generation !== this.generation) return;
      await this.refreshExecutors(generation);
      if (generation !== this.generation) return;
      await this.readSettledAgents(generation);
    } catch (e) {
      if (generation !== this.generation) return;
      // Keep the last good list on screen; only the state says it is stale.
      this.error = e instanceof Error ? e.message : String(e);
      this.setPhase("error");
    } finally {
      // A poll of a session that was switched away from must not unlock the
      // poll of the new one, or two of them would read the same offset.
      if (generation === this.generation) this.inFlight = false;
    }
    if (generation !== this.generation) return;
    if (this.dirty || this.idleKey(this.now()) !== this.publishedIdle)
      this.publish();
    else this.syncWork();
  }

  /**
   * What the icon of the tab asks of this session: something in "Em segundo
   * plano", else a turn still open, else quiet. Null with no session, and
   * until the session's own transcript has been read once: nothing read is
   * nothing known, and the detector of agents keeps the word alone.
   */
  work(): TabWork | null {
    const main = this.main;
    if (main === null || this.sessionId === null || !this.synced) return null;
    if (atWork(this.snapshot.items, this.snapshot.stages))
      return { state: "live" };
    if (!turnOpen(main.fold)) return { state: "quiet" };
    const idle = this.writtenIdleSeconds();
    return {
      state: "open",
      fresh: idle !== null && idle <= REQUEST_FRESH_SECONDS,
    };
  }

  /**
   * Bytes of its transcript a feed has read since its first read. A watch
   * starts over from the end past a limit: the icon of a tab does not need
   * a session of hours held whole.
   */
  readBytes(): number {
    const main = this.main;
    if (main === null || main.offset === null || main.start === undefined)
      return 0;
    return Math.max(0, main.offset - main.start);
  }

  /**
   * Seconds since the newest write over everything the session wrote (its
   * transcript, a sub-agent's, an executor's, a task's output). Null when
   * none has a time that can be trusted: none at all, or one ahead of the
   * clock, which says nothing of when the session was last written to.
   */
  writtenIdleSeconds(): number | null {
    const now = this.now();
    let newest: number | null = null;
    const take = (ms: number | null | undefined): void => {
      if (typeof ms !== "number" || !(ms > 0) || ms > now + FUTURE_SLACK_MS)
        return;
      newest = Math.max(newest ?? 0, ms);
    };
    for (const stream of this.streams()) {
      take(stream.fold.lastLineMs);
      take(stream.fileMtimeMs);
    }
    for (const stream of this.executors.values()) {
      take(stream.fold.lastLineMs);
      take(stream.fileMtimeMs);
    }
    for (const output of this.outputs.values()) take(output.mtime_ms);
    return newest === null ? null : Math.max(0, (now - newest) / 1000);
  }

  /** Hands `onWork` the state of the session whenever it changed. */
  private syncWork(): void {
    const work = this.work();
    const key =
      work === null
        ? "none"
        : work.state === "open"
          ? `open:${work.fresh}`
          : work.state;
    if (key === this.publishedWork) return;
    this.publishedWork = key;
    this.onWork?.(work);
  }

  private setPhase(phase: Phase): void {
    if (this.phase === phase) return;
    this.phase = phase;
    this.dirty = true;
  }

  private async readStream(stream: Stream): Promise<void> {
    if (!this.sessionId) return;
    const generation = this.generation;
    // An executor's stream reads the executor's own session, as a session of
    // its own: never as a sub-agent of the one the panel shows.
    const foreign = stream.foreign !== undefined;
    const file = foreign ? stream.foreign : this.sessionId;
    if (!file) return;
    let chain = 0;
    for (;;) {
      if (stream.agentId !== null && this.agentBlocks >= MAX_CHAIN) return;
      let chunk = await this.reader.tail(
        file,
        stream.offset,
        foreign ? null : stream.agentId,
      );
      if (generation !== this.generation) return;
      if (!chunk.found) {
        // The executor's transcript is not there (yet, or at all): nothing
        // to read, and nothing of the panel's own state to change.
        if (foreign) return;
        if (stream.agentId !== null) {
          this.agents.delete(stream.agentId);
          this.vanished.add(stream.agentId.replace(/^agent-/, ""));
          this.dirty = true;
        } else {
          this.setPhase(this.synced ? "live" : "missing");
        }
        return;
      }
      if (chunk.mtime_ms) stream.fileMtimeMs = chunk.mtime_ms;
      let skipPartial = false;
      if (stream.offset === null) {
        // First read. Without an offset the reader answers with the END of
        // the file; anything before that has to be asked for by byte. `clipped`
        // is the reader's own word for "this is not the start".
        const start = Math.max(0, chunk.total - MAX_START_BYTES);
        if (chunk.clipped && this.options.watch === true) {
          // A watch takes the end the reader answered as it is: the line it
          // opens with may be a fragment, and nothing before it is asked for.
          this.truncated = true;
          skipPartial = true;
        } else if (chunk.clipped) {
          if (start > 0) {
            this.truncated = true;
            skipPartial = true;
          }
          chunk = await this.reader.tail(
            file,
            start,
            foreign ? null : stream.agentId,
          );
          if (generation !== this.generation) return;
          if (!chunk.found) return;
        }
      } else if (chunk.total < stream.offset) {
        // The file is shorter than where we were: it was replaced, and the
        // reader already restarted from byte 0. Drop the old fold with it,
        // and whatever half line of the old file was still waiting.
        stream.fold = createFold(stream.fold.stream);
        stream.carry = "";
        this.dirty = true;
      }
      const arrived = chunk.data !== "";
      if (arrived && stream.agentId !== null) this.agentBlocks++;
      const before = stream.fold.items.length;
      this.consume(stream, chunk.data, skipPartial);
      if (stream.offset === null)
        stream.start = chunk.next_offset - chunk.data.length;
      stream.offset = chunk.next_offset;
      if (arrived) {
        // Bytes of any stream mean the session is at work. A result or a turn's
        // end changes the list without adding a row, so they count as changes.
        this.lastActivityAt = this.now();
        this.dirty = true;
      }
      if (stream.agentId === null) {
        this.synced = true;
        this.setPhase("live");
      }
      this.link(stream);
      if (stream.fold.items.length !== before) this.linkUnlinked(stream);
      if (!chunk.has_more || ++chain >= MAX_CHAIN) return;
    }
  }

  private consume(stream: Stream, data: string, skipPartial: boolean): void {
    let text = stream.carry + data;
    stream.carry = "";
    if (skipPartial) {
      const cut = text.indexOf("\n");
      text = cut === -1 ? "" : text.slice(cut + 1);
    }
    if (text === "") return;
    const lines = text.split("\n");
    // A block can end mid-line (lines reach over a megabyte): the remainder
    // waits for the next block.
    stream.carry = lines.pop() ?? "";
    for (const line of lines) {
      const before = stream.fold.items.length;
      pushLine(stream.fold, line);
      if (stream.fold.items.length === before) continue;
      this.dirty = true;
      if (stream.agentId === null) continue;
      // A row knows its agent and its delegation from the start, so a
      // snapshot hands it out as it is.
      for (let i = before; i < stream.fold.items.length; i++) {
        const item = stream.fold.items[i];
        item.agent = stream.agentId;
        if (stream.parent !== null) item.parent = stream.parent;
      }
    }
  }

  /**
   * Read on every poll: an agent still working, or one the listing saw grow
   * since it was read. Finished and unchanged ones wait for their turn.
   */
  private isWorking(stream: Stream): boolean {
    if (!isSettled(stream.fold)) return true;
    return stream.listedSize !== null && stream.listedSize !== stream.offset;
  }

  private async readWorkingAgents(generation: number): Promise<void> {
    for (const stream of this.agents.values()) {
      if (!this.isWorking(stream)) continue;
      await this.readStream(stream);
      if (generation !== this.generation) return;
    }
  }

  /** Finished sub-agents take turns, so many of them do not turn each poll into a burst of reads. */
  private async readSettledAgents(generation: number): Promise<void> {
    // A watch learns of a settled agent that wrote again from the listing.
    if (this.options.watch === true) return;
    const settled = [...this.agents.values()].filter(
      (stream) => !this.isWorking(stream),
    );
    const start = this.agentTurn % Math.max(1, settled.length);
    this.agentTurn++;
    for (let i = 0; i < Math.min(AGENTS_PER_TICK, settled.length); i++) {
      await this.readStream(settled[(start + i) % settled.length]);
      if (generation !== this.generation) return;
    }
  }

  /**
   * The executors still alive, or just over, are read on every poll inside
   * the same budget as the sub-agents: an executor works like one.
   */
  private async readLiveExecutors(generation: number): Promise<void> {
    for (const stream of this.executors.values()) {
      if (stream.ended === true && (stream.readUntilMs ?? 0) < this.now())
        continue;
      await this.readStream(stream);
      if (generation !== this.generation) return;
    }
  }

  /** The calls of the session that run a shell: where an executor's launching call can be. */
  private launchCalls(): LaunchCall[] {
    const fold = this.main?.fold;
    if (!fold) return [];
    const calls: LaunchCall[] = [];
    for (const item of fold.items) {
      const command = fold.commands.get(item.id);
      if (command !== undefined)
        calls.push({ id: item.id, command, ts: item.ts, status: item.status });
    }
    return calls;
  }

  /**
   * The AI sessions a tool of THIS session launched, from the live system,
   * on the slow cadence: what the panel shows is the ones whose launcher is
   * the session it reads. The live system is one more source, not the panel's
   * own state: a listing that fails changes nothing here. An executor the
   * listing no longer brings is over; its stream stays for the card it
   * becomes, and is read a few seconds more for its last lines.
   */
  private async refreshExecutors(generation: number): Promise<void> {
    const sessionId = this.sessionId;
    const reader = this.reader.executors;
    if (!sessionId || !this.main || !this.synced || !reader) return;
    if (this.now() - this.lastExecutorsAt < SUBAGENTS_POLL_MS) return;
    this.lastExecutorsAt = this.now();
    let listed: ExecutorInfo[] = [];
    try {
      listed = (await reader.call(this.reader, sessionId)) ?? [];
    } catch {
      return;
    }
    if (generation !== this.generation) return;
    const shown = sessionId.toLowerCase();
    const listedPids = new Set<number>();
    for (const info of listed) {
      if (
        typeof info?.pid !== "number" ||
        !isUuid(info.launcher) ||
        info.launcher.toLowerCase() !== shown
      )
        continue;
      const session = isUuid(info.session) ? info.session.toLowerCase() : null;
      let stream: Stream | undefined;
      for (const known of this.executors.values())
        if (known.pid === info.pid && known.startedMs === info.started_ms)
          stream = known;
      if (!stream) {
        stream = createStream(executorId(session, info.pid), this.options.watch === true);
        stream.pid = info.pid;
        stream.startedMs = info.started_ms;
        stream.foreign = session;
        this.executors.set(stream.agentId ?? "", stream);
      } else if (stream.foreign === null && session !== null) {
        // The harness named the session after the process was first seen.
        stream.foreign = session;
      }
      listedPids.add(info.pid);
      if (!stream.ended) {
        await this.readStream(stream);
        if (generation !== this.generation) return;
      }
    }
    for (const stream of this.executors.values()) {
      if (stream.ended || listedPids.has(stream.pid ?? -1)) continue;
      stream.ended = true;
      stream.readUntilMs = this.now() + 10_000;
      this.dirty = true;
    }
    await this.readTaskOutputs(generation);
  }

  /** What each background task printed last, when the reader can read it. */
  private async readTaskOutputs(generation: number): Promise<void> {
    const sessionId = this.sessionId;
    const read = this.reader.taskOutput;
    if (!sessionId || !read) return;
    for (const [taskId, call] of this.main?.fold.background ?? []) {
      const path = call.backgroundTask?.output;
      if (!path) continue;
      let output: TaskOutput | null = null;
      try {
        output = await read.call(this.reader, sessionId, path);
      } catch {
        continue;
      }
      if (generation !== this.generation) return;
      if (output === null) continue;
      if (this.outputs.get(taskId)?.tail !== output.tail) this.dirty = true;
      this.outputs.set(taskId, output);
    }
  }

  private async refreshSubagents(generation: number): Promise<void> {
    const sessionId = this.sessionId;
    if (!sessionId || !this.main || !this.synced) return;
    if (this.now() - this.lastSubagentsAt < SUBAGENTS_POLL_MS) return;
    this.lastSubagentsAt = this.now();
    const listed = await this.reader.subagents(sessionId);
    if (generation !== this.generation) return;
    const unread: Stream[] = [];
    let firstReads = 0;
    for (const info of listed) {
      let stream = this.agents.get(info.agent_id);
      if (!stream && this.wentQuiet(info, generation)) continue;
      if (!stream) {
        stream = createStream(info.agent_id, this.options.watch === true);
        this.agents.set(info.agent_id, stream);
      }
      if (stream.offset === null || info.size_bytes !== stream.offset)
        unread.push(stream);
      stream.listedSize = info.size_bytes;
      if (info.mtime_ms) stream.fileMtimeMs = info.mtime_ms;
      stream.meta = {
        finished: info.finished ?? null,
        mtimeMs: info.meta_mtime_ms ?? null,
      };
      // The meta file names the call that launched the agent; only a
      // delegation can have, whatever else the id hits.
      const byMeta = info.tool_use_id
        ? this.delegationByToolUseId(info.tool_use_id)
        : undefined;
      if (byMeta && stream.parent !== byMeta.id) this.attach(stream, byMeta);
    }
    for (const stream of unread) {
      if (this.options.watch === true && !this.readOnce(stream)) {
        if (firstReads >= WATCH_AGENTS_PER_TICK) return;
        firstReads++;
      }
      await this.readStream(stream);
      if (generation !== this.generation) return;
    }
  }

  /**
   * A watch: a sub-agent listed with an hour gone by since its last write is
   * not at work, by the rule that already marks it stale, and is not read.
   * Its launch, if the transcript shows one, reads stale too.
   */
  private wentQuiet(info: SubagentInfo, generation: number): boolean {
    if (this.options.watch !== true) return false;
    if (generation !== this.generation) return true;
    if (info.mtime_ms <= 0 || this.now() - info.mtime_ms <= IDLE_SECONDS * 1000)
      return false;
    this.pastHour.add(info.agent_id);
    this.dirty = true;
    return true;
  }

  /** Whether a stream's transcript was read once. */
  private readOnce(stream: Stream): boolean {
    return stream.offset !== null;
  }

  private folds(): Fold[] {
    const folds: Fold[] = [];
    if (this.main) folds.push(this.main.fold);
    for (const stream of this.agents.values()) folds.push(stream.fold);
    return folds;
  }

  /**
   * Every delegation read so far. An agent launched by an agent hangs under
   * the call in the parent's transcript, not in the main session's.
   */
  private delegations(except?: Fold): WorkItem[] {
    const found: WorkItem[] = [];
    for (const fold of this.folds()) {
      if (fold === except) continue;
      for (const item of fold.items)
        if (DELEGATE_TOOLS.has(item.tool ?? "")) found.push(item);
    }
    return found;
  }

  private delegationByToolUseId(toolUseId: string): WorkItem | undefined {
    for (const fold of this.folds()) {
      const item = fold.byToolUseId.get(toolUseId);
      if (item && DELEGATE_TOOLS.has(item.tool ?? "")) return item;
    }
    return undefined;
  }

  /**
   * Ties a sub-agent's rows to the `Agent` call that launched it: by the
   * agent id its result names, or by the prompt (the delegation's prompt is
   * the first line of the sub-agent's own transcript, and a delegation is
   * only matched by prompt while no agent id is known for it).
   */
  private link(
    stream: Stream,
    delegations = this.delegations(stream.fold),
  ): void {
    const agentId = stream.agentId;
    if (agentId === null || stream.parent !== null) return;
    // An executor is tied by its launching call (publishWorkers), never by
    // a delegation's prompt that happens to read like its first request.
    if (stream.foreign !== undefined) return;
    const byAgent = delegations.find((item) => item.agentId === agentId);
    const byPrompt =
      stream.fold.firstPrompt === null
        ? undefined
        : delegations.find(
            (item) =>
              item.agentId === undefined &&
              item.delegation === stream.fold.firstPrompt,
          );
    const found = byAgent ?? byPrompt;
    if (found) this.attach(stream, found);
  }

  /** A call that just arrived may be the one an agent read earlier was waiting for. */
  private linkUnlinked(read: Stream): void {
    const delegations = this.delegations();
    for (const other of this.agents.values()) {
      if (other === read || other.parent !== null) continue;
      this.link(other, delegations);
    }
  }

  private attach(stream: Stream, delegation: WorkItem): void {
    stream.parent = delegation.id;
    delegation.agentId = stream.agentId ?? delegation.agentId;
    for (const item of stream.fold.items) item.parent = delegation.id;
    this.dirty = true;
  }

  private streams(): Stream[] {
    return this.main ? [this.main, ...this.agents.values()] : [];
  }

  /**
   * Per stream, how long it has been without a line or a write, in seconds.
   * A worker's silence is its own and comes after the streams': an
   * executor's session, a task's output.
   */
  private idleSeconds(now: number): number[] {
    const idle = this.streams().map((stream) =>
      streamIdleSeconds(stream.fold.lastLineMs, stream.fileMtimeMs, now),
    );
    for (const stream of this.executors.values())
      idle.push(
        streamIdleSeconds(stream.fold.lastLineMs, stream.fileMtimeMs, now),
      );
    for (const taskId of this.main?.fold.background.keys() ?? [])
      idle.push(this.taskIdleSeconds(taskId, now));
    return idle;
  }

  /** Seconds since a background task last wrote its output, counted from its launch when it wrote nothing. */
  private taskIdleSeconds(taskId: string, now: number): number {
    const call = this.main?.fold.background.get(taskId);
    const since = Math.max(
      this.outputs.get(taskId)?.mtime_ms ?? 0,
      call?.ts ? toEpochMs(call.ts) ?? 0 : 0,
    );
    return since === 0 ? 0 : Math.max(0, (now - since) / 1000);
  }

  /**
   * The row of a call whose command is still out in the background: it reads
   * as running (its card takes its place in the zone), or as without activity
   * once an hour went by with nothing of its own. The call's answer was a
   * placeholder, not the command's work.
   */
  private liveTask(
    source: WorkItem,
    tasks: ReadonlyMap<string, { status: ItemStatus; staleHours?: number }>,
  ): WorkItem | undefined {
    const state =
      source.backgroundTask === undefined
        ? undefined
        : tasks.get(source.backgroundTask.id);
    if (!state) return undefined;
    return state.status === "running"
      ? { ...source, status: "running", waiting: true }
      : { ...source, status: "stale", staleHours: state.staleHours ?? 1 };
  }

  /**
   * The cards of the work the session left in the background, built again at
   * each publication (nothing is stored): one per executor the live system
   * knows of this session, one per task no live executor stands for.
   */
  private publishWorkers(
    now: number,
    endedByTask: ReadonlyMap<string, "completed" | "stopped">,
  ): {
    stages: Stage[];
    rows: WorkItem[];
    tasks: Map<string, { status: ItemStatus; staleHours?: number }>;
    alive: number;
  } {
    const main = this.main?.fold;
    const byId = new Map<string, WorkItem>(
      main?.items.map((item) => [item.id, item] as const) ?? [],
    );
    const stateOf = (idle: number): { status: ItemStatus; staleHours?: number } =>
      idle > IDLE_SECONDS
        ? { status: "stale", staleHours: idleHours(idle * 1000) }
        : { status: "running" };
    const stages: Stage[] = [];
    const rows: WorkItem[] = [];
    let alive = 0;
    for (const stream of this.executors.values()) {
      // Once its first request is read, the executor is tied for good to the
      // call that launched it. Before that (a session the harness has not
      // named yet) the birth alone ties it to the last call before it that
      // launches an AI, so the task of that call is not shown twice; that tie
      // is looked for again whenever the session makes another call.
      if (!stream.linked) {
        if (stream.fold.firstPrompt !== null) stream.linked = true;
        const calls = main?.items.length ?? 0;
        if (stream.linked || stream.tiedCalls !== calls) {
          stream.tiedCalls = calls;
          const call = callForExecutor(
            {
              started_ms: stream.startedMs ?? 0,
              first_prompt: stream.fold.firstPrompt,
            },
            this.launchCalls(),
          );
          if (call !== null) {
            stream.parent = call;
            for (const item of stream.fold.items) item.parent = call;
          }
        }
      }
      const state = stream.ended
        ? { status: "done" as const }
        : stateOf(
            streamIdleSeconds(stream.fold.lastLineMs, stream.fileMtimeMs, now),
          );
      const own: WorkItem[] = [];
      for (const source of stream.fold.items) {
        // A call the executor was waiting for when its process ended never got its result.
        const row =
          stream.ended && source.status === "running"
            ? ({ ...source, status: "interrupted" } as WorkItem)
            : this.derive(source, state.staleHours, endedByTask);
        own.push(row);
        rows.push(row);
      }
      if (state.status === "running") alive++;
      const call = stream.parent === null ? undefined : byId.get(stream.parent);
      const stage: Stage = {
        agent: stream.agentId ?? "",
        delegation: stream.parent,
        title: call
          ? workerTitle(call)
          : executorTitle(stream.agentId ?? "", stream.fold.firstPrompt),
        status: state.status,
        items: own,
        changes: changedFiles(own),
        worker: {
          kind: "executor",
          since:
            call?.ts ??
            stream.fold.items[0]?.ts ??
            new Date(stream.startedMs ?? 0).toISOString(),
          ...(stream.foreign ? { session: stream.foreign } : {}),
        },
      };
      for (const row of own) if (row.model !== undefined) stage.model = row.model;
      if (state.status === "stale") stage.staleHours = state.staleHours ?? 1;
      if (state.status === "running") stage.waiting = true;
      stages.push(stage);
    }
    const tasks = new Map<string, { status: ItemStatus; staleHours?: number }>();
    for (const [taskId, call] of main?.background ?? []) {
      // An executor alive under the same call is what the task is: one card.
      const covered = [...this.executors.values()].some(
        (stream) => !stream.ended && stream.parent === call.id,
      );
      const state = stateOf(this.taskIdleSeconds(taskId, now));
      tasks.set(taskId, state);
      if (covered) continue;
      if (state.status === "running") alive++;
      const source = this.liveTask(call, tasks) ?? call;
      const member: WorkItem = {
        ...source,
        agent: taskWorkerId(taskId),
        parent: call.id,
      };
      const output = outputLine(this.outputs.get(taskId)?.tail);
      const stage: Stage = {
        agent: member.agent ?? "",
        delegation: call.id,
        title: workerTitle(call),
        status: state.status,
        items: [member],
        changes: [],
        worker: {
          kind: "task",
          taskId,
          ...(call.ts ? { since: call.ts } : {}),
          ...(output !== "" ? { output } : {}),
        },
      };
      if (state.status === "stale") stage.staleHours = state.staleHours ?? 1;
      if (state.status === "running") stage.waiting = true;
      stages.push(stage);
    }
    return { stages, rows, tasks, alive };
  }

  /**
   * The "sem atividade" states turn on with the clock, not with the data:
   * this says, per stream, how many hours it has been stale (0 when it is
   * not), so a poll that read nothing knows whether the list changed anyway.
   */
  private idleKey(now: number): string {
    return this.idleSeconds(now).map(idleMark).join(",");
  }

  /**
   * Everything the streams say about each sub-agent (an agent launched by
   * an agent has its signals in that agent's transcript), and what its meta
   * file says: `finished`, with the file's own last write as the carimbo.
   */
  private agentSignals(): Map<string, AgentSignal[]> {
    const byAgent = new Map<string, AgentSignal[]>();
    const add = (agent: string, signal: AgentSignal): void => {
      const list = byAgent.get(agent);
      if (list) list.push(signal);
      else byAgent.set(agent, [signal]);
    };
    for (const stream of this.streams()) {
      for (const signal of stream.fold.signals) {
        if (signal.kind === "interrupted-notice") {
          if (stream.agentId !== null) add(stream.agentId, signal);
        } else add(`agent-${signal.taskId}`, signal);
      }
      if (
        stream.agentId !== null &&
        stream.meta.finished === true &&
        stream.meta.mtimeMs !== null
      )
        add(stream.agentId, {
          kind: "meta-finished",
          atMs: stream.meta.mtimeMs,
        });
    }
    return byAgent;
  }

  private publish(): void {
    const now = this.now();
    const streams = this.streams();
    const idle = this.idleSeconds(now);
    this.publishedIdle = idle.map(idleMark).join(",");
    const signals = this.agentSignals();
    // How every background launch ended, by the task id the transcript uses
    // (the agent id, without the stream's `agent-` prefix): a delegation row
    // that was never tied to its agent's stream still gets to know.
    const endedByTask = new Map<string, "completed" | "stopped">();
    for (const stream of streams) {
      for (const signal of stream.fold.signals) {
        if (signal.kind === "notice-completed")
          endedByTask.set(signal.taskId, "completed");
        else if (
          signal.kind === "notice-stopped" ||
          signal.kind === "task-stop"
        )
          endedByTask.set(signal.taskId, "stopped");
      }
    }
    // The state of every agent comes first: a delegation row in any stream
    // follows the agent it launched, wherever that stream comes in the order.
    const views = new Map<string, AgentView>();
    // A watch did not read these: by the rule that marks them stale, their
    // launches are over.
    for (const agent of this.pastHour)
      if (!views.has(agent)) views.set(agent, { status: "stale", staleHours: 1 });
    for (let i = 0; i < streams.length; i++) {
      const stream = streams[i];
      if (stream.agentId === null) continue;
      const state = deriveAgentState(
        stream.fold,
        signals.get(stream.agentId) ?? [],
        // The harness's own word that it closed the agent.
        stream.meta.finished === true,
      );
      const status: AgentView["status"] =
        state.status === "running" && idle[i] > IDLE_SECONDS
          ? "stale"
          : state.status;
      const view: AgentView = { status };
      if (status === "stale") view.staleHours = idleHours(idle[i] * 1000);
      if (status === "running" && state.waiting === true) view.waiting = true;
      views.set(stream.agentId, view);
    }
    const items: WorkItem[] = [];
    let lastActionMs: number | null = null;
    this.views.clear();
    for (const [agent, view] of views) this.views.set(agent, view);
    // The work in the background: its cards, its rows, and what each task
    // still out makes of the row that launched it.
    const workers = this.publishWorkers(now, endedByTask);
    // A TUI transcript has no per-message timestamps (every row carries the
    // session's createdAt), so its "at work" clock is the mirror file's own
    // last write, which rsync keeps equal to the source's.
    const byWrite =
      this.sessionId !== null && isCavaloSessionId(this.sessionId);
    for (let i = 0; i < streams.length; i++) {
      const stream = streams[i];
      const staleHours =
        idle[i] > IDLE_SECONDS ? idleHours(idle[i] * 1000) : undefined;
      for (const source of stream.fold.items) {
        const live = this.liveTask(source, workers.tasks);
        items.push(
          this.derive(live ?? source, live ? undefined : staleHours, endedByTask),
        );
      }
      const last = byWrite ? stream.fileMtimeMs : stream.fold.lastLineMs;
      if (
        last !== null &&
        last !== undefined &&
        (lastActionMs === null || last > lastActionMs)
      )
        lastActionMs = last;
    }
    items.push(...workers.rows);
    // Who is working: the agents with a stream (tied by id) plus the launches
    // the transcript alone proves, both named by the task id, so one agent
    // known by two names counts once.
    const workingIds = new Set<string>();
    for (const [agent, view] of views)
      if (view.status === "running")
        workingIds.add(agent.replace(/^agent-/, ""));
    for (const item of items)
      if (
        item.asyncLaunch === true &&
        item.status === "running" &&
        item.agentId
      )
        workingIds.add(item.agentId.replace(/^agent-/, ""));
    const working = workingIds.size;
    // ISO timestamps with the same zone sort as plain strings.
    items.sort((a, b) =>
      (a.ts ?? "") < (b.ts ?? "") ? -1 : (a.ts ?? "") > (b.ts ?? "") ? 1 : 0,
    );
    this.dirty = false;
    this.snapshot = {
      phase: this.phase,
      sessionId: this.sessionId,
      model: this.main?.fold.model,
      firstPrompt: this.main?.fold.firstPrompt ?? null,
      items,
      stages: [
        // An executor's rows have their card, built with the worker's: to
        // the sub-agents' grouping go the rows of sub-agents only.
        ...buildStages(
          items.filter((item) => !this.executors.has(item.agent ?? "")),
          (agent) => this.views.get(agent) ?? { status: "running" },
        ),
        ...workers.stages,
      ],
      changes: changedFiles(items),
      lastActivityAt: this.lastActivityAt,
      lastActionMs,
      truncated: this.truncated,
      error: this.error,
      /** Sub-agents still working, and work of the session still out in the background. */
      backgroundAgents: working + workers.alive,
    };
    for (const listener of this.listeners) listener();
    this.syncWork();
  }

  /**
   * A delegation follows its sub-agent: it reads as running while the agent
   * works (the harness already answered the call "launched"), as interrupted
   * when the agent was stopped, as stale when nobody heard of the agent for
   * over an hour; the rows of that agent follow it too. Every other row goes
   * out as it is, except that a call still waiting in a stream without
   * activity is stale: a sub-agent's rows know their agent and their
   * delegation from the moment they are read.
   */
  private derive(
    item: WorkItem,
    staleHours: number | undefined,
    endedByTask: ReadonlyMap<string, "completed" | "stopped">,
  ): WorkItem {
    const stale = (row: WorkItem, hours: number | undefined): WorkItem =>
      hours === undefined
        ? row
        : { ...row, status: "stale", staleHours: hours };
    const delegation = DELEGATE_TOOLS.has(item.tool ?? "");
    const agent = delegation ? item.agentId : item.agent;
    const view = agent === undefined ? undefined : this.views.get(agent);
    if (
      view !== undefined &&
      item.status !== "error" &&
      (delegation || item.status === "running")
    ) {
      if (view.status === "running") {
        if (!(delegation && item.status === "done")) return item;
        // A launch answered at once reads as running while the agent is; it
        // says too when the agent is only waiting.
        return view.waiting === true
          ? { ...item, status: "running", waiting: true }
          : { ...item, status: "running" };
      }
      if (view.status === "interrupted")
        return { ...item, status: "interrupted" };
      if (view.status === "stale")
        return stale({ ...item, status: "running" }, view.staleHours);
    }
    // An async launch the transcript proves but no agent stream backs yet
    // still counts: the placeholder result is not the agent's work, and
    // waiting for the listing and the read would hide it. It stays running
    // until a task notification says it ended (stopped reads as interrupted);
    // only the idleness of its own stream marks it stale.
    if (
      delegation &&
      item.asyncLaunch === true &&
      item.status === "done" &&
      view === undefined &&
      !(agent !== undefined && this.vanished.has(agent.replace(/^agent-/, "")))
    ) {
      const end =
        agent === undefined
          ? undefined
          : endedByTask.get(agent.replace(/^agent-/, ""));
      if (end === undefined)
        return stale({ ...item, status: "running" }, staleHours);
      if (end === "stopped") return { ...item, status: "interrupted" };
    }
    return item.status === "running" ? stale(item, staleHours) : item;
  }
}

export function useWorkFeed(args: {
  active: boolean;
  sessionId: string | null;
  /** Told, at every change, whether the session is at work (`WorkFeed.work`). */
  onWork?: (work: TabWork | null) => void;
}): FeedSnapshot {
  const feedRef = useRef<WorkFeed | null>(null);
  if (!feedRef.current) feedRef.current = new WorkFeed();
  const feed = feedRef.current;
  const { active, sessionId, onWork } = args;

  useEffect(() => {
    if (!active || !sessionId) {
      feed.stop();
      return;
    }
    feed.start(sessionId);
    void feed.tick();
    const timer = window.setInterval(() => void feed.tick(), POLL_MS);
    return () => {
      window.clearInterval(timer);
      feed.stop();
    };
  }, [active, sessionId, feed]);

  // Told of the state as it stands when it arrives, and again at every
  // change. Leaving forgets the tab, whichever cleanup runs first.
  useEffect(() => {
    feed.onWork = onWork ?? null;
    onWork?.(feed.work());
    return () => {
      feed.onWork = null;
      onWork?.(null);
    };
  }, [feed, onWork]);

  return useSyncExternalStore(
    feed.subscribe,
    feed.getSnapshot,
    feed.getSnapshot,
  );
}
