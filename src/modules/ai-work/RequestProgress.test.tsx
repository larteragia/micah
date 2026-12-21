import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RequestProgress } from "./RequestProgress";
import type { LastRequest } from "./lib/header";
import { paletteFor } from "./lib/palette";
import { requestProgress } from "./lib/progress";

/**
 * The bar under the last request, rendered for real (server render, no DOM):
 * what comes out is what is drawn and what is read. The numbers are
 * lib/progress.ts's (progress.test.ts); this locks that they reach the bar,
 * at 0%, at 50% and at 100%, the way the card asks.
 */

const palette = paletteFor(null, "dark");
const T0 = Date.UTC(2026, 11, 20, 15, 0, 0);

const request = (o: Partial<LastRequest> = {}): LastRequest => ({
  id: "main:4",
  title: "confere o cabeçalho do painel",
  state: "em andamento",
  status: "running",
  startedMs: T0,
  timed: true,
  ...o,
});

/** The bar over `req`, read at a clock held on `at`. */
const html = (req: LastRequest | null, at = T0) =>
  renderToStaticMarkup(
    <RequestProgress request={req} palette={palette} clock={() => at} />,
  );
const fillOf = (out: string) => /data-ai-work-progress-fill="true" style="([^"]*)"/.exec(out)?.[1] ?? "";
const valueNow = (out: string) => /aria-valuenow="(\d+)"/.exec(out)?.[1];

/** The first moment (in ms) the estimate reads `percent`. */
const momentOf = (percent: number) => {
  for (let ms = 0; ms < 120_000; ms++)
    if (requestProgress({ status: "running", startedMs: 0, nowMs: ms }).percent === percent) return ms;
  return -1;
};

describe("the bar of the last request", () => {
  it.each([
    ["0%", 0],
    ["50%", 50],
    ["100%", 100],
  ])("reads %s on the bar, in the accessibility value and in the width", (_, percent) => {
    const startedMs = percent === 100 ? T0 - 20_000 : T0 - momentOf(percent);
    const out = html(
      percent === 100
        ? request({ status: "done", state: "respondido", startedMs })
        : request({ startedMs }),
    );
    expect(valueNow(out)).toBe(String(percent));
    expect(out).toContain(`data-ai-work-progress-percent={${percent}}`.replace("{", '"').replace("}", '"'));
    expect(fillOf(out)).toBe(`width:${percent}%`);
  });

  it("is a progress bar with a name, from 0 to 100, with or without a request", () => {
    for (const req of [request(), null, request({ status: "done", state: "respondido" })]) {
      const out = html(req);
      expect(out).toContain('role="progressbar"');
      expect(out).toContain('aria-label="Estimativa do tempo da última requisição"');
      expect(out).toContain('aria-valuemin={0}'.replace("{", '"').replace("}", '"'));
      expect(out).toContain('aria-valuemax={100}'.replace("{", '"').replace("}", '"'));
    }
  });

  it("with no request at all the value is indeterminate: no aria-valuenow, nothing drawn", () => {
    const out = html(null);
    expect(out).not.toContain("aria-valuenow");
    expect(out).toContain('data-ai-work-progress="none"');
    expect(out).toContain('data-ai-work-progress-percent="0"');
    expect(fillOf(out)).toBe("width:0%");
    expect(out).not.toContain("aria-valuetext");
  });

  it("says in words how the request stands, for whoever hears the bar", () => {
    expect(html(request({ startedMs: T0 - momentOf(50) }))).toContain('aria-valuetext="50% do tempo estimado, em andamento"');
    expect(html(request({ status: "done", state: "respondido" }))).toContain('aria-valuetext="requisição encerrada"');
    const stale = html(request({ status: "stale", state: "sem atividade", startedMs: T0 - 3_600_000 }));
    expect(stale).toContain('data-ai-work-progress="running"');
    // An hour in, the curve reads 74.4% (progress.test.ts pins the same point).
    expect(stale).toContain('aria-valuetext="74% do tempo estimado, sem atividade"');
  });

  it("a request the carimbos cannot time counts from the moment the bar saw it: 0, never a guess", () => {
    // The Cavalo mirror: every line carries the session's creation time.
    expect(valueNow(html(request({ timed: false, startedMs: T0 - 10 * 86_400_000 })))).toBe("0");
    // A request without a usable carimbo at all.
    expect(valueNow(html(request({ startedMs: null })))).toBe("0");
    expect(valueNow(html(request({ startedMs: T0 + 60_000 })))).toBe("0");
  });

  it("is orange from the palette, with the token duration on its motion, and no color by hand", () => {
    const out = html(request({ startedMs: T0 - momentOf(50) }));
    const classes = [...out.matchAll(/class="([^"]*)"/g)].map((m) => m[1]).join(" ");
    expect(classes).toContain(palette.accent.bar);
    expect(classes).toContain("transition-[width]");
    expect(classes).toContain("duration-[var(--dur-base)]");
    expect(out.match(/style="[^"]*"/g)).toEqual(['style="width:50%"']);
  });
});
