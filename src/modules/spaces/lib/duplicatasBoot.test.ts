import {
  clearClaudeResume,
  queueClaudeResume,
} from "@/modules/terminal/lib/claudeResume";
import { collectResumeLeaves } from "@/modules/spaces/lib/claudeResumeBoot";
import { hydrateTabs } from "@/modules/spaces/lib/serialize";
import { leavesOwing } from "@/modules/tabs/lib/abaAutoresumePlan";
import type { AbaStatus } from "@/modules/tabs/lib/abaGate";
import { findLeafResume } from "@/modules/terminal/lib/panes";
import type { SerializedTab } from "@/modules/spaces/lib/serialize";
import type { TerminalTab, Tab } from "@/modules/tabs/lib/useTabs";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { separarDuplicatas } from "./duplicatasBoot";

const SA = "0a1b2c3d-1a2b-4c3d-8e4f-001122334455";
const ANCORADA = "57e8d2a5-1111-4222-8333-444455556666";
const OUTRA_ANCORADA = "4f47bdb9-a1b2-4c3d-8e4f-555566667777";
const UNICA = "9c1d0e2f-3333-4404-8555-666677778888";

const K_ESTACAO = "5914d7f7-1111-4222-8333-aaaabbbbcccc";
const K_ESPELHO = "b0616aef-4444-4555-8666-ddddeeeeffff";
const K_ANCORADA = "016b7206-7777-4888-8999-aaaabbbbdddd";
const K_SOLTA = "d9b4e1aa-eeee-4fff-8000-111122223333";

let nextId = 100;
const alloc = () => ++nextId;

// The per-tab shape of micah-spaces.json: customTitle, kind, sessao and the
// pane tree with aba, active, cwd and resume, as the app itself writes it.
const folha = (o: { aba: string; resume?: string; active?: boolean }) => ({
  kind: "leaf" as const,
  aba: o.aba,
  cwd: "/pasta/projeto",
  ...(o.resume && { resume: o.resume }),
  ...(o.active && { active: true }),
});

const arquivo = (): SerializedTab[] => [
  {
    kind: "terminal",
    customTitle: "Estacao5",
    sessao: SA,
    tree: folha({ aba: K_ESTACAO, resume: SA, active: true }),
  },
  {
    kind: "terminal",
    customTitle: "EspelhoTui",
    sessao: SA,
    tree: folha({ aba: K_ESPELHO }),
  },
  // sessao of one conversation, anchor of another: no duplicate at all.
  {
    kind: "terminal",
    customTitle: "Ancorada",
    sessao: ANCORADA,
    tree: folha({ aba: K_ANCORADA, resume: OUTRA_ANCORADA }),
  },
  {
    kind: "terminal",
    customTitle: "Solta",
    sessao: UNICA,
    tree: folha({ aba: K_SOLTA }),
  },
  { kind: "editor", path: "/pasta/projeto/leia-me.md" },
];

const restaurado = (ser: SerializedTab[] = arquivo()): Tab[] =>
  hydrateTabs(ser, "sp1", alloc);

const peloNome = (tabs: Tab[], nome: string): TerminalTab => {
  const t = tabs.find(
    (t) => t.kind === "terminal" && t.customTitle === nome,
  ) as TerminalTab | undefined;
  if (!t) throw new Error(`aba ${nome} não está na lista`);
  return t;
};

const folhaDo = (tab: TerminalTab): number => {
  const n = tab.paneTree as { kind: string; id: number };
  if (n.kind !== "leaf") throw new Error("fixture precisa de um leaf só");
  return n.id;
};

// Quantity, order, name and the per-leaf aba and cwd of every tab: what the
// separation must never move.
const forma = (tabs: Tab[]) =>
  tabs.map((t) => {
    if (t.kind !== "terminal") return { kind: t.kind };
    const folhas = (n: unknown): Array<{ aba?: string; cwd?: string }> => {
      const node = n as {
        kind: string;
        aba?: string;
        cwd?: string;
        children?: unknown[];
      };
      return node.kind === "leaf"
        ? [{ aba: node.aba, cwd: node.cwd }]
        : (node.children ?? []).flatMap(folhas);
    };
    return {
      customTitle: t.customTitle,
      title: t.title,
      folhas: folhas(t.paneTree),
    };
  });

const foraDoAr = vi.fn(async () => {
  throw new Error("backend fora do ar");
});

