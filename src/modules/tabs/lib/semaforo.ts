/**
 * The tabs' semaphore (card 5, 23/12): ONE color and ONE reason per tab,
 * decided by one pure function — what the tile paints, what the panel names
 * and what the tile's `title` says are the same answer. Two predicates
 * agreeing to disagree was what let the orange of any ended turn pass.
 *
 * Lilás when the AI needs the person (the detector's attention, a wait
 * that is theirs, an API error that stopped the work, a dead process with the
 * turn open, a stall, a loop); limão when it works, exactly as card 3 left
 * it; laranja only on the whole delivery and only before it is seen; and
 * nothing where nothing can be proved (`incerto`, `stale`, a reply that
 * still waits for a gate). In that order, the first branch that matches
 * wins: lilás > limão > laranja > no color.
 */
import { REQUEST_FRESH_SECONDS } from "@/modules/ai-work/lib/atWork";
import {
  entregaDaAI,
  type RequestGates,
} from "@/modules/ai-work/lib/progress";
import type { AgentTabStatus } from "@/modules/terminal/lib/agentActivity";
import type { Tab } from "./useTabs";
import type { TabWork } from "./tabGlow";

/**
 * Silent this long is a stall: measured on the 221 real conversations of
 * 24/12, no healthy silence without a pending tool ever passed 20 min
 * (18,963 intervals; 0 above 20) — a foreground command or a held Monitor
 * is waiting, not stalling (A6).
 */
export const TRAVADO_SEG = 1200;
/**
 * Identical calls answered with an error, this many in a row, are a loop:
 * in the whole sample no such run reached 2, so 3 leaves one step of slack
 * for "failed, tried again" (A6).
 */
export const LOOP_MINIMO = 3;

/** An attention written by the hook is a wait for one day, not forever. */
const ATENCAO_24H_MS = 24 * 60 * 60 * 1000;
/** A stamp this far in the future is a clock behind, not a fresh wait (A12). */
const FUTURO_MAX_MS = 60_000;

const NADA: { cor: null; motivo: null } = { cor: null, motivo: null };

