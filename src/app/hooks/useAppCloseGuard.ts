import { getCurrentWindow } from "@tauri-apps/api/window";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import type { Tab } from "@/modules/tabs";
import { leafHasForegroundProcess, leafIds } from "@/modules/terminal";
import { settleWithin } from "./settleWithin";

async function anyTerminalBusy(tabs: Tab[]): Promise<boolean> {
  const leaves = tabs.flatMap((t) =>
    t.kind === "terminal" ? leafIds(t.paneTree) : [],
  );
  if (leaves.length === 0) return false;
  const checks = await Promise.all(leaves.map(leafHasForegroundProcess));
  return checks.some(Boolean);
}

const SAVE_DEADLINE_MS = 3000;

export type AppCloseBlocker = {
  dirtyEditors: number;
  busyTerminal: boolean;
};

export function useAppCloseGuard(
  tabsRef: RefObject<Tab[]>,
  saveTabs: () => Promise<void>,
) {
  const [pendingAppClose, setPendingAppClose] =
    useState<AppCloseBlocker | null>(null);
  const forceClose = useRef(false);

  const close = useCallback(async () => {
    // A save that fails or hangs must not keep the window open.
    const save = await settleWithin(saveTabs(), SAVE_DEADLINE_MS);
    if (save !== "done") console.warn("[micah] saving tabs on close:", save);
    forceClose.current = true;
    await getCurrentWindow().close();
  }, [saveTabs]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void getCurrentWindow()
      .onCloseRequested(async (event) => {
        if (forceClose.current) return;
        event.preventDefault();
        const busyTerminal = await anyTerminalBusy(tabsRef.current);
        // Count after the await so edits made during the IPC check are seen.
        const dirtyEditors = tabsRef.current.filter(
          (t) => t.kind === "editor" && t.dirty,
        ).length;
        if (dirtyEditors > 0 || busyTerminal) {
          setPendingAppClose({ dirtyEditors, busyTerminal });
        } else {
          void close();
        }
      })
      .then((un) => {
        if (disposed) un();
        else unlisten = un;
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [tabsRef, close]);

  const confirmAppClose = useCallback(() => {
    setPendingAppClose(null);
    void close();
  }, [close]);

  const cancelAppClose = useCallback(() => setPendingAppClose(null), []);

  return { pendingAppClose, confirmAppClose, cancelAppClose };
}
