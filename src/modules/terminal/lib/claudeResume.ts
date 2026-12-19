// Claude Code session anchoring: validation, the resume command a restored
// pane replays, and the boot-time queue of pending injections. Session ids
// come from untrusted places (spaces.json on disk, PTY output), so nothing
// reaches a shell without passing isClaudeSessionId.

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_LEN = 36;

export function isClaudeSessionId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length === UUID_LEN &&
    UUID_RE.test(value)
  );
}

/** The exact command a restored pane replays, or null for anything that does
 * not survive validation (poisoned spaces.json must never touch the shell). */
export function claudeResumeCommand(sessionId: unknown): string | null {
  if (!isClaudeSessionId(sessionId)) return null;
  return `claude --resume ${sessionId.toLowerCase()}`;
}

export type ResumeFlags = {
  /** The last turn never closed: the work has to resume with nobody clicking. */
  inTask: boolean;
  /** The transcript is in the bank `claude` uses with `CLAUDE_CONFIG_DIR`
   * unset, and the app hands no other bank down: the only case in which a
   * plain `claude --resume` lands in the bank the conversation lives in. */
  plainDefault: boolean;
};

export type PendingResume = ResumeFlags & { sessionId: string };

const pending = new Map<number, PendingResume>();

export function queueClaudeResume(
  leafId: number,
  sessionId: unknown,
  flags: Partial<ResumeFlags> = {},
): void {
  if (!isClaudeSessionId(sessionId)) return;
  pending.set(leafId, {
    sessionId,
    inTask: flags.inTask === true,
    plainDefault: flags.plainDefault === true,
  });
}

export function peekClaudeResume(leafId: number): PendingResume | null {
  return pending.get(leafId) ?? null;
}

export function clearClaudeResume(leafId: number): void {
  pending.delete(leafId);
}
