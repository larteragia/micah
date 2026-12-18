import micahMark from "@/assets/micah-mark.svg";
import { cn } from "@/lib/utils";
import { loadAppVersion } from "@/modules/ai-work/lib/appVersion";
import { AI_WORK_TAB_SHADOW } from "./lib/palette";
import { useEffect, useState } from "react";

type Props = {
  open: boolean;
  onSelect: () => void;
};

/**
 * The one surface of the left panel, in the top-left corner where the mode
 * switcher used to be. The micah mark stands where the "AI at Work" text was,
 * with the app version beside it; the accessible name keeps saying AI at
 * Work. Selecting it always shows the panel; hiding has its own control in
 * the header cluster.
 */
export function AiWorkTab({ open, onSelect }: Props) {
  const [version, setVersion] = useState("");

  useEffect(() => {
    let alive = true;
    void loadAppVersion().then((v) => {
      if (alive) setVersion(v);
    });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <div
      data-ai-work-tab
      className="flex h-7 shrink-0 items-center rounded-md bg-foreground/[0.04] p-0.5 dark:bg-foreground/[0.06]"
    >
      <button
        type="button"
        aria-pressed={open}
        aria-label="AI at Work"
        title={open ? "AI at Work is showing" : "Show AI at Work"}
        onClick={onSelect}
        className={cn(
          "flex h-6 cursor-pointer items-center gap-1.5 rounded-[5px] px-2 text-xs font-medium outline-none transition-colors duration-[var(--dur-base)]",
          "focus-visible:ring-2 focus-visible:ring-primary/40",
          open
            ? cn("bg-card text-foreground", AI_WORK_TAB_SHADOW)
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        <img
          src={micahMark}
          alt=""
          draggable={false}
          className="size-4 shrink-0"
        />
        {version ? (
          <span className="shrink-0 font-mono text-[11px] font-normal tabular-nums">
            {version}
          </span>
        ) : null}
      </button>
    </div>
  );
}
