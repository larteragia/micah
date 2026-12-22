import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  appendMediaTab,
  type MediaTab,
  patchMediaTab,
  type TabPatch,
} from "@/modules/tabs/lib/useTabs";
import type { Edicao, MediaTipo } from "./edicao";
import {
  abrirProjeto,
  alterarProjeto,
  esquecerFechadas,
  estadoDoProjeto,
  tentarDeNovo,
} from "./projetos";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

/** The contract of media.rs, in memory. */
const disco = new Map<string, Edicao>();
let falha: { kind: string } | null = null;
let gravando = 0;
let simultaneas = 0;

async function rust(cmd: string, args: { path: string; edicao: Edicao }) {
  gravando++;
  simultaneas = Math.max(simultaneas, gravando);
  await new Promise((r) => setTimeout(r, 1));
  gravando--;
  if (falha) throw falha;
  let { path } = args;
  const atual = disco.get(path);
  if (cmd === "media_project_create") {
    for (let n = 2; disco.has(path); n++) path = `${args.path}-${n}`;
    disco.set(path, { ...args.edicao, revisao: 1 });
  } else if (!atual) {
    throw { kind: "not-found" };
  } else if (cmd === "media_project_save") {
    if (atual.revisao !== args.edicao.revisao)
      throw { kind: "stale-revision", current: atual.revisao };
    disco.set(path, { ...args.edicao, revisao: atual.revisao + 1 });
  }
  return { path, absolute: `/m/${path}`, edicao: disco.get(path) };
}

const chamadas = (cmd: string) =>
  vi.mocked(invoke).mock.calls.filter(([c]) => c === cmd).length;

let proximoId = 1;
/** A tab as App holds it: patches land on it, like updateTab does. */
function novaAba(tipo: MediaTipo = "video", over: Partial<MediaTab> = {}) {
  const id = proximoId++;
  const aba = {
    atual: { ...appendMediaTab([], id, tipo, "s")[0], ...over } as MediaTab,
  };
  const atualizar = (alvo: number, patch: TabPatch) => {
    expect(alvo).toBe(id);
    aba.atual = patchMediaTab(aba.atual, patch);
  };
  return { id, aba, atualizar };
}

beforeEach(() => {
  disco.clear();
  falha = null;
  simultaneas = 0;
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(rust as typeof invoke);
});

