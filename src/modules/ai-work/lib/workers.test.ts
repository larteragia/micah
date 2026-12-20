import { describe, expect, it } from "vitest";
import {
  callForExecutor,
  executorId,
  executorTitle,
  isUuid,
  launchesAnAi,
  type LaunchCall,
  outputLine,
  taskWorkerId,
  workerTitle,
} from "./workers";

/**
 * The session's work in the background, as plain decisions. The shapes are
 * the ones measured on 20/12 over the real session of the owner (two ways of
 * launching an executor, a watcher in the background) and in the environment
 * of the processes it launched.
 */

const SESSION = "37d07171-f30c-4c89-bead-defad0085523";
const at = (n: number) => Date.parse(`2026-12-20T10:16:${String(n).padStart(2, "0")}.000Z`);
/** The birth of the real executor: 07:16:50 in Brasília, 10:16:50Z. */
const BORN = at(50);
const PROMPT =
  "Leia o brief do Card 1 em /home/u/projeto/docs/cartao/brief-da-etapa.md e execute a missão inteira dele, à risca. Os documentos de saída vão para a pasta dele. Zero perguntas.";

const call = (
  id: string,
  command: string,
  seconds: number,
  status: LaunchCall["status"] = "done",
): LaunchCall => ({
  id,
  command,
  ts: `2026-12-20T10:16:${String(seconds).padStart(2, "0")}.000Z`,
  status,
});

describe("a command that launches an AI of its own", () => {
  it("is the CLI by any of its names: the program, a path to it, a wrapper named after it, its cli.js", () => {
    // Both measured launches of 20/12.
    const attached = `mkdir -p /home/u/projetos/executores
cat > /home/u/projetos/executores/exec-etapa.sh <<'EXECEOF'
#!/bin/bash
cd /home/u/micah
env -i HOME=/home/u USER=u LOGNAME=u \\
  PATH=/home/u/.local/bin:/usr/local/bin:/usr/bin:/bin \\
  /home/u/.local/bin/claude -p --model claude-opus-5-5 \\
  --dangerously-skip-permissions \\
  "${PROMPT}" > "$LOG" 2>&1
EXECEOF
bash /home/u/projetos/executores/exec-etapa.sh`;
    const detached = `cd /home/u/projeto && setsid nohup ~/.claude-micah-wrapper.sh -p --model glm-5.4 --effort high "$(cat /tmp/brief.md)" > /tmp/e1.log 2>&1 < /dev/null & sleep 5; pgrep -f glm-5.4 >/dev/null && echo "LANÇADA"`;
    expect(launchesAnAi(attached)).toBe(true);
    expect(launchesAnAi(detached)).toBe(true);
    expect(launchesAnAi(`claude --resume ${SESSION}`)).toBe(true);
    expect(
      launchesAnAi("node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js -p x"),
    ).toBe(true);
  });

  it("is not a path or a file that only carries the name", () => {
    for (const command of [
      "cat ~/.claude-micah/settings.json",
      "ls /home/u/.claude/projects",
      "cat CLAUDE.md | head -20",
      "grep -c claude CLAUDE.md",
      "ssh oraculo 'node ~/memoria/scripts/memoria.mjs context \"claude\" 5'",
      "echo done",
    ])
      expect(launchesAnAi(command), command).toBe(false);
  });
});

