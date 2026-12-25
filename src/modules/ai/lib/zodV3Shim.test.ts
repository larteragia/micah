import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ZodFirstPartyTypeKind as real } from "../../../../node_modules/zod/v3";
import { ZodFirstPartyTypeKind } from "./zodV3Shim";

describe("the stand-in for zod/v3", () => {
  it("has the names of the real enum", () => {
    expect(ZodFirstPartyTypeKind).toEqual({ ...real });
  });

  it("is all the AI SDK takes from zod/v3", () => {
    const sdk = realpathSync("node_modules/@ai-sdk/anthropic");
    const fonte = readFileSync(
      path.resolve(sdk, "../provider-utils/dist/index.mjs"),
      "utf8",
    );
    const trazidos = [
      ...fonte.matchAll(/import\s*\{([^}]*)\}\s*from "zod\/v3"/g),
    ].flatMap((m) => m[1].split(",").map((n) => n.trim().split(/\s+as\s+/)[0]));
    expect(trazidos.length).toBeGreaterThan(0);
    expect(new Set(trazidos)).toEqual(new Set(["ZodFirstPartyTypeKind"]));
    expect(fonte.match(/from "zod\/v3"/g)).toHaveLength(trazidos.length);
  });
});
