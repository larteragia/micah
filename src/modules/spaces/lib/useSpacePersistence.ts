import { useCallback, useEffect, useRef } from "react";
import type { Tab } from "@/modules/tabs";
import { activeTabIndexIn, serializeTabs } from "./serialize";
import { saveState, saveToDisk } from "./store";
import { useSpaces } from "./useSpaces";

const DEBOUNCE_MS = 3000;

type Snapshot = {
  tabs: Tab[];
  activeId: number;
  activeSpaceId: string;
};

type Params = Snapshot & {
  /** Gate writes until boot hydration finished, so restore never round-trips. */
  enabled: boolean;
};

type LastWrite = {
  json: string;
  activeTabIndex: number;
};

/**
 * Returns `saveNow`, to be awaited before the window closes: a write that
 * starts while the page unloads does not reach the host.
 */
export function useSpacePersistence({
  tabs,
  activeId,
  activeSpaceId,
  enabled,
}: Params): () => Promise<void> {
  const last = useRef<Map<string, LastWrite>>(new Map());
  const seeded = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef<Snapshot>({ tabs, activeId, activeSpaceId });
  latest.current = { tabs, activeId, activeSpaceId };

  // Seed each space's last-known active index from disk so the first flush
  // preserves it for spaces the user never opens (empty json forces one write
  // with the correct index rather than clobbering it to 0).
  if (enabled && !seeded.current) {
    seeded.current = true;
    for (const [id, idx] of Object.entries(useSpaces.getState().initialActiveIndex)) {
      last.current.set(id, { json: "", activeTabIndex: idx });
    }
  }

  const flush = useCallback(async (snap: Snapshot) => {
    const writes: Promise<void>[] = [];
    const groups = new Map<string, Tab[]>();
    for (const t of snap.tabs) {
      const arr = groups.get(t.spaceId);
      if (arr) arr.push(t);
      else groups.set(t.spaceId, [t]);
    }

    for (const [spaceId, group] of groups) {
      const serialized = serializeTabs(group);
      const prev = last.current.get(spaceId);
      let activeTabIndex = prev?.activeTabIndex ?? 0;
      // Background spaces carry their last-known index forward (seeded from
      // disk): saveState replaces the whole key.
      if (spaceId === snap.activeSpaceId) {
        const ix = activeTabIndexIn(group, snap.activeId);
        if (ix >= 0) activeTabIndex = ix;
      }
      const json = JSON.stringify(serialized);
      if (prev && prev.json === json && prev.activeTabIndex === activeTabIndex) {
        continue;
      }
      last.current.set(spaceId, { json, activeTabIndex });
      writes.push(saveState(spaceId, { tabs: serialized, activeTabIndex }));
    }
    await Promise.all(writes);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const snap: Snapshot = { tabs, activeId, activeSpaceId };
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      void flush(snap);
    }, DEBOUNCE_MS);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [tabs, activeId, activeSpaceId, enabled, flush]);

  useEffect(() => {
    if (!enabled) return;
    const onHidden = () => {
      if (document.visibilityState === "hidden") void flush(latest.current);
    };
    const onLeave = () => void flush(latest.current);
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("blur", onLeave);
    window.addEventListener("beforeunload", onLeave);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("blur", onLeave);
      window.removeEventListener("beforeunload", onLeave);
      void flush(latest.current);
    };
  }, [enabled, flush]);

  return useCallback(async () => {
    if (!enabled) return;
    await flush(latest.current);
    await saveToDisk();
  }, [enabled, flush]);
}
