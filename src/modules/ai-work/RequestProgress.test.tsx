import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { LastRequest } from "./lib/header";
import { paletteFor } from "./lib/palette";
import { RequestProgress } from "./RequestProgress";

/**
 * The last request's estimate, rendered for real (server render, no DOM):
 * what comes out is what is drawn and what is read. The numbers are
 * lib/progress.ts's (progress.test.ts); this locks that they reach the bar,
 * at 0%, at 50% and at 100%, the way the card asks — and the rearrangement
 * the owner asked for on 22/12: the percent a little higher, on one line
 * with the lime bar at its side ("uma barra verde limão pulsante igual ao
 * símbolo dos ícones nas abas ... ela terá 2px de altura"), running left to
 * right as the percent rises. The lime, the 2 px and the breathing are the
 * glow of the tabs' own and live in globals.css; here nothing carries a
 * color by hand — the fill is only a shape the CSS dresses.
 */

const palette = paletteFor(null, "dark");

const request = (o: Partial<LastRequest> = {}): LastRequest => ({
  id: "main:4",
  title: "confere o cabeçalho do painel",
  state: "em andamento",
  phase: "em_andamento",
  status: "running",
  ...o,
});

const html = (req: LastRequest | null) =>
  renderToStaticMarkup(<RequestProgress request={req} palette={palette} />);
/** What the AI declared. */
const dito = (porcento: number) => ({ declarado: { porcento, atMs: null } });
const fillOf = (out: string) =>
  /data-ai-work-progress-fill="true" style="([^"]*)"/.exec(out)?.[1] ?? "";
const valueNow = (out: string) => /aria-valuenow="(\d+)"/.exec(out)?.[1];
/** What a person reads between the tags, with the markup gone. */
const visible = (out: string) => out.replace(/<[^>]+>/g, "").trim();

