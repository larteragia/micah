/**
 * Folds transcript lines into the list the panel shows: one item per prompt,
 * per thing the model said and per tool call, with the tool result joined
 * back onto its call. Incremental by design: lines arrive as new bytes are
 * read, and nothing is ever re-read.
 */
import { DECLARAR, type Declarado, darNotas, declarar, type Nota } from "./declaracao";
import {
  type Block,
  asRecord,
  parseTranscriptLine,
  toEpochMs,
} from "./transcript";
import {
  basename,
  detailText,
  maskSecrets,
  normalizePath,
  requestTitle,
  resultText,
  RUN_TOOLS,
  summarizeTool,
  titleText,
} from "./titles";

export type ItemStatus = "running" | "done" | "error" | "interrupted" | "stale";

export type WorkItem = {
  /** Stable: `<stream>:<n>`, where stream is `main` or a sub-agent id. */
  id: string;
  /**
   * Of a request only: what names it wherever the read began (`id` is its
   * place in this reading). `u:<uuid>`, else `h:<hash>:<n>`.
   */
  requestKey?: string;
  ts?: string;
  kind: "prompt" | "say" | "tool";
  title: string;
  status: ItemStatus;
  /** Whole hours without a line in the stream, when `stale`. */
  staleHours?: number;
  /** `stale` by the clock alone: nothing here can say whether it is alive. */
  unproved?: true;
  /** Of what runs: when it last gave a sign, in epoch ms. */
  quietSince?: number;
  tool?: string;
  file?: { path: string; line?: number };
  change?: { added: number; removed: number; created: boolean };
  /**
   * Id of the request item this was born under (`fold.openPrompt` at the
   * push): the key the Feito groups by. Absent when no request was open.
   */
  req?: string;
  /**
   * Of an edit: the first non-empty line of the new text, masked before it is
   * kept and cut at 60 runes — what finds the place again in the file. With
   * a patch in the result this one is let go: each part carries its own.
   */
  anchor?: string;
  /**
   * Of an edit whose result brought a patch: one anchor per part, the first
   * non-empty `+` line of the part's own hunk (T2) — undefined for a part
   * that only deleted.
   */
  anchors?: (string | undefined)[];
  /** Of an edit: one entry per part of the result — `[line, added, removed]`. */
  patch?: [number | null, number, number][];
  /** Of an edit whose result kept no patch: where `old_string` sat in the file. */
  lineFrom?: number;
  /**
   * When the result arrived, in epoch ms (the call's own `ts` is the time it
   * was made): the pair is the ground the windows of commands are read
   * against (card 6 etapa 4, H7).
   */
  resultMs?: number;
  /** Short detail shown when the row is expanded. */
  input: string;
  output: string;
  /** Model that produced this row, when the transcript says. */
  model?: string;
  /** Item id of the `Agent` call that launched the sub-agent behind this row. */
  parent?: string;
  /** Sub-agent whose transcript this row comes from; absent on the main session's. */
  agent?: string;
  /** Sub-agent a delegation launched, once the harness names it. */
  agentId?: string;
  /** Prompt of a delegation: what ties a sub-agent transcript to its call. */
  delegation?: string;
  /**
   * The harness answered the call with "async_launched": the agent runs in
   * the background and the transcript carries no result of its work — only
   * the task notification that ends it. The feed counts such a call as
   * running until that notification (or the agent's own transcript) says
   * otherwise, even before the agent's stream is read.
   */
  asyncLaunch?: true;
  /**
   * The host answered this request with a child of it still out in the
   * background: the request reads as running until the last of its children
   * closes, wherever in the transcript that notice lands. Only a prompt row
   * of the main stream carries it.
   */
  bgPending?: true;
  /**
   * The request's window closed without the host's own word over it (the
   * next request arrived on no turn end): closed unanswered, and the
   * percent holds — a stop is not a delivery.
   */
  unanswered?: true;
  /** A delegation whose sub-agent ended its turn and waits for a command it left in the background. */
  waiting?: true;
  /** Of a request of the main stream: what the AI declared of it. */
  declarado?: Declarado;
  toolUseId?: string;
  /**
   * The harness moved this call's command to the background: its id, and
   * where what the command prints is written. The call's result is a
   * placeholder, not the command's work.
   */
  backgroundTask?: {
    id: string;
    output?: string;
    /** When the harness answered the call: the command was born before it. */
    answeredMs?: number;
    /** Of a Monitor on a socket, which has no process: when it expires. */
    heldUntilMs?: number;
  };
};

/** A tool call still waiting for its result, and the message that made it. */
type PendingCall = { item: WorkItem; messageId: string | symbol };

/**
 * What a stream says about a sub-agent of the session, with the carimbo of
 * the line that said it. `taskId` is the harness's own id, without `agent-`.
 */
export type StreamSignal =
  | { kind: "interrupted-notice"; atMs: number }
  | {
      kind:
        | "notice-failed"
        | "notice-stopped"
        | "notice-completed"
        | "task-stop";
      taskId: string;
      atMs: number;
    };

/** What says a sub-agent is over: the streams' signals, or its meta file. */
export type AgentSignal =
  | StreamSignal
  | { kind: "meta-finished"; atMs: number };

