import { describe, expect, it } from "vitest";
import { createFold, pushLine, type WorkItem } from "./fold";
import {
  headerFacts,
  requestStart,
  requestState,
  sessionModel,
} from "./header";

/**
 * What the header says of the tab's session (hotfix of 19/12 21:2x). The
 * owner's word over the installed 0.8.28: "está faltando muita coisa nesse
 * cabeçalho ... o nome do modelo, última requisição trabalhada". Both are read
 * here off real transcript lines, through the fold the feed uses.
 */

const line = (o: unknown) => `${JSON.stringify(o)}\n`;
/** Second n of 19/12/2026 15:00 UTC: a carimbo the fold can sort. */
const ts = (n: number) =>
  new Date(Date.UTC(2026, 11, 19, 15, 0, n)).toISOString();

const pedido = (text: string, n: number) =>
  line({
    type: "user",
    timestamp: ts(n),
    message: { role: "user", content: text },
  });
const resposta = (text: string, model: string, n: number) =>
  line({
    type: "assistant",
    timestamp: ts(n),
    message: {
      role: "assistant",
      model,
      stop_reason: "end_turn",
      content: [{ type: "text", text }],
    },
  });
/** A line the harness writes itself and signs `<synthetic>`: an API error. */
const erroDeApi = (text: string, n: number) =>
  line({
    type: "assistant",
    isApiErrorMessage: true,
    timestamp: ts(n),
    message: {
      role: "assistant",
      model: "<synthetic>",
      stop_reason: "stop_sequence",
      content: [{ type: "text", text }],
    },
  });
const interrompido = (n: number) =>
  line({
    type: "user",
    timestamp: ts(n),
    message: {
      role: "user",
      content: "[Request interrupted by user for tool use]",
    },
  });

/** The header's facts off a session read the way the feed reads it. */
const factsOf = (...lines: string[]) => {
  const fold = createFold();
  for (const l of lines) pushLine(fold, l);
  return headerFacts({ model: fold.model, items: fold.items });
};

const row = (o: Partial<WorkItem>): WorkItem => ({
  id: "main:0",
  kind: "prompt",
  title: "Pedido: faz A",
  status: "running",
  input: "",
  output: "",
  ...o,
});

describe("o nome do modelo da sessão (item 2 do alvo)", () => {
  it("é o que o transcript diz, sem invenção nem enfeite", () => {
    expect(
      factsOf(pedido("oi", 1), resposta("olá", "glm-5.3-flash", 2)).model,
    ).toBe("glm-5.3-flash");
    expect(factsOf(resposta("ok", "claude-opus-5-5", 1)).model).toBe(
      "claude-opus-5-5",
    );
    expect(factsOf(resposta("ok", "zai/glm-5.3-flash", 1)).model).toBe(
      "zai/glm-5.3-flash",
    );
  });

  it("enquanto nenhuma linha do modelo chegou, não há modelo", () => {
    expect(factsOf(pedido("oi", 1)).model).toBeNull();
    expect(factsOf().model).toBeNull();
    expect(headerFacts({ items: [] }).model).toBeNull();
  });

  it("sem os espaços das pontas, e nunca uma string vazia", () => {
    expect(sessionModel("  glm-5.4 \n")).toBe("glm-5.4");
    expect(sessionModel("   ")).toBeNull();
    expect(sessionModel("")).toBeNull();
    expect(sessionModel(undefined)).toBeNull();
  });

  it("linha que o harness assina <synthetic> (erro de API) não nomeia modelo: fica o último real", () => {
    // Medido nos bancos reais em 19/12: toda linha de erro de API vem com
    // model "<synthetic>", e ela sobrescrevia o nome do modelo no feed.
    const facts = factsOf(
      pedido("gera o relatório", 1),
      erroDeApi("API Error: credit balance too low", 2),
    );
    expect(facts.model).toBeNull();
    expect(
      factsOf(
        pedido("faz A", 1),
        resposta("pronto", "glm-5.3-flash", 2),
        pedido("faz B", 3),
        erroDeApi("API Error: overloaded", 4),
      ).model,
    ).toBe("glm-5.3-flash");
  });

  it("é o modelo que responde agora: trocou no meio da sessão, o cabeçalho segue o mais novo", () => {
    expect(
      factsOf(
        resposta("pronto", "claude-opus-5-5", 1),
        pedido("agora com o outro", 2),
        resposta("pronto", "glm-5.3-flash", 3),
      ).model,
    ).toBe("glm-5.3-flash");
  });
});

