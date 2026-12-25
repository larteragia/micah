import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hydrateTabs } from "@/modules/spaces/lib/serialize";
import { labelFor } from "@/modules/tabs/lib/tabLabel";
import type { Tab, TerminalTab } from "@/modules/tabs/lib/useTabs";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AiWorkArea } from "./AiWorkArea";
import { type JanelaMudanca, type Mudancas, useAtencaoStore } from "./lib/atencao";
import { learnNames } from "./lib/agentNames";
import { useRequestGatesStore } from "./lib/requestGates";
import { DECLARAR } from "./lib/declaracao";
import { createFold, pushLine, type WorkItem } from "./lib/fold";
import { paletteFor } from "./lib/palette";
import { scopeTabName } from "./lib/sessionPick";
import type { TabScope } from "./lib/useSessionScope";
import {
  type FeedSnapshot,
  type SubagentInfo,
  type TailChunk,
  type TailReader,
  WorkFeed,
} from "./lib/useWorkFeed";
import type { ExecutorInfo, TaskOutput } from "./lib/workers";

/**
 * AI at Work rendered for real (server render, no DOM) over a session read
 * through the fold, with everything that talks to the host replaced by a
 * fixed answer. The header is read off the HTML the way a person reads it.
 *
 * The target of the header (owner, 20/12 00:06, over the installed 0.8.31;
 * it revokes the order of 19/12 21:2x): "Entao na ordem: AI at Work, Nome da
 * aba exato, A última requisição se aberto ou fechado, Nome do modelo. Tudo em
 * 200px de altura". And over it, at 11:2x of the same day: "Vamos colocar o
 * nome AI at Work de cinza fraquinho regular, e nada escrito do lado disso
 * como está ali. O nome da aba em laranja. mantém a última requisição como
 * está." The target of the box below it (00:10): "sendo feito agora
 * precisa de um tamanho fixo de 300px também mesmo que fique vazio a maior
 * parte do tempo, tem que ter tamanho fixo com barra de rolagem". And what
 * the box must not lose again (00:07): "o Sendo feito agora, nao aparece mais
 * os agentes em execução e o que eles estao fazendo e seus nomes aleatórios".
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
      /** The pty of the tab's pane, when the test gives it one. */
      pty: null as number | null,
      phases: {} as Record<number, string>,
      /** What HeaderFacts last drew: its real buttons, to be clicked. */
      header: null as unknown,
    },
  };
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => undefined),
}));
vi.mock("./HeaderFacts", async (importOriginal) => {
  const real = await importOriginal<typeof import("./HeaderFacts")>();
  return {
    HeaderFacts: (props: Parameters<typeof real.HeaderFacts>[0]) => {
      const tree = real.HeaderFacts(props);
      state.header = tree;
      return tree;
    },
  };
});
vi.mock("@/modules/theme", () => ({
  useTheme: () => ({ resolvedMode: "dark", activeTheme: null }),
}));
vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: (select: (s: Record<string, unknown>) => unknown) =>
    select({ aiWorkTuiMirror: false }),
}));
vi.mock("@/modules/terminal", () => ({
  ptyIdForLeaf: () => state.pty,
  tabAgentStatus: (phases: Record<number, string>) => ({
    state: Object.values(phases).includes("attention") ? "attention" : null,
    agent: null,
  }),
  useAgentActivityStore: (select: (s: { phases: object }) => unknown) =>
    select({ phases: state.phases }),
}));
vi.mock("./lib/cavaloSync", () => ({
  useCavaloMirrorSync: () => ({ ok: null, failures: 0, detail: null }),
}));
vi.mock("./lib/useSessionScope", () => ({
  useSessionScope: () => state,
}));
vi.mock("./lib/useWorkFeed", async (importOriginal) => ({
  // The real feed reads the sessions of the tests; only the hook is replaced.
  ...(await importOriginal<typeof import("./lib/useWorkFeed")>()),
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
    notas: fold.notas,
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
  notas: new Map(),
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
/** One layer of the header, from its opening tag to its close. */
const layerOf = (html: string, layer: string) => {
  const at = html.indexOf(`data-ai-work-layer="${layer}"`);
  if (at === -1) return "";
  const start = html.lastIndexOf("<div", at);
  const end = html.indexOf("</div>", at);
  return html.slice(start, end + "</div>".length);
};
/** The order the layers come in the markup, which is the order top to bottom. */
const layersOf = (html: string) =>
  [...html.matchAll(/data-ai-work-layer="([a-z]+)"/g)].map((m) => m[1]);
/** The box "Em segundo plano", from its opening tag to the box that follows it. */
const agoraOf = (html: string) => {
  const at = html.indexOf('data-ai-work-section="agora"');
  if (at === -1) return "";
  const start = html.lastIndexOf("<section", at);
  const end = html.indexOf("<section", at);
  return html.slice(start, end === -1 ? undefined : end);
};
/** The classes of the element whose opening tag carries `marker`. */
const classesAfter = (markup: string, marker: string) =>
  /class="([^"]*)"/
    .exec(markup.slice(markup.indexOf(marker)))?.[1]
    ?.split(/\s+/) ?? [];
/** The classes of an element's opening tag. */
const classesOf = (tag: string) =>
  /class="([^"]*)"/.exec(tag.slice(0, tag.indexOf(">")))?.[1]?.split(/\s+/) ??
  [];