export type Fold = {
  stream: string;
  /** Runes kept of each input and output; the panel keeps them whole. */
  detailMax: number;
  items: WorkItem[];
  byToolUseId: Map<string, WorkItem>;
  /** First prompt of a sub-agent transcript: what the delegation asked for. */
  firstPrompt: string | null;
  model?: string;
  lastStopReason?: string;
  pending: PendingCall[];
  /** Carimbo of the last line read that has one. */
  lastLineMs: number | null;
  /** Newest carimbo of a line that shows the model or the person went on (a line of the model that is not injected, or a request). */
  newestSpokenMs: number | null;
  /** Newest carimbo of an API-error line read: what says whether the model went on past the error. */
  ultimoErroMs: number | null;
  /** What came after the model's last line: nothing, a new request, or the note that the turn was interrupted. */
  afterModel: "none" | "request" | "interrupted";
  /** Notes that the turn was interrupted, wherever they sit in the transcript. */
  interruptions: number;
  /** The request the turn is working on, until the next one arrives. */
  openPrompt: string | null;
  /**
   * Requests without a uuid read so far, and the hash of the last one. Each
   * hash covers the one before: a history rewritten behind the reader never
   * hands the marks of an old request to a new one with the same words.
   */
  unnamed: { count: number; hash: string };
  /** An API error line was read since the open request: the turn failed. */
  promptFailed: boolean;
  /** What this stream says: its own interruption, and the ends of the sub-agents launched from it. */
  signals: StreamSignal[];
  /**
   * Commands this stream left in the background (`backgroundTaskId` of the
   * call's result) whose end the harness has not announced yet: the id of the
   * task, and the call that launched it.
   */
  background: Map<string, WorkItem>;
  /** Every command this stream ever left in the background. */
  taskIds: Set<string>;
  /** Commands whose process ended with no announcement (yet), by task id. */
  unannounced: Map<string, WorkItem>;
  /**
   * Every child of a request still out in the background, by the id the
   * harness ends it under (a task's id or a launched agent's): the id points
   * at the request that launched it. Ends match GLOBALLY by id — a notice
   * lands wherever the harness delivers it, often out of order and attached
   * to the NEXT request (measured on a live session) — so the end is never
   * looked up in the request's own segment.
   */
  children: Map<string, string>;
  /**
   * The raw command of each call that runs a shell, by item id. Never shown:
   * it is what ties an AI the command launched to the call that launched it.
   */
  commands: Map<string, string>;
  /**
   * The raw `old_string` of each edit call, by item id. Never shown: it is
   * what finds the edited line in the result's `originalFile` when the
   * result kept no patch. Dropped as soon as the result is read.
   */
  olds: Map<string, string>;
  /** Monitors on a socket still waiting for their answer, by item id. */
  sockets: Set<string>;
  /**
   * Declarations of the session still without an answer, by call id, each
   * with the request it was made under. A refused one never counts.
   */
  declaring: Map<
    string,
    { input: Record<string, unknown>; request?: WorkItem; atMs: number | null }
  >;
  /** The grades the session gave its agents. */
  notas: Map<string, Nota>;
};

/** Runes of a detail in a reading nobody opens a row of (the watch of the other tabs). */
export const DETAIL_MAX = 600;
/** Tools that launch a sub-agent: their call is what a sub-agent's rows hang under. */
export const DELEGATE_TOOLS = new Set(["Agent", "Task", "run_subagent"]);
/** `<status>` of a note over a work somebody stopped; `failed` is one that broke. */
const STOPPED = new Set(["stopped", "killed"]);
/** `stop_reason`s that end a turn without calling anything. */
const TURN_OVER = new Set(["end_turn", "stop_sequence"]);

/** FNV-1a of 32 bits over the UTF-8 bytes, as 8 hex digits. */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text))
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, "0");
}

function requestKeyOf(
  fold: Fold,
  ask: { uuid?: string; ts?: string; text: string },
): string {
  if (ask.uuid !== undefined) return `u:${ask.uuid}`;
  const { count, hash: before } = fold.unnamed;
  const hash = fnv1a(`${before}\n${ask.ts ?? ""}\n${ask.text}`);
  fold.unnamed = { count: count + 1, hash };
  return `h:${hash}:${count}`;
}

export function createFold(
  stream = "main",
  detailMax = Number.POSITIVE_INFINITY,
): Fold {
  return {
    stream,
    detailMax,
    items: [],
    byToolUseId: new Map(),
    firstPrompt: null,
    pending: [],
    lastLineMs: null,
    newestSpokenMs: null,
    ultimoErroMs: null,
    afterModel: "none",
    interruptions: 0,
    openPrompt: null,
    unnamed: { count: 0, hash: "" },
    promptFailed: false,
    signals: [],
    background: new Map(),
    taskIds: new Set(),
    unannounced: new Map(),
    children: new Map(),
    commands: new Map(),
    olds: new Map(),
    sockets: new Set(),
    declaring: new Map(),
    notas: new Map(),
  };
}

export type PatchStats = { added: number; removed: number; line?: number };

/** Lines of a text, the way an editor counts them. */
export function lineCount(text: unknown): number {
  if (typeof text !== "string" || text === "") return 0;
  const parts = text.split("\n");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts.length;
}

/** What one part of an edit result changed: the lines, and where it sits. */
function statsOfRecord(toolUseResult: unknown): PatchStats | null {
  const record = asRecord(toolUseResult);
  const hunks = record?.structuredPatch;
  if (!Array.isArray(hunks)) return null;
  let added = 0;
  let removed = 0;
  let line: number | undefined;
  for (const hunk of hunks) {
    const h = asRecord(hunk);
    const lines = Array.isArray(h?.lines) ? (h.lines as unknown[]) : [];
    for (const l of lines) {
      if (typeof l !== "string") continue;
      if (l.startsWith("+")) added++;
      else if (l.startsWith("-")) removed++;
    }
    const start = h?.oldStart;
    if (typeof start === "number" && Number.isFinite(start)) {
      // The hunk starts with context lines: the edit itself is lower.
      const changed = lines.findIndex(
        (l) =>
          typeof l === "string" && (l.startsWith("+") || l.startsWith("-")),
      );
      const at = start + Math.max(0, changed);
      line = line === undefined ? at : Math.min(line, at);
    }
  }
  return { added, removed, line };
}

/**
 * One entry per part of an edit result: the old MultiEdit comes as an array
 * in the `toolUseResult`, each element a part; a single result is one part.
 * An empty array means a result with no part of its own (a file just
 * created); `null` means no patch at all.
 */
export function patchParts(toolUseResult: unknown): PatchStats[] | null {
  if (Array.isArray(toolUseResult)) {
    const parts: PatchStats[] = [];
    for (const part of toolUseResult) {
      const stats = statsOfRecord(part);
      if (stats) parts.push(stats);
    }
    return parts;
  }
  const stats = statsOfRecord(toolUseResult);
  return stats ? [stats] : null;
}

