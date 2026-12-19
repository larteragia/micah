/**
 * The rsync that keeps the local TUI mirror fresh, driven outside React on
 * the resolver pattern: one loop, one config, started only while the panel is
 * open. Everything is inert until the user turns the mirror on in the
 * settings and fills both endpoints (the defaults are off and empty), so a
 * fresh install reads nothing and reaches nowhere.
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";

/** Cadence while the panel is open: the 1 s poll of the feed reads only the
 * local mirror; the network is touched at this pace, never per poll. */
export const SYNC_MS = 8000;

export type MirrorConfig = {
  enabled: boolean;
  host: string;
  remoteRoot: string;
  sshConfig: string;
};

export type SyncOutcome = {
  ok: boolean | null;
  detail: string | null;
  atMs: number | null;
  failures: number;
};

const IDLE: SyncOutcome = { ok: null, detail: null, atMs: null, failures: 0 };

type SyncResult = { ok: boolean; detail: string; duration_ms: number };

type Timers = {
  setTimeout: (fn: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
};

export class CavaloSyncLoop {
  private readonly call: typeof invoke;
  private readonly timers: Timers;
  private readonly now: () => number;
  private readonly listeners = new Set<() => void>();
  private config: MirrorConfig | null = null;
  private alive = 0;
  private timer = 0;
  private outcome: SyncOutcome = IDLE;

  constructor(
    call: typeof invoke = invoke,
    timers: Timers = window,
    now: () => number = Date.now,
  ) {
    this.call = call;
    this.timers = timers;
    this.now = now;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): SyncOutcome => this.outcome;

  start(config: MirrorConfig | null): void {
    const same = (a: MirrorConfig | null, b: MirrorConfig | null) =>
      a === b ||
      (a !== null &&
        b !== null &&
        a.enabled === b.enabled &&
        a.host === b.host &&
        a.remoteRoot === b.remoteRoot &&
        a.sshConfig === b.sshConfig);
    if (same(this.config, config)) return;
    this.config = config;
    this.alive++;
    this.timers.clearTimeout(this.timer);
    if (!this.usable()) {
      this.set(IDLE);
      return;
    }
    void this.run();
  }

  stop(): void {
    this.start(null);
  }

  private usable(): boolean {
    const config = this.config;
    return config !== null && config.enabled && config.remoteRoot.trim() !== "";
  }

  private set(outcome: SyncOutcome): void {
    this.outcome = outcome;
    for (const listener of this.listeners) listener();
  }

  private async run(): Promise<void> {
    const alive = ++this.alive;
    // A config change leaves the previous loop behind at its next await:
    // only the generation that owns the config writes the outcome or
    // schedules the next tick, so two loops never fight over the cadence.
    for (;;) {
      if (this.alive !== alive || !this.usable()) return;
      const config = this.config;
      if (!config) return;
      try {
        const res = await this.call<SyncResult>("cavalo_session_sync", {
          host: config.host.trim(),
          remoteRoot: config.remoteRoot.trim(),
          sshConfig: config.sshConfig.trim() || undefined,
        });
        if (this.alive !== alive) return;
        this.set({
          ok: res.ok,
          detail: res.ok ? null : res.detail,
          atMs: this.now(),
          failures: res.ok ? 0 : this.outcome.failures + 1,
        });
      } catch (e) {
        if (this.alive !== alive) return;
        this.set({
          ok: false,
          detail: e instanceof Error ? e.message : String(e),
          atMs: this.now(),
          failures: this.outcome.failures + 1,
        });
      }
      await new Promise<void>((resolve) => {
        if (this.alive !== alive) return resolve();
        this.timer = this.timers.setTimeout(resolve, SYNC_MS);
      });
    }
  }
}

/** Runs the mirror while `active` and the settings say so; silent otherwise.
 * Each surface owns its loop: closing one panel never stops another's.
 * Returns the loop's outcome snapshot so a surface can show (or log) how the
 * mirror is doing: the last-good-data contract lives in the feed, this only
 * says whether the refresh itself is healthy. */
export function useCavaloMirrorSync(
  active: boolean,
  config: MirrorConfig,
): SyncOutcome {
  const ref = useRef<CavaloSyncLoop | null>(null);
  if (!ref.current) ref.current = new CavaloSyncLoop();
  const loop = ref.current;
  useEffect(() => {
    const enabled = active && config.enabled && config.remoteRoot.trim() !== "";
    loop.start(enabled ? config : null);
    return () => loop.stop();
  }, [
    loop,
    active,
    config.enabled,
    config.host,
    config.remoteRoot,
    config.sshConfig,
  ]);
  return useSyncExternalStore(
    loop.subscribe,
    loop.getSnapshot,
    loop.getSnapshot,
  );
}
