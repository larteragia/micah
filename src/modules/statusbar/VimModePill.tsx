import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { setVimMode } from "@/modules/settings/store";
import { toast } from "sonner";

/**
 * Vim mode has exactly one visible symptom when you don't know it is on: the
 * caret turns into a block and letters stop typing, which reads as "the editor
 * is broken / read-only". This pill is the missing sign — and its click is the
 * way out, so nobody has to find the switch in Settings to get their keyboard
 * back.
 *
 * Renders nothing when vim mode is off, which is the default.
 */
export function VimModePill() {
  const vimMode = usePreferencesStore((s) => s.vimMode);
  if (!vimMode) return null;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => {
            void setVimMode(false);
            toast.success("Vim mode off", {
              description: "The editor types normally again.",
            });
          }}
          className="flex shrink-0 cursor-pointer items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 font-medium text-[10.5px] text-emerald-700 outline-none transition-colors hover:bg-emerald-500/25 dark:text-emerald-400"
        >
          VIM
        </button>
      </TooltipTrigger>
      <TooltipContent
        side="top"
        className="max-w-64 text-[11px] leading-relaxed"
      >
        Vim keybindings are on: the editor starts in NORMAL mode, where letters
        are commands and typing does nothing until you press <b>i</b>. Click to
        turn Vim off.
      </TooltipContent>
    </Tooltip>
  );
}
