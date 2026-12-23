import { hydrateTabs } from "@/modules/spaces/lib/serialize";
import { labelFor } from "@/modules/tabs/lib/tabLabel";
import type { Tab, TerminalTab } from "@/modules/tabs/lib/useTabs";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AiWorkArea } from "./AiWorkArea";
import { AGENT_NAMES, agentNamesFor } from "./lib/agentNames";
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
    // No button in the header BESIDES the gates' own (card
    // fix-typing-latency-0846): the session description button died with the
    // order of 20/12 11:2x (nothing written beside the title).
    for (const m of header.matchAll(/<button[^>]*>/g))
      expect(m[0]).toContain("data-ai-work-gate");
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
      expect(title).not.toContain("<button");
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
    expect(classesOf(request)).toContain("flex-1");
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
      expect(text(tab)).toMatch(/^Cavalo TUI Sessão do Cavalo no santiago/);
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
describe('"Em segundo plano": 300 px, empty or full, scrolling inside, never collapsing', () => {
  const expectsTheBox = (html: string) => {
    const box = agoraOf(html);
    expect(box).not.toBe("");
    expect(box).toContain('data-ai-work-section="agora"');
    expect(box).toContain("Em segundo plano");
    const classes = classesOf(box);
    // Fixed: one height, never a maximum that follows the content, and never
    // squeezed by the rest of the panel.
    expect(classes).toContain("h-[300px]");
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

  it("empty, with a session at rest: the same 300 px, and it says nothing is being done", () => {
    const box = expectsTheBox(
      render(sessionOf(pedido("continue", 1), resposta("ok", "m", 2))),
    );
    expect(box).toContain("data-ai-work-now-empty");
    expect(text(box)).toContain("Nada em andamento");
  });

  it("full: a call being waited for is in the box, under the same 300 px", () => {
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

  it("the other boxes keep their maximum heights and their fold: only this one is fixed", () => {
    const html = render(
      sessionOf(pedido("continue", 1), resposta("ok", "m", 2)),
    );
    expect(html).toContain("max-h-[200px]");
    expect(html).toContain('data-ai-work-section="requisicoes"');
    expect(html).toContain('aria-label="Recolher Requisições"');
    expect(html).toContain('aria-label="Recolher Feito"');
    expect(agoraOf(html)).not.toContain("aria-label");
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

describe("the agents in execution are in 'Em segundo plano', each under its name and with what it is doing", () => {
  it("one working and one waiting are in the box; the one that ended with nothing out is not", async () => {
    const { files, listed } = threeAgents();
    const snapshot = await readSession(files, listed, 0);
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
    // The box: two cards, the two that are in execution.
    expect(agora.match(/data-ai-work-stage=/g)).toHaveLength(2);
    expect(agora).toContain(`data-ai-work-stage="${AG_WORK}"`);
    expect(agora).toContain(`data-ai-work-stage="${AG_WAIT}"`);
    expect(agora).not.toContain(`data-ai-work-stage="${AG_DONE}"`);
    expect(feito).toContain(`data-ai-work-stage="${AG_DONE}"`);
    expect(feito).not.toContain(`data-ai-work-stage="${AG_WAIT}"`);
    // The drawn name of the roster, the same the panel draws for each.
    const names = agentNamesFor(snapshot.stages.map((s) => s.agent));
    for (const agent of [AG_WORK, AG_WAIT]) {
      const name = names.get(agent) ?? "";
      expect(AGENT_NAMES).toContain(name);
      expect(agora).toContain(`data-ai-work-agent-name="${name}"`);
    }
    expect(text(agora)).toContain(names.get(AG_WAIT) ?? "@");
    // What each is doing, and how it stands.
    expect(agora).toContain('data-ai-work-stage-doing="Leu plano.md"');
    expect(agora).toContain('data-ai-work-stage-doing="O vigia me acorda."');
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
    expect(agora.match(/<button/g)).toHaveLength(2);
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

  it("an hour of silence takes the waiting one out of the box, as it does with anything at rest", async () => {
    const { files, listed } = threeAgents();
    // The waiting one's last line is 20 minutes old: 65 minutes of silence.
    const snapshot = await readSession(files, listed, 45);
    const html = render(snapshot);
    expect(snapshot.stages.find((s) => s.agent === AG_WAIT)?.status).toBe(
      "stale",
    );
    expect(agoraOf(html)).not.toContain(`data-ai-work-stage="${AG_WAIT}"`);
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
    const html = render(snapshot);
    const agora = agoraOf(html);
    const names = agentNamesFor(snapshot.stages.map((s) => s.agent));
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
      expect(AGENT_NAMES).toContain(name);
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

  it("the box keeps its 300 px with workers inside, and a worker opens the side view like every card", async () => {
    const { files, live } = backgroundWork();
    const html = render(await readSession(files, [], 0, live));
    const agora = agoraOf(html);
    expect(classesOf(agora.match(/<section[^>]*>/)?.[0] ?? "")).toContain(
      "h-[300px]",
    );
    expect(agora.match(/<button/g)).toHaveLength(2);
  });
});
