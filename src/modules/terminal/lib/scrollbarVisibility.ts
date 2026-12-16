import type { Terminal } from "@xterm/xterm";

/**
 * A barra do terminal so existe quando ha o que rolar.
 *
 * O commit e828765 deixou o trilho `visibility: visible` o tempo todo, para
 * vencer a colisao entre a classe `invisible` do xterm e a utilitaria de mesmo
 * nome do Tailwind. Isso consertou a barra que nunca aparecia e criou outra
 * coisa: num TUI de tela cheia (buffer alternativo) nao existe scrollback, o
 * xterm desenha o slider do TAMANHO DO TRILHO e a barra fica parada por
 * definicao. Foi o que o usuario viu com o Claude Code aberto: "uma barra de
 * rolagem que nao funciona, ela e enorme e nao sobe nem desce".
 *
 * Medido no binario instalado (Xvfb, `seq 1 400 | less`): trilho 1232, slider
 * 1232 enquanto o alt-screen esta de pe; ao sair, slider 170. Nenhum terminal
 * rola o buffer alternativo - a roda ali vira seta e quem rola e o proprio TUI
 * (medido: `less` andou do 1 para o 2 com a roda).
 *
 * Entao o estado "nao ha o que rolar" deixa de ser uma barra cheia e passa a ser
 * barra nenhuma. O atributo abaixo e o interruptor; o CSS em globals.css so
 * pinta o trilho quando ele esta presente.
 */
export const SCROLLABLE_ATTR = "data-micah-term-scrollable";
/** Ligado enquanto um TUI de tela cheia esta no ar (buffer alternativo). */
export const ALT_ATTR = "data-micah-term-alt";

export function attachScrollbarVisibility(
  term: Terminal,
  host: HTMLElement,
): () => void {
  let last: boolean | null = null;
  let lastAlt: boolean | null = null;
  const sync = () => {
    // `length` e o buffer ATIVO: no alternativo ele vale exatamente `rows`.
    const scrollable = term.buffer.active.length > term.rows;
    if (scrollable !== last) {
      last = scrollable;
      if (scrollable) host.setAttribute(SCROLLABLE_ATTR, "1");
      else host.removeAttribute(SCROLLABLE_ATTR);
    }
    // No buffer alternativo o historico e do programa, e quem rola e a barra de
    // paginas do Micah (altScrollbar.ts), nao a do xterm.
    const alt = term.buffer.active.type === "alternate";
    if (alt === lastAlt) return;
    lastAlt = alt;
    if (alt) host.setAttribute(ALT_ATTR, "1");
    else host.removeAttribute(ALT_ATTR);
  };
  sync();
  // `onRender` dispara muito, e por isso a comparacao acima sai antes de tocar
  // no DOM: o trabalho por quadro e uma subtracao.
  const disposers = [
    term.onRender(sync),
    term.onResize(sync),
    term.buffer.onBufferChange(sync),
  ];
  return () => {
    for (const d of disposers) d.dispose();
  };
}
