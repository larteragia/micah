import { describe, expect, it, vi } from "vitest";
import { CavaloSyncLoop, SYNC_MS, type MirrorConfig } from "./cavaloSync";

/** Manual clock: the loop's timeouts fire when the test says so. */
function fakeTimers() {
  const pending = new Map<number, () => void>();
  let next = 1;
  return {
    timers: {
      setTimeout: (fn: () => void, _ms: number) => {
        const id = next++;
        pending.set(id, fn);
        return id;
      },
      clearTimeout: (id: number) => {
        pending.delete(id);
      },
    },
    flush: () => {
      const run = [...pending.values()];
      pending.clear();
      for (const fn of run) fn();
    },
    pendingCount: () => pending.size,
  };
}

const ON: MirrorConfig = {
  enabled: true,
  host: "um-host",
  remoteRoot: "~/.cavalo-magico",
  sshConfig: "",
};
const OFF: MirrorConfig = {
  enabled: false,
  host: "",
  remoteRoot: "",
  sshConfig: "",
};

async function tick(): Promise<void> {
  await new Promise((r) => setImmediate(r));
}

describe("cavaloSync", () => {
  it("never calls the sync while disabled or without a remote root", async () => {
    const call = vi.fn(() =>
      Promise.resolve({ ok: true, detail: "", duration_ms: 5 }),
    );
    const { timers } = fakeTimers();
    const loop = new CavaloSyncLoop(call as never, timers);
    loop.start(OFF);
    loop.start({ enabled: true, host: "h", remoteRoot: "  ", sshConfig: "" });
    await tick();
    expect(call).not.toHaveBeenCalled();
    loop.stop();
  });

  it("syncs at once when started, with the trimmed endpoints", async () => {
    const call = vi.fn(() =>
      Promise.resolve({ ok: true, detail: "", duration_ms: 5 }),
    );
    const { timers } = fakeTimers();
    const loop = new CavaloSyncLoop(call as never, timers);
    loop.start(ON);
    await tick();
    expect(call).toHaveBeenCalledWith("cavalo_session_sync", {
      host: "um-host",
      remoteRoot: "~/.cavalo-magico",
    });
    expect(loop.getSnapshot()).toMatchObject({ ok: true, failures: 0 });
    loop.stop();
  });

  it("keeps counting failures while the mirror is unreachable", async () => {
    const call = vi.fn(() =>
      Promise.resolve({
        ok: false,
        detail: "rsync estourou o prazo",
        duration_ms: 15000,
      }),
    );
    const { timers, flush, pendingCount } = fakeTimers();
    const loop = new CavaloSyncLoop(call as never, timers);
    loop.start(ON);
    await tick();
    expect(loop.getSnapshot()).toMatchObject({ ok: false, failures: 1 });
    expect(pendingCount()).toBe(1);
    flush();
    await tick();
    await tick();
    expect(loop.getSnapshot()).toMatchObject({ ok: false, failures: 2 });
    expect(call).toHaveBeenCalledTimes(2);
    loop.stop();
  });

  it("stops cleanly and resets the outcome", async () => {
    const call = vi.fn(() =>
      Promise.resolve({ ok: true, detail: "", duration_ms: 5 }),
    );
    const { timers, flush } = fakeTimers();
    const loop = new CavaloSyncLoop(call as never, timers);
    loop.start(ON);
    await tick();
    expect(loop.getSnapshot().ok).toBe(true);
    loop.stop();
    await tick();
    expect(loop.getSnapshot()).toMatchObject({ ok: null, failures: 0 });
    // The cadence timer is gone: nothing fires after stop.
    flush();
    await tick();
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("restarts when the config changes", async () => {
    const call = vi.fn(() =>
      Promise.resolve({ ok: true, detail: "", duration_ms: 5 }),
    );
    const { timers } = fakeTimers();
    const loop = new CavaloSyncLoop(call as never, timers);
    loop.start(ON);
    await tick();
    loop.start({ ...ON, host: "outro-host" });
    await tick();
    expect(call).toHaveBeenLastCalledWith("cavalo_session_sync", {
      host: "outro-host",
      remoteRoot: "~/.cavalo-magico",
    });
    loop.stop();
  });

  it("keeps the loop alive when the call throws", async () => {
    const call = vi.fn(() => Promise.reject(new Error("sem comando")));
    const { timers, flush } = fakeTimers();
    const loop = new CavaloSyncLoop(call as never, timers);
    loop.start(ON);
    await tick();
    await tick();
    expect(loop.getSnapshot()).toMatchObject({ ok: false, failures: 1 });
    flush();
    await tick();
    await tick();
    expect(loop.getSnapshot()?.failures).toBe(2);
    loop.stop();
  });

  it("the cadence is not the feed poll", () => {
    expect(SYNC_MS).toBeGreaterThanOrEqual(5000);
  });
});
