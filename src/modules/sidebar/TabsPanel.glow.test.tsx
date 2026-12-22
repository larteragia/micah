import { TabIcon } from "@/modules/tabs";
import type { TabWork } from "@/modules/tabs/lib/tabGlow";
import type { Tab } from "@/modules/tabs/lib/useTabs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TabsPanel } from "./TabsPanel";

/**
 * The column of tabs rendered for real (server render, no DOM) with the two
 * sources set by hand: what glows, and that a glowing row is the same row.
 * A server render reads the state a store was born with, so the two stores
 * the tile reads are replaced by fixed readings (the stores themselves are
 * tested where they live).
 */
const source = vi.hoisted(() => ({
  detector: {} as Record<number, "working" | "attention">,
  readings: {} as Record<number, TabWork>,
}));

vi.mock("@/modules/terminal", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/modules/terminal")>();
  return {
    ...real,
    // Every pane of the tests is attached: its pty is its own id.
    ptyIdForLeaf: (leafId: number) => leafId,
    useAgentActivityStore: ((select: (s: unknown) => unknown) =>
      select({ phases: source.detector, agents: {} })) as unknown as typeof real.useAgentActivityStore,
  };
});
vi.mock("@/modules/tabs/lib/tabWorkStore", () => ({
  useTabWorkStore: (select: (s: unknown) => unknown) =>
    select({ byTab: source.readings, setWork: () => {} }),
}));

const tab = (id: number, over: Partial<Tab> = {}): Tab =>
  ({
    id,
    kind: "terminal",
    spaceId: "default",
    title: "shell",
    cwd: `/home/u/projeto-${id}`,
    paneTree: { kind: "leaf", id },
    activeLeafId: id,
    ...over,
  }) as Tab;

function column(tabs: Tab[]): string {
  return renderToStaticMarkup(
    <TabsPanel
      tabs={tabs}
      activeId={tabs[0]?.id ?? 0}
      home="/home/u"
      onSelect={() => {}}
      onClose={() => {}}
      onPin={() => {}}
      onReorder={() => {}}
      onRename={() => {}}
      onNew={() => {}}
      onNewWindow={() => {}}
      onNewMedia={() => {}}
      panelTabId={null}
      onNewBlock={() => {}}
      onNewPrivate={() => {}}
      onNewPreview={() => {}}
      onNewEditor={() => {}}
      onNewGitGraph={() => {}}
      onLaunchAgents={() => {}}
    />,
  );
}

/** One row per tab, in order. */
const rows = (html: string): string[] => {
  const parts = html.split('<div data-tab-row="true"');
  expect(parts.length).toBeGreaterThan(1);
  return parts.slice(1);
};
const glows = (row: string): boolean => row.includes('data-micah-glow=""');
const TILE =
  "flex size-7 shrink-0 items-center justify-center rounded-md border border-border/50 bg-card/70";

/** The HTML from the tile's opening tag to the label that follows it. */
const tileHtml = (row: string): string => {
  const at = row.indexOf('<span data-tab-icon-tile=""');
  const end = row.indexOf('</span><span class="flex min-w-0 flex-1', at);
  expect(at).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(at);
  return row.slice(at, end + "</span>".length);
};
/** Opening tags of a piece of HTML: the elements it holds. */
const elements = (html: string): number =>
  html
    .split("<")
    .slice(1)
    .filter((piece) => !piece.startsWith("/")).length;

const reading = (id: number, work: TabWork) => {
  source.readings[id] = work;
};
const detector = (phases: Record<number, "working" | "attention">) => {
  Object.assign(source.detector, phases);
};

