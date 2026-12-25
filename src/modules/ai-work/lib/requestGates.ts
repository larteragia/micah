/**
 * The gates of a request's end (owner, 23/12 — the Law: "100% é só quando
 * estiver validade, entregue, testado"): a request whose work ended is
 * STILL not pronta until the human closes validação, entrega and teste.
 * The transcript cannot see those: they are marked here, per session and
 * request key, kept on disk (request_gates.rs), and nothing invents them. An open gate holds the percent under 100 and
 * the word under "pronta"; the three closed together are the only way to
 * the 100 the panel paints.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { toast } from "sonner";
import { useEffect, useRef } from "react";
import { create } from "zustand";
import { useTabWorkStore } from "@/modules/tabs/lib/tabWorkStore";
import type { TabWork } from "@/modules/tabs/lib/tabGlow";
import { entregaDaAI, type RequestGates } from "./progress";
export type { RequestGates };

export type RequestGateName = "validacao" | "entrega" | "teste";

/** Session id, then request key. */
export type GatesState = Readonly<
  Record<string, Readonly<Record<string, RequestGates>>>
>;

/** What the backend says is closed: request key, then gate, then its time. */
export type StoredRequests = Record<
  string,
  Partial<Record<RequestGateName, number>>
>;

/** When each request of a session became pronta: the `teste` gate's stamp. */
export type DeliveredState = Readonly<
  Record<string, Readonly<Record<string, number>>>
>;

/** When each session was last seen (`sessions.<sessao>.visto`, card 5). */
export type SeenState = Readonly<Record<string, number>>;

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

/** Only ever adds; the same reference when there is nothing new. The stamp
 * of a closing `teste` gate is kept: it is when the delivery happened, and
 * what the tile's orange answers to (card 5). */
export const mergeGates = (
  state: { gates: GatesState; deliveredAt: DeliveredState },
  session: string,
  requests: StoredRequests,
): { gates: GatesState; deliveredAt: DeliveredState } => {
  const known = state.gates[session] ?? {};
  const next = { ...known };
  const stamps: Record<string, number> = {
    ...(state.deliveredAt[session] ?? {}),
  };
  let changed = false;
  let stamped = false;
  for (const [request, stored] of Object.entries(requests)) {
    for (const gate of GATE_ORDER) {
      if (typeof stored[gate] !== "number" || next[request]?.[gate]) continue;
      next[request] = { ...(next[request] ?? emptyGates()), [gate]: true };
      if (gate === "teste") {
        stamps[request] = stored[gate];
        stamped = true;
      }
      changed = true;
    }
  }
  if (!changed) return { gates: state.gates, deliveredAt: state.deliveredAt };
  return {
    gates: { ...state.gates, [session]: next },
    deliveredAt: stamped
      ? { ...state.deliveredAt, [session]: stamps }
      : state.deliveredAt,
  };
};

/**
 * Whether the delivery named stands without ciência: THE one rule of
 * delivery (H3, lib/progress) — the same the tile's orange answers to —
 * seen against the last visit (a visit of a session never seen is 0). This
 * is the one case the tile wears the orange, and the one case the app
 * writes a visit on.
 */
export const entregaPendente = (
  state: {
    deliveredAt: DeliveredState;
    seenBySession: SeenState;
    gatesBySession?: GatesState;
  },
  sessao: string | null | undefined,
  key: string | null | undefined,
  work?: Pick<TabWork, "state" | "pedido"> | null,
): boolean => {
  if (sessao === null || sessao === undefined) return false;
  if (key === null || key === undefined) return false;
  const entrega = entregaDaAI({
    status: work?.pedido?.status ?? null,
    semResposta: work?.pedido?.semResposta === true,
    segundoPlano: work?.state === "live",
    porcento: work?.pedido?.porcento,
    gates: gatesOf(state.gatesBySession ?? {}, sessao, key),
    testeEm: state.deliveredAt[sessao]?.[key],
    fimTurnoMs: work?.pedido?.fimTurnoMs,
  });
  return (
    entrega !== null && entrega.entregueEm > (state.seenBySession[sessao] ?? 0)
  );
};

