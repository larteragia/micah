import { describe, expect, it } from "vitest";
import { onStageRows, stageOpen } from "./stageCard";

describe("stageOpen", () => {
  it("shows the agent's rows by default, working or finished", () => {
    expect(stageOpen(false, false)).toBe(true);
  });

  it("after the first click on the header, only the person decides", () => {
    expect(stageOpen(true, false)).toBe(false);
    expect(stageOpen(true, true)).toBe(true);
  });
});

describe("onStageRows", () => {
  it("follows the newest row, that lands on top, only while the person has not scrolled down", () => {
    expect(onStageRows(true, true)).toBe("start");
    expect(onStageRows(false, true)).toBe("stay");
    expect(onStageRows(true, false)).toBe("stay");
  });
});