/** Lines added and removed by an Edit or Write, from the result's own patch. */
export function patchStats(toolUseResult: unknown): PatchStats | null {
  const parts = patchParts(toolUseResult);
  if (parts === null) return null;
  let added = 0;
  let removed = 0;
  let line: number | undefined;
  for (const part of parts) {
    added += part.added;
    removed += part.removed;
    line =
      line === undefined ? part.line : Math.min(line, part.line ?? line);
  }
  return { added, removed, line };
}

function isCreate(toolUseResult: unknown): boolean {
  const record = Array.isArray(toolUseResult)
    ? asRecord(toolUseResult[0])
    : asRecord(toolUseResult);
  return record?.type === "create";
}

/** Runes kept of an anchor: enough to find the line again, small to keep. */
const ANCHOR_MAX = 60;

/**
 * An anchor line, masked whole before anything is kept and cut at 60 runes
 * (no ellipsis: the cut is a prefix, so the search in the file still
 * matches).
 */
const maskAnchor = (text: string): string =>
  Array.from(maskSecrets(text)).slice(0, ANCHOR_MAX).join("");

/**
 * The first line of the new text that the old text does not already hold
 * (T2): context that stayed is no address. Masked, cut at 60 runes.
 * Nothing of a pure deletion, nor when every new line is an old one.
 */
function firstLineNova(raw: unknown, old: string): string | undefined {
  if (typeof raw !== "string" || raw === "") return undefined;
  const velhas = new Set(
    old.split("\n").map((l) => l.trim()).filter((l) => l !== ""),
  );
  const head = raw.length > ANCHOR_MAX * 64 ? raw.slice(0, ANCHOR_MAX * 64) : raw;
  let start = 0;
  for (;;) {
    const cut = head.indexOf("\n", start);
    const text = (cut === -1 ? head.slice(start) : head.slice(start, cut)).trim();
    if (text !== "" && !velhas.has(text)) return maskAnchor(text);
    if (cut === -1) return undefined;
    start = cut + 1;
  }
}

/**
 * The anchor of a call's input (T2): only an edit with an `old_string` — a
 * Write has none, and without a patch it opens at the start, where a new
 * file lives.
 */
function anchorOfInput(input: Record<string, unknown>): string | undefined {
  const old = input.old_string;
  if (typeof old !== "string" || old === "") return undefined;
  return firstLineNova(input.new_string, old);
}

/** The same, read off a result without a patch, whose own copy wins. */
function anchorOfResult(toolUseResult: unknown): string | undefined {
  const record = asRecord(toolUseResult);
  const old = record?.oldString;
  if (typeof old !== "string" || old === "") return undefined;
  return firstLineNova(record?.newString, old);
}

/**
 * One anchor per part of an edit result (T2): the first non-empty `+` line
 * of the part's own patch, masked — the change, not the context above it.
 * A part that only deleted has none, and the line stands alone. `null`
 * means no patch at all.
 */
function anchorParts(toolUseResult: unknown): (string | undefined)[] | null {
  const records = Array.isArray(toolUseResult)
    ? toolUseResult
    : [toolUseResult];
  let any = false;
  const parts = records.map((r) => {
    const hunks = asRecord(r)?.structuredPatch;
    if (!Array.isArray(hunks)) return undefined;
    for (const hunk of hunks) {
      const h = asRecord(hunk);
      const lines = Array.isArray(h?.lines) ? (h.lines as unknown[]) : [];
      for (const l of lines) {
        if (
          typeof l === "string" &&
          l.startsWith("+") &&
          l.slice(1).trim() !== ""
        ) {
          any = true;
          return maskAnchor(l.slice(1).trim());
        }
      }
    }
    return undefined;
  });
  return any ? parts : null;
}

/**
 * Where `old_string` sat in the file before the edit, when the result kept
 * no patch: the `originalFile` the result sometimes brings, counted by the
 * new lines before the point (an `old_string` that starts mid-line sits on
 * the line those breaks close). Nothing when either is missing or the text
 * is not found.
 */
function lineFromOriginal(
  toolUseResult: unknown,
  oldInput: string | undefined,
): number | undefined {
  const record = asRecord(toolUseResult);
  const original = record?.originalFile;
  const said = record?.oldString;
  const old =
    typeof said === "string" && said !== "" ? said : oldInput;
  if (
    typeof original !== "string" ||
    typeof old !== "string" ||
    old === ""
  )
    return undefined;
  const at = original.indexOf(old);
  if (at < 0) return undefined;
  let lines = 1;
  for (let i = 0; i < at; i++)
    if (original.charCodeAt(i) === 10) lines++;
  return lines;
}

/**
 * The id the harness gives a command it moved to the background, in the
 * result of the call that launched it. The end of that command is announced
 * later under the same id.
 */
export function backgroundTaskOf(toolUseResult: unknown): string | null {
  const result = asRecord(toolUseResult);
  // A Monitor is a command in the background under another field.
  const id =
    result?.backgroundTaskId ??
    (typeof result?.persistent === "boolean" ? result.taskId : undefined);
  return typeof id === "string" && id !== "" ? id : null;
}

/** What the call asked for, in a form worth reading. */
export function describeInput(
  tool: string,
  input: Record<string, unknown>,
  max = Number.POSITIVE_INFINITY,
): string {
  if (tool === "Write" && typeof input.content === "string") {
    return detailText(input.content, max);
  }
  if (
    (tool === "Edit" || tool === "MultiEdit") &&
    input.old_string !== undefined
  ) {
    return detailText(
      `${String(input.old_string)}\n-- vira --\n${String(input.new_string)}`,
      max,
    );
  }
  if (tool === "Bash" && typeof input.command === "string") {
    return detailText(input.command, max);
  }
  try {
    return detailText(JSON.stringify(input, null, 1), max);
  } catch {
    return "";
  }
}