/** The opening tag of the body of a zone, the part of the box that scrolls. */
const zoneBodyOf = (html: string, zone: string) => {
  const at = html.indexOf(`data-ai-work-zone="${zone}"`);
  if (at === -1) return "";
  const start = html.lastIndexOf("<div", at);
  return html.slice(start, html.indexOf(">", at) + 1);
};
const feitoOf = (html: string) => {
  const at = html.indexOf('data-ai-work-zone="done"');
  return at === -1 ? "" : html.slice(html.lastIndexOf("<div", at));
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
    // Every fact of the header is a button (briefing of 23/12: "Todos os
    // ítens clicáveis"): the model, the tab, the request, the percent, the
    // estimate, and the gates' own.
    const botoes = [...header.matchAll(/<button[^>]*>/g)].map((m) => m[0]);
    for (const marca of [
      "data-ai-work-model-name",
      "data-ai-work-tab-name",
      "data-ai-work-estimate",
      "Ver o progresso da requisição",
    ])
      expect(botoes.filter((b) => b.includes(marca))).toHaveLength(1);
    expect(header).toMatch(/data-ai-work-layer="request"[^>]*><button/);
    expect(header).not.toContain("data-ai-work-desc");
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
      "Última requisição: em andamento retrabalha o cabeçalho do painel",
    );
    // The first request is no longer said in the header: the description of
    // the session was what stood beside the title, and the owner asked for
    // nothing there (20/12 11:2x).
    expect(text(header)).not.toContain("conserta a aba");
  });

  it("the five layers on one header, in the owner's order: title (with the model), tab, request, bar, estimate", () => {
    const html = render(
      sessionOf(
        pedido("continue", 1),
        resposta("seguindo", "glm-5.3-flash", 2),
        pedido("retrabalha o cabeçalho", 3),
      ),
    );
    const header = headerOf(html);
    // Read as a person reads, top to bottom. The model's name moved up to the
    // title's line, at its opposite side (owner, 22/12), and the estimate
    // took its old place on the last line.
    expect(layersOf(header)).toEqual([
      "title",
      "tab",
      "request",
      "progress",
      "estimate",
    ]);
    const words = text(header);
    const title = words.indexOf("AI at Work");
    const model = words.indexOf("glm-5.3-flash");
    const tab = words.indexOf(TAB);
    const ask = words.indexOf("retrabalha o cabeçalho");
    for (const at of [title, tab, ask, model]) expect(at).toBeGreaterThan(-1);
    // The model is the title's opposite side: read after the title, before
    // everything else.
    expect(model).toBeGreaterThan(title);
    expect(tab).toBeGreaterThan(model);
    expect(ask).toBeGreaterThan(tab);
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
    expect(text(header)).toContain("Última requisição: falhou faz B");
  });

  it("without a session bound to the tab, the header keeps the tab's name and says nothing else", () => {
    state.pick = { session: null, why: "none" };
    try {
      const header = headerOf(render(NO_SESSION));
      expect(header).toContain(`data-ai-work-tab-name="${TAB}"`);
      expect(text(header)).toBe(`AI at Work ${TAB}`);
      expect(header).not.toContain("data-ai-work-facts");
      expect(header).not.toContain("sem sessão");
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
      const html = render(sessionOf(pedido("oi", 1)));
      const header = headerOf(html);
      expect(header).toContain('data-ai-work-tab-name=""');
      expect(text(layerOf(html, "tab"))).toBe("aba");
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
    expect(text(layerOf(html, "tab"))).toBe("Servidor Alfa");
    expect(html.match(/data-ai-work-tab-name=/g)).toHaveLength(1);
  });

  it("a tab without one: the header says the name derived from its directory", () => {
    const html = renderDa(derivada.id);
    expect(labelFor(derivada)).toBe("zurique");
    expect(html).toContain('data-ai-work-tab-name="zurique"');
    expect(text(layerOf(html, "tab"))).toBe("zurique");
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

/**
 * The header the owner ordered on 20/12 at 00:06: a space of 200 px, the tab's
 * name with a field of his last request right below it, and the model only
 * below that. Four layers, read top to bottom.
 */
describe("the header: a block of 200 px, one layer per line, in the owner's order", () => {
  const html = render(
    sessionOf(
      pedido("continue", 1),
      resposta("seguindo", "glm-5.3-flash", 2),
      pedido("retrabalha o cabeçalho do painel", 3),
    ),
  );

  it("is 200 px tall, fixed: no maximum, no minimum, and never shorter of what it has to say", () => {
    for (const out of [html, render(NO_SESSION)]) {
      const header = headerOf(out);
      expect(header).toContain('data-ai-work-header=""');
      const classes = classesOf(header);
      expect(classes).toContain("h-[200px]");
      // A column: the layers stack, the title on top.
      expect(classes).toContain("flex-col");
      expect(classes).toContain("shrink-0");
      expect(classes.join(" ")).not.toMatch(/max-h-|min-h-|flex-col-reverse/);
      expect(layersOf(header)).toEqual([
        "title",
        "tab",
        "request",
        "progress",
        "estimate",
      ]);
    }
  });

  it("layer 1: the title, in a weak gray and a regular weight, with the model's name at its opposite side (owner, 22/12)", () => {
    const dark = paletteFor(null, "dark");
    for (const out of [html, render(NO_SESSION)]) {
      const title = layerOf(out, "title");
      expect(title).toContain("<h1");
      // The title reads first, in the weak gray and the regular weight.
      expect(text(title)).toContain("AI at Work");
      expect(title.match(/<h1/g)).toHaveLength(1);
      const titleClasses = classesAfter(title, "<h1");
      expect(titleClasses).toContain("font-normal");
      expect(titleClasses).toContain(dark.titleSoft);
      expect(dark.titleSoft).toBe("text-muted-foreground");
      expect(titleClasses).toContain("text-[13px]");
      expect(titleClasses).not.toContain("font-semibold");
      expect(titleClasses).not.toContain("text-foreground");
      // Nothing written beside the title except the model's name: not the
      // session's description, not the call for attention, not another layer.
      expect(title).not.toContain("data-ai-work-desc");
      expect(title).not.toContain("data-ai-work-last-action");
      expect(title).not.toContain("data-ai-work-attention");
      expect(title).not.toContain("data-ai-work-tab-name");
      expect(title).not.toContain("Última requisição");
      // The one button of the line is the model's name.
      expect(title.match(/<button/g)?.length ?? 0).toBe(
        out === html ? 1 : 0,
      );
      expect(title).not.toContain("<input");
    }
    // The model: the title's opposite side, near the right edge (owner,
    // 22/12). No session, no name: nothing is invented.
    expect(layerOf(html, "title")).toContain(
      'data-ai-work-model-name="glm-5.3-flash"',
    );
    expect(text(layerOf(html, "title"))).toContain("glm-5.3-flash");
    expect(layerOf(render(NO_SESSION), "title")).not.toContain(
      "data-ai-work-model-name",
    );
    // At the right end: the name gives way, the title keeps its place.
    const nameClasses = classesAfter(
      layerOf(html, "title"),
      "data-ai-work-model-name=",
    );
    expect(nameClasses).toEqual(
      expect.arrayContaining([
        "ml-auto",
        "truncate",
        "rounded-full",
        "font-mono",
      ]),
    );
    expect(nameClasses.join(" ")).toContain(paletteFor(null, "dark").pill);
  });

  it("layer 2: the exact name of the tab, alone on its line, with the whole line to itself", () => {
    const tab = layerOf(html, "tab");
    expect(tab).toContain(`data-ai-work-tab-name="${TAB}"`);
    // Nothing else on the line reads as part of the name: not the session's
    // description, not a model, not a request.
    expect(text(tab)).toBe(TAB);
    expect(tab).not.toContain("data-ai-work-desc");
    expect(tab).not.toMatch(/max-w-\[30%\]/);
    expect(tab).toContain("truncate");
  });

  it("the orange of the name is the step that passes on the header's surface: 800 in the light themes, the dark steps in the dark ones", () => {
    // Measured on the recessed surface (E1): the 700 step gives 3.8 to 4.4:1
    // as text in the light themes.
    expect(paletteFor(null, "light").accent.text).toBe("text-orange-800");
    expect(paletteFor(null, "dark").accent.text).toBe("text-orange-400");
  });

  it("layer 2: the name of the tab is orange, the orange of the palette (owner, 20/12 11:2x)", () => {
    for (const [mode, palette] of [
      ["dark", paletteFor(null, "dark")],
      ["light", paletteFor(null, "light")],
    ] as const) {
      expect(palette.accent.text, mode).toMatch(/^text-orange-\d+$/);
      // The orange bar of the estimate is gone (owner, 22/12): the accent is
      // the name's alone.
      expect(
        (palette as unknown as { accent: { bar?: string } }).accent.bar,
      ).toBeUndefined();
    }
    const dark = paletteFor(null, "dark");
    const nameClasses = classesAfter(
      layerOf(html, "tab"),
      "data-ai-work-tab-name=",
    );
    expect(nameClasses).toContain(dark.accent.text);
    expect(nameClasses).not.toContain("text-foreground");
    // The same weight and size as before: the order changed the color only.
    expect(nameClasses).toContain("font-medium");
    expect(nameClasses).toContain("text-[13px]");
    expect(nameClasses).toContain("truncate");
    // Without a session the name is orange too: it is the tab's, not the session's.
    expect(
      classesAfter(
        layerOf(render(NO_SESSION), "tab"),
        "data-ai-work-tab-name=",
      ),
    ).toContain(dark.accent.text);
  });

  it("layer 3: the last request, right below the name of the tab", () => {
    const tab = layerOf(html, "tab");
    const request = layerOf(html, "request");
    expect(html.indexOf(tab)).toBeLessThan(html.indexOf(request));
    expect(request).toContain(
      'data-ai-work-last-request="retrabalha o cabeçalho do painel"',
    );
    expect(request).toContain('data-ai-work-last-request-status="running"');
    expect(text(request)).toBe(
      "Última requisição: em andamento retrabalha o cabeçalho do painel",
    );
    // The request has room for two lines; the screen cuts, the data does not.
    expect(classesOf(request)).toContain("h-[50px]");
    expect(request).toContain("line-clamp-2");
  });

  it("layer 5: the estimate of how long the request still has, where the model's name used to be", () => {
    // Owner, 22/12: the model went up to the title's line; the estimate took
    // its place. Here the request just opened (counting from now): nothing
    // written yet, the layer is there and empty.
    const request = layerOf(html, "request");
    const estimate = layerOf(html, "estimate");
    expect(html.indexOf(request)).toBeLessThan(html.indexOf(estimate));
    expect(estimate).not.toContain("data-ai-work-model-name");
  });

  it("a closed request stays on its layer with its state; an open one with its own", () => {
    // A reply alone names the first gate it waits for (owner, 22/12: the 100
    // is the whole delivery's): the answer reads as answered, not as done.
    const closed = headerOf(
      render(
        sessionOf(pedido("conserta a aba", 1), resposta("pronto", "m1", 2)),
      ),
    );
    expect(text(layerOf(closed, "request"))).toBe(
      "Última requisição: respondido · falta validar conserta a aba",
    );
    const open = headerOf(render(sessionOf(pedido("conserta a aba", 1))));
    expect(text(layerOf(open, "request"))).toBe(
      "Última requisição: em andamento conserta a aba",
    );
  });

  it("a request that arrives wrapped (pasted text) is titled by the request, not by the wrapper", () => {
    // Measured 20/12 on a real session: the first line of the request is the
    // wrapper `<pasted_content id="...">`, and the request is the next one.
    const header = headerOf(
      render(
        sessionOf(
          pedido(
            '<pasted_content id="9a">\nconserta a barra de rolagem\n</pasted_content>',
            1,
          ),
        ),
      ),
    );
    expect(header).toContain(
      'data-ai-work-last-request="conserta a barra de rolagem"',
    );
    expect(text(layerOf(header, "request"))).toBe(
      "Última requisição: em andamento conserta a barra de rolagem",
    );
  });

  it("the agent asking for attention is said at the right of the estimate's line: never beside the title, never next to the tab's name", () => {
    state.pty = 5;
    state.phases = { 5: "attention" };
    try {
      const out = render(sessionOf(pedido("continue", 1)));
      const title = layerOf(out, "title");
      const tab = layerOf(out, "tab");
      const estimate = layerOf(out, "estimate");
      // The order of 20/12 11:2x took the call off the title's line; 22/12
      // renamed the line it lives on (the model's became the estimate's).
      // The panel keeps saying it, on that last line.
      expect(text(title)).toContain("AI at Work");
      expect(text(tab)).toBe(TAB);
      expect(estimate).toContain('data-ai-work-attention="1"');
      expect(text(estimate)).toContain("Precisa de você");
      expect(out.match(/data-ai-work-attention=/g)).toHaveLength(1);
      // At the right end: the call keeps its whole width, the estimate gives way.
      const call = /class="([^"]*)"[^>]*>/
        .exec(
          estimate.slice(estimate.indexOf('data-ai-work-attention="1"')),
        )?.[1]
        ?.split(/\s+/);
      expect(call).toEqual(expect.arrayContaining(["ml-auto", "shrink-0"]));
      expect(layersOf(headerOf(out))).toEqual([
        "title",
        "tab",
        "request",
        "progress",
        "estimate",
      ]);
    } finally {
      state.pty = null;
      state.phases = {};
    }
  });

  it("the Cavalo's tab says so under its name, and the five layers keep their order", () => {
    const before = state.scope;
    state.scope = { ...before, tabTitle: "Cavalo TUI" } as unknown as TabScope;
    state.pick = { session: SESSION, why: "tui-recente" };
    try {
      const out = render(sessionOf(pedido("continue", 1)));
      const tab = layerOf(out, "tab");
      expect(tab).toContain('data-ai-work-tab-name="Cavalo TUI"');
      expect(tab).toContain('data-ai-work-cavalo-tui="1"');
      expect(text(tab)).toMatch(/^Cavalo TUI Sessão do Cavalo na outra máquina/);
      expect(layersOf(headerOf(out))).toEqual([
        "title",
        "tab",
        "request",
        "progress",
        "estimate",
      ]);
    } finally {
      state.scope = before;
      state.pick = { session: SESSION, why: "amarrada" };
    }
  });
});

/**
 * The box the owner ordered on 20/12 at 00:10: "tamanho fixo de 300px também
 * mesmo que fique vazio a maior parte do tempo, tem que ter tamanho fixo com
 * barra de rolagem". A class string is all a server render can show; the
 * measured height, empty and full, is the proof's (Playwright).
 */
describe('"Em segundo plano": 200 px, empty or full, scrolling inside, never collapsing', () => {
  const expectsTheBox = (html: string) => {
    const box = agoraOf(html);
    expect(box).not.toBe("");
    expect(box).toContain('data-ai-work-section="agora"');
    expect(box).toContain("Em segundo plano");
    const classes = classesOf(box);
    // Fixed: one height, never a maximum that follows the content, and never
    // squeezed by the rest of the panel.
    expect(classes).toContain("h-[200px]");
    expect(classes).toContain("shrink-0");
    expect(classes.join(" ")).not.toMatch(/max-h-|min-h-\[/);
    // The body is what scrolls: inside the box, on its own.
    const body = zoneBodyOf(box, "now");
    expect(body).not.toBe("");
    const bodyClasses = classesOf(body);
    expect(bodyClasses).toEqual(
      expect.arrayContaining(["min-h-0", "flex-1", "overflow-y-auto"]),
    );
    // This box does not fold: the owner fixed its size.
    expect(box).not.toContain("data-ai-work-collapsed");
    expect(box).not.toContain("Recolher Em segundo plano");
    expect(box).not.toContain("Abrir Em segundo plano");
    return box;
  };

  it("empty, with no session bound to the tab: the box is there all the same", () => {
    state.pick = { session: null, why: "none" };
    try {
      const box = expectsTheBox(render(NO_SESSION));
      expect(box).toContain("data-ai-work-now-empty");
      expect(text(box)).toContain("Nada em andamento");
      expect(box).not.toContain("data-ai-work-stage=");
    } finally {
      state.pick = { session: SESSION, why: "amarrada" };
    }
  });

  it("empty, with a session at rest: the same 200 px, and it says nothing is being done", () => {
    const box = expectsTheBox(
      render(sessionOf(pedido("continue", 1), resposta("ok", "m", 2))),
    );
    expect(box).toContain("data-ai-work-now-empty");
    expect(text(box)).toContain("Nada em andamento");
  });

  it("full: a call being waited for is in the box, under the same 200 px", () => {
    const html = render(
      sessionOf(
        pedido("roda a suíte", 1),
        line({
          type: "assistant",
          timestamp: ts(2),
          message: {
            role: "assistant",
            model: "glm-5.3-flash",
            stop_reason: "tool_use",
            content: [
              {
                type: "tool_use",
                id: "t1",
                name: "Bash",
                input: { command: "pnpm test", description: "Rodar a suíte" },
              },
            ],
          },
        }),
      ),
    );
    const box = expectsTheBox(html);
    expect(box).not.toContain("data-ai-work-now-empty");
    expect(box).toContain('data-ai-work-item="Bash"');
    expect(box).toContain('data-ai-work-status="running"');
    expect(text(box)).toContain("Rodou Rodar a suíte");
    expect(html).toContain('data-ai-work-zone="done"');
  });

  it("Requisições and Modificações are fixed too, with a session or without one; only Feito folds", () => {
    const cheio = render(
      sessionOf(pedido("continue", 1), resposta("ok", "m", 2)),
    );
    state.pick = { session: null, why: "none" };
    let vazio = "";
    try {
      vazio = render(NO_SESSION);
    } finally {
      state.pick = { session: SESSION, why: "amarrada" };
    }
    for (const html of [cheio, vazio]) {
      for (const name of ["requisicoes", "agora", "modificacoes"]) {
        const tag =
          html.match(
            new RegExp(`<section[^>]*data-ai-work-section="${name}"[^>]*>`),
          )?.[0] ?? "";
        expect(classesOf(tag), name).toEqual(
          expect.arrayContaining(["h-[200px]", "shrink-0"]),
        );
      }
      expect(html).toContain("Nenhuma modificação ainda.");
      expect(html).not.toContain("Recolher Requisições");
      expect(html).not.toContain("Recolher Modificações");
    }
    expect(cheio).toContain('aria-label="Recolher Feito"');
  });
});

// ---------------------------------------------------------------------------
// The agents in execution, back in the box (owner, 20/12 00:07)
// ---------------------------------------------------------------------------

const AG_WORK = "agent-0111111111111111a";
const AG_WAIT = "agent-0222222222222222b";
const AG_DONE = "agent-0333333333333333c";
const BG_TASK = "b1a2b3c4d";

/** What the live system says: the AI sessions a tool launched, and what each task printed. */
type Live = {
  executors: ExecutorInfo[];
  outputs: Map<string, TaskOutput | null>;
};

/** Stands in for the Rust reader over transcripts in memory: the feed's contract, whole files. */
function readerOf(
  files: Map<string, string>,
  listed: SubagentInfo[],
  live?: Live,
): TailReader {
  const textOf = (sessionId: string, agent: string | null) =>
    files.get(`${sessionId}/${agent ?? "main"}`) ?? null;
  return {
    tail: async (sessionId, offset, agent) => {
      const text = textOf(sessionId, agent);
      if (text === null)
        return {
          found: false,
          data: "",
          next_offset: 0,
          has_more: false,
          clipped: false,
          total: 0,
        };
      const start = offset === null ? 0 : offset <= text.length ? offset : 0;
      const data = text.slice(start);
      return {
        found: true,
        data,
        next_offset: text.length,
        has_more: false,
        clipped: false,
        total: text.length,
      } satisfies TailChunk;
    },
    subagents: async () => listed,
    ...(live
      ? {
          executors: async () => live.executors,
          taskOutput: async (_sessionId, path) =>
            live.outputs.get(path) ?? null,
        }
      : {}),
  };
}

/**
 * A session read by the real feed, the clock held `minutes` past the present
 * (its lines are in the past). `live` is what the live system says, and may
 * be changed by `between` half way, the way a machine changes.
 */
async function readSession(
  files: Map<string, string>,
  listed: SubagentInfo[],
  minutes = 0,
  live?: Live,
  between?: (live: Live) => void,
): Promise<FeedSnapshot> {
  let now = Date.now() + minutes * 60_000;
  const feed = new WorkFeed(readerOf(files, listed, live), () => now);
  feed.start(SESSION);
  for (let i = 0; i < 8; i++) {
    now += 5000;
    await feed.tick();
    if (i === 3 && live && between) between(live);
  }
  return feed.getSnapshot();
}

/**
 * Three sub-agents, in the shapes measured on 20/12: one working (a call it
 * waits for), one that ended its turn with a command of its own still out in
 * the background (the harness keeps it to wake it), and one that ended with
 * nothing out. The main session launched the three in the background.
 */
function threeAgents(waitTail = "") {
  const ago = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000).toISOString();
  const call = (id: string, name: string, input: unknown, at: string) =>
    line({
      type: "assistant",
      timestamp: at,
      message: {
        role: "assistant",
        model: "glm-5.3-flash",
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id, name, input }],
      },
    });
  const result = (
    id: string,
    content: unknown,
    toolUseResult?: unknown,
    at = ago(25),
  ) =>
    line({
      type: "user",
      timestamp: at,
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: id, content }],
      },
      ...(toolUseResult === undefined ? {} : { toolUseResult }),
    });
  const says = (text: string, stop: string, at: string) =>
    line({
      type: "assistant",
      timestamp: at,
      message: {
        role: "assistant",
        model: "glm-5.3-flash",
        stop_reason: stop,
        content: [{ type: "text", text }],
      },
    });
  const launch = (id: string, description: string, agent: string, at: string) =>
    `${call(id, "Agent", { description, prompt: description, run_in_background: true }, at)}${result(
      id,
      "lançado",
      { agentId: agent, status: "async_launched" },
      at,
    )}`;
  const main = `${pedido("faz as três tarefas", 1).replace(ts(1), ago(29))}${launch(
    "a1",
    "Tarefa um",
    AG_WORK,
    ago(28),
  )}${launch("a2", "Tarefa dois", AG_WAIT, ago(27))}${launch("a3", "Tarefa três", AG_DONE, ago(26))}`;
  const working = `${line({
    type: "user",
    timestamp: ago(28),
    message: { role: "user", content: "Tarefa um" },
  })}${call("w1", "Read", { file_path: "/r/plano.md" }, ago(24))}`;
  const waiting = `${line({
    type: "user",
    timestamp: ago(27),
    message: { role: "user", content: "Tarefa dois" },
  })}${call("v1", "Bash", { command: "vigia", description: "Vigiar o render", run_in_background: true }, ago(23))}${result(
    "v1",
    `Command running in background with ID: ${BG_TASK}`,
    { backgroundTaskId: BG_TASK },
    ago(23),
  )}${says("O vigia me acorda.", "end_turn", ago(20))}${waitTail}`;
  const over = `${line({
    type: "user",
    timestamp: ago(26),
    message: { role: "user", content: "Tarefa três" },
  })}${call("d1", "Read", { file_path: "/r/nota.md" }, ago(25))}${result("d1", "ok", {}, ago(25))}${says("Feito.", "end_turn", ago(25))}`;
  const files = new Map<string, string>([
    [`${SESSION}/main`, main],
    [`${SESSION}/${AG_WORK}`, working],
    [`${SESSION}/${AG_WAIT}`, waiting],
    [`${SESSION}/${AG_DONE}`, over],
  ]);
  const listed = [AG_WORK, AG_WAIT, AG_DONE].map((agent, i) => ({
    agent_id: agent,
    size_bytes: files.get(`${SESSION}/${agent}`)?.length ?? 0,
    mtime_ms: 0,
    tool_use_id: `a${i + 1}`,
    // The harness closed only the agent that ended with nothing out.
    finished: agent === AG_DONE ? true : null,
    meta_mtime_ms: null,
  }));
  return { files, listed };
}

