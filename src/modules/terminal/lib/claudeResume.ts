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

/** What reopens a session: `claude` reads ~/.claude, and the `micah` wrapper
 * (Claude Code under CLAUDE_CONFIG_DIR=~/.claude-micah) reads its own tree.
 * Neither finds a conversation that lives in the other's. */
export type ClaudeLauncher = "claude" | "micah";

/** The exact command a restored pane replays, or null for anything that does
 * not survive validation (poisoned spaces.json must never touch the shell). */
export function claudeResumeCommand(
  sessionId: unknown,
  launcher: ClaudeLauncher = "claude",
): string | null {
  if (!isClaudeSessionId(sessionId)) return null;
  return `${launcher} --resume ${sessionId.toLowerCase()}`;
}

const pending = new Map<
  number,
  { sessionId: string; launcher: ClaudeLauncher }
>();

export function queueClaudeResume(
  leafId: number,
  sessionId: unknown,
  launcher: ClaudeLauncher = "claude",
): void {
  if (isClaudeSessionId(sessionId)) {
    pending.set(leafId, { sessionId, launcher });
  }
}

export function peekClaudeResume(leafId: number): string | null {
  return pending.get(leafId)?.sessionId ?? null;
}

export function peekClaudeResumeLauncher(leafId: number): ClaudeLauncher {
  return pending.get(leafId)?.launcher ?? "claude";
}

export function clearClaudeResume(leafId: number): void {
  pending.delete(leafId);
}
