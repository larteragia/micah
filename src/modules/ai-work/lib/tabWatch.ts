/**
 * The watch of the tabs the AI at Work panel is not reading.
 *
 * The panel reads the session of one tab, while it is open on it. The icon
 * of every other tab glows by the same reading, so somebody has to read
 * those sessions too. The app mounts this at its root, whatever view the
 * sidebar shows (the column of tabs included), so the glow never depends on
 * a view; a window that is not the one on screen pauses every round. The
 * reading itself, at a cost of its own:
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
 * `sessionWrittenBy`); with no Claude of its own, by the newest session of
 * its directory, while that directory is the tab's alone and was written to
 * in the last minutes. Nothing is ever written: the binding stays the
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
import { liveLeaves } from "@/modules/tabs/lib/liveSessions";
import { ownerOf } from "@/modules/tabs/lib/sessionOwner";
import { useTabWorkStore } from "@/modules/tabs/lib/tabWorkStore";
import type { Tab, TerminalTab } from "@/modules/tabs/lib/useTabs";
import { findLeafCwd, leafIds } from "@/modules/terminal/lib/panes";
import { pickRealSession } from "./maintenanceSession";
import type { ExecutorInfo } from "./workers";
import { useEffect, useRef } from "react";
import type { LiveWork } from "./vida";
import {
  type LiveReader,
  routingReader,
  type TailReader,
  WorkFeed,
} from "./useWorkFeed";
import {
  type ClaudeProcess,
  claudeOfPane,
  type RecentSession,
  recentSessionsOf,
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
/**
 * The fallback by directory only follows a session written to this
 * recently: an idle directory lights nothing, however new its session.
 */
export const WATCH_DIRECTORY_WINDOW_MS = 15 * 60 * 1000;

/**
 * Whether this window is the one on screen. A hidden one pauses the watch
 * without stopping anything, so the readings pick up where they left when
 * it comes back.
 */
const windowShown = (): boolean =>
  typeof document === "undefined" || document.visibilityState !== "hidden";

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
        cwd: findLeafCwd(tab.paneTree, tab.activeLeafId) ?? tab.cwd ?? null,
      },
    ];
  });
}

type Activity = {
  getState: () => ActivityState;
  subscribe: (
    listener: (state: ActivityState, before: ActivityState) => void,
  ) => () => void;
};
type Timers = Pick<
  Window,
  "setInterval" | "clearInterval" | "setTimeout" | "clearTimeout"
>;

