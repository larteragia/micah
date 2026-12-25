import { describe, expect, it, vi } from "vitest";
import {
  liveLeaves,
  noteLive,
  resetLiveSessions,
} from "@/modules/tabs/lib/liveSessions";
import type { SessionClaim } from "@/modules/tabs/lib/sessionOwner";
import {
  type HeaderReader,
  isKnownMaintenance,
  MAINTENANCE_PROMPT_MARKER,
  MAINTENANCE_PROMPT_PREFIX,
  pickRealSession,
} from "./maintenanceSession";
import { ORIGIN_LABEL, acceptedPick, type SessionPick } from "./sessionPick";
import {
  type ClaudeProcess,
  LIVE_RECHECK_MS,
  LIVE_WAIT_MS,
  LiveResolver,
  recentSessionsOf,
  RESOLVE_RECHECK_MS,
  RESOLVE_RETRY_MS,
  ScopeResolver,
  settleLive,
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

describe("the memory extractor never takes the panel from real work", () => {
  const extractorHeader = () =>
    `${MAINTENANCE_PROMPT_PREFIX} /repo). ${MAINTENANCE_PROMPT_MARKER}:\n\n<trecho sintetico>`;
  const read: HeaderReader = async (id) => {
    if (id.startsWith("ext-")) return extractorHeader();
    if (id.startsWith("real-")) return "pedido de trabalho real";
    return null;
  };
  const bound = (session: string): SessionPick => {
    // The pick of a bound tab is its accepted state (etapa 2): the directory
    // no longer decides, so the extractor scenario runs on the binding.
    const none = { session: null, why: "none" } satisfies SessionPick;
    return acceptedPick({
      tabId: 7,
      cedida: null,
      bound: session,
      anchored: none,
      needsTui: false,
      tui: null,
      cwd: "/repo",
    });
  };

  it("with the extractor newest and real work present, the bound real session shows amarrada", async () => {
    // The listing itself keeps dropping the extractor: the real one is picked,
    // and the extractor stays known maintenance for the pick.
    expect(
      await pickRealSession(
        [{ session_id: "ext-1" }, { session_id: "real-1" }],
        read,
      ),
    ).toBe("real-1");
    expect(isKnownMaintenance("ext-1")).toBe(true);
    // The listing order no longer decides anything: the tab bound to the
    // real work keeps it.
    expect(bound("real-1")).toEqual({ session: "real-1", why: "amarrada" });
  });

  it("with nothing but the extractor, it shows as maintenance, never as work, and anchors nothing", async () => {
    expect(await pickRealSession([{ session_id: "ext-2" }], read)).toBe(
      "ext-2",
    );
    const pick = bound("ext-2");
    expect(pick).toEqual({ session: "ext-2", why: "maintenance" });
    expect(ORIGIN_LABEL[pick.why]).toBe("manutenção de memória");
    // Housekeeping claims nothing, even alone in the directory.
    const claimSession = vi.fn();
    settleLive({ leafId: 7, session: "ext-2", why: "live-recent" }, new Map(), {
      claimSession,
    });
    expect(claimSession).not.toHaveBeenCalled();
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
    // The claim is for the real session, never for the extractor.
    const claimSession = vi.fn();
    settleLive(r.getSnapshot(), new Map(), { claimSession });
    expect(claimSession.mock.calls).toEqual([
      [{ leafId: 7, session: "real-3", proof: "palpite" }],
    ]);
  });
});

describe("a session another pane's live claude drives never feeds this panel", () => {
  it("the watch's listing asks the host to drop live-claimed sessions", async () => {
    invoke.mockResolvedValue([]);
    await expect(recentSessionsOf("/repo")).resolves.toEqual([]);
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
  });

  it("with no claude of its own and no anchor, the pane shows none, never the sibling's session", () => {
    const anchored = {
      session: "s-propria",
      why: "single-anchored",
    } satisfies SessionPick;
    expect(
      acceptedPick({
        tabId: 9,
        cedida: null,
        bound: null,
        anchored,
        needsTui: false,
        tui: null,
        cwd: "/repo",
      }),
    ).toEqual(anchored);
    expect(
      acceptedPick({
        tabId: 9,
        cedida: null,
        bound: null,
        anchored: { session: null, why: "none" },
        needsTui: false,
        tui: null,
        cwd: "/repo",
      }),
    ).toEqual({ session: null, why: "none" });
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
    // The pane claims it with the proof of a process.
    const claimSession = vi.fn();
    settleLive(r.getSnapshot(), new Map(), { claimSession });
    expect(claimSession).toHaveBeenCalledWith({
      leafId: 7,
      session: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      proof: "processo",
    });
    noteLive(7, null, "pty");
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

describe("settleLive: a claim is made of an answer, never of what is on screen", () => {
  const X = "0a1b2c3d-1a2b-4c3d-8e4f-001122334455";
  const Y = "11223344-5566-4777-8899-aabbccddeeff";
  const setup = () => {
    resetLiveSessions();
    const claims: SessionClaim[] = [];
    const gone: number[] = [];
    const noted = new Map<number, string>();
    const say = (
      session: string | null,
      why: "live-process" | "live-recent" | null = session === null
        ? null
        : "live-process",
    ) =>
      settleLive({ leafId: 11, session, why }, noted, {
        claimSession: (claim) => claims.push(claim),
        claudeGone: (leafId) => gone.push(leafId),
      });
    return { claims, gone, say };
  };

  it("the process is noted and claimed, and asks again at every answer", () => {
    const { claims, say } = setup();
    say(X.toUpperCase());
    say(X);
    expect(liveLeaves().get(11)).toBe(X);
    expect(claims).toEqual([
      { leafId: 11, session: X, proof: "processo" },
      { leafId: 11, session: X, proof: "processo" },
    ]);
  });

  it("the claude that ended leaves no live proof behind", () => {
    const { gone, say } = setup();
    say(X);
    say(null);
    expect(liveLeaves().has(11)).toBe(false);
    expect(gone).toEqual([11]);
    say(null);
    expect(gone).toEqual([11]);
  });

  it("a proof this reader did not write is not its to erase", () => {
    const { gone, say } = setup();
    noteLive(11, X, "pty");
    say(null);
    expect(liveLeaves().get(11)).toBe(X);
    say(X);
    noteLive(11, Y, "pty");
    say(null);
    expect(liveLeaves().get(11)).toBe(Y);
    expect(gone).toEqual([]);
  });

  it("what the CLI wrote is a guess: claimed, never noted", () => {
    const { claims, say } = setup();
    say(X, "live-recent");
    expect(liveLeaves().size).toBe(0);
    expect(claims).toEqual([{ leafId: 11, session: X, proof: "palpite" }]);
  });

  it("memory housekeeping claims nothing", async () => {
    const { claims, say } = setup();
    await pickRealSession(
      [{ session_id: Y }],
      async () =>
        `${MAINTENANCE_PROMPT_PREFIX} /repo). ${MAINTENANCE_PROMPT_MARKER}`,
    );
    expect(isKnownMaintenance(Y)).toBe(true);
    say(Y);
    expect(claims).toEqual([]);
  });

  it("the resolver tells every answer, and never a lookup that failed", async () => {
    const t = fakeTimers();
    let fail = false;
    const r = new LiveResolver(
      {
        process: async () => {
          if (fail) throw new Error("sem resposta");
          return {
            pid: 1,
            session: null,
            driving: X,
            config_dir: null,
            started_ms: 0,
          };
        },
        written: async () => null,
      },
      t.timers,
    );
    const heard: (string | null)[] = [];
    r.onAnswer = (answer) => heard.push(answer.session);
    r.start(11, "/repo");
    await flush();
    await t.advance(LIVE_RECHECK_MS);
    await flush();
    expect(heard).toEqual([X, X]);
    fail = true;
    await t.advance(LIVE_RECHECK_MS);
    await flush();
    expect(heard).toEqual([X, X]);
    r.stop();
  });
});
