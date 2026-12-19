/**
 * Tells a memory-maintenance session apart from the person's work.
 *
 * The TUI orchestrator opens headless `claude -p` sessions (the
 * rag-autosave hook) whose first prompt quotes a session excerpt and asks the
 * model to extract what deserves permanent memory. That is housekeeping, not
 * work: the AI at Work panel must never follow it while real work exists.
 *
 * The two strings below are the invariant parts of that first prompt (the
 * quoted cwd between them varies). They are the only place that knows the
 * extractor's wording: if the hook ever changes its prompt, update them here
 * and nowhere else.
 */
import { invoke } from "@tauri-apps/api/core";
import { parseTranscriptLine } from "./transcript";

export const MAINTENANCE_PROMPT_PREFIX =
  "Trecho de sessão do Claude Code (cwd:";
export const MAINTENANCE_PROMPT_MARKER =
  "Extraia o que merece memória permanente";

/**
 * Conservative on purpose: both the prefix and the phrase have to be there,
 * so a prompt the person actually typed is never mistaken for maintenance
 * (an error of detection must hide work, never work hide itself).
 */
export function isMaintenancePrompt(text: string): boolean {
  return (
    text.startsWith(MAINTENANCE_PROMPT_PREFIX) &&
    text.includes(MAINTENANCE_PROMPT_MARKER)
  );
}

/** The first prompt of a session, or null when it cannot be told. */
export type HeaderReader = (sessionId: string) => Promise<string | null>;

/** The first user prompt inside transcript bytes already read. */
export function firstPromptOf(data: string): string | null {
  for (const line of data.split("\n")) {
    const parsed = parseTranscriptLine(line);
    if (parsed.kind === "prompt") return parsed.text;
  }
  return null;
}

/**
 * One read of the transcript header: offset 0 so the extractor's first
 * prompt (which sits in the first bytes) is always in the chunk, which the
 * tail command caps at 256 KB anyway.
 */
export const readFirstPrompt: HeaderReader = async (sessionId) => {
  const chunk = await invoke<{ found: boolean; data: string }>(
    "claude_session_tail",
    { sessionId, offset: 0, agent: null },
  );
  return chunk.found ? firstPromptOf(chunk.data) : null;
};

/** sessionId of the candidate list, known maintenance or not. */
const known = new Map<string, boolean>();

/** True once the session's header was read and matched the extractor. */
export function isKnownMaintenance(sessionId: string): boolean {
  return known.get(sessionId) === true;
}

/**
 * The sessions of the list that are not maintenance, in the list's own order
 * (newest first): the "trocar sessão" chooser of the AI at Work panel offers
 * them when the bound transcript is gone.
 */
export async function realSessions(
  candidates: ReadonlyArray<{ session_id: string }>,
  read: HeaderReader = readFirstPrompt,
): Promise<string[]> {
  const out: string[] = [];
  for (const { session_id } of candidates) {
    const knownMaintenance = known.get(session_id);
    if (knownMaintenance === undefined) {
      const first = await read(session_id).catch(() => null);
      known.set(session_id, first !== null && isMaintenancePrompt(first));
    }
    if (known.get(session_id) !== true) out.push(session_id);
  }
  return out;
}

/**
 * The first session of the list (newest first) that is not maintenance. The
 * header of an unknown id is read once and memoized; a header that cannot be
 * read or carries no prompt counts as real work, and when the whole list is
 * maintenance the newest id is kept, so the panel never shows nothing.
 */
export async function pickRealSession(
  candidates: ReadonlyArray<{ session_id: string }>,
  read: HeaderReader = readFirstPrompt,
): Promise<string | null> {
  for (const { session_id } of candidates) {
    const knownMaintenance = known.get(session_id);
    if (knownMaintenance === undefined) {
      const first = await read(session_id).catch(() => null);
      known.set(session_id, first !== null && isMaintenancePrompt(first));
    }
    if (known.get(session_id) !== true) return session_id;
  }
  return candidates[0]?.session_id ?? null;
}
