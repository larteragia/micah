import { describe, expect, it, vi } from "vitest";
import type { PonteSide } from "@/modules/settings/store";
import { createIntercept } from "./intercept";
import { hasFlight } from "./flight";

const side: PonteSide = {
  name: "laptop",
  host: "100.64.0.10",
  user: "Usuario",
  port: "2222",
  cmd: "micah flash -p --output-format json",
  timeoutMs: 120000,
  cwdMap: [],
};

function makeDeps(notice: (l: string[]) => void, send = vi.fn(), leafId = 3) {
  return {
    leafId,
    cwd: null,
    sides: [side],
    notice: (lines: string[] | string) =>
      notice(Array.isArray(lines) ? lines : [lines]),
    send,
  };
}

describe("createIntercept", () => {
  it("handles a bridge line and never calls the shell writer", () => {
    const notice = vi.fn();
    const intercept = createIntercept(makeDeps(notice));
    expect(intercept("@laptop rode os testes")).toBe(true);
    expect(notice).toHaveBeenCalled();
  });

  it("warns and consumes an address with no message", () => {
    const notice = vi.fn();
    const intercept = createIntercept(makeDeps(notice));
    expect(intercept("@laptop")).toBe(true);
    expect(notice).toHaveBeenCalledTimes(1);
    expect(hasFlight(3)).toBe(false);
  });

  it("refuses a second flight in the same leaf and consumes the line", async () => {
    let resolveSend: (r: unknown) => void = () => {};
    const send = vi
      .fn()
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveSend = resolve as (r: unknown) => void;
          }),
      );
    const notice = vi.fn();
    const intercept = createIntercept(makeDeps(notice, send));
    expect(intercept("@laptop um")).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(intercept("@laptop dois")).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(notice).toHaveBeenNthCalledWith(
      2,
      expect.arrayContaining([
        expect.stringContaining("ja esta em andamento"),
      ]),
    );
    resolveSend({ result: "ok", sessionId: null, isError: false });
    await Promise.resolve();
    expect(hasFlight(3)).toBe(false);
  });

  it("parallel leaves fly independently", async () => {
    const notice = vi.fn();
    const send = vi
      .fn()
      .mockResolvedValue({ result: "ok", sessionId: null, isError: false });
    const a = createIntercept(makeDeps(notice, send, 3));
    const b = createIntercept(makeDeps(notice, send, 4));
    expect(a("@laptop x")).toBe(true);
    expect(b("@laptop y")).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
    await Promise.resolve();
    expect(hasFlight(3)).toBe(false);
    expect(hasFlight(4)).toBe(false);
  });

  it("line with unknown side falls through to the shell", () => {
    const notice = vi.fn();
    const intercept = createIntercept(makeDeps(notice));
    expect(intercept("@servidor oi")).toBe(false);
    expect(notice).not.toHaveBeenCalled();
  });

  it("empty config leaves every line to the shell", () => {
    const notice = vi.fn();
    const deps = makeDeps(notice);
    const empty = { ...deps, sides: [] };
    const intercept = createIntercept(empty);
    expect(intercept("@laptop oi")).toBe(false);
  });

  it("send failure shows the error with the far-side hint", async () => {
    const notice = vi.fn();
    const send = vi
      .fn()
      .mockRejectedValue(new Error("tempo esgotado (120s)"));
    const intercept = createIntercept(makeDeps(notice, send));
    intercept("@laptop x");
    await new Promise((r) => setTimeout(r, 0));
    expect(notice).toHaveBeenNthCalledWith(
      2,
      expect.arrayContaining([
        expect.stringContaining("tempo esgotado"),
        expect.stringContaining("AI at Work"),
      ]),
    );
    expect(hasFlight(3)).toBe(false);
  });
});
