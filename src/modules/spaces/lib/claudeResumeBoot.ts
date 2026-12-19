import {
  isClaudeSessionId,
  queueClaudeResume,
} from "@/modules/terminal/lib/claudeResume";
import {
  isLeaf,
  type PaneNode,
  setLeafResume,
} from "@/modules/terminal/lib/panes";
import type { Tab } from "@/modules/tabs";
import { invoke } from "@tauri-apps/api/core";

export type ResumeLeaf = {
  leafId: number;
  spaceId: string;
  sessionId: string;
};

export function collectResumeLeaves(tabs: Tab[]): ResumeLeaf[] {
  const out: ResumeLeaf[] = [];
  const walk = (n: PaneNode, spaceId: string) => {
    if (isLeaf(n)) {
      if (isClaudeSessionId(n.resume)) {
        out.push({ leafId: n.id, spaceId, sessionId: n.resume });
      }
      return;
    }
    for (const c of n.children) walk(c, spaceId);
  };
  for (const t of tabs) {
    if (t.kind === "terminal") walk(t.paneTree, t.spaceId);
  }
  return out;
}

export function dropResumeLeaves(
  tabs: Tab[],
  deadLeafIds: ReadonlySet<number>,
): Tab[] {
  if (deadLeafIds.size === 0) return tabs;
  return tabs.map((t) => {
    if (t.kind !== "terminal") return t;
    let paneTree = t.paneTree;
    for (const leafId of deadLeafIds) {
      paneTree = setLeafResume(paneTree, leafId, null);
    }
    return paneTree === t.paneTree ? t : { ...t, paneTree };
  });
}

export type SessionEnd =
  | "finished"
  | "in_task"
  | "user_interrupted"
  | "unknown";

/** One anchor as the backend read it from its transcript. */
export type SessionProbe = {
  session_id: string;
  alive: boolean;
  /** Config dir the transcript lives under; null when not alive. */
  config_dir: string | null;
  cwd: string | null;
  end: SessionEnd;
  permission_mode: string | null;
};

export type ProbeReport = {
  home_default_dir: string | null;
  app_config_dir: string | null;
  can_unset_env: boolean;
  sessions: SessionProbe[];
};

type Probed = { report: ProbeReport; byId: Map<string, SessionProbe> };

/** The backend answers for at most this many ids per call. */
const PROBE_BATCH = 64;

/**
 * Ask the backend where each anchor's transcript lives, across every bank
 * it knows. `null` when it did not answer: then nothing is pruned, because
 * a missing answer is not a missing transcript.
 */
async function probeAnchors(sessionIds: string[]): Promise<Probed | null> {
  if (sessionIds.length === 0) return null;
  const byId = new Map<string, SessionProbe>();
  let report: ProbeReport | null = null;
  try {
    for (let i = 0; i < sessionIds.length; i += PROBE_BATCH) {
      const batch = sessionIds.slice(i, i + PROBE_BATCH);
      const answer = await invoke<ProbeReport>("claude_sessions_probe", {
        ids: batch,
      });
      if (!answer || !Array.isArray(answer.sessions)) return null;
      report ??= answer;
      for (const probe of answer.sessions) byId.set(probe.session_id, probe);
    }
  } catch {
    return null;
  }
  return report ? { report, byId } : null;
}

/**
 * Boot step: prune the anchors whose transcript is gone from every bank,
 * queue the survivors for the resume on tab activation, and return the
 * (possibly pruned) tabs. Only `alive === false` from the backend prunes:
 * Claude Code prunes old transcripts on its own schedule, and an anchor
 * whose `<uuid>.jsonl` vanished would replay a guaranteed error into the
 * shell. Panes in non-local (WSL) spaces skip the probe: their transcripts
 * live in the distro's filesystem, out of the backend's reach.
 */
export async function prepareClaudeResumes(
  tabs: Tab[],
  home: string | null,
  isLocalSpace: (spaceId: string) => boolean,
): Promise<Tab[]> {
  const leaves = collectResumeLeaves(tabs);
  if (leaves.length === 0) return tabs;

  let probed: Probed | null = null;
  if (home) {
    const localIds = [
      ...new Set(
        leaves.filter((l) => isLocalSpace(l.spaceId)).map((l) => l.sessionId),
      ),
    ];
    probed = await probeAnchors(localIds);
  }

  const dead = new Set<number>();
  for (const l of leaves) {
    const found = isLocalSpace(l.spaceId) ? probed?.byId.get(l.sessionId) : undefined;
    // An id the backend never answered for is never read as dead.
    if (found?.alive === false) {
      dead.add(l.leafId);
      continue;
    }
    queueClaudeResume(l.leafId, l.sessionId, {
      inTask: found?.end === "in_task",
      // A WSL tab keeps the plain replay of before: its transcripts live in
      // the distro, where this backend cannot read a bank to compare with.
      plainDefault:
        !isLocalSpace(l.spaceId) ||
        (found?.alive === true &&
          found.config_dir === probed?.report.home_default_dir &&
          probed.report.app_config_dir === null),
    });
  }
  return dropResumeLeaves(tabs, dead);
}
