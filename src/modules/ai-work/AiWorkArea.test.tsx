import { hydrateTabs } from "@/modules/spaces/lib/serialize";
import { labelFor } from "@/modules/tabs/lib/tabLabel";
import type { Tab, TerminalTab } from "@/modules/tabs/lib/useTabs";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AiWorkArea } from "./AiWorkArea";
import { createFold, type WorkItem, pushLine } from "./lib/fold";
import { scopeTabName } from "./lib/sessionPick";
import type { TabScope } from "./lib/useSessionScope";
import type { FeedSnapshot } from "./lib/useWorkFeed";

/**
 * AI at Work rendered for real (server render, no DOM) over a session read
 * through the fold, with everything that talks to the host replaced by a
 * fixed answer. The header is read off the HTML the way a person reads it.
 *
 * The target (owner, 19/12 21:2x, over the installed 0.8.28): "está faltando
 * muita coisa nesse cabeçalho ... o nome do modelo, última requisição
 * trabalhada, o nome da aba respectiva apenas e não de todas".
 */

const { SESSION, TAB, state } = vi.hoisted(() => {
  const SESSION = "aaaaaaaa-1111-4222-8333-444444444444";
  const TAB = "Projeto Alfa";
  return {
    SESSION,
    TAB,
    state: {
      scope: {
        tabId: 7,
        tabTitle: TAB,
        activeLeafId: 1,
        cwd: "/home/u/projeto",
        anchoredLeaves: [],
        visibleLeafIds: [1],
        resolveLeafResume: () => null,
        tabSessao: SESSION,
      } as unknown as TabScope,
      resolving: false,
      pick: { session: SESSION, why: "amarrada" } as {
        session: string | null;
        why: string;
      },
      feed: null as unknown,
    },
  };
});

vi.mock("@/modules/theme", () => ({
  useTheme: () => ({ resolvedMode: "dark", activeTheme: null }),
}));
vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: (select: (s: Record<string, unknown>) => unknown) =>
    select({ aiWorkTuiMirror: false, aiWorkSessionTitles: {} }),
}));
vi.mock("@/modules/settings/store", () => ({
  setAiWorkSessionTitle: () => Promise.resolve(),
}));
vi.mock("@/modules/terminal", () => ({
  ptyIdForLeaf: () => null,
  useAgentActivityStore: (select: (s: { phases: object }) => unknown) =>
    select({ phases: {} }),
}));
vi.mock("./lib/cavaloSync", () => ({
  useCavaloMirrorSync: () => ({ ok: null, failures: 0, detail: null }),
}));
vi.mock("./lib/useSessionScope", () => ({
  useSessionScope: () => state,
}));
vi.mock("./lib/useWorkFeed", () => ({
  useWorkFeed: () => state.feed,
}));

const line = (o: unknown) => `${JSON.stringify(o)}\n`;
const ts = (n: number) =>
  new Date(Date.UTC(2026, 11, 19, 15, 0, n)).toISOString();
const pedido = (text: string, n: number) =>
  line({
    type: "user",
    timestamp: ts(n),
    message: { role: "user", content: text },
  });
const resposta = (text: string, model: string, n: number) =>
  line({
    type: "assistant",
    timestamp: ts(n),
    message: {
      role: "assistant",
      model,
      stop_reason: "end_turn",
      content: [{ type: "text", text }],
    },
  });

/** A live session off real transcript lines, the way the feed hands it over. */
function sessionOf(...lines: string[]): FeedSnapshot {
  const fold = createFold();
  for (const l of lines) pushLine(fold, l);
  return {
    phase: "live",
    sessionId: SESSION,
    model: fold.model,
    firstPrompt: fold.firstPrompt,
    items: fold.items as WorkItem[],
    stages: [],
    changes: [],
    lastActivityAt: Date.UTC(2026, 11, 19, 15, 1, 0),
    lastActionMs: Date.UTC(2026, 11, 19, 15, 1, 0),
    truncated: false,
    error: null,
    backgroundAgents: 0,
  };
}

const NO_SESSION: FeedSnapshot = {
  phase: "idle",
  sessionId: null,
  firstPrompt: null,
  items: [],
  stages: [],
  changes: [],
  lastActivityAt: null,
  lastActionMs: null,
  truncated: false,
  error: null,
  backgroundAgents: 0,
};

/** The whole panel over `feed`; `extra` stands for props nobody should pass. */
function render(feed: FeedSnapshot, extra: Record<string, unknown> = {}) {
  state.feed = feed;
  const props = {
    active: true,
    scope: state.scope,
    onOpenFile: () => {},
    ...extra,
  } as unknown as ComponentProps<typeof AiWorkArea>;
  return renderToStaticMarkup(<AiWorkArea {...props} />);
}

