import { injectGridNotice } from "@/modules/terminal/lib/useTerminalSession";

const DIM = "\x1b[2m";
const REVERSE = "\x1b[7m";
const RESET = "\x1b[0m";

/** Terminal-ready text: lines joined with CR-newlines and one trailing
 * newline so the shell's next redraw starts on a fresh line. */
export function gridText(lines: string[]): string {
  return `${lines.join("\r\n")}\r\n`;
}

export function sendNotice(leafId: number, lines: string[]): boolean {
  return injectGridNotice(leafId, gridText(lines));
}

export function sentLines(side: string): string[] {
  return [`${DIM}-> @${side}: enviado, aguardando resposta...${RESET}`];
}

export function sendSentNotice(leafId: number, side: string): boolean {
  return sendNotice(leafId, sentLines(side));
}

/** Char cap on the answer body: a single unbroken line must not flood the
 * grid or the scrollback either. */
const ANSWER_MAX_CHARS = 20_000;
const LINE_MAX_CHARS = 2_000;

/** The answer from the far side, stamped with the bridge label. A sessionId
 * adds the hint that opens the real session over there. */
export function answerLines(
  side: string,
  answer: string,
  maxLines: number,
  sessionId: string | null,
): string[] {
  const cutByChars = answer.length > ANSWER_MAX_CHARS;
  const raw = cutByChars
    ? answer.slice(0, ANSWER_MAX_CHARS)
    : answer.replace(/\r?\n/g, "\r\n").replace(/\r\n$/, "");
  const parts = raw.split("\r\n");
  const shown = parts
    .slice(0, maxLines)
    .map((line) =>
      line.length > LINE_MAX_CHARS ? `${line.slice(0, LINE_MAX_CHARS)}...` : line,
    );
  const lines = [`${REVERSE} @${side} ${RESET}`, ...shown];
  if (cutByChars) {
    lines.push(
      `${DIM}(... resposta cortada em ${ANSWER_MAX_CHARS} caracteres - o restante ficou na sessao de la)${RESET}`,
    );
  } else if (parts.length > maxLines) {
    lines.push(
      `${DIM}(... ${parts.length - maxLines} linhas cortadas - a resposta completa ficou na sessao de la)${RESET}`,
    );
  }
  if (sessionId) {
    lines.push(
      `${DIM}(sessao la: ${sessionId} - para abrir aba de verdade: claude --resume ${sessionId})${RESET}`,
    );
  }
  return lines;
}

export function sendAnswerNotice(
  leafId: number,
  side: string,
  answer: string,
  maxLines: number,
  sessionId: string | null,
): boolean {
  return sendNotice(leafId, answerLines(side, answer, maxLines, sessionId));
}

/** Failure with the far-side hint: a timed-out call often still completed
 * over there, and the transcript survives the kill. */
export function errorLines(side: string, error: string): string[] {
  return [
    `${DIM}ponte @${side} falhou: ${error}${RESET}`,
    `${DIM}(a sessao pode ter ficado la mesmo assim - veja o AI at Work de @${side})${RESET}`,
  ];
}

export function sendErrorNotice(
  leafId: number,
  side: string,
  error: string,
): boolean {
  return sendNotice(leafId, errorLines(side, error));
}
