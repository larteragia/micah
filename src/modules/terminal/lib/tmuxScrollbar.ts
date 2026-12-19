/**
 * Barra/roda do painel tmux (E4 — modos a e b do plano; ver tmuxPaneCore.ts).
 *
 * O painel de uma aba do app vive no servidor tmux `micah-aba`. Estado REAL
 * via `aba_scroll_state` (um `display -p` no Rust, ~2 ms), rolagem via
 * `aba_scroll` (copy-mode `-e` + `send-keys -X`), cancel antes da primeira
 * tecla fecho no Rust (`pty_write` + gate O7). Aqui: DOM do polegar real,
 * poller de 250 ms, roda em capture por quadro e a posição VIRTUAL do modo
 * b (claude/GLM fullscreen com mouse reporting) com ancoradouros.
 *
 * Modos (tmuxPaneCore.paneMode):
 * - `normal` -> barra real proporcional; arrasto e roda rolam o tmux (critérios
 *   3, 5 e 7 do aceite v2). A barra nativa do xterm sai de cena: ela rola o
 *   BUFFER DO XTERM (pintura), não o tmux — a barra mentirosa do relato.
 *   (Se o próprio xterm está em buffer alternativo, a barra ALT é quem manda:
 *   modo `alt-xterm` interno, sem barra tmux nem roda capturada.)
 * - `full-mouse` -> a barra ALT (altScrollbar.ts) ganha a posição virtual
 *   (hooks), a roda sobre o terminal segue para o programa (SGR) e o app
 *   conta páginas; ancoradouros C-Home/C-End/burst zeram qualquer erro.
 * - `full-plain` (less/vim) e `none` -> nada muda.
 *
 * O socket é FIXO no código (`micah-aba`); o app de teste isola com
 * TMUX_TMPDIR próprio (o tmux herda o env do app), nunca no socket do
 * usuario.
 */
import { invoke } from "@tauri-apps/api/core";
import { peekLeafAba } from "./panes";
import type { AltScrollHooks } from "./altScrollbar";
import {
  type AbaPaneState,
  type TmuxMode,
  VirtualPane,
  burstAnchorsBottom,
  drawPos,
  linesBetweenPositions,
  paneMode,
  thumbRatio,
  wheelLines,
  wheelPages,
} from "./tmuxPaneCore";

const POLL_MS = 250;
const TRACK_CLASS = "micah-tmux-scrollbar";
const THUMB_CLASS = "micah-tmux-scrollbar-thumb";
/** Interruptor CSS: barra tmux visível, barra nativa do xterm fora. */
const TMUX_ATTR = "data-micah-term-tmux";

type LeafId = number;

/** Estado vivo por LEAF: modo corrente + posição virtual do modo b. */
type LeafRuntime = { mode: TmuxMode; key: string | null };

const leafRuntime = new Map<LeafId, LeafRuntime>();
const leafVirtuals = new Map<LeafId, VirtualPane>();
// Redesenhos registrados pelas barras (alt) de cada slot: GLOBAL, não por
// leaf — no attach o slot ainda não tem leaf (currentLeafId null), e um
// registro por leaf seria descartado antes do primeiro uso: C-Home/C-End e
// o burst mudariam a virtual SEM redesenhar a barra. Cada draw lê a virtual
// do leaf CORRENTE do próprio slot no momento em que roda.
const drawSubscribers = new Set<() => void>();
const leafLastOutput = new Map<LeafId, number>();

function virtualFor(leafId: LeafId): VirtualPane {
  let v = leafVirtuals.get(leafId);
  if (!v) {
    v = new VirtualPane();
    leafVirtuals.set(leafId, v);
  }
  return v;
}

function notifyLeaf(leafId: LeafId | null): void {
  if (leafId === null) return;
  for (const fn of drawSubscribers) fn();
}

/** Soltou a aba: posição virtual e assinaturas morrem com o leaf. */
export function discardTmuxLeaf(leafId: LeafId): void {
  leafRuntime.delete(leafId);
  leafVirtuals.delete(leafId);
  leafLastOutput.delete(leafId);
}

/**
 * Burst de saída do PTY (chamado de deliverPtyBytes, caminho de dados).
 * Saída após ≥300 ms de quietude com a vista virtual fora do fundo: o claude
 * 2.1.353 pintou e VOLTOU AO FUNDO sozinho (fix-a4c T2) — âncora implícita.
 */
export function notePtyBurst(leafId: LeafId, bytes = 0): void {
  const rt: LeafRuntime | undefined = leafRuntime.get(leafId);
  const now = performance.now();
  const last = leafLastOutput.get(leafId);
  leafLastOutput.set(leafId, now);
  if (!rt || rt.mode !== "full-mouse") return;
  if (last === undefined) return;
  const v = virtualFor(leafId);
  if (burstAnchorsBottom(now - last, v.anchoredAtBottom(), bytes)) {
    v.anchor(1);
    notifyLeaf(leafId);
  }
}

