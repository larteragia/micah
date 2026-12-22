import { describe, expect, it } from "vitest";
import { tabGlows, tabSignal, type TabWork } from "./tabGlow";
import type { Tab } from "./useTabs";
import { useTabWorkStore } from "./tabWorkStore";

/**
 * What lights the icon of a tab in the column: the two sources the app
 * already reads for the tab, the detector of agents and the session's
 * transcripts, and nothing else.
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

const SIGNALS = [null, "working", "attention", "finished"] as const;
const WORKS: Array<[string, TabWork | null]> = [
  ["nothing read", null],
  ["live", { state: "live" }],
  ["open and fresh", { state: "open", fresh: true }],
  ["open and stale", { state: "open", fresh: false }],
  ["quiet", { state: "quiet" }],
];
const glows = (signal: (typeof SIGNALS)[number], work: TabWork | null) =>
  tabGlows({ tab: tab(), signal, work });

describe("tabGlows", () => {
  it("every signal against every reading: the whole table", () => {
    const expected: Record<string, Record<string, boolean>> = {
      null: {
        "nothing read": false,
        live: true,
        "open and fresh": true,
        "open and stale": false,
        quiet: false,
      },
      working: {
        "nothing read": true,
        live: true,
        "open and fresh": true,
        "open and stale": true,
        quiet: false,
      },
      attention: {
        "nothing read": true,
        live: true,
        "open and fresh": true,
        "open and stale": true,
        quiet: true,
      },
      finished: {
        "nothing read": false,
        live: true,
        "open and fresh": true,
        "open and stale": false,
        quiet: false,
      },
    };
    for (const signal of SIGNALS)
      for (const [name, work] of WORKS)
        expect(glows(signal, work), `${signal} x ${name}`).toBe(
          expected[String(signal)][name],
        );
  });

  it("Precisa de você lights it whatever the transcripts say", () => {
    expect(glows("attention", { state: "quiet" })).toBe(true);
  });

  it("the three kinds of work light it with the detector silent (an executor has no hook)", () => {
    // A call still waiting, a sub-agent, an executor: all three are `live`.
    expect(glows(null, { state: "live" })).toBe(true);
    expect(glows(null, { state: "open", fresh: true })).toBe(true);
  });

  it("a tab whose turn closed does not glow, even with the detector saying working", () => {
    // A TUI armed by the shell and sitting at its prompt.
    expect(glows("working", { state: "quiet" })).toBe(false);
  });

  it("a turn nobody writes to any more does not glow without the detector", () => {
    expect(glows(null, { state: "open", fresh: false })).toBe(false);
    expect(glows("finished", { state: "open", fresh: false })).toBe(false);
  });

  it("nothing but a terminal of the person's own glows, whatever is said of it", () => {
    const others: Tab[] = [
      tab({ private: true }) as Tab,
      { ...tab(), kind: "editor", path: "/p/a.ts", dirty: false, preview: false } as Tab,
      { ...tab(), kind: "markdown", path: "/p/a.md" } as Tab,
      { ...tab(), kind: "preview", url: "http://localhost:5173" } as Tab,
    ];
    for (const other of others)
      for (const signal of SIGNALS)
        for (const [, work] of WORKS)
          expect(tabGlows({ tab: other, signal, work })).toBe(false);
  });
});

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
  it("kept while told the same, replaced when it changes, gone when forgotten", () => {
    useTabWorkStore.setState({ byTab: {} });
    const store = useTabWorkStore.getState();
    store.setWork(7, { state: "live" });
    const first = useTabWorkStore.getState().byTab;
    useTabWorkStore.getState().setWork(7, { state: "live" });
    expect(useTabWorkStore.getState().byTab).toBe(first);
    useTabWorkStore.getState().setWork(7, { state: "open", fresh: true });
    useTabWorkStore.getState().setWork(7, { state: "open", fresh: false });
    expect(useTabWorkStore.getState().byTab[7]).toEqual({
      state: "open",
      fresh: false,
    });
    expect(first[7]).toEqual({ state: "live" });
    useTabWorkStore.getState().setWork(7, null);
    expect(useTabWorkStore.getState().byTab).toEqual({});
    const empty = useTabWorkStore.getState().byTab;
    useTabWorkStore.getState().setWork(7, null);
    expect(useTabWorkStore.getState().byTab).toBe(empty);
  });
});
