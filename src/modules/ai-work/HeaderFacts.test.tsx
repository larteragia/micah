import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HeaderFacts } from "./HeaderFacts";
import type { LastRequest } from "./lib/header";
import type { RequestGateName, RequestGates } from "./lib/requestGates";
import { paletteFor } from "./lib/palette";

/**
 * The last three layers of the header, rendered for real (server render, no
 * DOM): what comes out is what the person reads. The words come from
 * lib/header.ts (header.test.ts) and lib/progress.ts (progress.test.ts);
 * this locks that they reach the screen in the rearrangement the owner asked
 * for (22/12): the last request open or closed, the percent with the lime
 * bar at its side, and — where the model's name used to be — the estimate of
 * how long the request still has. The model's name went up to the title's
 * line (AiWorkArea): no layer here carries it any more.
 */

const palette = paletteFor(null, "dark");
const T0 = Date.UTC(2026, 11, 20, 15, 0, 0);

type Props = {
  lastRequest: LastRequest | null;
  /** The agent of the tab asked for the person; off unless a test says so. */
  attention?: boolean;
  /** The clock the facts read; held on `T0` unless a test moves it. */
  at?: number;
  /** The owner's gates (card fix-typing-latency-0846); absent reads the
   * request's own, and a request nobody marked reads all open. */
  gates?: RequestGates | null;
  onCloseGate?: (id: string, gate: RequestGateName) => void;
};

