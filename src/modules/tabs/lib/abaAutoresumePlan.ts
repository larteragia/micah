// Pure pieces of the resume plan: which leaves carry an aba key, which
// ones still owe a resume. No React and no IPC here, so the rules are tested
// as functions.

import {
  type PendingResume,
  peekClaudeResume,
} from "@/modules/terminal/lib/claudeResume";
import {
  findLeafAba,
  findLeafCwd,
  findLeafResume,
  leafIds,
  type PaneNode,
} from "@/modules/terminal/lib/panes";
import type { Tab } from "./useTabs";

export type AbaTarget = {
  leafId: number;
  key: string;
  /** The tree the leaf was found in: what its cwd and anchor are read from. */
  tree: PaneNode;
};

/** Every leaf with an aba key, across every tab, warm or cold. */
export function abaTargets(tabs: ReadonlyArray<Tab>): AbaTarget[] {
  const out: AbaTarget[] = [];
  for (const tab of tabs) {
    if (tab.kind !== "terminal") continue;
    for (const leafId of leafIds(tab.paneTree)) {
      const key = findLeafAba(tab.paneTree, leafId);
      if (key !== undefined) out.push({ leafId, key, tree: tab.paneTree });
    }
  }
  return out;
}

/** Each aba key once, in tree order. */
export function abaKeys(tabs: ReadonlyArray<Tab>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const { key } of abaTargets(tabs)) {
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

export type Owing = {
  leafId: number;
  tabId: number;
  /** The leaf's aba key; null when the tab runs a plain shell (no tmux). */
  key: string | null;
  pending: PendingResume;
  cold: boolean;
  blocks: boolean;
  cwd?: string;
};

/**
 * Every leaf that still owes a resume. A warm tab resumes when it is
 * rendered; a cold one belongs to the boot, where it goes one at a time:
 * `"cold-cut"` only when its turn was cut, `"cold-anchor"` for every cold
 * leaf with an anchored conversation, turn cut or finished. A queue entry
 * whose anchor is gone from the tree owes nothing: the owner rule already
 * took the session away, so the pane must not resume it on activation.
 */
export function leavesOwing(
  tabs: ReadonlyArray<Tab>,
  cold: "warm" | "cold-cut" | "cold-anchor" | "any",
): Owing[] {
  const out: Owing[] = [];
  for (const tab of tabs) {
    if (tab.kind !== "terminal") continue;
    for (const leafId of leafIds(tab.paneTree)) {
      const pending = peekClaudeResume(leafId);
      if (!pending) continue;
      const ancorado = findLeafResume(tab.paneTree, leafId);
      if (ancorado?.toLowerCase() !== pending.sessionId.toLowerCase()) continue;
      const key = findLeafAba(tab.paneTree, leafId) ?? null;
      if (tab.cold) {
        if (cold === "warm") continue;
        if (cold === "cold-cut" && !pending.inTask) continue;
        // No tmux layer (WSL, blocks): the plain replay keeps exactly its old
        // boot right — cut turns only; a finished conversation waits.
        if (cold === "cold-anchor" && key === null && !pending.inTask) continue;
      } else if (cold === "cold-cut" || cold === "cold-anchor") continue;
      out.push({
        leafId,
        tabId: tab.id,
        key,
        pending,
        cold: Boolean(tab.cold),
        blocks: Boolean(tab.blocks),
        cwd: findLeafCwd(tab.paneTree, leafId),
      });
    }
  }
  return out;
}

/**
 * Boot order for a batch of owing leaves: cut turns first, so the work that
 * was interrupted resumes before idle ones; the rest keep their saved order.
 */
export function queueOrder(owing: Owing[]): Owing[] {
  return [
    ...owing.filter((o) => o.pending.inTask),
    ...owing.filter((o) => !o.pending.inTask),
  ];
}
