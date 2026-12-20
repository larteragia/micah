import { describe, expect, it } from "vitest";
import { buildStages, type Stage, type WorkItem } from "./fold";
import {
  clipDone,
  displayTitle,
  epochOf,
  linesOf,
  splitZones,
  topKey,
  type TopItem,
} from "./layout";
import {
  type SubagentInfo,
  type TailChunk,
  type TailReader,
  WorkFeed,
} from "./useWorkFeed";

const T = (n: number) => `2026-12-08T12:41:${String(n).padStart(2, "0")}.000Z`;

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

const stage = (o: Partial<Stage> & { agent: string }): Stage => ({
  delegation: null,
  title: `Sub-agente ${o.agent}`,
  status: "done",
  items: [],
  changes: [],
  ...o,
});

const ids = (tops: TopItem[]) =>
  tops.map((t) => (t.kind === "row" ? t.item.id : `[${t.stage.agent}]`));
const reset = () => {
  next = 0;
};

describe("splitZones: which zone", () => {
  it("splits by status: running on top, done and error below", () => {
    reset();
    const a = row({ status: "done" });
    const b = row({ status: "running" });
    const c = row({ status: "error" });
    const z = splitZones([a, b, c]);
    expect(ids(z.now)).toEqual([b.id]);
    expect(ids(z.done)).toEqual([c.id, a.id]);
  });

  it("prompt and say always go below, whatever their status", () => {
    reset();
    const ask = row({ kind: "prompt", status: "running" });
    const said = row({ kind: "say", status: "running" });
    const z = splitZones([ask, said]);
    expect(z.now).toEqual([]);
    expect(ids(z.done)).toEqual([said.id, ask.id]);
  });

  it("sub-agent rows are not top-level: they stay on their card", () => {
    reset();
    const mine = row({ status: "done" });
    const theirs = row({ status: "running", agent: "agent-a1b2c3d4e5f60718" });
    const z = splitZones([mine, theirs], []);
    expect(ids(z.now)).toEqual([]);
    expect(ids(z.done)).toEqual([mine.id]);
  });

  it("interrupted and stale go below: only a call still waited for is now", () => {
    reset();
    const stopped = row({ status: "interrupted" });
    const quiet = row({ status: "stale", staleHours: 12 });
    const waiting = row({ status: "running" });
    const failed = row({ status: "error" });
    const z = splitZones([stopped, quiet, waiting, failed]);
    expect(ids(z.now)).toEqual([waiting.id]);
    expect(ids(z.done)).toEqual([failed.id, quiet.id, stopped.id]);
    expect(ids(splitZones([stopped, quiet]).now)).toEqual([]);
  });

  it("empty zones", () => {
    reset();
    expect(splitZones([], [])).toEqual({ now: [], done: [] });
    const running = row({ status: "running" });
    expect(splitZones([running]).done).toEqual([]);
    const done = row({ status: "done" });
    expect(splitZones([done]).now).toEqual([]);
  });
});

