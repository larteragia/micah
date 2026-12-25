/**
 * One line of a Claude Code session transcript (JSONL) into a typed record.
 *
 * Only the exact `type` counts: lines such as `api-request-blob` also carry a
 * `message.content[]` with `tool_use` blocks, and counting those would show
 * every action twice.
 */

import { isClaudeSessionId } from "@/modules/terminal/lib/claudeResume";

export type Block = {
  type: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
  text?: string;
};

/** What the harness wrote in the user's voice about a sub-agent, not the person. */
export type TaskNotice = {
  kind: "notice";
  /** `task-notification`, or the hand-back of a sub-agent's report. */
  notice: "task-notification" | "handback";
  /** `<task-id>`, which the harness writes without the `agent-` prefix. */
  taskId: string;
  /** `<status>`: `completed`, `stopped`, or whatever else the harness says. */
  status: string;
  toolUseId?: string;
  ts?: string;
};

export type ParsedLine =
  | { kind: "noise" }
  | {
      kind: "prompt";
      text: string;
      ts?: string;
      messageId?: string;
      /** The line's own `uuid`: what names the request on disk. */
      uuid?: string;
    }
  | TaskNotice
  | { kind: "notice"; notice: "interrupted"; ts?: string }
  | {
      kind: "turn";
      role: "assistant" | "user";
      /** `message.id`: the lines of one message share it, a line without one is a message of its own. */
      messageId?: string;
      /** A line the harness injected, as if the person or the model had said it. */
      isMeta?: true;
      /** The harness says this line is an API error (quota, outage), not speech. */
      apiError?: true;
      model?: string;
      stopReason?: string;
      blocks: Block[];
      toolUseResult?: unknown;
      ts?: string;
    };

export type RawRecord = Record<string, unknown>;

/**
 * How the harness signs a line of its own (an API error, a notice it writes
 * as if the model had said it). No model produced it, so it names none: read
 * as a model, it would replace the name of the one that answers the session
 * with a placeholder (measured 19/12 in real transcripts, after every API
 * error).
 */
export const HARNESS_MODEL = "<synthetic>";

export function asRecord(value: unknown): RawRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as RawRecord)
    : null;
}

export function asBlocks(content: unknown): Block[] | null {
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (!Array.isArray(content)) return null;
  const blocks: Block[] = [];
  for (const item of content) {
    const r = asRecord(item);
    if (!r) continue;
    const block: Block = { type: typeof r.type === "string" ? r.type : "" };
    if (typeof r.id === "string") block.id = r.id;
    if (typeof r.name === "string") block.name = r.name;
    const input = asRecord(r.input);
    if (input) block.input = input;
    if (typeof r.tool_use_id === "string") block.tool_use_id = r.tool_use_id;
    if (r.content !== undefined && r.content !== null)
      block.content = r.content;
    if (typeof r.is_error === "boolean") block.is_error = r.is_error;
    if (typeof r.text === "string") block.text = r.text;
    blocks.push(block);
  }
  return blocks;
}