describe("the bar of the last request", () => {
  it.each([
    ["0%", 0],
    ["50%", 50],
    ["100%", 100],
  ])(
    "reads %s on the bar, in the accessibility value, in the width and as the visible number",
    (_, percent) => {
      const out = html(
        percent === 100
          ? request({
              status: "done",
              state: "requisição encerrada",
              phase: "pronta",
              gates: { validacao: true, entrega: true, teste: true },
            })
          : request(dito(percent)),
      );
      expect(valueNow(out)).toBe(String(percent));
      expect(out).toContain(
        `data-ai-work-progress-percent={${percent}}`
          .replace("{", '"')
          .replace("}", '"'),
      );
      expect(fillOf(out)).toBe(`width:${percent}%`);
      // The percent at the bar's side is written as text, the bar's own number.
      expect(visible(out)).toBe(`${percent}%`);
    },
  );

  it("is a progress bar with a name, from 0 to 100, with or without a request", () => {
    for (const req of [
      request(),
      null,
      request({ status: "done", state: "respondido" }),
    ]) {
      const out = html(req);
      expect(out).toContain('role="progressbar"');
      expect(out).toContain(
        'aria-label="Progresso da última requisição"',
      );
      expect(out).toContain(
        "aria-valuemin={0}".replace("{", '"').replace("}", '"'),
      );
      expect(out).toContain(
        "aria-valuemax={100}".replace("{", '"').replace("}", '"'),
      );
    }
  });

  it("with no request at all the value is indeterminate: no aria-valuenow, nothing drawn, no number written", () => {
    const out = html(null);
    expect(out).not.toContain("aria-valuenow");
    expect(out).toContain('data-ai-work-progress="none"');
    expect(out).not.toContain("data-ai-work-progress-percent");
    // The line of number+bar is drawn only when there is a request to read.
    expect(out).not.toContain("data-ai-work-progress-fill");
    expect(out).not.toContain("aria-valuetext");
    // No request, no number: the layer stays empty, as it was before.
    expect(visible(out)).toBe("");
    expect(out).not.toContain("data-ai-work-progress-text");
  });

  it("the number and the bar are on ONE line, the number first, the bar 2 px at its side", () => {
    // Owner, 22/12: the percent rises a little and the bar runs at its side.
    const out = html(request(dito(50)));
    const number = out.indexOf(">50%<");
    expect(number).toBeGreaterThan(-1);
    // Same line: the number sits inside the line's own block, and the fill
    // opens after it there — not in a column above/below.
    const line = out.indexOf("data-ai-work-progress-text");
    expect(line).toBeGreaterThan(-1);
    expect(number).toBeGreaterThan(line);
    expect(number).toBeLessThan(out.indexOf("data-ai-work-progress-fill"));
    const tag =
      /data-ai-work-progress-text="true"[^>]*class="([^"]*)"/
        .exec(out)?.[1]
        ?.split(/\s+/) ?? [];
    // The line is a row: the number and the bar beside each other.
    expect(tag).toEqual(
      expect.arrayContaining(["flex", "w-full", "items-center", "gap-2"]),
    );
    const numberClasses =
      /class="([^"]*)"[^>]*>50%</.exec(out)?.[1]?.split(/\s+/) ?? [];
    expect(numberClasses).toEqual(
      expect.arrayContaining(["text-[11px]", "leading-none", "tabular-nums"]),
    );
    expect(numberClasses.join(" ")).toContain(palette.metaSurface);
    // The bar itself: 2 px tall now, the width still the percent's.
    const fill =
      /data-ai-work-progress-fill="true"[^>]*class="([^"]*)"/
        .exec(out)?.[1]
        ?.split(/\s+/) ?? [];
    expect(fill).toContain("h-[2px]");
    expect(fillOf(out)).toBe("width:50%");
  });

  it("the number keeps its shape at every zoom: 11 px on its own line, one pixel of headroom, no clip of its own", () => {
    // Owner, 23/12: "ao dar zoom o % vai sumindo, precisa subir ele". This is
    // the geometry the zoom-proof measured (provas/): the row gives the 11 px
    // line exactly one pixel of headroom, the number's line is one em tall,
    // and neither the row nor the number clips — the room to breathe lives in
    // the layer above (HeaderFacts holds min-h-3 and clips nothing), so a
    // zoomed webview always paints the digits whole. Change any of these
    // classes and the zoom-proof must run again.
    const out = html(request(dito(50)));
    const row =
      /data-ai-work-progress-text="true"[^>]*class="([^"]*)"/
        .exec(out)?.[1]
        ?.split(/\s+/) ?? [];
    expect(row).toEqual(["flex", "w-full", "items-center", "gap-2", "pt-px"]);
    const number =
      /class="([^"]*)"[^>]*>50%</.exec(out)?.[1]?.split(/\s+/) ?? [];
    expect(number).toEqual(
      expect.arrayContaining([
        "shrink-0",
        "text-[11px]",
        "leading-none",
        "tabular-nums",
      ]),
    );
    expect(number.join(" ")).not.toMatch(/overflow-/);
  });

  it("says in words how the request stands, for whoever hears the bar", () => {
    expect(html(request(dito(50)))).toContain(
      'aria-valuetext="50% declarado, em andamento"',
    );
    expect(
      html(
        request({
          status: "done",
          state: "requisição encerrada",
          phase: "pronta",
          gates: { validacao: true, entrega: true, teste: true },
        }),
      ),
    ).toContain('aria-valuetext="requisição encerrada"');
    // A reply alone is not the delivery (owner, 22/12): with the gates open,
    // the default, the bar holds and names what it waits for.
    const portao = html(
      request({
        status: "done",
        state: "respondido · falta validar",
        phase: "respondido_aguardando_validacao",
        ...dito(99),
      }),
    );
    expect(portao).toContain('data-ai-work-progress="held"');
    expect(portao).toContain(
      'aria-valuetext="99% declarado, respondido · falta validar"',
    );
    // Nothing declared: no value, no bar, and the words say so.
    const mudo = html(request({ status: "stale", state: "sem atividade" }));
    expect(mudo).toContain('data-ai-work-progress="undeclared"');
    expect(mudo).toContain('aria-valuetext="sem estimativa, sem atividade"');
    expect(mudo).not.toContain("aria-valuenow");
    expect(visible(mudo)).toBe("");
  });

  it("the shape carries no color: the lime, the glow and the breathing are the tabs' own, in globals.css", () => {
    // Owner, 22/12: "uma barra verde limão pulsante igual ao símbolo dos
    // ícones nas abas". The CSS dresses the fill by its data attribute; the
    // component only draws the shape and the width.
    const out = html(request(dito(50)));
    const fill =
      /data-ai-work-progress-fill="true"[^>]*class="([^"]*)"/
        .exec(out)?.[1]
        ?.split(/\s+/) ?? [];
    expect(fill.join(" ")).not.toMatch(/(bg|text|border)-/);
    expect(fill).toContain("transition-[width]");
    expect(fill).toContain("duration-[var(--dur-base)]");
    expect(fill).toContain("ease-linear");
    expect(out.match(/style="[^"]*"/g)).toEqual(['style="width:50%"']);
    // The state travels for the CSS to breathe only while running.
    expect(out).toContain('data-ai-work-progress="running"');
    const done = html(
      request({
        status: "done",
        state: "requisição encerrada",
        phase: "pronta",
        gates: { validacao: true, entrega: true, teste: true },
      }),
    );
    expect(done).toContain('data-ai-work-progress="done"');
    // The old orange bar is gone from the palette altogether.
    expect(
      (palette as unknown as { accent: { bar?: string } }).accent.bar,
    ).toBeUndefined();
  });
});