describe("splitZones: order", () => {
  it("newest on top in both zones, oldest at the bottom", () => {
    reset();
    const a = row({ ts: T(1), status: "done" });
    const b = row({ ts: T(2), status: "running" });
    const c = row({ ts: T(3), status: "running" });
    const d = row({ ts: T(4), status: "done" });
    const z = splitZones([a, b, c, d]);
    expect(ids(z.now)).toEqual([c.id, b.id]);
    expect(ids(z.done)).toEqual([d.id, a.id]);
  });

  it("sorts by time whatever order the feed hands the rows in", () => {
    reset();
    const a = row({ ts: T(1) });
    const b = row({ ts: T(2), status: "running" });
    const c = row({ ts: T(3) });
    const z = splitZones([c, a, b]);
    expect(ids(z.now)).toEqual([b.id]);
    expect(ids(z.done)).toEqual([c.id, a.id]);
  });

  it("two rows with the same timestamp do not swap places", () => {
    reset();
    const a = row({ ts: T(5), status: "running" });
    const b = row({ ts: T(5), status: "running" });
    const c = row({ ts: T(5) });
    const d = row({ ts: T(5) });
    const z = splitZones([a, b, c, d]);
    expect(ids(z.now)).toEqual([a.id, b.id]);
    expect(ids(z.done)).toEqual([c.id, d.id]);
  });

  it("compares by epoch, not as text: the same instant in two zones", () => {
    reset();
    const later = row({ ts: "2026-12-08T12:00:00+02:00", status: "running" });
    const sooner = row({ ts: "2026-12-08T11:00:00Z", status: "running" });
    // As text "12:00..." sorts after "11:00...", but it is 10:00Z: earlier,
    // and so it reads last, at the bottom.
    const z = splitZones([later, sooner]);
    expect(ids(z.now)).toEqual([sooner.id, later.id]);
    expect(epochOf(later.ts)).toBeLessThan(epochOf(sooner.ts) ?? 0);
  });

  it("a row without a timestamp, or with an invalid one, stays where it arrived", () => {
    reset();
    const a = row({ ts: T(1) });
    const noTs = row({ ts: undefined, status: "running" });
    const bad = row({ ts: "ontem", status: "running" });
    const b = row({ ts: T(9) });
    const z = splitZones([a, noTs, bad, b]);
    // noTs and bad take the epoch of a: in "now" they come in arrival order
    // among themselves, and the timed row of the zone sorts above them.
    expect(ids(z.now)).toEqual([noTs.id, bad.id]);
    expect(ids(z.done)).toEqual([b.id, a.id]);

    reset();
    const first = row({ ts: undefined });
    const second = row({ ts: T(2) });
    // With nothing before it to lend a time, it counts as the oldest: bottom.
    expect(ids(splitZones([first, second]).done)).toEqual([
      second.id,
      first.id,
    ]);
    expect(ids(splitZones([first, second]).now)).toEqual([]);
  });

  it("an item that turns done takes its place in time", () => {
    reset();
    const a = row({ ts: T(1) });
    const b = row({ ts: T(2), status: "running" });
    const c = row({ ts: T(3) });
    const before = splitZones([a, b, c]);
    expect(ids(before.now)).toEqual([b.id]);
    expect(ids(before.done)).toEqual([c.id, a.id]);
    const after = splitZones([a, { ...b, status: "done" }, c]);
    expect(after.now).toEqual([]);
    expect(ids(after.done)).toEqual([c.id, b.id, a.id]);
  });

  it("is stable: the same input gives the same zones and is left alone", () => {
    reset();
    const items = Array.from({ length: 40 }, (_, i) =>
      row({ ts: T(10 + (i % 3)), status: i % 5 === 0 ? "running" : "done" }),
    );
    const copy = items.map((i) => ({ ...i }));
    const first = splitZones(items);
    const second = splitZones(items);
    expect(ids(first.now)).toEqual(ids(second.now));
    expect(ids(first.done)).toEqual(ids(second.done));
    expect(items).toEqual(copy);

    // Ties everywhere: both zones follow the arrival order, top to bottom.
    const tied = Array.from({ length: 20 }, (_, i) =>
      row({ ts: T(7), status: i % 4 === 0 ? "running" : "done" }),
    );
    const z = splitZones(tied);
    expect(ids(z.now)).toEqual(
      tied.filter((i) => i.status === "running").map((i) => i.id),
    );
    expect(ids(z.done)).toEqual(
      tied.filter((i) => i.status !== "running").map((i) => i.id),
    );
  });
});

