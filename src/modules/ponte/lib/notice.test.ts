import { describe, expect, it } from "vitest";
import { answerLines, errorLines, gridText, sentLines } from "./notice";

const DIM = "\x1b[2m";
const REVERSE = "\x1b[7m";
const RESET = "\x1b[0m";

describe("gridText", () => {
  it("joins with CR-newlines and ends with one", () => {
    expect(gridText(["a", "b"])).toBe("a\r\nb\r\n");
  });
});

describe("sentLines", () => {
  it("is a single dim status line", () => {
    expect(sentLines("laptop")).toEqual([
      `${DIM}-> @laptop: enviado, aguardando resposta...${RESET}`,
    ]);
  });
});

describe("answerLines", () => {
  it("stamps the bridge label above the answer", () => {
    const lines = answerLines("laptop", "PONG ponte", 200, null);
    expect(lines[0]).toBe(`${REVERSE} @laptop ${RESET}`);
    expect(lines[1]).toBe("PONG ponte");
    expect(lines).toHaveLength(2);
  });

  it("normalizes LF-only answers and drops the trailing newline", () => {
    const lines = answerLines("laptop", "um\ndois\n", 200, null);
    expect(lines).toEqual([`${REVERSE} @laptop ${RESET}`, "um", "dois"]);
  });

  it("truncates with the cut counter and points at the far transcript", () => {
    const answer = Array.from({ length: 10 }, (_, i) => `linha ${i}`).join(
      "\n",
    );
    const lines = answerLines("laptop", answer, 3, null);
    expect(lines).toHaveLength(5);
    expect(lines[4]).toBe(
      `${DIM}(... 7 linhas cortadas - a resposta completa ficou na sessao de la)${RESET}`,
    );
  });

  it("adds the resume hint when the far session id came in the envelope", () => {
    const lines = answerLines("laptop", "PONG", 200, "abc-123");
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe(
      `${DIM}(sessao la: abc-123 - para abrir aba de verdade: claude --resume abc-123)${RESET}`,
    );
  });
});

describe("errorLines", () => {
  it("carries the error and the far-side hint", () => {
    const lines = errorLines("laptop", "tempo esgotado");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("tempo esgotado");
    expect(lines[1]).toContain("AI at Work");
  });
});