const headerOf = (html: string) => {
  const start = html.indexOf("<header");
  const end = html.indexOf("</header>", start);
  return html.slice(start, end + "</header>".length);
};
/** What a person reads between the tags, with the markup gone. */
const text = (markup: string) =>
  markup
    .replace(/<svg[\s\S]*?<\/svg>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

describe("the header of AI at Work: the bound tab, its model and the last request", () => {
  it("item 1: the name of the bound tab, and only it", () => {
    const html = render(
      sessionOf(
        pedido("continue", 1),
        resposta("seguindo", "glm-5.3-flash", 2),
      ),
      {
        otherTabs: [
          { id: 8, title: "Projeto Beta" },
          { id: 9, title: "Projeto Gama" },
        ],
        onSelectTab: () => {},
      },
    );
    const header = headerOf(html);
    expect(header).toContain(`data-ai-work-tab-name="${TAB}"`);
    expect(html.match(/data-ai-work-tab-name=/g)).toHaveLength(1);
    expect(text(header)).toContain(TAB);
    // No chip of any other tab, under any name, even if one is handed in.
    expect(html).not.toContain("Projeto Beta");
    expect(html).not.toContain("Projeto Gama");
    expect(html).not.toContain("data-ai-work-strip");
    expect(html).not.toContain("data-ai-work-candidate");
    // The header's only button is the session description (it renames).
    expect(header.match(/<button/g)).toHaveLength(1);
  });

  it("item 2: the model of the bound session, read off the header", () => {
    const header = headerOf(
      render(
        sessionOf(
          pedido("continue", 1),
          resposta("seguindo", "glm-5.3-flash", 2),
        ),
      ),
    );
    expect(header).toContain('data-ai-work-model="glm-5.3-flash"');
    expect(header).toContain('data-ai-work-model-name="glm-5.3-flash"');
    expect(text(header)).toContain("glm-5.3-flash");
  });

  it("item 3: the last request worked, the newest one, with how it stands", () => {
    const header = headerOf(
      render(
        sessionOf(
          pedido("conserta a aba", 1),
          resposta("pronto", "glm-5.3-flash", 2),
          pedido("retrabalha o cabeçalho do painel", 3),
        ),
      ),
    );
    expect(header).toContain(
      'data-ai-work-last-request="retrabalha o cabeçalho do painel"',
    );
    expect(header).toContain('data-ai-work-last-request-status="running"');
    expect(text(header)).toContain(
      "Última requisição: retrabalha o cabeçalho do painel em andamento",
    );
    // The first request stays where it was, as the session's description.
    expect(text(header)).toContain("conserta a aba");
  });

  it("the three on one header, in the owner's order: the tab, then the model and the request", () => {
    const words = text(
      headerOf(
        render(
          sessionOf(
            pedido("continue", 1),
            resposta("seguindo", "glm-5.3-flash", 2),
            pedido("retrabalha o cabeçalho", 3),
          ),
        ),
      ),
    );
    const tab = words.indexOf(TAB);
    const model = words.indexOf("glm-5.3-flash");
    const ask = words.indexOf("retrabalha o cabeçalho");
    expect(tab).toBeGreaterThan(-1);
    expect(model).toBeGreaterThan(tab);
    expect(ask).toBeGreaterThan(model);
  });

  it("an API error at the end of the session does not turn the model into a placeholder", () => {
    const erroDeApi = line({
      type: "assistant",
      isApiErrorMessage: true,
      timestamp: ts(4),
      message: {
        role: "assistant",
        model: "<synthetic>",
        stop_reason: "stop_sequence",
        content: [{ type: "text", text: "API Error: credit balance too low" }],
      },
    });
    const header = headerOf(
      render(
        sessionOf(
          pedido("continue", 1),
          resposta("seguindo", "glm-5.3-flash", 2),
          pedido("faz B", 3),
          erroDeApi,
        ),
      ),
    );
    expect(text(header)).toContain("glm-5.3-flash");
    expect(header).not.toContain("synthetic");
    expect(header).toContain('data-ai-work-last-request-status="error"');
    expect(text(header)).toContain("faz B falhou");
  });

  it("without a session bound to the tab, the header keeps the tab's name and says so", () => {
    state.pick = { session: null, why: "none" };
    try {
      const header = headerOf(render(NO_SESSION));
      expect(header).toContain(`data-ai-work-tab-name="${TAB}"`);
      expect(text(header)).toContain("sem sessão");
      expect(header).not.toContain("data-ai-work-facts");
    } finally {
      state.pick = { session: SESSION, why: "amarrada" };
    }
  });

  it("a session still being read says nothing yet about model or request", () => {
    const header = headerOf(
      render({
        ...NO_SESSION,
        phase: "loading",
        sessionId: SESSION,
      }),
    );
    expect(header).toContain(`data-ai-work-tab-name="${TAB}"`);
    expect(header).not.toContain("data-ai-work-facts");
    expect(header).not.toContain("data-ai-work-model-name");
  });

  it("a tab with no name of its own is still named as a tab", () => {
    const before = state.scope;
    state.scope = { ...before, tabTitle: null } as unknown as TabScope;
    try {
      const header = headerOf(render(sessionOf(pedido("oi", 1))));
      expect(header).toContain('data-ai-work-tab-name=""');
      expect(text(header)).toContain("AI at Work aba ");
      // The request arrived, no line of the model yet: no model is invented.
      expect(header).not.toContain("data-ai-work-model-name");
      expect(header).toContain('data-ai-work-last-request="oi"');
    } finally {
      state.scope = before;
    }
  });
});

/**
 * The owner, 19/12 22:2x, over the 0.8.30: "tem que levar o nome exato da aba
 * que está conectada". The name in the header is the one the tab lists show
 * for that tab (the same function reads both), read off tabs restored the way
 * the app restores them, and never another tab's.
 */
describe("the name of the tab in the header is the one the tab lists show", () => {
  let next = 100;
  const allocId = () => ++next;
  const [comNome, derivada, estranha] = hydrateTabs(
    [
      {
        kind: "terminal",
        tree: { kind: "leaf", cwd: "/home/u/alfa" },
        customTitle: "Servidor Alfa",
        sessao: SESSION,
      },
      { kind: "terminal", tree: { kind: "leaf", cwd: "/home/u/zurique" } },
      {
        kind: "terminal",
        tree: { kind: "leaf", cwd: "/home/u/gama" },
        customTitle: "Projeto Gama",
      },
    ],
    "default",
    allocId,
  ) as [TerminalTab, TerminalTab, TerminalTab];
  const abas: Tab[] = [estranha, derivada, comNome];

  /** The panel over the tab the id says, the way App.tsx names it. */
  function renderDa(id: number, tabs: Tab[] = abas) {
    const before = state.scope;
    state.scope = {
      ...before,
      tabId: id,
      tabTitle: scopeTabName(tabs, id),
    } as unknown as TabScope;
    try {
      return renderToStaticMarkup(
        <AiWorkArea active scope={state.scope} onOpenFile={() => {}} />,
      );
    } finally {
      state.scope = before;
    }
  }

  it("a tab with a name of its own: the header says that name", () => {
    const html = renderDa(comNome.id);
    const header = headerOf(html);
    expect(labelFor(comNome)).toBe("Servidor Alfa");
    expect(header).toContain('data-ai-work-tab-name="Servidor Alfa"');
    expect(text(header)).toContain("AI at Work Servidor Alfa");
    expect(html.match(/data-ai-work-tab-name=/g)).toHaveLength(1);
  });

  it("a tab without one: the header says the name derived from its directory", () => {
    const html = renderDa(derivada.id);
    expect(labelFor(derivada)).toBe("zurique");
    expect(html).toContain('data-ai-work-tab-name="zurique"');
    expect(headerOf(html)).toContain("zurique");
  });

  it("a name the person cleared does not stay in the header", () => {
    // What updateTab does to an empty rename: the name is unset, the title
    // (the restored name) stays. The lists say the directory again.
    const limpa = { ...comNome, customTitle: undefined };
    const html = renderDa(limpa.id, [estranha, derivada, limpa]);
    expect(limpa.title).toBe("Servidor Alfa");
    expect(html).toContain('data-ai-work-tab-name="alfa"');
    expect(html).not.toContain("Servidor Alfa");
  });

  it("the panel never says a stranger tab's name", () => {
    for (const host of [comNome, derivada]) {
      const html = renderDa(host.id);
      expect(html).toContain(`data-ai-work-tab-name="${labelFor(host)}"`);
      for (const outra of abas.filter((t) => t.id !== host.id)) {
        expect(
          html,
          `host ${labelFor(host)}: ${labelFor(outra)}`,
        ).not.toContain(labelFor(outra));
      }
      expect(html.match(/data-ai-work-tab-name=/g)).toHaveLength(1);
    }
  });
});
