import { describe, expect, it } from "vitest";
import type { MediaError } from "./native";
import { encaixar, mensagemDoErro, proporcao } from "./tela";

describe("monitor box", () => {
  it("reads the ratio from the orientation", () => {
    expect(proporcao("16:9")).toBeCloseTo(1.7778, 4);
    expect(proporcao("9:16")).toBe(0.5625);
    expect(proporcao("4:5")).toBe(0.8);
    expect(proporcao("1:1")).toBe(1);
  });

  it("is bound by the width or by the height, never past either", () => {
    expect(encaixar({ largura: 800, altura: 900 }, 16 / 9)).toEqual({
      largura: 800,
      altura: 450,
    });
    expect(encaixar({ largura: 800, altura: 320 }, 0.5625)).toEqual({
      largura: 180,
      altura: 320,
    });
  });

  it("is empty while there is no room", () => {
    const nada = { largura: 0, altura: 0 };
    expect(encaixar({ largura: 0, altura: 300 }, 1)).toEqual(nada);
    expect(encaixar({ largura: 300, altura: -8 }, 1)).toEqual(nada);
  });
});

describe("error text", () => {
  it("has a sentence for every error of media.rs", () => {
    const detail = "x";
    const erros: MediaError[] = [
      { kind: "not-configured" },
      { kind: "invalid-config", detail },
      { kind: "unavailable", root: "/m" },
      { kind: "invalid-path", detail },
      { kind: "not-found" },
      { kind: "corrupt", detail },
      { kind: "stale-revision", current: 2 },
      { kind: "io", detail },
    ];
    const textos = erros.map(mensagemDoErro);
    expect(new Set(textos).size).toBe(erros.length);
    expect(textos.every((t) => t.length > 20)).toBe(true);
    expect(textos[0]).toBe("Raiz de mídia não configurada nesta máquina");
    expect(textos[2]).toBe("Pasta de mídia indisponível");
  });
});
