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

/**
 * The idle time in whole minutes: the store does not churn by the second —
 * a reading whose clock moved but whose facts stand is the same reading,
 * until the minute turns and the tile re-judges with its own clock (the
 * stall lights, the "há N min" walks). The instant of the last write is
 * compared whole: a new value is a new write of truth (H7).
 */
const minutoDe = (seg: number | null | undefined): number | null =>
  typeof seg === "number" && Number.isFinite(seg) ? Math.floor(seg / 60) : null;

const samePedido = (a: TabWork["pedido"], b: TabWork["pedido"]): boolean => {
  if (a === undefined || b === undefined) return a === b;
  return (
    a.key === b.key &&
    a.status === b.status &&
    a.aberto === b.aberto &&
    a.semResposta === b.semResposta &&
    a.perguntaAberta === b.perguntaAberta &&
    a.planoAberto === b.planoAberto &&
    a.porcento === b.porcento &&
    a.fimTurnoMs === b.fimTurnoMs &&
    a.erroRecuperado === b.erroRecuperado &&
    a.repetidas === b.repetidas &&
    a.vida === b.vida &&
    a.vistoVivo === b.vistoVivo &&
    a.comandoVivo === b.comandoVivo &&
    a.monitorVivo === b.monitorVivo &&
    a.escritoEm === b.escritoEm &&
    a.chamadaParadaDesde === b.chamadaParadaDesde &&
    minutoDe(a.caladoSeg) === minutoDe(b.caladoSeg)
  );
};

const sameWork = (a: TabWork, b: TabWork): boolean =>
  a.state === b.state &&
  (a.state !== "open" || b.state !== "open" || a.fresh === b.fresh) &&
  a.sessao === b.sessao &&
  samePedido(a.pedido, b.pedido);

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
