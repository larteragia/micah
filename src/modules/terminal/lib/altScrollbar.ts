import type { Terminal } from "@xterm/xterm";
import {
  pagesBetween,
  positionAfter,
  positionFor,
  THUMB_HEIGHT,
  travelOf,
} from "./altScrollbarCore";

/**
 * Barra de rolagem para quando um TUI toma a tela inteira.
 *
 * O Claude Code (e todo TUI de tela cheia) roda no buffer alternativo: medido,
 * ele abre com `ESC[?1049h` e liga o rastreio de mouse (`?1000h ?1002h ?1003h
 * ?1006h`). Ali o terminal nao guarda scrollback nenhum - `buffer.active.length`
 * e exatamente `rows` -, entao a barra do xterm nasce do tamanho do trilho e nao
 * tem para onde andar. Foi essa a barra "enorme que nao sobe nem desce" do
 * relato, e escondê-la resolveu a metade errada do problema: o usuario quer
 * rolar A COLUNA DO TERMINAL, que e onde ele passa o dia.
 *
 * O historico dessa tela pertence ao programa, nao ao terminal, e a unica porta
 * e o teclado. Medido no Claude Code v2.1.250 dentro do Micah: a roda vira
 * `ESC[<64;29;29M` e ele ignora, mas `PageUp` e `PageDown` andam na conversa e
 * voltam pelo mesmo caminho. Entao esta barra manda pagina: arrastar para cima
 * envia PageUp, para baixo PageDown, e o polegar acompanha a mao.
 *
 * O polegar tem altura fixa de proposito. O total de paginas do outro lado e
 * desconhecido, e fingir uma proporcao seria mentir sobre onde se esta.
 */
const PAGE_UP = "\x1b[5~";
const PAGE_DOWN = "\x1b[6~";
/** Ctrl+Home / Ctrl+End no encoding xterm — âncoras determinísticas do modo
 * b (medidas no claude 2.1.353, fix-a4c: C-Home -> início real, C-End -> fim). */
const CTRL_HOME = "\x1b[1;5H";
const CTRL_END = "\x1b[1;5F";
/** Release nestes limiares é âncora verdadeira, não mais passos contados. */
const ANCHOR_EDGE = 0.01;

export const ALT_ATTR = "data-micah-term-alt";
const TRACK_CLASS = "micah-alt-scrollbar";
const THUMB_CLASS = "micah-alt-scrollbar-thumb";

/**
 * Hooks do modo b (painel tmux em tela cheia COM mouse reporting — claude/GLM
 * fullscreen, E4): a posição é VIRTUAL, mantida pelo tmuxScrollbar.ts por
 * leaf, com ancoradouros que zeram qualquer erro de passos. Sem hooks (ou com
 * active() falso), o caminho de hoje é byte a byte o mesmo.
 */
export type AltScrollHooks = {
  /** Modo b ativo para o leaf do slot agora? */
  active(): boolean;
  /** Posição virtual 0..1 (1 = fundo/ao vivo) para `travelPx` de curso. */
  position(travelPx: number): number;
  /** A barra mandou `pages` páginas (negativo = PageUp) — conte no virtual. */
  onPages(pages: number): void;
  /** O app enviou Ctrl+End: âncora de fundo verdadeira. */
  onAnchorEnd(): void;
  /** O app enviou Ctrl+Home: âncora de topo verdadeira. */
  onAnchorHome(): void;
  /** A virtual mudou por fora (teclado, burst) — redesenhe. */
  subscribe(fn: () => void): () => void;
};

let activeDrag: (() => void) | null = null;

export function cancelAltScrollbarDrag(): void {
  activeDrag?.();
}

