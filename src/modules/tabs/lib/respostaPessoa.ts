/**
 * The instant the person answered in the tab's terminal (H10, card 5): when
 * a response key (Enter, Esc, a digit 1–9) goes through the terminal's own
 * user input, the session the leaf's live claude demonstrably drives takes
 * the instant, in memory only. Nothing typed is read or kept — only THAT
 * the person answered, and when. The hook's wait stamped before that
 * instant is over (semaforo): a tool granted and slow is an answer already
 * given, not a wait for the person; a new stamp after it stands again.
 * Visiting, scrolling, the arrows or a paste is not an answer, and what the
 * app itself writes to the terminal (the retomada, the focus queries) never
 * passes through here — nor does the terminal's own reply, which begins
 * with ESC and carries more than one byte. An answer given from another
 * device passes no keystroke here: that wait follows the hook's word as it
 * always did — a declared limit (card, H10).
 */
import { liveSessionOf } from "./liveSessions";
import { create } from "zustand";

/** In-memory only, at most this many sessions, the oldest inserted out. */
const RESPOSTA_MAX_SESSOES = 256;

type RespostaStore = {
  /** By session: the instant (ms) of the person's last response key. */
  porSessao: Readonly<Record<string, number>>;
  note: (sessao: string, agora: number) => void;
};

export const useRespostaPessoaStore = create<RespostaStore>((set) => ({
  porSessao: {},
  note: (sessao, agora) =>
    set((s) => {
      const porSessao = { ...s.porSessao, [sessao]: agora };
      const extras = Object.keys(porSessao).length - RESPOSTA_MAX_SESSOES;
      if (extras > 0)
        for (const velha of Object.keys(porSessao).slice(0, extras))
          delete porSessao[velha];
      return { porSessao };
    }),
}));

/** The instant of the session's last answer typed in a terminal; null while
 * the person has not answered here since the app opened. */
export const respostaPessoaEm = (
  sessao: string | null | undefined,
): number | null =>
  sessao === null || sessao === undefined
    ? null
    : (useRespostaPessoaStore.getState().porSessao[sessao] ?? null);

/**
 * What the terminal's user-input path calls (`term.onData`, rendererPool)
 * with what was typed — read to decide, never kept. A response key is one
 * of the answers the claude prompt takes: Enter (`\r`), Esc (the lone
 * `\x1b`), a digit 1–9 — each alone. Anything longer is a paste or a
 * sequence of keys, and one beginning with ESC is the terminal's own reply
 * to a query, never the person's (H10).
 */
export function teclaDeResposta(
  leafId: number,
  data: string,
  agora = Date.now(),
): void {
  const resposta =
    data === "\r" ||
    data === "\x1b" ||
    (data.length === 1 && data >= "1" && data <= "9");
  if (!resposta) return;
  const sessao = liveSessionOf(leafId);
  if (sessao === null) return;
  useRespostaPessoaStore.getState().note(sessao, agora);
}