export function semaforo(args: {
  /** What kind of tab it is, and whether it is the person's private one. */
  tab: { kind: Tab["kind"]; private?: boolean };
  signal: AgentTabStatus["state"];
  work: TabWork | null;
  /** The wait the plugin wrote (ms of the permission / question), etapa 3. */
  atencao: { pergunta?: number; permissao?: number } | null;
  /** The gates of the request the work names; absent reads all open. */
  gates?: RequestGates | null;
  /** The stamp of the `teste` gate: when the delivery happened. */
  entregueEm?: number | null;
  /** `sessions.<sessao>.visto`: when the person last saw the delivery. */
  vistoEm?: number | null;
  /** When the person last answered in the tab's terminal (H10, respostaPessoa). */
  respostaEm?: number | null;
  /** The boot answered for the tab's anchor and did not find the
   * conversation in any bank it could read (card 7, X2). */
  ancoraAusente?: boolean;
  agora: number;
}): { cor: "lilas" | "limao" | "laranja" | null; motivo: string | null } {
  const {
    tab,
    signal,
    work,
    atencao,
    gates,
    entregueEm,
    vistoEm,
    respostaEm,
    ancoraAusente,
    agora,
  } = args;
  // Only a terminal of the person's own has a session to read.
  if (tab.kind !== "terminal" || tab.private) return NADA;
  if (signal === "attention") return { cor: "lilas", motivo: "precisa de você" };
  const pedido = work?.pedido;
  const espera = esperaSua(pedido, atencao, agora, respostaEm);
  if (espera !== null) return { cor: "lilas", motivo: espera };
  // An API error that stopped the work: the model never went on past it
  // (one that did is `erroRecuperado`, and the cause is gone — A4).
  if (pedido?.status === "error" && pedido.erroRecuperado !== true)
    return { cor: "lilas", motivo: "erro de API parou o trabalho" };
  // A dead process with the turn open. Old quiet sessions read open from
  // their cut too, so only a death this app saw happen stays lit for good
  // (H1); one this app never saw alive needs the silence of a fresh death
  // (A5) — dead for days is the stale of card 3, with no color.
  if (pedido?.aberto === true && pedido.vida === "morto") {
    const calado = caladoDe(pedido, agora);
    if (
      pedido.vistoVivo === true ||
      (calado !== null && calado <= REQUEST_FRESH_SECONDS)
    )
      return {
        cor: "lilas",
        motivo: "o processo morreu com o pedido aberto",
      };
  }
  // A stall: alive, turn open, and nothing written past the measured limit,
  // with no foreground command and no Monitor the CLI holds — those are
  // healthy waits, and the lime of work stays. So is a child confirmed
  // alive in the background (H6): who launched an agent and waits for it
  // stays silent and well, and the reading of the box names it ("live").
  if (
    pedido?.aberto === true &&
    pedido.vida === "vivo" &&
    work?.state !== "live" &&
    pedido.comandoVivo !== true &&
    pedido.monitorVivo !== true
  ) {
    const calado = caladoDe(pedido, agora);
    if (calado !== null && calado > TRAVADO_SEG)
      return {
        cor: "lilas",
        motivo: `sem escrever há ${Math.floor(calado / 60)} min`,
      };
  }
  // A loop of failures, inside the open turn.
  if (pedido?.aberto === true && (pedido.repetidas ?? 0) >= LOOP_MINIMO)
    return {
      cor: "lilas",
      motivo: `a mesma chamada falhou ${pedido.repetidas} vezes seguidas`,
    };
  // The conversation of the tab's anchor is gone from every bank the
  // backend could read (card 7, X2): a wait that is the person's, and only
  // the person lifts it — the button, or the transcript coming back. No
  // visit puts it out (the lilás rule of card 5), and it wins the limão.
  if (ancoraAusente === true)
    return { cor: "lilas", motivo: "conversa não encontrada em lugar nenhum" };
  if (acendeLimao(signal, work)) return { cor: "limao", motivo: null };
  // The delivery the AI can prove, and still unseen: THE one rule of
  // delivery (H3, lib/progress) — answered, nothing alive in the
  // background, and either the AI declared its ceiling (99, the teto) or
  // the person closed the three gates. A reply below the ceiling that
  // waits for a gate stays dark — the panel names what is missing, and an
  // orange there would be the defect this card fixes. The ciência reads
  // the same rule and the same instant (requestGates' entregaPendente).
  const entrega =
    pedido === undefined
      ? null
      : entregaDaAI({
          status: pedido.status,
          semResposta: pedido.semResposta === true,
          segundoPlano: work?.state === "live",
          porcento: pedido.porcento,
          gates,
          testeEm: entregueEm,
          fimTurnoMs: pedido.fimTurnoMs,
        });
  if (entrega !== null && entrega.entregueEm > (vistoEm ?? 0))
    return { cor: "laranja", motivo: entrega.motivo };
  return NADA;
}

/**
 * Seconds since the session's newest write, measured at `agora` from the
 * absolute instant the pedido carries (H7): a reading that arrives late
 * cannot make a standing wait blink — the wait stands until a new write
 * puts it out, however late the reading that sees it. Null when the
 * instant itself cannot be trusted: nothing is claimed (A12).
 */
function caladoDe(
  pedido: TabWork["pedido"],
  agora: number,
): number | null {
  const ms = pedido?.escritoEm;
  return typeof ms === "number" && Number.isFinite(ms)
    ? Math.max(0, (agora - ms) / 1000)
    : null;
}

