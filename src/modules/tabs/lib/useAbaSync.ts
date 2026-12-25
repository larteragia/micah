import { findLeafCwd, indexLeafAbas } from "@/modules/terminal/lib/panes";
import { invoke } from "@tauri-apps/api/core";
import { useEffect } from "react";
import { abaTargets } from "./abaAutoresumePlan";
import type { AbaStatus } from "./abaGate";
import type { LiveOrigem } from "./liveSessions";
import { liveOrigem, noteLive } from "./liveSessions";
import type { SessionClaim, SessionProof } from "./sessionOwner";
import type { Tab } from "./useTabs";

const SYNC_INTERVAL_MS = 10_000;

/**
 * What one answer of the backend makes the app observe for one pane, in the
 * order the round applies it: the notes first, for the whole batch, then the
 * claims in aba order. A process-grade id (`claude_session_sure`) is noted
 * live and claimed as a process; an id claimed from the transcripts is only
 * a guess and is claimed as such, never noted. A tmux session that is gone,
 * or one whose claude is gone, clears the leaf, but never against a pty
 * proof: the aba status cannot erase what it cannot see (panels without
 * tmux answer session:false every round).
 */
export type Observacao = {
  leafId: number;
  /** noteLive for the leaf: the session now live, or null to clear it.
   * Undefined when this answer may not write the leaf's live entry. */
  note: string | null | undefined;
  /** The leaf's claude ended: claudeGone for it. */
  gone: boolean;
  /** The claim the leaf's claude makes, when it names a session. */
  claim: { session: string; proof: SessionProof } | null;
};

export function observationsOf(
  targets: ReturnType<typeof abaTargets>,
  statuses: AbaStatus[],
  origemDe: (leafId: number) => LiveOrigem | null,
): Observacao[] {
  const out: Observacao[] = [];
  for (let i = 0; i < targets.length; i++) {
    const status = statuses[i];
    if (!status) continue;
    const leafId = targets[i].leafId;
    if (!status.session || !status.claude) {
      // A pty proof is stronger than the aba status: session:false from a
      // panel without tmux says nothing about a claude the PTY saw.
      if (!status.session && origemDe(leafId) === "pty") {
        out.push({ leafId, note: undefined, gone: false, claim: null });
        continue;
      }
      out.push({ leafId, note: null, gone: true, claim: null });
      continue;
    }
    const session = status.claude_session;
    if (!session) {
      out.push({ leafId, note: undefined, gone: false, claim: null });
      continue;
    }
    const id = session.toLowerCase();
    if (status.claude_session_sure) {
      out.push({
        leafId,
        note: id,
        gone: false,
        claim: { session: id, proof: "processo" },
      });
    } else {
      out.push({
        leafId,
        note: undefined,
        gone: false,
        claim: { session: id, proof: "palpite" },
      });
    }
  }
  return out;
}

/** Applies one round: the notes of the whole batch before its first request,
 * then the requests in aba order, each against the state the last left. The
 * hook and its test run this same function. */
export function settleRound(
  observacoes: Observacao[],
  apply: {
    claimSession: (claim: SessionClaim) => void;
    claudeGone: (leafId: number) => void;
  },
): void {
  for (const o of observacoes) {
    if (o.note !== undefined) noteLive(o.leafId, o.note, "aba");
  }
  for (const o of observacoes) {
    if (o.gone) apply.claudeGone(o.leafId);
    if (o.claim !== null) apply.claimSession({ leafId: o.leafId, ...o.claim });
  }
}

/** tmux-backed panes lose the shell's OSC signals (OSC 7 cwd, OSC 777 claude
 * session markers never cross the tmux boundary: measured, not assumed), so
 * their cwd and their claude are refreshed from the backend, which reads
 * tmux's own pane tracking and the process tree. The binding itself goes
 * through the owner rule, never through a direct write: the notes of the
 * whole batch are written first, then one claim per pane in aba order, so
 * two panes naming one session in the same round settle once, not in two
 * directions. Every tab with an aba key is synced, warm or cold, in one
 * call: a tab working in the background has to earn its anchor too. */
export function useAbaSync(
  tabs: Tab[],
  apply: {
    setLeafCwd: (leafId: number, cwd: string) => void;
    claimSession: (claim: SessionClaim) => void;
    claudeGone: (leafId: number) => void;
  },
): void {
  indexLeafAbas(tabs);
  useEffect(() => {
    let alive = true;
    const sync = async () => {
      const targets = abaTargets(tabs);
      if (targets.length === 0) return;
      let answer: AbaStatus[] | null = null;
      try {
        answer = await invoke<AbaStatus[]>("pty_aba_status", {
          keys: targets.map((t) => t.key),
        });
      } catch {
        return;
      }
      if (!alive || !Array.isArray(answer)) return;
      // The folder of each pane is kept in step whatever the claude says.
      targets.forEach((target, i) => {
        const status = answer?.[i];
        if (status?.cwd) {
          const current = findLeafCwd(target.tree, target.leafId);
          if (current !== status.cwd)
            apply.setLeafCwd(target.leafId, status.cwd);
        }
      });
      const observacoes = observationsOf(targets, answer, liveOrigem);
      settleRound(observacoes, {
        claimSession: apply.claimSession,
        claudeGone: apply.claudeGone,
      });
    };
    const first = setTimeout(sync, 1500);
    const timer = setInterval(sync, SYNC_INTERVAL_MS);
    return () => {
      alive = false;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [tabs, apply.setLeafCwd, apply.claimSession, apply.claudeGone]);
}
