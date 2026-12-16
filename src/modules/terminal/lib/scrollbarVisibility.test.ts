import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { attachScrollbarVisibility, SCROLLABLE_ATTR } from "./scrollbarVisibility";

/** Terminal e host de mentira: o modulo so le `buffer.active.length`/`rows`. */
function bancada(length: number, rows: number) {
  const listeners: (() => void)[] = [];
  const on = (fn: () => void) => {
    listeners.push(fn);
    return { dispose: () => {} };
  };
  const term = {
    rows,
    buffer: { active: { length }, onBufferChange: on },
    onRender: on,
    onResize: on,
  };
  const attrs = new Map<string, string>();
  const host = {
    setAttribute: (k: string, v: string) => attrs.set(k, v),
    removeAttribute: (k: string) => attrs.delete(k),
  };
  // biome-ignore lint/suspicious/noExplicitAny: dublê minimo de Terminal/HTMLElement
  const dispose = attachScrollbarVisibility(term as any, host as any);
  return {
    attrs,
    dispose,
    tick: () => {
      for (const fn of listeners) fn();
    },
    set: (l: number) => {
      term.buffer.active.length = l;
    },
  };
}

describe("attachScrollbarVisibility", () => {
  it("liga o atributo quando ha scrollback", () => {
    expect(bancada(400, 56).attrs.get(SCROLLABLE_ATTR)).toBe("1");
  });

  it("nao liga no buffer alternativo, onde length e igual a rows", () => {
    // Medido: com `less` aberto o slider ocupa o trilho inteiro (1232 de 1232).
    expect(bancada(56, 56).attrs.has(SCROLLABLE_ATTR)).toBe(false);
  });

  it("desliga quando o TUI de tela cheia toma o terminal", () => {
    const b = bancada(400, 56);
    expect(b.attrs.has(SCROLLABLE_ATTR)).toBe(true);
    b.set(56);
    b.tick();
    expect(b.attrs.has(SCROLLABLE_ATTR)).toBe(false);
    b.set(400);
    b.tick();
    expect(b.attrs.get(SCROLLABLE_ATTR)).toBe("1");
  });
});

describe("acoplamento com o CSS", () => {
  it("globals.css revela a barra pelo mesmo atributo", () => {
    const css = readFileSync("src/styles/globals.css", "utf8");
    expect(css).toContain(`[${SCROLLABLE_ATTR}]`);
  });
});