describe("splitZones: agent cards", () => {
  it("a running card stays on top and a finished one below", () => {
    reset();
    const a = row({ ts: T(1) });
    const running = stage({
      agent: "agent-a1b2c3d4e5f60718",
      status: "running",
      items: [row({ ts: T(2), agent: "agent-a1b2c3d4e5f60718" })],
    });
    const finished = stage({
      agent: "agent-9f8e7d6c5b4a3210",
      status: "done",
      items: [row({ ts: T(3), agent: "agent-9f8e7d6c5b4a3210" })],
    });
    const z = splitZones([a], [finished, running]);
    expect(ids(z.now)).toEqual([`[${running.agent}]`]);
    expect(ids(z.done)).toEqual([`[${finished.agent}]`, a.id]);
  });

  it("an interrupted card and a stale card go below, with the row of their delegation", () => {
    reset();
    const stoppedCall = row({
      ts: T(2),
      tool: "Agent",
      status: "interrupted",
      agentId: "agent-1111111111111111",
    });
    const quietCall = row({
      ts: T(3),
      tool: "Agent",
      status: "stale",
      staleHours: 4,
      agentId: "agent-2222222222222222",
    });
    const cards = buildStages(
      [
        stoppedCall,
        quietCall,
        row({
          ts: T(4),
          agent: "agent-1111111111111111",
          parent: stoppedCall.id,
        }),
        row({
          ts: T(5),
          agent: "agent-2222222222222222",
          parent: quietCall.id,
          status: "running",
        }),
      ],
      () => ({ status: "running" }),
    );
    expect(cards.map((c) => [c.status, c.staleHours])).toEqual([
      ["interrupted", undefined],
      ["stale", 4],
    ]);
    const z = splitZones([stoppedCall, quietCall], cards);
    // The cards stand for their rows in the zone below: none of it is "now".
    expect(z.now).toEqual([]);
    expect(ids(z.done)).toEqual([
      "[agent-2222222222222222]",
      "[agent-1111111111111111]",
    ]);
  });

  it("a card sits among the rows by its first row's timestamp", () => {
    reset();
    const a = row({ ts: T(1) });
    const b = row({ ts: T(5) });
    const card = stage({
      agent: "agent-0000000000000001",
      items: [row({ ts: T(3), agent: "agent-0000000000000001" })],
    });
    const z = splitZones([a, b], [card]);
    expect(ids(z.done)).toEqual([b.id, `[${card.agent}]`, a.id]);
  });

  it("an asynchronous delegation: the card on top stands for its row", () => {
    reset();
    const ask = row({ kind: "prompt", ts: T(1) });
    // The feed derives the Agent call as running while the agent works.
    const delegation = row({
      ts: T(2),
      tool: "Agent",
      status: "running",
      agentId: "agent-a1b2c3d4e5f60718",
    });
    const card = stage({
      agent: "agent-a1b2c3d4e5f60718",
      delegation: delegation.id,
      status: "running",
      items: [row({ ts: T(3), agent: "agent-a1b2c3d4e5f60718" })],
    });
    const z = splitZones([ask, delegation], [card]);
    expect(ids(z.now)).toEqual([`[${card.agent}]`]);
    expect(ids(z.done)).toEqual([ask.id]);
    // The zone counts what it shows.
    expect(z.now.length).toBe(1);
  });

  it("a synchronous delegation answers at once: the card below stands for its row", () => {
    reset();
    const delegation = row({
      ts: T(2),
      tool: "Agent",
      status: "done",
      agentId: "agent-9f8e7d6c5b4a3210",
    });
    const card = stage({
      agent: "agent-9f8e7d6c5b4a3210",
      delegation: delegation.id,
      items: [row({ ts: T(3), agent: "agent-9f8e7d6c5b4a3210" })],
    });
    const z = splitZones([delegation], [card]);
    expect(z.now).toEqual([]);
    expect(ids(z.done)).toEqual([`[${card.agent}]`]);
  });

  it("a delegation row stays while no card in its zone is tied to it", () => {
    reset();
    const running = row({ ts: T(2), tool: "Agent", status: "running" });
    // No transcript for the agent yet: no card at all.
    expect(ids(splitZones([running], []).now)).toEqual([running.id]);
    // A card that was never tied to the call (delegation null).
    const untied = stage({
      agent: "agent-0c0c0c0c0c0c0c0c",
      delegation: null,
      status: "running",
      items: [row({ ts: T(3), agent: "agent-0c0c0c0c0c0c0c0c" })],
    });
    expect(ids(splitZones([running], [untied]).now)).toEqual([
      `[${untied.agent}]`,
      running.id,
    ]);
    // A card tied to another call.
    const other = row({ ts: T(1), tool: "Agent", status: "running" });
    const tiedElsewhere = stage({
      agent: "agent-0d0d0d0d0d0d0d0d",
      delegation: other.id,
      status: "running",
      items: [row({ ts: T(3), agent: "agent-0d0d0d0d0d0d0d0d" })],
    });
    const z = splitZones([other, running], [tiedElsewhere]);
    expect(ids(z.now)).toEqual([`[${tiedElsewhere.agent}]`, running.id]);
  });

  it("a tied card and its row can only be in the same zone: the card has the row's status", () => {
    reset();
    const running = row({
      ts: T(2),
      tool: "Agent",
      status: "running",
      agentId: "agent-a1b2c3d4e5f60718",
    });
    const done = row({
      ts: T(4),
      tool: "Agent",
      status: "done",
      agentId: "agent-9f8e7d6c5b4a3210",
    });
    const failed = row({
      ts: T(6),
      tool: "Agent",
      status: "error",
      agentId: "agent-000000000000000a",
    });
    const theirs = [
      row({ ts: T(3), agent: "agent-a1b2c3d4e5f60718", parent: running.id }),
      row({ ts: T(5), agent: "agent-9f8e7d6c5b4a3210", parent: done.id }),
      row({ ts: T(7), agent: "agent-000000000000000a", parent: failed.id }),
    ];
    const cards = buildStages([...[running, done, failed], ...theirs], () => ({
      status: "running",
    }));
    expect(cards.map((c) => c.status)).toEqual(["running", "done", "error"]);
    const z = splitZones([running, done, failed], cards);
    expect(ids(z.now)).toEqual(["[agent-a1b2c3d4e5f60718]"]);
    expect(ids(z.done)).toEqual([
      "[agent-000000000000000a]",
      "[agent-9f8e7d6c5b4a3210]",
    ]);
    // So a row is never hidden by a card of another zone; were the feed ever
    // to hand that in, the row would stay rather than vanish.
    const mismatch = splitZones(
      [running],
      [
        stage({
          agent: "agent-a1b2c3d4e5f60718",
          delegation: running.id,
          status: "done",
        }),
      ],
    );
    expect(ids(mismatch.now)).toEqual([running.id]);
    expect(ids(mismatch.done)).toEqual(["[agent-a1b2c3d4e5f60718]"]);
  });

  it("a card without a delegation goes by the status the feed gave it", () => {
    reset();
    const orphanRunning = stage({
      agent: "agent-0a0a0a0a0a0a0a0a",
      delegation: null,
      status: "running",
    });
    const orphanDone = stage({
      agent: "agent-0b0b0b0b0b0b0b0b",
      delegation: null,
      status: "done",
    });
    const z = splitZones([], [orphanDone, orphanRunning]);
    expect(ids(z.now)).toEqual([`[${orphanRunning.agent}]`]);
    expect(ids(z.done)).toEqual([`[${orphanDone.agent}]`]);
  });
});

