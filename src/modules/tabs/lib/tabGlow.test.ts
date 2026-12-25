import { describe, expect, it } from "vitest";
import { tabSignal, type TabWork } from "./tabGlow";
import type { Tab } from "./useTabs";
import { useTabWorkStore } from "./tabWorkStore";

/**
 * What the tab keeps of its two sources — the detector of agents (here) and
 * the reading of the transcripts (the store below). The color and the
 * reason are the semaforo's (lib/semaforo, tested there).
 */
const tab = (over: Partial<Tab> = {}): Tab =>
  ({
    id: 7,
    kind: "terminal",
    spaceId: "default",
    title: "shell",
    paneTree: { kind: "leaf", id: 7 },
    activeLeafId: 7,
    ...over,
  }) as Tab;

describe("tabSignal: what the detector says of the tab", () => {
  const phases = { 7: "working", 8: "attention" } as never;
  const agents = { 7: "claude" } as never;

  it("the state of the tab's panes, the same the icon shows", () => {
    expect(tabSignal(tab(), [7], phases, agents)).toBe("working");
    expect(tabSignal(tab(), [8], phases, agents)).toBe("attention");
    expect(tabSignal(tab(), [9], phases, agents)).toBeNull();
    expect(tabSignal(tab(), [], phases, agents)).toBeNull();
  });

  it("nothing to ask for a private terminal or another kind of tab", () => {
    expect(tabSignal(tab({ private: true }) as Tab, [7], phases, agents)).toBeNull();
    const editor = { ...tab(), kind: "editor" } as Tab;
    expect(tabSignal(editor, [7], phases, agents)).toBeNull();
  });
});

describe("the reading of each tab, by tab id", () => {
  const alive = (over: Partial<NonNullable<TabWork["pedido"]>> = {}): TabWork => ({
    state: "live",
    sessao: "s",
    pedido: { status: "running", aberto: false, caladoSeg: 0, vida: "vivo", ...over },
  });

  it("kept while told the same, replaced when it changes, gone when forgotten", () => {
    useTabWorkStore.setState({ byTab: {} });
    const store = useTabWorkStore.getState();
    store.setWork(7, alive());
    const first = useTabWorkStore.getState().byTab;
    // The same reading twice keeps the reference: the store does not churn.
    useTabWorkStore.getState().setWork(7, alive());
    expect(useTabWorkStore.getState().byTab).toBe(first);
    useTabWorkStore.getState().setWork(7, alive({ aberto: true }));
    expect(useTabWorkStore.getState().byTab[7]).toEqual(
      alive({ aberto: true }),
    );
    expect(first[7]).toEqual(alive());
    useTabWorkStore.getState().setWork(7, null);
    expect(useTabWorkStore.getState().byTab).toEqual({});
    const empty = useTabWorkStore.getState().byTab;
    useTabWorkStore.getState().setWork(7, null);
    expect(useTabWorkStore.getState().byTab).toBe(empty);
  });

  it("the clock alone does not churn it: silence within the same minute is the same reading", () => {
    useTabWorkStore.setState({ byTab: {} });
    useTabWorkStore.getState().setWork(7, alive({ caladoSeg: 65 }));
    const after = useTabWorkStore.getState().byTab;
    useTabWorkStore.getState().setWork(7, alive({ caladoSeg: 95 }));
    expect(useTabWorkStore.getState().byTab).toBe(after);
    // Crossing the minute is a new reading.
    useTabWorkStore.getState().setWork(7, alive({ caladoSeg: 125 }));
    expect(useTabWorkStore.getState().byTab).not.toBe(after);
    expect(useTabWorkStore.getState().byTab[7]?.pedido?.caladoSeg).toBe(125);
  });

  it("H3: the declaration and the turn's end are part of the same summary", () => {
    useTabWorkStore.setState({ byTab: {} });
    useTabWorkStore
      .getState()
      .setWork(7, alive({ porcento: 99, fimTurnoMs: 500 }));
    const learned = useTabWorkStore.getState().byTab;
    useTabWorkStore
      .getState()
      .setWork(7, alive({ porcento: 99, fimTurnoMs: 500 }));
    expect(useTabWorkStore.getState().byTab).toBe(learned);
    // A new declaration is a new reading.
    useTabWorkStore.getState().setWork(7, alive({ porcento: 80, fimTurnoMs: 500 }));
    const baixou = useTabWorkStore.getState().byTab;
    expect(baixou).not.toBe(learned);
    // The turn's end moving is one too.
    useTabWorkStore.getState().setWork(7, alive({ porcento: 80, fimTurnoMs: 600 }));
    expect(useTabWorkStore.getState().byTab).not.toBe(baixou);
  });

  it("a session that stops being the tab's is a new reading; an unknown field of the pedido is too", () => {
    useTabWorkStore.setState({ byTab: {} });
    useTabWorkStore.getState().setWork(7, { state: "quiet", sessao: "a" });
    const before = useTabWorkStore.getState().byTab;
    useTabWorkStore.getState().setWork(7, { state: "quiet", sessao: "b" });
    expect(useTabWorkStore.getState().byTab).not.toBe(before);
    const held = useTabWorkStore.getState().byTab;
    useTabWorkStore.getState().setWork(7, {
      state: "quiet",
      sessao: "b",
      pedido: { status: "done", aberto: false, perguntaAberta: true },
    });
    expect(useTabWorkStore.getState().byTab).not.toBe(held);
    // The same summary back keeps it.
    const learned = useTabWorkStore.getState().byTab;
    useTabWorkStore.getState().setWork(7, {
      state: "quiet",
      sessao: "b",
      pedido: { status: "done", aberto: false, perguntaAberta: true },
    });
    expect(useTabWorkStore.getState().byTab).toBe(learned);
  });
});