/** The harness waking the sub-agent: its background command is over (a meta line, after the preamble). */
const WOKEN = line({
  type: "user",
  isMeta: true,
  timestamp: new Date(Date.now() - 19 * 60_000).toISOString(),
  message: {
    role: "user",
    content: `[SYSTEM NOTIFICATION - NOT USER INPUT]\nThis is an automated background-task event, NOT a message from the user.\n\n<task-notification>\n<task-id>${BG_TASK}</task-id>\n<status>completed</status>\n<summary>Background command "Vigiar o render" completed (exit code 0)</summary>\n</task-notification>`,
  },
});

/** The names the app would answer: one of its own for each card. */
function named(stages: readonly { agent: string }[]): Map<string, string> {
  const names = new Map(stages.map((s, i) => [s.agent, `Nome${i}`]));
  learnNames(Object.fromEntries(names));
  return names;
}

describe("the agents in execution are in 'Em segundo plano', each under its name and with what it is doing", () => {
  it("one working and one waiting are in the box; the one that ended with nothing out is not", async () => {
    const { files, listed } = threeAgents();
    const snapshot = await readSession(files, listed, 0);
    const names = named(snapshot.stages);
    const html = render(snapshot);
    const agora = agoraOf(html);
    const feito = feitoOf(html);
    // What the feed derived: two running, one of them waiting; one done.
    expect(
      snapshot.stages.map((s) => [s.agent, s.status, s.waiting ?? false]),
    ).toEqual(
      expect.arrayContaining([
        [AG_WORK, "running", false],
        [AG_WAIT, "running", true],
        [AG_DONE, "done", false],
      ]),
    );
    // The box: the two that are in execution, and the command one of them left out.
    expect(agora.match(/data-ai-work-stage=/g)).toHaveLength(3);
    expect(agora).toContain(`data-ai-work-stage="task-${BG_TASK}"`);
    expect(agora).toContain(`data-ai-work-owner="${names.get(AG_WAIT)}"`);
    expect(agora).toContain(`data-ai-work-stage="${AG_WORK}"`);
    expect(agora).toContain(`data-ai-work-stage="${AG_WAIT}"`);
    expect(agora).not.toContain(`data-ai-work-stage="${AG_DONE}"`);
    expect(feito).toContain(`data-ai-work-stage="${AG_DONE}"`);
    expect(feito).not.toContain(`data-ai-work-stage="${AG_WAIT}"`);
    // The drawn name of the roster, the same the panel draws for each.
    for (const agent of [AG_WORK, AG_WAIT]) {
      const name = names.get(agent) ?? "";
      expect(agora).toContain(`data-ai-work-agent-name="${name}"`);
    }
    expect(text(agora)).toContain(names.get(AG_WAIT) ?? "@");
    // What each is doing, and how it stands.
    expect(agora).toContain('data-ai-work-stage-doing="Leu plano.md"');
    // The one that waits shows the command it waits for.
    expect(agora).toContain('data-ai-work-stage-doing="Rodou Vigiar o render"');
    expect(agora).toMatch(
      new RegExp(
        `data-ai-work-stage="${AG_WORK}"[\\s\\S]*?data-ai-work-stage-state="em andamento"`,
      ),
    );
    expect(agora).toMatch(
      new RegExp(
        `data-ai-work-stage="${AG_WAIT}"[^>]*data-ai-work-stage-waiting="1"`,
      ),
    );
    expect(agora).toMatch(
      new RegExp(
        `data-ai-work-stage="${AG_WAIT}"[\\s\\S]*?data-ai-work-stage-state="em segundo plano"`,
      ),
    );
    expect(text(agora)).toMatch(/aguardando há \d+ min/);
    // Both cards open the side view, as every card does.
    expect(agora.match(/<button/g)).toHaveLength(3);
  });

  it("the harness waking the waiting one ends the wait: it leaves the box once its turn is over", async () => {
    // After the wake the agent ended its turn again with nothing out.
    const { files, listed } = threeAgents(
      `${WOKEN}${line({
        type: "assistant",
        timestamp: new Date(Date.now() - 18 * 60_000).toISOString(),
        message: {
          role: "assistant",
          model: "glm-5.3-flash",
          stop_reason: "end_turn",
          content: [{ type: "text", text: "Entregue." }],
        },
      })}`,
    );
    const snapshot = await readSession(files, listed, 0);
    const html = render(snapshot);
    const agora = agoraOf(html);
    expect(snapshot.stages.find((s) => s.agent === AG_WAIT)).toMatchObject({
      status: "done",
    });
    expect(agora).toContain(`data-ai-work-stage="${AG_WORK}"`);
    expect(agora).not.toContain(`data-ai-work-stage="${AG_WAIT}"`);
    expect(feitoOf(html)).toContain(`data-ai-work-stage="${AG_WAIT}"`);
  });

  it("an hour of silence with nothing to prove it alive keeps it in the box, saying so", async () => {
    const { files, listed } = threeAgents();
    // The waiting one's last line is 20 minutes old: 65 minutes of silence to
    // the feed, 20 to the clock of the screen, which is the real one.
    const snapshot = await readSession(files, listed, 45);
    const html = render(snapshot);
    expect(snapshot.stages.find((s) => s.agent === AG_WAIT)).toMatchObject({
      status: "stale",
      unproved: true,
    });
    const agora = agoraOf(html);
    expect(agora).toContain(`data-ai-work-stage="${AG_WAIT}"`);
    expect(text(agora)).toMatch(
      /Agent\(Tarefa dois\) sem como confirmar[\s\S]*calado há 20 min/,
    );
  });
});

