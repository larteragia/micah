/**
 * Nucleo puro da barra/roda do painel tmux (E4 — modos a e b do plano).
 *
 * O painel de uma aba do app vive no servidor tmux `micah-aba`; o estado REAL
 * da vista vem do `display -p` feito pelo Rust (`aba_scroll_state`) e a
 * rolagem acontece via copy-mode (`aba_scroll`). Aqui fica so a matematica:
 * o polegar proporcional real (critério 3 do aceite v1), a conversa
 * arrasto/roda -> linhas com resto acumulado (movimento lento nunca engole),
 * a posicao VIRTUAL do modo b (tela cheia com mouse reporting, A4: ancoradouro
 * + passos inteiros, sem drift cumulativo) e o anchor de burst do fix-a4c T2
 * (saida chegando com a vista rolada: o claude volta ao fundo sozinho).
 */

import { PIXELS_PER_PAGE } from "./altScrollbarCore";

/** Espelho de `aba::AbaPaneState` (src-tauri .../pty/aba.rs). */
export type AbaPaneState = {
  alternate_on: boolean;
  history_size: number;
  scroll_position: number;
  pane_height: number;
  pane_in_mode: boolean;
  mouse_any: boolean;
};

/**
 * O modo do painel define quem manda em barra e roda:
 * - `normal`: buffer normal do tmux (bash, GLM inline, micahlocal) — o app
 *   desenha o polegar REAL e rola via copy-mode (modo a).
 * - `full-mouse`: tela cheia COM mouse reporting (claude/GLM fullscreen,
 *   E3 `"tui":"fullscreen"`) — roda vira evento do programa e o app mantém
 *   a posição VIRTUAL com ancoradouros (modo b).
 * - `full-plain`: tela cheia SEM mouse (less, vim) — caminho atual da barra
 *   alt (PageUp), intocado (modo c).
 * - `none`: sem aba tmux (Windows/WSL/sem key) ou sem resposta — nada muda.
 */
export type TmuxMode = "none" | "normal" | "full-mouse" | "full-plain";

export function paneMode(key: string | null, st: AbaPaneState | null): TmuxMode {
  if (key === null || st === null) return "none";
  if (!st.alternate_on) return "normal";
  return st.mouse_any ? "full-mouse" : "full-plain";
}

/**
 * Altura do polegar como fração do trilho: `pane_height/(history+pane_height)`.
 * hist=0 -> 1 (polegar cheio: nada para rolar). Fração nunca sai do [0,1] —
 * `pane_height` 0 (pane dobrado) não pode virar polegar infinito.
 */
export function thumbRatio(st: AbaPaneState): number {
  const total = st.history_size + st.pane_height;
  if (total <= 0) return 1;
  return Math.min(1, Math.max(0, st.pane_height / total));
}

/**
 * Posição do polegar no trilho, 0 = topo, 1 = fundo (vista ao vivo).
 * `scroll_position` é quantas linhas a vista está ACIMA do fundo, então o
 * desenho é invertido: posição máxima (topo da conversa) -> polegar no topo.
 * hist=0 -> 1 (polegar embaixo, colado no vivo). O8 mapeou vazio->0 no Rust,
 * então `scroll_position` chega sempre numérico.
 */
export function drawPos(st: AbaPaneState): number {
  if (st.history_size <= 0) return 1;
  return Math.min(1, Math.max(0, 1 - st.scroll_position / st.history_size));
}

/**
 * Linhas de copy-mode para sair de `fromPos` e chegar em `toPos` (0 topo,
 * 1 fundo) num painel com `history` linhas de histórico e `travelPx` de
 * curso do polegar. Positivo sobe (scroll-up). O resto fracionário volta
 * em `carry` para o próximo movimento — arrasto lento não engole deslocamento.
 */
export function linesBetweenPositions(
  fromPos: number,
  toPos: number,
  history: number,
  carry: number,
): { lines: number; carry: number } {
  if (history <= 0) return { lines: 0, carry: 0 };
  // O curso do trilho inteiro varre exatamente `history` linhas (scroll 0 ->
  // history), então a fração do curso multiplicada pelo histórico é a linha.
  // Positivo = subiu (scroll-up); o resto do movimento anterior (em linhas)
  // entra no total e o que não virar linha inteira volta como carry.
  const total = carry + (fromPos - toPos) * history;
  // Mesmo trunc com folga do pagesBetween: uma conta exata sai da divisão
  // como 0.9999999999999998 e o trunc a jogaria fora, travando o arrasto.
  const eps = 1e-6;
  const lines = total > 0 ? Math.floor(total + eps) : Math.ceil(total - eps);
  return { lines, carry: total - lines };
}

