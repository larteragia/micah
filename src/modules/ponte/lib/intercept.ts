import type { PonteSide } from "@/modules/settings/store";
import type { RemoteCwd } from "./parse";
import { mapRemoteCwd, parseBridgeInput } from "./parse";
import type { PonteReply } from "./run";
import { endFlight, startFlight } from "./flight";
import { answerLines, errorLines, sentLines } from "./notice";

/** Cap for the grid answer so a huge reply cannot flood the scrollback; the
 * full text stays in the far side's transcript. */
export const ANSWER_MAX_LINES = 200;

export type BridgeDeps = {
  leafId: number | null;
  cwd: string | null;
  sides: readonly PonteSide[];
  notice: (lines: string[] | string) => void;
  send: (
    side: PonteSide,
    remoteCwd: RemoteCwd,
    message: string,
  ) => Promise<PonteReply>;
};

/** Pure decision core of the bridge intercept, dependency-injected so the
 * tests run without React, xterm or tauri. Returns true when the line was
 * handled and must NOT reach the shell. */
export function createIntercept(deps: BridgeDeps): (text: string) => boolean {
  const { leafId, cwd, sides, notice, send } = deps;
  return (text: string): boolean => {
    if (leafId === null || sides.length === 0) return false;
    const match = parseBridgeInput(
      text,
      sides.map((s) => s.name),
    );
    if (match === null) return false;
    if (match.message === "") {
      notice([
        `ponte @${match.side}: endereco sem mensagem - escreva o que enviar depois do endereco`,
      ]);
      return true;
    }
    const side = sides.find((s) => s.name === match.side);
    if (!side) return false;
    if (!startFlight(leafId)) {
      notice([
        `ponte @${side.name}: um envio ja esta em andamento nesta aba - aguarde a resposta`,
      ]);
      return true;
    }
    const remoteCwd = mapRemoteCwd(cwd, side.cwdMap);
    void (async () => {
      try {
        notice(sentLines(side.name));
        const reply = await send(side, remoteCwd, match.message);
        if (reply.isError) notice(errorLines(side.name, reply.result));
        else notice(answerLines(side.name, reply.result, ANSWER_MAX_LINES, reply.sessionId));
      } catch (e) {
        notice(errorLines(side.name, String(e)));
      } finally {
        endFlight(leafId);
      }
    })();
    return true;
  };
}