afterEach(() => {
  for (let id = 101; id <= 160; id++) clearClaudeResume(id);
  vi.useRealTimers();
});

describe("separarDuplicatas", () => {
  it("a duplicata do arquivo real: Estacao5 fica, EspelhoTui fica avisada, nas duas ordens e com o backend fora do ar", async () => {
    const ser = arquivo();
    const ordens = [ser, [ser[1], ser[0], ser[2], ser[3], ser[4]]];
    for (const ordem of ordens) {
      const tabs = restaurado(ordem);
      const resultado = await separarDuplicatas(tabs, foraDoAr);

      const estacao = peloNome(resultado.tabs, "Estacao5");
      const espelho = peloNome(resultado.tabs, "EspelhoTui");
      expect(estacao.sessao).toBe(SA);
      expect(findLeafResume(estacao.paneTree, estacao.activeLeafId)).toBe(SA);
      expect(estacao.sessaoCedida).toBeUndefined();
      expect(espelho.sessao).toBeUndefined();
      expect(espelho.sessaoCedida).toBe(SA);
      expect(resultado.cedidas).toEqual([
        { tabId: espelho.id, session: SA, ownerTabId: estacao.id },
      ]);

      // A sessao 57e8d2a5 com resume 4f47bdb9 na mesma aba não é duplicata.
      const ancorada = peloNome(resultado.tabs, "Ancorada");
      expect(ancorada.sessao).toBe(ANCORADA);
      expect(findLeafResume(ancorada.paneTree, ancorada.activeLeafId)).toBe(
        OUTRA_ANCORADA,
      );
      expect(ancorada.sessaoCedida).toBeUndefined();

      // A sessao única, sem âncora, é preservada.
      expect(peloNome(resultado.tabs, "Solta").sessao).toBe(UNICA);

      // Quantidade, ordem, nome, cwd e aba de todas as abas.
      expect(forma(resultado.tabs)).toEqual(forma(tabs));
    }
  });

  it("sem duplicata não consulta o backend e devolve a mesma referência", async () => {
    const semRepetida = restaurado([
      arquivo()[0],
      arquivo()[2],
      arquivo()[3],
      arquivo()[4],
    ]);
    // A wrapper around another vi.fn shares its call record, so this one is
    // independent on purpose.
    const consultar = vi.fn(async () => {
      throw new Error("backend fora do ar");
    });
    const resultado = await separarDuplicatas(semRepetida, consultar);
    expect(resultado.tabs).toBe(semRepetida);
    expect(resultado.cedidas).toEqual([]);
    expect(consultar).not.toHaveBeenCalled();
  });

  it("o claude vivo manda: a aba com prova de processo toma da âncora", async () => {
    const tabs = restaurado();
    const consultar = vi.fn(async (keys: string[]): Promise<AbaStatus[]> =>
      keys.map((k) =>
        k === K_ESPELHO
          ? {
              session: true,
              claude: true,
              claude_session: SA,
              claude_session_sure: true,
              cwd: "/pasta/projeto",
            }
          : { session: true, claude: false, claude_session: null },
      ),
    );
    const resultado = await separarDuplicatas(tabs, consultar);

    const espelho = peloNome(resultado.tabs, "EspelhoTui");
    const estacao = peloNome(resultado.tabs, "Estacao5");
    expect(espelho.sessao).toBe(SA);
    expect(espelho.sessaoCedida).toBeUndefined();
    expect(estacao.sessao).toBeUndefined();
    expect(estacao.sessaoCedida).toBe(SA);
    // A âncora da perdedora saiu: nada do dono antigo entra na fila.
    expect(
      findLeafResume(estacao.paneTree, estacao.activeLeafId),
    ).toBeUndefined();
    expect(resultado.cedidas).toEqual([
      { tabId: estacao.id, session: SA, ownerTabId: espelho.id },
    ]);
    // Só as abas em conflito foram perguntadas, cada chave uma vez.
    expect(consultar.mock.calls[0][0]).toEqual([K_ESTACAO, K_ESPELHO]);
  });

  it("resposta curta do backend: o que faltou é ignorado, a âncora decide", async () => {
    const tabs = restaurado();
    const consultar = vi.fn(
      async (keys: string[]): Promise<AbaStatus[]> =>
        keys.slice(0, 1).map(() => ({
          session: true,
          claude: false,
          claude_session: null,
        })),
    );
    const resultado = await separarDuplicatas(tabs, consultar);
    const espelho = peloNome(resultado.tabs, "EspelhoTui");
    expect(espelho.sessaoCedida).toBe(SA);
  });

  it("duas âncoras iguais geram UMA entrada na fila", async () => {
    const duas: SerializedTab[] = [
      {
        kind: "terminal",
        customTitle: "Primeira",
        sessao: SA,
        tree: folha({ aba: K_ESTACAO, resume: SA, active: true }),
      },
      {
        kind: "terminal",
        customTitle: "Segunda",
        sessao: SA,
        tree: folha({ aba: K_ESPELHO, resume: SA }),
      },
    ];
    const tabs = restaurado(duas);
    const resultado = await separarDuplicatas(tabs, foraDoAr);
    const naFila = collectResumeLeaves(resultado.tabs).filter(
      (l) => l.sessionId.toLowerCase() === SA,
    );
    expect(naFila).toHaveLength(1);
  });

  it("a aba fria que cedeu não retoma ao ser ativada", async () => {
    const tabs = restaurado();
    const resultado = await separarDuplicatas(tabs, foraDoAr);
    const espelho = peloNome(resultado.tabs, "EspelhoTui");
    const estacao = peloNome(resultado.tabs, "Estacao5");
    // Uma fila velha, de antes da separação, não traz a sessão de volta.
    queueClaudeResume(folhaDo(espelho), SA);
    queueClaudeResume(folhaDo(estacao), SA);
    const devendo = leavesOwing(resultado.tabs, "any").map((o) => o.leafId);
    expect(devendo).toEqual([folhaDo(estacao)]);
  });

  it("o limite de 4 s: o boot não fica preso e a âncora decide", async () => {
    vi.useFakeTimers();
    const tabs = restaurado();
    const consultar = vi.fn(() => new Promise<AbaStatus[]>(() => {}));
    const pendente = separarDuplicatas(tabs, consultar);
    await vi.advanceTimersByTimeAsync(4100);
    const resultado = await pendente;
    const espelho = peloNome(resultado.tabs, "EspelhoTui");
    expect(espelho.sessaoCedida).toBe(SA);
  });

  it("palpite do backend não decide: sem claude_session_sure a âncora manda", async () => {
    const tabs = restaurado();
    const resultado = await separarDuplicatas(tabs, async (keys) =>
      keys.map((k) => ({
        session: true,
        claude: k === K_ESPELHO,
        claude_session: k === K_ESPELHO ? SA : null,
        claude_session_sure: false,
      })),
    );
    expect(peloNome(resultado.tabs, "Estacao5").sessao).toBe(SA);
    expect(peloNome(resultado.tabs, "EspelhoTui").sessaoCedida).toBe(SA);
  });

  it("duplicata só nas âncoras, uma em maiúsculas: consulta e deixa UMA", async () => {
    const tabs = restaurado([
      {
        kind: "terminal",
        customTitle: "Primeira",
        tree: folha({ aba: K_ESTACAO, resume: SA, active: true }),
      },
      {
        kind: "terminal",
        customTitle: "Segunda",
        tree: folha({ aba: K_ESPELHO, resume: SA.toUpperCase(), active: true }),
      },
    ]);
    const consultar = vi.fn(async (): Promise<AbaStatus[]> => []);
    const resultado = await separarDuplicatas(tabs, consultar);
    expect(consultar).toHaveBeenCalledTimes(1);
    expect(collectResumeLeaves(resultado.tabs)).toHaveLength(1);
    expect(peloNome(resultado.tabs, "Segunda").sessaoCedida).toBe(SA);
  });

  it("a fila de uma sessão não vale para o pane que hoje ancora outra", () => {
    const [aba] = restaurado([arquivo()[2]]);
    queueClaudeResume(folhaDo(aba as TerminalTab), SA);
    expect(leavesOwing([aba], "any")).toEqual([]);
  });

  it("o boot separa antes de preparar a retomada, sobre as abas separadas", () => {
    const boot = readFileSync(
      new URL("./useSpacesBoot.ts", import.meta.url),
      "utf8",
    );
    const separa = boot.indexOf(
      "await separarDuplicatas(restored, consultarAbaStatus)",
    );
    const prepara = boot.indexOf("await prepareClaudeResumes(tabsToMount,");
    expect(separa).toBeGreaterThan(0);
    expect(prepara).toBeGreaterThan(separa);
  });
});
