import { describe, expect, it } from "vitest";
import {
  boundPick,
  firstBindDecision,
  isCavaloTuiTab,
  reanchorDecision,
} from "./sessionPick";
import { pickLive } from "./useSessionScope";

const A = "aaaaaaaa-1111-4222-8333-444444444444";
const B = "bbbbbbbb-1111-4222-8333-444444444444";

describe("amarra aba-sessão (card aiwork-redesign A1)", () => {
  it("a primeira resolução vira a amarra: uuid da cadeia é o binding", () => {
    expect(firstBindDecision(null, { session: A, why: "auto-recent" })).toBe(A);
    expect(firstBindDecision(null, { session: A, why: "live-recent" })).toBe(A);
    expect(
      firstBindDecision(null, {
        session: A.toUpperCase(),
        why: "live-process",
      }),
    ).toBe(A);
    // Um slug do espelho (TUI do Cavalo) nunca vira amarra: é janela viva,
    // não conversa desta aba.
    expect(
      firstBindDecision(null, {
        session: "tui-sessao-exemplo",
        why: "tui-recente",
      }),
    ).toBeNull();
    expect(firstBindDecision(null, { session: null, why: "none" })).toBeNull();
  });

  it("com a amarra já feita, nada se re-resolve: a decisão de primeira amarra é null", () => {
    expect(firstBindDecision(A, { session: B, why: "auto-recent" })).toBeNull();
    expect(firstBindDecision(A, { session: A, why: "live-recent" })).toBeNull();
  });

  it("a amarrada vence a viva alheia: sessão mais recente de outro painel não entra", () => {
    // O painel de uma aba amarrada nem lê o diretório: o pick é a amarra.
    // A viva alheia chegaria pelo live de OUTRO painel - e o pickLive de
    // outro painel é null, logo a re-âncora não pode nem vê-la.
    const alheia = pickLive({ leafId: 9, session: B, why: "live-recent" }, 7);
    expect(alheia).toBeNull();
    expect(reanchorDecision(A, alheia)).toBeNull();
    // E mesmo que a cadeia apontasse para ela, o pick amarrado não consulta
    // a cadeia: boundPick fixa o resultado.
    expect(boundPick(A)).toEqual({ session: A, why: "amarrada" });
    expect(boundPick(A).why).not.toBe("auto-recent");
    expect(boundPick(A).why).not.toBe("live-recent");
  });

  it("a re-âncora só vê o evento do próprio painel: o claude DESTE foco mudou de sessão", () => {
    const ownPane = pickLive({ leafId: 7, session: B, why: "live-recent" }, 7);
    expect(reanchorDecision(A, ownPane)).toBe(B);
    expect(reanchorDecision(B, ownPane)).toBeNull();
    // Sem claude no painel, sem re-âncora: a amarra fica.
    expect(reanchorDecision(A, null)).toBeNull();
    expect(
      reanchorDecision(A, { session: null, why: "live-recent" as const }),
    ).toBeNull();
  });
});
describe("a aba do Cavalo tem cabecalho honesto", () => {
  it("titulo com cavalo+tui e o por que do espelho apontam a aba do Cavalo", () => {
    expect(isCavaloTuiTab("TUI CAVALO MAGICO 66c2a486", "none")).toBe(true);
    expect(isCavaloTuiTab(null, "tui-recente")).toBe(true);
    expect(isCavaloTuiTab("terminal", "none")).toBe(false);
    expect(isCavaloTuiTab("projeto denizefit", "auto-recent")).toBe(false);
  });
});
