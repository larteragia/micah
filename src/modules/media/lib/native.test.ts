import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { novaEdicao } from "./edicao";
import { mediaNative } from "./native";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const invokeMock = vi.mocked(invoke);
const edicao = novaEdicao("video", "Filme");

beforeEach(() => {
  invokeMock.mockReset();
});

describe("mediaNative", () => {
  it("creates by relative path and returns the folder the disk gave", async () => {
    const value = { path: "c/filme-2", absolute: "/m/c/filme-2", edicao };
    invokeMock.mockResolvedValue(value);
    expect(await mediaNative.create("c/filme", edicao)).toEqual({
      ok: true,
      value,
    });
    expect(invokeMock).toHaveBeenCalledWith("media_project_create", {
      path: "c/filme",
      edicao,
    });
  });

  it("hands over the typed error from Rust", async () => {
    const error = { kind: "stale-revision", current: 4 };
    invokeMock.mockRejectedValue(error);
    expect(await mediaNative.save("c/filme", edicao)).toEqual({
      ok: false,
      error,
    });
  });

  it("wraps an error that is not typed", async () => {
    invokeMock.mockRejectedValue("command not found");
    expect(await mediaNative.root()).toEqual({
      ok: false,
      error: { kind: "io", detail: "command not found" },
    });
  });

  it("reports a document this version cannot read as corrupt", async () => {
    invokeMock.mockResolvedValue({
      path: "c/filme",
      absolute: "/m/c/filme",
      edicao: { ...edicao, formato: 2 },
    });
    expect(await mediaNative.load("c/filme")).toEqual({
      ok: false,
      error: { kind: "corrupt", detail: "formato 2" },
    });
  });
});
