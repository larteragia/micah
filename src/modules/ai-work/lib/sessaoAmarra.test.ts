import { describe, expect, it } from "vitest";
import { boundPick, isCavaloTuiTab } from "./sessionPick";

const A = "aaaaaaaa-1111-4222-8333-444444444444";

describe("amarra aba-sessão (card aiwork-redesign A1)", () => {
  it("o pick de uma aba amarrada é a amarra, sem consultar mais nada", () => {
    expect(boundPick(A)).toEqual({ session: A, why: "amarrada" });
  });
});
describe("a aba do Cavalo tem cabecalho honesto", () => {
  it("titulo com cavalo+tui e o por que do espelho apontam a aba do Cavalo", () => {
    expect(isCavaloTuiTab("TUI CAVALO MAGICO 66c2a486", "none")).toBe(true);
    expect(isCavaloTuiTab(null, "tui-recente")).toBe(true);
    expect(isCavaloTuiTab("terminal", "none")).toBe(false);
    expect(isCavaloTuiTab("projeto exemplo", "none")).toBe(false);
  });
});
