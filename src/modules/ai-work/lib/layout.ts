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
import { requestSummary } from "./titles";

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
 * that was interrupted and one whose process is gone. What nothing here can
 * prove either way stays in sight, and says so.
 */
const isNow = (work: Pick<WorkItem, "status" | "unproved">): boolean =>
  work.status === "running" || work.unproved === true;

const zoneOfRow = (item: WorkItem): Zone =>
  item.kind === "tool" && isNow(item) ? "now" : "done";

const zoneOfStage = (stage: Stage): Zone => (isNow(stage) ? "now" : "done");

export function splitZones(
  items: readonly WorkItem[],
  stages: readonly Stage[] = [],
): Zones {
  // A request is no row of the panel: Requisições holds it (its gear is the
  // running one) and the Feito groups by it — never a row here (card 6).
  const rows = items.filter(
    (item) => item.agent === undefined && item.kind !== "prompt",
  );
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

/** One request of "Feito": its rows and cards, under a header that names it. */
export type FeitoGroup = {
  /** The requestKey of the request, stable across publications; the collapse keys on it. */
  key: string;
  /** The request row, when it was read: what clicking the header opens. */
  prompt?: WorkItem;
  /** What names the group: the declaration, else the request, else the first ask. */
  header: string;
  /** Carimbo of the request, for the clock. */
  ts?: string;
  /** Its rows and cards, the newest on top. */
  tops: TopItem[];
};

/** How long a group header reads: one line of the panel, like every title. */
const GROUP_HEADER_MAX = 120;
/** The key of the group that holds what arrived before any request read. */
const PRIMEIRO_KEY = "primeiro";

/**
 * "Feito" by request (card 6): every finished row and card of the panel,
 * grouped under the request each was born in, the newest group on top and
 * the newest row of a group at its top — the reading the panel is fixed in.
 * A request itself is no row here (Requisições holds it); what arrived
 * before any request read forms the group of the first ask. A card falls in
 * its delegator's group (the call carries the request); one never tied falls
 * in the group it arrived in. Running things stay in the other zone.
 */
export function feitoGroups(
  items: readonly WorkItem[],
  stages: readonly Stage[] = [],
  firstPrompt: string | null = null,
): FeitoGroup[] {
  const byId = new Map<string, WorkItem>();
  for (const item of items) byId.set(item.id, item);
  const groups: FeitoGroup[] = [];
  const byPrompt = new Map<string, FeitoGroup>();
  const pre: FeitoGroup = {
    key: PRIMEIRO_KEY,
    header: firstPrompt ?? "",
    tops: [],
  };
  let open: FeitoGroup | null = null;
  // One walk in arrival order: a request opens its group, and what has no
  // request of its own joins the group open where it arrived.
  for (const item of items) {
    if (item.agent !== undefined) continue;
    if (item.kind === "prompt") {
      const group: FeitoGroup = {
        key: item.requestKey ?? item.id,
        prompt: item,
        header:
          item.declarado?.resumo ||
          requestSummary(item.input, GROUP_HEADER_MAX),
        ts: item.ts,
        tops: [],
      };
      groups.push(group);
      byPrompt.set(item.id, group);
      open = group;
      continue;
    }
    if (isNow(item)) continue;
    const target =
      (item.req !== undefined ? byPrompt.get(item.req) : undefined) ??
      open ??
      pre;
    target.tops.push({ kind: "row", item });
  }
  // Done cards: a delegation ties a card to the call's request; one never
  // tied (the call not read) falls where it arrived, by its first stamp.
  for (const stage of stages) {
    if (isNow(stage)) continue;
    const call =
      stage.delegation === null ? undefined : byId.get(stage.delegation);
    let target: FeitoGroup | undefined =
      call?.req !== undefined ? byPrompt.get(call.req) : undefined;
    if (target === undefined) {
      const at = epochOf(call?.ts ?? stageTs(stage));
      if (at === null) target = open ?? pre;
      else
        for (const group of groups)
          if ((epochOf(group.ts) ?? 0) <= at) target = group;
    }
    (target ?? pre).tops.push({ kind: "stage", stage });
  }
  // A card IS its delegation: the "Delegou ..." row goes where the card tied
  // to it sits in the same group.
  for (const group of [...groups, pre]) {
    const delegated = new Set<string>();
    for (const top of group.tops)
      if (top.kind === "stage" && top.stage.delegation !== null)
        delegated.add(top.stage.delegation);
    if (delegated.size > 0)
      group.tops = group.tops.filter(
        (top) => top.kind !== "row" || !delegated.has(top.item.id),
      );
  }
  // Within a group, the newest on top, the same reading as the zones. A group
  // with nothing finished yet is no group on screen (T6): "Feito" is done
  // work only — the running request lives in Requisições.
  const out = groups.filter((group) => group.tops.length > 0);
  const withPre = pre.tops.length > 0 ? [...out, pre] : out;
  for (const group of withPre) {
    const epochs = placedEpochs(
      group.tops.map((top) => ({ ts: top.kind === "row" ? top.item.ts : stageTs(top.stage) })),
    );
    group.tops = group.tops
      .map((top, order) => ({ top, order, epoch: epochs[order].epoch }))
      .sort((a, b) => b.epoch - a.epoch || a.order - b.order)
      .map(({ top }) => top);
  }
  return withPre
    .map((group, order) => ({ group, order, epoch: epochOf(group.ts) ?? 0 }))
    .sort((a, b) => b.epoch - a.epoch || a.order - b.order)
    .map(({ group }) => group);
}

export type ClipGroups = { visible: FeitoGroup[]; hidden: number };

/** Lines a group puts on screen when it stands open: its header, plus its rows and cards. */
export const linesOfGroup = (group: FeitoGroup): number =>
  1 + group.tops.reduce((n, top) => n + linesOf(top), 0);

/**
 * The key of the newest finished action of the whole box (T8): what a new
 * happening replaces there, and what re-arms the follow of the zone and
 * counts the "N novos". A group's key alone would stay still while actions
 * keep landing in the same group. Ties keep the first of the reading.
 */
export function lastDoneKey(groups: readonly FeitoGroup[]): string {
  let at = Number.NEGATIVE_INFINITY;
  let key = "";
  for (const group of groups)
    for (const top of group.tops) {
      const ts =
        top.kind === "row"
          ? top.item.ts
          : (top.stage.items[0]?.ts ?? top.stage.worker?.since);
      const t = epochOf(ts);
      if (t !== null && t > at) {
        at = t;
        key = top.kind === "row" ? top.item.id : top.stage.agent;
      }
    }
  return key;
}

/**
 * The row limit and the "show the N earlier" button, over groups (card 6):
 * the limit holds inside the newest group too (T7) — a request of thousands
 * of actions keeps its newest lines and says the rest, one click away —
 * while a card is never cut, and every group past the line stays out whole.
 * The hidden count is of rows, which is what the button says.
 */
export function clipDoneGroups(
  groups: readonly FeitoGroup[],
  limit: number,
): ClipGroups {
  if (groups.length === 0) return { visible: [], hidden: 0 };
  let newest = groups[0];
  let hidden = 0;
  if (linesOfGroup(newest) > limit) {
    const teto = limit - 1;
    let lines = 0;
    let end = 0;
    for (let i = 0; i < newest.tops.length; i++) {
      const next = lines + linesOf(newest.tops[i]);
      if (next > teto) break;
      lines = next;
      end = i + 1;
    }
    // The newest thing of the box is never one of the cut ones.
    if (end === 0) end = 1;
    for (const top of newest.tops.slice(end)) hidden += linesOf(top);
    newest = { ...newest, tops: newest.tops.slice(0, end) };
  }
  const rest = groups.slice(1);
  let lines = linesOfGroup(newest);
  let end = 0;
  for (const group of rest) {
    const next = lines + linesOfGroup(group);
    if (next > limit) {
      for (const left of rest.slice(end))
        for (const top of left.tops) hidden += linesOf(top);
      break;
    }
    lines = next;
    end++;
  }
  return { visible: [newest, ...rest.slice(0, end)], hidden };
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
export function newestAskedFirst(items: readonly WorkItem[]): WorkItem[] {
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

/** How much of the panel shows at once, in logical px: what the layout may keep in view. */
export type Altura = "baixa" | "media" | "alta";

/**
 * `baixa` cannot hold the header and one whole box under it (200 + 8 + 200 + 8,
 * rounded up); `alta` holds the four boxes, the gaps and a "Feito" of 132.
 */
export function faixaDeAltura(px: number): Altura {
  if (px < 420) return "baixa";
  return px < 972 ? "media" : "alta";
}
