import { useEffect } from "react";
import { create } from "zustand";
import type { MediaTab, Tab, TabPatch } from "@/modules/tabs";
import {
  alterarEdicao,
  caminhoDoProjeto,
  type Edicao,
  type EdicaoPatch,
  novaEdicao,
} from "./edicao";
import { type MediaError, type MediaProject, mediaNative } from "./native";

export type EstadoDoProjeto = {
  /** Last document read or written; null until the folder answers. */
  projeto: MediaProject | null;
  erro: MediaError | null;
  ocupado: boolean;
  /** Changes on screen that are not on disk yet. */
  pendente: EdicaoPatch;
  /** A change was dropped because another window or machine saved first. */
  recarregado: boolean;
  /** The tab is gone; the entry goes too as soon as nothing is running. */
  fechada: boolean;
};

type AtualizarAba = (id: number, patch: TabPatch) => void;

const NOVO: EstadoDoProjeto = {
  projeto: null,
  erro: null,
  ocupado: false,
  pendente: {},
  recarregado: false,
  fechada: false,
};

/** One entry per media tab, for as long as the tab is open. */
const useProjetos = create<{ porAba: Record<number, EstadoDoProjeto> }>(() => ({
  porAba: {},
}));

export function useProjeto(id: number): EstadoDoProjeto {
  return useProjetos((s) => s.porAba[id]) ?? NOVO;
}

export function estadoDoProjeto(id: number): EstadoDoProjeto | undefined {
  return useProjetos.getState().porAba[id];
}

function mudar(id: number, patch: Partial<EstadoDoProjeto>): void {
  useProjetos.setState(({ porAba: { [id]: atual = NOVO, ...outras } }) => {
    const proximo = { ...atual, ...patch };
    const acabou = proximo.fechada && !proximo.ocupado;
    return { porAba: acabou ? outras : { ...outras, [id]: proximo } };
  });
}

function naAba(caminho: string, edicao: Edicao): TabPatch {
  return { caminho, nome: edicao.nome, orientacao: edicao.orientacao };
}

/**
 * Creates the folder of a new project or reads the one the tab points to.
 * Calling it again for the same tab does nothing, so a click makes one folder.
 */
export async function abrirProjeto(
  aba: MediaTab,
  atualizarAba: AtualizarAba,
): Promise<void> {
  if (!estadoDoProjeto(aba.id)) await buscar(aba, atualizarAba);
}

/** Shows the change at once and saves it behind, one write at a time. */
export async function alterarProjeto(
  id: number,
  patch: EdicaoPatch,
  atualizarAba: AtualizarAba,
): Promise<void> {
  const estado = estadoDoProjeto(id);
  if (!estado) return;
  mudar(id, { pendente: { ...estado.pendente, ...patch }, recarregado: false });
  const { nome, orientacao } = patch;
  atualizarAba(id, { nome, orientacao });
  if (estado.projeto && !estado.ocupado) await gravar(id, atualizarAba);
}

/** After an error: opens again, or saves what is still only on screen. */
export async function tentarDeNovo(
  aba: MediaTab,
  atualizarAba: AtualizarAba,
): Promise<void> {
  const estado = estadoDoProjeto(aba.id);
  if (!estado || estado.ocupado) return;
  if (estado.projeto) await gravar(aba.id, atualizarAba);
  else await buscar(aba, atualizarAba);
}

async function buscar(aba: MediaTab, atualizarAba: AtualizarAba) {
  // The error stays on screen until this try is over.
  mudar(aba.id, { ocupado: true });
  const lido = aba.caminho
    ? await mediaNative.load(aba.caminho)
    : await mediaNative.create(caminhoDoProjeto(aba.nome, aba.tipo), {
        ...novaEdicao(aba.tipo, aba.nome),
        orientacao: aba.orientacao,
      });
  if (!lido.ok) {
    mudar(aba.id, { ocupado: false, erro: lido.error });
    return;
  }
  const { path, edicao } = lido.value;
  if (edicao.tipo !== aba.tipo) {
    const detail = `o projeto é do tipo ${edicao.tipo}`;
    mudar(aba.id, { ocupado: false, erro: { kind: "corrupt", detail } });
    return;
  }
  mudar(aba.id, { projeto: lido.value });
  // What was changed on screen meanwhile is newer than what was just read.
  const pendente = estadoDoProjeto(aba.id)?.pendente ?? {};
  atualizarAba(aba.id, naAba(path, alterarEdicao(edicao, pendente)));
  await gravar(aba.id, atualizarAba);
}

async function gravar(id: number, atualizarAba: AtualizarAba): Promise<void> {
  for (;;) {
    const estado = estadoDoProjeto(id);
    if (!estado?.projeto) return;
    const { projeto, pendente } = estado;
    const proxima = alterarEdicao(projeto.edicao, pendente);
    if (proxima === projeto.edicao) {
      mudar(id, { ocupado: false, erro: null, pendente: {} });
      return;
    }
    mudar(id, { ocupado: true });
    const gravado = await mediaNative.save(projeto.path, proxima);
    if (gravado.ok) {
      mudar(id, { projeto: gravado.value });
      continue;
    }
    if (gravado.error.kind !== "stale-revision") {
      mudar(id, { ocupado: false, erro: gravado.error });
      return;
    }
    const relido = await mediaNative.load(projeto.path);
    if (!relido.ok) {
      mudar(id, { ocupado: false, erro: relido.error });
      return;
    }
    mudar(id, { projeto: relido.value, pendente: {}, recarregado: true });
    atualizarAba(id, naAba(relido.value.path, relido.value.edicao));
  }
}

/** Drops the state of closed tabs; a write under way still finishes. */
export function esquecerFechadas(abertas: ReadonlySet<number>): void {
  for (const id of Object.keys(useProjetos.getState().porAba).map(Number))
    if (!abertas.has(id)) mudar(id, { fechada: true });
}

/** Keeps every open media tab tied to its project on disk. */
export function useProjetosAbertos(
  tabs: Tab[],
  atualizarAba: AtualizarAba,
): void {
  useEffect(() => {
    esquecerFechadas(new Set(tabs.map((t) => t.id)));
    for (const tab of tabs)
      if (tab.kind === "media" && !tab.cold)
        void abrirProjeto(tab, atualizarAba);
  }, [tabs, atualizarAba]);
}
