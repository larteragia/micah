import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HeaderFacts } from "./HeaderFacts";
import type { LastRequest } from "./lib/header";
import { paletteFor } from "./lib/palette";

/**
 * The last two layers of the header, rendered for real (server render, no
 * DOM): what comes out is what the person reads. The words come from
 * lib/header.ts (header.test.ts); this locks that they reach the screen, in
 * the order the owner fixed (20/12 00:06: "A última requisição se aberto ou
 * fechado, Nome do modelo").
 */

const palette = paletteFor(null, "dark");

type Props = {
  model: string | null;
  lastRequest: LastRequest | null;
  /** The agent of the tab asked for the person; off unless a test says so. */
  attention?: boolean;
};

const html = ({ model, lastRequest, attention = false }: Props) =>
  renderToStaticMarkup(
    <HeaderFacts
      model={model}
      lastRequest={lastRequest}
      attention={attention}
      palette={palette}
    />,
  );

/** What a person reads between the tags, with the markup gone. */
const text = (markup: string) =>
  markup
    .replace(/<svg[\s\S]*?<\/svg>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const request = (o: Partial<LastRequest> = {}): LastRequest => ({
  id: "main:4",
  title: "conserta o cabeçalho do painel",
  state: "em andamento",
  status: "running",
  startedMs: null,
  timed: true,
  ...o,
});

/** The classes of an element's opening tag. */
const classesOf = (tag: string) =>
  /class="([^"]*)"/.exec(tag.slice(0, tag.indexOf(">")))?.[1]?.split(/\s+/) ??
  [];
/** Where each layer opens in the markup. */
const layerAt = (out: string, layer: string) =>
  out.indexOf(`data-ai-work-layer="${layer}"`);

