import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFold, type Fold, pushLine } from "./fold";
import { headerFacts } from "./header";

const host = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
  warning: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: host.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: host.listen }));
vi.mock("sonner", () => ({ toast: { warning: host.warning } }));

const SA = "0a1b2c3d-1a2b-4c3d-8e4f-001122334455";
const SB = "11223344-5566-4777-8899-aabbccddeeff";
const U1 = "aaaaaaaa-1111-4222-8333-444444444444";
const U2 = "bbbbbbbb-1111-4222-8333-444444444444";

const ask = (text: string, uuid?: string, ts = "2026-12-23T10:00:00.000Z") =>
  JSON.stringify({
    type: "user",
    ...(uuid ? { uuid } : {}),
    timestamp: ts,
    message: { role: "user", content: text },
  });
const read = (...lines: string[]): Fold => {
  const fold = createFold();
  for (const line of lines) pushLine(fold, line);
  return fold;
};

const load = async () => {
  vi.resetModules();
  return await import("./requestGates");
};

beforeEach(() => {
  host.invoke.mockReset().mockResolvedValue(undefined);
  host.listen.mockReset().mockResolvedValue(() => {});
  host.warning.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a chave do pedido", () => {
  it("é o uuid da linha, a mesma lida do início ou do meio", () => {
    const whole = read(ask("um", U1), ask("dois", U2));
    const middle = read(ask("dois", U2));
    expect(whole.items[1].requestKey).toBe(`u:${U2}`);
    expect(middle.items[0].requestKey).toBe(`u:${U2}`);
    expect(middle.items[0].id).toBe("main:0");
  });

  it("sem uuid, dois pedidos iguais têm chaves diferentes", () => {
    const lines = [ask("vai"), ask("vai"), ask("outro")];
    const keys = read(...lines).items.map((i) => i.requestKey);
    expect(keys[0]).toMatch(/^h:[0-9a-f]{8}:0$/);
    expect(new Set(keys).size).toBe(3);
    expect(read(...lines, ask("mais")).items.map((i) => i.requestKey)).toEqual([
      ...keys,
      expect.stringMatching(/^h:[0-9a-f]{8}:3$/),
    ]);
  });

  it("histórico reescrito não passa a marca antiga a um pedido novo de mesmo texto", () => {
    const before = read(ask("abre"), ask("continua")).items[1].requestKey;
    const after = read(ask("resumo"), ask("continua")).items[1].requestKey;
    expect(after).not.toBe(before);
  });

  it("o cabeçalho leva a sessão do feed, e sem ela não nomeia o pedido", () => {
    const { items } = read(ask("um", U1));
    expect(headerFacts({ items, sessionId: SA }).lastRequest).toMatchObject({
      sessionId: SA,
      requestKey: `u:${U1}`,
    });
    expect(headerFacts({ items }).lastRequest?.requestKey).toBeUndefined();
  });
});

