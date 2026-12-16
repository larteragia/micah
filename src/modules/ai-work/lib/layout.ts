/**
 * Where each top-level thing of the panel goes, as a pure function of what
 * the feed has: "now" holds what is running and "done" everything that
 * already happened, both in the order it happened, oldest on top and newest
 * at the bottom.
 * A sub-agent's rows are not top-level: they stay on their card, in the order
 * they arrived, because a running agent has almost all of its rows done.
 */
import type { Stage, WorkItem } from "./fold";
import { toEpochMs } from "./transcript";

export type Zone = "now" | "done";

export type TopItem =
  | { kind: "row"; item: WorkItem }
  | { kind: "stage"; stage: Stage };

export type Zones = Record<Zone, TopItem[]>;

/** Epoch milliseconds of an ISO timestamp; null when absent or invalid. */
export function epochOf(ts: string | undefined): number | null {
  return toEpochMs(ts);
}

const stageTs = (stage: Stage): string | undefined => stage.items[0]?.ts;

type Placed = { top: TopItem; zone: Zone; epoch: number; order: number };

/**
 * Epochs in arrival order. A thing without a usable timestamp takes the one
 * before it, so it stays where it arrived instead of jumping to an end.
 */
function placedEpochs(
  entries: readonly { ts?: string }[],
): { epoch: number; order: number }[] {
  let last = Number.NEGATIVE_INFINITY;
  return entries.map(({ ts }, order) => {
    const own = epochOf(ts);
    if (own !== null) last = own;
    return { epoch: own ?? last, order };
  });
}

/**
 * Only a call still waiting for its result is being done now. A person's ask
 * and a model's speech are over the moment they are read, and so are a call
 * that was interrupted and one nobody has heard of for over an hour.
 */
const zoneOfRow = (item: WorkItem): Zone =>
  item.kind === "tool" && item.status === "running" ? "now" : "done";

const zoneOfStage = (stage: Stage): Zone =>
  stage.status === "running" ? "now" : "done";

export function splitZones(
  items: readonly WorkItem[],
  stages: readonly Stage[] = [],
): Zones {
  const rows = items.filter((item) => item.agent === undefined);
  const placed: Placed[] = [];
  const rowEpochs = placedEpochs(rows);
  for (let i = 0; i < rows.length; i++) {
    placed.push({
      top: { kind: "row", item: rows[i] },
      zone: zoneOfRow(rows[i]),
      epoch: rowEpochs[i].epoch,
      order: rowEpochs[i].order,
    });
  }
  const stageEpochs = placedEpochs(
    stages.map((stage) => ({ ts: stageTs(stage) })),
  );
  for (let i = 0; i < stages.length; i++) {
    placed.push({
      top: { kind: "stage", stage: stages[i] },
      zone: zoneOfStage(stages[i]),
      epoch: stageEpochs[i].epoch,
      order: rows.length + stageEpochs[i].order,
    });
  }
  const byArrival = (a: Placed, b: Placed) => a.order - b.order;
  const oldestFirst = (a: Placed, b: Placed) =>
    a.epoch - b.epoch || byArrival(a, b);
  const pick = (
    zone: Zone,
    order: (a: Placed, b: Placed) => number,
  ): TopItem[] => {
    // A card IS its delegation: the "Delegou ..." row goes when the card tied
    // to it sits in the same zone. Without a card (no transcript yet, or an
    // agent never tied) the row stays as the only sign of the delegation.
    const delegated = new Set<string>();
    for (const p of placed) {
      if (
        p.zone === zone &&
        p.top.kind === "stage" &&
        p.top.stage.delegation !== null
      )
        delegated.add(p.top.stage.delegation);
    }
    return placed
      .filter((p) => p.zone === zone)
      .sort(order)
      .map((p) => p.top)
      .filter((top) => top.kind !== "row" || !delegated.has(top.item.id));
  };
  return {
    // Both zones read top to bottom in the order it happened: each new thing
    // lands at the bottom, where the eye already is.
    now: pick("now", oldestFirst),
    done: pick("done", oldestFirst),
  };
}

/** What a row is called on screen: the ask and the speech lose their verb,
 * the type icon already says it. The full title stays as the button's tooltip. */
export function displayTitle(item: Pick<WorkItem, "kind" | "title">): string {
  const text =
    item.kind === "prompt"
      ? item.title.replace(/^Pedido: /, "")
      : item.kind === "say"
        ? item.title.replace(/^Disse /, "")
        : item.title;
  return text === "" ? item.title : text;
}

/** Stable identity of a top-level thing, to notice when the last one changes. */
export function topKey(top: TopItem): string {
  return top.kind === "row" ? `row:${top.item.id}` : `stage:${top.stage.agent}`;
}

/** Rows a top-level thing puts on screen: one, or a card's own rows. */
export const linesOf = (top: TopItem): number =>
  top.kind === "row" ? 1 : Math.max(1, top.stage.items.length);

export type Clip = {
  visible: TopItem[];
  /** Lines kept out of the DOM until asked for. */
  hidden: number;
};

/**
 * The row limit and the "show the N earlier" button belong to "done" only:
 * what is running is never cut. "Done" reads oldest on top, so the newest
 * `limit` lines are the last ones, at the bottom, and the older ones are
 * what gets cut, up at the top.
 */
export function clipDone(done: readonly TopItem[], limit: number): Clip {
  let lines = 0;
  let start = done.length;
  for (let i = done.length - 1; i >= 0; i--) {
    const next = lines + linesOf(done[i]);
    // The last thing stays even when it alone is over the limit.
    if (start < done.length && next > limit) break;
    lines = next;
    start = i;
  }
  const hidden = done.slice(0, start).reduce((n, top) => n + linesOf(top), 0);
  return { visible: done.slice(start), hidden };
}
