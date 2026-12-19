import { findLeafCwd, findLeafResume, indexLeafAbas } from "@/modules/terminal/lib/panes";
import { abaTargets } from "./abaAutoresumePlan";
import { invoke } from "@tauri-apps/api/core";
import { useEffect } from "react";
import type { AbaStatus } from "./abaGate";
import type { Tab } from "./useTabs";

const SYNC_INTERVAL_MS = 10_000;

/** tmux-backed panes lose the shell's OSC signals (OSC 7 cwd, OSC 777 claude
 * session markers never cross the tmux boundary: measured, not assumed), so
 * their cwd and anchor are refreshed from the backend, which reads tmux's own
 * pane tracking and the transcripts doctrine. Every tab with an aba key is
 * synced, warm or cold, in one call: a tab working in the background has to
 * earn its anchor too, or after a crash nothing brings its Claude back. */
export function useAbaSync(
  tabs: Tab[],
  apply: {
    setLeafResume: (leafId: number, session: string) => void;
    setLeafCwd: (leafId: number, cwd: string) => void;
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
      targets.forEach((target, i) => {
        const status = answer?.[i];
        if (!status?.session) return;
        if (status.cwd) {
          const current = findLeafCwd(target.tree, target.leafId);
          if (current !== status.cwd) apply.setLeafCwd(target.leafId, status.cwd);
        }
        const session = status.claude_session;
        if (session) {
          const anchored = findLeafResume(target.tree, target.leafId);
          if (anchored?.toLowerCase() !== session.toLowerCase()) {
            apply.setLeafResume(target.leafId, session.toLowerCase());
          }
        }
      });
    };
    const first = setTimeout(sync, 1500);
    const timer = setInterval(sync, SYNC_INTERVAL_MS);
    return () => {
      alive = false;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [tabs, apply.setLeafCwd, apply.setLeafResume]);
}