// ---------------------------------------------------------------------------
// The work the SESSION itself left in the background (owner, 20/12 07:2x, over
// the installed 0.8.32: "o Sendo feito agora não aparece mais os agentes em
// execução e o que eles estão fazendo e seus nomes aleatórios"; measured: box
// 0 and "Feito 247" with an executor really working)
// ---------------------------------------------------------------------------

const W_TASK = "bikt9guhh";
const W_OUT = `/tmp/claude-1000/-home-u-projeto/${SESSION}/tasks/${W_TASK}.output`;
const W_SESSION = "5f6e7d8c-9a4b-4c3d-2e1f-0099aabbccdd";
const W_ID = `exec-${W_SESSION}`;
const W_PROMPT =
  "Leia o brief do Card 1 e execute a missão inteira dele, à risca. Os documentos de saída vão para a pasta dele. Zero perguntas.";

/** The real shapes of 20/12: a call moved to the background (placeholder with the task id), and a foreground call that detaches its executor. */
function backgroundWork() {
  const ago = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000).toISOString();
  const call = (id: string, input: unknown, at: string) =>
    line({
      type: "assistant",
      timestamp: at,
      message: {
        role: "assistant",
        model: "glm-5.3-flash",
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id, name: "Bash", input }],
      },
    });
  const answered = (
    id: string,
    content: unknown,
    toolUseResult: unknown,
    at: string,
  ) =>
    line({
      type: "user",
      timestamp: at,
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: id, content }],
      },
      toolUseResult,
    });
  const outputOf = (task: string) =>
    `/tmp/claude-1000/-home-u-projeto/${SESSION}/tasks/${task}.output`;
  const background = (
    id: string,
    description: string,
    command: string,
    at: string,
    task = W_TASK,
  ) =>
    `${call(id, { command, description, run_in_background: true }, at)}${answered(
      id,
      `Command running in background with ID: ${task}. Output is being written to: ${outputOf(task)}`,
      {
        stdout: "",
        stderr: "",
        interrupted: false,
        isImage: false,
        noOutputExpected: false,
        backgroundTaskId: task,
        backgroundOutputPath: outputOf(task),
      },
      at,
    )}`;
  /** The executor's own session: its request, a call it finished, one it is waiting for. */
  const executor = `${line({
    type: "user",
    timestamp: ago(8),
    message: { role: "user", content: W_PROMPT },
  })}${call("e1", { file_path: "/home/u/projeto/plano.md" }, ago(7))}${answered("e1", "ok", {}, ago(7))}${call(
    "e2",
    { command: "git status --short", description: "Ver o estado da árvore" },
    ago(6),
  )}`;
  const files = new Map<string, string>([
    [
      `${SESSION}/main`,
      `${pedido("faça a E01 do projeto", 1).replace(ts(1), ago(20))}${background(
        "w1",
        "Disparar o executor Opus 5.5 para a E01+E02 do Card 1",
        `cd /home/u/projeto && env -i HOME=/home/u /home/u/.local/bin/claude -p --dangerously-skip-permissions "${W_PROMPT}" > exec.log 2>&1`,
        ago(9),
      )}${background(
        "w2",
        "Vigiar a entrega da E01 pelo executor Opus",
        "for i in $(seq 1 60); do ssh oraculo test -s E01.md && echo PRONTO; sleep 60; done",
        ago(9),
      )}${resposta("Comecei: executor disparado e vigia armado.", "glm-5.3-flash", 9).replace(ts(9), ago(9))}`,
    ],
    [`${W_SESSION}/main`, executor],
  ]);
  const live: Live = {
    executors: [
      {
        pid: 3452190,
        started_ms: Date.now() - 9 * 60_000,
        session: W_SESSION,
        config_dir: "/home/u/.claude",
        cwd: "/home/u/projeto",
        launcher: SESSION,
        headless: true,
      },
    ],
    outputs: new Map([
      [
        W_OUT,
        {
          tail: "poll 1: E01=nao\npoll 2: E01=nao\n",
          mtime_ms: Date.now() - 60_000,
        },
      ],
    ]),
  };
  return { files, live, background, ago };
}

