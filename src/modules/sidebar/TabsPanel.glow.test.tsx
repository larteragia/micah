import { TabIcon } from "@/modules/tabs";
import {
  prepareClaudeResumes,
  resetMissingAnchors,
} from "@/modules/spaces/lib/claudeResumeBoot";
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
      select({
        phases: source.detector,
        agents: {},
      })) as unknown as typeof real.useAgentActivityStore,
  };
});
vi.mock("@/modules/tabs/lib/tabWorkStore", () => ({
  useTabWorkStore: (select: (s: unknown) => unknown) =>
    select({ byTab: source.readings, setWork: () => {} }),
}));
// The stores of the card 5 and the theme, read as born empty/dark: the
// stores themselves are tested where they live.
vi.mock("@/modules/theme", () => ({
  useTheme: () => ({ resolvedMode: "dark", activeTheme: null }),
}));
vi.mock("@/modules/ai-work/lib/atencao", () => ({
  useAtencaoStore: (select: (s: unknown) => unknown) =>
    select({ porSessao: {} }),
}));
vi.mock("@/modules/ai-work/lib/requestGates", () => ({
  useRequestGatesStore: (select: (s: unknown) => unknown) =>
    select({ bySession: {}, deliveredAt: {}, seenBySession: {} }),
  gatesOf: () => null,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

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
    for (const id of Object.keys(source.detector))
      delete source.detector[Number(id)];
    for (const id of Object.keys(source.readings))
      delete source.readings[Number(id)];
    resetMissingAnchors();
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

  it("Precisa de você lights it as the lilás of the wait, and a closed turn stays dark even with the detector working", () => {
    detector({ 1: "attention", 2: "working" });
    reading(1, { state: "quiet" });
    reading(2, { state: "quiet" });
    const [attention, working] = rows(column([tab(1), tab(2)]));
    // The attention is a wait now, no longer a second lime (card 5).
    expect(attention).toContain('data-micah-glow-wait=""');
    expect(attention).not.toContain('data-micah-glow=""');
    expect(working).not.toContain("data-micah-glow");
  });

  it("the waits the reading proves wear the lilás attribute from the reading alone", () => {
    reading(1, {
      state: "quiet",
      sessao: "s",
      pedido: { status: "error", aberto: false, caladoSeg: 60, vida: "vivo" },
    });
    const [row] = rows(column([tab(1)]));
    expect(row).toContain('data-micah-glow-wait=""');
    expect(row).not.toContain('data-micah-glow=""');
    expect(row).not.toContain('data-micah-glow-done=""');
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
      dark.replace(
        '<span data-tab-icon-tile="" data-tom="dark"',
        '<span data-tab-icon-tile="" data-tom="dark" data-micah-glow=""',
      ),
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
      `<span data-tab-icon-tile="" data-tom="dark" data-micah-glow="" class="relative ${TILE}">${icon}</span>`,
    );
    expect(tileHtml(dark)).toBe(
      `<span data-tab-icon-tile="" data-tom="dark" class="relative ${TILE}">${icon}</span>`,
    );
  });

  it("the lilás of a wait wears data-micah-glow-wait, with the reason as its title", () => {
    reading(1, {
      state: "quiet",
      sessao: "s",
      pedido: { status: "error", aberto: false, caladoSeg: 60, vida: "vivo" },
    });
    const [row] = rows(column([tab(1)]));
    expect(row).toContain('data-micah-glow-wait=""');
    expect(row).toContain('title="erro de API parou o trabalho"');
    expect(row).not.toContain('data-micah-glow=""');
    // The limão keeps no title (no reason of its own).
    reading(2, { state: "live" });
    const [, lime] = rows(column([tab(1), tab(2)]));
    expect(lime).toContain('data-micah-glow=""');
    expect(tileHtml(lime)).not.toContain("title=");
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
    expect(row).toContain(
      `<span data-tab-icon-tile="" data-tom="dark" class="relative ${TILE}">`,
    );
    reading(1, { state: "live" });
    const [lit] = rows(column([tab(1)]));
    expect(lit).toContain(
      `<span data-tab-icon-tile="" data-tom="dark" data-micah-glow="" class="relative ${TILE}">`,
    );
  });

  it("a tab whose anchor is missing wears the lilás with the panel closed (card 7)", async () => {
    const missing = "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e42";
    const anchored = tab(1, {
      paneTree: { kind: "leaf", id: 1, resume: missing },
    }) as Tab;
    // The boot answered for the anchor and did not find it in any bank.
    const { invoke } = await import("@tauri-apps/api/core");
    (invoke as ReturnType<typeof vi.fn>).mockResolvedValue({
      home_default_dir: "/home/u/.claude",
      app_config_dir: null,
      can_unset_env: true,
      unreadable_roots: 0,
      sessions: [
        {
          session_id: missing,
          alive: false,
          config_dir: null,
          cwd: null,
          end: "unknown",
          permission_mode: null,
        },
      ],
    });
    await prepareClaudeResumes([anchored], "/home/u", () => true);
    const [row] = rows(column([anchored, tab(2)]));
    expect(row).toContain('data-micah-glow-wait=""');
    expect(row).toContain('title="conversa não encontrada em lugar nenhum"');
    expect(row).not.toContain('data-micah-glow=""');
    // The other tab, with no missing anchor of its own, stays dark.
    expect(rows(column([anchored, tab(2)]))[1]).not.toContain(
      "data-micah-glow-wait",
    );
  });

  it("the button's hand alone puts the lilás out: the next render reads the store without it (L5)", async () => {
    const missing = "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e42";
    const anchored = tab(1, {
      paneTree: { kind: "leaf", id: 1, resume: missing },
    }) as Tab;
    const { invoke } = await import("@tauri-apps/api/core");
    (invoke as ReturnType<typeof vi.fn>).mockResolvedValue({
      home_default_dir: "/home/u/.claude",
      app_config_dir: null,
      can_unset_env: true,
      unreadable_roots: 0,
      sessions: [
        {
          session_id: missing,
          alive: false,
          config_dir: null,
          cwd: null,
          end: "unknown",
          permission_mode: null,
        },
      ],
    });
    await prepareClaudeResumes([anchored], "/home/u", () => true);
    expect(rows(column([anchored]))[0]).toContain('data-micah-glow-wait=""');
    // What the click of "Começar outra conversa" calls once the new
    // conversation was typed: the leaf leaves the store, and the very next
    // render of the tile reads it without the cause — no other event,
    // no panel opening, nothing else.
    const { forgetMissingAnchor } = await import(
      "@/modules/spaces/lib/claudeResumeBoot"
    );
    forgetMissingAnchor(1);
    const [row] = rows(column([anchored]));
    expect(row).not.toContain("data-micah-glow-wait");
  });
});

