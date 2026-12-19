import {
  clearClaudeResume,
  peekClaudeResume,
} from "@/modules/terminal/lib/claudeResume";
import { findLeafResume } from "@/modules/terminal/lib/panes";
import type { Tab } from "@/modules/tabs";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  collectResumeLeaves,
  dropResumeLeaves,
  prepareClaudeResumes,
  type ProbeReport,
  type SessionProbe,
} from "./claudeResumeBoot";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

const UUID_A = "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e42";
const UUID_B = "94144000-8101-401c-808b-f7c2291aa747";

function term(
  id: number,
  leafId: number,
  resume?: string,
  spaceId = "s1",
): Tab {
  return {
    id,
    kind: "terminal",
    spaceId,
    title: "shell",
    paneTree: { kind: "leaf", id: leafId, cwd: "/a", ...(resume && { resume }) },
    activeLeafId: leafId,
  } as Tab;
}

afterEach(() => {
  invokeMock.mockReset();
  for (const leafId of [11, 21, 31]) clearClaudeResume(leafId);
});

describe("collectResumeLeaves", () => {
  it("collects only leaves carrying a valid anchor", () => {
    const tabs = [
      term(1, 11, UUID_A),
      term(2, 21),
      term(3, 31, "not-a-uuid"),
    ];
    expect(collectResumeLeaves(tabs)).toEqual([
      { leafId: 11, spaceId: "s1", sessionId: UUID_A },
    ]);
  });
});

describe("dropResumeLeaves", () => {
  it("strips anchors for dead leaves and keeps identity otherwise", () => {
    const tabs = [term(1, 11, UUID_A), term(2, 21, UUID_B)];
    const out = dropResumeLeaves(tabs, new Set([11]));
    const t1 = out[0];
    const t2 = out[1];
    if (t1.kind !== "terminal" || t2.kind !== "terminal")
      throw new Error("bad shape");
    expect(findLeafResume(t1.paneTree, 11)).toBeUndefined();
    expect(findLeafResume(t2.paneTree, 21)).toBe(UUID_B);
    expect(t2).toBe(tabs[1]);
    expect(dropResumeLeaves(tabs, new Set())).toBe(tabs);
  });
});

// What the backend answers for an anchor, in the shape of claude_sessions_probe.
function probe(
  sessionId: string,
  over: Partial<SessionProbe> = {},
): SessionProbe {
  return {
    session_id: sessionId,
    alive: true,
    config_dir: "C:/Users/x/.claude",
    cwd: "C:/proj",
    end: "finished",
    permission_mode: "bypassPermissions",
    ...over,
  };
}

const HOME_DIR = "C:/Users/x/.claude";

function answer(
  sessions: SessionProbe[],
  over: Partial<ProbeReport> = {},
) {
  invokeMock.mockImplementation((_cmd, args) => {
    const { ids } = args as { ids: string[] };
    return Promise.resolve({
      home_default_dir: HOME_DIR,
      app_config_dir: null,
      can_unset_env: true,
      ...over,
      sessions: sessions.filter((s) => ids.includes(s.session_id)),
    });
  });
}

