/**
 * Trava de largura do terminal: o conteudo nunca pode passar do pane.
 *
 * O `fit` do addon calcula as colunas a partir da largura disponivel e acerta na
 * quase totalidade dos casos - seis cenarios medidos no binario instalado
 * (estreitar e alargar a janela pela alca, abrir e fechar o sidebar, arrastar o
 * divisor, TUI ocupado repintando) nao produziram transbordo nenhum. O relato do
 * usuario, porem, e de texto sumindo por baixo do sidebar, e um invariante que
 * so vale "quase sempre" nao e invariante: aqui ele passa a ser conferido depois
 * de cada `fit`, e o que sobrar e cortado em colunas.
 */

/** Folga: sub-pixel de layout nao e transbordo. */
export const TOLERANCE_PX = 2;

/**
 * Quantas colunas tirar para o conteudo caber no pane.
 *
 * `0` quando ja cabe. Nunca devolve mais colunas do que existem menos uma: um
 * terminal de zero coluna nao renderiza nada e seria pior que o defeito.
 */
export function colsToTrim(
  screenWidth: number,
  paneWidth: number,
  cols: number,
): number {
  if (!(cols > 0) || !(screenWidth > 0) || !(paneWidth > 0)) return 0;
  const excedente = screenWidth - paneWidth;
  if (excedente <= TOLERANCE_PX) return 0;
  const larguraDaCelula = screenWidth / cols;
  if (!(larguraDaCelula > 0)) return 0;
  return Math.min(cols - 1, Math.ceil(excedente / larguraDaCelula));
}
