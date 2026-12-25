/**
 * The one reading of how a request stands: phase, word, bar, percent and
 * estimate come out of the same arguments, so the header never says 100% or
 * pronta beside a gate still open. It only composes what already decides each
 * (header.ts, progress.ts, requestGates.ts).
 */
import { type LastRequest, requestPhase, requestWord } from "./header";
import {
  estimateLabel,
  type RequestProgressState,
  requestProgress,
} from "./progress";
import { firstOpenGate, type RequestGateName } from "./requestGates";

export type RequestReading = {
  /** Null with no request at all, and so is the word. */
  phase: string | null;
  word: string | null;
  bar: RequestProgressState;
  /** Null while the AI declared none. */
  percent: number | null;
  estimate: string | undefined;
  /** The first gate a replied request still misses. */
  openGate: RequestGateName | null;
  delivered: boolean;
};

export function requestReading(args: {
  request: LastRequest | null;
  nowMs: number;
}): RequestReading {
  const { request, nowMs } = args;
  const standing = {
    bgPending: request?.bgPending === true,
    unanswered: request?.unanswered === true,
    gates: request?.gates,
  };
  const phase =
    request === null
      ? null
      : requestPhase({ status: request.status, ...standing });
  const said = {
    status: request?.status ?? null,
    declarado: request?.declarado,
    ...standing,
  };
  const progress = requestProgress(said);
  return {
    phase,
    word: phase === null ? null : requestWord(phase),
    bar: progress.state,
    percent: progress.percent,
    estimate: estimateLabel({ ...said, nowMs }),
    openGate: phase?.startsWith("respondido_aguardando_")
      ? firstOpenGate(request?.gates)
      : null,
    delivered: phase === "pronta",
  };
}
