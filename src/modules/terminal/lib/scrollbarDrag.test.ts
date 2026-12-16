import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TRACK_SELECTOR } from "./scrollbarDrag";
import { beginDrag, type DragGeometry, lineAt } from "./scrollbarDragCore";

// Geometria medida no binario instalado (docs/provas/0828-barra-drag-prova.txt):
// trilho de 1232px a partir do topo 49, slider de 172px no fim do trilho,
// 400 linhas de `seq` com 56 linhas de tela.
const G: DragGeometry = {
  trackTop: 49,
  trackHeight: 1232,
  sliderTop: 1109,
  sliderHeight: 172,
  maxLine: 346,
};

describe("beginDrag", () => {
  it("pega o slider onde a mao encostou", () => {
    const s = beginDrag(1150, G);
    expect(s).toEqual({ grab: 41, travel: 1060 });
  });

  it("centra o slider no clique em trilho vazio", () => {
    expect(beginDrag(400, G)).toEqual({ grab: 86, travel: 1060 });
  });

  it("nao comeca sem scrollback (buffer alternativo)", () => {
    expect(beginDrag(400, { ...G, maxLine: 0 })).toBeNull();
    expect(beginDrag(400, { ...G, maxLine: -3 })).toBeNull();
  });

  it("nao comeca com o slider ocupando o trilho inteiro", () => {
    expect(beginDrag(400, { ...G, sliderHeight: 1232 })).toBeNull();
  });
});

describe("lineAt", () => {
  const grab = 86;

  it("o topo do trilho e a primeira linha do buffer", () => {
    expect(lineAt(49 + 86, grab, G)).toBe(0);
  });

  it("o fim do trilho e a ultima linha rolavel", () => {
    expect(lineAt(49 + 1232, grab, G)).toBe(346);
  });

  it("o meio do trilho cai no meio do scrollback", () => {
    expect(lineAt(49 + 86 + 530, grab, G)).toBe(173);
  });

  it("prende o cursor arrastado para fora do trilho", () => {
    expect(lineAt(-9000, grab, G)).toBe(0);
    expect(lineAt(9000, grab, G)).toBe(346);
  });

  it("segue a geometria nova quando o buffer cresce durante o arrasto", () => {
    const meio = 49 + 86 + 530;
    expect(lineAt(meio, grab, G)).toBe(173);
    expect(lineAt(meio, grab, { ...G, maxLine: 1000 })).toBe(500);
  });

  it("nao divide por zero quando nao ha para onde rolar", () => {
    expect(lineAt(600, grab, { ...G, maxLine: 0 })).toBe(0);
    expect(lineAt(600, grab, { ...G, sliderHeight: 1232 })).toBe(0);
  });
});

describe("acoplamento com o xterm", () => {
  // O CSS que deixa a barra visivel e agarravel e o seletor que o arrasto usa
  // apontam para o MESMO elemento interno do xterm. Se um for renomeado e o
  // outro nao, a barra volta a ser imovel em silencio - o defeito de origem.
  it("o seletor do arrasto e o mesmo que globals.css estiliza", () => {
    const css = readFileSync("src/styles/globals.css", "utf8");
    expect(css).toContain(TRACK_SELECTOR);
  });
});