function fileOf(input: Record<string, unknown>): string | undefined {
  const raw =
    input.file_path ?? input.filePath ?? input.path ?? input.notebook_path;
  return typeof raw === "string" && raw.trim() !== ""
    ? normalizePath(raw)
    : undefined;
}

function isToolUse(block: Block): boolean {
  return (
    (block.type === "tool_use" || block.type === "mcp_tool_use") &&
    typeof block.name === "string"
  );
}

function pushToolUse(
  fold: Fold,
  block: Block,
  ts: string | undefined,
  model: string | undefined,
  messageId: string | symbol,
): void {
  const input = block.input ?? {};
  const name = block.name ?? "";
  if (name === DECLARAR) {
    // Said to the panel, not done: no row. Only the session itself declares;
    // a sub-agent has a stream of its own.
    if (fold.stream === "main" && typeof block.id === "string")
      fold.declaring.set(block.id, {
        input,
        request: lastPrompt(fold),
        atMs: toEpochMs(ts),
      });
    return;
  }
  const summary = summarizeTool(name, input);
  const path = fileOf(input);
  const item: WorkItem = {
    id: `${fold.stream}:${fold.items.length}`,
    ts,
    kind: "tool",
    title: summary.title,
    status: "running",
    model,
    tool: name,
    file: summary.file ?? (path ? { path } : undefined),
    input: describeInput(name, input, fold.detailMax),
    output: "",
  };
  if (fold.openPrompt !== null) item.req = fold.openPrompt;
  if (summary.edit) {
    item.change = { added: 0, removed: 0, created: false };
    const anchor = anchorOfInput(input);
    if (anchor !== undefined) item.anchor = anchor;
    const old = input.old_string;
    if (typeof old === "string" && old !== "")
      fold.olds.set(item.id, old);
  }
  fold.items.push(item);
  if (DELEGATE_TOOLS.has(name) && typeof input.prompt === "string")
    item.delegation = input.prompt;
  if (RUN_TOOLS.has(name) && typeof input.command === "string")
    fold.commands.set(item.id, input.command);
  if (name === "Monitor" && asRecord(input.ws) !== null)
    fold.sockets.add(item.id);
  if (typeof block.id === "string") {
    item.toolUseId = block.id;
    fold.byToolUseId.set(block.id, item);
  }
  fold.pending.push({ item, messageId });
}

function pushToolResult(
  fold: Fold,
  block: Block,
  toolUseResult: unknown,
  atMs: number | null,
): void {
  const said = fold.declaring.get(block.tool_use_id ?? "");
  if (said !== undefined) {
    fold.declaring.delete(block.tool_use_id ?? "");
    if (block.is_error === true) return;
    const { request } = said;
    if (request !== undefined) {
      const dito = declarar(request.declarado, said.input, said.atMs);
      // Said after the turn's end: the host is back at the same request (an
      // agent of it ended, a watch woke it). It is open again until the next
      // end, so no number ever moves on a request that reads as stopped.
      if (
        dito !== request.declarado &&
        request.status !== "running" &&
        request === lastPrompt(fold)
      ) {
        request.status = "running";
        request.unanswered = undefined;
        fold.openPrompt = request.id;
        fold.promptFailed = false;
      }
      request.declarado = dito;
    }
    darNotas(fold.notas, said.input);
    return;
  }
  const item =
    typeof block.tool_use_id === "string"
      ? fold.byToolUseId.get(block.tool_use_id)
      : undefined;
  if (!item) return;
  // A result that arrives late wins over the interruption it was given.
  item.status = block.is_error === true ? "error" : "done";
  if (atMs !== null) item.resultMs = atMs;
  fold.pending = fold.pending.filter((call) => call.item !== item);
  item.output = detailText(resultText(block.content), fold.detailMax);
  const backgroundTask = backgroundTaskOf(toolUseResult);
  if (backgroundTask !== null) {
    fold.background.set(backgroundTask, item);
    fold.taskIds.add(backgroundTask);
    registerChild(fold, backgroundTask);
    const result = asRecord(toolUseResult);
    const output = result?.backgroundOutputPath;
    item.backgroundTask = {
      id: backgroundTask,
      ...(typeof output === "string" && output !== "" ? { output } : {}),
      ...(atMs === null ? {} : { answeredMs: atMs }),
    };
    if (fold.sockets.delete(item.id) && atMs !== null)
      item.backgroundTask.heldUntilMs =
        result?.persistent === true || typeof result?.timeoutMs !== "number"
          ? Number.POSITIVE_INFINITY
          : atMs + result.timeoutMs;
  }
  if (DELEGATE_TOOLS.has(item.tool ?? "")) {
    const result = asRecord(toolUseResult);
    const agentId = result?.agentId;
    if (typeof agentId === "string" && agentId !== "") {
      item.agentId = agentId;
      // The launch the transcript only proves through this placeholder is a
      // child of the request it was made under: its hand-back (or notice)
      // ends it, wherever that lands.
      if (result?.isAsync === true || result?.status === "async_launched")
        registerChild(fold, agentId);
    }
    // A background launch answers at once with "async_launched": the call's
    // result is not the agent's work, so the row reads as the agent runs.
    if (result?.isAsync === true || result?.status === "async_launched") {
      item.asyncLaunch = true;
      item.title = `Agent(${item.title
        .replace(/^Delegou a um sub-agente$/, "sub-agente")
        .replace(/^Delegou /, "")})`;
    }
  }
  if (item.tool === "TaskStop" && block.is_error !== true) {
    const taskId = asRecord(toolUseResult)?.task_id;
    if (typeof taskId === "string" && taskId !== "" && atMs !== null) {
      fold.signals.push({ kind: "task-stop", taskId, atMs });
      markEnd(fold, taskId, "stopped");
      closeChild(fold, taskId);
    }
  }
  const stats = item.change ? patchStats(toolUseResult) : null;
  const parts = item.change ? patchParts(toolUseResult) : null;
  if (item.change && stats) {
    const created = isCreate(toolUseResult);
    // A file the harness just created comes back with an empty patch: its
    // lines are the ones written.
    const content = asRecord(
      Array.isArray(toolUseResult) ? toolUseResult[0] : toolUseResult,
    )?.content;
    item.change = {
      added: created && stats.added === 0 ? lineCount(content) : stats.added,
      removed: stats.removed,
      created,
    };
    if (stats.line !== undefined)
      item.file = { ...(item.file ?? { path: "" }), line: stats.line };
    if (parts)
      item.patch = parts.map(
        (part) => [part.line ?? null, part.added, part.removed],
      );
    // The patch's own anchors win: the change, not the context above it (T2).
    const anchors = anchorParts(toolUseResult);
    if (anchors) {
      delete item.anchor;
      item.anchors = anchors;
    }
  } else if (item.change) {
    // No patch in the result (half of the real ones): where old_string sat.
    const at = lineFromOriginal(toolUseResult, fold.olds.get(item.id));
    if (at !== undefined) item.lineFrom = at;
    const nova = anchorOfResult(toolUseResult);
    if (nova !== undefined) item.anchor = nova;
  }
  if (item.change) fold.olds.delete(item.id);
}

