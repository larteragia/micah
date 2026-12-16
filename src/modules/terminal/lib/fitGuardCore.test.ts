import { describe, expect, it } from "vitest";
import { colsToTrim, TOLERANCE_PX } from "./fitGuardCore";

// Medido no binario instalado: pane 692px, .xterm-screen 670px, 67 colunas.
const CELULA = 670 / 67;

describe("colsToTrim", () => {
  it("nao corta quando o conteudo cabe", () => {
    expect(colsToTrim(670, 692, 67)).toBe(0);
  });

  it("nao corta por sub-pixel de layout", () => {
    expect(colsToTrim(692 + TOLERANCE_PX, 692, 67)).toBe(0);
  });

  it("corta o excedente em colunas inteiras, arredondando para cima", () => {
    // 3 celulas e meia de transbordo custam 4 colunas.
    expect(colsToTrim(692 + CELULA * 3.5, 692, 70)).toBe(4);
  });

  it("nunca zera o terminal", () => {
    expect(colsToTrim(1000, 1, 5)).toBe(4);
  });

  it("ignora geometria impossivel em vez de dividir por zero", () => {
    expect(colsToTrim(0, 692, 67)).toBe(0);
    expect(colsToTrim(670, 0, 67)).toBe(0);
    expect(colsToTrim(670, 692, 0)).toBe(0);
    expect(colsToTrim(Number.NaN, 692, 67)).toBe(0);
  });
});