describe("splitZones: cards of the background", () => {
  // The work the session left in the background (20/12 07:2x: the box was empty
  // with an executor working) is a card like a sub-agent's: newest on top.
  const task = (o: Partial<Stage> = {}) =>
    stage({
      agent: "task-bikt9guhh",
      title: "Vigiar a entrega da E01 pelo executor Opus",
      status: "running",
      waiting: true,
      worker: { kind: "task", taskId: "bikt9guhh", since: T(10) },
      ...o,
    });

  it("a task still out is in the box and takes the place of the row that launched it; without activity, both go below", () => {
    reset();
    const call = row({
      id: "m9",
      ts: T(10),
      title: "Rodou Vigiar a entrega da E01 pelo executor Opus",
      status: "running",
    });
    const card = task({ delegation: "m9", items: [call] });
    const live = splitZones([call], [card]);
    expect(ids(live.now)).toEqual(["[task-bikt9guhh]"]);
    expect(ids(live.done)).toEqual([]);
    // An hour with nothing of its own: the card and the row are below.
    const rest = splitZones(
      [{ ...call, status: "stale" }],
      [{ ...card, status: "stale", waiting: undefined }],
    );
    expect(ids(rest.now)).toEqual([]);
    expect(ids(rest.done)).toEqual(["[task-bikt9guhh]"]);
  });

  it("reads newest on top among the calls still waited for: the latest launch above the earlier one", () => {
    reset();
    const waited = row({ id: "m12", ts: T(30), status: "running" });
    const executor = stage({
      agent: "exec-7c1d2e3f-4a5b-4c6d-8e9f-00112233aabb",
      title: "Disparar o executor Opus 5.5 para a E01+E02 do Card 1",
      status: "running",
      waiting: true,
      items: [row({ id: "exec-7c1d2e3f-4a5b-4c6d-8e9f-00112233aabb:0", ts: T(20), kind: "prompt" })],
      worker: { kind: "executor", since: T(19), session: "7c1d2e3f-4a5b-4c6d-8e9f-00112233aabb" },
    });
    // Handed over oldest first and newest first alike: the reading is the same.
    const zones = splitZones([waited], [task(), executor]);
    const other = splitZones([waited], [executor, task()]);
    for (const z of [zones, other]) {
      expect(ids(z.now)).toEqual(["m12", "[exec-7c1d2e3f-4a5b-4c6d-8e9f-00112233aabb]", "[task-bikt9guhh]"]);
      expect(ids(z.done)).toEqual([]);
    }
  });

  it("a worker whose first row is not read yet is placed by when it was launched", () => {
    reset();
    const later = row({ id: "m8", ts: T(8), status: "running" });
    const notRead = stage({
      agent: "exec-pid-3452190",
      status: "running",
      items: [],
      worker: { kind: "executor", since: T(5) },
    });
    expect(ids(splitZones([later], [notRead]).now)).toEqual(["m8", "[exec-pid-3452190]"]);
    // Newest on top: a worker launched after the call reads first.
    const first = stage({
      agent: "exec-pid-3452191",
      status: "running",
      items: [],
      worker: { kind: "executor", since: T(9) },
    });
    expect(ids(splitZones([later], [notRead, first]).now)).toEqual([
      "[exec-pid-3452191]",
      "m8",
      "[exec-pid-3452190]",
    ]);
  });

  it("an executor that is over goes down to Feito with its rows, on top of what is older, in place of its launching row", () => {
    reset();
    const launch = row({ id: "m9", ts: T(10), title: "Rodou Lançar a E01" });
    const older = row({ id: "m3", ts: T(3) });
    const over = stage({
      agent: "exec-7c1d2e3f-4a5b-4c6d-8e9f-00112233aabb",
      delegation: "m9",
      title: "Lançar a E01",
      status: "done",
      items: [row({ id: "exec-7c1d2e3f-4a5b-4c6d-8e9f-00112233aabb:0", ts: T(10) })],
      worker: { kind: "executor", since: T(10) },
    });
    const zones = splitZones([older, launch], [over]);
    expect(zones.now).toEqual([]);
    expect(ids(zones.done)).toEqual(["[exec-7c1d2e3f-4a5b-4c6d-8e9f-00112233aabb]", "m3"]);
    expect(linesOf(zones.done[0])).toBe(1);
  });
});

