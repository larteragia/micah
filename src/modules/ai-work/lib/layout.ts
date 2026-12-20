/**
 * Where each top-level thing of the panel goes, as a pure function of what
 * the feed has: "now" holds what is running and "done" everything that
 * already happened.
 *
 * Every list of the panel, these two zones as much as the rows of a card,
 * the asks of "Requisições" and the files of "Modificações", reads top to
 * bottom from the newest to the oldest. That is the order the owner fixed,
 * twice on 19/12, each time over
 * a list that read the other way: "CONTINUA INVERTIA AO FORMATO QUE EU
 * ORDENEI" (08:42, the "Feito" list) and "a ordem aqui dos acontecimentos
 * está invertida" (16:45, the rows of a card). Turning any of them means
 * turning the other way, and that takes a new word from the owner.
 */
import type { ChangedFile, Stage, WorkItem } from "./fold";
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

/**
 * Carimbo of a card: the one of its first row, else (a worker whose first
 * row is not read yet) when it was launched, so it lands where it belongs.
 */
const stageTs = (stage: Stage): string | undefined =>
  stage.items[0]?.ts ?? stage.worker?.since;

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
  const newestFirst = (a: Placed, b: Placed) =>
    b.epoch - a.epoch || byArrival(a, b);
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
    // Both zones read top to bottom from the newest to the oldest: each new
    // thing lands on top, where the eye already is.
    now: pick("now", newestFirst),
    done: pick("done", newestFirst),
  };
}

/**
 * A list read newest on top, without touching the one given. The feed keeps
 * its rows in the order they happened because that is what the zones and
 * the card timestamps are computed from; only the reading is turned.
 */
export function newestOnTop<T>(items: readonly T[]): T[] {
  const out: T[] = [];
  for (let i = items.length - 1; i >= 0; i--) out.push(items[i]);
  return out;
}

/**
 * "Requisições": the person's own asks, the newest on top. The feed lists
 * them in the order they happened; this list of the panel reads from the
 * newest, by the time of each ask, the same reading as the zones (an ask
 * without a usable time stays where it arrived). Measured 19/12 21:13, on
 * the installed 0.8.28 with a real session: the box read from the oldest,
 * 15:38:26 on top of 27.
 */
export function newestAskedFirst(
  items: readonly WorkItem[],
): WorkItem[] {
  const epochs = placedEpochs(items);
  return items
    .map((item, order) => ({ item, order, epoch: epochs[order].epoch }))
    .sort((a, b) => b.epoch - a.epoch || a.order - b.order)
    .map(({ item }) => item);
}

/**
 * The files of "Modificações", the one touched last on top. The feed lists
 * them by first touch; a list of the panel reads from the newest.
 */
export function newestTouchedFirst(
  files: readonly ChangedFile[],
): ChangedFile[] {
  const touched = (file: ChangedFile) => epochOf(file.last.ts) ?? 0;
  return files
    .map((file, order) => ({ file, order }))
    .sort((a, b) => touched(b.file) - touched(a.file) || a.order - b.order)
    .map(({ file }) => file);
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
 * what is running is never cut. "Done" reads newest on top, so the newest
 * `limit` lines are the first ones, at the top, and the older ones are
 * what gets cut, down at the bottom. The newest thing done is never one of
 * the cut ones.
 */
export function clipDone(done: readonly TopItem[], limit: number): Clip {
  let lines = 0;
  let end = 0;
  for (let i = 0; i < done.length; i++) {
    const next = lines + linesOf(done[i]);
    // The newest thing stays even when it alone is over the limit.
    if (i > 0 && next > limit) break;
    lines = next;
    end = i + 1;
  }
  const hidden = done.slice(end).reduce((n, top) => n + linesOf(top), 0);
  return { visible: done.slice(0, end), hidden };
}