const html = ({
  lastRequest,
  attention = false,
  at = T0,
  gates,
  onCloseGate,
}: Props) =>
  renderToStaticMarkup(
    <HeaderFacts
      lastRequest={lastRequest}
      attention={attention}
      palette={palette}
      clock={() => at}
      gates={gates}
      onCloseGate={onCloseGate}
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
  phase: "em_andamento",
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

describe("as três últimas camadas do cabeçalho: a última requisição, a % com a barra lime ao lado e, onde era o modelo, a estimativa do fim", () => {
  it("o nome do modelo não mora mais aqui: ele subiu para a linha do título (AiWorkArea)", () => {
    const out = html({ lastRequest: request() });
    expect(out).not.toContain("data-ai-work-model-name");
    expect(text(out)).not.toContain("glm-5.3-flash");
  });

  it("camada 3: a última requisição sai com a etiqueta, o pedido inteiro e o seu estado", () => {
    const out = html({ lastRequest: request() });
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
    const open = html({ lastRequest: request() });
    const closed = html({
      lastRequest: request({
        status: "done",
        state: "pronta",
        phase: "pronta",
        gates: { validacao: true, entrega: true, teste: true },
      }),
    });
    for (const out of [open, closed]) {
      expect(out).toContain(
        'data-ai-work-last-request="conserta o cabeçalho do painel"',
      );
      expect(out).toContain("Última requisição:");
    }
    // A barra lê 0% no primeiro instante da aberta e 100% na fechada — e a
    // fechada entrega a palavra da entrega.
    expect(text(open)).toBe(
      "Última requisição: em andamento conserta o cabeçalho do painel 0%",
    );
    expect(text(closed)).toBe(
      "Última requisição: pronta conserta o cabeçalho do painel 100% pronta",
    );
    // A resposta não é a entrega (owner, 22/12): com o portão da validação
    // aberto, o padrão, a palavra nomeia o que falta e o número segura.
    const portao = html({
      lastRequest: request({
        status: "done",
        state: "respondido · falta validar",
        phase: "respondido_aguardando_validacao",
      }),
    });
    expect(text(portao)).toBe(
      "Última requisição: respondido · falta validar conserta o cabeçalho do painel 0% falta validar",
    );
    expect(portao).toContain('data-ai-work-progress="held"');
  });

  it("os estados do pedido e o que a barra diz de cada um: 100 é só da entrega inteira", () => {
    for (const [status, state] of [
      ["running", "em andamento"],
      ["done", "respondido · falta validar"],
      ["interrupted", "interrompido"],
      ["error", "falhou"],
      ["stale", "sem atividade"],
    ] as const) {
      const out = html({ lastRequest: request({ status, state }) });
      expect(out).toContain(`data-ai-work-last-request-status="${status}"`);
      expect(out).toContain(`data-ai-work-last-request-state="${state}"`);
      // Contando de agora (sem carimbo utilizável), tudo lê 0 — e nenhum
      // estado sozinho pinta o 100: ele é da entrega inteira, com os três
      // portões fechados. O done com portão aberto nomeia o que falta na
      // linha da estimativa, e nunca pinta 100.
      expect(text(out)).toBe(
        `Última requisição: ${state} conserta o cabeçalho do painel 0%${status === "done" ? " falta validar" : ""}`,
      );
      expect(out).toContain(
        `data-ai-work-progress="${status === "running" ? "running" : "held"}"`,
      );
    }
    // A entrega inteira (os três portões) é o único caminho até o 100.
    const entrega = html({
      lastRequest: request({
        status: "done",
        state: "pronta",
        phase: "pronta",
        gates: { validacao: true, entrega: true, teste: true },
      }),
    });
    expect(text(entrega)).toBe(
      "Última requisição: pronta conserta o cabeçalho do painel 100% pronta",
    );
  });

  it("sem modelo e sem pedido, as camadas existem vazias", () => {
    // The header keeps its height: nothing moves when the first request
    // arrives.
    const out = html({ lastRequest: null });
    expect(text(out)).toBe("");
    expect(out).not.toContain("data-ai-work-facts");
    expect(out).not.toContain("data-ai-work-model-name");
    expect(out).not.toContain("data-ai-work-last-request");
    expect(out).not.toContain("data-ai-work-estimate");
    expect(layerAt(out, "request")).toBeLessThan(layerAt(out, "estimate"));
  });

  it("um pedido sem linha do modelo ainda: só o pedido", () => {
    const out = html({ lastRequest: request() });
    expect(text(out)).toContain("conserta o cabeçalho do painel");
    expect(out).toContain("data-ai-work-facts");
  });

  it("o pedido vai inteiro para o atributo: quem corta é a tela, não o dado", () => {
    const title = "x".repeat(90);
    const out = html({ lastRequest: request({ title }) });
    expect(out).toContain(`data-ai-work-last-request="${title}"`);
    expect(out).toContain(`title="Última requisição: ${title}"`);
  });

  it("texto com aspas ou sinal de menor chega escapado, nunca como markup", () => {
    const out = html({
      lastRequest: request({
        title: `roda "<img src=x onerror=alert(1)>" & vai`,
      }),
    });
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(out).toContain("&quot;");
    expect(out).toContain("&amp; vai");
  });

  it("the call for attention keeps the last line's right end, now the estimate's", () => {
    // Owner, 20/12 11:2x: it left the title's line and never goes back; 22/12:
    // the line it lives on stopped being the model's and became the estimate's.
    const out = html({ lastRequest: null, attention: true });
    expect(out.match(/data-ai-work-attention="1"/g)).toHaveLength(1);
    expect(text(out)).toBe("Precisa de você");
    // On the last line, never inside the request's.
    expect(out.indexOf('data-ai-work-attention="1"')).toBeGreaterThan(
      layerAt(out, "estimate"),
    );
    expect(
      out.slice(layerAt(out, "request"), layerAt(out, "progress")),
    ).not.toContain("Precisa de você");
    // It keeps its whole width; the estimate is what gives way.
    const call =
      /data-ai-work-attention="1" class="([^"]*)"/
        .exec(out)?.[1]
        ?.split(/\s+/) ?? [];
    expect(call).toEqual(expect.arrayContaining(["ml-auto", "shrink-0"]));
    expect(call.join(" ")).toContain(palette.attention.pill);
    expect(html({ lastRequest: request() })).not.toContain(
      "data-ai-work-attention",
    );
  });

  it("a % com a barra lime ao lado é a camada entre o pedido e a estimativa, a linha de 12 px que nunca corta, em qualquer estado", () => {
    // Owner, 22/12: the percent rises a little (the 14 px layer became one of
    // 12) and the lime bar runs at its side, left to right. Owner, 23/12:
    // "ao dar zoom o % vai sumindo, precisa subir ele" — the 12 px of the
    // number's line filled the layer to the last pixel, and a zoomed webview
    // drew the digits past the edge: the layer now holds at least 12 px and
    // clips nothing, so the ink is painted whole at every zoom (the proof of
    // the zooms lives in provas/, playwright).
    for (const lastRequest of [
      null,
      request(),
      request({
        status: "done",
        state: "respondido · falta validar",
        phase: "respondido_aguardando_validacao",
      }),
    ]) {
      const out = html({ lastRequest });
      const at = out.indexOf('data-ai-work-layer="progress"');
      expect(at, "camada da barra").toBeGreaterThan(layerAt(out, "request"));
      expect(at).toBeLessThan(layerAt(out, "estimate"));
      const classes = classesOf(out.slice(out.lastIndexOf("<div", at)));
      expect(classes).toEqual(
        expect.arrayContaining(["min-h-3", "w-full", "shrink-0"]),
      );
      // The one clipper the percent had: gone. Nothing on the layer's path
      // may cut the number again — the header above holds no overflow either.
      expect(classes).not.toContain("overflow-hidden");
      expect(classes).not.toContain("h-3");
      expect(out).toContain('role="progressbar"');
    }
    // Sem pedido a barra existe e não vale nada; com a entrega inteira (os
    // três portões fechados), 100 — e só com eles.
    expect(html({ lastRequest: null })).toContain(
      'data-ai-work-progress="none"',
    );
    const fechada = html({
      lastRequest: request({
        status: "done",
        state: "pronta",
        phase: "pronta",
        gates: { validacao: true, entrega: true, teste: true },
      }),
    });
    expect(fechada).toContain('data-ai-work-progress="done"');
    expect(fechada).toContain('style="width:100%"');
    expect(fechada).toContain('aria-valuenow="100"');
    // Portão aberto, a barra segura e nada de 100.
    const portao = html({
      lastRequest: request({
        status: "done",
        state: "respondido · falta validar",
        phase: "respondido_aguardando_validacao",
      }),
    });
    expect(portao).toContain('data-ai-work-progress="held"');
    expect(portao).not.toContain('style="width:100%"');
    expect(html({ lastRequest: null })).not.toContain("aria-valuenow");
  });

  it("os portões abertos têm linha própria inteira: envolvem, não se esmagam e nada na sua estrada corta", () => {
    // Owner, 23/12: the print of the panel showed the three chips painted one
    // on top of the other, illegible — they shared the percent's clipped
    // layer in the build he runs. Here each chip is a whole button on the
    // row's own full-width line: what does not fit wraps to the next line,
    // never folds inside itself; and no clipper sits between the row and the
    // eye (the percent's law, kept).
    const out = html({
      lastRequest: request({
        status: "done",
        state: "respondido · falta validar",
        phase: "respondido_aguardando_validacao",
      }),
      onCloseGate: () => {},
    });
    const rowAt = out.indexOf('data-ai-work-gates=""');
    expect(rowAt, "a linha dos portões existe").toBeGreaterThan(-1);
    expect(
      out.slice(out.indexOf('data-ai-work-layer="progress"'), rowAt),
    ).not.toContain('data-ai-work-gates=""');
    // The row is one, after the bar's line, before the estimate's.
    expect(rowAt).toBeGreaterThan(out.indexOf('data-ai-work-progress-text'));
    expect(rowAt).toBeLessThan(layerAt(out, "estimate"));
    const row = /class="([^"]*)"/.exec(
      out.slice(rowAt, out.indexOf(">", rowAt)),
    )?.[1]?.split(/\s+/) ?? [];
    expect(row).toEqual(
      expect.arrayContaining(["flex", "w-full", "flex-wrap", "items-center"]),
    );
    expect(row).not.toContain("overflow-hidden");
    // Three open gates, three whole buttons, only the open ones.
    const buttons = [...out.matchAll(/<button[^>]*class="([^"]*)"[^>]*>/g)].map(
      (m) => m[1].split(/\s+/),
    );
    expect(buttons).toHaveLength(3);
    for (const classes of buttons) {
      expect(classes).toEqual(
        expect.arrayContaining(["shrink-0", "whitespace-nowrap"]),
      );
      expect(classes).not.toContain("overflow-hidden");
    }
    expect(text(out)).toContain("validar ✓");
    expect(text(out)).toContain("entregar ✓");
    expect(text(out)).toContain("testar ✓");
    // Gates closed by the person leave the screen: no row, no buttons. (The
    // parent hands the request's set as its own prop — AiWorkArea — so the
    // prop is what the row reads, as in life.)
    const fechado = html({
      lastRequest: request({
        status: "done",
        state: "pronta",
        phase: "pronta",
        gates: { validacao: true, entrega: true, teste: true },
      }),
      gates: { validacao: true, entrega: true, teste: true },
      onCloseGate: () => {},
    });
    expect(fechado).not.toContain("data-ai-work-gates");
    expect(fechado).not.toContain("<button");
  });

  it("a estimativa mora onde era o modelo: pronta em ~X, atualizando com o relógio; pronta na entrega; nada em parada", () => {
    // Owner, 22/12: "uma estimativa de quanto tempo a requisição acima
    // ficará pronta", updating as the request advances.
    const timed = request({ startedMs: T0 });
    // At the last knot of the curve the remaining time reads 1 h 4 min
    // (progress.test.ts pins the same point), from the request's own carimbo.
    const running = html({ lastRequest: timed, at: T0 + 11_296_000 });
    expect(running).toContain('data-ai-work-estimate="pronta em ~1 h 4 min"');
    expect(text(running)).toContain("pronta em ~1 h 4 min");
    // The clock moved on: the words move with it (the same reading the bar draws).
    expect(text(html({ lastRequest: timed, at: T0 + 490_300 }))).toContain(
      "pronta em ~5 min",
    );
    // Delivered with the three gates closed: the word of the 100%. A reply
    // alone (the gates open, the default) or a stop: nothing false is written.
    expect(
      text(
        html({
          lastRequest: request({
            status: "done",
            state: "pronta",
            phase: "pronta",
            gates: { validacao: true, entrega: true, teste: true },
          }),
        }),
      ),
    ).toContain("pronta");
    expect(
      html({
        lastRequest: request({
          status: "done",
          state: "respondido · falta validar",
          phase: "respondido_aguardando_validacao",
        }),
      }),
    ).toContain('data-ai-work-estimate="falta validar"');
    const held = html({
      lastRequest: request({ status: "error", state: "falhou", startedMs: T0 }),
      at: T0 + 60_000,
    });
    expect(held).not.toContain("data-ai-work-estimate");
    // The untimed mirror counts from when the panel saw it: no reading yet at
    // that same instant, so it writes nothing (never more than the truth).
    expect(html({ lastRequest: request({ timed: false }) })).not.toContain(
      "data-ai-work-estimate",
    );
    expect(html({ lastRequest: null })).not.toContain("data-ai-work-estimate");
  });

  it("toda cor vem da paleta: nada de estilo inline além da largura da barra, e os tons são os dela", () => {
    const out = html({ lastRequest: request() });
    // The one style the facts carry is the width of the bar; no color by hand.
    for (const style of out.matchAll(/style="([^"]*)"/g))
      expect(style[1]).toMatch(/^width:\d+%$/);
    const classes = [...out.matchAll(/class="([^"]*)"/g)]
      .map((m) => m[1])
      .join(" ");
    expect(classes).toContain(palette.running.pill);
    // The pill of the closed request (the model's badge that shared it went
    // up to the title's line): "respondido" wears it.
    const closed = html({
      lastRequest: request({ status: "done", state: "respondido" }),
    });
    expect(
      [...closed.matchAll(/class="([^"]*)"/g)].map((m) => m[1]).join(" "),
    ).toContain(palette.pill);
    const failed = html({
      lastRequest: request({ status: "error", state: "falhou" }),
    });
    expect(failed).toContain(palette.error.pill);
  });
});