describe("a última requisição trabalhada (item 3 do alvo)", () => {
  it("é o pedido mais novo pelo carimbo, não o último que chegou à lista", () => {
    // A lista chega fora da ordem dos carimbos: o de 15:00:01 veio por último.
    const items = [
      row({ id: "main:9", ts: ts(9), title: "Pedido: o mais novo" }),
      row({ id: "main:5", ts: ts(5), title: "Pedido: o do meio" }),
      row({ id: "main:1", ts: ts(1), title: "Pedido: o primeiro" }),
    ];
    expect(headerFacts({ items }).lastRequest?.title).toBe("o mais novo");
    expect(
      headerFacts({ items: [items[1], items[2], items[0]] }).lastRequest?.title,
    ).toBe("o mais novo");
    expect(
      factsOf(
        pedido("faz A", 1),
        resposta("ok", "glm-5.4", 2),
        pedido("faz B", 3),
      ).lastRequest?.title,
    ).toBe("faz B");
  });

  it("no mesmo carimbo (transcript do espelho da TUI), o que chegou por último é o último", () => {
    // Toda linha do espelho carrega a hora da sessão: a caixa de Requisições
    // manteria a ordem de chegada (o mais antigo em cima); o cabeçalho não
    // pode chamar o primeiro pedido de última requisição.
    const same = [
      row({ id: "main:0", ts: ts(5), title: "Pedido: o primeiro" }),
      row({ id: "main:3", ts: ts(5), title: "Pedido: o do meio" }),
      row({ id: "main:7", ts: ts(5), title: "Pedido: o último" }),
    ];
    expect(headerFacts({ items: same }).lastRequest?.title).toBe("o último");
    expect(
      headerFacts({ items: [same[1], same[2], same[0]] }).lastRequest?.title,
    ).toBe("o primeiro");
  });

  it("pedido sem carimbo fica no lugar: não passa na frente de um pedido mais novo", () => {
    const { ts: _none, ...noTime } = row({
      id: "main:2",
      title: "Pedido: sem hora",
    });
    const newer = row({
      id: "main:9",
      ts: ts(9),
      title: "Pedido: o mais novo",
    });
    const older = row({
      id: "main:1",
      ts: ts(1),
      title: "Pedido: o mais antigo",
    });
    // Chegou depois do mais antigo: está na hora dele, não na do mais novo.
    expect(
      headerFacts({ items: [newer, older, noTime] }).lastRequest?.title,
    ).toBe("o mais novo");
    // Sem carimbo nenhum na sessão, vale a chegada: o último lido é o último.
    const second = { ...noTime, id: "main:4", title: "Pedido: o segundo" };
    expect(headerFacts({ items: [noTime, second] }).lastRequest?.title).toBe(
      "o segundo",
    );
  });

  it("o título é o pedido sem o verbo Pedido:, como a caixa o mostra", () => {
    const ask = factsOf(pedido("conserta a aba do painel", 1)).lastRequest;
    expect(ask?.title).toBe("conserta a aba do painel");
    expect(ask?.title).not.toMatch(/^Pedido:/);
  });

  it("cada estado com a sua palavra honesta, e a resposta não é a entrega", () => {
    expect(factsOf(pedido("faz A", 1)).lastRequest?.state).toBe("em andamento");
    expect(factsOf(pedido("faz A", 1)).lastRequest?.phase).toBe("em_andamento");
    // A resposta não é a entrega (owner, 22/12: "100% é só quando estiver
    // validade, entregue, testado"): com os portões abertos, o padrão, a
    // palavra nomeia o primeiro portão que falta.
    const respondido = factsOf(
      pedido("faz A", 1),
      resposta("pronto", "glm-5.4", 2),
    ).lastRequest;
    expect(respondido?.state).toBe("respondido · falta validar");
    expect(respondido?.phase).toBe("respondido_aguardando_validacao");
    // A entrega inteira nos portões: pronta, e só então.
    const fold = createFold();
    pushLine(fold, pedido("faz A", 1));
    pushLine(fold, resposta("pronto", "glm-5.4", 2));
    const fechado = { validacao: true, entrega: true, teste: true };
    expect(
      headerFacts({ items: fold.items, gates: fechado }).lastRequest?.state,
    ).toBe("pronta");
    expect(
      headerFacts({ items: fold.items, gates: fechado }).lastRequest?.phase,
    ).toBe("pronta");
    // Sem pular fila: o primeiro portão aberto é o que a palavra nomeia.
    const meio = { validacao: false, entrega: true, teste: true };
    expect(
      headerFacts({ items: fold.items, gates: meio }).lastRequest?.phase,
    ).toBe("respondido_aguardando_validacao");
    expect(
      headerFacts({
        items: fold.items,
        gates: { validacao: true, entrega: false, teste: true },
      }).lastRequest?.phase,
    ).toBe("respondido_aguardando_entrega");
    expect(
      headerFacts({
        items: fold.items,
        gates: { validacao: true, entrega: true, teste: false },
      }).lastRequest?.phase,
    ).toBe("respondido_aguardando_teste");
    expect(
      factsOf(pedido("faz A", 1), interrompido(2)).lastRequest?.state,
    ).toBe("interrompido");
    expect(
      factsOf(pedido("faz A", 1), erroDeApi("API Error: overloaded", 2))
        .lastRequest?.state,
    ).toBe("falhou");
    // Um pedido aberto num stream sem linha há mais de uma hora (o feed o
    // marca stale): a palavra do painel, nunca o estado interno em inglês.
    expect(requestState("stale")).toBe("sem atividade");
    expect(
      headerFacts({ items: [row({ status: "stale" })] }).lastRequest,
    ).toEqual({
      id: "main:0",
      title: "faz A",
      state: "sem atividade",
      phase: "stale",
      status: "stale",
      gates: { validacao: false, entrega: false, teste: false },
      startedMs: null,
      timed: true,
    });
    expect(
      headerFacts({ items: [row({ status: "done" })] }).lastRequest,
    ).toEqual({
      id: "main:0",
      title: "faz A",
      state: "respondido · falta validar",
      phase: "respondido_aguardando_validacao",
      status: "done",
      gates: { validacao: false, entrega: false, teste: false },
      startedMs: null,
      timed: true,
    });
  });

  it("sem pedido nenhum, não há última requisição", () => {
    expect(factsOf().lastRequest).toBeNull();
    expect(headerFacts({ items: [] }).lastRequest).toBeNull();
    expect(factsOf(resposta("oi", "glm-5.4", 1)).lastRequest).toBeNull();
  });

  it("o pedido de um sub-agente não conta: é o eco de uma delegação", () => {
    const main = row({ id: "main:1", ts: ts(1), title: "Pedido: o meu" });
    const sub = row({
      id: "agent-x:0",
      ts: ts(9),
      title: "Pedido: da delegação",
      agent: "agent-x",
    });
    expect(headerFacts({ items: [main, sub] }).lastRequest?.title).toBe(
      "o meu",
    );
  });

  it("título longo é cortado a 90 runas, nunca no meio de um caractere", () => {
    const long = `Retrabalha o cabeçalho ${"ação😀".repeat(40)}`;
    const title =
      headerFacts({ items: [row({ title: `Pedido: ${long}` })] }).lastRequest
        ?.title ?? "";
    const runes = Array.from(title);
    expect(runes).toHaveLength(90);
    // Um prefixo inteiro do pedido, fechado por reticências.
    expect(title.endsWith("…")).toBe(true);
    expect(long.startsWith(runes.slice(0, -1).join(""))).toBe(true);
    // Nenhuma metade de um par substituto (o 😀) sobrou no corte.
    expect(
      runes.every((r) => {
        const c = r.codePointAt(0) ?? 0;
        return c < 0xd800 || c > 0xdfff;
      }),
    ).toBe(true);
    // Curto fica inteiro.
    expect(
      headerFacts({ items: [row({ title: "Pedido: a" })] }).lastRequest?.title,
    ).toBe("a");
  });
});

