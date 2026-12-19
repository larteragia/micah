import { invoke } from "@tauri-apps/api/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { restoreGate } from "./abaGate";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const invokeMock = vi.mocked(invoke);

const KEY = "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e42";

afterEach(() => {
  invokeMock.mockReset();
});

describe("restoreGate (o gate do autoresume)", () => {
  it("sessão viva com claude rodando = live: nunca digita no claude alheio", async () => {
    invokeMock.mockResolvedValue([{ session: true, claude: true }]);
    expect(await restoreGate(KEY)).toEqual({ state: "live" });
  });

  it("sessão viva sem claude = free: o replay cai no prompt do shell", async () => {
    invokeMock.mockResolvedValue([{ session: true, claude: false }]);
    expect(await restoreGate(KEY)).toEqual({ state: "free" });
  });

  it("sessão morta (reboot, tmux sumido) = free: replay no shell novo", async () => {
    invokeMock.mockResolvedValue([{ session: false, claude: false }]);
    expect(await restoreGate(KEY)).toEqual({ state: "free" });
  });

  it("sem tmux (Windows) = free: comportamento de hoje preservado", async () => {
    invokeMock.mockResolvedValue([{ session: false, claude: false, cwd: null }]);
    expect(await restoreGate(KEY)).toEqual({ state: "free" });
  });

  it("erro do backend = free: replay no shell, padrão antigo", async () => {
    invokeMock.mockRejectedValue(new Error("command missing"));
    expect(await restoreGate(KEY)).toEqual({ state: "free" });
  });

  it("resposta lenta demais = unknown: não digita às cegas", async () => {
    invokeMock.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve([]), 10_000)),
    );
    expect(await restoreGate(KEY)).toEqual({ state: "unknown" });
  }, 10_000);
});
