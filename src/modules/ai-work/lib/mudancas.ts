/**
 * The join of the plugin's windows of commands with the feed (card 6 etapa
 * 4): a window whose `id` is a Bash call of this session's feed gains rows
 * for the list of "Modificações", the same list the edits read in — one row
 * per file, plus the "+N arquivos" of the ones past the teto, the newest on
 * top. Pure: no invoke, no clock. Attribution is never invented: a file the
 * H7 interval does not hold is no row, a file an edit of the session made
 * keeps its own row (H2), and a file whose `m` falls inside another window's
 * bare interval (±1 s) with the same root, or that lists it — or inside an
 * edit another session made of it — reads "autoria incerta" (U3, U4): the
 * folder alone never decides.
 */
import type { Mudancas, JanelaMudanca } from "./atencao";
import type { WorkItem } from "./fold";
import { displayTitle, epochOf } from "./layout";
import { basename } from "./titles";

/** One row of "Modificações" born of a command, not of an edit tool. */
export type CmdRow = {
  comando: true;
  key: string;
  /** The Bash call: what the Leitor opens, and where the title comes from. */
  item: WorkItem;
  path: string;
  name: string;
  /** The line the commit's diff said (H8); null when git kept none. */
  line: number | null;
  /** Absent when no number came: the screen says "?" (H8). */
  added?: number;
  removed?: number;
  /** The numbers are of a commit inside the window, not of "sem commit". */
  commit?: boolean;
  created?: boolean;
  deleted?: boolean;
  incerta?: boolean;
  corte?: boolean;
  /** Files of this window with no row of their own. */
  mais?: number;
  /** The window's end, as an ISO stamp: the clock reads it like every row. */
  ts: string;
  /** The agent that ran the command (H3): the row names it like an edit's. */
  agente?: string;
  /** The command's short title (H13). */
  titulo: string;
};

/** The tools whose own rows own their files: what the command must not repeat. */
const EDICAO = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);

/**
 * The one spelling two paths compare under (etapa 7b): the pure mirror of
 * the Rust `normaliza` — the hook already records it, but the transcript
 * holds the agent's own text, so every crossing of a feed path with a hook
 * path folds both sides through HERE. Windows: the `\\?\` and the UNC
 * marker leave, the backslash turns a bar, the drive letter stands tall, a
 * trailing bar drops. macOS: `/private/var` and `/private/tmp` fold to
 * `/var` and `/tmp`. Every other text — a Linux name with a `\` inside
 * included — stands as it is; a displayed path never passes here.
 */
const grafia = (p: string): string => {
  if (!p.startsWith("\\\\") && !/^[A-Za-z]:/.test(p)) {
    for (const [real, comum] of [
      ["/private/var", "/var"],
      ["/private/tmp", "/tmp"],
    ])
      if (p === real || p.startsWith(real + "/"))
        return comum + p.slice(real.length);
    return p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p;
  }
  const t = p
    .replace(/^\\\\\?\\UNC\\/, "//")
    .replace(/^\\\\\?\\/, "")
    .replace(/\\/g, "/")
    .replace(/^[A-Za-z]/, (c: string) => c.toUpperCase());
  return t.length > 3 && t.endsWith("/") ? t.slice(0, -1) : t;
};

