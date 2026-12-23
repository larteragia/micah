/**
 * The gates of a request's end (owner, 23/12 — the Law: "100% é só quando
 * estiver validade, entregue, testado"): a request whose work ended is
 * STILL not pronta until the human closes validação, entrega and teste.
 * The transcript cannot see those — they are marked here, per request id,
 * and nothing invents them. An open gate holds the percent under 100 and
 * the word under "pronta"; the three closed together are the only way to
 * the 100 the panel paints.
 */
import { create } from "zustand";

export type RequestGateName = "validacao" | "entrega" | "teste";

export type RequestGates = {
  validacao: boolean;
  entrega: boolean;
  teste: boolean;
};

export type GatesState = Readonly<Record<string, RequestGates>>;

/** The gates in the order the owner reads them: what is missing comes first. */
export const GATE_ORDER: readonly RequestGateName[] = [
  "validacao",
  "entrega",
  "teste",
];

export const GATE_LABEL: Record<RequestGateName, string> = {
  validacao: "validar",
  entrega: "entregar",
  teste: "testar",
};

export const emptyGates = (): RequestGates => ({
  validacao: false,
  entrega: false,
  teste: false,
});

export const gatesComplete = (gates: RequestGates | null | undefined): boolean =>
  gates !== null &&
  gates !== undefined &&
  gates.validacao &&
  gates.entrega &&
  gates.teste;

/** The first gate still open, or null when the set is complete. */
export const firstOpenGate = (
  gates: RequestGates | null | undefined,
): RequestGateName | null => {
  if (gates === null || gates === undefined) return "validacao";
  for (const gate of GATE_ORDER) if (!gates[gate]) return gate;
  return null;
};

type GatesStore = {
  byRequest: GatesState;
  closeGate: (requestId: string, gate: RequestGateName) => void;
};

export const useRequestGatesStore = create<GatesStore>((set) => ({
  byRequest: {},
  closeGate: (requestId, gate) =>
    set((s) => {
      const current = s.byRequest[requestId] ?? emptyGates();
      if (current[gate]) return s;
      return {
        byRequest: {
          ...s.byRequest,
          [requestId]: { ...current, [gate]: true },
        },
      };
    }),
}));

/** The gates of a request id (all open when never touched). */
export const gatesOf = (
  byRequest: GatesState,
  requestId: string | null | undefined,
): RequestGates | null =>
  requestId === null || requestId === undefined
    ? null
    : (byRequest[requestId] ?? null);