describe("as três últimas camadas do cabeçalho: a última requisição, a barra da estimativa e, abaixo dela, o modelo", () => {
  it("camada 4: o nome do modelo sai na tela, como texto e como gancho de prova", () => {
    const out = html({ model: "glm-5.3-flash", lastRequest: null });
    expect(out).toContain('data-ai-work-model-name="glm-5.3-flash"');
    expect(text(out)).toBe("glm-5.3-flash");
    expect(layerAt(out, "model")).toBeGreaterThan(-1);
    const opus = html({ model: "claude-opus-5-5", lastRequest: null });
    expect(text(opus)).toBe("claude-opus-5-5");
  });

  it("camada 3: a última requisição sai com a etiqueta, o pedido inteiro e o seu estado", () => {
    const out = html({ model: null, lastRequest: request() });
    expect(out).toContain(
      'data-ai-work-last-request="conserta o cabeçalho do painel"',
    );
    expect(out).toContain('data-ai-work-last-request-status="running"');
    expect(layerAt(out, "request")).toBeGreaterThan(-1);
    // A etiqueta e o estado numa linha, o pedido na de baixo, com a linha
    // inteira para si; e na camada da barra, o 0% do primeiro instante.
    expect(text(out)).toBe(
      "Última requisição: em andamento conserta o cabeçalho do painel 0%",
    );
  });

  it("aberta ou fechada, o pedido está na tela, e é o estado que os difere", () => {
    // Owner, 20/12 00:06: "A última requisição se aberto ou fechado".
    const open = html({ model: null, lastRequest: request() });
    const closed = html({
      model: null,
      lastRequest: request({ status: "done", state: "respondido" }),
    });
    for (const out of [open, closed]) {
      expect(out).toContain(
        'data-ai-work-last-request="conserta o cabeçalho do painel"',
      );
      expect(out).toContain("Última requisição:");
    }
    // A barra lê 0% no primeiro instante da aberta e 100% na fechada.
    expect(text(open)).toBe(
      "Última requisição: em andamento conserta o cabeçalho do painel 0%",
    );
    expect(text(closed)).toBe(
      "Última requisição: respondido conserta o cabeçalho do painel 100%",
    );
  });

  it("os dois juntos, cada um na sua camada: o pedido em cima, o modelo embaixo", () => {
    const out = html({
      model: "glm-5.3-flash",
      lastRequest: request(),
    });
    expect(layerAt(out, "request")).toBeLessThan(layerAt(out, "model"));
    const words = text(out);
    const label = words.indexOf("Última requisição:");
    const ask = words.indexOf("conserta o cabeçalho");
    const model = words.indexOf("glm-5.3-flash");
    expect(label).toBeGreaterThan(-1);
    expect(ask).toBeGreaterThan(label);
    expect(model).toBeGreaterThan(ask);
  });

  it("o estado do pedido é dito com a palavra do painel", () => {
    for (const [status, state] of [
      ["running", "em andamento"],
      ["done", "respondido"],
      ["interrupted", "interrompido"],
      ["error", "falhou"],
      ["stale", "sem atividade"],
    ] as const) {
      const out = html({
        model: null,
        lastRequest: request({ status, state }),
      });
      expect(out).toContain(`data-ai-work-last-request-status="${status}"`);
      expect(out).toContain(`data-ai-work-last-request-state="${state}"`);
      // A barra lê o que a camada da barra escreve: aberta conta de 0%,
      // encerrada já está em 100%.
      const pct = status === "running" || status === "stale" ? 0 : 100;
      expect(text(out)).toBe(
        `Última requisição: ${state} conserta o cabeçalho do painel ${pct}%`,
      );
    }
  });

  it("enquanto a sessão não tem modelo nem pedido, as duas camadas existem vazias", () => {
    // The header keeps its height: nothing moves when the first line of the
    // model or the first request arrives.
    const out = html({ model: null, lastRequest: null });
    expect(text(out)).toBe("");
    expect(out).not.toContain("data-ai-work-facts");
    expect(out).not.toContain("data-ai-work-model-name");
    expect(out).not.toContain("data-ai-work-last-request");
    expect(layerAt(out, "request")).toBeLessThan(layerAt(out, "model"));
  });

  it("um pedido sem linha do modelo ainda: só o pedido", () => {
    const out = html({ model: null, lastRequest: request() });
    expect(out).not.toContain("data-ai-work-model-name");
    expect(text(out)).toContain("conserta o cabeçalho do painel");
    expect(out).toContain("data-ai-work-facts");
  });

  it("o pedido vai inteiro para o atributo: quem corta é a tela, não o dado", () => {
    const title = "x".repeat(90);
    const out = html({ model: null, lastRequest: request({ title }) });
    expect(out).toContain(`data-ai-work-last-request="${title}"`);
    expect(out).toContain(`title="Última requisição: ${title}"`);
  });

  it("texto com aspas ou sinal de menor chega escapado, nunca como markup", () => {
    const out = html({
      model: null,
      lastRequest: request({
        title: `roda "<img src=x onerror=alert(1)>" & vai`,
      }),
    });
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(out).toContain("&quot;");
    expect(out).toContain("&amp; vai");
  });

  it("the call for attention is at the right end of the model's line, with the model or without it", () => {
    // Owner, 20/12 11:2x: nothing beside "AI at Work". The call that stood
    // there moved to the model's line; the panel still says it.
    for (const model of [null, "glm-5.3-flash"]) {
      const out = html({ model, lastRequest: null, attention: true });
      expect(out.match(/data-ai-work-attention="1"/g)).toHaveLength(1);
      expect(text(out)).toBe(
        model === null ? "Precisa de você" : `${model} Precisa de você`,
      );
      // Inside the model's layer, never inside the request's.
      expect(out.indexOf('data-ai-work-attention="1"')).toBeGreaterThan(
        layerAt(out, "model"),
      );
      expect(
        out.slice(layerAt(out, "request"), layerAt(out, "model")),
      ).not.toContain("Precisa de você");
      // It keeps its whole width; the name of the model is what gives way.
      const call =
        /data-ai-work-attention="1" class="([^"]*)"/
          .exec(out)?.[1]
          ?.split(/\s+/) ?? [];
      expect(call).toEqual(expect.arrayContaining(["ml-auto", "shrink-0"]));
      expect(call.join(" ")).toContain(palette.attention.pill);
    }
    expect(
      html({ model: "glm-5.3-flash", lastRequest: request() }),
    ).not.toContain("data-ai-work-attention");
    expect(
      text(html({ model: "glm-5.3-flash", lastRequest: request() })),
    ).not.toContain("Precisa de você");
  });

  it("a barra da estimativa é a camada entre o pedido e o modelo: o % acima, o trilho de 1 px, a largura inteira, em qualquer estado", () => {
    // Owner, 20/12 11:2x: "Abaixo disso uma barra laranja de 2px de altura que
    // corre na horizontal da esquerda pra direita"; 21/12: "Acima da barra de
    // progresso em laranja quero o indicador de % de todo o progresso junto
    // com a barra que pode ter 1 px de altura".
    for (const lastRequest of [null, request(), request({ status: "done", state: "respondido" })]) {
      const out = html({ model: "glm-5.3-flash", lastRequest });
      const at = out.indexOf('data-ai-work-layer="progress"');
      expect(at, "camada da barra").toBeGreaterThan(layerAt(out, "request"));
      expect(at).toBeLessThan(layerAt(out, "model"));
      const classes = classesOf(out.slice(out.lastIndexOf("<div", at)));
      expect(classes).toEqual(
        expect.arrayContaining(["h-3.5", "w-full", "shrink-0", "overflow-hidden"]),
      );
      expect(out).toContain('role="progressbar"');
    }
    // Sem pedido a barra existe e não vale nada; com o pedido fechado, 100.
    expect(html({ model: null, lastRequest: null })).toContain('data-ai-work-progress="none"');
    const fechada = html({ model: null, lastRequest: request({ status: "done", state: "respondido" }) });
    expect(fechada).toContain('data-ai-work-progress="done"');
    expect(fechada).toContain('style="width:100%"');
    expect(fechada).toContain('aria-valuenow="100"');
    expect(html({ model: null, lastRequest: null })).not.toContain("aria-valuenow");
  });

  it("o indicador de % sai dentro da camada da barra, acima do trilho de 1 px, e some sem requisição", () => {
    // Owner, 21/12: "Acima da barra de progresso em laranja quero o
    // indicador de % de todo o progresso junto com a barra".
    const layer = (out: string) =>
      out.slice(
        out.lastIndexOf("<div", out.indexOf('data-ai-work-layer="progress"')),
        out.lastIndexOf("<div", out.indexOf('data-ai-work-layer="model"')),
      );
    const viva = layer(html({ model: null, lastRequest: request() }));
    expect(viva).toContain(">0%<");
    expect(viva).toContain("text-[11px]");
    expect(viva).toContain("h-px");
    const fechada = layer(
      html({ model: null, lastRequest: request({ status: "done", state: "respondido" }) }),
    );
    expect(fechada).toContain(">100%<");
    // Sem requisição não há número falso: a camada fica sem texto, como antes.
    const vazia = layer(html({ model: null, lastRequest: null }));
    expect(vazia).not.toContain("data-ai-work-progress-text");
    expect(text(vazia)).toBe("");
  });

  it("toda cor vem da paleta: nada de estilo inline além da largura da barra, e os tons são os dela", () => {
    const out = html({ model: "glm-5.3-flash", lastRequest: request() });
    // The colors a source may write by hand are barred by aiWorkVisual.test.ts
    // over the file itself; here, what reaches the screen.
    // The one style the facts carry is the width of the bar; no color by hand.
    for (const style of out.matchAll(/style="([^"]*)"/g))
      expect(style[1]).toMatch(/^width:\d+%$/);
    const classes = [...out.matchAll(/class="([^"]*)"/g)]
      .map((m) => m[1])
      .join(" ");
    expect(classes).toContain(palette.running.pill);
    expect(classes).toContain(palette.pill);
    const failed = html({
      model: null,
      lastRequest: request({ status: "error", state: "falhou" }),
    });
    expect(failed).toContain(palette.error.pill);
  });
});
