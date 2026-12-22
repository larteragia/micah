import { invoke } from "@tauri-apps/api/core";
import { type Edicao, lerEdicao } from "./edicao";

/** Mirrors `MediaError` in src-tauri/src/modules/media.rs. */
export type MediaError =
  | { kind: "not-configured" }
  | { kind: "invalid-config"; detail: string }
  | { kind: "unavailable"; root: string }
  | { kind: "invalid-path"; detail: string }
  | { kind: "not-found" }
  | { kind: "corrupt"; detail: string }
  | { kind: "stale-revision"; current: number }
  | { kind: "io"; detail: string };

export type MediaProject = {
  /** `<cliente>/<slug>`, relative to the media folder. */
  path: string;
  absolute: string;
  edicao: Edicao;
};

export type MediaResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: MediaError };

type RawProject = { path: string; absolute: string; edicao: unknown };

function toMediaError(e: unknown): MediaError {
  if (typeof e === "object" && e !== null && "kind" in e)
    return e as MediaError;
  return { kind: "io", detail: e instanceof Error ? e.message : String(e) };
}

async function call<T>(
  command: string,
  args?: Record<string, unknown>,
): Promise<MediaResult<T>> {
  try {
    return { ok: true, value: await invoke<T>(command, args) };
  } catch (e) {
    return { ok: false, error: toMediaError(e) };
  }
}

async function callProject(
  command: string,
  args: Record<string, unknown>,
): Promise<MediaResult<MediaProject>> {
  const result = await call<RawProject>(command, args);
  if (!result.ok) return result;
  const lida = lerEdicao(result.value.edicao);
  return lida.ok
    ? { ok: true, value: { ...result.value, edicao: lida.edicao } }
    : { ok: false, error: { kind: "corrupt", detail: lida.motivo } };
}

export const mediaNative = {
  root: () => call<string>("media_root"),
  /** The returned `path` may carry a suffix when the name was taken. */
  create: (path: string, edicao: Edicao) =>
    callProject("media_project_create", { path, edicao }),
  load: (path: string) => callProject("media_project_load", { path }),
  /** `edicao.revisao` must be the one last read; the result has the next. */
  save: (path: string, edicao: Edicao) =>
    callProject("media_project_save", { path, edicao }),
};
