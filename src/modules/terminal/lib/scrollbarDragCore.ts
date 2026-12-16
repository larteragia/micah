/**
 * Nucleo puro do arrasto da barra de rolagem do terminal.
 *
 * Sem DOM: a conta que traduz a posicao do mouse na linha do buffer mora aqui
 * para poder ser testada sozinha. O modulo com DOM (scrollbarDrag.ts) so le a
 * geometria e escreve `term.scrollToLine`.
 */

export type DragGeometry = {
  /** Topo do trilho na viewport. */
  trackTop: number;
  trackHeight: number;
  /** Topo do slider na viewport, como o xterm o desenhou. */
  sliderTop: number;
  sliderHeight: number;
  /** Ultima linha do buffer que pode virar topo da tela. */
  maxLine: number;
};

export type DragStart = {
  /** Distancia do topo do slider ate onde a mao pegou. */
  grab: number;
  /** Quanto o slider pode andar dentro do trilho. */
  travel: number;
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Decide se o gesto comeca e onde a mao pegou o slider.
 *
 * `null` quando nao ha o que rolar: buffer alternativo (TUI de tela cheia) tem
 * `maxLine <= 0`, e slider do tamanho do trilho tem `travel <= 0`. Nos dois
 * casos a barra imovel e o comportamento correto, nao o defeito.
 */
export function beginDrag(clientY: number, g: DragGeometry): DragStart | null {
  if (!(g.maxLine > 0)) return null;
  const travel = g.trackHeight - g.sliderHeight;
  if (!(travel > 0)) return null;
  // Clique no trilho vazio: o slider se centra no ponto e o arrasto ja comeca,
  // que e o que a mao espera de uma barra fina.
  const onSlider =
    clientY >= g.sliderTop && clientY <= g.sliderTop + g.sliderHeight;
  const grab = onSlider ? clientY - g.sliderTop : g.sliderHeight / 2;
  return { grab, travel };
}

/**
 * Linha do buffer para a posicao atual do mouse.
 *
 * A geometria e relida a cada movimento: durante o arrasto o PTY continua
 * escrevendo (o buffer cresce, o xterm reencolhe o slider) e um `fit()` pode
 * mudar `rows` e o topo do trilho. Congelar os numeros no `mousedown` faz o
 * slider desgrudar do cursor num terminal que esta imprimindo.
 */
export function lineAt(clientY: number, grab: number, g: DragGeometry): number {
  const travel = g.trackHeight - g.sliderHeight;
  if (!(travel > 0) || !(g.maxLine > 0)) return 0;
  const top = clamp(clientY - grab - g.trackTop, 0, travel);
  return Math.round((top / travel) * g.maxLine);
}