describe("os dois fatos juntos", () => {
  it("a sessão real do print: modelo e último pedido, cada um no seu lugar", () => {
    const facts = factsOf(
      pedido("continue", 1),
      resposta("seguindo", "glm-5.3-flash", 2),
      pedido("conserta o cabeçalho", 3),
    );
    expect(facts).toEqual({
      model: "glm-5.3-flash",
      lastRequest: {
        id: "main:2",
        title: "conserta o cabeçalho",
        state: "em andamento",
        phase: "em_andamento",
        status: "running",
        gates: { validacao: false, entrega: false, teste: false },
        startedMs: Date.parse(ts(3)),
        timed: true,
      },
    });
  });
});

describe("o que a barra da estimativa precisa do último pedido (card aiwork-headerbar)", () => {
  const uuid = "9f4c1ab2-7d3e-4f5a-8b6c-1d2e3f4a5b6c";

  it("cada pedido tem o seu id: é ele que diz à barra que veio outro e que ela volta a 0", () => {
    const primeiro = factsOf(pedido("faz A", 1)).lastRequest?.id;
    const segundo = factsOf(pedido("faz A", 1), pedido("faz B", 2)).lastRequest
      ?.id;
    expect(primeiro).toBe("main:0");
    expect(segundo).toBe("main:1");
  });

  it("o início é o carimbo do pedido, em milissegundos de época", () => {
    expect(factsOf(pedido("faz A", 3)).lastRequest?.startedMs).toBe(
      Date.parse(ts(3)),
    );
    // Sem carimbo que dê para ler: nenhum início, e a barra conta desde que viu o pedido.
    expect(
      headerFacts({ items: [row({ ts: undefined })] }).lastRequest?.startedMs,
    ).toBeNull();
    expect(
      headerFacts({ items: [row({ ts: "não é um carimbo" })] }).lastRequest
        ?.startedMs,
    ).toBeNull();
  });

  it("os carimbos do espelho do Cavalo não cronometram pedido nenhum; os de uma sessão do harness, sim", () => {
    // O espelho dá a toda linha o momento em que a sessão nasceu (cavaloTranscript.ts).
    const espelho = headerFacts({
      items: [row({ ts: ts(1) })],
      sessionId: "guardas-prod-e2",
    });
    expect(espelho.lastRequest?.timed).toBe(false);
    for (const sessionId of [uuid, undefined, null, ""]) {
      const harness = headerFacts({ items: [row({ ts: ts(1) })], sessionId });
      expect(harness.lastRequest?.timed, String(sessionId)).toBe(true);
    }
  });

  it("requestStart: o carimbo quando os carimbos cronometram; o momento em que o painel viu, quando não", () => {
    // Card 22/12: a % e as palavras da estimativa contam da mesma leitura.
    const T0 = Date.UTC(2026, 11, 22, 15, 0, 0);
    const last = factsOf(pedido("faz A", 1)).lastRequest;
    // Com carimbo utilizável: o carimbo do pedido, nunca o instante visto.
    expect(last?.timed).toBe(true);
    expect(requestStart(last, T0 + 5_000)).toBe(Date.parse(ts(1)));
    // Carimbo que não dá para ler (ou pedido untimed): o instante em que o
    // painel viu AQUELE pedido — nunca mais que a verdade.
    const semCarimbo = headerFacts({
      items: [row({ ts: undefined })],
    }).lastRequest;
    expect(requestStart(semCarimbo, T0)).toBe(T0);
    const untimed = {
      ...last,
      timed: false,
      startedMs: Date.parse(ts(1)),
    } as typeof last;
    expect(requestStart(untimed, T0)).toBe(T0);
    // Sem pedido: nada para contar.
    expect(requestStart(null, T0)).toBeNull();
  });
});
