import { beforeEach, describe, expect, it, vi } from "vitest";

const getVersion = vi.fn();
vi.mock("@tauri-apps/api/app", () => ({
  getVersion: (...args: unknown[]) => getVersion(...args),
}));

async function fresh(): Promise<typeof import("./appVersion")> {
  vi.resetModules();
  return import("./appVersion");
}

beforeEach(() => {
  getVersion.mockReset();
});

describe("app version for the AI at Work chip", () => {
  it("reads the version the tauri API reports", async () => {
    const mod = await fresh();
    getVersion.mockResolvedValue("0.8.20");
    await expect(mod.loadAppVersion()).resolves.toBe("0.8.20");
    expect(getVersion).toHaveBeenCalledTimes(1);
  });

  it("reads once and caches for every later reader", async () => {
    const mod = await fresh();
    getVersion.mockResolvedValue("0.8.20");
    await mod.loadAppVersion();
    await mod.loadAppVersion();
    await mod.loadAppVersion();
    expect(getVersion).toHaveBeenCalledTimes(1);
  });

  it("falls back to empty when the tauri API is absent", async () => {
    const mod = await fresh();
    getVersion.mockRejectedValue(new Error("no tauri in plain browser"));
    await expect(mod.loadAppVersion()).resolves.toBe("");
  });
});
