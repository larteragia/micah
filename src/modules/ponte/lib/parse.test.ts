import { describe, expect, it } from "vitest";
import { isSafeRemoteCwd, mapRemoteCwd, parseBridgeInput } from "./parse";

describe("parseBridgeInput", () => {
  const names = ["laptop", "server"];

  it("matches a configured side and takes the rest as the message", () => {
    expect(parseBridgeInput("@laptop rode os testes", names)).toEqual({
      side: "laptop",
      message: "rode os testes",
    });
  });

  it("is case-insensitive on the side name and returns the canonical form", () => {
    expect(parseBridgeInput("@LAPTOP oi", names)).toEqual({
      side: "laptop",
      message: "oi",
    });
  });

  it("keeps a multiline message intact", () => {
    expect(parseBridgeInput("@server linha um\nlinha dois", names)).toEqual({
      side: "server",
      message: "linha um\nlinha dois",
    });
  });

  it("returns an empty message when the address has nothing to send", () => {
    expect(parseBridgeInput("@laptop", names)).toEqual({
      side: "laptop",
      message: "",
    });
    expect(parseBridgeInput("@laptop   ", names)).toEqual({
      side: "laptop",
      message: "",
    });
  });

  it("returns null for an unknown side so the shell gets the line", () => {
    expect(parseBridgeInput("@servidor oi", names)).toBeNull();
  });

  it("returns null for ordinary shell lines", () => {
    expect(parseBridgeInput("ls -la", names)).toBeNull();
    expect(parseBridgeInput("echo @laptop", names)).toBeNull();
    expect(parseBridgeInput("", names)).toBeNull();
  });

  it("returns null when no side is configured", () => {
    expect(parseBridgeInput("@laptop oi", [])).toBeNull();
  });
});

describe("mapRemoteCwd", () => {
  const rules = [
    { from: "/home/usuario/ProjetoA", to: "C:/Users/Usuario/ProjetoA" },
  ];

  it("maps an exact project directory across machines", () => {
    expect(mapRemoteCwd("/home/usuario/ProjetoA", rules)).toEqual({
      path: "C:/Users/Usuario/ProjetoA",
    });
  });

  it("maps a subdirectory keeping the tail", () => {
    expect(mapRemoteCwd("/home/usuario/ProjetoA/app/src", rules)).toEqual({
      path: "C:/Users/Usuario/ProjetoA/app/src",
    });
  });

  it("falls back to the remote home when no rule matches", () => {
    expect(mapRemoteCwd("/home/usuario/outro", rules)).toEqual({ path: null });
    expect(mapRemoteCwd(null, rules)).toEqual({ path: null });
  });

  it("ignores rules with an empty half", () => {
    expect(mapRemoteCwd("/x", [{ from: "/x", to: "" }])).toEqual({
      path: null,
    });
  });
});

describe("isSafeRemoteCwd", () => {
  it("accepts plain paths on both platforms", () => {
    expect(isSafeRemoteCwd("/home/usuario/ProjetoA")).toBe(true);
    expect(isSafeRemoteCwd("C:/Users/Usuario/ProjetoA")).toBe(true);
  });

  it("rejects quoting and shell metacharacters", () => {
    expect(isSafeRemoteCwd("/home/a'b")).toBe(false);
    expect(isSafeRemoteCwd('/home/a"b')).toBe(false);
    expect(isSafeRemoteCwd("/home/a;b")).toBe(false);
    expect(isSafeRemoteCwd("/home/a&b")).toBe(false);
    expect(isSafeRemoteCwd("/home/a|b")).toBe(false);
    expect(isSafeRemoteCwd("/home/a`b")).toBe(false);
    expect(isSafeRemoteCwd("/home/a$b")).toBe(false);
    expect(isSafeRemoteCwd("/home/a\nb")).toBe(false);
    expect(isSafeRemoteCwd("")).toBe(false);
  });
});
