import { usePreferencesStore } from "@/modules/settings/preferences";
import { injectGridNotice } from "@/modules/terminal/lib/useTerminalSession";
import { useMemo } from "react";
import { createIntercept } from "./intercept";
import { gridText } from "./notice";
import { sendViaPonte } from "./run";

/** React wrapper: the pure intercept core wired to the grid notice writer
 * and the tauri ssh transport. */
export function usePonteBridge(
  leafId: number | null,
  cwd: string | null,
): { intercept: (text: string) => boolean } {
  const sides = usePreferencesStore((s) => s.ponteSides);
  return useMemo(() => {
    const intercept = createIntercept({
      leafId,
      cwd,
      sides,
      notice: (lines) => {
        if (leafId === null) return;
        const arr = Array.isArray(lines) ? lines : [lines];
        injectGridNotice(leafId, gridText(arr));
      },
      send: sendViaPonte,
    });
    return { intercept };
  }, [leafId, cwd, sides]);
}
