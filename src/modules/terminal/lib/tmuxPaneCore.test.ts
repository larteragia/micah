import { describe, expect, it } from "vitest";
import {
  BURST_QUIET_MS,
  burstAnchorsBottom,
  drawPos,
  linesBetweenPositions,
  paneMode,
  thumbRatio,
  VirtualPane,
  wheelLines,
  wheelPages,
  type AbaPaneState,
} from "./tmuxPaneCore";

const st = (over: Partial<AbaPaneState> = {}): AbaPaneState => ({
  alternate_on: false,
  history_size: 3000,
  scroll_position: 0,
  pane_height: 60,
  pane_in_mode: false,
  mouse_any: false,
  ...over,
});

describe("paneMode", () => {
  it("sem key (Windows/WSL/sem tmux) nada muda", () => {
    expect(paneMode(null, st())).toBe("none");
    expect(paneMode("k", null)).toBe("none");
  });
  it("buffer normal do tmux e modo a (barra real)", () => {
    expect(paneMode("k", st({ alternate_on: false }))).toBe("normal");
  });
  it("fullscreen com mouse reporting e modo b", () => {
    expect(paneMode("k", st({ alternate_on: true, mouse_any: true }))).toBe(
      "full-mouse",
    );
  });
  it("fullscreen sem mouse (less/vim) e modo c, caminho atual", () => {
    expect(paneMode("k", st({ alternate_on: true, mouse_any: false }))).toBe(
      "full-plain",
    );
  });
});

describe("thumbRatio (critério 3: polegar proporcional real)", () => {
  it("pane/(hist+pane)", () => {
    expect(thumbRatio(st({ history_size: 2940, pane_height: 60 }))).toBeCloseTo(
      60 / 3000,
    );
  });
  it("hist 0 -> polegar cheio", () => {
    expect(thumbRatio(st({ history_size: 0 }))).toBe(1);
  });
  it("pane 0 (dobrado) nao divide por zero", () => {
    expect(thumbRatio(st({ history_size: 0, pane_height: 0 }))).toBe(1);
    expect(thumbRatio(st({ history_size: 100, pane_height: 0 }))).toBe(0);
  });
});

describe("drawPos (0 = topo, 1 = vista ao vivo)", () => {
  it("scroll 0 -> fundo", () => {
    expect(drawPos(st({ scroll_position: 0 }))).toBe(1);
  });
  it("scroll no topo -> 0", () => {
    expect(drawPos(st({ scroll_position: 3000 }))).toBe(0);
  });
  it("meio do historico", () => {
    expect(drawPos(st({ scroll_position: 1500 }))).toBeCloseTo(0.5);
  });
  it("hist 0 -> colado no vivo", () => {
    expect(drawPos(st({ history_size: 0 }))).toBe(1);
  });
});

describe("linesBetweenPositions (arrasto -> linhas com resto)", () => {
  it("arrastar do fundo ao topo pede o historico inteiro", () => {
    const { lines } = linesBetweenPositions(1, 0, 3000, 0);
    expect(lines).toBe(3000);
  });
  it("metade do curso pede metade do historico", () => {
    const { lines } = linesBetweenPositions(1, 0.5, 3000, 0);
    expect(lines).toBe(1500);
  });
  it("fracoes acumulam no carry: movimento lento nao engole", () => {
    // 1/1160 do curso = 3000/1160 = 2.586 linhas; o resto volta e soma no
    // proximo movimento (dois movimentos de 1px viram 5 linhas + resto).
    const a = linesBetweenPositions(1, 1 - 1 / 1160, 3000, 0);
    expect(a.lines).toBe(2);
    expect(a.carry).toBeCloseTo(0.586, 2);
    const b = linesBetweenPositions(1, 1 - 2 / 1160, 3000, a.carry);
    expect(b.lines).toBe(5);
    expect(b.carry).toBeCloseTo(0.759, 2);
  });
  it("desce com negativo", () => {
    const { lines } = linesBetweenPositions(0, 1, 3000, 0);
    expect(lines).toBe(-3000);
  });
  it("hist 0 nao divide por zero", () => {
    expect(linesBetweenPositions(1, 0, 0, 0).lines).toBe(0);
  });
});

describe("wheelLines (roda do modo a)", () => {
  it("um notch sobe 3 linhas", () => {
    const { lines, carry } = wheelLines(-120, 0);
    expect(lines).toBe(3);
    expect(carry).toBe(0);
  });
  it("delta parcial acumula", () => {
    const a = wheelLines(-60, 0);
    expect(a.lines).toBe(0);
    const b = wheelLines(-60, a.carry);
    expect(b.lines).toBe(3);
  });
  it("roda para baixo devolve negativo (scroll-down)", () => {
    expect(wheelLines(240, 0).lines).toBe(-6);
  });
});

describe("wheelPages (passo do modo b)", () => {
  it("um notch = 1 pagina", () => {
    expect(wheelPages(-120, 0)).toEqual({ pages: -1, carry: 0 });
  });
  it("dois notches num evento", () => {
    expect(wheelPages(-240, 0).pages).toBe(-2);
  });
});

describe("VirtualPane (modo b: ancoradouro + passos inteiros)", () => {
  const TRAVEL = 1160;
  it("nasce no fundo", () => {
    expect(new VirtualPane().pos(TRAVEL)).toBe(1);
  });
  it("passos derivam da ancoragem, sem drift cumulativo", () => {
    const v = new VirtualPane();
    v.onPages(-10);
    v.onPages(-5);
    const step = 48 / TRAVEL;
    expect(v.pages()).toBe(-15);
    expect(v.pos(TRAVEL)).toBeCloseTo(1 - 15 * step);
  });
  it("ancoradouro zera qualquer erro (C-Home -> 0)", () => {
    const v = new VirtualPane();
    v.onPages(-1000); // passos demais, errado de proposito
    v.anchor(0);
    expect(v.pos(TRAVEL)).toBe(0);
    expect(v.pages()).toBe(0);
  });
  it("C-End -> 1", () => {
    const v = new VirtualPane();
    v.onPages(-20);
    v.anchor(1);
    expect(v.pos(TRAVEL)).toBe(1);
  });
  it("clamp nos dois extremos", () => {
    const v = new VirtualPane();
    v.onPages(-99999);
    expect(v.pos(TRAVEL)).toBe(0);
    v.anchor(1);
    v.onPages(99999);
    expect(v.pos(TRAVEL)).toBe(1);
  });
  it("atBottom reconhece o fundo", () => {
    const v = new VirtualPane();
    expect(v.atBottom(TRAVEL)).toBe(true);
    v.onPages(-5);
    expect(v.atBottom(TRAVEL)).toBe(false);
  });
});

describe("burstAnchorsBottom (fix-a4c T2)", () => {
  it("burst grande apos quietude com vista rolada ancora", () => {
    expect(burstAnchorsBottom(BURST_QUIET_MS, false, 2791)).toBe(true);
    expect(burstAnchorsBottom(2000, false, 5000)).toBe(true);
  });
  it("ja no fundo nao ancora (e o gap curto do streaming tambem nao)", () => {
    expect(burstAnchorsBottom(2000, true, 5000)).toBe(false);
    expect(burstAnchorsBottom(BURST_QUIET_MS - 1, false, 5000)).toBe(false);
    expect(burstAnchorsBottom(0, false, 5000)).toBe(false);
  });
  it("eco de tecla com a vista rolada nao ancora (T1: 13 bytes medidos)", () => {
    expect(burstAnchorsBottom(1581, false, 13)).toBe(false);
    expect(burstAnchorsBottom(1581, false, 472)).toBe(false);
  });
});