describe("every agent in execution is in 'Em segundo plano', the ones in the background included", () => {
  it("an executor and a command still out are each a card: name of the roster, what it was asked, what it is doing", async () => {
    const { files, live } = backgroundWork();
    const snapshot = await readSession(files, [], 0, live);
    const names = named(snapshot.stages);
    const html = render(snapshot);
    const agora = agoraOf(html);
    // The two that are in execution: the executor (which is what the first call's task is) and the watcher.
    expect(
      snapshot.stages.map((s) => [s.agent, s.status, s.worker?.kind]),
    ).toEqual([
      [W_ID, "running", "executor"],
      [`task-${W_TASK}`, "running", "task"],
    ]);
    expect(agora.match(/data-ai-work-stage=/g)).toHaveLength(2);
    for (const id of [W_ID, `task-${W_TASK}`]) {
      expect(agora).toContain(`data-ai-work-stage="${id}"`);
      const name = names.get(id) ?? "@";
      expect(agora).toContain(`data-ai-work-agent-name="${name}"`);
      expect(agora).toMatch(
        new RegExp(
          `data-ai-work-stage="${id}"[\\s\\S]*?data-ai-work-stage-state="em segundo plano"`,
        ),
      );
    }
    expect(text(agora)).toMatch(/há \d+ min/);
    // The executor: what it was asked, and the call its own session waits for now.
    expect(agora).toMatch(
      new RegExp(
        `data-ai-work-stage="${W_ID}"[\\s\\S]*?data-ai-work-stage-title="Disparar o executor Opus 5.5 para a E01\\+E02 do Card 1"`,
      ),
    );
    expect(agora).toMatch(
      new RegExp(
        `data-ai-work-stage="${W_ID}"[\\s\\S]*?data-ai-work-stage-doing="Rodou Ver o estado da árvore"`,
      ),
    );
    expect(agora).toMatch(
      new RegExp(
        `data-ai-work-stage="${W_ID}"[\\s\\S]*?data-ai-work-stage-kind="executor"`,
      ),
    );
    // The watcher: what it was asked, and the last line it printed.
    expect(agora).toMatch(
      new RegExp(
        `data-ai-work-stage="task-${W_TASK}"[\\s\\S]*?data-ai-work-stage-title="Vigiar a entrega da E01 pelo executor Opus"`,
      ),
    );
    expect(agora).toMatch(
      new RegExp(
        `data-ai-work-stage="task-${W_TASK}"[\\s\\S]*?data-ai-work-stage-doing="poll 2: E01=nao"`,
      ),
    );
    // Nothing of them is down in Feito while they run.
    expect(feitoOf(html)).not.toContain("data-ai-work-stage=");
    expect(text(feitoOf(html))).not.toContain("Rodou Disparar o executor");
    expect(snapshot.backgroundAgents).toBe(2);
  });

  it("the newest on top: the executor launched last reads first", async () => {
    const { files, live, ago, background } = backgroundWork();
    // A third one, launched after the other two.
    files.set(
      `${SESSION}/main`,
      `${files.get(`${SESSION}/main`)}${background(
        "w3",
        "Vigiar o término do executor",
        "while pgrep -f oraculo >/dev/null; do sleep 30; done",
        ago(4),
        "bvo7bpbel",
      )}`,
    );
    const snapshot = await readSession(files, [], 0, live);
    const order = [
      ...agoraOf(render(snapshot)).matchAll(
        /data-ai-work-stage-title="([^"]*)"/g,
      ),
    ].map((m) => m[1]);
    expect(order).toEqual([
      "Vigiar o término do executor",
      "Disparar o executor Opus 5.5 para a E01+E02 do Card 1",
      "Vigiar a entrega da E01 pelo executor Opus",
    ]);
  });

  it("over, each leaves the box: the executor when its process ends, the task at the harness's notice", async () => {
    const { files, live, ago } = backgroundWork();
    // Half way, the executor's process ends and the harness announces the watcher.
    files.set(
      `${SESSION}/main`,
      `${files.get(`${SESSION}/main`)}${line({
        type: "user",
        timestamp: ago(1),
        message: {
          role: "user",
          content: `<task-notification>\n<task-id>${W_TASK}</task-id>\n<tool-use-id>w2</tool-use-id>\n<status>completed</status>\n<summary>Background command "Vigiar a entrega da E01 pelo executor Opus" completed (exit code 0)</summary>\n</task-notification>`,
        },
      })}`,
    );
    const snapshot = await readSession(files, [], 0, live, (system) => {
      system.executors = [];
    });
    const html = render(snapshot);
    const agora = agoraOf(html);
    expect(agora).toContain("Nada em andamento");
    // The executor's card went down to Feito, done, with the rows that were read.
    const over = snapshot.stages.find((s) => s.agent === W_ID);
    expect(over).toMatchObject({ status: "done" });
    expect(feitoOf(html)).toContain(`data-ai-work-stage="${W_ID}"`);
    expect(feitoOf(html)).toContain('data-ai-work-stage-status="done"');
    // The task is over: its card is gone and the row is what remains, as before.
    expect(snapshot.stages.some((s) => s.agent === `task-${W_TASK}`)).toBe(
      false,
    );
    expect(text(feitoOf(html))).toContain(
      "Rodou Vigiar a entrega da E01 pelo executor Opus",
    );
    expect(snapshot.backgroundAgents).toBe(0);
  });

  it("the box keeps its 200 px with workers inside, and a worker opens the side view like every card", async () => {
    const { files, live } = backgroundWork();
    const html = render(await readSession(files, [], 0, live));
    const agora = agoraOf(html);
    expect(classesOf(agora.match(/<section[^>]*>/)?.[0] ?? "")).toContain(
      "h-[200px]",
    );
    expect(agora.match(/<button/g)).toHaveLength(2);
  });
});

/**
 * Etapa 2 do card aiwork-048-1: o painel nunca mostra a conversa de outra
 * aba. Um feed que ainda le a sessao anterior sai vazio enquanto o pedido
 * novo nao e concedido, e a aba cuja conversa e de outra aba diz de quem
 * ela e, sem mostrar o id inteiro.
 */
describe("o painel nunca mostra a conversa de outra sessao", () => {
  const OUTRA = "bbbbbbbb-1111-4222-8333-444444444444";

  it("um feed que ainda le a sessao anterior nao mostra nada dela", () => {
    const feedAntigo = {
      ...sessionOf(
        pedido("pedido da sessao antiga", 0),
        resposta("resposta antiga", "modelo-x", 1),
      ),
      sessionId: OUTRA,
    };
    const pickAntes = state.pick;
    state.pick = { session: SESSION, why: "amarrada" };
    try {
      const html = render(feedAntigo);
      expect(html).not.toContain("pedido da sessao antiga");
      expect(html).not.toContain("resposta antiga");
      expect(html).toContain("Lendo a sessão");
    } finally {
      state.pick = pickAntes;
      state.feed = NO_SESSION;
    }
  });

  it("a aba cuja conversa e de outra aba diz de quem ela e", () => {
    const pickAntes = state.pick;
    const scopeAntes = state.scope;
    state.pick = { session: null, why: "de-outra-aba" };
    state.scope = {
      ...scopeAntes,
      tabId: 7,
      cedida: { session: SESSION, dona: "Estacao5" },
    } as unknown as TabScope;
    try {
      const html = render(NO_SESSION);
      expect(html).toContain("Esta conversa é da aba");
      expect(html).toContain("&quot;Estacao5&quot;");
      expect(html).toContain(
        `A conversa ${SESSION.slice(0, 8)} só aparece na aba dona.`,
      );
      expect(html).not.toContain(SESSION);
    } finally {
      state.pick = pickAntes;
      state.scope = scopeAntes;
      state.feed = NO_SESSION;
    }
  });

  it("sem a dona na lista, o aviso some e o painel diz que a aba nao tem sessao", () => {
    const pickAntes = state.pick;
    const scopeAntes = state.scope;
    state.pick = { session: null, why: "none" };
    state.scope = {
      ...scopeAntes,
      tabId: 7,
      cedida: null,
    } as unknown as TabScope;
    try {
      const html = render(NO_SESSION);
      expect(html).toContain("Nenhuma sessão nesta aba.");
      expect(html).not.toContain("Esta conversa é da aba");
    } finally {
      state.pick = pickAntes;
      state.scope = scopeAntes;
      state.feed = NO_SESSION;
    }
  });
});

