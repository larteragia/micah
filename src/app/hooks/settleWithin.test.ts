import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settleWithin } from "./settleWithin";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("settleWithin", () => {
  it("waits for work that ends in time and leaves no timer behind", async () => {
    let finish = () => {};
    const work = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const seen = vi.fn();
    const end = settleWithin(work, 3000).then(seen);
    await vi.advanceTimersByTimeAsync(2900);
    expect(seen).not.toHaveBeenCalled();
    finish();
    await end;
    expect(seen).toHaveBeenCalledWith("done");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports a failure without rejecting", async () => {
    await expect(
      settleWithin(Promise.reject(new Error("disk full")), 3000),
    ).resolves.toBe("failed");
  });

  it("gives up on work that never ends", async () => {
    const end = settleWithin(new Promise(() => {}), 3000);
    await vi.advanceTimersByTimeAsync(3000);
    await expect(end).resolves.toBe("late");
  });
});
