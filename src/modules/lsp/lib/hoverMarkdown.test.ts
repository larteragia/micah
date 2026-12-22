import { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { languageServerPlugin } from "codemirror-languageserver";
import { afterEach, describe, expect, it, vi } from "vitest";

type Hover = { create: () => { dom: { innerHTML: string } } } | null;
type HoverPlugin = {
  requestHoverTooltip: (
    view: unknown,
    pos: { line: number; character: number },
  ) => Promise<Hover>;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

async function hoverHtml(markdown: string): Promise<string> {
  vi.stubGlobal("document", {
    createElement: () => ({ classList: { add() {} }, innerHTML: "" }),
  });
  const view = {
    state: EditorState.create({ doc: "const a = 1" }),
  } as unknown as EditorView;
  const client = {
    ready: true,
    capabilities: { hoverProvider: true },
    initializePromise: Promise.resolve(),
    attachPlugin() {},
    textDocumentDidOpen() {},
    textDocumentHover: async () => ({
      contents: { kind: "markdown", value: markdown },
    }),
  };
  const { create } = languageServerPlugin as unknown as {
    create: (view: EditorView, options: unknown) => HoverPlugin;
  };
  const plugin = create(view, {
    client,
    documentUri: "file:///a.ts",
    languageId: "typescript",
    allowHTMLContent: true,
  });
  const hover = await plugin.requestHoverTooltip(view, {
    line: 0,
    character: 6,
  });
  return hover?.create().dom.innerHTML ?? "";
}

describe("LSP hover markdown", () => {
  it("renders the markdown language servers send", async () => {
    const html = await hoverHtml(
      [
        "```typescript",
        "const a: Array<number>",
        "```",
        "---",
        "Soma **dois** valores com `add`, ver [docs](https://example.com).",
        "",
        "- primeiro",
        "- segundo",
        "",
        "| a | b |",
        "| - | - |",
        "| 1 | 2 |",
      ].join("\n"),
    );
    expect(html).toContain(
      '<pre><code class="language-typescript">const a: Array&lt;number&gt;',
    );
    expect(html).toContain("<hr>");
    expect(html).toContain("<strong>dois</strong>");
    expect(html).toContain("<code>add</code>");
    expect(html).toContain('<a href="https://example.com">docs</a>');
    expect(html).toMatch(/<ul>\s*<li>primeiro<\/li>\s*<li>segundo<\/li>/);
    expect(html).toContain("<td>1</td>");
  });
});
