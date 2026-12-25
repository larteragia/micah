/**
 * The wait the plugin records (micah-atencao.json, card 5 etapa 3): per
 * session, the ms of the last permission and of the last question. The
 * store runs its own 5 s round — the tab of the panel never passes through
 * the watch of the tabs (A11), and its semaphore needs the attention too.
 * A read that fails is a round without news: no lilás is claimed of it, and
 * nothing is toasted.
 *
 * Card 6 etapa 4: the same round reads the windows of commands the plugin
 * records (micah-mudancas.json) since the stamp the panel holds; what came
 * back unchanged, or with no `mudancas` at all, keeps what is here.
 *
 * Emenda L4 (auditoria): a rodada tem geração. Uma resposta que chega de
 * uma rodada mais velha que a última aplicada é descartada — uma rodada
 * nova já disse o que o arquivo guarda, e aplicá-la devolveria carimbo e
 * esperas velhas por cima do novo.
 */
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";

/** The waits of one session, in epoch ms; absent is no wait. */
export type Atencao = {
  permissao?: number;
  pergunta?: number;
};

/** By session: what the last read said. */
export type AtencaoState = Readonly<Record<string, Atencao>>;

/** One file the command touched, as the gancho wrote it (H8: `l`, `a`, `r`). */
export type ArquivoMudanca = {
  p: string;
  m: number;
  /** First line of the diff's first hunk, when git said one. */
  l?: number;
  /** Added and removed: the file's own uncommitted totals (H8) unless `c`. */
  a?: number;
  r?: number;
  /** New to git (`??`). */
  n?: boolean;
  /** The numbers come from a commit made inside the window. */
  c?: boolean;
  /** Gone from disk. */
  d?: boolean;
  /** Written after the command's end (G8): uncertain by itself. */
  u?: boolean;
};

/** One command's window: `[de, ate]` with the folga, `dur` without it. */
export type JanelaMudanca = {
  /** The `tool_use_id` of the Bash call: what joins it to the feed. */
  id: string;
  /** The sub-agent that ran the command, when one did (H3). */
  agente?: string;
  pasta: string;
  raiz?: string;
  de: number;
  ate: number;
  /** The real duration: the window the crossing between sessions reads. */
  dur?: number;
  arquivos?: ArquivoMudanca[];
  /** Files past the teto of 8: the screen says "+N arquivos". */
  mais?: number;
  /** The sweep without git gave up on the teto. */
  corte?: boolean;
};

/** The whole file of changes, as the gancho wrote it (H6: `v` leads). */
export type Mudancas = {
  v: number;
  sessoes: Record<
    string,
    {
      janelas?: JanelaMudanca[];
      /** The Edit/Write edits the gancho saw here (U4): file and mtime. */
      edicoes?: { p: string; m: number }[];
    }
  >;
};

const mudancasValidas = (m: unknown): Mudancas | null => {
  const r = m as Mudancas | null | undefined;
  return r !== null &&
    r !== undefined &&
    r.v === 1 &&
    typeof r.sessoes === "object" &&
    r.sessoes !== null
    ? r
    : null;
};

type AtencaoStore = {
  porSessao: AtencaoState;
  /** The windows of commands, whole: what the join reads. */
  mudancas: Mudancas | null;
  /** The stamp of what is here: what the next round asks since. */
  mudancasCarimbo: string | null;
  /** The file is the whole truth of one read: the map is replaced — but an
   * equal read is the same read (AX6, H14): nothing changed, so the
   * reference stays and no tile re-renders. */
  merge: (
    porSessao: AtencaoState,
    mudancas?: Mudancas | null,
    carimbo?: string | null,
  ) => void;
};

/** The same waits, session by session: a read that differs only by the
 * invoke's fresh wrappers is not news. */
const mesmoMapa = (a: AtencaoState, b: AtencaoState): boolean => {
  if (a === b) return true;
  const chaves = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const chave of chaves) {
    const ia = a[chave];
    const ib = b[chave];
    if (ia === ib) continue;
    if (
      ia === undefined ||
      ib === undefined ||
      ia.permissao !== ib.permissao ||
      ia.pergunta !== ib.pergunta
    )
      return false;
  }
  return true;
};

export const useAtencaoStore = create<AtencaoStore>((set) => ({
  porSessao: {},
  mudancas: null,
  mudancasCarimbo: null,
  merge: (porSessao, mudancas, carimbo) =>
    set((s) => {
      const proximo: Partial<AtencaoStore> = {};
      if (!mesmoMapa(s.porSessao, porSessao)) proximo.porSessao = porSessao;
      // Absent means "nothing changed, keep what you have" (H12); the same
      // stamp is the same read (AX6): the reference stays either way.
      if (mudancas != null && (carimbo ?? "") !== (s.mudancasCarimbo ?? "")) {
        proximo.mudancas = mudancas;
        if (carimbo != null) proximo.mudancasCarimbo = carimbo;
      }
      return Object.keys(proximo).length === 0 ? s : (proximo as AtencaoStore);
    }),
}));

/** How often the file of waits is read. */
export const ATENCAO_POLL_MS = 5000;

/** The rounds started, and the newest generation applied: the token of L4. */
let rodadas = 0;
let aplicada = 0;

const rodada = async (): Promise<void> => {
  // The generation is taken before the read: what is judged is the round
  // this answer was asked in, not the one the timer runs later.
  const geracao = ++rodadas;
  const atual = useAtencaoStore.getState();
  try {
    const res = await invoke<{
      sessoes?: AtencaoState;
      mudancas?: unknown;
      mudancasCarimbo?: string;
    }>("painel_atencao_load", { mudancasDesde: atual.mudancasCarimbo ?? undefined });
    // L4: a round older than the last applied is a past answer — dropped
    // whole, the waits included (they were read before the newer round too).
    if (geracao < aplicada) return;
    aplicada = geracao;
    useAtencaoStore.getState().merge(
      res.sessoes ?? {},
      mudancasValidas(res.mudancas),
      res.mudancasCarimbo ?? null,
    );
  } catch {
    // Not answered: nothing is proved either way; the next round asks again.
  }
};

let started = false;

/** Once per window: reads now, then on its own cadence. */
export function initAtencao(): void {
  if (started) return;
  started = true;
  void rodada();
  window.setInterval(() => void rodada(), ATENCAO_POLL_MS);
}
