import { hydrateTabs } from "@/modules/spaces/lib/serialize";
import type { MediaTab, Tab } from "@/modules/tabs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { scopeTabId, scopeTabName } from "./lib/sessionPick";
import { MediaWorkArea } from "./MediaWorkArea";

vi.mock("@/modules/theme", () => ({
  useTheme: () => ({ resolvedMode: "dark", activeTheme: null }),
}));

let id = 0;
const [terminal, midia] = hydrateTabs(
  [
    {
      kind: "terminal",
      tree: { kind: "leaf", cwd: "/home/u/alfa", active: true },
      customTitle: "Servidor Alfa",
    },
    {
      kind: "media",
      tipo: "video",
      nome: "Natal em casa",
      orientacao: "16:9",
      caminho: "sem-cliente/natal-em-casa",
    },
  ],
  "default",
  () => ++id,
) as [Tab, MediaTab];

describe("AI at Work com aba de mídia ativa", () => {
  it("não segue o último terminal, e volta a ele numa aba de arquivo", () => {
    const escopo = scopeTabId(midia, terminal.id);
    expect(escopo).toBeNull();
    expect(scopeTabName([terminal, midia], escopo)).toBeNull();
    expect(scopeTabId({ id: 99, kind: "editor" }, terminal.id)).toBe(
      terminal.id,
    );
  });

  it("mostra o projeto e as duas zonas vazias, sem modelo nem sinal de sessão", () => {
    const html = renderToStaticMarkup(<MediaWorkArea aba={midia} />);
    const texto = html.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
    expect(texto).toBe(
      "|AI at Work|Natal em casa|Sendo feito agora|0|Nada em andamento|Feito|0|",
    );
    expect(html).toContain("h-[200px]");
    expect(html.match(/h-\[200px\]/g)).toHaveLength(2);
    expect(html).not.toContain("h-[300px]");
    expect(html).not.toMatch(/data-ai-work-(model|session|last-action)/);
  });
});
