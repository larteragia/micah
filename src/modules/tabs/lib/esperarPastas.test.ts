import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import type { Owing } from "./abaAutoresumePlan";
import {
  NAS_WAIT_MS,
  esperarPastas,
  resetEsperarPastasForTests,
} from "./esperarPastas";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const alvo = (leafId: number, cwd: string): Owing => ({
  leafId,
  tabId: leafId * 10,
  key: "k",
  pending: {
    sessionId: "00000000-0000-4000-8000-000000000000",
    inTask: false,
    plainDefault: false,
  },
  cold: true,
  blocks: false,
  cwd,
});

let stat: Mock<(path: string) => Promise<boolean>>;
let enfileirar: Mock<(prontas: Owing[]) => void>;
let log: Mock<(line: string) => void>;

beforeEach(() => {
  resetEsperarPastasForTests();
  stat = vi.fn(async () => false);
  enfileirar = vi.fn();
  log = vi.fn();
});

afterEach(() => {
  resetEsperarPastasForTests();
  vi.useRealTimers();
});

describe("the boot's single folder watcher", () => {
  it("is ONE watcher for the whole boot: a later sweep joins it and a leaf is handed over once", async () => {
    stat.mockImplementation(async () => Date.now() >= 5_000);
    vi.useFakeTimers();
    const primeira = esperarPastas([alvo(1, "/nas")], enfileirar, {
      stat,
      log,
    });
    const segunda = esperarPastas([alvo(1, "/nas")], enfileirar, { stat, log });
    expect(segunda).toBe(primeira);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(enfileirar).toHaveBeenCalledTimes(1);
    expect(enfileirar.mock.calls[0][0]).toHaveLength(1);
    expect(enfileirar.mock.calls[0][0][0].leafId).toBe(1);
  });

  it("shares ONE deadline across every missing folder: one appearing just in time still resumes", async () => {
    stat.mockImplementation(async (path: string) =>
      path === "/nas" ? false : Date.now() >= NAS_WAIT_MS - 10_000,
    );
    vi.useFakeTimers();
    esperarPastas([alvo(1, "/lenta"), alvo(2, "/nas")], enfileirar, {
      stat,
      log,
    });
    await vi.advanceTimersByTimeAsync(NAS_WAIT_MS + 1_000);
    // /lenta made it inside the shared window; /nas drew the one line.
    expect(enfileirar).toHaveBeenCalledTimes(1);
    expect(enfileirar.mock.calls[0][0].map((o: Owing) => o.leafId)).toEqual([1]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0])).toContain("/nas");
  });

  it("gives up on a folder for the whole boot once its deadline ran out", async () => {
    vi.useFakeTimers();
    const vigia = esperarPastas([alvo(1, "/nas")], enfileirar, { stat, log });
    await vi.advanceTimersByTimeAsync(NAS_WAIT_MS + 1_000);
    await vigia;
    const consultas = stat.mock.calls.length;
    await esperarPastas([alvo(1, "/nas")], enfileirar, { stat, log });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(stat.mock.calls.length).toBe(consultas);
    expect(enfileirar).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("a probe that never settles is not asked again: one call per folder for the whole boot", async () => {
    vi.useFakeTimers();
    // The dead mount: the question hangs, the ceiling frees only the waiter.
    stat.mockImplementation(() => new Promise<boolean>(() => {}));
    esperarPastas([alvo(1, "/nas")], enfileirar, { stat, log });
    await vi.advanceTimersByTimeAsync(NAS_WAIT_MS + 1_000);
    // One call for the boot, not one per tick or per ceiling.
    expect(stat).toHaveBeenCalledTimes(1);
    expect(enfileirar).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
  });
});