describe("displayTitle", () => {
  it("drops the verb of the person's ask and of the model's speech", () => {
    expect(
      displayTitle({ kind: "prompt", title: "Pedido: conserta o login" }),
    ).toBe("conserta o login");
    expect(displayTitle({ kind: "say", title: "Disse Vou ler o login" })).toBe(
      "Vou ler o login",
    );
  });

  it("takes off exactly the prefix, once, and nothing else", () => {
    expect(displayTitle({ kind: "prompt", title: "Pedido: Pedido: x" })).toBe(
      "Pedido: x",
    );
    expect(displayTitle({ kind: "say", title: "Disse Disse Disse" })).toBe(
      "Disse Disse",
    );
    expect(displayTitle({ kind: "prompt", title: "Pedidoção" })).toBe(
      "Pedidoção",
    );
    expect(displayTitle({ kind: "say", title: "Disseminou" })).toBe(
      "Disseminou",
    );
  });

  it("leaves every other title alone, whatever it starts with", () => {
    expect(displayTitle({ kind: "tool", title: "Disse oi no terminal" })).toBe(
      "Disse oi no terminal",
    );
    expect(displayTitle({ kind: "tool", title: "Pedido: imprime" })).toBe(
      "Pedido: imprime",
    );
    expect(displayTitle({ kind: "tool", title: "Rodou os testes" })).toBe(
      "Rodou os testes",
    );
    expect(displayTitle({ kind: "say", title: "Disse " })).toBe("Disse ");
    expect(displayTitle({ kind: "prompt", title: "Pedido: " })).toBe(
      "Pedido: ",
    );
  });
});