/** The newest request read, whether or not its turn is over. */
function lastPrompt(fold: Fold): WorkItem | undefined {
  for (let i = fold.items.length - 1; i >= 0; i--)
    if (fold.items[i].kind === "prompt") return fold.items[i];
  return undefined;
}

/** The request the turn is working on, when the fold has one. */
function promptItem(fold: Fold): WorkItem | null {
  // The honest per-request states belong to the session the person drives
  // (the main stream): a sub-agent's own prompt is the delegation text
  // replayed, and its row keeps the plain shape it always had.
  if (fold.stream !== "main" || fold.openPrompt === null) return null;
  return fold.items.find((item) => item.id === fold.openPrompt) ?? null;
}

/** Children of a request the transcript still has out in the background. */
export function childrenOut(fold: Fold, requestId: string): number {
  let out = 0;
  for (const owner of fold.children.values()) if (owner === requestId) out++;
  return out;
}

/** A child of the request the turn is on is out: tie it, so its end gates the request. */
function registerChild(fold: Fold, id: string): void {
  if (id === "" || fold.children.has(id)) return;
  fold.children.set(id, fold.openPrompt ?? "");
}

/**
 * How a command left in the background ended, said on its own row: the call's
 * answer was only "launched", and a check there would call a failure done.
 */
function markEnd(fold: Fold, taskId: string, status: string): void {
  const call = fold.background.get(taskId) ?? fold.unannounced.get(taskId);
  if (call === undefined) return;
  if (status === "failed") call.status = "error";
  else if (STOPPED.has(status)) call.status = "interrupted";
}

/** A notice or a stop closed a child, wherever in the transcript it lands. */
function closeChild(fold: Fold, taskId: string): void {
  if (taskId === "") return;
  fold.background.delete(taskId);
  // The announcement came after all.
  fold.unannounced.delete(taskId);
  const owner = fold.children.get(taskId);
  fold.children.delete(taskId);
  if (owner === undefined) return;
  const row = fold.items.find((item) => item.id === owner);
  if (row === undefined || row.bgPending !== true) return;
  if (childrenOut(fold, owner) > 0) return;
  row.bgPending = undefined;
  row.status = "done";
}

/**
 * The process of a command, or of a launched agent, is gone and the harness
 * said nothing: it is over all the same, and holds no request any more.
 */
export function endUnannounced(fold: Fold, id: string): void {
  const call = fold.background.get(id);
  if (call === undefined && !fold.children.has(id)) return;
  closeChild(fold, id);
  if (call !== undefined) fold.unannounced.set(id, call);
}

/** A command given as over whose process is there after all is out again. */
export function backAlive(fold: Fold, id: string): void {
  const call = fold.unannounced.get(id);
  if (call === undefined) return;
  fold.unannounced.delete(id);
  fold.background.set(id, call);
}

/**
 * The open request takes its honest ending: an API error beats an
 * interruption, both beat a reply that came. The turn's own end calls it
 * here (`answered`); a next request calls it on arrival: a window that
 * closed with no turn over it ended with no reply, and reads as such.
 * Answered with a child of the request still out is not done: the request
 * keeps running (with `bgPending`) until the last of its children closes.
 */
function settleOpenPrompt(fold: Fold, answered: boolean): void {
  const open = promptItem(fold);
  fold.openPrompt = null;
  if (open === null || open.status === "done") return;
  if (fold.promptFailed) {
    open.status = "error";
    return;
  }
  if (open.status !== "running") return;
  if (!answered) {
    open.unanswered = true;
    open.status = "done";
    return;
  }
  if (childrenOut(fold, open.id) > 0) {
    open.bgPending = true;
    return;
  }
  open.status = "done";
}

/** Calls still waiting whose message is not `own` never get their result: the stream went on past them. */
function interruptOtherMessages(fold: Fold, own?: string | symbol): void {
  const kept: PendingCall[] = [];
  for (const call of fold.pending) {
    if (own === undefined || call.messageId !== own)
      call.item.status = "interrupted";
    else kept.push(call);
  }
  fold.pending = kept;
}

/** The model spoke again, or the person asked again: the note that the turn was interrupted is behind. */
function movePastInterrupt(fold: Fold, what: "none" | "request"): void {
  fold.afterModel = what;
  fold.signals = fold.signals.filter((s) => s.kind !== "interrupted-notice");
}

function readCarimbo(
  fold: Fold,
  ts: string | undefined,
  spoken: boolean,
): number | null {
  const atMs = toEpochMs(ts);
  if (atMs !== null) {
    fold.lastLineMs = atMs;
    if (spoken && (fold.newestSpokenMs === null || atMs > fold.newestSpokenMs))
      fold.newestSpokenMs = atMs;
  }
  return atMs;
}

