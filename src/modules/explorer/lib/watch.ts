import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { currentWorkspaceEnv } from "@/modules/workspace";

const FS_CHANGED_EVENT = "fs:changed";

/**
 * add/remove are serialized through one chain. The commands became async (a
 * `canonicalize` on a sleeping share used to freeze the main thread), and two
 * concurrent calls on the same path can now finish out of order: a `remove`
 * landing after the `add` that replaced it drops the watch on a directory that
 * is still on screen. A queue costs nothing here — these are fire-and-forget
 * calls a few per navigation.
 */
let watchQueue: Promise<unknown> = Promise.resolve();
function enqueue(run: () => Promise<unknown>): void {
  watchQueue = watchQueue.then(run, run).catch(() => {});
}

type FsChangedPayload = { paths: string[] };

export function watchAdd(paths: string[]): void {
  if (paths.length === 0) return;
  const workspace = currentWorkspaceEnv();
  enqueue(() => invoke("fs_watch_add", { paths, workspace }));
}

export function watchRemove(paths: string[]): void {
  if (paths.length === 0) return;
  const workspace = currentWorkspaceEnv();
  enqueue(() => invoke("fs_watch_remove", { paths, workspace }));
}

export function listenFsChanged(
  handler: (paths: string[]) => void,
): Promise<() => void> {
  return getCurrentWebviewWindow().listen<FsChangedPayload>(
    FS_CHANGED_EVENT,
    (e) => handler(e.payload.paths),
  );
}

export function parentDir(path: string): string {
  const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (i <= 0) return path.slice(0, i + 1) || path;
  return path.slice(0, i);
}
