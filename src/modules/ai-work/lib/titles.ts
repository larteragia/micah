/**
 * What a tool call is called in the list, and what clicking it opens. Every
 * title is a verb in the user's language followed by the thing it acted on.
 */

import { redactSensitive } from "@/modules/ai/lib/redact";

/** A secret passed as a URL parameter, which the generic patterns miss. */
const URL_SECRET =
  /([?&](?:access_?token|api_?key|apikey|key|password|passwd|secret|sig|signature|token)=)[^&\s"'<>]+/gi;

/** A private key, whole or missing its end; prose that only names it stays. */
const PRIVATE_KEY =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\s\S]{1,20000}?-----END [A-Z0-9 ]*PRIVATE KEY-----|(?:\\n|\r?\n|[A-Za-z0-9+/=]{16,})*)/g;
/** The end of a private key whose start was left out of the read. */
const PRIVATE_KEY_END =
  /^(?:[A-Za-z0-9+/=]+\r?\n)+-----END [A-Z0-9 ]*PRIVATE KEY-----/;
/** A secret in JSON: the quote after the name hides it from the shared masker. */
const JSON_SECRET =
  /((?:api_?key|secret|password|passwd|private_?key|(?:access|auth|refresh)_?token)[\w-]*\\?"\s*:\s*\\?")(?:[^"\\]|\\(?!"))+/gi;

/** Masks what must never reach a title or a detail. */
export function maskSecrets(text: string): string {
  return redactSensitive(
    text
      .replace(PRIVATE_KEY, "<REDACTED:private-key>")
      .replace(PRIVATE_KEY_END, "<REDACTED:private-key>"),
  )
    .replace(URL_SECRET, "$1<REDACTED>")
    .replace(JSON_SECRET, "$1<REDACTED>");
}

export type ClickTarget = {
  path: string;
  /** First edited line, when the result patch tells it. */
  line?: number;
};

export type ToolSummary = {
  title: string;
  file?: ClickTarget;
  /** True for the tools that change a file on disk. */
  edit: boolean;
};

export const TITLE_MAX = 120;

export function truncate(text: string, max = TITLE_MAX): string {
  if (text.length <= max) return text;
  const runes = Array.from(text);
  return runes.length <= max ? text : `${runes.slice(0, max - 1).join("")}…`;
}

/** The app's canonical form: forward slashes, also for Windows paths. */
export function normalizePath(path: string): string {
  return path.trim().replace(/\\/g, "/");
}

export function basename(path: string): string {
  const parts = normalizePath(path).split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : path;
}

export function firstLine(text: string): string {
  // A transcript line can be over a megabyte: stop at the first newline
  // instead of splitting all of it.
  const head =
    text.length > TITLE_MAX * 4 ? text.slice(0, TITLE_MAX * 4) : text;
  const line = head.split("\n").find((l) => l.trim() !== "") ?? "";
  return truncate(line.trim());
}

/**
 * A text as a title: masked whole and only then cut. The other way round, a
 * key the cut leaves with too few characters no longer matches the patterns
 * and its prefix shows.
 */
export function titleText(text: string): string {
  return firstLine(maskSecrets(text));
}

/** A detail's text, masked before it is capped, for the same reason. */
export function detailText(text: string, max: number): string {
  return truncate(maskSecrets(text), max);
}

/** A line that is only a tag: a wrapper, never the request. */
const TAG_ONLY_LINE = /^<[^<>]*>$/;

/**
 * A request as a title: its first line, past the wrapper lines that come in
 * front of it. Measured 20/12 on a real session: a request carrying text the
 * person pasted opens with `<pasted_content id="...">` on a line of its own,
 * and the request is the next line; read as it came, the box and the header
 * said the wrapper was the request.
 */
export function requestTitle(text: string): string {
  // Masked whole before anything is cut, like every title: a key that a cut
  // would leave too short must not show its prefix.
  let rest = maskSecrets(text);
  for (let skipped = 0; ; skipped++) {
    const line = firstLine(rest);
    if (skipped >= 8 || !TAG_ONLY_LINE.test(line)) return line;
    const cut = rest.indexOf("\n");
    if (cut === -1) return "";
    rest = rest.slice(cut + 1);
  }
}

/**
 * A request in running text, for a place of more than one line: every line of
 * it but the wrappers, joined. `input` is masked already; a cut never splits a
 * character.
 */
export function requestSummary(input: string, max: number): string {
  const linhas = input
    .slice(0, max * 20)
    .split("\n")
    .map((linha) => linha.trim())
    .filter((linha) => linha !== "" && !TAG_ONLY_LINE.test(linha));
  return truncate(linhas.join(" ").replace(/\s+/g, " "), max);
}

function str(input: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return "";
}

function filePath(input: Record<string, unknown>): string | undefined {
  const raw = str(input, "file_path", "filePath", "path", "notebook_path");
  return raw === "" ? undefined : normalizePath(raw);
}