export function pushLine(fold: Fold, line: string): void {
  const parsed = parseTranscriptLine(line);
  if (parsed.kind === "noise") return;
  const atMs = readCarimbo(
    fold,
    parsed.ts,
    parsed.kind === "prompt" ||
      (parsed.kind === "turn" &&
        parsed.role === "assistant" &&
        parsed.isMeta !== true),
  );
  if (parsed.kind === "prompt") {
    if (fold.firstPrompt === null) fold.firstPrompt = parsed.text;
    // The previous request is over the moment a new one arrives: its honest
    // ending, by what happened in its segment. Only the main stream's
    // requests get outcomes; sub-agent prompts keep the plain shape. A
    // window closed by the next request alone is closed unanswered.
    if (fold.stream === "main") settleOpenPrompt(fold, false);
    interruptOtherMessages(fold);
    movePastInterrupt(fold, "request");
    const item = {
      id: `${fold.stream}:${fold.items.length}`,
      requestKey: requestKeyOf(fold, parsed),
      ts: parsed.ts,
      kind: "prompt",
      title: `Pedido: ${requestTitle(parsed.text)}`,
      // Only the person's own requests (the main stream) live with an open
      // state; a sub-agent's replayed prompt keeps the plain shape.
      status: fold.stream === "main" ? "running" : "done",
      input: detailText(parsed.text, fold.detailMax),
      output: "",
    } satisfies WorkItem;
    fold.items.push(item);
    if (fold.stream === "main") {
      fold.openPrompt = item.id;
      fold.promptFailed = false;
    }
    return;
  }
  if (parsed.kind === "notice") {
    if (parsed.notice === "interrupted") {
      interruptOtherMessages(fold);
      fold.afterModel = "interrupted";
      fold.interruptions++;
      const open = promptItem(fold);
      if (open !== null && open.status === "running")
        open.status = "interrupted";
      if (atMs !== null)
        fold.signals.push({ kind: "interrupted-notice", atMs });
    } else {
      // A note without a status is an event of a Monitor that goes on.
      if (
        parsed.notice === "task-notification" &&
        (parsed.status === "" || parsed.status === "running")
      )
        return;
      // A command this stream left in the background is over: nothing of it
      // is out any more. The same id closes the child of the request that
      // launched it, and re-settles a request held for it, whatever the
      // notice's shape and wherever in the transcript it landed.
      markEnd(fold, parsed.taskId, parsed.status);
      closeChild(fold, parsed.taskId);
      // The hand-back is a sub-agent's end told in the report's own frame:
      // the same word the fold speaks for a completed notice.
      if (
        atMs !== null &&
        parsed.taskId !== "" &&
        (STOPPED.has(parsed.status) ||
          parsed.status === "failed" ||
          parsed.status === "completed" ||
          parsed.notice === "handback")
      ) {
        fold.signals.push({
          kind: STOPPED.has(parsed.status)
            ? "notice-stopped"
            : parsed.status === "failed"
              ? "notice-failed"
              : "notice-completed",
          taskId: parsed.taskId,
          atMs,
        });
      }
    }
    return;
  }
  if (parsed.role === "assistant") {
    const messageId = parsed.messageId ?? Symbol("message");
    if (parsed.isMeta !== true) {
      // A line the harness injected (isMeta) is not the model going on.
      interruptOtherMessages(fold, messageId);
      movePastInterrupt(fold, "none");
      // The host going on after its turn's end reopens the request it held
      // for its children (work after an end is work, measured in pairs of
      // turn ends): the next end settles it again.
      if (fold.stream === "main" && fold.openPrompt === null) {
        const row = lastPrompt(fold);
        if (row?.bgPending === true) {
          row.bgPending = undefined;
          fold.openPrompt = row.id;
        }
      }
    }
    // An API error (quota, outage) is not speech: the request it belongs to
    // failed, whatever the line looks like.
    if (parsed.apiError === true) {
      // Said with or without a request in the fold: a read that starts from
      // the end of a long transcript may not hold the request that failed.
      fold.promptFailed = true;
      if (
        atMs !== null &&
        (fold.ultimoErroMs === null || atMs > fold.ultimoErroMs)
      )
        fold.ultimoErroMs = atMs;
      const open = promptItem(fold);
      if (open !== null) open.status = "error";
    }
    if (parsed.model) fold.model = parsed.model;
    if (parsed.stopReason) {
      fold.lastStopReason = parsed.stopReason;
      // The turn ended of itself: the request that opened it was answered,
      // for its children as much as for itself. The end arrives in pairs of
      // lines: the first settles, the second finds no open request.
      if (fold.stream === "main" && TURN_OVER.has(parsed.stopReason))
        settleOpenPrompt(fold, true);
    }
    for (const block of parsed.blocks) {
      if (
        block.type === "text" &&
        typeof block.text === "string" &&
        block.text.trim()
      ) {
        const said: WorkItem = {
          id: `${fold.stream}:${fold.items.length}`,
          ts: parsed.ts,
          kind: "say",
          title: `Disse ${titleText(block.text)}`,
          status: "done",
          model: parsed.model,
          input: detailText(block.text, fold.detailMax),
          output: "",
        };
        if (fold.openPrompt !== null) said.req = fold.openPrompt;
        fold.items.push(said);
      } else if (isToolUse(block)) {
        pushToolUse(fold, block, parsed.ts, parsed.model, messageId);
      }
    }
    return;
  }
  for (const block of parsed.blocks) {
    if (block.type === "tool_result")
      pushToolResult(fold, block, parsed.toolUseResult, atMs);
  }
}

export function hasRunningTools(fold: Fold): boolean {
  return fold.items.some(
    (item) => item.kind === "tool" && item.status === "running",
  );
}

export function hasInterruptedCall(fold: Fold): boolean {
  return fold.items.some(
    (item) =>
      item.kind === "tool" &&
      item.status === "interrupted" &&
      // A command that was stopped in the background is not the turn cut.
      item.backgroundTask === undefined,
  );
}

/**
 * The run of identical failing calls that ends at the newest row of the
 * fold: same tool and same input, every one answered with an error, back to
 * the first that differs. The newest row itself has to be one of them — a
 * run anything else closed is over. With `requestId`, only the calls of
 * that request are looked at. Measured on 221 real conversations (24/12):
 * no run of identical calls with an error ever reached 2, so from 3 on
 * (LOOP_MINIMO, semaforo) it is a loop, not the work.
 */