describe("as marcas", () => {
  it("validar A não muda B, os dois main:0", async () => {
    const { useRequestGatesStore, gatesOf } = await load();
    const [a] = read(ask("um", U1)).items;
    const [b] = read(ask("um", U2)).items;
    expect(a.id).toBe(b.id);
    useRequestGatesStore
      .getState()
      .closeGate(SA, a.requestKey as string, "validacao");
    const { bySession } = useRequestGatesStore.getState();
    expect(gatesOf(bySession, SA, a.requestKey)?.validacao).toBe(true);
    expect(gatesOf(bySession, SB, b.requestKey)).toBeNull();
    expect(gatesOf(bySession, SB, a.requestKey)).toBeNull();
    expect(host.invoke).toHaveBeenCalledWith("request_gates_close", {
      session: SA,
      request: a.requestKey,
      gate: "validacao",
    });
  });

  it("carregar soma com o clique feito antes, e o evento e o foco também", async () => {
    const window = new EventTarget();
    vi.stubGlobal("window", window);
    let loaded: Record<string, Record<string, { entrega: number }>> = {
      [SA]: { [`u:${U1}`]: { entrega: 1 } },
    };
    host.invoke.mockImplementation(async (command: string) =>
      command === "request_gates_load" ? { sessions: loaded } : undefined,
    );
    const { useRequestGatesStore, initRequestGates } = await load();
    useRequestGatesStore.getState().closeGate(SA, `u:${U1}`, "validacao");
    initRequestGates();
    initRequestGates();
    await vi.waitFor(() =>
      expect(useRequestGatesStore.getState().bySession[SA][`u:${U1}`]).toEqual({
        validacao: true,
        entrega: true,
        teste: false,
      }),
    );
    expect(host.listen).toHaveBeenCalledTimes(2);
    host.listen.mock.calls[0][1]({
      payload: { session: SB, requests: { [`u:${U2}`]: { teste: 2 } } },
    });
    expect(useRequestGatesStore.getState().bySession[SB][`u:${U2}`].teste).toBe(
      true,
    );
    loaded = { [SA]: { [`u:${U2}`]: { entrega: 3 } } };
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() =>
      expect(
        useRequestGatesStore.getState().bySession[SA][`u:${U2}`]?.entrega,
      ).toBe(true),
    );
    expect(
      useRequestGatesStore.getState().bySession[SA][`u:${U1}`].validacao,
    ).toBe(true);
  });

  it("carga que falha na abertura é pedida de novo sozinha", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", new EventTarget());
    host.invoke
      .mockRejectedValueOnce(new Error("trava"))
      .mockResolvedValue({ sessions: { [SA]: { [`u:${U1}`]: { teste: 1 } } } });
    const { useRequestGatesStore, initRequestGates } = await load();
    initRequestGates();
    await vi.advanceTimersByTimeAsync(1000);
    expect(useRequestGatesStore.getState().bySession[SA][`u:${U1}`].teste).toBe(
      true,
    );
  });

  it("falha ao gravar mantém a marca, tenta em 1, 5 e 15 s, avisa e volta no foco", async () => {
    vi.useFakeTimers();
    const window = new EventTarget();
    vi.stubGlobal("window", window);
    let broken = true;
    host.invoke.mockImplementation(async (command: string) => {
      if (command === "request_gates_load") return { sessions: {} };
      if (broken) throw new Error("disco");
    });
    const gates = await load();
    const closes = () =>
      host.invoke.mock.calls.filter(([c]) => c === "request_gates_close")
        .length;
    gates.initRequestGates();
    gates.useRequestGatesStore.getState().closeGate(SA, `u:${U1}`, "teste");
    await vi.advanceTimersByTimeAsync(0);
    for (const [wait, total] of [
      [1000, 2],
      [5000, 3],
      [15000, 4],
    ]) {
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(closes()).toBe(total - 1);
      expect(host.warning).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(closes()).toBe(total);
    }
    expect(host.warning).toHaveBeenCalledWith(gates.UNSAVED_WARNING, {
      id: "request-gates",
    });
    expect(
      gates.useRequestGatesStore.getState().bySession[SA][`u:${U1}`].teste,
    ).toBe(true);
    broken = false;
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(closes()).toBe(5);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(closes()).toBe(5);
  });
});