/**
 * The tools that run a shell command of the model's: what can leave a task
 * in the background, and what can launch an AI to work on its own.
 */
export const RUN_TOOLS = new Set([
  "Bash",
  "run_command",
  "shell_session_run",
  "shell_bg_spawn",
]);
const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "NotebookEdit"]);
const SEARCH_TOOLS = new Set(["Grep", "fs_grep", "fs_search"]);
const DELEGATE_TOOLS = new Set(["Agent", "Task", "run_subagent"]);

/** What a call acted on, as shown after the verb. */
const shown = (text: string): string => (text ? titleText(text) : "");

export function summarizeTool(
  name: string,
  input: Record<string, unknown>,
): ToolSummary {
  if (name === "Read") {
    const path = filePath(input);
    return {
      title: path ? `Leu ${basename(path)}` : "Leu um arquivo",
      file: path ? { path } : undefined,
      edit: false,
    };
  }
  if (EDIT_TOOLS.has(name)) {
    const path = filePath(input);
    return {
      title: path ? `Editou ${basename(path)}` : "Editou um arquivo",
      file: path ? { path } : undefined,
      edit: true,
    };
  }
  if (name === "Write") {
    const path = filePath(input);
    return {
      title: path ? `Escreveu ${basename(path)}` : "Escreveu um arquivo",
      file: path ? { path } : undefined,
      edit: true,
    };
  }
  if (RUN_TOOLS.has(name)) {
    const what = shown(str(input, "description") || str(input, "command"));
    return {
      title: what ? `Rodou ${what}` : "Rodou um comando",
      edit: false,
    };
  }
  if (name === "Glob") {
    const what = shown(str(input, "pattern"));
    return {
      title: what ? `Buscou ${what}` : "Buscou arquivos",
      edit: false,
    };
  }
  if (SEARCH_TOOLS.has(name)) {
    const what = shown(str(input, "query", "pattern"));
    return {
      title: what ? `Procurou ${what}` : "Procurou",
      edit: false,
    };
  }
  if (name === "LS" || name === "list_directory") {
    const what = filePath(input);
    return {
      title: what ? `Listou ${shown(basename(what))}` : "Listou",
      edit: false,
    };
  }
  if (DELEGATE_TOOLS.has(name)) {
    const what = shown(str(input, "description", "subagent_type"));
    return {
      title: what ? `Delegou ${what}` : "Delegou a um sub-agente",
      edit: false,
    };
  }
  if (name === "WebSearch") {
    const what = shown(str(input, "query"));
    return {
      title: what ? `Pesquisou na web ${what}` : "Pesquisou na web",
      edit: false,
    };
  }
  if (name === "WebFetch") {
    const what = shown(str(input, "url"));
    return {
      title: what ? `Abriu ${what}` : "Abriu uma página",
      edit: false,
    };
  }
  if (name === "ToolSearch") {
    const what = shown(str(input, "query"));
    return {
      title: what ? `Procurou a ferramenta ${what}` : "Procurou ferramentas",
      edit: false,
    };
  }
  if (name === "SendMessage") {
    const what = shown(str(input, "to", "summary"));
    return {
      title: what ? `Mandou mensagem ${what}` : "Mandou mensagem",
      edit: false,
    };
  }
  if (name === "ListAgents") return { title: "Listou os agentes", edit: false };
  if (name === "Monitor") {
    const what = shown(str(input, "description"));
    return {
      title: what ? `Ficou de vigia: ${what}` : "Ficou de vigia",
      edit: false,
    };
  }
  if (name === "ScheduleWakeup") {
    const what = shown(str(input, "reason"));
    return {
      title: what ? `Agendou retorno: ${what}` : "Agendou retorno",
      edit: false,
    };
  }
  if (name === "CronCreate")
    return { title: "Criou tarefa agendada", edit: false };
  if (name === "CronDelete" || name === "CronList") {
    return {
      title:
        name === "CronDelete"
          ? "Apagou tarefa agendada"
          : "Listou tarefas agendadas",
      edit: false,
    };
  }
  if (name === "TaskStop") return { title: "Parou uma tarefa", edit: false };
  if (name === "TodoWrite") {
    const todos = Array.isArray(input.todos) ? input.todos.length : 0;
    return {
      title: todos ? `Planejou ${todos} itens` : "Planejou",
      edit: false,
    };
  }
  const detail = Object.keys(input)
    .map((key) => str(input, key))
    .find((value) => value !== "");
  return {
    title: detail ? `${name} ${titleText(detail)}` : name,
    edit: false,
  };
}

/** How a finished tool result reads in the detail view. */
export function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        const r = item as { text?: unknown; content?: unknown };
        return typeof r?.text === "string" ? r.text : resultText(r?.content);
      })
      .join("\n");
  }
  return "";
}
