import type { Tab } from "@/modules/tabs";
import { describe, expect, it } from "vitest";
import { matchesTabQuery, shortenPath, tabSubtitle } from "./TabsPanel";

const HOME = "C:\\Users\\Usuario";

function terminal(id: number, cwd: string, customTitle?: string): Tab {
  return {
    id,
    kind: "terminal",
    spaceId: "default",
    title: "shell",
    cwd,
    customTitle,
    paneTree: { kind: "leaf", id },
    activeLeafId: id,
  } as unknown as Tab;
}

function media(nome: string): Tab {
  return {
    id: 9,
    kind: "media",
    spaceId: "default",
    tipo: "video",
    title: "Vídeo / Filme",
    nome,
    orientacao: "16:9",
    caminho: "sem-cliente/natal-em-casa",
  };
}

describe("shortenPath", () => {
  it("collapses the home prefix to ~", () => {
    expect(shortenPath("C:\\Users\\Usuario", HOME)).toBe("~");
    expect(shortenPath("C:\\Users\\Usuario\\projetos\\micah", HOME)).toBe(
      "~/projetos/micah",
    );
  });

  it("leaves paths outside home alone, normalized to forward slashes", () => {
    expect(shortenPath("D:\\work\\repo", HOME)).toBe("D:/work/repo");
    expect(shortenPath("/var/log", null)).toBe("/var/log");
  });

  it("does not treat a sibling directory as being inside home", () => {
    expect(shortenPath("C:\\Users\\UsuarioOther", HOME)).toBe(
      "C:/Users/UsuarioOther",
    );
  });
});

describe("tabSubtitle", () => {
  it("uses the cwd of a terminal tab", () => {
    expect(tabSubtitle(terminal(1, "C:\\Users\\Usuario\\projetos"), HOME)).toBe(
      "~/projetos",
    );
  });

  it("uses the project name of a media tab, as written", () => {
    expect(tabSubtitle(media("Natal em casa"), HOME)).toBe("Natal em casa");
    expect(tabSubtitle(media("Antes\\Depois"), HOME)).toBe("Antes\\Depois");
  });
});

describe("matchesTabQuery", () => {
  const tab = terminal(1, "C:\\Users\\Usuario\\projetos\\micah");

  it("matches everything on an empty query", () => {
    expect(matchesTabQuery(tab, HOME, "   ")).toBe(true);
  });

  it("matches the label", () => {
    expect(matchesTabQuery(tab, HOME, "MIC")).toBe(true);
  });

  it("matches the subtitle path", () => {
    expect(matchesTabQuery(tab, HOME, "projetos")).toBe(true);
  });

  it("rejects a miss", () => {
    expect(matchesTabQuery(tab, HOME, "nope")).toBe(false);
  });

  it("finds a media tab by the project name and by its fixed title", () => {
    const aba = media("Natal em casa");
    expect(matchesTabQuery(aba, HOME, "natal")).toBe(true);
    expect(matchesTabQuery(aba, HOME, "vídeo")).toBe(true);
    expect(matchesTabQuery(aba, HOME, "carrossel")).toBe(false);
  });
});
