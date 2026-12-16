// The Places "Recent" list. localStorage, not the preferences store, for the
// reason `modules/command-palette/lib/mru.ts` states: this is a non-critical,
// per-window usage ranking written on a hot path (every file opened), and it
// has no business on the settings IPC change-broadcast path.
//
// Starred is the opposite and lives in the preferences store: it is a
// deliberate, durable act that must read the same in every window.

import { isSamePath, normalizePath } from "./places";

const KEY = "micah-explorer-recent-files";

/** The Places section shows the last handful of files, not a history. */
export const RECENT_FILES_CAP = 12;

function read(): string[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== "string") continue;
      const path = item.trim();
      if (!path || out.some((seen) => isSamePath(seen, path))) continue;
      out.push(normalizePath(path));
      if (out.length >= RECENT_FILES_CAP) break;
    }
    return out;
  } catch {
    return [];
  }
}

function write(list: string[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* a full or blocked storage is not a reason to fail an open */
  }
}

export function recentFiles(): string[] {
  return read();
}

/** Most recent first, deduped, capped. Returns the list it stored. */
export function recordRecentFile(path: string): string[] {
  const trimmed = path.trim();
  if (!trimmed) return read();
  const normalized = normalizePath(trimmed);
  const next = [
    normalized,
    ...read().filter((item) => !isSamePath(item, normalized)),
  ].slice(0, RECENT_FILES_CAP);
  write(next);
  return next;
}

export function forgetRecentFile(path: string): string[] {
  const next = read().filter((item) => !isSamePath(item, path));
  write(next);
  return next;
}