export type WatchDeps = {
  reader?: TailReader & LiveReader;
  now?: () => number;
  timers?: Timers;
  activity?: Activity;
  /** The Claude CLI in the foreground of a pane; null when the pane runs none. */
  process?: (leafId: number) => Promise<ClaudeProcess | null>;
  /** The session a CLI has written since it started. */
  written?: (cwd: string, live: ClaudeProcess) => Promise<string | null>;
  /** The sessions of a directory, newest first, as the host lists them. */
  recent?: (cwd: string) => Promise<RecentSession[]>;
  /** The ptys of a tab read NOW, when a signal is judged (2f, C3): the
   * registry of the leaves' terminals lives outside React, and the list a
   * sync froze is stale the moment a pane's pty is born or replaced after
   * the render that handed it. The default reads the app's tab of the
   * moment through `tabPtyIds` — the live registry; the tests stand in for
   * it. */
  ptys?: (tabId: number) => readonly number[];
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

/** Every folder the tab is in: each pane's own, else the tab's. */
function foldersOf(tab: TerminalTab): Set<string> {
  const folders = new Set<string>();
  for (const leaf of leafIds(tab.paneTree)) {
    const cwd = findLeafCwd(tab.paneTree, leaf);
    if (cwd !== undefined) folders.add(cwd);
  }
  if (tab.cwd !== undefined) folders.add(tab.cwd);
  return folders;
}

export class TabWatch {
  private readonly watched = new Map<number, Watched>();
  private readonly reader: TailReader & LiveReader;
  /** The reader every feed reads through: the live system is asked once per round, for all. */
  private readonly shared: TailReader & LiveReader;
  /** The live system's answer for the round in course. */
  private listing: Promise<ExecutorInfo[]> | null = null;
  private live: Promise<LiveWork | null> | null = null;
  private readonly now: () => number;
  private readonly timers: Timers;
  private readonly activity: Activity;
  private readonly process: (leafId: number) => Promise<ClaudeProcess | null>;
  private readonly written: (
    cwd: string,
    live: ClaudeProcess,
  ) => Promise<string | null>;
  private readonly recent: (cwd: string) => Promise<RecentSession[]>;
  private readonly ptys: (tabId: number) => readonly number[];
  private readonly tell: (tabId: number, work: TabWork | null) => void;
  /** Every terminal tab of the app, all spaces, the panel's tab included:
   * the list the folder-uniqueness and the owner rule read. */
  private allTabs: readonly Tab[] = [];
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
    this.recent = deps.recent ?? recentSessionsOf;
    // The judgment's own read of the ptys, at the moment it judges: the
    // tab of the app's last sync, through the live registry. The frozen
    // list the sync handed over is not the judgment's source any more (2f,
    // C3); it stays on WatchedTab as the render's own record.
    this.ptys =
      deps.ptys ??
      ((tabId) => {
        const tab = this.allTabs.find(
          (t) => t.kind === "terminal" && t.id === tabId,
        );
        return tab === undefined ? [] : tabPtyIds(tab);
      });
    this.tell =
      deps.setWork ??
      ((tabId, work) => useTabWorkStore.getState().setWork(tabId, work));
    this.shared = {
      ...this.reader,
      executors: () => (this.listing ??= this.reader.executors("")),
      live: () =>
        (this.live ??= this.reader.live?.("") ?? Promise.resolve(null)),
    };
  }

  /** The tabs to read: those of the list that the panel is not reading.
   * The third list is every terminal tab of the app, all spaces, the
   * panel's tab included: a folder is only one tab's alone against it, and
   * a session another tab owns is not read here. */
  sync(
    tabs: readonly WatchedTab[],
    panelTabId: number | null,
    allTabs: readonly Tab[],
  ): void {
    this.allTabs = allTabs;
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
    if (this.inRound || !windowShown()) return;
    this.inRound = true;
    // The live system is asked once for every tab of the round.
    this.listing = null;
    this.live = null;
    try {
      let firstReads = 0;
      let waiting = 0;
      for (const w of this.watched.values()) {
        w.ticks++;
        // The first read is whole: a tab nobody visited may have only a quiet
        // sub-agent alive, which its own transcript does not show.
        const whole =
          !w.read || this.isHot(w) || w.ticks % WATCH_FULL_EVERY === 0;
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
  private woke(
    phases: ActivityState["phases"],
    agents: ActivityState["agents"],
  ): void {
    if (!windowShown()) return;
    for (const w of this.watched.values()) {
      // The ptys are read here, with the signal in hand (2f, C3) — never
      // the list the last sync froze.
      const signal = tabAgentStatus(phases, agents, this.ptys(w.tab.tabId))
        .state;
      const was = awake(w.signal);
      w.signal = signal;
      if (!awake(signal) || was) continue;
      w.hotUntil = this.now() + WATCH_HOT_SECONDS;
      this.listing = null;
      this.live = null;
      void this.read(w, true);
      this.timers.setTimeout(() => {
        if (this.watched.get(w.tab.tabId) !== w) return;
        this.listing = null;
        this.live = null;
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
   * With no Claude of its own, the newest session of the tab's directory.
   */
  private async sessionOfPane(tab: WatchedTab): Promise<string | null> {
    if (tab.leafId === null) return null;
    const live = await this.process(tab.leafId);
    if (live === null) return this.sessionOfDirectory(tab);
    return (
      live.driving ||
      live.session ||
      (tab.cwd !== null ? await this.written(tab.cwd, live) : null)
    );
  }

  /** Whether another terminal tab is in this folder too, against the watch's
   * own list and against every terminal tab of the app (all spaces, the
   * panel's one included): two tabs in one folder is the owner rule's to
   * tell apart, never the watch's. */
  private folderTaken(tabId: number, cwd: string): boolean {
    for (const w of this.watched.values()) {
      if (w.tab.tabId !== tabId && w.tab.cwd === cwd) return true;
    }
    for (const t of this.allTabs) {
      if (t.kind !== "terminal" || t.id === tabId) continue;
      if (foldersOf(t).has(cwd)) return true;
    }
    return false;
  }

  /** Whether this tab owns the session for the watch's eyes: the owner rule
   * gives it to another tab, the watch reads nothing of it here. */
  private ownedElsewhere(tabId: number, session: string): boolean {
    const owner = ownerOf(this.allTabs, session, liveLeaves());
    return owner !== null && owner !== tabId;
  }

  /**
   * The newest session of the tab's own directory, for a pane that carries
   * no Claude: a headless AI the person launched there writes a transcript
   * no pane of the window drives, and the tab still glows while it works.
   * Only while the directory was written to in the last quarter of an hour
   * (the window is read off the mtimes here, on the client: the host's own
   * written-since filter drops the sessions born headless, the ones this
   * exists for), only while the directory is this tab's alone among every
   * terminal of the app, and only while the session has no owner: a session
   * the rule gave to another tab is not this tab's to glow by. Nothing is
   * ever bound: the next round asks again, and the day the pane carries a
   * Claude of its own, it wins.
   */
  private async sessionOfDirectory(tab: WatchedTab): Promise<string | null> {
    const cwd = tab.cwd;
    if (cwd === null) return null;
    if (this.folderTaken(tab.tabId, cwd)) return null;
    try {
      const list = await this.recent(cwd);
      const floor = this.now() - WATCH_DIRECTORY_WINDOW_MS;
      const session = await pickRealSession(
        list.filter((s) => s.mtime_ms >= floor),
      );
      if (session !== null && this.ownedElsewhere(tab.tabId, session)) {
        return null;
      }
      return session;
    } catch {
      return null;
    }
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
      // A session the owner rule gave to another tab is not read here: one
      // conversation, one reader, whoever the rule says owns it.
      if (session !== null && this.ownedElsewhere(w.tab.tabId, session)) {
        session = null;
      }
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

/** The watch of this window, made the first time the app mounts it. */
function watchOf(): TabWatch {
  if (singleton === null) singleton = new TabWatch();
  return singleton;
}

/**
 * The app's mount of the watch, outside React so it can be tested there.
 * While the tabs handed to it hold a terminal of the person's own, the
 * watch is started and kept in step with the tab the panel is reading;
 * when the last terminal goes, or the mount ends, it is stopped, and every
 * tab it watched is told nothing and forgotten.
 */
export class WatchMount {
  private readonly make: () => TabWatch;
  private started = false;

  constructor(make: () => TabWatch = watchOf) {
    this.make = make;
  }

  /** The tabs of the app, with the tab the panel is reading while it is
   * open, and every terminal tab for the folder and owner rules. */
  sync(
    tabs: readonly WatchedTab[],
    panelTabId: number | null,
    allTabs: readonly Tab[],
  ): void {
    const any = tabs.length > 0;
    if (any === this.started) {
      if (this.started) this.make().sync(tabs, panelTabId, allTabs);
      return;
    }
    this.started = any;
    if (any) {
      this.make().start();
      this.make().sync(tabs, panelTabId, allTabs);
    } else {
      this.make().stop();
    }
  }

  /** The mount ended: whatever the watch was doing is over. */
  unmount(): void {
    this.sync([], null, []);
  }
}

/**
 * Reads the tabs the panel is not reading: the icons of the other tabs glow
 * by the same reading the panel makes. Mounted at the root of the app, so
 * it runs whatever view the sidebar shows and collapsed too, and stops only
 * when no terminal of the person's own is left.
 */
export function useTabWatch(
  tabs: readonly WatchedTab[],
  panelTabId: number | null,
  allTabs: readonly Tab[],
): void {
  const mountRef = useRef<WatchMount | null>(null);
  if (mountRef.current === null) mountRef.current = new WatchMount();
  const mount = mountRef.current;
  useEffect(() => () => mount.unmount(), [mount]);
  useEffect(() => {
    mount.sync(tabs, panelTabId, allTabs);
  }, [mount, tabs, panelTabId, allTabs]);
}
