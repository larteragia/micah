import { beforeEach, describe, expect, it } from "vitest";
import { noteLive, resetLiveSessions } from "./liveSessions";
import {
  respostaPessoaEm,
  teclaDeResposta,
  useRespostaPessoaStore,
} from "./respostaPessoa";

/**
 * The capture of the person's answer (H10, card 5): a response key (Enter,
 * Esc, a digit 1–9) typed in the terminal takes the instant, by the session
 * the leaf's live claude demonstrably drives, in memory only. Nothing typed
 * is read or kept.
 */
const LEAF = 7;
const S = "0a1b2c3d-1a2b-4c3d-8e4f-001122334455";
const outro = (n: number): string =>
  `${n.toString(16).padStart(8, "0")}-aaaa-4bbb-8ccc-0000000000ff`;

beforeEach(() => {
  resetLiveSessions();
  useRespostaPessoaStore.setState({ porSessao: {} });
});

describe("teclaDeResposta", () => {
  it("a response key takes the instant, by the session the leaf drives", () => {
    noteLive(LEAF, S, "pty");
    teclaDeResposta(LEAF, "\r", 1000);
    expect(respostaPessoaEm(S)).toBe(1000);
    teclaDeResposta(LEAF, "\x1b", 2000);
    expect(respostaPessoaEm(S)).toBe(2000);
    for (const digito of ["1", "5", "9"]) {
      teclaDeResposta(LEAF, digito, 3000);
      expect(respostaPessoaEm(S)).toBe(3000);
    }
    // Outro folha, outra sessão: a resposta não vaza.
    noteLive(LEAF + 1, outro(2), "pty");
    teclaDeResposta(LEAF + 1, "1", 4000);
    expect(respostaPessoaEm(outro(2))).toBe(4000);
    expect(respostaPessoaEm(S)).toBe(3000);
  });

  it("anything else typed is not an answer", () => {
    noteLive(LEAF, S, "pty");
    for (const data of [
      "",
      "12",
      "a",
      " ",
      "\n",
      "\r\n",
      "0",
      "1\r",
      "\x1b[A",
      "\x1b[I",
      "\x1b[?1;2c",
      "\x1b[200~um colar\x1b[201~",
    ]) {
      teclaDeResposta(LEAF, data, 5000);
    }
    expect(respostaPessoaEm(S)).toBeNull();
    expect(useRespostaPessoaStore.getState().porSessao).toEqual({});
  });

  it("a leaf with no live claude names no session: nothing is kept", () => {
    teclaDeResposta(LEAF, "\r", 1000);
    expect(respostaPessoaEm(S)).toBeNull();
    expect(useRespostaPessoaStore.getState().porSessao).toEqual({});
  });

  it("in memory only, at most 256 sessions", () => {
    for (let i = 0; i < 300; i++) {
      const leaf = 1000 + i;
      noteLive(leaf, outro(i + 10), "pty");
      teclaDeResposta(leaf, "\r", i);
    }
    noteLive(LEAF, S, "pty");
    teclaDeResposta(LEAF, "1", 9999);
    expect(respostaPessoaEm(S)).toBe(9999);
    expect(
      Object.keys(useRespostaPessoaStore.getState().porSessao).length,
    ).toBeLessThanOrEqual(256);
  });
});