/**
 * Etapa 2d: a conversa nova ainda não tem transcript (o claude só cria o
 * arquivo no primeiro pedido) e o painel não pode lê-la como perdida. Se um
 * claude vivo responde por ela (prova de processo, liveSessions), o painel
 * diz conversa nova e não mostra botão algum; quando o transcript nasce, a
 * tela normal entra sozinha (o vigia continua procurando — prova própria do
 * feed); o claude que morre sem nunca gravar devolve o aviso.
 */
describe("conversa nova no lugar do aviso de perdida (2d)", () => {
  const feedPerdida: FeedSnapshot = {
    ...NO_SESSION,
    phase: "missing",
    sessionId: SESSION,
  };
  const scopeComViva = (viva: boolean) =>
    ({
      ...state.scope,
      sessaoVivaDe: (session: string | null) =>
        session !== null && viva && session.toLowerCase() === SESSION,
      onRecomecar: () => {},
    }) as unknown as TabScope;

  it("um claude vivo respondendo pela sessão: conversa nova, sem botão", () => {
    const html = render(feedPerdida, { scope: scopeComViva(true) });
    expect(html).toContain("data-ai-work-nova");
    expect(html).toContain("Conversa nova nesta aba.");
    expect(html).toContain("O primeiro pedido aparece aqui.");
    expect(html).not.toContain("não foi encontrada em lugar nenhum");
    expect(html).not.toContain("Começar outra conversa");
    expect(html).not.toContain("Trocar sessão");
    // O cabeçalho segue dizendo a aba, nada de modelo ou pedido inventado.
    expect(headerOf(html)).toContain(`data-ai-work-tab-name="${TAB}"`);
    expect(html).not.toContain("data-ai-work-model-name");
  });

  it("o claude vivo morreu sem nunca gravar: o aviso volta, com o botão", () => {
    const html = render(feedPerdida, { scope: scopeComViva(false) });
    expect(html).toContain("A conversa desta aba não foi encontrada em lugar nenhum.");
    expect(html).toContain("data-ai-work-missing");
    expect(html).not.toContain("data-ai-work-nova");
    expect(html).toContain("Começar outra conversa");
  });

  it("sem a leitura de claude vivo no escopo, o aviso fica como era", () => {
    const html = render(feedPerdida, {
      scope: { ...state.scope } as unknown as TabScope,
    });
    expect(html).toContain("A conversa desta aba não foi encontrada em lugar nenhum.");
    expect(html).not.toContain("data-ai-work-nova");
  });
});

/** The click handler of a gate button in what HeaderFacts drew. */
function gateClick(node: unknown, gate: string): (() => void) | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = gateClick(child, gate);
      if (found) return found;
    }
    return undefined;
  }
  const props = (node as { props?: Record<string, unknown> } | null)?.props;
  if (!props) return undefined;
  if (props["data-ai-work-gate"] === gate) return props.onClick as () => void;
  return gateClick(props.children, gate);
}

describe("status, % e palavra saem da mesma leitura, com as marcas", () => {
  const UUID = "cccccccc-1111-4222-8333-444444444444";
  const feed = () =>
    sessionOf(
      line({
        type: "user",
        uuid: UUID,
        timestamp: ts(1),
        message: { role: "user", content: "fecha os portões" },
      }),
      line({
        type: "assistant",
        timestamp: ts(1),
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "t1",
              name: DECLARAR,
              input: { porcento: 100 },
            },
          ],
        },
      }),
      line({
        type: "user",
        timestamp: ts(1),
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }],
        },
      }),
      resposta("pronto", "glm-5.4", 2),
    );
  /** A server render reads the store's first state: hand it the current one. */
  const paint = () => {
    const first = useRequestGatesStore.getInitialState();
    const before = first.bySession;
    first.bySession = useRequestGatesStore.getState().bySession;
    const header = headerOf(render(feed()));
    first.bySession = before;
    return header;
  };
  const percentOf = (header: string) =>
    Number(/aria-valuenow="(\d+)"/.exec(header)?.[1]);

  it("os botões do cabeçalho marcam a sessão e o pedido, e o cabeçalho inteiro concorda", () => {
    useRequestGatesStore.setState({ bySession: {} });
    let header = paint();
    for (const gate of ["validacao", "entrega"]) {
      const click = gateClick(state.header, gate);
      expect(click).toBeDefined();
      click?.();
      header = paint();
    }
    expect(text(header).match(/falta testar/g)).toHaveLength(2);
    expect(percentOf(header)).toBe(99);

    gateClick(state.header, "teste")?.();
    header = paint();
    expect(useRequestGatesStore.getState().bySession).toEqual({
      [SESSION]: {
        [`u:${UUID}`]: { validacao: true, entrega: true, teste: true },
      },
    });
    expect(header).toContain('data-ai-work-last-request-state="pronta"');
    expect(header).toContain('data-ai-work-estimate="pronta"');
    expect(text(header)).toContain("100%");
    expect(header).not.toContain("falta validar");
    expect(header).not.toContain("data-ai-work-gates");
  });
});

// ---------------------------------------------------------------------------
// Modificações (correção 4b): edições e comandos numa lista só, os selos que
// cabem num painel de 480 px, e o corte de linhas como o de Feito.
// ---------------------------------------------------------------------------

