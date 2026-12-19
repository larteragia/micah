import { findLeafAba, findLeafCwd, findLeafResume, indexLeafAbas, leafIds } from "@/modules/terminal/lib/panes";
import { invoke } from "@tauri-apps/api/core";
import { useEffect } from "react";
import type { AbaStatus } from "./abaGate";
import type { Tab } from "./useTabs";

const SYNC_INTERVAL_MS = 10_000;

/** tmux-backed panes lose the shell's OSC signals (OSC 7 cwd, OSC 777 claude
 * session markers never cross the tmux boundary — measured, not assumed), so
 * their cwd and anchor are refreshed from the backend, which reads tmux's own
 * pane tracking and the transcripts doctrine. Only the mounted tab's panes
 * sync: background tabs refresh on activation. */
export function useAbaSync(
  tabs: Tab[],
  activeId: number,
  apply: {
    setLeafResume: (leafId: number, session: string) => void;
    setLeafCwd: (leafId: number, cwd: string) => void;
  },
): void {
  indexLeafAbas(tabs);
  useEffect(() => {
    let alive = true;
    const sync = async () => {
      const tab = tabs.find((t) => t.id === activeId && t.kind === "terminal");
      if (tab?.kind !== "terminal" || tab.cold) return;
      const targets = leafIds(tab.paneTree)
        .map((leafId) => ({ leafId, key: findLeafAba(tab.paneTree, leafId) }))
        .filter((l): l is { leafId: number; key: string } => l.key !== undefined);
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
          const current = findLeafCwd(tab.paneTree, target.leafId);
          if (current !== status.cwd) apply.setLeafCwd(target.leafId, status.cwd);
        }
        const session = status.claude_session;
        if (session) {
          const anchored = findLeafResume(tab.paneTree, target.leafId);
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
  }, [tabs, activeId, apply.setLeafCwd, apply.setLeafResume]);
}