export function linhasDeComando(
  items: readonly WorkItem[],
  mudancas: Mudancas | null,
  sessao: string | null,
): CmdRow[] {
  if (mudancas === null || mudancas.v !== 1 || sessao === null) return [];
  const janelas = mudancas.sessoes[sessao]?.janelas;
  if (!Array.isArray(janelas) || janelas.length === 0) return [];
  const porId = new Map<string, WorkItem>();
  for (const item of items)
    if (item.toolUseId !== undefined) porId.set(item.toolUseId, item);
  // Every session's windows, each without the folga ([ate − dur, ate]): the
  // ground the crossing reads (H2) — a file's `m` against each, ±1 s.
  const todas: { j: JanelaMudanca; de: number; ate: number }[] = [];
  for (const sessoes of Object.values(mudancas.sessoes))
    for (const j of Array.isArray(sessoes?.janelas) ? sessoes.janelas : []) {
      const dur =
        typeof j.dur === "number" && j.dur > 0
          ? j.dur
          : Math.max(0, j.ate - j.de);
      todas.push({ j, de: j.ate - dur, ate: j.ate });
    }
  // U4: the edits the gancho saw OTHER sessions make here.
  const alheias: { p: string; m: number }[] = [];
  for (const [sid, s] of Object.entries(mudancas.sessoes)) {
    if (sid === sessao) continue;
    for (const e of Array.isArray(s?.edicoes) ? s.edicoes : [])
      if (typeof e?.p === "string" && typeof e.m === "number")
        alheias.push({ p: grafia(e.p), m: e.m });
  }
  const reclamado = new Set<string>();
  const out: CmdRow[] = [];
  // U3: the doubt is decided by FILE, never by the folder: the `m` inside
  // another window's bare interval (±1 s) whose root is the same, or that
  // lists this file — or an edit of another session of the same file within
  // 1 s (U4). The same folder alone says nothing.
  const incertaDe = (p: string, m: number, própria: JanelaMudanca): boolean => {
    for (const e of alheias)
      if (e.p === p && Math.abs(e.m - m) <= 1000) return true;
    for (const outra of todas) {
      if (outra.j === própria) continue;
      if (m < outra.de - 1000 || m > outra.ate + 1000) continue;
      if (
        (outra.j.raiz !== undefined && outra.j.raiz === própria.raiz) ||
        (Array.isArray(outra.j.arquivos) &&
          outra.j.arquivos.some((b) => grafia(b?.p ?? "") === p))
      )
        return true;
    }
    return false;
  };
  for (const j of janelas) {
    const item = porId.get(j.id);
    if (item === undefined) continue;
    // H7: the file stays with the call whose interval holds its `m`, from
    // the call's time rounded down to the second (SMB keeps seconds) to the
    // result's plus 1 s.
    const chamada = epochOf(item.ts);
    const de = chamada === null ? j.de : Math.floor(chamada / 1000) * 1000;
    const ate = (item.resultMs ?? j.ate) + 1000;
    const minha = todas.find((t) => t.j === j);
    const meuDe = minha?.de ?? j.de;
    const meuAte = minha?.ate ?? j.ate;
    const comum = {
      item,
      corte: j.corte === true,
      ...(j.agente !== undefined
        ? { agente: j.agente }
        : item.agent !== undefined
          ? { agente: item.agent }
          : {}),
      titulo: displayTitle(item),
    };
    // The edits of this session inside the window own their files already.
    const feitas = new Set<string>();
    for (const it of items) {
      if (
        it.status !== "done" ||
        it.change === undefined ||
        !EDICAO.has(it.tool ?? "")
      )
        continue;
      const t = epochOf(it.ts);
      if (t !== null && t >= meuDe && t <= meuAte)
        feitas.add(grafia(it.file?.path ?? ""));
    }
    let mais = typeof j.mais === "number" ? j.mais : 0;
    let listados = 0;
    for (const a of Array.isArray(j.arquivos) ? j.arquivos : []) {
      if (typeof a?.m !== "number" || a.m < de || a.m > ate) continue;
      // U2: the claim is path AND mtime — two commands on the same file at
      // different hours are two rows; the same `m` in two windows is one.
      // `np` is the comparing spelling; the row keeps `a.p` on display.
      const np = grafia(a.p);
      const chave = `${np}:${a.m}`;
      if (reclamado.has(chave)) continue;
      reclamado.add(chave);
      if (feitas.has(np)) {
        mais++;
        continue;
      }
      listados++;
      out.push({
        comando: true,
        key: `cmd:${j.id}:${a.p}`,
        path: a.p,
        name: basename(a.p),
        line: typeof a.l === "number" ? a.l : null,
        ...(typeof a.a === "number" ? { added: a.a } : {}),
        ...(typeof a.r === "number" ? { removed: a.r } : {}),
        commit: a.c === true,
        created: a.n === true,
        deleted: a.d === true,
        incerta: a.u === true || incertaDe(np, a.m, j),
        mais,
        ts: new Date(j.ate).toISOString(),
        ...comum,
      });
    }
    if (listados === 0) continue;
    if (mais > 0)
      out.push({
        comando: true,
        key: `cmd:${j.id}:mais`,
        path: "",
        name: `+${mais} arquivos`,
        line: null,
        commit: false,
        created: false,
        deleted: false,
        mais: 0,
        ts: new Date(j.ate).toISOString(),
        ...comum,
      });
  }
  return out;
}
