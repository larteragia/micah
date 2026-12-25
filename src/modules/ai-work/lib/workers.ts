/**
 * The session's work in the background, as plain decisions: what is a
 * worker, which call is whose, and what each is doing now.
 *
 * Owner, 20/12 07:2x, over the installed 0.8.32 with an executor really
 * working: "o Sendo feito agora não aparece mais os agentes em execução e o
 * que eles estão fazendo e seus nomes aleatórios". Measured on the real
 * session (Feito 247, box 0): the call that launched the executor read done
 * at its placeholder, and the executor's own session was never read. Two
 * kinds of work were out of the box:
 *
 * - a command the harness moved to the background (`backgroundTaskId`),
 *   which the session's own transcript knows;
 * - an AI session a tool of the session launched (`claude -p`), which only
 *   the live system knows: every process a tool spawns carries the session
 *   it came from in its environment (`CLAUDE_CODE_SESSION_ID`), and the
 *   harness registers the session each live CLI drives.
 */
import type { ItemStatus, WorkItem } from "./fold";
import { maskSecrets, requestTitle, truncate } from "./titles";

/** What the live system says of an AI session a tool launched (Rust `claude_executors`). */
export type ExecutorInfo = {
  pid: number;
  /** When the process started, in epoch milliseconds. */
  started_ms: number;
  /** The session it drives, when the harness says which. */
  session: string | null;
  config_dir: string | null;
  cwd: string | null;
  /** The session whose tool launched it. */
  launcher: string | null;
  headless: boolean;
};

/** The end of a background task's output file (Rust `claude_task_output`). */
export type TaskOutput = {
  tail: string;
  mtime_ms: number | null;
  /** The file is longer than what was read of it. */
  clipped?: boolean;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A session id as the harness writes it; anything else is not one. */
export const isUuid = (id: unknown): id is string =>
  typeof id === "string" && UUID.test(id);

/**
 * The Claude Code CLI named in a command: the program, a path to it, or a
 * wrapper named after it (measured: `~/.claude-micah-wrapper.sh`, a dot-file
 * whose name opens with the CLI's). A directory or a file that merely carries
 * the name is not one (`~/.claude-micah/x`, `CLAUDE.md`, `claude.md`).
 */
const CLI_NAMED =
  /(?:^|[\s"'`=&|;()/])(?:[^\s"'`=&|;()/]*\/\.?)?claude(?:-[\w.-]*)?(?=[\s"'`)&|;()]|$)/g;
/** The CLI run through node. */
const CLI_JS = /claude-code\/cli\.m?js(?=[\s"'`)&|;()]|$)/;
/** Called to answer and exit: no session ever comes out of it. */
const CLI_BRIEF =
  /^\s*(?:-v|--version|-h|--help)\b|^\s+(?:mcp|doctor|plugin|install|update|auth|project|setup-token|import|gateway)\b/;
/** What ends a command: the bare program followed by one of these was launched as it is. */
const COMMAND_END = "<>&|;)";

/**
 * A command that launches a Claude Code CLI of its own. The bare program
 * counts when a flag follows it or the command ends there (a redirection, a
 * separator, nothing); a word after it is an argument to something else
 * (`grep -c claude CLAUDE.md`). Only a name for a card hangs on this: which
 * executor belongs to the session is the live system's word, never this.
 */
export function launchesAnAi(command: string): boolean {
  if (CLI_JS.test(command)) return true;
  for (const found of command.matchAll(CLI_NAMED)) {
    const rest = command.slice((found.index ?? 0) + found[0].length);
    if (CLI_BRIEF.test(rest)) continue;
    // A wrapper named after the CLI is the launch by its name.
    if (/-/.test(found[0].slice(found[0].lastIndexOf("claude")))) return true;
    const next = /^\s*([^\s])/.exec(rest)?.[1];
    if (next === undefined || next === "-" || COMMAND_END.includes(next))
      return true;
  }
  return false;
}

/** A call of the session that runs a shell: what can launch an AI. */
export type LaunchCall = {
  id: string;
  command: string;
  ts?: string;
  status: ItemStatus;
};

/** How long before an executor's birth the call that launched it may be. */
export const LAUNCH_WINDOW_MS = 10 * 60_000;
/** A transcript carimbo is written before its command runs; the process is born after it. */
const BIRTH_SLACK_MS = 5000;
/** Below this a request proves nothing: too short to be only its own call's. */
const MIN_PROMPT = 24;

/**
 * The call that launched an executor, among the session's calls that run a
 * shell, oldest first. The proof is the executor's own first request: a
 * prompt written in the command itself (measured in both launches of 20/12)
 * is found in that command and nowhere else, and it is the NEWEST such call
 * made by the executor's birth that counts (a request given twice, in a
 * retry, belongs to the last one). Without it, the last call that launches
 * an AI in the ten minutes before the executor was born stands for it,
 * which is only a name for the card. Null when the session says nothing:
 * the card is then named by the executor's own first request.
 */
export function callForExecutor(
  executor: { started_ms: number; first_prompt: string | null },
  calls: readonly LaunchCall[],
): string | null {
  const prompt = executor.first_prompt?.trim() ?? "";
  const live = calls.filter(
    (call) => call.status !== "error" && call.status !== "interrupted",
  );
  if (prompt.length >= MIN_PROMPT) {
    const head = prompt.slice(0, 160);
    // The newest of the calls that carry it and were made by the birth: a
    // request given twice (a retry) belongs to the last call before it.
    for (let i = live.length - 1; i >= 0; i--) {
      const call = live[i];
      if (!call.command.includes(head)) continue;
      const at = Date.parse(call.ts ?? "");
      if (
        Number.isFinite(at) &&
        at > executor.started_ms + BIRTH_SLACK_MS
      )
        continue;
      return call.id;
    }
  }
  let found: LaunchCall | undefined;
  let foundAt = Number.NEGATIVE_INFINITY;
  for (const call of live) {
    const at = Date.parse(call.ts ?? "");
    if (!Number.isFinite(at)) continue;
    if (at > executor.started_ms + BIRTH_SLACK_MS) continue;
    if (executor.started_ms - at > LAUNCH_WINDOW_MS) continue;
    if (!launchesAnAi(call.command)) continue;
    if (at > foundAt) {
      found = call;
      foundAt = at;
    }
  }
  return found?.id ?? null;
}

/**
 * A worker's card is named by what it was asked, without the verb of its
 * row: "Rodou Vigiar a entrega da E01" reads "Vigiar a entrega da E01".
 */
export const workerTitle = (call: Pick<WorkItem, "title">): string =>
  call.title.replace(/^Rodou /, "");

/** The card of an executor the session's transcript cannot name: its request, as a title. */
export function executorTitle(
  id: string,
  firstPrompt: string | null,
): string {
  const asked = firstPrompt === null ? "" : requestTitle(firstPrompt);
  return asked === "" ? `Executor ${id.replace(/^exec-/, "").slice(0, 8)}` : asked;
}

/**
 * What a task is doing now: the last line it printed, masked whole and only
 * then cut, like every title. Empty when it printed nothing yet.
 */
export function outputLine(tail: string | null | undefined): string {
  if (!tail) return "";
  const lines = tail.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (line !== "") return truncate(maskSecrets(line), 160);
  }
  return "";
}

/** The id an executor's card goes by: its own session while known, else its process. */
export const executorId = (session: string | null, pid: number): string =>
  session ? `exec-${session}` : `exec-pid-${pid}`;

/** The id of a background task's card. */
export const taskWorkerId = (taskId: string): string => `task-${taskId}`;
