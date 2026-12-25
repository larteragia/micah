// The leaves a live claude demonstrably drives. Module scoped, one snapshot
// per app run: only a process grade proof (harness registry, resume command
// or the PTY session signal) may write here, so the owner rule never leans
// on a folder guess. The last write defines the origin of each leaf.

import { isClaudeSessionId } from "@/modules/terminal/lib/claudeResume";

export type LiveOrigem = "aba" | "pty";

const live = new Map<number, { session: string; origem: LiveOrigem }>();

export function noteLive(
  leafId: number,
  session: string | null,
  origem: LiveOrigem,
): void {
  if (session === null) {
    live.delete(leafId);
    return;
  }
  if (!isClaudeSessionId(session)) return;
  live.set(leafId, { session: session.toLowerCase(), origem });
}

/** The session the leaf's live claude demonstrably drives; null with no
 * proof. What the terminal's user input asks to name the session the person
 * is answering in (H10, card 5). */
export function liveSessionOf(leafId: number): string | null {
  return live.get(leafId)?.session ?? null;
}

/** A copy, so a caller holding it across a setTabs round never sees or
 * feeds back later notes. */
export function liveLeaves(): Map<number, string> {
  const copy = new Map<number, string>();
  for (const [leafId, entry] of live) copy.set(leafId, entry.session);
  return copy;
}

/** The origin of the proof a leaf's live entry carries: the last write
 * defines it. Null with no entry. A reader weaker than the origin (the aba
 * status against a pty proof) must not erase what it cannot prove. */
export function liveOrigem(leafId: number): LiveOrigem | null {
  return live.get(leafId)?.origem ?? null;
}

export function resetLiveSessions(): void {
  live.clear();
}
