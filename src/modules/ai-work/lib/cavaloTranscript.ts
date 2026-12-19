/**
 * One message of the Cavalo TUI's transcript (the JSON array of
 * `memory/<id>.json`) into the feed contract, as if the harness had written
 * a Claude Code line for it.
 *
 * The source has no per-message timestamps and its history can be rewritten
 * behind the reader's back, so the carimbo is the session's own `createdAt`
 * (fixed) and the order inside the panel is the order of the array, which
 * the stable sort of equal stamps preserves.
 */

export type CavaloToolCall = {
  id?: unknown;
  type?: unknown;
  function?: { name?: unknown; arguments?: unknown };
};

export type CavaloMessage = {
  role?: unknown;
  content?: unknown;
  name?: unknown;
  tool_call_id?: unknown;
  tool_calls?: unknown;
  metadata?: Record<string, unknown>;
};

/**
 * The uuid shape of a Claude Code transcript id (the harness gate in
 * `pty/agent_detect.rs`). A uuid never names a TUI session: this is what
 * keeps the two readers from crossing.
 */
export function looksLikeClaudeUuid(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    id,
  );
}

/**
 * Session ids of the TUI are slugs (`guardas-prod-e2`), never uuids: this is
 * what routes a session between the two readers, and its whitelist mirrors
 * the Rust gate (`is_cavalo_id`) on both sides of the IPC.
 */
export function isCavaloSessionId(id: string): boolean {
  return (
    id.length > 0 &&
    id.length <= 128 &&
    !looksLikeClaudeUuid(id) &&
    /^[A-Za-z0-9_-]+$/.test(id)
  );
}

/** What the feed's verbs and icons know the tool as; the rest keeps its name. */
const TOOL_NAMES: Record<string, string> = {
  shell: "Bash",
  read_file: "Read",
  write_file: "Write",
  edit: "Edit",
  grep: "Grep",
  spawn_agent: "Task",
  fork: "Agent",
};

function toolName(call: CavaloToolCall): string {
  const raw = call.function?.name;
  const name = typeof raw === "string" ? raw : "";
  return TOOL_NAMES[name] ?? name;
}

function toolInput(call: CavaloToolCall): Record<string, unknown> {
  const args = call.function?.arguments;
  if (typeof args !== "string" || args === "") return {};
  try {
    const parsed: unknown = JSON.parse(args);
    return typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * The dispatch the panel shows for a `spawn_agent`: the model as the
 * description (which sub-agents are always flash is part of the doctrine
 * this panel makes visible) and the task as the prompt, which is what ties
 * the sub-agent's transcript to this call.
 */
function spawnInput(call: CavaloToolCall): Record<string, unknown> {
  const raw = toolInput(call);
  const input: Record<string, unknown> = {};
  const model = typeof raw.model === "string" ? raw.model : undefined;
  const task = typeof raw.task === "string" ? raw.task : undefined;
  if (model !== undefined) input.description = model;
  if (task !== undefined) input.prompt = task;
  return Object.keys(input).length > 0 ? input : raw;
}

function textBlocks(content: unknown): { type: "text"; text: string }[] {
  if (typeof content === "string" && content.trim() !== "") {
    return [{ type: "text", text: content }];
  }
  return [];
}

export function asCavaloMessage(value: unknown): CavaloMessage | null {
  return typeof value === "object" && value !== null
    ? (value as CavaloMessage)
    : null;
}

function lineOf(message: CavaloMessage, ts: string | undefined): string | null {
  const role = message.role;
  if (role === "system") return null;
  if (role === "user") {
    const blocks = textBlocks(message.content);
    if (blocks.length === 0) return null;
    return JSON.stringify({
      type: "user",
      message: { role: "user", content: blocks },
      timestamp: ts,
    });
  }
  if (role === "tool") {
    const id = message.tool_call_id;
    if (typeof id !== "string" || id === "") return null;
    return JSON.stringify({
      type: "user",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: id,
            content: message.content ?? "",
            is_error:
              typeof message.content === "string" &&
              message.content.startsWith("Error: "),
          },
        ],
      },
      timestamp: ts,
    });
  }
  if (role === "assistant") {
    const blocks: Record<string, unknown>[] = textBlocks(message.content);
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    let chamou = false;
    for (const call of calls) {
      if (typeof call !== "object" || call === null) continue;
      const c = call as CavaloToolCall;
      const name = toolName(c);
      if (name === "") continue;
      chamou = true;
      const input = name === "Task" ? spawnInput(c) : toolInput(c);
      const block: Record<string, unknown> = {
        type: "tool_use",
        name,
        input,
      };
      if (typeof c.id === "string" && c.id !== "") block.id = c.id;
      blocks.push(block);
    }
    if (blocks.length === 0) return null;
    const payload: Record<string, unknown> = {
      type: "assistant",
      message: {
        role: "assistant",
        content: blocks,
        // The source has no stop_reason; what settles a turn in the feed is
        // this: a message with calls waits for its results, one without
        // closes the turn (what the loop's own shape already says).
        stop_reason: chamou ? "tool_use" : "end_turn",
      },
      timestamp: ts,
    };
    const model = message.metadata?.model;
    if (typeof model === "string" && model !== "") {
      (payload.message as Record<string, unknown>).model = model;
    }
    return JSON.stringify(payload);
  }
  return null;
}

/** The feed lines of one message; a message that carries nothing visible is none. */
export function cavaloMessageLines(
  message: CavaloMessage,
  ts: string | undefined,
): string[] {
  const line = lineOf(message, ts);
  return line === null ? [] : [line];
}

/** The feed lines of a whole transcript, in array order. */
export function cavaloMessagesToLines(
  messages: readonly unknown[],
  ts: string | undefined,
): string[] {
  const lines: string[] = [];
  for (const value of messages) {
    const message = asCavaloMessage(value);
    if (!message) continue;
    lines.push(...cavaloMessageLines(message, ts));
  }
  return lines;
}
