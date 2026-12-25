import { describe, expect, it } from "vitest";
import {
  basename,
  maskSecrets,
  firstLine,
  normalizePath,
  requestTitle,
  resultText,
  summarizeTool,
  titleText,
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
  it("masks a private key, whole, cut at the end or cut at the start", () => {
    const linhas = "b3BlbnNzaC1rZXktdjEAAAAA\n".repeat(30);
    const fim = "-----END OPENSSH PRIVATE KEY-----";
    const comeco = "-----BEGIN OPENSSH PRIVATE KEY-----\n";
    const M = "<REDACTED:private-key>";
    expect(maskSecrets(`a\n${comeco}${linhas}${fim}\nb`)).toBe(`a\n${M}\nb`);
    expect(maskSecrets(`a\n${comeco}${linhas}`)).toBe(`a\n${M}`);
    expect(maskSecrets(`${linhas}${fim}\nb`)).toBe(`${M}\nb`);
    const prosa = "procure por -----BEGIN PRIVATE KEY----- no arquivo e siga";
    expect(maskSecrets(prosa)).toBe(`procure por ${M} no arquivo e siga`);
  });
  it("masks a secret written as JSON, plain or escaped", () => {
    expect(maskSecrets('{"password": "abc def", "user": "eu"}')).toBe(
      '{"password": "<REDACTED>", "user": "eu"}',
    );
    expect(maskSecrets('{\\"accessToken\\":\\"abc\\",\\"n\\":1}')).toBe(
      '{\\"accessToken\\":\\"<REDACTED>\\",\\"n\\":1}',
    );
    expect(maskSecrets('{"max_tokens": 5, "nome": "x"}')).toBe(
      '{"max_tokens": 5, "nome": "x"}',
    );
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

describe("requestTitle", () => {
  it("a request is titled by its first line, as titleText would", () => {
    expect(requestTitle("conserta a aba\ne mais")).toBe("conserta a aba");
    expect(requestTitle("  \n\nconserta a aba")).toBe("conserta a aba");
    expect(requestTitle("x".repeat(300))).toHaveLength(120);
    expect(requestTitle("")).toBe("");
  });

  it("the wrapper of pasted text is skipped: the request is the line after it", () => {
    // Measured 20/12 on a real session: read as it came, the box and the
    // header said the wrapper was the request.
    const text =
      '<pasted_content id="9a">\nMensagem de outra aba: combina a instalação.\n</pasted_content>';
    expect(titleText(text)).toBe('<pasted_content id="9a">');
    expect(requestTitle(text)).toBe(
      "Mensagem de outra aba: combina a instalação.",
    );
  });

  it("a wrapper that is not alone on its line is text, and wrappers are skipped only a few times", () => {
    expect(requestTitle("<b>negrito</b> na linha")).toBe(
      "<b>negrito</b> na linha",
    );
    expect(requestTitle("<x>\n<y>\npedido")).toBe("pedido");
    const many = `${"<x>\n".repeat(20)}pedido`;
    expect(requestTitle(many)).toBe("<x>");
    // Only a wrapper: there is no request to title.
    expect(requestTitle('<pasted_content id="9a">')).toBe("");
  });

  it("a key is masked whole before anything is cut, as in every title", () => {
    const key = `sk-ant-${"k".repeat(40)}`;
    const lead = "x ".repeat(55);
    expect(requestTitle(`${lead}${key}${"y".repeat(143)}`)).not.toContain(
      "sk-ant-",
    );
    expect(
      requestTitle(`<pasted_content id="9a">\n${lead}${key}${"q".repeat(200)}`),
    ).toContain("<REDACTED");
  });
});
