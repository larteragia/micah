import type { PonteSide } from "@/modules/settings/store";
import { invoke } from "@tauri-apps/api/core";
import type { RemoteCwd } from "./parse";
import { isSafeRemoteCwd } from "./parse";

export type PonteReply = {
  result: string;
  sessionId: string | null;
  isError: boolean;
};

export type PonteSidePayload = {
  name: string;
  host: string;
  user: string;
  port: string;
  cmd: string;
  timeoutMs: number;
};

/** ssh + stdin carry everything; no user text ever lands in an argument.
 * An unsafe mapped cwd is dropped here so the call runs in the remote home
 * instead of reaching the remote command line. */
export async function sendViaPonte(
  side: PonteSide,
  cwd: RemoteCwd,
  message: string,
): Promise<PonteReply> {
  const payload: PonteSidePayload = {
    name: side.name,
    host: side.host,
    user: side.user,
    port: side.port,
    cmd: side.cmd,
    timeoutMs: side.timeoutMs,
  };
  const remoteCwd =
    cwd.path !== null && isSafeRemoteCwd(cwd.path) ? cwd.path : null;
  return await invoke<PonteReply>("ponte_send", {
    side: payload,
    remoteCwd,
    message,
  });
}