describe("the call that launched an executor", () => {
  // The calls come oldest first, the order the feed keeps them in.

  it("is the one whose command carries the executor's own first request", () => {
    const launcher = call("m9", `cat > /tmp/brief.md <<'PROMPT'\n${PROMPT}\nPROMPT\nclaude -p "$(cat /tmp/brief.md)"`, 44);
    const calls = [
      call("m8", "claude -p 'trabalhe na E00' > /tmp/e0.log 2>&1", 10),
      launcher,
      // Later than the birth: not this executor's.
      call("m10", `claude -p "${PROMPT}" --resume ${SESSION}`, 59),
    ];
    expect(
      callForExecutor({ started_ms: BORN, first_prompt: PROMPT }, calls),
    ).toBe("m9");
  });

  it("a request given twice belongs to the last call before the birth: a retry launches a new executor", () => {
    // The same prompt, asked again forty seconds later: the second executor
    // is of the second call, and the first one stays with the first.
    const calls = [
      call("m8", `claude -p "${PROMPT}" > /tmp/e1.log 2>&1`, 10),
      call("m9", `claude -p "${PROMPT}" > /tmp/e1.log 2>&1`, 44),
      call("m10", `claude -p "${PROMPT}" > /tmp/e1.log 2>&1`, 58),
    ];
    expect(callForExecutor({ started_ms: at(12), first_prompt: PROMPT }, calls)).toBe("m8");
    expect(callForExecutor({ started_ms: BORN, first_prompt: PROMPT }, calls)).toBe("m9");
    expect(callForExecutor({ started_ms: at(59), first_prompt: PROMPT }, calls)).toBe("m10");
  });

  it("when two calls launch an AI before the birth, the request decides: the later call launched another executor", () => {
    const calls = [
      call("m8", `claude -p "${PROMPT}" > /tmp/e1.log 2>&1`, 40),
      call("m9", 'claude -p "reveja o plano do Card 2 e escreva o relatório" > /tmp/e2.log 2>&1', 44),
    ];
    // By the clock alone it would be m9; the request in m8's command says m8.
    expect(callForExecutor({ started_ms: BORN, first_prompt: PROMPT }, calls)).toBe("m8");
    expect(
      callForExecutor(
        { started_ms: BORN, first_prompt: "reveja o plano do Card 2 e escreva o relatório" },
        calls,
      ),
    ).toBe("m9");
  });

  it("without the request in any command, is the last one before the birth that launches an AI", () => {
    const calls = [
      call("m7", "sleep 60", 5),
      call("m8", "claude -p \"$(cat /tmp/e0.md)\" > /tmp/e0.log 2>&1", 10),
      call("m9", "cd /home/u/micah && claude -p \"$(cat /tmp/brief.md)\" > /tmp/e1.log 2>&1", 49),
    ];
    // The request came from a file: nothing carries it.
    expect(
      callForExecutor(
        { started_ms: BORN, first_prompt: "um pedido que não está em comando nenhum" },
        calls,
      ),
    ).toBe("m9");
  });

  it("is none when the session says nothing: no call before the birth, too far back, or a call that failed", () => {
    const prompt = { started_ms: BORN, first_prompt: null };
    // Born before every call of the session.
    expect(
      callForExecutor(
        { ...prompt, started_ms: at(1) },
        [call("m9", "claude -p x", 49)],
      ),
    ).toBeNull();
    // The carimbo is written before its command runs: a call a few seconds
    // after the birth is still its launcher's; a minute after is not.
    expect(
      callForExecutor(prompt, [call("m9", "claude -p x", 54)]),
    ).toBe("m9");
    expect(
      callForExecutor(prompt, [call("m9", "claude -p x", 56)]),
    ).toBeNull();
    // More than ten minutes before the birth.
    expect(
      callForExecutor(
        { started_ms: BORN + 11 * 60_000, first_prompt: null },
        [call("m9", "claude -p x", 49)],
      ),
    ).toBeNull();
    // Calls that launch nothing, or that failed.
    expect(
      callForExecutor(prompt, [
        call("m8", "sleep 30", 49),
        call("m9", "claude -p x", 49, "error"),
        call("m10", "claude -p x", 49, "interrupted"),
        call("m11", "claude --version", 49),
      ]),
    ).toBeNull();
  });

  it("a request too short to prove anything does not tie by itself", () => {
    const calls = [call("m9", "echo sim && claude -p x", 49)];
    expect(
      callForExecutor({ started_ms: BORN, first_prompt: "sim" }, calls),
    ).toBe("m9");
    expect(callForExecutor({ started_ms: BORN, first_prompt: "   " }, calls)).toBe(
      "m9",
    );
  });
});

describe("what a card of the background says", () => {
  it("is named by what it was asked, without the verb of the row", () => {
    expect(
      workerTitle({ title: "Rodou Disparar o executor Opus 5.5 para a E01+E02 do Card 1" }),
    ).toBe("Disparar o executor Opus 5.5 para a E01+E02 do Card 1");
    // Only the verb goes: a command that itself starts with "Rodou" keeps its word.
    expect(workerTitle({ title: "Rodou Rodou o script" })).toBe("Rodou o script");
  });

  it("an executor the transcript cannot name is named by its own request, cut like a title", () => {
    expect(executorTitle(`exec-${SESSION}`, PROMPT)).toBe(
      `${PROMPT.slice(0, 119)}…`,
    );
    expect(executorTitle(`exec-${SESSION}`, "faça a E01\nmais texto")).toBe("faça a E01");
    expect(executorTitle(`exec-${SESSION}`, "")).toBe("Executor 37d07171");
    expect(executorTitle("exec-pid-3452190", null)).toBe("Executor pid-3452");
  });

  it("what a task is doing is the last line it printed, masked and cut; nothing when it printed nothing", () => {
    expect(outputLine("poll 1: E01=nao\npoll 2: E01=nao\n")).toBe("poll 2: E01=nao");
    expect(outputLine("começo\n\n  fim com espaços  \n\n")).toBe("fim com espaços");
    // Measured shape: a watcher prints one line a minute.
    expect(outputLine("poll 8: E01=nao")).toBe("poll 8: E01=nao");
    // A secret in the line never reaches the card.
    expect(outputLine("curl https://api.x.com/v1?token=abc123def456 ok\n")).toBe(
      "curl https://api.x.com/v1?token=<REDACTED> ok",
    );
    // A long line is cut like a title.
    expect(outputLine("x".repeat(400))).toHaveLength(160);
    for (const nothing of [null, undefined, "", "\n\n", "   "])
      expect(outputLine(nothing)).toBe("");
  });

  it("goes by an id of its own: the executor by its session, else its process; a task by the harness's id", () => {
    expect(executorId(SESSION, 3452190)).toBe(`exec-${SESSION}`);
    expect(executorId(null, 3452190)).toBe("exec-pid-3452190");
    expect(taskWorkerId("bikt9guhh")).toBe("task-bikt9guhh");
  });

  it("knows a session id from anything else", () => {
    expect(isUuid(SESSION)).toBe(true);
    expect(isUuid(SESSION.toUpperCase())).toBe(true);
    for (const other of ["main", "", SESSION.slice(0, 35), `${SESSION}.jsonl`, 42, null])
      expect(isUuid(other)).toBe(false);
  });
});