function meta(root: RawRecord, key: "timestamp" | "cwd"): string | undefined {
  const value = root[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * Carimbo with at most three decimal places, everywhere: it is what
 * `Date.parse` is guaranteed to read and what sorts correctly as text.
 */
export function normalizeTs(ts: string): string {
  return ts.replace(/(\.\d{3})\d+(?=Z$|[+-]\d\d:?\d\d$)/, "$1");
}

/** Epoch milliseconds of a transcript carimbo; null when absent or invalid. */
export function toEpochMs(ts: string | undefined): number | null {
  if (ts === undefined) return null;
  const ms = Date.parse(normalizeTs(ts));
  return Number.isNaN(ms) ? null : ms;
}

const HARNESS_NOTICE =
  /^(?:<(?:task-notification|command-[a-z-]+|local-command-[a-z-]+|bash-[a-z-]+|artifact[a-z-]*|ide_opened_file|local-command-stdout|env)\b|\[Request interrupted by user[^\]]*\]|\[SYSTEM NOTIFICATION - NOT USER INPUT\])/;

/**
 * The preamble the harness opens with when it delivers the end of a
 * background task to the sub-agent that launched it.
 */
const SYSTEM_NOTE = "[SYSTEM NOTIFICATION - NOT USER INPUT]";

/**
 * The frame the harness puts a sub-agent's report in when the session was
 * mid-turn at the delivery: a meta line naming the session that sent it.
 * Measured 23/12 on a live session (id sintetico aqui: 0b2c3d4e5f607182,
 * 02:41:32Z): the
 * only shape of an agent's end that opens no `<task-notification>`, so
 * without it an ended agent stays in the background box.
 */
const HANDBACK_MARK = "[Subagent hand-back]";
const AGENT_MESSAGE_FROM = /<agent-message from="([A-Za-z0-9_-]+)">/;

/**
 * True for a user line the harness wrote itself (a task notification, a slash
 * command echo, the note that the person interrupted the turn): it is not
 * something the person asked.
 */
export function isHarnessNotice(text: string): boolean {
  return HARNESS_NOTICE.test(text.trimStart());
}

/** Text a person typed, as opposed to a block the harness injected. */
export function promptText(blocks: Block[]): string {
  const parts: string[] = [];
  for (const b of blocks) {
    if (b.type === "text" && typeof b.text === "string" && b.text.trim()) {
      parts.push(b.text.trim());
    }
  }
  return parts.join("\n");
}

export function hasToolResult(blocks: Block[]): boolean {
  return blocks.some((b) => b.type === "tool_result");
}

function tag(text: string, name: string): string | undefined {
  const found = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text);
  const value = found?.[1]?.trim();
  return value === undefined || value === "" ? undefined : value;
}

/** The harness's end-of-agent note, when the text is one. */
function taskNotice(text: string, ts: string | undefined): TaskNotice | null {
  if (!text.startsWith("<task-notification>")) return null;
  const notice: TaskNotice = {
    kind: "notice",
    notice: "task-notification",
    taskId: tag(text, "task-id") ?? "",
    status: tag(text, "status") ?? "",
    ts,
  };
  const toolUseId = tag(text, "tool-use-id");
  if (toolUseId !== undefined) notice.toolUseId = toolUseId;
  return notice;
}

/**
 * The end of a background task, as the harness delivers it to the sub-agent
 * that launched it: a line signed `isMeta` that opens with the harness's
 * preamble, the note a few lines in. Measured 23/12 over every transcript of a
 * machine: 28 of commands and one of a sub-agent that a sub-agent launched.
 *
 * The report of a sub-agent the session itself launched comes as the other
 * meta shape, the hand-back: it names no `<task-notification>`, and is what
 * closes a launch the transcript only proves through its async placeholder.
 */
function taskEvent(text: string, ts: string | undefined): TaskNotice | null {
  if (!text.startsWith(SYSTEM_NOTE)) {
    const from = AGENT_MESSAGE_FROM.exec(text);
    if (from === null || !text.includes(HANDBACK_MARK)) return null;
    return {
      kind: "notice",
      notice: "handback",
      taskId: from[1],
      status: "handback",
      ts,
    };
  }
  const at = text.indexOf("<task-notification>");
  if (at === -1) return null;
  return taskNotice(text.slice(at), ts);
}

/**
 * The end of a background task of the session itself, as the harness records
 * it when the session was mid-turn at the delivery: a queued-command
 * attachment whose prompt carries the note. Measured 22/12 on a real
 * session: every task whose note landed only here (never as a user line)
 * stayed in the background box forever, because the parser dropped the
 * attachment line as noise. The prompt opens with the note today, but the
 * preamble lesson of the meta line applies, so the tag is looked up.
 *
 * The hand-back of a sub-agent's report lands here too, queued under
 * `prompt` with the frame opening the text (measured 23/12, five of them on
 * the live session): the same note, so the same reading.
 */
