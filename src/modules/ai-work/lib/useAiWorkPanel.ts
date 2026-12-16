import { useCallback, useMemo, useRef, useState } from "react";
import {
  readAiWorkOpen,
  readAiWorkWidth,
  writeAiWorkOpen,
  writeAiWorkWidth,
} from "./panelState";

function storage(): Storage {
  return window.localStorage;
}

export function useAiWorkPanel() {
  const [open, setOpenState] = useState(() => readAiWorkOpen(storage()));
  // A pixel size, not a percentage of the window: the window is created small
  // and restored to its real geometry only after the first paint, so a
  // percentage sampled at mount is a percentage of the bootstrap window.
  const initialSize = useMemo(() => `${readAiWorkWidth(storage())}px`, []);
  const timerRef = useRef(0);

  const setOpen = useCallback((next: boolean) => {
    writeAiWorkOpen(storage(), next);
    setOpenState(next);
  }, []);

  // Called only for a layout the user produced (a drag). A window resize
  // squeezes the panel too, and that squeezed width must not be remembered as
  // the one the user chose.
  const persistWidth = useCallback((width: number, groupWidth: number) => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = 0;
      writeAiWorkWidth(storage(), width, groupWidth);
    }, 200);
  }, []);

  return { open, setOpen, initialSize, persistWidth };
}
