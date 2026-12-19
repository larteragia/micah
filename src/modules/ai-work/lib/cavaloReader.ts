/**
 * The TUI side of the feed's reader contract (`useWorkFeed.TailReader`).
 *
 * The transcript is a JSON array rewritten whole on every turn, so the byte
 * offset of the Claude Code reader is meaningless here: the index spoken over
 * IPC is the MESSAGE index, and this class is what keeps the reading state
 * between polls. The header the Rust command returns on every call (size,
 * mtime, total, first-message fingerprint) tells a rewrite from a plain
 * append; a rewrite under an already-consumed index is answered with a
 * restart, which the feed already knows how to do (it resets the fold and
 * reads from index 0 again). A torn mirror copy (rsync caught a rewrite
 * halfway) keeps the last good view and tries again next poll.
 */
import { invoke } from "@tauri-apps/api/core";
import { cavaloMessagesToLines, type CavaloMessage } from "./cavaloTranscript";
import type { SubagentInfo, TailChunk } from "./useWorkFeed";

type CavaloTailResponse = {
  found: boolean;
  parse_error?: boolean;
  data: string;
  next_offset: number;
  has_more: boolean;
  total: number;
  size_bytes: number;
  mtime_ms?: number | null;
  head?: string;
  created_at?: string | null;
};

type CavaloSubagentResponse = {
  agent_id: string;
  size_bytes: number;
  mtime_ms: number;
};

/** What the last read of one transcript looked like. */
type StreamCache = {
  total: number;
  head: string;
  createdAt: string | null;
};

const notFound = (): TailChunk => ({
  found: false,
  data: "",
  next_offset: 0,
  has_more: false,
  clipped: false,
  total: 0,
});

export class CavaloReader {
  private readonly caches = new Map<string, StreamCache>();
  /** `createdAt` of each session, learned from its own tail call. */
  private readonly createdAt = new Map<string, string>();

  constructor(private readonly call: typeof invoke = invoke) {}

  forget(sessionId: string): void {
    for (const key of [...this.caches.keys()]) {
      if (key.startsWith(`${sessionId}|`)) this.caches.delete(key);
    }
    this.createdAt.delete(sessionId);
  }

  async tail(
    sessionId: string,
    offset: number | null,
    agent: string | null,
  ): Promise<TailChunk> {
    const key = `${sessionId}|${agent ?? ""}`;
    const cached = this.caches.get(key) ?? null;
    const res = await this.call<CavaloTailResponse>("cavalo_session_tail", {
      sessionId,
      offset: offset ?? 0,
      agent: agent ?? null,
    });
    if (!res.found) {
      this.caches.delete(key);
      return notFound();
    }
    if (!agent && res.created_at) this.createdAt.set(sessionId, res.created_at);
    const ts = agent
      ? (this.createdAt.get(sessionId) ?? undefined)
      : (res.created_at ?? undefined);
    if (res.parse_error) {
      // Last good view stays on screen; the mirror is consulted again on the
      // next poll (the cache is deliberately not refreshed).
      return {
        found: true,
        data: "",
        next_offset: offset ?? 0,
        has_more: false,
        clipped: false,
        total: cached?.total ?? 0,
        mtime_ms: res.mtime_ms ?? null,
      };
    }
    const fresh: StreamCache = {
      total: res.total,
      head: res.head ?? "",
      createdAt: res.created_at ?? cached?.createdAt ?? null,
    };
    this.caches.set(key, fresh);
    const moved =
      offset !== null &&
      offset > 0 &&
      cached !== null &&
      cached.head !== fresh.head;
    const shrunk = offset !== null && offset > res.total;
    if (moved || shrunk) {
      // total 0 (or the new, smaller total) sits below the offset the feed
      // holds, which resets its view; the chained read then serves it all.
      return {
        found: true,
        data: "",
        next_offset: 0,
        has_more: true,
        clipped: false,
        total: shrunk ? res.total : 0,
        mtime_ms: res.mtime_ms ?? null,
      };
    }
    if (offset !== null && offset >= res.total) {
      return {
        found: true,
        data: "",
        next_offset: offset,
        has_more: false,
        clipped: false,
        total: res.total,
        mtime_ms: res.mtime_ms ?? null,
      };
    }
    return {
      found: true,
      data: adapt(res.data, ts),
      next_offset: res.next_offset,
      has_more: res.has_more,
      clipped: false,
      total: res.total,
      mtime_ms: res.mtime_ms ?? null,
    };
  }

  async subagents(sessionId: string): Promise<SubagentInfo[]> {
    const listed = await this.call<CavaloSubagentResponse[]>(
      "cavalo_session_subagents",
      { sessionId },
    );
    return listed.map((info) => ({
      agent_id: info.agent_id,
      size_bytes: info.size_bytes,
      mtime_ms: info.mtime_ms,
      tool_use_id: null,
      finished: null,
      meta_mtime_ms: null,
    }));
  }
}

/** Raw messages into the feed lines, newline terminated. */
function adapt(data: string, ts: string | undefined): string {
  if (data === "") return "";
  const messages: CavaloMessage[] = [];
  for (const line of data.split("\n")) {
    if (line === "") continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        !Array.isArray(parsed)
      ) {
        messages.push(parsed as CavaloMessage);
      }
    } catch {
      // A line that is not a message is skipped, never shown.
    }
  }
  const lines = cavaloMessagesToLines(messages, ts);
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

/** The reader the panel uses for TUI sessions (single cache for the app). */
export const cavaloReader = new CavaloReader();