describe("how the tile is wired to the missing store (L5)", () => {
  // The server render cannot re-render; the re-render itself is React's own
  // useSyncExternalStore contract (a changed snapshot re-renders the
  // component). What is proven here is the wiring the contract needs: the
  // tile subscribes through the hook, and the read of the set stands after
  // it in the render.
  const read = (path: string) => readFileSync(join(__dirname, path), "utf8");
  it("the tile subscribes to the store before reading it", () => {
    const panel = read("./TabsPanel.tsx");
    expect(panel).toContain("useAncoraAusenteStore()");
    expect(panel.indexOf("useAncoraAusenteStore()")).toBeLessThan(
      panel.indexOf("missingAnchors().has"),
    );
  });
  it("the store emits on every writer: boot answer, button, reset", async () => {
    const boot = await import("@/modules/spaces/lib/claudeResumeBoot");
    const tiques: number[] = [];
    const ouvir = boot.subscribeMissingAnchors(() =>
      tiques.push(boot.missingAnchorsVersion()),
    );
    try {
      const tab = {
        id: 9,
        kind: "terminal",
        spaceId: "s",
        title: "shell",
        paneTree: {
          kind: "leaf",
          id: 91,
          resume: "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e42",
        },
        activeLeafId: 91,
      } as Tab;
      const { invoke } = await import("@tauri-apps/api/core");
      (invoke as ReturnType<typeof vi.fn>).mockResolvedValue({
        home_default_dir: "/home/u/.claude",
        app_config_dir: null,
        can_unset_env: true,
        unreadable_roots: 0,
        sessions: [
          {
            session_id: "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e42",
            alive: false,
            config_dir: null,
            cwd: null,
            end: "unknown",
            permission_mode: null,
          },
        ],
      });
      await boot.prepareClaudeResumes([tab], "/home/u", () => true);
      expect(tiques.length).toBe(1);
      boot.forgetMissingAnchor(91);
      expect(tiques.length).toBe(2);
    } finally {
      ouvir();
    }
  });
});

describe("how the watch is wired to the app", () => {
  // The server render does not run effects, so the wiring is read off the source.
  const read = (path: string) => readFileSync(join(__dirname, path), "utf8");
  it("the app mounts the watch at its root, with the terminals of the person's own and the tab the panel reads", () => {
    const app = read("../../app/App.tsx");
    expect(app).toContain("useMemo(() => watchedTabs(spaceTabs), [spaceTabs])");
    expect(app).toContain(
      "useTabWatch(watched, aiWorkPanel.open ? aiWorkTabId : null, allTerminalTabs);",
    );
  });
  it("the column of tabs no longer mounts the watch: a residual call would stop the app's own at every change of view", () => {
    const panel = read("./TabsPanel.tsx");
    expect(panel).not.toContain("useTabWatch");
    expect(panel).not.toContain("watchedTabs");
  });
});
