import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The store of the waits (card 5 etapa 3): the file of the plugin read once
 * a round, the map replaced wholesale, and a failed read is no news.
 */
const host = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: host.invoke }));

const SA = "0a1b2c3d-1a2b-4c3d-8e4f-001122334455";
const SB = "11223344-5566-4777-8899-aabbccddeeff";

const load = async () => {
  vi.resetModules();
  return await import("./atencao");
};

/** The rounds the store scheduled, run by hand — the timer stays put, as in
 * the browser, where it fires on and on. */
const timers: Array<() => void> = [];
const umaRodada = (): void => {
  for (const fn of timers) fn();
};

beforeEach(() => {
  timers.splice(0);
  host.invoke.mockReset().mockResolvedValue({ sessoes: {} });
  // Node não tem window; o store fala com o do navegador só para o timer.
  vi.stubGlobal("window", {
    setInterval: (fn: () => void) => {
      timers.push(fn);
      return timers.length;
    },
    clearInterval: () => {},
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useAtencaoStore", () => {
  it("a rodada lê o arquivo e troca o mapa inteiro", async () => {
    const { useAtencaoStore, initAtencao } = await load();
    host.invoke.mockResolvedValue({
      sessoes: {
        [SA]: { permissao: 10, pergunta: 20 },
        [SB]: { pergunta: 30 },
      },
    });
    initAtencao();
    await vi.waitFor(() =>
      expect(useAtencaoStore.getState().porSessao).toEqual({
        [SA]: { permissao: 10, pergunta: 20 },
        [SB]: { pergunta: 30 },
      }),
    );
    // REESCRITO etapa 4: a rodada pede desde o carimbo das mudanças.
    expect(host.invoke).toHaveBeenCalledWith("painel_atencao_load", {
      mudancasDesde: undefined,
    });
    // A leitura seguinte, com menos sessões, substitui — o arquivo é a
    // verdade inteira da rodada.
    host.invoke.mockResolvedValue({ sessoes: { [SB]: { pergunta: 31 } } });
    umaRodada();
    await vi.waitFor(() =>
      expect(useAtencaoStore.getState().porSessao).toEqual({
        [SB]: { pergunta: 31 },
      }),
    );
  });

  it("sessões estranhas e campos estranhos não passam", async () => {
    const { useAtencaoStore, initAtencao } = await load();
    host.invoke.mockResolvedValue({
      sessoes: { "../x": { permissao: 1 } },
    });
    initAtencao();
    await vi.waitFor(() =>
      expect(useAtencaoStore.getState().porSessao).toEqual({}),
    );
  });

  it("leitura que falha não apaga nem avisa: a próxima rodada pergunta de novo", async () => {
    const { useAtencaoStore, initAtencao } = await load();
    host.invoke
      .mockResolvedValueOnce({ sessoes: { [SA]: { permissao: 7 } } })
      .mockRejectedValueOnce(new Error("host fora"))
      .mockResolvedValueOnce({ sessoes: { [SA]: { pergunta: 8 } } });
    initAtencao();
    await vi.waitFor(() =>
      expect(useAtencaoStore.getState().porSessao[SA]?.permissao).toBe(7),
    );
    umaRodada();
    // A rodada seguinte pergunta de novo e traz o estado do arquivo.
    umaRodada();
    await vi.waitFor(() =>
      expect(useAtencaoStore.getState().porSessao[SA]).toEqual({
        pergunta: 8,
      }),
    );
  });

  it("começa uma vez só", async () => {
    const { initAtencao } = await load();
    initAtencao();
    const calls = host.invoke.mock.calls.length;
    initAtencao();
    initAtencao();
    expect(host.invoke.mock.calls.length).toBe(calls);
  });

  it("etapa 4: guarda as mudanças e o carimbo, e a rodada seguinte pede desde ele", async () => {
    const { useAtencaoStore, initAtencao } = await load();
    const mud = {
      v: 1,
      sessoes: { [SA]: { janelas: [{ id: "t1", pasta: "/r", de: 1, ate: 2 }] } },
    };
    host.invoke.mockResolvedValue({ sessoes: {}, mudancas: mud, mudancasCarimbo: "c1" });
    initAtencao();
    await vi.waitFor(() =>
      expect(useAtencaoStore.getState().mudancas).toEqual(mud),
    );
    expect(useAtencaoStore.getState().mudancasCarimbo).toBe("c1");
    expect(host.invoke).toHaveBeenCalledWith("painel_atencao_load", {
      mudancasDesde: undefined,
    });
    umaRodada();
    await vi.waitFor(() =>
      expect(host.invoke).toHaveBeenLastCalledWith("painel_atencao_load", {
        mudancasDesde: "c1",
      }),
    );
  });

  it("etapa 4: mudanças ausentes dizem 'nada mudou': fica com o que tem, na mesma referência", async () => {
    const { useAtencaoStore, initAtencao } = await load();
    const mud = { v: 1, sessoes: {} };
    host.invoke.mockResolvedValue({ sessoes: {}, mudancas: mud, mudancasCarimbo: "c1" });
    initAtencao();
    await vi.waitFor(() =>
      expect(useAtencaoStore.getState().mudancas).toBe(mud),
    );
    host.invoke.mockResolvedValue({ sessoes: {} });
    umaRodada();
    await vi.waitFor(() => expect(host.invoke).toHaveBeenCalledTimes(2));
    expect(useAtencaoStore.getState().mudancas).toBe(mud);
    expect(useAtencaoStore.getState().mudancasCarimbo).toBe("c1");
  });

  it("etapa 4: carimbo igual é a mesma leitura: a referência fica; carimbo novo troca", async () => {
    const { useAtencaoStore, initAtencao } = await load();
    const mud = { v: 1, sessoes: {} };
    host.invoke.mockResolvedValue({ sessoes: {}, mudancas: mud, mudancasCarimbo: "c1" });
    initAtencao();
    await vi.waitFor(() =>
      expect(useAtencaoStore.getState().mudancas).toBe(mud),
    );
    host.invoke.mockResolvedValue({ sessoes: {}, mudancas: mud, mudancasCarimbo: "c1" });
    umaRodada();
    await vi.waitFor(() => expect(host.invoke).toHaveBeenCalledTimes(2));
    expect(useAtencaoStore.getState().mudancas).toBe(mud);
    const nova = { v: 1, sessoes: { [SA]: { janelas: [] } } };
    host.invoke.mockResolvedValue({ sessoes: {}, mudancas: nova, mudancasCarimbo: "c2" });
    umaRodada();
    await vi.waitFor(() =>
      expect(useAtencaoStore.getState().mudancas).toBe(nova),
    );
    expect(useAtencaoStore.getState().mudancasCarimbo).toBe("c2");
  });

  it("etapa 4: mudanças de v estranho ou sem sessões não entram; a resposta velha sem os campos vale", async () => {
    const { useAtencaoStore, initAtencao } = await load();
    host.invoke.mockResolvedValue({ sessoes: {}, mudancas: { v: 2, sessoes: {} }, mudancasCarimbo: "c9" });
    initAtencao();
    await vi.waitFor(() =>
      expect(useAtencaoStore.getState().mudancas).toBeNull(),
    );
    expect(useAtencaoStore.getState().mudancasCarimbo).toBeNull();
    // A resposta velha (só sessoes) continua valendo: nenhuma mudança é dita.
    host.invoke.mockResolvedValue({ sessoes: { [SA]: { permissao: 3 } } });
    umaRodada();
    await vi.waitFor(() =>
      expect(useAtencaoStore.getState().porSessao[SA]).toEqual({ permissao: 3 }),
    );
    expect(useAtencaoStore.getState().mudancas).toBeNull();
  });

  it("a leitura igual não troca a referência (AX6, H14)", async () => {
    const { useAtencaoStore, initAtencao } = await load();
    host.invoke.mockResolvedValue({
      sessoes: { [SA]: { permissao: 10 } },
    });
    initAtencao();
    await vi.waitFor(() =>
      expect(useAtencaoStore.getState().porSessao[SA]).toEqual({
        permissao: 10,
      }),
    );
    const mesma = useAtencaoStore.getState().porSessao;
    const mesmaEntrada = useAtencaoStore.getState().porSessao[SA];
    // A rodada seguinte lê o mesmo: nada mudou, nenhuma aba refaz o semáforo.
    umaRodada();
    await vi.waitFor(() => expect(host.invoke).toHaveBeenCalledTimes(2));
    expect(useAtencaoStore.getState().porSessao).toBe(mesma);
    expect(useAtencaoStore.getState().porSessao[SA]).toBe(mesmaEntrada);
    // Uma espera nova é leitura nova: a referência sai, o carimbo entra.
    host.invoke.mockResolvedValue({
      sessoes: { [SA]: { permissao: 11 } },
    });
    umaRodada();
    await vi.waitFor(() =>
      expect(useAtencaoStore.getState().porSessao[SA]).toEqual({
        permissao: 11,
      }),
    );
    expect(useAtencaoStore.getState().porSessao).not.toBe(mesma);
  });

  it("emenda L4: a resposta da rodada mais velha, resolvendo por último, é descartada", async () => {
    const { useAtencaoStore, initAtencao } = await load();
    const nova = {
      v: 1,
      sessoes: { [SA]: { janelas: [{ id: "t9", pasta: "/r", de: 1, ate: 2 }] } },
    };
    const velha = {
      v: 1,
      sessoes: { [SA]: { janelas: [{ id: "t0", pasta: "/r", de: 1, ate: 2 }] } },
    };
    let solta: (v: unknown) => void = () => {};
    // A primeira rodada fica presa no invoke (invoke de mais de 5 s, o caso
    // do achado); a segunda responde e aplica por cima.
    host.invoke.mockImplementationOnce(
      () => new Promise((ok) => (solta = ok)),
    );
    initAtencao();
    host.invoke.mockResolvedValue({
      sessoes: { [SA]: { permissao: 2 } },
      mudancas: nova,
      mudancasCarimbo: "novo",
    });
    umaRodada();
    await vi.waitFor(() => {
      expect(useAtencaoStore.getState().mudancas).toBe(nova);
      expect(useAtencaoStore.getState().mudancasCarimbo).toBe("novo");
      expect(useAtencaoStore.getState().porSessao[SA]?.permissao).toBe(2);
    });
    // A primeira resolve por último, com leitura mais velha: nada dela
    // entra — nem as esperas, nem o carimbo velho por cima do novo.
    solta({
      sessoes: { [SA]: { permissao: 1 } },
      mudancas: velha,
      mudancasCarimbo: "velho",
    });
    // O microtask da rodada velha roda antes de o relógio voltar a andar.
    await new Promise((ok) => setTimeout(ok, 0));
    expect(useAtencaoStore.getState().mudancas).toBe(nova);
    expect(useAtencaoStore.getState().mudancasCarimbo).toBe("novo");
    expect(useAtencaoStore.getState().porSessao[SA]?.permissao).toBe(2);
  });
});
