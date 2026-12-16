import { cn } from "@/lib/utils";
import { AI_WORK_TAB_SHADOW } from "./lib/palette";

type Props = {
  open: boolean;
  onSelect: () => void;
};

/**
 * The one surface of the left panel, in the top-left corner where the mode
 * switcher used to be. Selecting it always shows the panel; hiding has its own
 * control in the header cluster.
 */
export function AiWorkTab({ open, onSelect }: Props) {
  return (
    <div
      data-ai-work-tab
      className="flex h-7 shrink-0 items-center rounded-md bg-foreground/[0.04] p-0.5 dark:bg-foreground/[0.06]"
    >
      <button
        type="button"
        aria-pressed={open}
        title={open ? "AI at Work is showing" : "Show AI at Work"}
        onClick={onSelect}
        className={cn(
          "h-6 cursor-pointer rounded-[5px] px-2 text-xs font-medium outline-none transition-colors duration-[var(--dur-base)]",
          "focus-visible:ring-2 focus-visible:ring-primary/40",
          open
            ? cn("bg-card text-foreground", AI_WORK_TAB_SHADOW)
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        AI at Work
      </button>
    </div>
  );
}