describe("Modificações: correção 4b", () => {
  const BASE = Date.parse(ts(0));
  const chamada = (id: string, name: string, input: object, n: number) =>
    line({
      type: "assistant",
      timestamp: ts(n),
      message: {
        role: "assistant",
        model: "glm-5.3-flash",
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id, name, input }],
      },
    });
  const resultado = (
    id: string,
    content: unknown,
    n: number,
    extra: Record<string, unknown> = {},
  ) =>
    line({
      type: "user",
      timestamp: ts(n),
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: id, content }],
      },
      ...extra,
    });
  const janelaDe = (o: Record<string, unknown> = {}) => ({
    id: "b1",
    pasta: "/r",
    de: BASE + 3000,
    ate: BASE + 5000,
    dur: 2000,
    arquivos: [],
    ...o,
  });
  const linhas = (...pares: [string, string, object, number, number][]) =>
    pares.flatMap(([id, name, input, chamou, voltou]) => [
      chamada(id, name, input, chamou),
      resultado(id, "ok", voltou, {
        toolUseResult:
          name === "Edit"
            ? {
                filePath: (input as { file_path: string }).file_path,
                structuredPatch: [{ oldStart: 3, lines: ["+novo", "-velho"] }],
              }
            : { stdout: "" },
      }),
    ]);
  const comMudancas = (janelas: unknown[]) => {
    const payload: Mudancas = {
      v: 1,
      sessoes: { [SESSION]: { janelas: janelas as JanelaMudanca[] } },
    };
    // A server render reads the store's first state: hand it the current one.
    useAtencaoStore.getInitialState().mudancas = payload;
    useAtencaoStore.setState({ mudancas: payload, mudancasCarimbo: "4b" });
  };

  afterEach(() => {
    const first = useAtencaoStore.getInitialState();
    first.mudancas = null;
    useAtencaoStore.setState({ mudancas: null, mudancasCarimbo: null });
  });

  const ordemDosArquivos = (html: string) =>
    [...html.matchAll(/data-ai-work-change-file="([^"]+)"/g)].map(
      (m) => m[1],
    );

  it("U1: edições e comandos são uma lista só pela hora, a mais nova em cima", () => {
    // O comando termina às :05; a edição foi chamada às :06: ela vem primeiro.
    comMudancas([
      janelaDe({
        arquivos: [{ p: "/r/cmd.ts", m: BASE + 4000, a: 1, r: 0 }],
      }),
    ]);
    const html = render(
      sessionOf(
        pedido("muda", 1),
        ...linhas(
          ["b1", "Bash", { command: "sed -i x" }, 2, 5],
          ["e1", "Edit", { file_path: "/r/ed.ts", old_string: "a", new_string: "b" }, 6, 7],
        ),
      ),
    );
    const [ed, cmd] = ordemDosArquivos(html);
    expect(ed).toBe("ed.ts");
    expect(cmd).toBe("cmd.ts");
  });

  it("U9: a caixa desenha o teto de linhas e diz o resto num botão, como o de Feito", () => {
    const pares = Array.from({ length: 505 }, (_, i) => {
      const n = 2 + i * 2;
      return [
        `e${i}`,
        "Edit",
        { file_path: `/r/f${i}.ts`, old_string: "a", new_string: "b" },
        n,
        n + 1,
      ] as [string, string, object, number, number];
    });
    const html = render(sessionOf(...linhas(...pares)));
    expect(
      (html.match(/data-ai-work-change-key=/g) ?? []).length,
    ).toBe(500);
    expect(html).toContain("Mostrar as 5 anteriores");
  });

  it("U7, U11 e U6: o title diz o que os números são, os selos apertam, o agente tem nome", () => {
    // A edição de OUTRA sessão no mesmo arquivo commit.ts marca a dúvida (U4).
    const payload: Mudancas = {
      v: 1,
      sessoes: {
        [SESSION]: {
          janelas: [
            janelaDe({
              // Um agente que nenhum outro teste aprendeu: o nome curto cai.
              agente: "agent-4b11111111111111a",
              corte: true,
              mais: 2,
              arquivos: [
                { p: "/r/sem.ts", m: BASE + 4000, a: 2, r: 1 },
                { p: "/r/novo.ts", m: BASE + 4000, a: 9, n: true },
                { p: "/r/commit.ts", m: BASE + 4000, c: true, a: 2, r: 5, l: 3 },
              ],
            }),
          ],
        },
        "bbbbbbbb-1111-4222-8333-444444444444": {
          edicoes: [{ p: "/r/commit.ts", m: BASE + 4000 }],
        },
      },
    };
    useAtencaoStore.getInitialState().mudancas = payload;
    useAtencaoStore.setState({ mudancas: payload, mudancasCarimbo: "4b" });
    const html = render(
      sessionOf(
        ...linhas(["b1", "Bash", { command: "sed -i x" }, 2, 5]),
      ),
    );
    // U7: só os números sem commit dizem o que são; os do commit não.
    expect(
      (html.match(/total do arquivo desde o último commit/g) ?? []).length,
    ).toBe(1);
    // U11: a linha de novo.ts tem três selos — comando, novo e corte — e se
    // aperta: o texto vai para title e aria-label, só o ícone fica. A linha
    // de sem.ts tem dois: os textos ficam.
    expect(html).toContain('title="comando"');
    expect(html).toContain('aria-label="comando"');
    expect(html).toContain('title="varredura incompleta"');
    expect(html.match(/>comando</g)?.length).toBe(2);
    // A autoria incerta nunca aperta: o texto fica, sem title.
    expect(html).toContain(">autoria incerta<");
    expect(html).not.toContain('title="autoria incerta"');
    // U6: sem nome aprendido, o agente segue na linha, curto.
    expect(html).toContain('data-ai-work-cmd-agent="agent-4b11111111111111a"');
    expect(html).toContain(">4b111111<");
  });

  it("U5: a linha do +N arquivos anuncia o Leitor do comando, com o texto e a hora", () => {
    comMudancas([
      janelaDe({
        arquivos: [{ p: "/r/visto.ts", m: BASE + 4000, a: 1 }],
        mais: 2,
      }),
    ]);
    const html = render(
      sessionOf(
        ...linhas(["b1", "Bash", { command: "sed -i x" }, 2, 5]),
      ),
    );
    expect(html).toContain('data-ai-work-change-file="+2 arquivos"');
    expect(html).toMatch(
      /aria-label="Ler o comando Rodou sed -i x às [^"]+"/,
    );
  });
});

// ---------------------------------------------------------------------------
// Modificações (correção 4c): a linha inteira — nome incluído — é UM botão
// que abre o editor no ponto de hoje (o Leitor fica para o arquivo apagado
// e para o "+N arquivos"); o nome é o span que cede, com reticências, e a
// hora e a "autoria incerta" ficam inteiras.
// ---------------------------------------------------------------------------

describe("Modificações: correção 4c", () => {
  const BASE = Date.parse(ts(0));
  const chamada = (
    id: string,
    name: string,
    input: Record<string, unknown>,
    n: number,
  ) =>
    line({
      type: "assistant",
      timestamp: ts(n),
      message: {
        role: "assistant",
        model: "glm-5.3-flash",
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id, name, input }],
      },
    });
  const resultado = (
    id: string,
    n: number,
    toolUseResult: Record<string, unknown> = {},
  ) =>
    line({
      type: "user",
      timestamp: ts(n),
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: id, content: "ok" }],
      },
      toolUseResult,
    });

  afterEach(() => {
    const first = useAtencaoStore.getInitialState();
    first.mudancas = null;
    useAtencaoStore.setState({ mudancas: null, mudancasCarimbo: null });
  });

  it("X1: a linha inteira é um botão só, com nome e linha no aria e o caminho no title", () => {
    const html = render(
      sessionOf(
        pedido("muda o arquivo", 1),
        chamada("e1", "Edit", { file_path: "/r/ed.ts", old_string: "a", new_string: "b" }, 2),
        resultado("e1", 3, {
          filePath: "/r/ed.ts",
          structuredPatch: [{ oldStart: 3, lines: ["+novo", "-velho"] }],
        }),
      ),
    );
    // Uma linha, um alvo de Tab: cada linha tem exatamente UM botão, e o
    // nome deixou de ter botão próprio que abria o Leitor.
    const porLinha = html.split("data-ai-work-change-key=").slice(1);
    expect(porLinha.length).toBeGreaterThan(0);
    for (const l of porLinha)
      expect(l.slice(0, l.indexOf("</div>")).match(/<button/g)).toHaveLength(1);
    // O botão único diz o que faz: nome e linha no aria-label…
    expect(html).toMatch(/aria-label="Abrir ed\.ts na linha \d+"/);
    // …o caminho inteiro mais o texto de hoje no title (emenda L1: os dois
    // casos, porque o tamanho só se sabe no clique — grande ou binário não
    // procura, abre na linha do dia)…
    expect(html).toMatch(
      /title="L\d+ no dia da edição; procura o lugar de hoje \(grande ou binário abre nesta linha\) — \/r\/ed\.ts"/,
    );
    // …e nada abre o Leitor pelo nome.
    expect(html).not.toContain("no leitor");
  });

  it("X2 (REESCRITO na 4d): no pior caso o nome é o último a ceder, com piso e reticências, e a hora não", () => {
    const nome60 = `arquivo-${"m".repeat(52)}`;
    const payload: Mudancas = {
      v: 1,
      sessoes: {
        [SESSION]: {
          janelas: [
            {
              id: "b1",
              pasta: "/r",
              de: BASE + 3000,
              ate: BASE + 5000,
              dur: 2000,
              arquivos: [
                { p: `/r/${nome60}`, m: BASE + 4000, a: 1234, r: 1234, n: true },
              ],
              corte: true,
              agente: "agent-4c11111111111111a",
            },
          ],
        },
        "cccccccc-1111-4222-8333-444444444444": {
          edicoes: [{ p: `/r/${nome60}`, m: BASE + 4000 }],
        },
      },
    };
    useAtencaoStore.getInitialState().mudancas = payload;
    useAtencaoStore.setState({ mudancas: payload, mudancasCarimbo: "4c" });
    const html = render(
      sessionOf(
        pedido("pior caso do painel estreito", 1),
        chamada("b1", "Bash", { command: "python3 gera.py" }, 2),
        resultado("b1", 5),
      ),
    );
    // O pior caso está na linha: nome de 60 letras, agente, "sem commit
    // +1234 -1234", comando, novo, autoria incerta e varredura incompleta
    // (os três selos apertam para ícone com title, pela U11).
    for (const pedaco of [
      nome60,
      "sem commit",
      "+1234",
      "-1234",
      "autoria incerta",
      'title="varredura incompleta"',
    ])
      expect(html, pedaco).toContain(pedaco);
    // O nome é o ÚLTIMO que cede (4d): o span dele encolhe com reticências e
    // nunca fica com menos de 8 letras…
    const classeDoNome =
      /data-ai-work-change-file="[^"]*" class="([^"]*)"/.exec(html)?.[1] ?? "";
    expect(classeDoNome).toContain("min-w-[8ch]");
    expect(classeDoNome).toContain("truncate");
    expect(classeDoNome).not.toContain("shrink-0");
    // …e a hora segue inteira.
    expect(html).toContain("ml-auto shrink-0");
  });
});

// ---------------------------------------------------------------------------
// Modificações (correção 4e): a ordem de quem cede num painel de 480 px — o
// selo "comando" vira só ícone sempre que há "autoria incerta" ou mais de
// dois selos; o rótulo "sem commit" cede primeiro (peso 10000, sem invólucro:
// ele, +a e -b são filhos diretos do botão — o invólucro com min-w-0 deixava
// os números vazarem por cima dos ícones), depois o agente (peso 100, umas 4
// letras), e o nome do arquivo por último (peso 1), nunca com menos de umas 8
// letras — nome curto é inteiro, sem espaço reservado. A soma dos pesos é
// sempre 1 ou mais: o habilitador de largura zero saiu. O vão voltou a
// gap-1 e o recuo do botão a px-1. Números, L, hora e "autoria incerta"
// nunca encolhem — tudo por pesos de flex-shrink e larguras mínimas do CSS,
// sem medir por JavaScript.
// ---------------------------------------------------------------------------

