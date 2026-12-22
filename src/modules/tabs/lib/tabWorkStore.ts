import { create } from "zustand";
import type { TabWork } from "./tabGlow";

type TabWorkStore = {
  /** By tab id: what the last reading said of the tab's session. */
  byTab: Readonly<Record<number, TabWork>>;
  /**
   * The panel's reader, or the watch of the other tabs, telling what it read
   * of a session; null forgets the tab (nothing is reading it any more).
   */
  setWork: (tabId: number, work: TabWork | null) => void;
};

const sameWork = (a: TabWork, b: TabWork): boolean =>
  a.state === b.state &&
  (a.state !== "open" || b.state !== "open" || a.fresh === b.fresh);

export const useTabWorkStore = create<TabWorkStore>((set) => ({
  byTab: {},
  setWork: (tabId, work) =>
    set((s) => {
      const current = s.byTab[tabId];
      if (work === null) {
        if (current === undefined) return s;
        const byTab = { ...s.byTab };
        delete byTab[tabId];
        return { byTab };
      }
      if (current !== undefined && sameWork(current, work)) return s;
      return { byTab: { ...s.byTab, [tabId]: work } };
    }),
}));