describe("prepareClaudeResumes", () => {
  it("queues anchors whose transcript exists and prunes the dead ones", async () => {
    answer([probe(UUID_A), probe(UUID_B, { alive: false, config_dir: null })]);
    const tabs = [term(1, 11, UUID_A), term(2, 21, UUID_B)];
    const out = await prepareClaudeResumes(tabs, "C:/Users/x", () => true);
    expect(peekClaudeResume(11)?.sessionId).toBe(UUID_A);
    expect(peekClaudeResume(21)).toBeNull();
    const t2 = out[1];
    if (t2.kind !== "terminal") throw new Error("bad shape");
    expect(findLeafResume(t2.paneTree, 21)).toBeUndefined();
    // The backend is asked once, for both ids, across every bank it knows.
    expect(invokeMock).toHaveBeenCalledTimes(1);
    const asked = invokeMock.mock.calls[0]?.[1] as { ids: string[] } | undefined;
    expect(asked?.ids).toEqual([UUID_A, UUID_B]);
  });

  it("keeps an anchor that lives in a bank other than the default one", async () => {
    // The micah wrapper's bank: with the old glob this anchor read as dead.
    answer([probe(UUID_A, { config_dir: "C:/Users/x/.claude-micah", end: "in_task" })]);
    const tabs = [term(1, 11, UUID_A)];
    const out = await prepareClaudeResumes(tabs, "C:/Users/x", () => true);
    expect(out).toBe(tabs);
    expect(peekClaudeResume(11)).toEqual({
      sessionId: UUID_A,
      inTask: true,
      plainDefault: false,
    });
  });

  it("says which anchors may take a plain resume and which have to resume at once", async () => {
    answer([
      probe(UUID_A, { end: "in_task" }),
      probe(UUID_B, { config_dir: "C:/Users/x/.claude-micah" }),
    ]);
    await prepareClaudeResumes(
      [term(1, 11, UUID_A), term(2, 21, UUID_B)],
      "C:/Users/x",
      () => true,
    );
    // Default bank and the app hands no bank down: a plain `claude --resume` lands there.
    expect(peekClaudeResume(11)?.plainDefault).toBe(true);
    expect(peekClaudeResume(11)?.inTask).toBe(true);
    // Another bank is never resumed with the tab's own environment.
    expect(peekClaudeResume(21)?.plainDefault).toBe(false);
    expect(peekClaudeResume(21)?.inTask).toBe(false);
  });

  it("no plain resume while the app itself carries another config dir", async () => {
    answer([probe(UUID_A)], { app_config_dir: "C:/Users/x/.claude-micah" });
    await prepareClaudeResumes([term(1, 11, UUID_A)], "C:/Users/x", () => true);
    expect(peekClaudeResume(11)?.plainDefault).toBe(false);
  });

  it("keeps anchors alive when the probe fails for unknown reasons", async () => {
    invokeMock.mockRejectedValue(new Error("probe exploded"));
    const tabs = [term(1, 11, UUID_A)];
    const out = await prepareClaudeResumes(tabs, "C:/Users/x", () => true);
    expect(peekClaudeResume(11)?.sessionId).toBe(UUID_A);
    expect(out).toBe(tabs);
  });

  it("keeps an anchor the backend did not answer for", async () => {
    answer([]);
    const tabs = [term(1, 11, UUID_A)];
    const out = await prepareClaudeResumes(tabs, "C:/Users/x", () => true);
    expect(out).toBe(tabs);
    expect(peekClaudeResume(11)?.sessionId).toBe(UUID_A);
  });

  it("prunes everything when the backend finds no transcript at all", async () => {
    answer([probe(UUID_A, { alive: false, config_dir: null, cwd: null })]);
    const tabs = [term(1, 11, UUID_A)];
    await prepareClaudeResumes(tabs, "C:/Users/x", () => true);
    expect(peekClaudeResume(11)).toBeNull();
  });

  it("skips the probe for non-local spaces but still queues", async () => {
    const tabs = [term(1, 11, UUID_A, "wsl-space")];
    const out = await prepareClaudeResumes(tabs, "C:/Users/x", () => false);
    expect(invokeMock).not.toHaveBeenCalled();
    // Out of the backend's reach: the plain replay of before stands there.
    expect(peekClaudeResume(11)?.sessionId).toBe(UUID_A);
    expect(peekClaudeResume(11)?.plainDefault).toBe(true);
    expect(out).toBe(tabs);
  });

  it("queues without pruning when home is unknown", async () => {
    const tabs = [term(1, 11, UUID_A)];
    await prepareClaudeResumes(tabs, null, () => true);
    expect(invokeMock).not.toHaveBeenCalled();
    expect(peekClaudeResume(11)?.sessionId).toBe(UUID_A);
  });
});
