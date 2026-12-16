import { describe, expect, it } from "vitest";
import {
  createLinuxCompositionState,
  linuxCompositionCommit,
  noteNativeCompositionStart,
  resetLinuxComposition,
} from "./linuxComposition";

describe("linuxCompositionCommit", () => {
  it("owns the commit when the engine skipped compositionstart", () => {
    const state = createLinuxCompositionState();
    expect(linuxCompositionCommit(state, "á")).toEqual({
      write: "á",
      clearTextarea: true,
    });
  });

  it("sends each accent of a line exactly once", () => {
    const state = createLinuxCompositionState();
    const line = ["á", "é", "õ"].map(
      (c) => linuxCompositionCommit(state, c).write,
    );
    expect(line).toEqual(["á", "é", "õ"]);
  });

  it("writes nothing for a cancelled composition", () => {
    const state = createLinuxCompositionState();
    expect(linuxCompositionCommit(state, "")).toEqual({
      write: null,
      clearTextarea: true,
    });
    expect(linuxCompositionCommit(state, null)).toEqual({
      write: null,
      clearTextarea: true,
    });
  });

  it("keeps a multi character commit whole", () => {
    const state = createLinuxCompositionState();
    expect(linuxCompositionCommit(state, "你好").write).toBe("你好");
  });

  it("stands down when the engine opened the composition", () => {
    const state = createLinuxCompositionState();
    noteNativeCompositionStart(state);
    expect(linuxCompositionCommit(state, "á")).toEqual({
      write: null,
      clearTextarea: false,
    });
  });

  it("never clears the textarea while xterm is the owner", () => {
    const state = createLinuxCompositionState();
    noteNativeCompositionStart(state);
    expect(linuxCompositionCommit(state, "안").clearTextarea).toBe(false);
  });

  it("does not carry ownership into the next composition", () => {
    const state = createLinuxCompositionState();
    noteNativeCompositionStart(state);
    expect(linuxCompositionCommit(state, "á").write).toBeNull();
    expect(linuxCompositionCommit(state, "ã").write).toBe("ã");
  });

  it("forgets a pending start when the slot changes hands", () => {
    const state = createLinuxCompositionState();
    noteNativeCompositionStart(state);
    resetLinuxComposition(state);
    expect(linuxCompositionCommit(state, "á").write).toBe("á");
  });
});
