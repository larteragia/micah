import { describe, expect, it } from "vitest";
import { labelFor } from "./tabLabel";
import {
  appendMediaTab,
  nextActiveInSpace,
  patchMediaTab,
  reorderTabsByGap,
  type MediaTab,
  type Tab,
} from "./useTabs";

function term(id: number, spaceId = "a"): Tab {
  return {
    id,
    kind: "terminal",
    spaceId,
    title: "shell",
    paneTree: { kind: "leaf", id: id * 10 },
    activeLeafId: id * 10,
  };
}

function ultima(tabs: Tab[]): MediaTab {
  const tab = tabs[tabs.length - 1];
  if (tab.kind !== "media") throw new Error("not a media tab");
  return tab;
}

describe("media tab", () => {
  it("opens last, with the fixed title, a name and the default orientation", () => {
    const video = appendMediaTab([term(1), term(2)], 3, "video", "a");
    expect(video.map((t) => t.id)).toEqual([1, 2, 3]);
    expect(ultima(video)).toEqual({
      id: 3,
      kind: "media",
      spaceId: "a",
      tipo: "video",
      title: "Vídeo / Filme",
      nome: "Novo filme",
      orientacao: "16:9",
    });
    const imagem = ultima(appendMediaTab(video, 4, "imagem", "a"));
    expect(labelFor(imagem)).toBe("Imagem");
    expect(imagem).toMatchObject({ nome: "Novo carrossel", orientacao: "4:5" });
  });

  it("numbers a repeated name, counting the tabs of every space", () => {
    let tabs = appendMediaTab([], 1, "video", "a");
    tabs = appendMediaTab(tabs, 2, "video", "b");
    tabs = appendMediaTab(tabs, 3, "video", "a");
    expect(tabs.map((t) => t.kind === "media" && t.nome)).toEqual([
      "Novo filme",
      "Novo filme 2",
      "Novo filme 3",
    ]);
  });

  it("takes name, orientation and folder from a patch, never the title", () => {
    const aba = ultima(appendMediaTab([], 1, "video", "a"));
    const mudada = patchMediaTab(aba, {
      title: "x",
      nome: "Natal em casa",
      orientacao: "9:16",
      caminho: "sem-cliente/novo-filme",
    });
    expect(mudada).toEqual({
      ...aba,
      nome: "Natal em casa",
      orientacao: "9:16",
      caminho: "sem-cliente/novo-filme",
    });
    expect(labelFor(mudada)).toBe("Vídeo / Filme");
  });

  it("follows the rules of every tab: last of its space stays, order moves", () => {
    const tabs = appendMediaTab([term(1, "b")], 2, "video", "a");
    expect(nextActiveInSpace(tabs, 2)).toBeNull();
    const cheio = appendMediaTab([term(1), term(3)], 2, "imagem", "a");
    expect(nextActiveInSpace(cheio, 2)).toBe(3);
    expect(reorderTabsByGap(cheio, 2, 0).map((t) => t.id)).toEqual([2, 1, 3]);
  });
});