export const UNSAVED_WARNING =
  "A marca vale só até fechar o app: não consegui gravar.";
const RETRY_MS = [1000, 5000, 15000];

type Mark = { session: string; request: string; gate: RequestGateName };

/** Marks the backend has not confirmed yet. */
const unsaved = new Map<string, Mark>();

/** The visits the backend has not confirmed (AX5, H13): tried again on the
 * next focus, after the one that failed was undone in the store. */
const vistas = new Map<string, number>();

/** `step` is the place in the retry schedule; null retries only this once. */
async function save(key: string, mark: Mark, step: number | null) {
  try {
    await invoke("request_gates_close", mark);
    unsaved.delete(key);
  } catch (error) {
    console.warn("request gates: not saved", error);
    if (step === null || !unsaved.has(key)) return;
    const wait = RETRY_MS[step];
    if (wait === undefined) {
      toast.warning(UNSAVED_WARNING, { id: "request-gates" });
      return;
    }
    setTimeout(() => {
      if (unsaved.has(key)) void save(key, mark, step + 1);
    }, wait);
  }
}

/** Writes the visit to the disk; false when the host refused it. */
async function gravaVista(session: string, at: number): Promise<boolean> {
  try {
    await invoke("request_gates_seen", { session });
    vistas.delete(session);
    return true;
  } catch (error) {
    console.warn("request gates: visit not saved", error);
    vistas.set(session, at);
    return false;
  }
}

type GatesStore = {
  bySession: GatesState;
  deliveredAt: DeliveredState;
  seenBySession: SeenState;
  closeGate: (
    session: string,
    request: string,
    gate: RequestGateName,
  ) => void;
  merge: (session: string, requests: StoredRequests) => void;
  /** This window saw the delivery: writes the visit and keeps the stamp. */
  markSeen: (session: string) => void;
  /** Another window saw it: keeps the stamp, writes nothing. */
  noteSeen: (session: string, at: number) => void;
  /** A visit the backend refused is undone (AX5, H13): the stamp returns to
   * what it was, unless a newer truth took its place meanwhile. */
  desfazVista: (session: string, antes: number, at: number) => void;
};

export const useRequestGatesStore = create<GatesStore>((set, get) => ({
  bySession: {},
  deliveredAt: {},
  seenBySession: {},
  closeGate: (session, request, gate) => {
    if (get().bySession[session]?.[request]?.[gate]) return;
    get().merge(session, { [request]: { [gate]: Date.now() } });
    const mark = { session, request, gate };
    const key = `${session} ${request} ${gate}`;
    unsaved.set(key, mark);
    void save(key, mark, 0);
  },
  merge: (session, requests) =>
    set((s) => {
      const next = mergeGates(
        { gates: s.bySession, deliveredAt: s.deliveredAt },
        session,
        requests,
      );
      return next.gates === s.bySession && next.deliveredAt === s.deliveredAt
        ? s
        : { bySession: next.gates, deliveredAt: next.deliveredAt };
    }),
  markSeen: (session) => {
    const antes = get().seenBySession[session] ?? 0;
    const at = Date.now();
    if (at <= antes) return;
    get().noteSeen(session, at);
    void gravaVista(session, at).then((gravou) => {
      // The visit that did not write is undone (AX5, H13): the screen does
      // not lie — the orange stands again — and the next focus tries again.
      if (!gravou) get().desfazVista(session, antes, at);
    });
  },
  noteSeen: (session, at) =>
    set((s) =>
      (s.seenBySession[session] ?? 0) >= at
        ? s
        : { seenBySession: { ...s.seenBySession, [session]: at } },
    ),
  desfazVista: (session, antes, at) =>
    set((s) => {
      if (s.seenBySession[session] !== at) return s;
      const seenBySession = { ...s.seenBySession };
      if (antes === 0) delete seenBySession[session];
      else seenBySession[session] = antes;
      return { seenBySession };
    }),
}));