describe("a entrega e a ciência (card 5)", () => {
  it("mergeGates guarda o carimbo do portão teste só quando ele é número", async () => {
    const { mergeGates, emptyGates } = await load();
    const vazio = { gates: {}, deliveredAt: {} };
    // Um portão sem carimbo numérico não é fechado nem carimbado.
    const primeiro = mergeGates(vazio, SA, { [`u:${U1}`]: { validacao: 1 } });
    expect(primeiro.gates[SA][`u:${U1}`]).toEqual({
      ...emptyGates(),
      validacao: true,
    });
    expect(primeiro.deliveredAt).toBe(vazio.deliveredAt);
    // O teste fecha com carimbo: o portão e o carimbo entram juntos.
    const comTeste = mergeGates(primeiro, SA, { [`u:${U1}`]: { teste: 77 } });
    expect(comTeste.gates[SA][`u:${U1}`].teste).toBe(true);
    expect(comTeste.deliveredAt[SA][`u:${U1}`]).toBe(77);
    // Soma com o que já havia e nunca troca um carimbo posto.
    const deNovo = mergeGates(comTeste, SA, { [`u:${U1}`]: { teste: 99 } });
    expect(deNovo.deliveredAt[SA][`u:${U1}`]).toBe(77);
    // Outra sessão não carimba a primeira.
    const outro = mergeGates(comTeste, SB, { [`u:${U2}`]: { validacao: 2 } });
    expect(outro.deliveredAt[SA]).toBe(comTeste.deliveredAt[SA]);
  });

  it("entregaPendente é a regra única de entrega (H3) sem ciência", async () => {
    const { entregaPendente } = await load();
    const estado = {
      deliveredAt: { [SA]: { [`u:${U1}`]: 500, [`u:${U2}`]: 900 } },
      seenBySession: { [SA]: 700 },
    };
    const feito = {
      status: "done" as const,
      aberto: false,
      porcento: 99,
      fimTurnoMs: 300,
    };
    const trabalho = { state: "quiet" as const, pedido: feito };
    expect(
      entregaPendente(estado, SA, `u:${U1}`, trabalho),
      "entrega mais velha que a visita: nada",
    ).toBe(false);
    expect(
      entregaPendente(estado, SA, `u:${U2}`, trabalho),
      "entrega mais nova que a visita: pendente",
    ).toBe(true);
    expect(
      entregaPendente({ ...estado, seenBySession: {} }, SA, `u:${U1}`, trabalho),
      "sessão nunca visitada: pendente",
    ).toBe(true);
    // O teto da AI (99) com o turno terminado depois da visita é pendente
    // mesmo sem nenhum portão: o carimbo é o fim do turno.
    expect(
      entregaPendente(
        { deliveredAt: {}, seenBySession: {} },
        SA,
        `u:${U1}`,
        { state: "quiet", pedido: { ...feito, porcento: 99, fimTurnoMs: 1000 } },
      ),
      "teto declarado depois da visita: pendente",
    ).toBe(true);
    expect(
      entregaPendente(
        { deliveredAt: {}, seenBySession: {} },
        SA,
        `u:${U1}`,
        { state: "quiet", pedido: { ...feito, porcento: 80, fimTurnoMs: 1000 } },
      ),
      "menos de 99 sem portões: nada",
    ).toBe(false);
    // Trabalho vivo no 2º plano não é entrega, e nada sabido do pedido
    // também não: os carimbos de outro pedido não seguem para este.
    expect(
      entregaPendente(
        { deliveredAt: {}, seenBySession: {} },
        SA,
        `u:${U1}`,
        { state: "live", pedido: { ...feito, porcento: 99, fimTurnoMs: 1000 } },
      ),
    ).toBe(false);
    expect(entregaPendente(estado, SA, `u:${U1}`, undefined)).toBe(false);
    expect(entregaPendente(estado, SA, null)).toBe(false);
    expect(entregaPendente(estado, null, `u:${U1}`)).toBe(false);
    expect(entregaPendente(estado, SB, `u:${U1}`)).toBe(false);
  });

  it("markSeen grava a ciência, chama o comando, e o evento da outra janela também assenta", async () => {
    vi.stubGlobal("window", new EventTarget());
    const { useRequestGatesStore, initRequestGates } = await load();
    initRequestGates();
    const store = useRequestGatesStore.getState();
    store.markSeen(SA);
    expect(
      useRequestGatesStore.getState().seenBySession[SA],
    ).toBeGreaterThan(0);
    expect(host.invoke).toHaveBeenCalledWith("request_gates_seen", {
      session: SA,
    });
    // O evento (a OUTRA janela viu) assenta o carimbo dela sem comando.
    host.invoke.mockClear();
    host.listen.mock.calls[1][1]({
      payload: { session: SB, at: 1234 },
    });
    expect(useRequestGatesStore.getState().seenBySession[SB]).toBe(1234);
    expect(host.invoke).not.toHaveBeenCalled();
    // Um carimbo mais velho não recua; o mesmo carimbo não escreve de novo.
    host.listen.mock.calls[1][1]({ payload: { session: SB, at: 5 } });
    expect(useRequestGatesStore.getState().seenBySession[SB]).toBe(1234);
  });

  it("a carga traz as ciências junto com os portões", async () => {
    vi.stubGlobal("window", new EventTarget());
    host.invoke.mockResolvedValue({
      sessions: { [SA]: { [`u:${U1}`]: { teste: 3 } } },
      seen: { [SB]: 42 },
    });
    const { useRequestGatesStore, initRequestGates } = await load();
    initRequestGates();
    await vi.waitFor(() => {
      expect(
        useRequestGatesStore.getState().deliveredAt[SA][`u:${U1}`],
      ).toBe(3);
      expect(useRequestGatesStore.getState().seenBySession[SB]).toBe(42);
    });
  });

  it("a visita que não gravou é desfeita na tela e tentada de novo no foco (AX5, H13)", async () => {
    vi.useFakeTimers();
    const window = new EventTarget();
    vi.stubGlobal("window", window);
    let quebrado = false;
    host.invoke.mockImplementation(async (command: string) => {
      if (command === "request_gates_load") return { sessions: {} };
      if (command === "request_gates_seen" && quebrado)
        throw new Error("disco");
      return undefined;
    });
    const gates = await load();
    gates.initRequestGates();
    await vi.advanceTimersByTimeAsync(0);
    const vistas = () =>
      host.invoke.mock.calls.filter(([c]) => c === "request_gates_seen")
        .length;
    // Primeira visita: gravou, o carimbo fica.
    gates.useRequestGatesStore.getState().markSeen(SA);
    await vi.advanceTimersByTimeAsync(0);
    const primeiro =
      gates.useRequestGatesStore.getState().seenBySession[SA];
    expect(primeiro).toBeGreaterThan(0);
    expect(vistas()).toBe(1);
    // A segunda falha no host: a tela não mente — o carimbo volta ao que
    // era (não a zero), e o laranja que apagou volta a valer.
    quebrado = true;
    await vi.advanceTimersByTimeAsync(1000);
    gates.useRequestGatesStore.getState().markSeen(SA);
    await vi.advanceTimersByTimeAsync(0);
    expect(vistas()).toBe(2);
    expect(gates.useRequestGatesStore.getState().seenBySession[SA]).toBe(
      primeiro,
    );
    // No foco seguinte a visita é tentada de novo — e o host aceita.
    quebrado = false;
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(vistas()).toBe(3);
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(vistas()).toBe(3);
    expect(gates.useRequestGatesStore.getState().seenBySession[SA]).toBe(
      primeiro,
    );
  });

  it("o App liga a ciência à aba ativa, e o gancho pula o primeiro paint", async () => {
    const app = readFileSync(
      join(import.meta.dirname, "../../../app/App.tsx"),
      "utf8",
    );
    expect(app).toContain("useCienciaDaEntrega(activeId);");
    const gates = readFileSync(
      join(import.meta.dirname, "requestGates.ts"),
      "utf8",
    );
    // O primeiro paint não marca: uma entrega não vista sobrevive a um crash.
    expect(gates).toContain("if (primeira.current) {\n      primeira.current = false;\n      return;\n    }");
    // Só a entrega pendente escreve: clique sem laranja não escreve nada.
    expect(gates).toContain(
      "!entregaPendente(\n        { deliveredAt, seenBySession, gatesBySession },\n        sessao,\n        key,\n        work,\n      )",
    );
  });

  it("a visita só conta com a janela em foco, e marca quando o foco volta (H4)", async () => {
    const gates = readFileSync(
      join(import.meta.dirname, "requestGates.ts"),
      "utf8",
    );
    // Ver é com a janela em foco: sem foco nada é marcado — a entrega da
    // madrugada fica laranja até de manhã.
    expect(gates).toContain("if (!document.hasFocus()) return;");
    // O foco voltando refaz a mesma checagem no estado fresco dos stores,
    // e o carimbo sai então.
    expect(gates).toContain(
      "const agora = useRequestGatesStore.getState();",
    );
    expect(gates).toContain('window.addEventListener("focus", aoVoltar);');
    expect(gates).toContain(
      'return () => window.removeEventListener("focus", aoVoltar);',
    );
  });
});
