/**
 * The watch of the tabs the AI at Work panel is not reading.
 *
 * The panel reads the session of one tab, while it is open on it. The icon
 * of every other tab glows by the same reading, so somebody has to read
 * those sessions too. This does, while the column of tabs is on screen and
 * only then (a column collapsed to nothing is not: its panel stays mounted
 * with no width, and the watch looks at the width), at a cost of its own:
 *
 * - a tab at rest is asked one metadata request every 15 s, and read whole
 *   every 60 s (the listing of sub-agents and of executors);
 * - a tab at work, or written to in the last three minutes, is read whole
 *   every 5 s;
 * - the first read of a stream is the end the reader answers (256 KB),
 *   never the whole transcript, and two tabs take theirs per round.
 *
 * A tab bound to no session is read by the session of the Claude CLI alive
 * in its own focused pane, asked the way the panel asks (`claudeOfPane`,
 * `sessionWrittenBy`), and nothing is ever written: the binding stays the
 * panel's to make. A tab that leaves the watch (closed, or taken by the
 * panel) in the middle of a read is dropped there: nothing is read or told
 * for it any more.
 */
import {
  type AgentPhase,
  type AgentTabStatus,
  tabAgentStatus,
  useAgentActivityStore,
} from "@/modules/terminal/lib/agentActivity";
import { tabPtyIds } from "@/modules/tabs/TabIcon";
import type { TabWork } from "@/modules/tabs/lib/tabGlow";
import { useTabWorkStore } from "@/modules/tabs/lib/tabWorkStore";
import type { Tab } from "@/modules/tabs/lib/useTabs";
import { findLeafCwd } from "@/modules/terminal/lib/panes";
import type { ExecutorInfo } from "./workers";
import { useEffect, useState, type RefObject } from "react";
import {
  type LiveReader,
  routingReader,
  type TailReader,
  WorkFeed,
} from "./useWorkFeed";
import {
  type ClaudeProcess,
  claudeOfPane,
  sessionWrittenBy,
} from "./useSessionScope";

/** One round of the watch. */
export const WATCH_TICK_MS = 5000;
/** A tab at rest is asked every third round, and read whole every twelfth. */
export const WATCH_IDLE_EVERY = 3;
export const WATCH_FULL_EVERY = 12;
/** Written to this recently, a tab is read as if at work. */
export const WATCH_HOT_SECONDS = 180;
/** Tabs taking the first read of their session in one round. */
export const WATCH_FIRST_READS = 2;
/** With tabs still waiting for that first read, the next round comes this soon. */
export const WATCH_WARM_AGAIN_MS = 500;
/**
 * Past this much of its transcript read since the first read, a watched tab
 * starts over from the end: a session of hours is not held whole for an icon.
 */
export const WATCH_FED_MAX_BYTES = 2 * 1024 * 1024;
/**
 * After the detector wakes a tab, one more read this long later: the
 * harness may write the prompt a moment after its marker.
 */
const WAKE_RETRY_MS = 700;

export type WatchedTab = {
  tabId: number;
  /** The session the tab is bound to; null while it is bound to none. */
  session: string | null;
  /** The tab's panes, for the detector of agents. */
  ptyIds: readonly number[];
  /** The pane the tab asks for a Claude of its own, and its directory. */
  leafId: number | null;
  cwd: string | null;
};

/** The detector of agents, as the watch asks it: its state and its changes. */
type ActivityState = {
  phases: Record<number, AgentPhase>;
  agents: Record<number, string>;
};
/**
 * The tabs of the column the watch reads: the terminals that are the
 * person's own. A private terminal is never read, and no other kind of tab
 * has a session.
 */
export function watchedTabs(tabs: readonly Tab[]): WatchedTab[] {
  return tabs.flatMap((tab) => {
    if (tab.kind !== "terminal" || tab.private) return [];
    return [
      {
        tabId: tab.id,
        session: tab.sessao ?? null,
        ptyIds: tabPtyIds(tab),
        leafId: tab.activeLeafId,
        cwd:
          findLeafCwd(tab.paneTree, tab.activeLeafId) ?? tab.cwd ?? null,
      },
    ];
  });
}

type Activity = {
  getState: () => ActivityState;
  subscribe: (listener: (state: ActivityState, before: ActivityState) => void) => () => void;
};
type Timers = Pick<Window, "setInterval" | "clearInterval" | "setTimeout" | "clearTimeout">;

export type WatchDeps = {
  reader?: TailReader & LiveReader;
  now?: () => number;
  timers?: Timers;
  activity?: Activity;
  /** The Claude CLI in the foreground of a pane; null when the pane runs none. */
  process?: (leafId: number) => Promise<ClaudeProcess | null>;
  /** The session a CLI has written since it started. */
  written?: (cwd: string, live: ClaudeProcess) => Promise<string | null>;
  /** Told, per tab, what was read of its session; null forgets the tab. */
  setWork?: (tabId: number, work: TabWork | null) => void;
};