describe("the glow of a tab's icon in the column of tabs", () => {
  beforeEach(() => {
    for (const id of Object.keys(source.detector)) delete source.detector[Number(id)];
    for (const id of Object.keys(source.readings)) delete source.readings[Number(id)];
  });

  it("lights the tab at work and leaves the others dark", () => {
    reading(1, { state: "live" });
    detector({ 2: "working" });
    const lit = rows(column([tab(1), tab(2), tab(3), tab(4)])).map(glows);
    expect(lit).toEqual([true, true, false, false]);
  });

  it("the three kinds of work, read from the transcripts, with the detector silent", () => {
    reading(1, { state: "live" });
    reading(2, { state: "open", fresh: true });
    reading(3, { state: "open", fresh: false });
    reading(4, { state: "quiet" });
    const lit = rows(column([tab(1), tab(2), tab(3), tab(4)])).map(glows);
    expect(lit).toEqual([true, true, false, false]);
  });

  it("Precisa de você lights it, and a closed turn does not even with the detector working", () => {
    detector({ 1: "attention", 2: "working" });
    reading(1, { state: "quiet" });
    reading(2, { state: "quiet" });
    const lit = rows(column([tab(1), tab(2)])).map(glows);
    expect(lit).toEqual([true, false]);
  });

  it("a private terminal never glows, and the editor's tile is not touched", () => {
    detector({ 1: "working", 2: "attention" });
    reading(1, { state: "live" });
    reading(2, { state: "live" });
    const [privateRow, editorRow] = rows(
      column([
        tab(1, { private: true }) as Tab,
        {
          ...tab(2),
          kind: "editor",
          path: "/p/a.ts",
          dirty: false,
          preview: false,
        } as Tab,
      ]),
    );
    expect(glows(privateRow)).toBe(false);
    expect(privateRow).toContain('data-tab-icon-tile=""');
    expect(editorRow).not.toContain("data-tab-icon-tile");
    expect(editorRow).not.toContain("data-micah-glow");
  });

  it("the row is the same lit or dark: no element added, only one attribute on the tile", () => {
    const [dark] = rows(column([tab(1)]));
    reading(1, { state: "live" });
    const [lit] = rows(column([tab(1)]));
    expect(glows(dark)).toBe(false);
    expect(lit).toBe(
      dark.replace('<span data-tab-icon-tile=""', '<span data-tab-icon-tile="" data-micah-glow=""'),
    );
    // As many elements as before, in the row and inside its tile.
    const count = (html: string, mark: string) => html.split(mark).length - 1;
    expect(count(lit, "<")).toBe(count(dark, "<"));
    expect(count(lit, "</")).toBe(count(dark, "</"));
  });

  it("inside the tile there is only the icon, exactly as the icon renders alone", () => {
    const icon = renderToStaticMarkup(<TabIcon tab={tab(1)} />);
    reading(1, { state: "live" });
    const [lit, dark] = rows(column([tab(1), tab(2)]));
    expect(tileHtml(lit)).toBe(
      `<span data-tab-icon-tile="" data-micah-glow="" class="relative ${TILE}">${icon}</span>`,
    );
    expect(tileHtml(dark)).toBe(`<span data-tab-icon-tile="" class="relative ${TILE}">${icon}</span>`);
  });

  it("the row holds the elements it held before the glow: a wrapper more does not pass", () => {
    // The row of a terminal, as it was before the glow (the glow changed one
    // class and added one attribute, never an element): the row, the tile,
    // the icon with its strokes, the block of the name, the line of the
    // name, the name, the subtitle, the close button, its icon and stroke.
    const icon = renderToStaticMarkup(<TabIcon tab={tab(1)} />);
    const expected = 9 + elements(icon);
    reading(1, { state: "live" });
    const [lit, dark] = rows(column([tab(1), tab(2)]));
    expect(elements(lit)).toBe(expected);
    expect(elements(dark)).toBe(expected);
  });

  it("the tile keeps every class it had, and the glow is one attribute", () => {
    const [row] = rows(column([tab(1)]));
    expect(row).toContain(`<span data-tab-icon-tile="" class="relative ${TILE}">`);
    reading(1, { state: "live" });
    const [lit] = rows(column([tab(1)]));
    expect(lit).toContain(`<span data-tab-icon-tile="" data-micah-glow="" class="relative ${TILE}">`);
  });
});

describe("how the column is wired to the watch", () => {
  // The server render does not run effects, so the wiring is read off the source.
  const read = (path: string) => readFileSync(join(__dirname, path), "utf8");
  it("the column hands the watch the terminals of the person's own and the tab the panel reads", () => {
    const panel = read("./TabsPanel.tsx");
    expect(panel).toContain("useMemo(() => watchedTabs(tabs), [tabs])");
    expect(panel).toContain("useTabWatch(watched, panelTabId, rootRef);");
    expect(panel).toContain("panelTabId: number | null;");
    // The column's own element tells the watch whether it is on screen.
    expect(panel).toContain('<div ref={rootRef} className="flex h-full min-h-0 flex-col">');
  });
  it("the app tells the column which tab the panel is reading while it is open", () => {
    const app = read("../../app/App.tsx");
    expect(app).toContain(
      "panelTabId={aiWorkPanel.open ? aiWorkTabId : null}",
    );
  });
});

