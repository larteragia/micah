/**
 * Nucleo puro da barra de rolagem para TUI de tela cheia.
 *
 * No buffer alternativo o terminal nao guarda linha nenhuma: quem tem o
 * historico e o programa (o Claude Code, por exemplo), e a unica forma de andar
 * nele e mandar teclas. Medido no Claude Code v2.1.250 rodando no Micah:
 * `PageUp` sobe e `PageDown` desce, de forma simetrica; a roda vira evento SGR
 * (`ESC[<64;x;yM`) e ele ignora. Entao a barra desta tela nao representa uma
 * posicao lida do terminal - ela conta paginas que o Micah mandou.
 */

/** Altura fixa do polegar, em px. Sem total conhecido, nao ha proporcao. */
export const THUMB_HEIGHT = 72;
/** Quanto de arrasto vale uma pagina. 48px dao ~24 paginas de curso em 1232. */
export const PIXELS_PER_PAGE = 48;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Curso util do polegar dentro do trilho. */
export function travelOf(trackHeight: number): number {
  return Math.max(0, trackHeight - THUMB_HEIGHT);
}

/**
 * Posicao do polegar (0 = topo alcancado, 1 = fim do historico) para o cursor.
 */
export function positionFor(
  clientY: number,
  grab: number,
  trackTop: number,
  trackHeight: number,
): number {
  const travel = travelOf(trackHeight);
  if (travel <= 0) return 1;
  return clamp((clientY - grab - trackTop) / travel, 0, 1);
}

/**
 * Paginas a mandar para sair de `from` e chegar em `to`.
 *
 * Positivo desce (PageDown), negativo sobe (PageUp). O resto fica para o proximo
 * movimento: arrastar devagar nao pode engolir o deslocamento.
 */
export function pagesBetween(
  from: number,
  to: number,
  trackHeight: number,
): number {
  const travel = travelOf(trackHeight);
  if (travel <= 0) return 0;
  const raw = ((to - from) * travel) / PIXELS_PER_PAGE;
  // Trunca com folga: uma pagina exata sai da divisao como 0.9999999999999998 em
  // ponto flutuante, e `trunc` a jogaria fora, deixando o arrasto travado sem
  // nunca completar a conta. O epsilon so recupera o que a divisao perdeu.
  // (E `trunc` ainda devolveria -0 para fracao negativa, que nao e negativo nem
  // positivo em nenhuma comparacao util.)
  const eps = 1e-6;
  const pages = raw > 0 ? Math.floor(raw + eps) : Math.ceil(raw - eps);
  return pages === 0 ? 0 : pages;
}

/** Posicao equivalente a `pages` paginas a partir de `from`. */
export function positionAfter(
  from: number,
  pages: number,
  trackHeight: number,
): number {
  const travel = travelOf(trackHeight);
  if (travel <= 0) return from;
  return clamp(from + (pages * PIXELS_PER_PAGE) / travel, 0, 1);
}

/** Deslocamento do polegar em px, para desenhar. */
export function thumbTop(position: number, trackHeight: number): number {
  return clamp(position, 0, 1) * travelOf(trackHeight);
}