/**
 * The wait that is the person's: the hook of the plugin wrote a permission
 * or a question and the wait still stands — after the absolute instant of
 * the newest write (H7), not after a number frozen at the publish's clock.
 * It stands when nothing of anyone was written after the stamp (as it always
 * was), or when the flow holding the outstanding call is the one silent
 * since it (H8): the feed names that flow's own newest write
 * (`chamadaParadaDesde`) and the semaforo pairs it with the stamp — whatever
 * the other flows (an agent in the background, an executor) wrote after the
 * stamp says nothing of a wait that is not theirs. A wait the person already
 * answered in the tab's own terminal (`respostaEm`, H10) never stands again:
 * the tool granted and slow is the answer already given — a stamp written
 * after the answer stands as any other. Or the question of the
 * transcript is still without its result (A2 — no kind of `Notification`
 * covers AskUserQuestion), or the plan of the transcript waits for its
 * approval (S2 — the approval is the wait, and it names itself). The
 * hook's word needs a trustworthy instant (`!== null`: nothing
 * trustworthy, nothing claimed — A12), lasts a day, does not wake from a
 * clock behind (A12) and ends while a long command holds the foreground
 * (A3: a command granted and running writes nothing until it is over).
 * The transcript's own signals need none of it — but a dead process waits
 * for nobody (H5).
 */
function esperaSua(
  pedido: TabWork["pedido"],
  atencao: { pergunta?: number; permissao?: number } | null,
  agora: number,
  respostaEm: number | null | undefined,
): string | null {
  // The plan waiting for its approval (S2): a pending ExitPlanMode of the
  // main stream is the person's to answer, by the transcript's own word.
  if (pedido?.planoAberto === true && pedido.vida !== "morto")
    return "espera você aprovar o plano";
  const escritoEm = pedido?.escritoEm;
  if (
    pedido?.comandoVivo !== true &&
    escritoEm !== null &&
    escritoEm !== undefined
  ) {
    const pendente = (at: number | undefined): boolean =>
      at !== undefined &&
      at > agora - ATENCAO_24H_MS &&
      at <= agora + FUTURO_MAX_MS;
    const desde = pedido?.chamadaParadaDesde;
    // The wait stands when (1) nothing was written by anyone after the
    // stamp, or (2) the flow holding the outstanding call went silent at
    // the stamp: its own newest write predates it (H8) — and the person
    // did not already answer it in the tab's terminal (H10: a stamp written
    // before the answer is over; one written after stands again).
    const dePe = (at: number): boolean =>
      !(respostaEm !== undefined && respostaEm !== null && at < respostaEm) &&
      (at > escritoEm || (desde !== undefined && desde < at));
    const permissao = atencao?.permissao;
    const pergunta = atencao?.pergunta;
    const esperaPermissao = pendente(permissao) && dePe(permissao as number);
    const esperaPergunta = pendente(pergunta) && dePe(pergunta as number);
    // Both standing: the newer one names the reason.
    if (esperaPermissao && esperaPergunta)
      return (pergunta as number) > (permissao as number)
        ? "espera resposta sua"
        : "espera permissão sua";
    if (esperaPermissao) return "espera permissão sua";
    if (esperaPergunta) return "espera resposta sua";
  }
  // The transcript's own signal needs none of the hook's guards — but a
  // dead process waits for nobody (H5): an old conversation's question
  // died with it.
  if (pedido?.perguntaAberta === true && pedido.vida !== "morto")
    return "espera resposta sua";
  return null;
}

/**
 * The limão, exactly as card 3 left it: with no transcript read the
 * detector's word is all there is; with one, the transcript decides — and a
 * turn that closed stays dark even with the detector saying working (a TUI
 * sitting at its own prompt), as does an open turn nobody writes to any
 * more without the detector behind it.
 */
function acendeLimao(
  signal: AgentTabStatus["state"],
  work: TabWork | null,
): boolean {
  if (work === null) return signal === "working";
  if (work.state === "live") return true;
  if (work.state === "open") return signal === "working" || work.fresh === true;
  return false;
}
