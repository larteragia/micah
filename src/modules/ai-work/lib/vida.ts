/**
 * Whether a work is alive, by its process and never by the clock: silence is
 * not an end (owner, 23/12: "exibir absolutamente todas as ações em segundo
 * plano sem ocultar nada"), and a process that is gone is not work.
 */

/** What the live system proves (Rust `claude_live_work`). */
export type LiveWork = {
  /** False where processes cannot be read: absence then proves nothing. */
  known: boolean;
  /** When the look began, in epoch ms: it says nothing of what came after. */
  at_ms?: number;
  /** Some CLI is alive and nothing says which session it drives. */
  unnamed: boolean;
  drivers: {
    session: string;
    started_ms: number;
    /** Births of its tool shells that write to no task file. */
    shells: number[];
  }[];
  tasks: {
    id: string;
    session: string | null;
    started_ms: number;
    /** The turn waits for this command: it is not in the background. */
    foreground: boolean;
  }[];
};

/** `incerto`: nothing on this machine can say. */
export type Vida = "vivo" | "morto" | "incerto";

/** With no CLI on the session, a stream written this recently is somebody's. */
const WRITTEN_MS = 30_000;
/** The process of a command is born after its call and before its answer. */
const BIRTH_SLACK_MS = 2000;

/**
 * An agent (or the turn itself) runs inside the CLI that drives its session:
 * alive while a CLI that was already there at its last sign still is.
 */
export function agentAlive(
  live: LiveWork,
  session: string,
  lastMs: number,
  nowMs: number,
): Vida {
  const drivers = live.drivers.filter((d) => d.session === session);
  if (drivers.some((d) => d.started_ms <= lastMs)) return "vivo";
  if (drivers.length === 0 && (live.unnamed || Math.abs(nowMs - lastMs) < WRITTEN_MS))
    return "incerto";
  return "morto";
}

/** A command is alive while a process writes its output, or its shell lives. */
export function taskAlive(
  live: LiveWork,
  session: string,
  task: {
    id: string;
    calledMs: number;
    answeredMs: number;
    /** A Monitor on a socket has no process: the CLI holds it until then. */
    heldUntilMs?: number;
    /** A process was seen writing its output: with none now, it is over. */
    filed?: boolean;
  },
  nowMs: number,
): Vida {
  if (live.tasks.some((t) => t.id === task.id)) return "vivo";
  const drivers = live.drivers.filter((d) => d.session === session);
  // Only a command that never had a file is told by its shell's birth: one
  // that had is not kept by a Monitor launched in the same message.
  if (
    !task.filed &&
    drivers.some((d) =>
      d.shells.some(
        (at) =>
          at >= task.calledMs - BIRTH_SLACK_MS &&
          at <= task.answeredMs + BIRTH_SLACK_MS,
      ),
    )
  )
    return "vivo";
  if (task.heldUntilMs !== undefined && nowMs < task.heldUntilMs)
    return agentAlive(live, session, task.answeredMs, nowMs);
  return drivers.length === 0 && live.unnamed ? "incerto" : "morto";
}