type Watched = {
  tab: WatchedTab;
  /** The session being read: the tab's own, or the one its live Claude drives. */
  session: string | null;
  feed: WorkFeed | null;
  ticks: number;
  /** Whether the tab was asked once: its transcript read, or nothing found to read. */
  read: boolean;
  /** Until when the tab is read as if at work. */
  hotUntil: number;
  /** What the detector said of the tab the last time it changed. */
  signal: AgentTabStatus["state"];
};

const awake = (signal: AgentTabStatus["state"]): boolean =>
  signal === "working" || signal === "attention";

export class TabWatch {
  private readonly watched = new Map<number, Watched>();
  private readonly reader: TailReader & LiveReader;
  /** The reader every feed reads through: the live system is asked once per round, for all. */
  private readonly shared: TailReader & LiveReader;
  /** The live system's answer for the round in course. */
  private listing: Promise<ExecutorInfo[]> | null = null;
  private readonly now: () => number;
  private readonly timers: Timers;
  private readonly activity: Activity;
  private readonly process: (leafId: number) => Promise<ClaudeProcess | null>;
  private readonly written: (cwd: string, live: ClaudeProcess) => Promise<string | null>;
  private readonly tell: (tabId: number, work: TabWork | null) => void;
  private timer = 0;
  private unlisten: (() => void) | null = null;
  private inRound = false;

  constructor(deps: WatchDeps = {}) {
    this.reader = deps.reader ?? routingReader;
    this.now = deps.now ?? Date.now;
    this.timers = deps.timers ?? window;
    this.activity = deps.activity ?? useAgentActivityStore;
    this.process = deps.process ?? claudeOfPane;
    this.written = deps.written ?? sessionWrittenBy;
    this.tell =
      deps.setWork ??
      ((tabId, work) => useTabWorkStore.getState().setWork(tabId, work));
    this.shared = {
      ...this.reader,
      executors: () => (this.listing ??= this.reader.executors("")),
    };
  }

  /** The tabs to read: those of the list that the panel is not reading. */
  sync(tabs: readonly WatchedTab[], panelTabId: number | null): void {
    const keep = new Set<number>();
    for (const tab of tabs) {
      if (tab.tabId === panelTabId) continue;
      keep.add(tab.tabId);
      const known = this.watched.get(tab.tabId);
      if (known === undefined)
        this.watched.set(tab.tabId, {
          tab,
          session: null,
          feed: null,
          ticks: 0,
          read: false,
          hotUntil: 0,
          signal: null,
        });
      else known.tab = tab;
    }
    for (const [tabId, w] of this.watched) {
      if (keep.has(tabId)) continue;
      w.feed?.stop();
      this.tell(tabId, null);
      this.watched.delete(tabId);
    }
  }

  /** Rounds from now on, and a read the moment the detector wakes a tab. */
  start(): void {
    if (this.timer !== 0) return;
    this.unlisten = this.activity.subscribe((state, before) => {
      if (state.phases === before.phases && state.agents === before.agents)
        return;
      this.woke(state.phases, state.agents);
    });
    this.timers.setTimeout(() => void this.tick(), 0);
    this.timer = this.timers.setInterval(() => void this.tick(), WATCH_TICK_MS);
  }

  /** No more rounds: every tab is forgotten, and told so. */
  stop(): void {
    if (this.timer !== 0) this.timers.clearInterval(this.timer);
    this.timer = 0;
    this.unlisten?.();
    this.unlisten = null;
    for (const [tabId, w] of this.watched) {
      w.feed?.stop();
      this.tell(tabId, null);
    }
    this.watched.clear();
  }

  /** One round: every tab at its own cadence. */
  async tick(): Promise<void> {
    if (this.inRound) return;
    this.inRound = true;
    // The live system is asked once for every tab of the round.
    this.listing = null;
    try {
      let firstReads = 0;
      let waiting = 0;
      for (const w of this.watched.values()) {
        w.ticks++;
        const whole =
          this.isHot(w) || w.ticks % WATCH_FULL_EVERY === 0;
        if (w.read && !whole && w.ticks % WATCH_IDLE_EVERY !== 0) continue;
        if (!w.read && firstReads >= WATCH_FIRST_READS) {
          waiting++;
          continue;
        }
        if (!w.read) firstReads++;
        await this.read(w, whole);
      }
      // Tabs still waiting for their first read do not wait a whole round:
      // another comes soon, again with a few of them.
      if (waiting > 0)
        this.timers.setTimeout(() => this.tick(), WATCH_WARM_AGAIN_MS);
    } finally {
      this.inRound = false;
    }
  }