/** C-Home/C-End digitados (observados sem comer a tecla): âncora verdadeira. */
export function noteLeafAnchor(leafId: LeafId, which: "home" | "end"): void {
  const rt: LeafRuntime | undefined = leafRuntime.get(leafId);
  if (!rt || rt.mode !== "full-mouse") return;
  virtualFor(leafId).anchor(which === "home" ? 0 : 1);
  notifyLeaf(leafId);
}

async function fetchState(key: string): Promise<AbaPaneState | null> {
  try {
    return await invoke<AbaPaneState | null>("aba_scroll_state", { key });
  } catch {
    return null; // O1: sem resposta é estado, nunca falha
  }
}

async function scrollBy(
  key: string,
  lines: number,
): Promise<AbaPaneState | null> {
  try {
    return await invoke<AbaPaneState | null>("aba_scroll", {
      key,
      linhas: Math.min(10_000, Math.max(1, Math.abs(lines))),
      direcao: lines > 0 ? "up" : "down",
    });
  } catch {
    return null;
  }
}

export type TmuxScrollbar = { dispose(): void; altHooks: AltScrollHooks };

/** Uma instância por SLOT (o slot troca de leaf; closures leem o corrente). */
export function attachTmuxScrollbar(
  leafIdOf: () => LeafId | null,
  host: HTMLElement,
): TmuxScrollbar {
  const scrollable = host.querySelector(".xterm-scrollable-element");
  if (!scrollable) {
    console.warn(
      "[micah] barra tmux: '.xterm-scrollable-element' nao existe no host",
    );
    return { dispose: () => {}, altHooks: deadHooks() };
  }

  const track = document.createElement("div");
  track.className = TRACK_CLASS;
  const thumb = document.createElement("div");
  thumb.className = THUMB_CLASS;
  track.appendChild(thumb);
  scrollable.appendChild(track);

  let lastState: AbaPaneState | null = null;
  let mode: TmuxMode = "none";
  let polling = false;
  let tmuxPageCarry = 0;

  const currentLeafId = () => leafIdOf();

  const drawTmux = (st: AbaPaneState) => {
    const rect = track.getBoundingClientRect();
    if (rect.height <= 0) return;
    const h = rect.height * thumbRatio(st);
    thumb.style.height = `${h}px`;
    const travel = Math.max(0, rect.height - h);
    thumb.style.top = `${drawPos(st) * travel}px`;
  };

  const syncAttr = () => {
    const st = lastState;
    const on = mode === "normal" && !!st && st.history_size > 0;
    if (on) host.setAttribute(TMUX_ATTR, "1");
    else host.removeAttribute(TMUX_ATTR);
  };

  const poll = async () => {
    if (polling) return;
    const leafId = currentLeafId();
    if (leafId === null || host.isConnected === false) return;
    const key = peekLeafAba(leafId);
    if (!key) {
      if (mode !== "none") {
        mode = "none";
        lastState = null;
        syncAttr();
      }
      return;
    }
    polling = true;
    try {
      const st = await fetchState(key);
      if (currentLeafId() !== leafId) return; // slot trocou de leaf no meio
      lastState = st;
      mode = paneMode(key, st);
      leafRuntime.set(leafId, { mode, key });
      if (mode === "normal" && st) drawTmux(st);
      syncAttr();
    } finally {
      polling = false;
    }
  };
  const pollTimer = setInterval(() => void poll(), POLL_MS);
  void poll();

  // ---- roda: coalescida por quadro, um invoke com o total (modo normal) ----
  let pendingDelta = 0;
  let wheelCarry = 0;
  let wheelFlushRaf: number | null = null;
  let flushInFlight = false;

  const flushWheel = async () => {
    wheelFlushRaf = null;
    if (pendingDelta === 0 || flushInFlight) return;
    const leafId = currentLeafId();
    const key = leafId !== null ? peekLeafAba(leafId) : null;
    if (!key || mode !== "normal" || !lastState) {
      pendingDelta = 0;
      return;
    }
    const { lines, carry } = wheelLines(pendingDelta, wheelCarry);
    pendingDelta = 0;
    wheelCarry = carry;
    if (lines === 0) return;
    flushInFlight = true;
    const st = await scrollBy(key, lines);
    flushInFlight = false;
    if (currentLeafId() !== leafId) return;
    if (st) {
      lastState = st;
      drawTmux(st);
    }
  };

  const onWheelHost = (ev: WheelEvent) => {
    if (mode === "none" || mode === "full-plain") return;
    // A roda sobre a PRÓPRIA barra tem handler no track; não conte duas vezes.
    if (ev.target instanceof Element && ev.target.closest(`.${TRACK_CLASS}`)) {
      return;
    }
    const leafId = currentLeafId();
    if (leafId === null) return;
    if (mode === "normal") {
      ev.preventDefault();
      ev.stopPropagation();
      pendingDelta += ev.deltaY;
      if (wheelFlushRaf === null) {
        wheelFlushRaf = requestAnimationFrame(() => void flushWheel());
      }
      return;
    }
    // full-mouse: o evento segue para o xterm (vira SGR para o programa) e o
    // app conta páginas desde o último ancoradouro — 1 página/notch.
    const { pages, carry } = wheelPages(ev.deltaY, tmuxPageCarry);
    tmuxPageCarry = carry;
    if (pages !== 0) {
      virtualFor(leafId).onPages(pages);
      notifyLeaf(leafId);
    }
  };

  // ---- arrasto na barra real (modo normal), também coalescido por quadro ----
  let drag: (() => void) | null = null;
  const cancelDrag = () => {
    drag?.();
    drag = null;
  };

  const onMouseDown = (ev: MouseEvent) => {
    if (ev.button !== 0 || mode !== "normal" || !lastState) return;
    const leafId = currentLeafId();
    const key = leafId !== null ? peekLeafAba(leafId) : null;
    if (!key) return;
    const trackRect = track.getBoundingClientRect();
    const thumbRect = thumb.getBoundingClientRect();
    const thumbH = thumbRect.height;
    const onThumb =
      ev.clientY >= thumbRect.top && ev.clientY <= thumbRect.bottom;
    const grab = onThumb ? ev.clientY - thumbRect.top : thumbH / 2;
    ev.preventDefault();
    ev.stopPropagation();

    const travel = Math.max(0, trackRect.height - thumbH);
    let carry = 0;
    let moved = false;
    let raf: number | null = null;
    let inflight = false;
    // O alvo do arrasto é o Y ao vivo do mouse; recalculado a cada quadro.
    let targetY = ev.clientY;

    const flush = async () => {
      raf = null;
      if (!moved || inflight || !lastState) return;
      moved = false;
      const target = Math.min(
        1,
        Math.max(0, (targetY - grab - trackRect.top) / travel),
      );
      const from = drawPos(lastState);
      const { lines, carry: rest } = linesBetweenPositions(
        from,
        target,
        lastState.history_size,
        carry,
      );
      carry = rest;
      if (lines === 0) return;
      inflight = true;
      const st = await scrollBy(key, lines);
      inflight = false;
      if (currentLeafId() !== leafId) return;
      if (st) {
        lastState = st;
        drawTmux(st);
      }
      if (moved && raf === null) raf = requestAnimationFrame(flush);
    };
    const goTo = (clientY: number) => {
      targetY = clientY;
      moved = true;
      if (raf === null) raf = requestAnimationFrame(flush);
    };
    goTo(ev.clientY);

    const onMove = (e: MouseEvent) => {
      if (e.buttons === 0) return stop();
      e.preventDefault();
      goTo(e.clientY);
    };
    const stop = () => {
      if (drag === stop) drag = null;
      if (raf !== null) cancelAnimationFrame(raf);
      raf = null;
      document.removeEventListener("mousemove", onMove, true);
      document.removeEventListener("mouseup", stop, true);
      window.removeEventListener("blur", stop, true);
    };
    drag = stop;
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("mouseup", stop, true);
    window.addEventListener("blur", stop, true);
  };

  // A roda sobre o trilho da barra também rola o tmux (mesmo caminho).
  const onWheelTrack = (ev: WheelEvent) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (mode !== "normal") return;
    pendingDelta += ev.deltaY;
    if (wheelFlushRaf === null) {
      wheelFlushRaf = requestAnimationFrame(() => void flushWheel());
    }
  };

  track.addEventListener("mousedown", onMouseDown, true);
  track.addEventListener("wheel", onWheelTrack, { capture: true, passive: false });
  host.addEventListener("wheel", onWheelHost, { capture: true, passive: false });

  // ---- hooks do modo b para a barra alt (full-mouse) ----
  const altHooks: AltScrollHooks = {
    active: () => mode === "full-mouse",
    position: (travelPx: number) => {
      const leafId = currentLeafId();
      if (leafId === null) return 1;
      return virtualFor(leafId).pos(travelPx);
    },
    onPages: (pages: number) => {
      const leafId = currentLeafId();
      if (leafId === null) return;
      virtualFor(leafId).onPages(pages);
      notifyLeaf(leafId);
    },
    onAnchorEnd: () => {
      const leafId = currentLeafId();
      if (leafId === null) return;
      virtualFor(leafId).anchor(1);
      notifyLeaf(leafId);
    },
    onAnchorHome: () => {
      const leafId = currentLeafId();
      if (leafId === null) return;
      virtualFor(leafId).anchor(0);
      notifyLeaf(leafId);
    },
    subscribe: (fn: () => void) => {
      drawSubscribers.add(fn);
      return () => {
        drawSubscribers.delete(fn);
      };
    },
  };

  return {
    altHooks,
    dispose: () => {
      clearInterval(pollTimer);
      cancelDrag();
      if (wheelFlushRaf !== null) cancelAnimationFrame(wheelFlushRaf);
      host.removeEventListener("wheel", onWheelHost, { capture: true } as EventListenerOptions);
      track.remove();
      host.removeAttribute(TMUX_ATTR);
    },
  };
}

function deadHooks(): AltScrollHooks {
  return {
    active: () => false,
    position: () => 1,
    onPages: () => {},
    onAnchorEnd: () => {},
    onAnchorHome: () => {},
    subscribe: () => () => {},
  };
}
