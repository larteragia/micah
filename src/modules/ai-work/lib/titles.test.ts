import { describe, expect, it } from "vitest";
import {
  basename,
  maskSecrets,
  firstLine,
  normalizePath,
  resultText,
  summarizeTool,
  truncate,
} from "./titles";

describe("summarizeTool", () => {
  it("file tools name the file and offer it as the click target", () => {
    expect(summarizeTool("Read", { file_path: "/repo/src/a.ts" })).toEqual({
      title: "Leu a.ts",
      file: { path: "/repo/src/a.ts" },
      edit: false,
    });
    expect(summarizeTool("Edit", { file_path: "C:\\repo\\a.ts" })).toEqual({
      title: "Editou a.ts",
      file: { path: "C:/repo/a.ts" },
      edit: true,
    });
    expect(
      summarizeTool("Write", { file_path: "/repo/b.md", content: "x" }),
    ).toEqual({
      title: "Escreveu b.md",
      file: { path: "/repo/b.md" },
      edit: true,
    });
  });

  it("a command is described by its description, else by its first line", () => {
    expect(
      summarizeTool("Bash", { command: "ls\npwd", description: "lista" }).title,
    ).toBe("Rodou lista");
    expect(summarizeTool("Bash", { command: "\n  git status\n" }).title).toBe(
      "Rodou git status",
    );
    expect(summarizeTool("run_command", {}).title).toBe("Rodou um comando");
  });

  it("search, delegation, web and plan tools read as verbs", () => {
    expect(summarizeTool("Grep", { pattern: "foo" }).title).toBe(
      "Procurou foo",
    );
    expect(summarizeTool("Glob", { pattern: "**/*.ts" }).title).toBe(
      "Buscou **/*.ts",
    );
    expect(
      summarizeTool("Agent", { description: "Revisa o plano" }).title,
    ).toBe("Delegou Revisa o plano");
    expect(summarizeTool("Agent", {}).title).toBe("Delegou a um sub-agente");
    expect(summarizeTool("WebSearch", { query: "tauri" }).title).toBe(
      "Pesquisou na web tauri",
    );
    expect(summarizeTool("WebFetch", { url: "https://x.y" }).title).toBe(
      "Abriu https://x.y",
    );
    expect(summarizeTool("TodoWrite", { todos: [{}, {}, {}] }).title).toBe(
      "Planejou 3 itens",
    );
  });

  it("an unknown tool keeps its name and the first text of its input", () => {
    expect(
      summarizeTool("mcp__oracle-rag__oracle_add", { text: "um fato" }).title,
    ).toBe("mcp__oracle-rag__oracle_add um fato");
    expect(
      summarizeTool("ToolSearch", { query: "select:Read", other: "x" }).title,
    ).toBe("Procurou a ferramenta select:Read");
    expect(summarizeTool("ToolSearch", {}).title).toBe("Procurou ferramentas");
    expect(summarizeTool("SendMessage", { to: "auditor" }).title).toBe(
      "Mandou mensagem auditor",
    );
    expect(summarizeTool("ListAgents", {}).title).toBe("Listou os agentes");
    expect(summarizeTool("Monitor", { description: "log" }).title).toBe(
      "Ficou de vigia: log",
    );
    expect(summarizeTool("ScheduleWakeup", { reason: "ci" }).title).toBe(
      "Agendou retorno: ci",
    );
    expect(summarizeTool("CronCreate", {}).title).toBe("Criou tarefa agendada");
    expect(summarizeTool("SemNada", {})).toEqual({
      title: "SemNada",
      edit: false,
    });
  });

  it("titles are capped", () => {
    const long = "x".repeat(400);
    expect(summarizeTool("Bash", { command: long }).title).toBe(
      `Rodou ${"x".repeat(119)}…`,
    );
    expect(truncate(long).length).toBe(120);
  });
});

describe("maskSecrets", () => {
  it("masks a secret passed as a URL parameter and leaves the rest of the URL", () => {
    expect(maskSecrets("https://a.co/x?token=abc&b=1")).toBe(
      "https://a.co/x?token=<REDACTED>&b=1",
    );
    expect(maskSecrets("https://a.co/x?API_KEY=abc")).toBe(
      "https://a.co/x?API_KEY=<REDACTED>",
    );
    expect(maskSecrets("https://a.co/x?q=token")).toBe(
      "https://a.co/x?q=token",
    );
  });
  it("keeps what the shared masker already does", () => {
    expect(maskSecrets("sk-ant-abcdefghijklmnopqrstuvwxyz0123")).toContain(
      "<REDACTED",
    );
    expect(maskSecrets("ola mundo")).toBe("ola mundo");
  });
});

describe("helpers", () => {
  it("normalizePath, basename, firstLine", () => {
    expect(normalizePath(" C:\\a\\b\\c.ts ")).toBe("C:/a/b/c.ts");
    expect(basename("/a/b/c.ts")).toBe("c.ts");
    expect(basename("c.ts")).toBe("c.ts");
    expect(firstLine("\n\n  ola \n mundo")).toBe("ola");
    expect(truncate("abcdef", 4)).toBe("abc…");
    expect(truncate("abc", 3)).toBe("abc");
  });
  it("resultText joins string and array results", () => {
    expect(resultText("ok")).toBe("ok");
    expect(resultText([{ type: "text", text: "a" }, { content: "b" }])).toBe(
      "a\nb",
    );
    expect(resultText(42)).toBe("");
  });
});
