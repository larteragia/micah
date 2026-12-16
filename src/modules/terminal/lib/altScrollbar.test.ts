import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  PIXELS_PER_PAGE,
  pagesBetween,
  positionAfter,
  positionFor,
  THUMB_HEIGHT,
  thumbTop,
  travelOf,
} from "./altScrollbarCore";

// Trilho medido no app: 1232px de altura.
const H = 1232;
const TRAVEL = H - THUMB_HEIGHT;

describe("positionFor", () => {
  it("o fundo do trilho e o fim do historico", () => {
    expect(positionFor(49 + TRAVEL, 0, 49, H)).toBe(1);
  });
  it("o topo do trilho e o ponto mais alto alcancado", () => {
    expect(positionFor(49, 0, 49, H)).toBe(0);
  });
  it("prende o cursor arrastado para fora do trilho", () => {
    expect(positionFor(-9000, 0, 49, H)).toBe(0);
    expect(positionFor(9000, 0, 49, H)).toBe(1);
  });
});

describe("pagesBetween", () => {
  it("subir manda pagina negativa", () => {
    // 4 * 48px de arrasto para cima = 4 PageUp.
    const alvo = 1 - (4 * PIXELS_PER_PAGE) / TRAVEL;
    expect(pagesBetween(1, alvo, H)).toBe(-4);
  });
  it("descer manda pagina positiva", () => {
    const de = 1 - (4 * PIXELS_PER_PAGE) / TRAVEL;
    expect(pagesBetween(de, 1, H)).toBe(4);
  });
  it("movimento menor que uma pagina nao manda nada, e nao perde o resto", () => {
    const meia = 1 - PIXELS_PER_PAGE / 2 / TRAVEL;
    expect(pagesBetween(1, meia, H)).toBe(0);
    const inteira = 1 - PIXELS_PER_PAGE / TRAVEL;
    expect(pagesBetween(1, inteira, H)).toBe(-1);
  });
});

describe("positionAfter", () => {
  it("anda o equivalente as paginas mandadas", () => {
    const p = positionAfter(1, -4, H);
    expect(p).toBeCloseTo(1 - (4 * PIXELS_PER_PAGE) / TRAVEL, 10);
  });
  it("nao passa das bordas", () => {
    expect(positionAfter(1, 50, H)).toBe(1);
    expect(positionAfter(0, -50, H)).toBe(0);
  });
});

describe("thumbTop", () => {
  it("desenha o polegar dentro do trilho", () => {
    expect(thumbTop(0, H)).toBe(0);
    expect(thumbTop(1, H)).toBe(TRAVEL);
    expect(travelOf(H)).toBe(TRAVEL);
  });
});

describe("acoplamento com o CSS", () => {
  it("globals.css desenha as duas classes que o modulo cria", () => {
    const css = readFileSync("src/styles/globals.css", "utf8");
    expect(css).toContain(".micah-alt-scrollbar");
    expect(css).toContain(".micah-alt-scrollbar-thumb");
    expect(css).toContain("[data-micah-term-alt]");
  });
});