export function loopDeFalhas(fold: Fold, requestId?: string | null): number {
  const items = fold.items;
  let start = 0;
  if (requestId !== undefined && requestId !== null) {
    const at = items.findIndex((item) => item.id === requestId);
    if (at === -1) return 0;
    start = at + 1;
  }
  const last = items[items.length - 1];
  if (last === undefined || last.kind !== "tool" || last.status !== "error")
    return 0;
  let run = 0;
  for (let i = items.length - 1; i >= start; i--) {
    const item = items[i];
    // The model's word between two attempts says nothing of the run (H12):
    // another tool, another input, a success or the person's next prompt is
    // what breaks it.
    if (item.kind === "say") continue;
    if (item.kind !== "tool" || item.status !== "error") break;
    if (item.tool !== last.tool || item.input !== last.input) break;
    run++;
  }
  return run;
}

/**
 * The model's last line ended its turn, nothing opened another since, and
 * no tool call is still waiting for a result.
 */
export function isSettled(fold: Fold): boolean {
  return (
    TURN_OVER.has(fold.lastStopReason ?? "") &&
    fold.afterModel === "none" &&
    !hasRunningTools(fold)
  );
}

/**
 * With nothing here to say whether a stream is alive (another machine, a
 * system without `/proc`), past this long without a sign it says so.
 */
export const IDLE_SECONDS = 60 * 60;

/**
 * Seconds since the newest of the last line read and the file's last write.
 * 0 when neither is known: a stream nothing is known about is never idle.
 */
export function streamIdleSeconds(
  lastLineMs: number | null,
  fileMtimeMs: number | null,
  nowMs: number,
): number {
  const newest = Math.max(lastLineMs ?? 0, fileMtimeMs ?? 0);
  if (newest === 0) return 0;
  return Math.max(0, (nowMs - newest) / 1000);
}

export type AgentState = {
  status: "done" | "error" | "interrupted" | "running";
  /**
   * The agent ended its turn and has a command of its own still out in the
   * background: it is waiting to be woken, not working. Only with `running`.
   */
  waiting?: true;
  /** What decided it: the kind of the signal that won, `turn-over`, `background`, or `none`. */
  why: "turn-over" | "background" | AgentSignal["kind"] | "none";
};

/** A line of the agent written this long after a signal shows it went on: the signal no longer counts. */
export const RESUME_GRACE_MS = 60_000;

const STOP_KINDS = new Set<AgentSignal["kind"]>([
  "interrupted-notice",
  "notice-stopped",
  "task-stop",
]);
/** Ties go to the kind that says the least: a stop beats an end, an end beats the meta file. */
const SIGNAL_RANK: Record<AgentSignal["kind"], number> = {
  "interrupted-notice": 0,
  "notice-stopped": 1,
  "task-stop": 2,
  "notice-failed": 3,
  "notice-completed": 4,
  "meta-finished": 5,
};

/**
 * The agent ended its turn with a command of its own still out in the
 * background: the harness keeps it to wake it when one of them is over.
 * Measured 20/12 on a real session: a background agent closed its turn
 * saying a watcher would wake it, stayed alive 50 minutes, and worked again
 * when the coordinator wrote to it.
 */
const waitingOnBackground = (fold: Fold): boolean =>
  fold.background.size > 0 && fold.pending.length === 0;

/**
 * Where a sub-agent stands, from its transcript and every signal about it.
 * Never stored: derived again at each publication, so an agent that resumes
 * goes back to running the moment its transcript says so. A signal only
 * counts while the agent has not gone on past it: a line of the model, or a
 * new request, more than a minute after it voids it. A result the harness
 * writes late says nothing about the agent, so it does not.
 *
 * `closed` is the harness's own word that it closed the agent (`finished` in
 * the agent's meta file). A turn that ended over commands still out in the
 * background is not that: while the harness has not closed the agent, it
 * reads as running and waiting, whatever notice of a turn's end came before.
 */
export function deriveAgentState(
  fold: Fold,
  signals: readonly AgentSignal[],
  closed = false,
): AgentState {
  const waiting = !closed && waitingOnBackground(fold);
  if (isSettled(fold) && !waiting) return { status: "done", why: "turn-over" };
  const newest = fold.newestSpokenMs;
  let latest: AgentSignal | null = null;
  for (const signal of signals) {
    if (newest !== null && newest > signal.atMs + RESUME_GRACE_MS) continue;
    if (
      !latest ||
      signal.atMs > latest.atMs ||
      (signal.atMs === latest.atMs &&
        SIGNAL_RANK[signal.kind] < SIGNAL_RANK[latest.kind])
    )
      latest = signal;
  }
  const going: AgentState = waiting
    ? { status: "running", why: "background", waiting: true }
    : { status: "running", why: "none" };
  if (!latest) return going;
  if (STOP_KINDS.has(latest.kind))
    return { status: "interrupted", why: latest.kind };
  if (latest.kind === "notice-failed")
    return { status: "error", why: latest.kind };
  if (waiting) return going;
  if (latest.kind === "notice-completed")
    return { status: "done", why: latest.kind };
  return hasInterruptedCall(fold) || fold.interruptions > 0
    ? { status: "interrupted", why: latest.kind }
    : { status: "done", why: latest.kind };
}

/** Files changed in this fold, with the totals of every edit to each. */
export type ChangedFile = {
  path: string;
  name: string;
  added: number;
  removed: number;
  created: boolean;
  /** Newest item that touched it: what a click opens. */
  last: WorkItem;
};

export function changedFiles(items: WorkItem[]): ChangedFile[] {
  const byPath = new Map<string, ChangedFile>();
  for (const item of items) {
    if (!item.file || !item.change) continue;
    const path = item.file.path;
    const existing = byPath.get(path);
    if (existing) {
      existing.added += item.change.added;
      existing.removed += item.change.removed;
      existing.created = existing.created || item.change.created;
      existing.last = item;
    } else {
      byPath.set(path, {
        path,
        name: basename(path),
        added: item.change.added,
        removed: item.change.removed,
        created: item.change.created,
        last: item,
      });
    }
  }
  return [...byPath.values()];
}

