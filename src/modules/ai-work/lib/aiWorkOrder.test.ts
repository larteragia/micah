import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildStages, changedFiles, type WorkItem } from "./fold";
import {
  clipDone,
  epochOf,
  newestAskedFirst,
  newestOnTop,
  newestTouchedFirst,
  splitZones,
  type TopItem,
  topKey,
} from "./layout";
import { onStageRows } from "./stageCard";

/**
 * The order of the AI at Work panel, locked. Every list reads top to bottom
 * from the newest to the oldest: the two zones, the rows of a card, the
 * asks of "Requisições" and the files of "Modificações". It is the order the
 * owner fixed, twice on 19/12,
 * each time over a list that read the other way: "CONTINUA INVERTIA AO
 * FORMATO QUE EU ORDENEI" (08:42, the "Feito" list) and "a ordem aqui dos
 * acontecimentos está invertida" (16:45, the rows of a card). Turning any of
 * these lists back means editing this file with a new word from the owner,
 * who confirmed it when asked straight ("o que fica no topo das caixas: mais
 * novo ou mais antigo?"): MAIS NOVO NO TOPO, on 19/12 at 18:3x. That word
 * revoked the older doctrine of 18/12 (oldest on top).
 */

const MODULE = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const source = (file: string) => readFileSync(join(MODULE, file), "utf8");

const T = (n: number) => `2026-12-19T19:44:${String(n).padStart(2, "0")}.000Z`;

let next = 0;
const row = (o: Partial<WorkItem> = {}): WorkItem => {
  next++;
  return {
    id: o.id ?? `main:${next}`,
    ts: o.ts ?? T(next),
    kind: o.kind ?? "tool",
    title: o.title ?? `Ação ${next}`,
    status: o.status ?? "done",
    input: "",
    output: "",
    ...o,
  };
};

const stamps = (tops: TopItem[]) =>
  tops.map((t) =>
    t.kind === "row" ? t.item.ts : (t.stage.items[0]?.ts ?? ""),
  );

/** Top to bottom, no row is newer than the one above it. */
const readsNewestOnTop = (tops: TopItem[]) => {
  const times = stamps(tops).map((ts) => epochOf(ts) ?? 0);
  for (let i = 1; i < times.length; i++)
    expect(
      times[i],
      `${stamps(tops)[i]} under ${stamps(tops)[i - 1]}`,
    ).toBeLessThanOrEqual(times[i - 1]);
};

describe("the order of the panel: newest on top, in every list", () => {
  it('both zones, "Em segundo plano" as much as "Feito"', () => {
    next = 0;
    const zones = splitZones([
      row({ ts: T(1), status: "done" }),
      row({ ts: T(2), status: "running" }),
      row({ ts: T(3), status: "done" }),
      row({ ts: T(4), status: "running" }),
    ]);
    expect(stamps(zones.now)).toEqual([T(4), T(2)]);
    expect(stamps(zones.done)).toEqual([T(3), T(1)]);
    readsNewestOnTop(zones.now);
    readsNewestOnTop(zones.done);
  });

  it("a card sits among the rows by the time it started, newest on top", () => {
    next = 0;
    const r1 = row({ ts: T(1) });
    const r5 = row({ ts: T(5) });
    const agentA = [1, 2].map((n) =>
      row({ id: `a:${n}`, ts: T(n), agent: "a" }),
    );
    const agentB = [3].map((n) => row({ id: `b:${n}`, ts: T(n), agent: "b" }));
    const stages = buildStages([...agentA, ...agentB], () => ({
      status: "done",
    }));
    const zones = splitZones([r5, r1], stages);
    readsNewestOnTop(zones.done);
    expect(stamps(zones.done)).toEqual([T(5), T(3), T(1), T(1)]);
  });

  it("the rows of a card: the line the agent just wrote is the first one", () => {
    next = 0;
    const items = [row({ ts: T(20) }), row({ ts: T(31) }), row({ ts: T(44) })];
    const before = items.map((i) => i.ts);
    const read = newestOnTop(items);
    expect(read.map((i) => i.ts)).toEqual([T(44), T(31), T(20)]);
    // The card's own rows are left as they happened.
    expect(items.map((i) => i.ts)).toEqual(before);
    expect(read).not.toBe(items);
    expect(newestOnTop([])).toEqual([]);
  });

  it('the files of "Modificações": the one touched last comes first', () => {
    next = 0;
    const edit = (path: string, ts: string) =>
      row({
        ts,
        file: { path, line: 1 },
        change: { added: 1, removed: 0, created: false },
      });
    const files = changedFiles([
      edit("/p/a.ts", T(10)),
      edit("/p/b.ts", T(20)),
      edit("/p/a.ts", T(30)),
    ]);
    // The feed lists them by first touch.
    expect(files.map((f) => f.path)).toEqual(["/p/a.ts", "/p/b.ts"]);
    expect(newestTouchedFirst(files).map((f) => f.path)).toEqual([
      "/p/a.ts",
      "/p/b.ts",
    ]);
    const later = changedFiles([
      edit("/p/a.ts", T(10)),
      edit("/p/b.ts", T(20)),
      edit("/p/a.ts", T(30)),
      edit("/p/b.ts", T(40)),
    ]);
    expect(newestTouchedFirst(later).map((f) => f.path)).toEqual([
      "/p/b.ts",
      "/p/a.ts",
    ]);
    // Two files with the same stamp keep the feed's order.
    const same = changedFiles([edit("/p/c.ts", T(50)), edit("/p/d.ts", T(50))]);
    expect(newestTouchedFirst(same).map((f) => f.path)).toEqual([
      "/p/c.ts",
      "/p/d.ts",
    ]);
  });

  it('"Requisições": the newest ask is the first one', () => {
    next = 0;
    // The feed holds the asks oldest first, the way they happened.
    const feed = [
      row({ id: "main:1", kind: "prompt", title: "Pedido: 15:38" }),
      row({ id: "main:2", kind: "prompt", title: "Pedido: 15:53" }),
      row({ id: "main:3", kind: "prompt", title: "Pedido: 16:02" }),
      row({ id: "main:4", kind: "prompt", title: "Pedido: 16:36" }),
      row({ id: "main:5", kind: "prompt", title: "Pedido: 16:45" }),
    ];
    const before = feed.map((i) => i.title);
    const box = newestAskedFirst(feed);
    expect(box.map((i) => i.title)).toEqual([
      "Pedido: 16:45",
      "Pedido: 16:36",
      "Pedido: 16:02",
      "Pedido: 15:53",
      "Pedido: 15:38",
    ]);
    // The feed is left as it happened and the box is a list of its own.
    expect(feed.map((i) => i.title)).toEqual(before);
    expect(box).not.toBe(feed);
    expect(newestAskedFirst([])).toEqual([]);
    // An ask the time of which is not the one it arrived at is read by its
    // time; one without a usable time stays where it arrived.
    next = 0;
    const odd = [
      row({ id: "main:1", kind: "prompt", ts: T(10), title: "Pedido: dez" }),
      row({ id: "main:2", kind: "prompt", ts: T(30), title: "Pedido: trinta" }),
      row({ id: "main:3", kind: "prompt", ts: T(20), title: "Pedido: vinte" }),
      row({
        id: "main:4",
        kind: "prompt",
        ts: undefined,
        title: "Pedido: sem hora",
      }),
    ];
    const read = newestAskedFirst(odd);
    expect(read.map((i) => i.title)).toEqual([
      "Pedido: trinta",
      "Pedido: vinte",
      "Pedido: sem hora",
      "Pedido: dez",
    ]);
    const times = read
      .filter((i) => i.ts !== undefined)
      .map((i) => epochOf(i.ts) ?? 0);
    for (let i = 1; i < times.length; i++)
      expect(times[i]).toBeLessThanOrEqual(times[i - 1]);
  });

  it("the cut of a long zone hides the oldest and never the newest", () => {
    next = 0;
    const zones = splitZones([1, 2, 3, 4, 5].map((n) => row({ ts: T(n) })));
    const clip = clipDone(zones.done, 3);
    expect(stamps(clip.visible)).toEqual([T(5), T(4), T(3)]);
    expect(clip.hidden).toBe(2);
    expect(topKey(clip.visible[0])).toBe(topKey(zones.done[0]));
  });

  it("the body of a card follows its start, where the newest row lands", () => {
    expect(onStageRows(true, true)).toBe("start");
    expect(onStageRows(false, true)).toBe("stay");
    expect(onStageRows(true, false)).toBe("stay");
  });
});

