import { describe, expect, it } from "vitest";
import { endFlight, hasFlight, startFlight } from "./flight";

describe("flight", () => {
  it("starts once and refuses the second", () => {
    expect(startFlight(7)).toBe(true);
    expect(hasFlight(7)).toBe(true);
    expect(startFlight(7)).toBe(false);
    endFlight(7);
    expect(hasFlight(7)).toBe(false);
  });

  it("keeps parallel leaves independent", () => {
    expect(startFlight(1)).toBe(true);
    expect(startFlight(2)).toBe(true);
    expect(hasFlight(1) && hasFlight(2)).toBe(true);
    endFlight(1);
    expect(hasFlight(1)).toBe(false);
    expect(hasFlight(2)).toBe(true);
    endFlight(2);
  });
});