/** One sub-agent on stage: its rows, under the delegation that launched it. */
export type Stage = {
  /** Sub-agent id. */
  agent: string;
  /** Item id of the delegation (`Agent` call), or null until it is tied. */
  delegation: string | null;
  /** The delegation's text without its verb, or `Sub-agente <8 hex>`. */
  title: string;
  status: ItemStatus;
  /** Whole hours without a line in the agent's stream, when `stale`. */
  staleHours?: number;
  /** `stale` by the clock alone: nothing here can say whether it is alive. */
  unproved?: true;
  /** Of what runs: when it last gave a sign, in epoch ms. */
  quietSince?: number;
  /** Running, with its turn over: it waits for a command it left in the background. */
  waiting?: true;
  /** Model of the sub-agent's newest row that names one. */
  model?: string;
  /** The agent's rows, in the order they arrived. */
  items: WorkItem[];
  changes: ChangedFile[];
  /**
   * Set when the card is not a sub-agent's but a worker's: work the SESSION
   * left running outside its turn (lib/workers.ts builds these).
   */
  worker?: Worker;
};

/**
 * A worker: what the session's own work in the background is called on its
 * card. Owner, 20/12 07:2x: "o Sendo feito agora não aparece mais os agentes
 * em execução e o que eles estão fazendo e seus nomes aleatórios".
 */
export type Worker = {
  /**
   * `task`: a command of the session the harness still has in the background.
   * `executor`: an AI session of its own that a tool of the session launched,
   * alive now (or alive earlier in this reading, once it is over).
   */
  kind: "task" | "executor";
  /** The harness's id of the background task (`task`). */
  taskId?: string;
  /** Carimbo of the call that launched it: the card's clock runs from there. */
  since?: string;
  /** The last line the task printed, live (`task`, when it printed one). */
  output?: string;
  /** Its process: the id it went by before its session was known. */
  pid?: number;
  /** The sub-agent that launched it, when it was not the session itself. */
  owner?: string;
  /** The executor's own session, when the harness says which (`executor`). */
  session?: string;
};

/** What the feed derived for a sub-agent: its state and, when `stale`, for how long. */
export type AgentView = {
  status: ItemStatus;
  staleHours?: number;
  unproved?: true;
  quietSince?: number;
  /** The agent ended its turn and waits for a command of its own in the background. */
  waiting?: true;
};

/** `agent-ae0f48925f8d67260` and `exec-ae0f4892-…` read as `ae0f4892`. */
export function shortAgent(agent: string): string {
  return agent.replace(/^(?:agent|exec)-/, "").slice(0, 8);
}

/**
 * Groups the sub-agent rows by agent. Tied to a delegation, a stage has its
 * status, since the feed already makes the delegation follow the sub-agent;
 * not tied, it has the state the feed derived for the agent.
 * Running stages come first, then the oldest.
 */
export function buildStages(
  items: readonly WorkItem[],
  stateOf: (agent: string) => AgentView,
): Stage[] {
  const byId = new Map<string, WorkItem>();
  for (const item of items) byId.set(item.id, item);
  const stages = new Map<string, Stage>();
  for (const item of items) {
    const agent = item.agent;
    if (agent === undefined) continue;
    let stage = stages.get(agent);
    if (!stage) {
      const delegation = item.parent ?? null;
      const call = delegation === null ? undefined : byId.get(delegation);
      const view: AgentView = call
        ? {
            status: call.status,
            staleHours: call.staleHours,
            unproved: call.unproved,
            quietSince: call.quietSince,
            waiting: call.waiting,
          }
        : stateOf(agent);
      const status = view.status;
      const staleHours = view.staleHours;
      stage = {
        agent,
        delegation,
        title: call
          ? call.title.replace(/^Delegou /, "")
          : `Sub-agente ${shortAgent(agent)}`,
        status,
        items: [],
        changes: [],
      };
      if (status === "stale" && staleHours !== undefined)
        stage.staleHours = staleHours;
      if (status === "stale" && view.unproved === true) stage.unproved = true;
      if (view.quietSince !== undefined)
        stage.quietSince = view.quietSince;
      if (status === "running" && view.waiting === true) stage.waiting = true;
      stages.set(agent, stage);
    }
    if (item.model !== undefined) stage.model = item.model;
    stage.items.push(item);
  }
  const ordered = [...stages.values()];
  for (const stage of ordered) stage.changes = changedFiles(stage.items);
  // ISO timestamps with the same zone sort as plain strings.
  const firstTs = (stage: Stage) => stage.items[0]?.ts ?? "";
  ordered.sort((a, b) => {
    const running = (stage: Stage) => stage.status === "running";
    if (running(a) !== running(b)) return running(a) ? -1 : 1;
    return firstTs(a) < firstTs(b) ? -1 : firstTs(a) > firstTs(b) ? 1 : 0;
  });
  // Two agents under one delegation, or two delegations described the same
  // way, would read as one card: the id's first characters tell them apart.
  const sameTitle = new Map<string, number>();
  for (const stage of ordered)
    sameTitle.set(stage.title, (sameTitle.get(stage.title) ?? 0) + 1);
  for (const stage of ordered) {
    if ((sameTitle.get(stage.title) ?? 0) > 1)
      stage.title = `${stage.title} · ${shortAgent(stage.agent)}`;
  }
  return ordered;
}

/**
 * What a sub-agent is doing now, for its card: the call it is still waiting
 * for, else the newest thing it did or said. Never a request: that is what
 * it was asked, not what it does. An agent that ended its turn shows what it
 * said last (measured 20/12: "o vigia me acorda"), which is where it says
 * what it is waiting for.
 */
export function stageAction(stage: Pick<Stage, "items">): WorkItem | undefined {
  const { items } = stage;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === "tool" && item.status === "running") return item;
  }
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind !== "prompt") return item;
  }
  return undefined;
}