describe("Modificações: correção 4d", () => {
  const BASE = Date.parse(ts(0));
  const chamada = (
    id: string,
    name: string,
    input: Record<string, unknown>,
    n: number,
  ) =>
    line({
      type: "assistant",
      timestamp: ts(n),
      message: {
        role: "assistant",
        model: "glm-5.3-flash",
        stop_reason: "tool_use",
        content: [{ type: "tool_use", id, name, input }],
      },
    });
  const resultado = (id: string, n: number) =>
    line({
      type: "user",
      timestamp: ts(n),
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: id, content: "ok" }],
      },
      toolUseResult: { stdout: "" },
    });

  afterEach(() => {
    const first = useAtencaoStore.getInitialState();
    first.mudancas = null;
    useAtencaoStore.setState({ mudancas: null, mudancasCarimbo: null });
  });

  const renderCom = (payload: Mudancas) => {
    useAtencaoStore.getInitialState().mudancas = payload;
    useAtencaoStore.setState({ mudancas: payload, mudancasCarimbo: "4d" });
    return render(
      sessionOf(
        pedido("linha apertada do painel de 480", 1),
        chamada("b1", "Bash", { command: "sed -i x" }, 2),
        resultado("b1", 5),
      ),
    );
  };

  it("o selo comando vira só ícone quando a linha tem autoria incerta, mesmo com dois selos", () => {
    // A edição de OUTRA sessão no mesmo arquivo marca a dúvida (U4); a linha
    // fica com dois selos apenas: comando + autoria incerta.
    const payload: Mudancas = {
      v: 1,
      sessoes: {
        [SESSION]: {
          janelas: [
            {
              id: "b1",
              pasta: "/r",
              de: BASE + 3000,
              ate: BASE + 5000,
              dur: 2000,
              arquivos: [{ p: "/r/incerta.ts", m: BASE + 4000, a: 2, r: 1 }],
            },
          ],
        },
        "dddddddd-1111-4222-8333-444444444444": {
          edicoes: [{ p: "/r/incerta.ts", m: BASE + 4000 }],
        },
      },
    };
    const html = renderCom(payload);
    expect(html).toContain('title="comando"');
    expect(html).toContain('aria-label="comando"');
    expect(html).not.toContain(">comando<");
    // A autoria incerta segue com o texto, nunca aperta.
    expect(html).toContain(">autoria incerta<");
    expect(html).not.toContain('title="autoria incerta"');
  });

  it("quem cede: sem commit primeiro, depois o agente (4 letras), o nome por último (8 letras)", () => {
    const nome60 = `arquivo-${"m".repeat(52)}`;
    const payload: Mudancas = {
      v: 1,
      sessoes: {
        [SESSION]: {
          janelas: [
            {
              id: "b1",
              pasta: "/r",
              de: BASE + 3000,
              ate: BASE + 5000,
              dur: 2000,
              arquivos: [
                { p: `/r/${nome60}`, m: BASE + 4000, a: 1234, r: 1234, n: true },
              ],
              corte: true,
              agente: "agent-4d11111111111111a",
            },
          ],
        },
        "eeeeeeee-1111-4222-8333-444444444444": {
          edicoes: [{ p: `/r/${nome60}`, m: BASE + 4000 }],
        },
      },
    };
    const html = renderCom(payload);
    // O peso de flex-shrink: a classe `shrink` sem colchetes vale 1.
    const peso = (classe: string) => {
      const m = /shrink-\[([\d.]+)\]/.exec(classe);
      return m === null ? (/\bshrink\b/.test(classe) ? 1 : 0) : Number(m[1]);
    };
    const classeDoNome =
      /data-ai-work-change-file="[^"]*" class="([^"]*)"/.exec(html)?.[1] ?? "";
    const classeDoAgente =
      /data-ai-work-cmd-agent="[^"]*" class="([^"]*)"/.exec(html)?.[1] ?? "";
    const classeDoSemCommit =
      /class="([^"]*)">sem commit</.exec(html)?.[1] ?? "";
    // O rótulo "sem commit" cede primeiro (peso 10000), o agente cede depois
    // (peso 100) e guarda umas 4 letras, e o nome cede por último (peso 1)
    // com piso de 8 letras: a soma dos pesos é sempre 1 ou mais.
    expect(peso(classeDoSemCommit)).toBeGreaterThan(peso(classeDoAgente));
    expect(peso(classeDoAgente)).toBeGreaterThan(peso(classeDoNome));
    expect(peso(classeDoNome)).toBeGreaterThanOrEqual(1);
    expect(classeDoSemCommit).toContain("min-w-0");
    expect(classeDoAgente).toContain("min-w-[38px]");
    expect(classeDoNome).toContain("min-w-[8ch]");
    // 4e: o invólucro dos números saiu — "sem commit", +1234 e -1234 são
    // filhos diretos do botão (um invólucro com min-w-0 encolhia e os filhos
    // shrink-0 vazavam por cima dos ícones: na foto s9 da 4d só um "2").
    expect(html).not.toContain("flex min-w-0 shrink-[10] gap-1");
    expect(html).toMatch(/>\+1234</);
    expect(html).toMatch(/>-1234</);
    // 4e: e o habilitador de largura zero saiu junto.
    expect(html).not.toContain('aria-hidden="true" class="w-0 shrink"');
    // 4e: o vão entre os itens voltou a gap-1 e o recuo do botão a px-1.
    expect(html).toContain("items-center gap-1 rounded-md px-1");
    // Números, L e hora nunca encolhem.
    expect(html).toContain(
      'class="shrink-0 tabular-nums" data-ai-work-change-line',
    );
    expect(html).toContain("ml-auto shrink-0");
  });
});

describe("Precisa de você com o pty nascido depois do painel (etapa 2e)", () => {
  // O boot da etapa 2b montou o painel antes do pty_open: a lista de ptys da
  // aba era julgada uma vez sobre as folhas e congelou vazia — o sinal chegou
  // ao pty certo e o botão não saiu. O server render não guarda o componente
  // montado entre passes, então a ordem "render, pty nasce, sinal" é provada
  // por passe (cada um lê o registro do jeito que o julgamento faz), e a
  // fiação que sobrevive aos passes — ptys lidos dentro do julgamento, nunca
  // num memo próprio sobre as folhas — lida-se na fonte, como a fiação do
  // vigia é lida (TabsPanel.glow.test.tsx).
  afterEach(() => {
    state.pty = null;
    state.phases = {};
  });

  it("o boot que escondeu o defeito: o painel rende sem pty nenhum e não chama", () => {
    state.pty = null;
    state.phases = {};
    expect(render(NO_SESSION)).not.toContain("data-ai-work-attention");
  });

  it("o pty abre (7) e o sinal chega nele: o botão aparece", () => {
    state.pty = 7;
    state.phases = { 7: "attention" };
    const out = render(sessionOf(pedido("continue", 1)));
    expect(out.match(/data-ai-work-attention=/g)).toHaveLength(1);
    expect(layerOf(out, "estimate")).toContain('data-ai-work-attention="1"');
    expect(text(layerOf(out, "estimate"))).toContain("Precisa de você");
  });

  it("sinal num pty que não é o da folha não chama: a lista é a das folhas visíveis", () => {
    state.pty = 7;
    state.phases = { 9: "attention" };
    expect(render(NO_SESSION)).not.toContain("data-ai-work-attention");
  });

  it("reabertura: o pty velho saiu, o novo arma atenção — o botão segue o novo", () => {
    state.pty = 9;
    state.phases = { 9: "attention" };
    const out = render(sessionOf(pedido("continue", 1)));
    expect(out.match(/data-ai-work-attention=/g)).toHaveLength(1);
    expect(out).toContain('data-ai-work-attention="1"');
  });

  it("os ptys são lidos no momento do sinal, não congelados num memo das folhas", () => {
    const src = readFileSync(join(__dirname, "./AiWorkArea.tsx"), "utf8");
    expect(src).not.toContain("attentionPtyIds");
    expect(src).toContain(
      'ptysDaAba().some((id) => phases[id] === "attention")',
    );
    expect(src).toContain("tabAgentStatus(phases, agents, ptysDaAba())");
  });
});

describe("a marca lilás é re-sondada pelos dois gatilhos do painel (2f, C1)", () => {
  // O server render não corre efeitos; a fiação lê-se na fonte, como a do
  // vigia (TabsPanel.glow.test.tsx).
  const read = () => readFileSync(join(__dirname, "./AiWorkArea.tsx"), "utf8");

  it("aba ativada e feed saindo de missing re-sondam as folhas marcadas da aba", () => {
    const src = read();
    expect(src).toContain("const ativou = ressonarAba.current !== scope.tabId;");
    expect(src).toContain('ressonarFase.current === "missing"');
    expect(src).toContain("missingAnchors().has(r.leafId)");
    expect(src).toContain("ressonarAncorasAusentes(");
    expect(src).toContain('sessionId: r.resume');
  });

  it("sem gatilho o efeito sai antes de perguntar: nenhuma consulta por render", () => {
    const src = read();
    const guarda = src.indexOf("if (!ativou && !saiuDeMissing) return;");
    expect(guarda).toBeGreaterThan(-1);
    expect(guarda).toBeLessThan(src.indexOf("ressonarAncorasAusentes("));
    // Nenhum relógio da ressonância: a pergunta é só do gatilho.
    expect(src).not.toContain("setTimeout(() => void ressonar");
    expect(src).not.toContain("setInterval(() => void ressonar");
  });
});
