import { describe, expect, it, vi } from "vitest";
import {
  type HeaderReader,
  isKnownMaintenance,
  MAINTENANCE_PROMPT_MARKER,
  MAINTENANCE_PROMPT_PREFIX,
  pickRealSession,
} from "./maintenanceSession";
import {
  ORIGIN_LABEL,
  reanchorDecision,
  resolveSession,
  type SessionPick,
} from "./sessionPick";
import {
  anchorTarget,
  type ClaudeProcess,
  LIVE_RECHECK_MS,
  LIVE_WAIT_MS,
  LiveResolver,
  pickLive,
  pickWithMaintenance,
  recentSessionOf,
  RESOLVE_RECHECK_MS,
  RESOLVE_RETRY_MS,
  ScopeResolver,
  type Timers,
} from "./useSessionScope";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

function fakeTimers() {
  let now = 0;
  let seq = 1;
  const pending = new Map<number, { at: number; fn: () => void }>();
  const timers: Timers = {
    setTimeout: (fn, ms) => {
      const id = seq++;
      pending.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (id) => {
      pending.delete(id);
    },
  };
  return {
    timers,
    async advance(ms: number) {
      now += ms;
      for (const [id, job] of [...pending]) {
        if (job.at <= now) {
          pending.delete(id);
          job.fn();
        }
      }
      await Promise.resolve();
      await Promise.resolve();
    },
    pending: () => pending.size,
  };
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

describe("ScopeResolver", () => {
  it("resolves the most recent session of the directory and rechecks slowly", async () => {
    const t = fakeTimers();
    const asked: string[] = [];
    const r = new ScopeResolver(async (cwd) => {
      asked.push(cwd);
      return "sessao-1";
    }, t.timers);
    r.start("/repo");
    expect(r.getSnapshot()).toMatchObject({ resolving: true, session: null });
    await flush();
    expect(r.getSnapshot()).toEqual({
      session: "sessao-1",
      forCwd: "/repo",
      resolving: false,
    });
    await t.advance(RESOLVE_RECHECK_MS - 1);
    expect(asked).toHaveLength(1);
    await t.advance(1);
    expect(asked).toEqual(["/repo", "/repo"]);
    expect(t.pending()).toBe(1);
    r.stop();
    expect(r.getSnapshot()).toEqual({
      session: null,
      forCwd: null,
      resolving: false,
    });
    expect(t.pending()).toBe(0);
  });

  it("a directory with no session is asked again every 5 s until one exists", async () => {
    const t = fakeTimers();
    let calls = 0;
    const r = new ScopeResolver(
      async () => (++calls < 3 ? null : "late"),
      t.timers,
    );
    r.start("/repo");
    await flush();
    expect(r.getSnapshot()).toMatchObject({ session: null, resolving: false });
    await t.advance(RESOLVE_RETRY_MS);
    await t.advance(RESOLVE_RETRY_MS);
    expect(r.getSnapshot().session).toBe("late");
    await t.advance(RESOLVE_RETRY_MS);
    expect(calls).toBe(3);
  });

  it("a lookup left behind by a directory change never blocks the new one", async () => {
    const t = fakeTimers();
    const gates = new Map<string, (v: string | null) => void>();
    const r = new ScopeResolver(
      (cwd) => new Promise<string | null>((resolve) => gates.set(cwd, resolve)),
      t.timers,
    );
    r.start("/a");
    r.start("/b");
    // /b is looked up right away even with /a still in flight.
    expect(gates.has("/b")).toBe(true);
    gates.get("/b")?.("sessao-b");
    await flush();
    expect(r.getSnapshot()).toEqual({
      session: "sessao-b",
      forCwd: "/b",
      resolving: false,
    });
    // The late answer of /a is dropped and schedules nothing.
    gates.get("/a")?.("sessao-a");
    await flush();
    expect(r.getSnapshot()).toMatchObject({
      session: "sessao-b",
      forCwd: "/b",
    });
    expect(t.pending()).toBe(1);
    await t.advance(RESOLVE_RECHECK_MS);
    expect(r.getSnapshot()).toMatchObject({
      session: "sessao-b",
      forCwd: "/b",
    });
  });

  it("a failing lookup says so and keeps retrying", async () => {
    const t = fakeTimers();
    let fail = true;
    const r = new ScopeResolver(async () => {
      if (fail) throw new Error("io");
      return "ok";
    }, t.timers);
    r.start("/repo");
    await flush();
    expect(r.getSnapshot()).toEqual({
      session: null,
      forCwd: "/repo",
      resolving: false,
    });
    fail = false;
    await t.advance(RESOLVE_RETRY_MS);
    expect(r.getSnapshot().session).toBe("ok");
  });

  it("starting the same directory again is a no-op", async () => {
    const t = fakeTimers();
    let calls = 0;
    const r = new ScopeResolver(async () => {
      calls++;
      return "s";
    }, t.timers);
    r.start("/repo");
    r.start("/repo");
    await flush();
    expect(calls).toBe(1);
  });
});

const CLI: ClaudeProcess = {
  pid: 4242,
  session: null,
  config_dir: "/home/u/.claude-micah",
  started_ms: 1_000_000,
};

describe("LiveResolver", () => {
  it("a CLI that names its session resolves it at once and asks the pane again in 5 s", async () => {
    const t = fakeTimers();
    const asked: number[] = [];
    const r = new LiveResolver(
      {
        process: async (leaf) => {
          asked.push(leaf);
          return { ...CLI, session: "sessao-retomada" };
        },
        written: async () => {
          throw new Error(
            "o disco nao e lido quando o comando ja diz a sessao",
          );
        },
      },
      t.timers,
    );
    r.start(7, "/repo");
    await flush();
    expect(r.getSnapshot()).toEqual({
      leafId: 7,
      session: "sessao-retomada",
      why: "live-process",
    });
    expect(asked).toEqual([7]);
    await t.advance(LIVE_RECHECK_MS - 1);
    expect(asked).toHaveLength(1);
    await t.advance(1);
    expect(asked).toEqual([7, 7]);
    expect(t.pending()).toBe(1);
    r.stop();
    expect(r.getSnapshot()).toEqual({ leafId: null, session: null, why: null });
    expect(t.pending()).toBe(0);
  });

  it("a CLI that picks its own session is followed by what it writes, asked again every second until then", async () => {
    const t = fakeTimers();
    let written: string | null = null;
    const seen: Array<[string, ClaudeProcess]> = [];
    const r = new LiveResolver(
      {
        process: async () => CLI,
        written: async (cwd, live) => {
          seen.push([cwd, live]);
          return written;
        },
      },
      t.timers,
    );
    r.start(7, "/repo");
    await flush();
    // Nothing written yet: the pane is left to its anchor and its directory.
    expect(r.getSnapshot()).toEqual({ leafId: 7, session: null, why: null });
    await t.advance(LIVE_WAIT_MS - 1);
    expect(seen).toHaveLength(1);
    await t.advance(1);
    expect(seen).toHaveLength(2);
    written = "sessao-nova";
    await t.advance(LIVE_WAIT_MS);
    expect(r.getSnapshot()).toEqual({
      leafId: 7,
      session: "sessao-nova",
      why: "live-recent",
    });
    // The lookup speaks for that pane's folder and that CLI.
    expect(seen[0]).toEqual(["/repo", CLI]);
    // Found: back to the slow cadence.
    await t.advance(LIVE_WAIT_MS);
    expect(seen).toHaveLength(3);
    await t.advance(LIVE_RECHECK_MS - LIVE_WAIT_MS);
    expect(seen).toHaveLength(4);
  });

  it("a pane without a Claude decides nothing, reads no disk and is asked again in 5 s", async () => {
    const t = fakeTimers();
    let asked = 0;
    let reads = 0;
    const r = new LiveResolver(
      {
        process: async () => {
          asked++;
          return null;
        },
        written: async () => {
          reads++;
          return null;
        },
      },
      t.timers,
    );
    r.start(7, "/repo");
    await flush();
    expect(r.getSnapshot()).toEqual({ leafId: 7, session: null, why: null });
    expect(reads).toBe(0);
    await t.advance(LIVE_RECHECK_MS);
    expect(asked).toBe(2);
    expect(reads).toBe(0);
  });

  it("a failing lookup leaves the pane to its anchor and keeps asking", async () => {
    const t = fakeTimers();
    let fail = true;
    const r = new LiveResolver(
      {
        process: async () => {
          if (fail) throw new Error("ipc");
          return { ...CLI, session: "sessao" };
        },
        written: async () => null,
      },
      t.timers,
    );
    r.start(7, "/repo");
    await flush();
    expect(r.getSnapshot()).toEqual({ leafId: 7, session: null, why: null });
    fail = false;
    await t.advance(LIVE_RECHECK_MS);
    expect(r.getSnapshot()).toEqual({
      leafId: 7,
      session: "sessao",
      why: "live-process",
    });
  });

  it("an answer from a pane that left the screen is dropped and schedules nothing", async () => {
    const t = fakeTimers();
    const gates: number[] = [];
    let release: (v: ClaudeProcess | null) => void = () => {};
    const r = new LiveResolver(
      {
        process: (leaf) =>
          new Promise((resolve) => {
            gates.push(leaf);
            release = resolve;
          }),
        written: async () => "escrita",
      },
      t.timers,
    );
    r.start(7, "/a");
    r.start(8, "/b");
    expect(gates).toEqual([7, 8]);
    release({ ...CLI, session: "tarde" });
    await flush();
    expect(r.getSnapshot()).toEqual({
      leafId: 8,
      session: "tarde",
      why: "live-process",
    });
    expect(t.pending()).toBe(1);
  });

  it("starting the same pane again is a no-op, and the same answer is not announced twice", async () => {
    const t = fakeTimers();
    let asked = 0;
    let told = 0;
    const r = new LiveResolver(
      {
        process: async () => {
          asked++;
          return { ...CLI, session: "mesma" };
        },
        written: async () => null,
      },
      t.timers,
    );
    r.subscribe(() => told++);
    r.start(7, "/repo");
    r.start(7, "/repo");
    await flush();
    expect(asked).toBe(1);
    expect(told).toBe(1);
    await t.advance(LIVE_RECHECK_MS);
    expect(asked).toBe(2);
    expect(told).toBe(1);
  });
});

describe("pickLive", () => {
  it("only the session of the pane on screen outranks the anchor", () => {
    expect(pickLive(null, 7)).toBeNull();
    expect(pickLive({ leafId: 7, session: null, why: null }, 7)).toBeNull();
    expect(
      pickLive({ leafId: 7, session: "s", why: "live-recent" }, 8),
    ).toBeNull();
    expect(
      pickLive({ leafId: 7, session: "s", why: "live-recent" }, null),
    ).toBeNull();
    expect(
      pickLive({ leafId: 7, session: "s", why: "live-recent" }, 7),
    ).toEqual({
      session: "s",
      why: "live-recent",
    });
    expect(
      pickLive({ leafId: 7, session: "s", why: "live-process" }, 7),
    ).toEqual({
      session: "s",
      why: "live-process",
    });
  });
});

describe("the memory extractor never takes the panel from real work", () => {
  const extractorHeader = () =>
    `${MAINTENANCE_PROMPT_PREFIX} /repo). ${MAINTENANCE_PROMPT_MARKER}:\n\n<trecho sintetico>`;
  const read: HeaderReader = async (id) => {
    if (id.startsWith("ext-")) return extractorHeader();
    if (id.startsWith("real-")) return "pedido de trabalho real";
    return null;
  };

  it("with the extractor newest and real work present, the panel follows the real session", async () => {
    const t = fakeTimers();
    // The listing, newest first, extractor on top.
    const lookup = async () =>
      pickRealSession(
        [{ session_id: "ext-1" }, { session_id: "real-1" }],
        read,
      );
    const r = new ScopeResolver(lookup, t.timers);
    r.start("/repo");
    await flush();
    expect(r.getSnapshot()).toEqual({
      session: "real-1",
      forCwd: "/repo",
      resolving: false,
    });
    const pick = pickWithMaintenance(
      resolveSession(
        { session: null, why: "none" },
        { session: r.getSnapshot().session, forCwd: "/repo" },
        "/repo",
      ),
    );
    expect(pick).toEqual({ session: "real-1", why: "auto-recent" });
    expect(isKnownMaintenance("ext-1")).toBe(true);
  });

  it("with nothing but the extractor, it shows as maintenance, never as work, and anchors nothing", async () => {
    const t = fakeTimers();
    const lookup = async () => pickRealSession([{ session_id: "ext-2" }], read);
    const r = new ScopeResolver(lookup, t.timers);
    r.start("/repo");
    await flush();
    const base = resolveSession(
      { session: null, why: "none" },
      { session: r.getSnapshot().session, forCwd: "/repo" },
      "/repo",
    );
    expect(base).toEqual({ session: "ext-2", why: "auto-recent" });
    const pick = pickWithMaintenance(base);
    expect(pick).toEqual({ session: "ext-2", why: "maintenance" });
    expect(ORIGIN_LABEL[pick.why]).toBe("manutenção de memória");
    // Only a live why rewrites an anchor: maintenance replaces it, so the
    // housekeeping never anchors a pane, even alone in the directory.
    expect(anchorTarget(pick)).toBeNull();
    const live = pickLive(
      { leafId: 7, session: "ext-2", why: "live-recent" },
      7,
    );
    if (live === null) throw new Error("pickLive devolveu null");
    expect(anchorTarget(pickWithMaintenance(live))).toBeNull();
  });

  it("born between two polls, the extractor does not switch the panel nor rewrite the anchor", async () => {
    const t = fakeTimers();
    let listing: Array<{ session_id: string }> = [{ session_id: "real-3" }];
    const r = new LiveResolver(
      {
        process: async () => ({ ...CLI, session: null }),
        written: async () => pickRealSession(listing, read),
      },
      t.timers,
    );
    let told = 0;
    r.subscribe(() => told++);
    r.start(7, "/repo");
    await flush();
    expect(r.getSnapshot()).toEqual({
      leafId: 7,
      session: "real-3",
      why: "live-recent",
    });
    expect(told).toBe(1);
    // The extractor is born between the two polls: newest of the listing.
    listing = [{ session_id: "ext-3" }, { session_id: "real-3" }];
    await t.advance(LIVE_RECHECK_MS);
    expect(r.getSnapshot()).toEqual({
      leafId: 7,
      session: "real-3",
      why: "live-recent",
    });
    expect(told).toBe(1);
    expect(isKnownMaintenance("ext-3")).toBe(true);
    // The anchor keeps the real session; the extractor never anchors.
    const live = pickLive(r.getSnapshot(), 7);
    if (live === null) throw new Error("pickLive devolveu null");
    expect(anchorTarget(pickWithMaintenance(live))).toBe("real-3");
    expect(anchorTarget({ session: "ext-3", why: "maintenance" })).toBeNull();
  });
});

describe("a session another pane's live claude drives never feeds this panel", () => {
  it("the automatic match asks the host to drop live-claimed sessions", async () => {
    invoke.mockResolvedValue([]);
    await expect(recentSessionOf("/repo")).resolves.toBeNull();
    expect(invoke).toHaveBeenCalledWith(
      "claude_sessions_recent",
      expect.objectContaining({ cwd: "/repo", excludeLive: true }),
    );
  });

  it("two live panes: each is asked for its own terminal, the pane with no claude claims nothing", async () => {
    const t = fakeTimers();
    const asked: number[] = [];
    const panes = new Map<number, ClaudeProcess | null>([
      [7, { pid: 101, session: "s-outro", config_dir: null, started_ms: 1 }],
      [9, null],
    ]);
    const liveA = new LiveResolver(
      {
        process: async (leafId) => {
          asked.push(leafId);
          return panes.get(leafId) ?? null;
        },
        written: async () => "s-escrita",
      },
      t.timers,
    );
    liveA.start(7, "/repo");
    await flush();
    expect(liveA.getSnapshot()).toEqual({
      leafId: 7,
      session: "s-outro",
      why: "live-process",
    });
    const liveB = new LiveResolver(
      {
        process: async () => null,
        written: async () => "s-escrita",
      },
      t.timers,
    );
    liveB.start(9, "/repo");
    await flush();
    // The claude died in this pane: it drives nothing, so its panel has no
    // live pick at all - the sibling pane's session is not it.
    expect(liveB.getSnapshot()).toEqual({
      leafId: 9,
      session: null,
      why: null,
    });
    expect(pickLive(liveA.getSnapshot(), 9)).toBeNull();
    // The pane whose claude is alive keeps following it over anything.
    expect(pickLive(liveA.getSnapshot(), 7)).toEqual({
      session: "s-outro",
      why: "live-process",
    });
  });

  it("with the live-claimed session dropped by the host, the dead pane falls to its own anchor", async () => {
    const t = fakeTimers();
    // The listing the host returns already comes exclusion-clean: the
    // session the sibling pane's claude drives never reaches this lookup.
    const r = new ScopeResolver(async () => null, t.timers);
    r.start("/repo");
    await flush();
    const auto = r.getSnapshot();
    const anchored = {
      session: "s-propria",
      why: "single-anchored",
    } satisfies SessionPick;
    expect(
      resolveSession(
        anchored,
        auto.forCwd === null
          ? null
          : { session: auto.session, forCwd: auto.forCwd },
        "/repo",
      ),
    ).toEqual(anchored);
  });
});

describe("the session the harness's registry says the CLI drives outranks what the CLI wrote", () => {
  // Measured 21/12 on a real tab: with two background agents running, a
  // sub-agent's tool launched a headless auditor in the folder of the tab, its
  // transcript became the folder's newest, and the tab followed the auditor.
  const REGISTRY_CLI: ClaudeProcess = {
    ...CLI,
    session: null,
    driving: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  };

  it("a CLI that names no session is followed by the one its registry says, and the disk is never read", async () => {
    const t = fakeTimers();
    let told = 0;
    const r = new LiveResolver(
      {
        process: async () => REGISTRY_CLI,
        written: async () => {
          throw new Error(
            "o disco nao e lido quando o registro do harness diz a sessao",
          );
        },
      },
      t.timers,
    );
    r.subscribe(() => told++);
    r.start(7, "/repo");
    await flush();
    expect(r.getSnapshot()).toEqual({
      leafId: 7,
      session: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      why: "live-process",
    });
    expect(told).toBe(1);
    // Nothing new to say on the next ask.
    await t.advance(LIVE_RECHECK_MS);
    expect(told).toBe(1);
    // The anchor of the pane and the re-binding of a bound tab (bound to the
    // auditor's session, as the tab of 21/12 was) follow it: ids are uuids there.
    const live = pickLive(r.getSnapshot(), 7);
    if (live === null) throw new Error("pickLive devolveu null");
    expect(anchorTarget(live)).toBe("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
    expect(reanchorDecision("22222222-3333-4444-5555-666666666666", live)).toBe(
      "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    );
  });

  it("the registry wins over the command line: a session resumed inside the TUI is the one followed", async () => {
    const t = fakeTimers();
    const r = new LiveResolver(
      {
        process: async () => ({
          ...CLI,
          session: "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e42",
          driving: "11111111-2222-3333-4444-555555555555",
        }),
        written: async () => {
          throw new Error("o disco nao e lido");
        },
      },
      t.timers,
    );
    r.start(7, "/repo");
    await flush();
    expect(r.getSnapshot()).toEqual({
      leafId: 7,
      session: "11111111-2222-3333-4444-555555555555",
      why: "live-process",
    });
  });

  it("the registry follows the CLI: a /clear or a resume inside the TUI moves the pane to the new session", async () => {
    const t = fakeTimers();
    let driving = "sessao-antiga";
    const r = new LiveResolver(
      {
        process: async () => ({ ...CLI, session: null, driving }),
        written: async () => {
          throw new Error("o disco nao e lido quando ha registro");
        },
      },
      t.timers,
    );
    let told = 0;
    r.subscribe(() => told++);
    r.start(7, "/repo");
    await flush();
    expect(r.getSnapshot().session).toBe("sessao-antiga");
    expect(told).toBe(1);
    // The harness rewrites the line when the CLI changes session.
    driving = "sessao-nova";
    await t.advance(LIVE_RECHECK_MS);
    expect(r.getSnapshot()).toEqual({
      leafId: 7,
      session: "sessao-nova",
      why: "live-process",
    });
    expect(told).toBe(2);
  });

  it("while the registry says nothing the command line does, and without both the CLI is followed by what it writes", async () => {
    const t = fakeTimers();
    let answer: ClaudeProcess = { ...CLI, session: null, driving: null };
    const r = new LiveResolver(
      {
        process: async () => answer,
        written: async () => "sessao-escrita",
      },
      t.timers,
    );
    r.start(7, "/repo");
    await flush();
    // No registry line yet (the harness writes it right after the process
    // starts): the guess of before.
    expect(r.getSnapshot()).toEqual({
      leafId: 7,
      session: "sessao-escrita",
      why: "live-recent",
    });
    answer = { ...CLI, session: "sessao-da-linha", driving: null };
    await t.advance(LIVE_RECHECK_MS);
    expect(r.getSnapshot()).toEqual({
      leafId: 7,
      session: "sessao-da-linha",
      why: "live-process",
    });
    // A host that knows no registry (the field is absent): as before.
    const older = new LiveResolver(
      {
        process: async () => CLI,
        written: async () => "sessao-escrita",
      },
      t.timers,
    );
    older.start(9, "/repo");
    await flush();
    expect(older.getSnapshot()).toEqual({
      leafId: 9,
      session: "sessao-escrita",
      why: "live-recent",
    });
  });
});