function attachmentNotice(
  root: RawRecord,
  ts: string | undefined,
): TaskNotice | null {
  const attachment = asRecord(root.attachment);
  if (attachment === null || attachment === undefined) return null;
  const prompt = attachment.prompt;
  const text = typeof prompt === "string" ? prompt : "";
  if (attachment.commandMode === "task-notification") {
    const at = text.indexOf("<task-notification>");
    if (at === -1) return null;
    return taskNotice(text.slice(at), ts);
  }
  const from = AGENT_MESSAGE_FROM.exec(text);
  if (from === null || !text.includes(HANDBACK_MARK)) return null;
  return {
    kind: "notice",
    notice: "handback",
    taskId: from[1],
    status: "handback",
    ts,
  };
}

export function parseTranscriptLine(line: string): ParsedLine {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith("{")) return { kind: "noise" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      trimmed.charCodeAt(0) === 0xfeff ? trimmed.slice(1) : trimmed,
    );
  } catch {
    return { kind: "noise" };
  }
  const root = asRecord(parsed);
  if (!root) return { kind: "noise" };
  if (root.type === "attachment") {
    const rawTs = meta(root, "timestamp");
    const notice = attachmentNotice(
      root,
      rawTs === undefined ? undefined : normalizeTs(rawTs),
    );
    return notice ?? { kind: "noise" };
  }
  if (root.type !== "user" && root.type !== "assistant")
    return { kind: "noise" };
  // The summary the harness writes when it compacts the conversation, signed
  // as a user's line with no isMeta: not a request, and the one open goes on.
  if (root.isCompactSummary === true) return { kind: "noise" };
  const message = asRecord(root.message);
  if (!message) return { kind: "noise" };
  const blocks = asBlocks(message.content);
  if (!blocks) return { kind: "noise" };
  const rawTs = meta(root, "timestamp");
  const ts = rawTs === undefined ? undefined : normalizeTs(rawTs);
  const messageId =
    typeof message.id === "string" && message.id !== ""
      ? message.id
      : undefined;

  if (root.type === "user" && !hasToolResult(blocks)) {
    const text = promptText(blocks);
    const event = root.isMeta === true ? taskEvent(text, ts) : null;
    if (event) return event;
    if (root.isMeta !== true) {
      const notice = taskNotice(text, ts);
      if (notice) return notice;
      if (text !== "" && !isHarnessNotice(text)) {
        const prompt: ParsedLine = { kind: "prompt", text, ts };
        if (messageId !== undefined) prompt.messageId = messageId;
        if (isClaudeSessionId(root.uuid)) prompt.uuid = root.uuid;
        return prompt;
      }
      if (text.startsWith("[Request interrupted by user"))
        return { kind: "notice", notice: "interrupted", ts };
    }
  }

  const role = message.role === "assistant" ? "assistant" : "user";
  const turn: ParsedLine = {
    kind: "turn",
    role,
    blocks,
    ts,
  };
  if (messageId !== undefined)
    (turn as { messageId?: string }).messageId = messageId;
  if (root.isMeta === true) (turn as { isMeta?: true }).isMeta = true;
  if (root.isApiErrorMessage === true)
    (turn as { apiError?: true }).apiError = true;
  if (role === "assistant") {
    if (
      typeof message.model === "string" &&
      message.model !== "" &&
      message.model !== HARNESS_MODEL
    ) {
      (turn as { model?: string }).model = message.model;
    }
    if (typeof message.stop_reason === "string") {
      (turn as { stopReason?: string }).stopReason = message.stop_reason;
    }
  } else if (root.toolUseResult !== undefined) {
    (turn as { toolUseResult?: unknown }).toolUseResult = root.toolUseResult;
  }
  return turn;
}
