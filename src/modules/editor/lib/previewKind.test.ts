import { describe, expect, it } from "vitest";
import { previewKind } from "./previewKind";

describe("previewKind", () => {
  it("names the media the WebView can actually render", () => {
    expect(previewKind("C:/x/shot.PNG")).toBe("image");
    expect(previewKind("/x/anim.avif")).toBe("image");
    expect(previewKind("/x/clip.mkv")).toBe("video");
    expect(previewKind("/x/take.opus")).toBe("audio");
    expect(previewKind("/x/manual.pdf")).toBe("pdf");
    expect(previewKind("/x/Inter.woff2")).toBe("font");
  });

  it("falls to hex instead of refusing — no file is unsupported", () => {
    expect(previewKind("/x/firmware.bin")).toBe("hex");
    expect(previewKind("/x/a.out")).toBe("hex");
    expect(previewKind("/x/no-extension")).toBe("hex");
    expect(previewKind("/x/.gitignore")).toBe("hex");
    expect(previewKind("/x/archive.tar.zst")).toBe("hex");
  });
});