describe("media projects of the open tabs", () => {
  it("makes one folder per click, however many times it is asked", async () => {
    const { aba, atualizar } = novaAba();
    await Promise.all([
      abrirProjeto(aba.atual, atualizar),
      abrirProjeto(aba.atual, atualizar),
    ]);
    await abrirProjeto(aba.atual, atualizar);
    expect(chamadas("media_project_create")).toBe(1);
    expect(aba.atual.caminho).toBe("sem-cliente/novo-filme");
    expect(disco.get("sem-cliente/novo-filme")).toEqual({
      formato: 1,
      revisao: 1,
      tipo: "video",
      nome: "Novo filme",
      orientacao: "16:9",
      rota: "nuvem-kling",
    });
  });

  it("keeps the folder the disk gave when the name was taken", async () => {
    const primeira = novaAba();
    const segunda = novaAba();
    await abrirProjeto(primeira.aba.atual, primeira.atualizar);
    await abrirProjeto(segunda.aba.atual, segunda.atualizar);
    expect(segunda.aba.atual.caminho).toBe("sem-cliente/novo-filme-2");
    await alterarProjeto(segunda.id, { nome: "Páscoa" }, segunda.atualizar);
    expect(disco.get("sem-cliente/novo-filme")?.nome).toBe("Novo filme");
    expect(disco.get("sem-cliente/novo-filme-2")?.nome).toBe("Páscoa");
  });

  it("saves what was changed while the folder was being created", async () => {
    const { id, aba, atualizar } = novaAba();
    const criando = abrirProjeto(aba.atual, atualizar);
    void alterarProjeto(id, { nome: "Natal em casa" }, atualizar);
    void alterarProjeto(id, { orientacao: "9:16" }, atualizar);
    expect(aba.atual).toMatchObject({
      nome: "Natal em casa",
      orientacao: "9:16",
    });
    await criando;
    const salvo = { nome: "Natal em casa", orientacao: "9:16" };
    expect(aba.atual).toMatchObject(salvo);
    expect(disco.get("sem-cliente/novo-filme")).toMatchObject(salvo);
    expect(estadoDoProjeto(id)).toMatchObject({ ocupado: false, pendente: {} });
  });

  it("writes one at a time and ends on the last change", async () => {
    const { id, aba, atualizar } = novaAba();
    await abrirProjeto(aba.atual, atualizar);
    const primeira = alterarProjeto(id, { orientacao: "9:16" }, atualizar);
    for (const nome of ["a", "b", "c"])
      void alterarProjeto(id, { nome }, atualizar);
    await primeira;
    expect(simultaneas).toBe(1);
    expect(chamadas("media_project_save")).toBe(2);
    expect(disco.get("sem-cliente/novo-filme")).toMatchObject({
      nome: "c",
      orientacao: "9:16",
      revisao: 3,
    });
  });

  it("shows the disk when the tab was saved with an older name", async () => {
    const primeira = novaAba();
    await abrirProjeto(primeira.aba.atual, primeira.atualizar);
    await alterarProjeto(primeira.id, { nome: "Novo" }, primeira.atualizar);
    const { aba, atualizar } = novaAba("video", {
      caminho: "sem-cliente/novo-filme",
      nome: "Antigo",
    });
    await abrirProjeto(aba.atual, atualizar);
    expect(aba.atual.nome).toBe("Novo");
    expect(chamadas("media_project_create")).toBe(1);
  });

  it("reloads and says so when another window saved first", async () => {
    const { id, aba, atualizar } = novaAba();
    await abrirProjeto(aba.atual, atualizar);
    const doc = disco.get("sem-cliente/novo-filme") as Edicao;
    disco.set("sem-cliente/novo-filme", {
      ...doc,
      nome: "Da outra janela",
      revisao: 9,
    });
    await alterarProjeto(id, { nome: "Daqui" }, atualizar);
    expect(aba.atual.nome).toBe("Da outra janela");
    expect(disco.get("sem-cliente/novo-filme")?.revisao).toBe(9);
    expect(estadoDoProjeto(id)).toMatchObject({
      recarregado: true,
      erro: null,
      ocupado: false,
      pendente: {},
    });
    await alterarProjeto(id, { nome: "Daqui" }, atualizar);
    expect(disco.get("sem-cliente/novo-filme")?.nome).toBe("Daqui");
    expect(estadoDoProjeto(id)?.recarregado).toBe(false);
  });

  it("keeps an unsaved change through an outage and saves it on retry", async () => {
    const { id, aba, atualizar } = novaAba();
    await abrirProjeto(aba.atual, atualizar);
    falha = { kind: "unavailable" };
    await alterarProjeto(id, { nome: "Natal" }, atualizar);
    expect(aba.atual.nome).toBe("Natal");
    expect(estadoDoProjeto(id)).toMatchObject({
      erro: { kind: "unavailable" },
      ocupado: false,
      pendente: { nome: "Natal" },
    });
    falha = null;
    await tentarDeNovo(aba.atual, atualizar);
    expect(disco.get("sem-cliente/novo-filme")?.nome).toBe("Natal");
    expect(estadoDoProjeto(id)).toMatchObject({ erro: null, pendente: {} });
  });

  it("creates on retry, with the name the tab has by then", async () => {
    const { id, aba, atualizar } = novaAba("imagem");
    falha = { kind: "not-configured" };
    await abrirProjeto(aba.atual, atualizar);
    expect(estadoDoProjeto(id)?.erro).toEqual({ kind: "not-configured" });
    expect(aba.atual.caminho).toBeUndefined();
    await alterarProjeto(id, { nome: "Carrossel de Natal" }, atualizar);
    falha = null;
    await tentarDeNovo(aba.atual, atualizar);
    expect(aba.atual.caminho).toBe("sem-cliente/carrossel-de-natal");
    expect([...disco.keys()]).toEqual(["sem-cliente/carrossel-de-natal"]);
  });

  it("forgets a closed tab, but only after its last write lands", async () => {
    const { id, aba, atualizar } = novaAba();
    await abrirProjeto(aba.atual, atualizar);
    const gravacao = alterarProjeto(id, { nome: "Natal" }, atualizar);
    esquecerFechadas(new Set());
    expect(estadoDoProjeto(id)?.ocupado).toBe(true);
    await gravacao;
    expect(disco.get("sem-cliente/novo-filme")?.nome).toBe("Natal");
    expect(estadoDoProjeto(id)).toBeUndefined();

    const parada = novaAba();
    await abrirProjeto(parada.aba.atual, parada.atualizar);
    esquecerFechadas(new Set([parada.id]));
    expect(estadoDoProjeto(parada.id)).toBeDefined();
    esquecerFechadas(new Set());
    expect(estadoDoProjeto(parada.id)).toBeUndefined();
  });

  it("never writes over a project of the other type", async () => {
    const filme = novaAba();
    await abrirProjeto(filme.aba.atual, filme.atualizar);
    const { id, aba, atualizar } = novaAba("imagem", {
      caminho: "sem-cliente/novo-filme",
    });
    await abrirProjeto(aba.atual, atualizar);
    await alterarProjeto(id, { orientacao: "1:1" }, atualizar);
    expect(estadoDoProjeto(id)?.erro?.kind).toBe("corrupt");
    expect(chamadas("media_project_save")).toBe(0);
  });
});
