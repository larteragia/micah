import { invoke } from "@tauri-apps/api/core";

/** Mirrors `PlaceKind` in `src-tauri/src/modules/fs/places.rs`. */
export type PlaceKind = "user" | "trash" | "bookmark" | "remote" | "mount";

/** Mirrors `PlaceEntry` in `src-tauri/src/modules/fs/places.rs`. */
export type PlaceEntry = {
  id: string;
  label: string;
  /** `null` only for `remote`: the share is not mounted, so there is no path. */
  path: string | null;
  uri: string | null;
  kind: PlaceKind;
};

export type PlacesSnapshot = {
  /** Set when the list could not be built at all — not the same as "no places". */
  error: string | null;
  user: PlaceEntry[];
  bookmarks: PlaceEntry[];
  mounts: PlaceEntry[];
};

export const EMPTY_PLACES: PlacesSnapshot = {
  error: null,
  user: [],
  bookmarks: [],
  mounts: [],
};

/**
 * One snapshot per app run. The sources are config files the desktop only
 * rewrites when the user edits a bookmark or mounts a volume, and the panel is
 * permanently visible — without this it would pay a command round trip on every
 * mount. `invalidatePlaces()` is what the explorer's Refresh button calls.
 */
let cached: Promise<PlacesSnapshot> | null = null;

export function invalidatePlaces(): void {
  cached = null;
}

/**
 * The desktop's places. Never throws: a sidebar that disappears because a
 * config file went missing is worse than one short a row, and the backend
 * already degrades to empty lists per source.
 */
export function loadPlaces(): Promise<PlacesSnapshot> {
  if (!cached) cached = fetchPlaces();
  return cached;
}

async function fetchPlaces(): Promise<PlacesSnapshot> {
  try {
    const snapshot = await invoke<PlacesSnapshot>("fs_list_places");
    return {
      error: snapshot?.error ?? null,
      user: snapshot?.user ?? [],
      bookmarks: snapshot?.bookmarks ?? [],
      mounts: snapshot?.mounts ?? [],
    };
  } catch (e) {
    cached = null;
    return { ...EMPTY_PLACES, error: String(e) };
  }
}

/**
 * The local path of a `smb://` bookmark, or `null` when it is not mounted.
 * Called on the click, never during the listing: it reads the gvfs fuse dir,
 * which blocks when `gvfsd` is wedged.
 */
export async function resolveGvfsPlace(uri: string): Promise<string | null> {
  try {
    return (await invoke<string | null>("fs_resolve_gvfs_place", { uri })) ?? null;
  } catch {
    return null;
  }
}

/** Trailing separators off, backslashes normalized — for identity checks only. */
export function normalizePath(path: string): string {
  const forward = path.replace(/\\/g, "/");
  const trimmed = forward.replace(/\/+$/, "");
  return trimmed || "/";
}

export function isSamePath(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  return normalizePath(a) === normalizePath(b);
}

/**
 * Star on/off. Starring keeps insertion order so the list does not jump; at the
 * cap the OLDEST star is dropped rather than the new one, so a click always has
 * a visible effect instead of silently doing nothing.
 */
export function toggleInList(
  list: readonly string[],
  path: string,
  cap: number,
): string[] {
  const trimmed = path.trim();
  if (!trimmed) return [...list];
  const without = list.filter((item) => !isSamePath(item, trimmed));
  if (without.length !== list.length) return without;
  return [...list, trimmed].slice(-cap);
}

export function isInList(list: readonly string[], path: string | null): boolean {
  if (!path) return false;
  return list.some((item) => isSamePath(item, path));
}

/** The last segment of a path, for a row that has no label of its own. */
export function pathLabel(path: string): string {
  const parts = normalizePath(path).split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : path;
}