/** A load that fails is asked again on the same schedule as a mark. */
async function loadGates(step = 0) {
  try {
    const { sessions, seen } = await invoke<{
      sessions: Record<string, StoredRequests>;
      seen?: Record<string, number>;
    }>("request_gates_load");
    for (const [session, requests] of Object.entries(sessions))
      useRequestGatesStore.getState().merge(session, requests);
    for (const [session, at] of Object.entries(seen ?? {}))
      useRequestGatesStore.getState().noteSeen(session, at);
  } catch (error) {
    console.warn("request gates: not loaded", error);
    const wait = RETRY_MS[step];
    if (wait !== undefined) setTimeout(() => void loadGates(step + 1), wait);
  }
}

let started = false;

/** Once per window: loads, follows the other windows, rereads on focus. */
export function initRequestGates(): void {
  if (started) return;
  started = true;
  void listen<{ session: string; requests: StoredRequests }>(
    "micah:request-gates",
    ({ payload }) =>
      useRequestGatesStore
        .getState()
        .merge(payload.session, payload.requests),
  ).catch((error) => console.warn("request gates: no events", error));
  // The visit of the other window: the orange goes down here too, and no
  // second command is written for what this window did not see.
  void listen<{ session: string; at: number }>(
    "micah:request-seen",
    ({ payload }) =>
      useRequestGatesStore.getState().noteSeen(payload.session, payload.at),
  ).catch((error) => console.warn("request gates: no events", error));
  window.addEventListener("focus", () => {
    for (const [key, mark] of unsaved) void save(key, mark, null);
    for (const [session, at] of vistas) void gravaVista(session, at);
    void loadGates();
  });
  void loadGates();
}

/**
 * The ciência of the active tab (card 5, A9): seeing is marking. The tab
 * being switched to marks a pending delivery; so does a delivery happening
 * while the tab already is the active one, since the effect follows the
 * stamp and not only the switch. The first paint marks nothing (a delivery
 * unseen survives a crash), and a tab without a session, or without a
 * pending delivery, writes nothing at all.
 */
export function useCienciaDaEntrega(tabId: number | null): void {
  const work = useTabWorkStore((s) =>
    tabId === null ? undefined : s.byTab[tabId],
  );
  const sessao = work?.sessao;
  const key = work?.pedido?.key;
  const deliveredAt = useRequestGatesStore((s) => s.deliveredAt);
  const seenBySession = useRequestGatesStore((s) => s.seenBySession);
  const gatesBySession = useRequestGatesStore((s) => s.bySession);
  const markSeen = useRequestGatesStore((s) => s.markSeen);
  const primeira = useRef(true);
  useEffect(() => {
    if (primeira.current) {
      primeira.current = false;
      return;
    }
    if (
      !entregaPendente(
        { deliveredAt, seenBySession, gatesBySession },
        sessao,
        key,
        work,
      )
    )
      return;
    if (!document.hasFocus()) return;
    markSeen(sessao as string);
  }, [work, sessao, key, deliveredAt, seenBySession, gatesBySession, markSeen]);
  // Seeing counts only with the window focused (H4): a delivery at night
  // with nobody looking stays orange until morning. The focus coming back
  // runs the same check on the stores' fresh state — the pending delivery
  // that arrived in the dark is marked then.
  useEffect(() => {
    if (tabId === null) return;
    const aoVoltar = (): void => {
      const agora = useRequestGatesStore.getState();
      const lido = useTabWorkStore.getState().byTab[tabId];
      const sessao = lido?.sessao;
      const key = lido?.pedido?.key;
      if (
        !entregaPendente(
          {
            deliveredAt: agora.deliveredAt,
            seenBySession: agora.seenBySession,
            gatesBySession: agora.bySession,
          },
          sessao,
          key,
          lido,
        )
      )
        return;
      if (!document.hasFocus()) return;
      agora.markSeen(sessao as string);
    };
    window.addEventListener("focus", aoVoltar);
    return () => window.removeEventListener("focus", aoVoltar);
  }, [tabId]);
}

/** The gates of one request of one session (null when never touched). */
export const gatesOf = (
  bySession: GatesState,
  session: string | null | undefined,
  request: string | null | undefined,
): RequestGates | null =>
  session && request ? (bySession[session]?.[request] ?? null) : null;