describe("helpers", () => {
  it("epochOf", () => {
    expect(epochOf(undefined)).toBeNull();
    expect(epochOf("amanhã")).toBeNull();
    expect(epochOf(T(3))).toBe(Date.parse(T(3)));
  });

  it("topKey and linesOf", () => {
    const r = row({ id: "main:7" });
    const s = stage({ agent: "agent-1", items: [row(), row(), row()] });
    expect(topKey({ kind: "row", item: r })).toBe("row:main:7");
    expect(topKey({ kind: "stage", stage: s })).toBe("stage:agent-1");
    expect(linesOf({ kind: "row", item: r })).toBe(1);
    expect(linesOf({ kind: "stage", stage: s })).toBe(3);
    expect(linesOf({ kind: "stage", stage: stage({ agent: "agent-2" }) })).toBe(
      1,
    );
  });
});

describe("clipDone", () => {
  const rows = (n: number, from = 0) =>
    Array.from(
      { length: n },
      (_, i) => ({ kind: "row", item: row({ id: `r${from + i}` }) }) as TopItem,
    );
  const card = (agent: string, n: number): TopItem => ({
    kind: "stage",
    stage: stage({ agent, items: Array.from({ length: n }, () => row()) }),
  });

  it("keeps everything under the limit and hides nothing", () => {
    reset();
    const done = rows(10);
    expect(clipDone(done, 500)).toEqual({ visible: done, hidden: 0 });
    expect(clipDone([], 500)).toEqual({ visible: [], hidden: 0 });
  });

  it("keeps the newest lines and counts the ones left out", () => {
    reset();
    // Newest first, as the zone hands it over: r0 on top, r599 at the bottom.
    const done = rows(600);
    const clip = clipDone(done, 500);
    expect(clip.visible.length).toBe(500);
    expect(ids(clip.visible)[0]).toBe("r0");
    expect(ids(clip.visible)[499]).toBe("r499");
    expect(clip.hidden).toBe(100);
  });

  it("a card counts by its rows: the oldest card over the line goes whole", () => {
    reset();
    const done = [...rows(490), card("agent-big", 40)];
    const clip = clipDone(done, 500);
    expect(clip.visible.length).toBe(490);
    expect(ids(clip.visible)[0]).toBe("r0");
    expect(ids(clip.visible)[clip.visible.length - 1]).toBe("r489");
    expect(clip.hidden).toBe(40);
  });

  it("an old card below the line is left out whole, counting its rows", () => {
    reset();
    const done = [...rows(600), card("agent-old", 40)];
    const clip = clipDone(done, 500);
    expect(clip.visible.length).toBe(500);
    expect(ids(clip.visible)[0]).toBe("r0");
    expect(ids(clip.visible)[clip.visible.length - 1]).toBe("r499");
    expect(clip.hidden).toBe(140);
  });

  it("the first thing stays even when it alone is over the limit", () => {
    reset();
    const done = [card("agent-huge", 900)];
    const clip = clipDone(done, 500);
    expect(clip.visible).toEqual(done);
    expect(clip.hidden).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// The invariant the panel lives by, read the way the screen reads it: a live
// WorkFeed over a fake reader (the same contract as the Rust one), the feed's
// items without the sub-agent's rows, then splitZones, then clipDone.
// ---------------------------------------------------------------------------

const CHUNK = 256 * 1024;
const SESSION = "37d07171-f30c-4c89-bead-defad0085523";
const AGENT = "agent-ae0f48925f8d67260";

const transcriptLine = (o: unknown) => `${JSON.stringify(o)}\n`;
const promptLine = (text: string, n: number) =>
  transcriptLine({
    type: "user",
    timestamp: T(n),
    message: { role: "user", content: text },
  });
const sayLine = (text: string, n: number) =>
  transcriptLine({
    type: "assistant",
    timestamp: T(n),
    message: {
      role: "assistant",
      model: "glm-5.3-flash",
      stop_reason: "tool_use",
      content: [{ type: "text", text }],
    },
  });
const toolUseLine = (id: string, name: string, input: unknown, n: number) =>
  transcriptLine({
    type: "assistant",
    timestamp: T(n),
    message: {
      role: "assistant",
      model: "glm-5.3-flash",
      stop_reason: "tool_use",
      content: [{ type: "tool_use", id, name, input }],
    },
  });
const toolResultLine = (id: string, content: string, n: number) =>
  transcriptLine({
    type: "user",
    timestamp: T(n),
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content }],
    },
  });

/** Three happenings of the main session, timestamps growing: T(1), T(2), T(3). */
const sessionLines = () =>
  promptLine("abre o painel", 1) +
  sayLine("Vou ler o estado", 2) +
  toolUseLine("t1", "Read", { file_path: "/r/estado.ts" }, 3) +
  toolResultLine("t1", "ok", 4);
/** Two lines of the sub-agent: T(5) and T(6), after every main one. Each
 * line is one happening: a speech and a call the harness closed (the meta
 * file of the listing says finished, so the card reads as done). */
const agentLines = () =>
  sayLine("Vou listar", 5) + toolUseLine("a1", "Bash", { command: "ls" }, 6);

const agentInfo = (bytes: number): SubagentInfo => ({
  agent_id: AGENT,
  size_bytes: bytes,
  mtime_ms: 0,
  tool_use_id: null,
  finished: true,
  meta_mtime_ms: Date.parse(T(6)),
});

/** Stands in for the Rust reader: same offset contract, same 256 KB blocks. */
function fakeReader(files: Map<string, string>, listed: SubagentInfo[] = []) {
  const reader: TailReader = {
    tail: async (sessionId, offset, agent) => {
      const data = files.get(`${sessionId}/${agent ?? "main"}`);
      if (data === undefined)
        return {
          found: false,
          data: "",
          next_offset: 0,
          has_more: false,
          clipped: false,
          total: 0,
        } satisfies TailChunk;
      const len = data.length;
      const start =
        offset === null ? Math.max(0, len - CHUNK) : offset <= len ? offset : 0;
      const slice = data.slice(start, start + Math.min(len - start, CHUNK));
      const next = start + slice.length;
      return {
        found: true,
        data: slice,
        next_offset: next,
        has_more: next < len,
        clipped: false,
        total: len,
      } satisfies TailChunk;
    },
    subagents: async () => listed,
  };
  return reader;
}

/** First timestamp of a top-level thing, the one the card carries to the DOM. */
const tsOf = (top: TopItem): string =>
  top.kind === "row" ? (top.item.ts ?? "") : (top.stage.items[0]?.ts ?? "");

/** The exact chain the render uses, over a feed that reads the fake files. */
async function feedZones(files: Map<string, string>, listed: SubagentInfo[]) {
  const feed = new WorkFeed(fakeReader(files, listed), () => 1_000_000);
  feed.start(SESSION);
  await feed.tick();
  const snap = feed.getSnapshot();
  const zones = splitZones(
    snap.items.filter((i) => !i.agent),
    snap.stages,
  );
  return { feed, snap, zones };
}

describe("invariante descendente: topo e o mais novo, base o mais antigo", () => {
  it("reads the done zone from the newest happening on top to the oldest at the bottom", async () => {
    const agent = agentLines();
    const files = new Map<string, string>([
      [`${SESSION}/main`, sessionLines()],
      [`${SESSION}/${AGENT}`, agent],
    ]);
    const { zones } = await feedZones(files, [agentInfo(agent.length)]);
    // Nothing is running: every happening is already done, and the sub-agent's
    // rows stay on their card instead of the zone.
    expect(zones.now).toEqual([]);
    const tops = zones.done;
    expect(ids(tops)).toEqual([`[${AGENT}]`, "main:2", "main:1", "main:0"]);
    // Top to bottom is newest to oldest, by the stamp each line carries.
    const stamps = tops.map(tsOf);
    expect(stamps).toEqual([T(5), T(3), T(2), T(1)]);
    for (let i = 1; i < stamps.length; i++)
      expect(
        (epochOf(stamps[i]) ?? 0) <= (epochOf(stamps[i - 1]) ?? 0),
        `${stamps[i]} must not sit below ${stamps[i - 1]}`,
      ).toBe(true);
    // The card's own rows keep the order they happened in: the zones and
    // the clock are read from it. How the card is read on screen is the
    // aiWorkOrder test (newest on top).
    const card = tops.find((t) => t.kind === "stage");
    expect(
      card?.kind === "stage" ? card.stage.items.map((i) => i.ts) : [],
    ).toEqual([T(5), T(6)]);
  });

  it("a new happening lands on top and none of the old ones moves", async () => {
    const agent = agentLines();
    const files = new Map<string, string>([
      [`${SESSION}/main`, sessionLines()],
      [`${SESSION}/${AGENT}`, agent],
    ]);
    const { feed, zones } = await feedZones(files, [agentInfo(agent.length)]);
    const before = zones.done.map(topKey);
    expect(before.length).toBe(4);
    // A fourth happening arrives: the snapshot t+1 puts the new one first and
    // keeps every old top in its place, below it.
    files.set(`${SESSION}/main`, sessionLines() + sayLine("fechado", 9));
    await feed.tick();
    const snap = feed.getSnapshot();
    const zonesAfter = splitZones(
      snap.items.filter((i) => !i.agent),
      snap.stages,
    );
    const after = zonesAfter.done.map(topKey);
    expect(after.slice(1)).toEqual(before);
    expect(after.length).toBe(before.length + 1);
    expect(tsOf(zonesAfter.done[0])).toBe(T(9));
    // The zones' identity is preserved across the two snapshots.
    expect(zonesAfter.now).toEqual(zones.now);
  });

  it("clipDone keeps the newest lines at the top and hides the oldest at the bottom", async () => {
    const agent = agentLines();
    const files = new Map<string, string>([
      [`${SESSION}/main`, sessionLines()],
      [`${SESSION}/${AGENT}`, agent],
    ]);
    const { zones } = await feedZones(files, [agentInfo(agent.length)]);
    // 5 lines in the zone: the card's 2 and three rows. A limit of 3 keeps
    // the first 3 lines, so the newest happenings stay and the oldest go.
    const clip = clipDone(zones.done, 3);
    expect(clip.visible.map(topKey)).toEqual(
      [zones.done[0], zones.done[1]].map(topKey),
    );
    expect(clip.hidden).toBe(2);
    // The newest thing of the zone is still on screen, at the top.
    expect(topKey(clip.visible[0])).toBe(topKey(zones.done[0]));
    expect(clipDone(zones.done, 500)).toEqual({
      visible: zones.done,
      hidden: 0,
    });
  });
});