export function attachAltScrollbar(
  term: Terminal,
  host: HTMLElement,
  hooks?: AltScrollHooks,
): () => void {
  const scrollable = host.querySelector(".xterm-scrollable-element");
  if (!scrollable) {
    console.warn(
      "[micah] barra de tela cheia: '.xterm-scrollable-element' nao existe no host",
    );
    return () => {};
  }

  const track = document.createElement("div");
  track.className = TRACK_CLASS;
  const thumb = document.createElement("div");
  thumb.className = THUMB_CLASS;
  thumb.style.height = `${THUMB_HEIGHT}px`;
  track.appendChild(thumb);
  scrollable.appendChild(track);

  // 1 = coladinho no fim do historico, que e onde todo TUI comeca.
  let position = 1;
  // Fonte da posicao: no modo b quem manda e a virtual do leaf (hooks), que
  // já sabe dos ancoradouros; sem hooks, a contagem local de páginas de hoje.
  const travelNow = () =>
    travelOf(track.getBoundingClientRect().height);
  const currentPos = () => (hooks?.active() ? hooks.position(travelNow()) : position);
  // Desenhado em `calc`, nao em pixel medido: quando o buffer vira alternativo o
  // trilho ainda esta com `display: none` no mesmo quadro, `getBoundingClientRect`
  // devolve altura 0 e o polegar nascia colado no topo, sem nunca se corrigir -
  // e do topo nao ha para onde subir.
  const draw = () => {
    thumb.style.top = `calc((100% - ${THUMB_HEIGHT}px) * ${currentPos()})`;
  };
  draw();
  // A virtual mudou por fora (C-Home/C-End do teclado, burst de saida):
  // redesenhe na hora.
  const unsubscribe = hooks ? hooks.subscribe(draw) : null;

  const send = (pages: number) => {
    const key = pages < 0 ? PAGE_UP : PAGE_DOWN;
    for (let i = 0; i < Math.abs(pages); i++) term.input(key, true);
  };

  const onMouseDown = (ev: MouseEvent) => {
    if (ev.button !== 0) return;
    cancelAltScrollbarDrag();
    const trackRect = track.getBoundingClientRect();
    const thumbRect = thumb.getBoundingClientRect();
    const onThumb =
      ev.clientY >= thumbRect.top && ev.clientY <= thumbRect.bottom;
    const grab = onThumb ? ev.clientY - thumbRect.top : THUMB_HEIGHT / 2;
    ev.preventDefault();
    ev.stopPropagation();

    let alvo = currentPos();
    const goTo = (clientY: number) => {
      alvo = positionFor(clientY, grab, trackRect.top, trackRect.height);
      const pages = pagesBetween(currentPos(), alvo, trackRect.height);
      if (pages === 0) return;
      send(pages);
      if (hooks?.active()) hooks.onPages(pages);
      else position = positionAfter(position, pages, trackRect.height);
      draw();
    };
    goTo(ev.clientY);

    const onMove = (e: MouseEvent) => {
      if (e.buttons === 0) return stop();
      e.preventDefault();
      goTo(e.clientY);
    };
    const stop = () => {
      if (activeDrag === stop) activeDrag = null;
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("mouseup", stop, true);
      window.removeEventListener("blur", stop, true);
      // Soltar no limiar do fim e âncora determinística (plano E4, A4): os
      // passos desde o ancoradouro nunca bastam para aterrissar no extremo
      // real de uma conversa longa ("a barra trava no topo sem chegar ao
      // início", P1) — o C-Home/C-End manda a vista para o extremo VERDADEIRO
      // e a virtual reancora, sem erro cumulativo.
      if (hooks?.active()) {
        if (alvo >= 1 - ANCHOR_EDGE) {
          term.input(CTRL_END, true);
          hooks.onAnchorEnd();
        } else if (alvo <= ANCHOR_EDGE) {
          term.input(CTRL_HOME, true);
          hooks.onAnchorHome();
        }
        draw();
      }
    };
    activeDrag = stop;
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("mouseup", stop, true);
    window.addEventListener("blur", stop, true);
  };

  // A roda SOBRE A BARRA tambem pagina: em cima do terminal ela continua sendo
  // do programa, que recebe o evento de mouse e decide o que fazer.
  const onWheel = (ev: WheelEvent) => {
    ev.preventDefault();
    ev.stopPropagation();
    const pages = ev.deltaY < 0 ? -1 : 1;
    send(pages);
    if (hooks?.active()) hooks.onPages(pages);
    else position = positionAfter(position, pages, track.getBoundingClientRect().height);
    draw();
  };

  track.addEventListener("mousedown", onMouseDown, true);
  track.addEventListener("wheel", onWheel, { capture: true, passive: false });

  // Sair e voltar do buffer alternativo recomeca no fim do historico.
  const onBuffer = term.buffer.onBufferChange(() => {
    position = 1;
    draw();
  });
  const onResize = term.onResize(draw);

  return () => {
    cancelAltScrollbarDrag();
    unsubscribe?.();
    onBuffer.dispose();
    onResize.dispose();
    track.remove();
  };
}
