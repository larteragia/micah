/**
 * Where an edit lives today (card 6): the row says the line of the day it
 * was made, but the file may have moved since — so the click re-finds the
 * place: the file is asked for (`fs_stat`), read when small enough, and the
 * edit's own first line is searched for around the original line. A file
 * that is gone opens the Leitor with the edit's own content — a rename is
 * never invented. Everything here runs on the click alone, and every call
 * is raced against a short deadline so a slow share (a NAS) never hangs the
 * panel: past it, the editor opens at the original line.
 */
import { basename } from "./titles";
import { lineCount, type WorkItem } from "./fold";

/** One row of "Modificações": one edit, or one part of an edit. */
export type EditRow = {
  /** Stable: the item id, or the item id and the part's number. */
  key: string;
  /** The edit's row: what the Leitor opens, and what carries `anchor`. */
  item: WorkItem;
  path: string;
  name: string;
  /** The line the edit said; `null` when the transcript kept none. */
  line: number | null;
  added: number;
  removed: number;
  created: boolean;
  /** First line of the new text, masked: what the click searches for. */
  anchor?: string;
  ts?: string;
  /** Said when nothing in the transcript can point at the line (H4). */
  why?: "sem-referencia";
};

/** One row per edit that ended well; a result of many parts puts one row per part. */
export function editRowsFrom(items: readonly WorkItem[]): EditRow[] {
  const rows: EditRow[] = [];
  for (const item of items) {
    // T1: an edit that errored, was denied, or still waits for its answer is
    // not a modification yet — it stays visible in Feito as it is today.
    if (item.status !== "done") continue;
    const path = item.file?.path;
    const change = item.change;
    if (path === undefined || change === undefined) continue;
    const name = basename(path);
    const com = { item, path, name, ts: item.ts };
    const parts = item.patch;
    // T2: with a patch, each part searches for its own anchor; without one,
    // the input's anchor stands.
    const anchorDe = (i: number) =>
      parts !== undefined ? item.anchors?.[i] : item.anchor;
    if (parts !== undefined && parts.length > 1) {
      let i = 0;
      for (const [line, added, removed] of parts) {
        const anchor = anchorDe(i);
        rows.push({
          key: `${item.id}#${i}`,
          line,
          added,
          removed,
          created: false,
          ...(anchor !== undefined ? { anchor } : {}),
          ...com,
        });
        i++;
      }
      continue;
    }
    const anchor = anchorDe(0);
    const line =
      parts !== undefined ? (parts[0]?.[0] ?? null) : (item.lineFrom ?? null);
    rows.push({
      key: item.id,
      line,
      added: change.added,
      removed: change.removed,
      created: change.created,
      ...(anchor !== undefined ? { anchor } : {}),
      ...(line === null && anchor === undefined && !change.created
        ? { why: "sem-referencia" as const }
        : {}),
      ...com,
    });
  }
  return rows;
}

/** What the click needs to know of the file, in the shape `fs_stat` answers. */
export type Stat = { size: number; kind: string };

/** How the read of the file may end: its text, or the word that it is not one. */
export type Leitura = { text?: string; binary?: boolean };

/** Where the click opens, and why, when the place is not the plain one. */
export type Achado = {
  /** Line for `gotoLine`; `null` opens at the start. */
  line: number | null;
  /** The Leitor opens with the edit's own content instead (file gone). */
  leitor: boolean;
  why?: "apagado" | "sem-referencia" | "binario";
};

/** A file over this is opened without finding: the search would be slow. */
export const MAX_LOCALIZE_BYTES = 1024 * 1024;
/** The deadline of every call of the click: a NAS never hangs the panel. */
export const NAS_MS = 3000;

/** What the click needs of the machine: the stat and the read. */
export type Ops = {
  stat: (path: string) => Promise<Stat | null>;
  read: (path: string) => Promise<Leitura | null>;
};

/** The line of a position in the text, counted the way an editor does. */
function linesAt(text: string, marks: number[]): number[] {
  const out: number[] = [];
  let line = 1;
  let i = 0;
  for (const mark of marks) {
    while (i < mark) {
      if (text.charCodeAt(i) === 10) line++;
      i++;
    }
    out.push(line);
  }
  return out;
}

/** Where the text stands now: the anchor's occurrences, the closest first. */
function achar(text: string, anchor: string, center: number | null): number[] {
  const marks: number[] = [];
  for (let at = text.indexOf(anchor); at !== -1; at = text.indexOf(anchor, at + 1))
    marks.push(at);
  const lines = linesAt(text, marks);
  if (center === null) return lines;
  return lines.sort(
    (a, b) => Math.abs(a - center) - Math.abs(b - center) || a - b,
  );
}

async function doLocalizar(
  path: string,
  place: { line?: number | null; anchor?: string },
  ops: Ops,
): Promise<Achado> {
  const original = place.line ?? null;
  let info: Stat | null = null;
  try {
    info = await ops.stat(path);
  } catch {
    info = null;
  }
  // A stat that fails is not the word of gone (T9): a permission refused on
  // it fails the same way. Only a file that is really not there — the read
  // says so with `missing` — or one that is not a file any more opens the
  // Leitor; every other refusal falls to the read and the editor.
  if (info !== null && info.kind !== "file")
    return { line: original, leitor: true, why: "apagado" };
  if (info !== null && info.size > MAX_LOCALIZE_BYTES)
    return { line: original, leitor: false, why: "binario" };
  let res: Leitura | null = null;
  try {
    res = await ops.read(path);
  } catch {
    res = null;
  }
  if (res === null)
    // Gone: `fs_read_file` only says missing of a path that is not there.
    return { line: original, leitor: true, why: "apagado" };
  if (res.binary === true)
    return { line: original, leitor: false, why: "binario" };
  const text = res.text ?? "";
  if (text.slice(0, 8000).includes("\0"))
    return { line: original, leitor: false, why: "binario" };
  const anchor = place.anchor;
  const total = Math.max(1, lineCount(text));
  const naLinha = (line: number): Achado => ({
    line,
    leitor: false,
  });
  if (anchor === undefined || anchor === "") {
    if (original !== null) return naLinha(original <= total ? original : total);
    return { line: null, leitor: false, why: "sem-referencia" };
  }
  const lines = achar(text, anchor, original);
  if (lines.length === 0) {
    if (original === null)
      return { line: null, leitor: false, why: "sem-referencia" };
    return naLinha(original <= total ? original : total);
  }
  return naLinha(lines[0] ?? original ?? 1);
}

/** One promise against the deadline: past it, the plain answer goes. */
function comPrazo<T>(work: Promise<T>, fallback: T, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const teto = new Promise<T>((ok) => {
    timer = setTimeout(() => ok(fallback), ms);
  });
  return Promise.race([work, teto]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/** The place of today for one edit, against the deadline of `NAS_MS`. */
export function localizar(
  path: string,
  place: { line?: number | null; anchor?: string },
  ops: Ops,
  ms: number = NAS_MS,
): Promise<Achado> {
  const fallback: Achado = { line: place.line ?? null, leitor: false };
  return comPrazo(doLocalizar(path, place, ops), fallback, ms);
}
