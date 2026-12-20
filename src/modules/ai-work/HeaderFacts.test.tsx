import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HeaderFacts } from "./HeaderFacts";
import type { LastRequest } from "./lib/header";
import { paletteFor } from "./lib/palette";

/**
 * The second line of the header, rendered for real (server render, no DOM):
 * what comes out is what the person reads. The words come from
 * lib/header.ts (header.test.ts); this locks that they reach the screen.
 */

const palette = paletteFor(null, "dark");

type Props = {
  model: string | null;
  lastRequest: LastRequest | null;
};

const html = ({ model, lastRequest }: Props) =>
  renderToStaticMarkup(
    <HeaderFacts model={model} lastRequest={lastRequest} palette={palette} />,
  );

/** What a person reads between the tags, with the markup gone. */
const text = (markup: string) =>
  markup
    .replace(/<svg[\s\S]*?<\/svg>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const request = (o: Partial<LastRequest> = {}): LastRequest => ({
  title: "conserta o cabeçalho do painel",
  state: "em andamento",
  status: "running",
  ...o,
});

describe("a segunda linha do cabeçalho: modelo e última requisição", () => {
  it("o nome do modelo sai na tela, como texto e como gancho de prova", () => {
    const out = html({ model: "glm-5.3-flash", lastRequest: null });
    expect(out).toContain('data-ai-work-model-name="glm-5.3-flash"');
    expect(text(out)).toBe("glm-5.3-flash");
    const opus = html({ model: "claude-opus-5-5", lastRequest: null });
    expect(text(opus)).toBe("claude-opus-5-5");
  });

  it("a última requisição sai com a etiqueta, o pedido inteiro e o seu estado", () => {
    const out = html({ model: null, lastRequest: request() });
    expect(out).toContain(
      'data-ai-work-last-request="conserta o cabeçalho do painel"',
    );
    expect(out).toContain('data-ai-work-last-request-status="running"');
    expect(text(out)).toBe(
      "Última requisição: conserta o cabeçalho do painel em andamento",
    );
  });

  it("os dois juntos, cada um no seu lugar: modelo, depois o pedido", () => {
    const out = html({
      model: "glm-5.3-flash",
      lastRequest: request(),
    });
    // Read as a person reads, left to right: what the tooltips say comes
    // before, in the markup, and is not looked at here.
    const words = text(out);
    const model = words.indexOf("glm-5.3-flash");
    const label = words.indexOf("Última requisição:");
    const ask = words.indexOf("conserta o cabeçalho");
    const state = words.indexOf("em andamento");
    expect(model).toBeGreaterThan(-1);
    expect(label).toBeGreaterThan(model);
    expect(ask).toBeGreaterThan(label);
    expect(state).toBeGreaterThan(ask);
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
      expect(text(out).endsWith(state)).toBe(true);
    }
  });

  it("enquanto a sessão não tem modelo nem pedido, a linha não existe", () => {
    expect(html({ model: null, lastRequest: null })).toBe("");
  });

  it("um pedido sem linha do modelo ainda: só o pedido", () => {
    const out = html({ model: null, lastRequest: request() });
    expect(out).not.toContain("data-ai-work-model-name");
    expect(text(out)).toContain("conserta o cabeçalho do painel");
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

  it("toda cor vem da paleta: nada de estilo inline, e os tons são os dela", () => {
    const out = html({ model: "glm-5.3-flash", lastRequest: request() });
    // The colors a source may write by hand are barred by aiWorkVisual.test.ts
    // over the file itself; here, what reaches the screen.
    expect(out).not.toContain("style=");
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
