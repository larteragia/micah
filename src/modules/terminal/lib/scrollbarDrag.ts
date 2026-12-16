import type { Terminal } from "@xterm/xterm";
import { beginDrag, type DragGeometry, lineAt } from "./scrollbarDragCore";

/**
 * Arrastar a barra de rolagem do terminal com o mouse.
 *
 * O xterm 6 desenha a barra com o scrollable element do VS Code, cujo arrasto
 * comeca em `pointerdown` e segue com `setPointerCapture`. O webkit2gtk que o
 * Tauri embarca expoe a API de Pointer Events (`typeof PointerEvent` e
 * "function", `setPointerCapture` esta no prototype) mas NAO a emite para o
 * mouse: medido no binario instalado, um arrasto completo sobre o slider entrega
 * ao documento `mousedown`, 9 `mousemove` e `mouseup`, e zero eventos de
 * ponteiro. O resultado e a barra que o usuario viu: pintada, agarravel pelo
 * hit-test, e imovel. A roda escapa porque `wheel` e um evento a parte.
 *
 * Aqui o gesto passa a ser do Micah, em eventos de mouse. O xterm continua dono
 * do desenho e da posicao do slider: le-se a geometria a cada movimento e
 * traduz-se em `scrollToLine`, a mesma conta que o scrollable element faria.
 *
 * Escutado em fase de captura no host do slot: o xterm chama `preventDefault` no
 * `mousedown` da barra, e sem captura o listener chegaria depois disso.
 */
export const TRACK_SELECTOR = ".xterm-scrollable-element > .scrollbar.vertical";
const SLIDER_SELECTOR = ".slider";

/**
 * Um arrasto por vez no app inteiro, e alcancavel de fora.
 *
 * Os listeners de documento vivem na closure do gesto: sem esta referencia nao
 * havia como aborta-lo. O pool recicla slots (`bindSlot` limpa o terminal e
 * escreve o snapshot de OUTRA leaf; `disposeSlot` chama `term.dispose()`), e um
 * gesto sobrevivente continuaria chamando `scrollToLine` num terminal que ja e
 * de outra sessao, ou que nem existe mais.
 */
let activeDrag: (() => void) | null = null;

export function cancelScrollbarDrag(): void {
  activeDrag?.();
}

/** Avisa uma vez se o xterm renomear as classes internas da barra. */
let warnedMissingTrack = false;

export function attachScrollbarDrag(term: Terminal, host: HTMLElement): () => void {
  const onMouseDown = (ev: MouseEvent) => {
    if (ev.button !== 0) return;
    const target = ev.target as HTMLElement | null;
    const track = target?.closest?.(TRACK_SELECTOR) as HTMLElement | null;
    if (!track || !host.contains(track)) return;
    const slider = track.querySelector(SLIDER_SELECTOR) as HTMLElement | null;
    if (!slider) return;

    // Segundo botao apertado antes do primeiro soltar: o gesto anterior sai de
    // cena em vez de disputar o mesmo terminal com outro ponto de pega.
    cancelScrollbarDrag();

    const geometry = (): DragGeometry => {
      const t = track.getBoundingClientRect();
      const s = slider.getBoundingClientRect();
      return {
        trackTop: t.top,
        trackHeight: t.height,
        sliderTop: s.top,
        sliderHeight: s.height,
        maxLine: term.buffer.active.length - term.rows,
      };
    };

    const start = beginDrag(ev.clientY, geometry());
    if (!start) return;

    ev.preventDefault();
    // O container do terminal usa mousedown/mouseup para selecionar o bloco sob
    // o cursor (TerminalPane.tsx). Um clique no trilho vazio rola a tela, e o
    // `clientY` daquele clique passa a apontar para outro conteudo: sem parar a
    // propagacao, o clique na barra selecionaria o bloco errado e roubaria o
    // foco.
    ev.stopPropagation();

    const scrollTo = (clientY: number) => {
      term.scrollToLine(lineAt(clientY, start.grab, geometry()));
    };
    scrollTo(ev.clientY);

    const onMove = (e: MouseEvent) => {
      // Botao solto fora da janela: o `mouseup` nunca chega, e sem esta saida o
      // terminal rolaria colado no cursor para sempre.
      if (e.buttons === 0) return stop();
      e.preventDefault();
      scrollTo(e.clientY);
    };
    const stop = () => {
      if (activeDrag === stop) activeDrag = null;
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("mouseup", stop, true);
      window.removeEventListener("blur", stop, true);
    };
    activeDrag = stop;
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("mouseup", stop, true);
    window.addEventListener("blur", stop, true);
  };

  host.addEventListener("mousedown", onMouseDown, true);

  // `.scrollbar.vertical` e `.slider` sao nomes internos do scrollable element
  // que o xterm herdou do VS Code, sem contrato publico: um bump que os renomeie
  // devolveria a barra imovel EM SILENCIO, que e exatamente o defeito de origem.
  // O aviso troca o silencio por uma linha no log.
  queueMicrotask(() => {
    if (warnedMissingTrack || host.querySelector(TRACK_SELECTOR)) return;
    warnedMissingTrack = true;
    console.warn(
      `[micah] barra do terminal: '${TRACK_SELECTOR}' nao existe no host; o arrasto com o mouse esta desligado (o xterm renomeou as classes?)`,
    );
  });

  return () => host.removeEventListener("mousedown", onMouseDown, true);
}
