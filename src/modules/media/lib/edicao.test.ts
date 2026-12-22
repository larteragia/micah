import { describe, expect, it } from "vitest";
import {
  alterarEdicao,
  caminhoDoProjeto,
  type Edicao,
  lerEdicao,
  nomeInicial,
  normalizarNome,
  novaEdicao,
  ROTA_NO_CARD,
  slugDoNome,
} from "./edicao";

function lida(valor: unknown): Edicao {
  const r = lerEdicao(valor);
  if (!r.ok) throw new Error(r.motivo);
  return r.edicao;
}

describe("novaEdicao", () => {
  it("writes the minimal document for each type", () => {
    expect(novaEdicao("video", "Natal em casa")).toEqual({
      formato: 1,
      revisao: 1,
      tipo: "video",
      nome: "Natal em casa",
      orientacao: "16:9",
      rota: "nuvem-kling",
    });
    expect(novaEdicao("imagem", " ")).toMatchObject({
      tipo: "imagem",
      nome: "Novo carrossel",
      orientacao: "4:5",
    });
  });

  it("is always readable by lerEdicao", () => {
    const nova = novaEdicao("imagem", "Feira");
    expect(lida(JSON.parse(JSON.stringify(nova)))).toEqual(nova);
  });
});

describe("route vocabulary", () => {
  it("maps the studio value to the card value", () => {
    expect(ROTA_NO_CARD).toEqual({
      "nuvem-kling": "externa",
      "local-h3": "local-h3",
    });
  });
});

describe("lerEdicao", () => {
  const base = novaEdicao("video", "Filme");

  it("keeps fields it does not know through read and change", () => {
    const futura = { ...base, linhaDoTempo: [{ id: "V01" }], zoom: 2 };
    const mudada = alterarEdicao(lida(futura), { orientacao: "9:16" });
    expect(mudada).toEqual({ ...futura, orientacao: "9:16" });
  });

  it("fills absent orientation and route with the defaults", () => {
    const { orientacao: _o, rota: _r, ...resto } = base;
    expect(lida(resto)).toEqual(base);
  });

  it.each([
    ["null", null],
    ["list", []],
    ["text", "x"],
    ["empty", {}],
    ["newer format", { ...base, formato: 2 }],
    ["no revision", { ...base, revisao: undefined }],
    ["zero revision", { ...base, revisao: 0 }],
    ["fractional revision", { ...base, revisao: 1.5 }],
    ["unknown type", { ...base, tipo: "audio" }],
    ["blank name", { ...base, nome: " \n " }],
    ["name that is not text", { ...base, nome: 3 }],
    ["orientation of the other type", { ...base, orientacao: "4:5" }],
    ["null orientation", { ...base, orientacao: null }],
    ["null route", { ...base, rota: null }],
    ["unknown route", { ...base, rota: "nuvem-nova" }],
    ["route named like an object method", { ...base, rota: "toString" }],
  ])("refuses %s", (_caso, valor) => {
    expect(lerEdicao(valor).ok).toBe(false);
  });
});

describe("alterarEdicao", () => {
  const base = novaEdicao("video", "Filme");

  it("returns the same object when nothing changes", () => {
    expect(alterarEdicao(base, {})).toBe(base);
    expect(alterarEdicao(base, { nome: "  Filme " })).toBe(base);
    expect(alterarEdicao(base, { nome: "   " })).toBe(base);
    expect(alterarEdicao(base, { orientacao: "1:1" })).toBe(base);
  });

  it("changes name and route without touching the revision", () => {
    expect(alterarEdicao(base, { nome: "Ação", rota: "local-h3" })).toEqual({
      ...base,
      nome: "Ação",
      rota: "local-h3",
    });
  });
});

describe("names", () => {
  it("numbers the initial name when it is taken", () => {
    expect(nomeInicial("video")).toBe("Novo filme");
    expect(nomeInicial("video", ["Novo filme", "Novo filme 2"])).toBe(
      "Novo filme 3",
    );
    expect(nomeInicial("imagem", ["Novo filme"])).toBe("Novo carrossel");
  });

  it("cleans a typed name", () => {
    expect(normalizarNome("  Natal\tem\n casa\u0000 ")).toBe("Natal em casa");
    expect(normalizarNome("Famı\u0301lia")).toBe(
      "Famı\u0301lia".normalize("NFC"),
    );
    expect(normalizarNome("\u0007")).toBeNull();
    expect([...(normalizarNome("\u{1F3AC}".repeat(200)) ?? "")]).toHaveLength(
      120,
    );
  });

  it.each([
    ["Natal em Família", "natal-em-familia"],
    ["  Ação & Reação!  ", "acao-reacao"],
    ["../../etc/passwd", "etc-passwd"],
    ["C:\\Windows", "c-windows"],
    ["", "video"],
    ["\u6620\u753b", "video"],
    ["CON", "video-con"],
    ["com1", "video-com1"],
    ["console", "console"],
  ])("turns %j into the folder %s", (nome, slug) => {
    expect(slugDoNome(nome, "video")).toBe(slug);
  });

  it("caps the folder name and never ends it in a dash", () => {
    const slug = slugDoNome(`${"a".repeat(59)} ${"b".repeat(200)}`, "video");
    expect(slug).toBe("a".repeat(59));
    expect(slugDoNome("x".repeat(200), "video")).toHaveLength(60);
  });

  it("puts a project without a client under sem-cliente", () => {
    expect(caminhoDoProjeto("Novo filme", "video")).toBe(
      "sem-cliente/novo-filme",
    );
  });
});