  /** Read as at work: something of its own is happening, or was just now. */
  private isHot(w: Watched): boolean {
    if (this.now() < w.hotUntil) return true;
    const work = w.feed?.work() ?? null;
    if (work?.state === "live") return true;
    if (work?.state === "open" && work.fresh) return true;
    const idle = w.feed?.writtenIdleSeconds() ?? null;
    return idle !== null && idle <= WATCH_HOT_SECONDS;
  }

  /** The detector woke a tab: read it now, keep it at work for a while. */
  private woke(phases: ActivityState["phases"], agents: ActivityState["agents"]): void {
    for (const w of this.watched.values()) {
      const signal = tabAgentStatus(phases, agents, w.tab.ptyIds).state;
      const was = awake(w.signal);
      w.signal = signal;
      if (!awake(signal) || was) continue;
      w.hotUntil = this.now() + WATCH_HOT_SECONDS;
      this.listing = null;
      void this.read(w, true);
      this.timers.setTimeout(() => {
        if (this.watched.get(w.tab.tabId) !== w) return;
        this.listing = null;
        void this.read(w, true);
      }, WAKE_RETRY_MS);
    }
  }

  /**
   * The reading starts again from the end of the transcript. The tab is not
   * told it stopped glowing in between: the glow does not blink.
   */
  private async startOver(w: Watched, whole: boolean): Promise<void> {
    if (w.feed === null || w.session === null || !this.held(w)) return;
    w.feed.onWork = null;
    w.feed.stop();
    w.feed = null;
    w.session = null;
    w.read = false;
    await this.read(w, whole);
  }

  /**
   * The session of the Claude alive in the tab's own focused pane, in the
   * order the panel follows it: what the harness's registry says the CLI
   * drives, then its command line, then what it wrote since it started.
   */
  private async sessionOfPane(tab: WatchedTab): Promise<string | null> {
    if (tab.leafId === null) return null;
    const live = await this.process(tab.leafId);
    if (live === null) return null;
    return (
      live.driving ||
      live.session ||
      (tab.cwd !== null ? await this.written(tab.cwd, live) : null)
    );
  }

  /** Whether the tab is still the watch's: one that left is not read or told. */
  private held(w: Watched): boolean {
    return this.watched.get(w.tab.tabId) === w;
  }

  private async read(w: Watched, whole: boolean): Promise<void> {
    try {
      let session = w.tab.session;
      if (session === null) session = await this.sessionOfPane(w.tab);
      if (!this.held(w)) return;
      if (session === null) {
        // Nothing to read: what an earlier Claude of the pane left is over.
        if (w.feed !== null) {
          w.feed.stop();
          w.feed = null;
          w.session = null;
        }
        w.read = true;
        return;
      }
      if (w.feed === null || w.session !== session) {
        w.feed?.stop();
        w.session = session;
        w.feed = new WorkFeed(this.shared, this.now, { watch: true });
        // Told only from the first read on: a feed that read nothing says
        // nothing (it would say the tab stopped glowing).
        w.feed.start(session);
        w.feed.onWork = (work) => this.tell(w.tab.tabId, work);
        w.read = false;
      }
      await w.feed.tick({ mainOnly: !whole });
      // It left while being read: its feed was stopped on the way out.
      if (!this.held(w)) return;
      w.read = true;
      if (w.feed.readBytes() > WATCH_FED_MAX_BYTES)
        await this.startOver(w, whole);
    } catch {
      // A read that failed leaves the tab with what it was last told.
    }
  }
}

let singleton: TabWatch | null = null;

/** The watch of this window, made the first time the column of tabs needs it. */
function watchOf(): TabWatch {
  if (singleton === null) singleton = new TabWatch();
  return singleton;
}

/**
 * Whether the column of tabs is on screen, by its width. The sidebar
 * collapsed leaves the column mounted with no width at all.
 */
export const columnShown = (width: number): boolean => width > 0;

/**
 * Reads, while it is on screen, the tabs the panel is not reading: the
 * icons of the other tabs glow by the same reading the panel makes. The
 * element is the column's own: it has a width while it is on screen, and
 * none while the sidebar is collapsed (the panel keeps it mounted).
 */
export function useTabWatch(
  tabs: readonly WatchedTab[],
  panelTabId: number | null,
  element: RefObject<HTMLElement | null>,
): void {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const node = element.current;
    if (node === null) return;
    const look = () =>
      setShown(columnShown(node.getBoundingClientRect().width));
    look();
    const observer = new ResizeObserver(look);
    observer.observe(node);
    return () => observer.disconnect();
  }, [element]);
  useEffect(() => {
    if (!shown) return;
    const watch = watchOf();
    watch.start();
    return () => watch.stop();
  }, [shown]);
  useEffect(() => {
    if (!shown) return;
    watchOf().sync(tabs, panelTabId);
  }, [shown, tabs, panelTabId]);
}