describe("the order is pinned where it is decided", () => {
  it("the zones sort newest first, and nothing older first exists", () => {
    const layout = source("lib/layout.ts");
    expect(layout).toContain('now: pick("now", newestFirst)');
    expect(layout).toContain('done: pick("done", newestFirst)');
    expect(layout).not.toMatch(/oldestFirst/);
    expect(layout).not.toMatch(/pick\("(now|done)", byArrival\)/);
    // The newest is the larger epoch: turning the subtraction turns the panel.
    expect(layout).toMatch(/b\.epoch - a\.epoch \|\| byArrival\(a, b\)/);
    // "Requisições" reads by the time of each ask, newest first.
    expect(layout).toMatch(/export function newestAskedFirst\(/);
    expect(layout).toMatch(
      /\.sort\(\(a, b\) => b\.epoch - a\.epoch \|\| a\.order - b\.order\)/,
    );
  });

  it('"Requisições" reads through the turned list, not from the feed', () => {
    const area = source("AiWorkArea.tsx");
    expect(area).toContain(
      'newestAskedFirst(items.filter((i) => i.kind === "prompt"))',
    );
    // Filtering the feed alone puts the oldest ask back on top.
    expect(area).not.toMatch(
      /useMemo\(\(\) => items\.filter\(\(i\) => i\.kind === "prompt"\)/,
    );
  });

  it("the card body and the modifications read through the turned lists (REESCRITO card 6, de novo na 4b: a virada é no merge da lista única, o desenho lê o teto)", () => {
    const area = source("AiWorkArea.tsx");
    expect(area).toContain("newestOnTop(stage.items)");
    // U1/U9: edições e comandos juntam-se numa lista só, ordenada pela hora e
    // virada ali mesmo; o render lê o recorte (modVis), nunca a crua.
    expect(area).toContain("return newestOnTop(todas);");
    expect(area).toContain("modVis.map");
    expect(area).not.toContain("newestOnTop(editRows)");
    // Reading the rows straight from the card puts the oldest back on top.
    expect(area).not.toMatch(/stage\.items\.map\(/);
    expect(area).not.toMatch(/(?:feed|view)\.changes\.map\(/);
    expect(area).not.toMatch(/(?:feed|view)\.items\.map\(/);
  });

  it("a choice and an anchor claim as what they are, never as a process", () => {
    expect(source("AiWorkArea.tsx").match(/proof: "\w+"/g)).toEqual([
      'proof: "escolha"',
    ]);
    const scope = source("lib/useSessionScope.ts");
    const proofs = scope.match(/proof: "\w+"/g);
    expect(proofs).toEqual([
      'proof: "processo"',
      'proof: "palpite"',
      'proof: "ancora"',
    ]);
  });

  it("the card body follows its start, not its end", () => {
    const card = source("lib/stageCard.ts");
    expect(card).toContain('open && follow ? "start" : "stay"');
    expect(card).not.toContain('"end"');
  });
});
