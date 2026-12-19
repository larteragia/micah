/**
 * The strip of the tab's siblings, at the top of the panel: each terminal tab
 * of the space with the state its agent-signal says (working, attention,
 * finished) and how long ago it last spoke, and a click that moves the
 * workspace to that tab. Same source as the tab icons (TabIcon), so the
 * panel and the strip tell one truth.
 */
import { cn } from "@/lib/utils";
import {
  leafIds,
  ptyIdForLeaf,
  tabAgentStatus,
  useAgentActivityStore,
  type AgentPhase,
} from "@/modules/terminal";
import {
  CheckmarkCircle01Icon,
  ChevronRightIcon,
  Message02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { ageText } from "./lib/clock";
import type { Palette } from "./lib/palette";
import type { TerminalTab } from "@/modules/tabs/lib/useTabs";

export type TabStripProps = {
  tabs: TerminalTab[];
  now: number;
  palette: Palette;
  onSelect: (tabId: number) => void;
};

/** State of one tab, read the way TabIcon reads it. */
function stateOfTab(
  tab: TerminalTab,
  phases: Record<number, AgentPhase>,
  agents: Record<number, string>,
  lastAt: Record<number, number>,
): { state: "attention" | "working" | "finished" | null; at: number | null } {
  const ptyIds: number[] = [];
  for (const leaf of leafIds(tab.paneTree)) {
    const id = ptyIdForLeaf(leaf);
    if (id !== null) ptyIds.push(id);
  }
  const status = tabAgentStatus(phases, agents, ptyIds);
  let at: number | null = null;
  for (const id of ptyIds) {
    const stamp = lastAt[id];
    if (typeof stamp === "number" && (at === null || stamp > at)) at = stamp;
  }
  return { state: status.state, at };
}

export function TabStrip({ tabs, now, palette, onSelect }: TabStripProps) {
  const phases = useAgentActivityStore((s) => s.phases);
  const agents = useAgentActivityStore((s) => s.agents);
  const lastAt = useAgentActivityStore((s) => s.lastAt);
  if (tabs.length === 0) return null;
  return (
    <div
      data-ai-work-strip
      className="flex shrink-0 items-center gap-1 overflow-x-auto px-1 pb-0.5"
    >
      {tabs.map((tab) => {
        const { state, at } = stateOfTab(tab, phases, agents, lastAt);
        const age = at !== null ? ageText(Math.max(0, now - at)) : "";
        return (
          <button
            key={tab.id}
            type="button"
            data-ai-work-strip-tab={tab.id}
            data-ai-work-strip-state={state ?? "idle"}
            title={tab.customTitle ?? tab.title}
            onClick={() => onSelect(tab.id)}
            className={cn(
              "flex h-6 max-w-full min-w-0 shrink cursor-pointer items-center gap-1.5 rounded-full border px-2 text-[11px] outline-none transition-colors duration-[var(--dur-base)] focus-visible:ring-2 focus-visible:ring-primary/40",
              state === "attention" ? palette.attention.pill : palette.pill,
            )}
          >
            {state === "attention" ? (
              <HugeiconsIcon
                icon={Message02Icon}
                size={12}
                className="shrink-0"
              />
            ) : state === "finished" ? (
              <HugeiconsIcon
                icon={CheckmarkCircle01Icon}
                size={12}
                className="shrink-0"
              />
            ) : state === "working" ? (
              <span
                className={cn(
                  "h-1.5 w-1.5 shrink-0 rounded-full",
                  palette.running.bg,
                )}
              />
            ) : null}
            <span className="min-w-0 truncate">
              {tab.customTitle ?? tab.title}
            </span>
            <span className={cn("shrink-0 tabular-nums", palette.metaSurface)}>
              {age}
            </span>
            <HugeiconsIcon
              icon={ChevronRightIcon}
              size={11}
              className={cn("shrink-0", palette.metaSurface)}
            />
          </button>
        );
      })}
    </div>
  );
}
