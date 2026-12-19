/**
 * Which sections of the panel the person collapsed, kept in localStorage:
 * a UI preference, not session state, so it survives restarts but not
 * machines, like the panel width next door.
 */
const KEY = "micah.aiWork.sections.v1";

type Storage = Pick<StorageProto, "getItem" | "setItem">;
type StorageProto = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

const memory = new Map<string, boolean>();

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The collapsed sections read once per mount; unknown keys are open. */
export function readCollapsedSections(storage_: Storage | null = storage()): {
  [key: string]: boolean;
} {
  if (memory.size > 0) return Object.fromEntries(memory);
  const raw = storage_?.getItem(KEY) ?? null;
  if (raw !== null) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === "object" && parsed !== null) {
        for (const [k, v] of Object.entries(parsed as object))
          if (typeof v === "boolean") memory.set(k.slice(0, 40), v);
      }
    } catch {
      // A corrupted record is as good as none.
    }
  }
  return Object.fromEntries(memory);
}

export function sectionCollapsed(key: string): boolean {
  return readCollapsedSections()[key] === true;
}

export function writeSectionCollapsed(
  key: string,
  collapsed: boolean,
  storage_: Storage | null = storage(),
): void {
  memory.set(key.slice(0, 40), collapsed);
  try {
    storage_?.setItem(KEY, JSON.stringify(Object.fromEntries(memory)));
  } catch {
    // Storage full or private: the session keeps the preference in memory.
  }
}