/**
 * Notches da roda acumulados: `deltaY` de WheelEvent, 120 por notch (padrão
 * DOM), 3 linhas de copy-mode por notch (o que um mouse nativo rola no tmux).
 * Convenção do `aba_scroll`: linhas POSITIVAS sobem — e a roda para cima tem
 * `deltaY` NEGATIVO. Devolve linhas inteiras e o resto acumulado.
 */
export function wheelLines(
  deltaY: number,
  carry: number,
): { lines: number; carry: number } {
  const total = carry + deltaY;
  const eps = 1e-6;
  const notches =
    total > 0 ? Math.floor(total / 120 + eps) : Math.ceil(total / 120 - eps);
  const lines = -notches * 3;
  const rest = total - notches * 120;
  return { lines, carry: rest };
}

/** Notches inteiros de um WheelEvent (o passo do modo b: 1 página/notch). */
export function wheelPages(deltaY: number, carry: number): { pages: number; carry: number } {
  const total = carry + deltaY;
  const eps = 1e-6;
  const pages =
    total > 0 ? Math.floor(total / 120 + eps) : Math.ceil(total / 120 - eps);
  return { pages, carry: total - pages * 120 };
}

/**
 * Posição VIRTUAL do modo b: ancoradouro (verdade absoluta) + passos inteiros
 * contados desde ele. A posição é SEMPRE derivada (`anchor + steps*step`),
 * nunca somada incrementalmente — sem drift cumulativo (plano E4, A4).
 * Convenção igual ao trilho: 1 = fundo (ao vivo), 0 = topo.
 * `onPages` usa a convenção da barra alt: páginas NEGATIVAS sobem (PageUp).
 */
export class VirtualPane {
  private anchorPos = 1;
  private steps = 0;

  /** Passos (páginas) mandados desde o último ancoradouro. */
  pages(): number {
    return this.steps;
  }

  /** A barra/roda mandou `pages` páginas (negativo = PageUp). */
  onPages(pages: number): void {
    this.steps += pages;
  }

  /** Âncora determinística: zera qualquer erro acumulado. */
  anchor(pos: number): void {
    this.anchorPos = Math.min(1, Math.max(0, pos));
    this.steps = 0;
  }

  /** Posição derivada para `travelPx` de curso do polegar. */
  pos(travelPx: number): number {
    if (travelPx <= 0) return this.anchorPos;
    const step = PIXELS_PER_PAGE / travelPx;
    return Math.min(1, Math.max(0, this.anchorPos + this.steps * step));
  }

  /** Vista está efetivamente no fundo? (ângulo do burst e do release). */
  atBottom(travelPx: number): boolean {
    return this.pos(travelPx) >= 0.99;
  }

  /** Fundo por ESTADO (âncora 1 e zero passos) — independe de travel. */
  anchoredAtBottom(): boolean {
    return this.anchorPos === 1 && this.steps === 0;
  }
}

/** Quietude mínima antes de um burst de saída contar como "voltou ao fundo". */
export const BURST_QUIET_MS = 300;
/**
 * Volume mínimo do burst: a volta ao fundo do T2 acontece com SAÍDA DE
 * RESPOSTA (medido: milhares de bytes por chunk). O eco de uma tecla solta
 * com a vista rolada (T1: o topo fica ESTÁVEL) é um frame de dezenas de
 * bytes — sem o piso, digitar devagar com a vista no histórico jogaria o
 * polegar ao fundo sem o claude ter saído do lugar (falso âncora, medido:
 * chunk de 13 bytes ecolando "x"). Resposta real e repaint de resize passam
 * fáceis (2791 e 2664 bytes medidos).
 */
export const BURST_MIN_BYTES = 2048;

/**
 * O claude 2.1.353 volta ao fundo SOZINHO quando pinta saída com a vista
 * rolada (fix-a4c T2, medido): um burst de saída (≥2048 bytes) que chega
 * após ≥300 ms de quietude, com a virtual fora do fundo, é âncora de fundo
 * implícita. `atBottom` é o estado da virtual (âncora no fundo E zero passos
 * — nunca `pos(travel)`, que clampa com travel provisório). Saída em
 * streaming (chunks <300 ms entre si) ancora UMA vez, no começo.
 */
export function burstAnchorsBottom(
  gapMs: number,
  atBottom: boolean,
  bytes: number,
): boolean {
  return gapMs >= BURST_QUIET_MS && !atBottom && bytes >= BURST_MIN_BYTES;
}
