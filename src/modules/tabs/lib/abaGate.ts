import { invoke } from "@tauri-apps/api/core";

export type AbaStatus = {
  session: boolean;
  claude: boolean;
  claude_session?: string | null;
  /** The id is the word of the process itself (registry, else command line).
   * Absent on an older backend: the id came from a transcript claim, the
   * folder's guess, and binds nothing. */
  claude_session_sure?: boolean;
  cwd?: string | null;
};

export type GateAnswer =
  | { state: "free" }
  | { state: "live" }
  | { state: "unknown" };

/** A tmux-backed leaf whose session is alive WITH a running Claude must never
 * receive the typed `claude --resume` replay: it would inject a prompt into a
 * live session. "free" = backend answered "no live session+claude" (or the
 * pane has no tmux layer at all); "live" = keep hands off; "unknown" = the
 * answer did not come back in time — hands off too, for the same reason. */
export async function restoreGate(key: string): Promise<GateAnswer> {
  const timeout = new Promise<"unknown">((resolve) =>
    setTimeout(() => resolve("unknown"), 4000),
  );
  try {
    const answer = await Promise.race([
      invoke<AbaStatus[]>("pty_aba_status", { keys: [key] }),
      timeout,
    ]);
    if (answer === "unknown") return { state: "unknown" };
    const status = answer?.[0];
    if (!status) return { state: "free" };
    return status.session && status.claude
      ? { state: "live" }
      : { state: "free" };
  } catch {
    // No backend answer at all (old build, command missing): today's
    // behaviour is the safe default — type the replay into the shell.
    return { state: "free" };
  }
}
