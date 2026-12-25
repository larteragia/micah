/**
 * AI at Work: the mirror of what the model of the OPEN TAB is doing, as a
 * list of clickable titles, in two zones: what is being done right now on
 * top, and below everything that already happened, both reading top to
 * bottom from the newest to the oldest (the order the owner fixed), each
 * new thing landing on top with the scroll following it. Every prompt,
 * every tool call and every file change of the tab's session, in real
 * time, including what its sub-agents do in the background. Data is the
 * session transcript on this machine, read by offset while the panel is
 * open (lib/useWorkFeed.ts); nothing crosses the network and nothing is
 * read when the panel is closed.
 *
 * The header is about that one tab and no other, in a block 200 px tall with
 * five layers, top to bottom: the title "AI at Work", in a weak gray
 * (20/12 11:2x), with the model's name at its opposite side, near the right
 * edge — where the owner moved it on 22/12, ending the alone-line he had
 * asked for; the tab's name, in orange; the person's last request with how it
 * stands; the percent of the time estimate with the lime bar of it running
 * at its side (lib/progress.ts, RequestProgress draws it; the orange bar of
 * 20/12 is gone, the owner removed it on 22/12); and, where the model's name
 * used to be, the estimate of how long the request still has, with the call
 * for attention at the right end (lib/header.ts decides what, HeaderFacts
 * shows the last three). No list of the other tabs: the owner asked for "o nome da
 * aba respectiva apenas e não de todas" (19/12).
 *
 * "Em segundo plano" is 200 px tall, empty or full (briefing, 23/12), like the
 * header, "Requisições" and "Modificações"; "Feito" takes what is left. It
 * holds what is in execution: the calls still waiting, the sub-agents
 * that are working or that ended their turn waiting for a command of their
 * own in the background, and the work the session itself left in the
 * background (lib/workers.ts: a command the harness still has out, an AI
 * session a tool launched), each under its name, with what it is doing and
 * what it was asked (owner, 20/12 07:2x).
 *
 * Surfaces are opaque and every color is a theme token or a role of
 * lib/palette.ts: section cards on a recessed panel, so each zone tells from
 * the next by its surface, and color only says what state a thing is in.
 */

import { cn } from "@/lib/utils";
import { usePreferencesStore } from "@/modules/settings/preferences";
import {
  missingAnchors,
  ressonarAncorasAusentes,
} from "@/modules/spaces/lib/claudeResumeBoot";
import type { TabWork } from "@/modules/tabs/lib/tabGlow";
import { semaforo } from "@/modules/tabs/lib/semaforo";
import { useRespostaPessoaStore } from "@/modules/tabs/lib/respostaPessoa";
import { useTabWorkStore } from "@/modules/tabs/lib/tabWorkStore";
import { useAtencaoStore } from "./lib/atencao";
import {
  gatesOf,
  useRequestGatesStore,
} from "@/modules/ai-work/lib/requestGates";
import {
  ptyIdForLeaf,
  tabAgentStatus,
  useAgentActivityStore,
} from "@/modules/terminal";
import { useTheme } from "@/modules/theme";
import {
  Alert01Icon,
  ArrowDown01Icon,
  ArrowRight01Icon,
  Cancel01Icon,
  CancelCircleIcon,
  Clock01Icon,
  Comment01Icon,
  Delete01Icon,
  EyeIcon,
  File01Icon,
  FileEditIcon,
  Folder01Icon,
  Globe02Icon,
  HourglassIcon,
  Link01Icon,
  Notebook01Icon,
  PencilEdit01Icon,
  Robot01Icon,
  Robot02Icon,
  Search01Icon,
  SearchList01Icon,
  SentIcon,
  Settings01Icon,
  StopCircleIcon,
  Task01Icon,
  TaskAdd01Icon,
  TerminalIcon,
  Tick02Icon,
  ToolsIcon,
  UserIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import { invoke } from "@tauri-apps/api/core";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  type ReactNode,
  type UIEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { HeaderFacts } from "./HeaderFacts";
import { Blocos, Leitor, SaidaDaTarefa } from "./Leitor";
import { useAgentNames } from "./lib/agentNames";
import { mergeStages } from "./lib/globalWorkers";
import { linhasDeComando, type CmdRow } from "./lib/mudancas";
import { useCavaloMirrorSync } from "./lib/cavaloSync";
import { formatClock, quietFor, runningFor, SAO_PAULO_TZ } from "./lib/clock";
import { type Nota, notaDe, notaTexto } from "./lib/declaracao";
import { type Stage, shortAgent, stageAction, type WorkItem } from "./lib/fold";
import { headerFacts, lastRequestOf, requestRowWord } from "./lib/header";
import { type Alvo, leituraDoCabecalho, leituraDoItem } from "./lib/leitura";
import { requestReading } from "./lib/requestReading";
import {
  editRowsFrom,
  localizar,
  type EditRow,
  type Leitura,
  type Stat,
} from "./lib/localizar";
import { currentWorkspaceEnv } from "@/modules/workspace";
import {
  type Altura,
  clipDoneGroups,
  displayTitle,
  epochOf,
  type FeitoGroup,
  faixaDeAltura,
  feitoGroups,
  lastDoneKey,
  newestAskedFirst,
  newestOnTop,
  splitZones,
  type TopItem,
  topKey,
  type Zone,
} from "./lib/layout";
import { realSessions } from "./lib/maintenanceSession";
import {
  FOCO,
  type Palette,
  type PaletteRole,
  paletteFor,
} from "./lib/palette";
import { sectionCollapsed, writeSectionCollapsed } from "./lib/sections";
import { isCavaloTuiTab, offeredSessions } from "./lib/sessionPick";
import { onStageRows } from "./lib/stageCard";
import {
  type RecentSession,
  type TabScope,
  useSessionScope,
} from "./lib/useSessionScope";
import { EMPTY_FEED, useWorkFeed } from "./lib/useWorkFeed";

/**
 * `scope` is the tab the panel is about, and the only tab it is told of: no
 * other tab of the space reaches the panel, so none can be shown here.
 */
export type AiWorkAreaProps = {
  active: boolean;
  scope: TabScope;
  /** The sessions of the terminal tabs, bound now; the watch adds the recent
   * ones and re-syncs as tabs come and go (abas futuras cobertas). */
  tabSessions?: readonly string[];
  onOpenFile: (path: string, line?: number) => void;
};

/** Rows on screen at once; the rest behind one click. A very long session
 * must not pay for thousands of DOM nodes nobody is looking at. */
const RENDER_LIMIT = 500;
/** The one "show the earlier ones" button, Feito's as much as Modificações' (U9). */
const BOTAO_MAIS =
  "mt-1 w-full cursor-pointer rounded-md px-2 py-1.5 text-left text-[11px] font-medium outline-none transition-colors duration-[var(--dur-base)] hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary";
/** How long a binding move stays on screen. */
const AVISO_MS = 12000;
/** How long an arriving row blinks. */
const FLASH_MS = 600;

/** Icon of WHAT a call acted on, so the list scans by shape, not by reading. */
const TYPE_ICONS: Record<string, IconSvgElement> = {
  Read: File01Icon,
  Edit: FileEditIcon,
  MultiEdit: FileEditIcon,
  NotebookEdit: Notebook01Icon,
  Write: PencilEdit01Icon,
  Bash: TerminalIcon,
  run_command: TerminalIcon,
  shell_session_run: TerminalIcon,
  shell_bg_spawn: TerminalIcon,
  Grep: Search01Icon,
  fs_grep: Search01Icon,
  fs_search: Search01Icon,
  Glob: SearchList01Icon,
  LS: Folder01Icon,
  list_directory: Folder01Icon,
  Agent: Robot01Icon,
  Task: Robot01Icon,
  run_subagent: Robot01Icon,
  ListAgents: Robot02Icon,
  WebSearch: Globe02Icon,
  WebFetch: Link01Icon,
  ToolSearch: ToolsIcon,
  SendMessage: SentIcon,
  Monitor: EyeIcon,
  ScheduleWakeup: Clock01Icon,
  CronCreate: TaskAdd01Icon,
  CronDelete: Delete01Icon,
  CronList: Task01Icon,
  TaskStop: CancelCircleIcon,
  TodoWrite: Task01Icon,
};

function typeIcon(item: WorkItem): IconSvgElement {
  if (item.kind === "prompt") return UserIcon;
  if (item.kind === "say") return Comment01Icon;
  return TYPE_ICONS[item.tool ?? ""] ?? ToolsIcon;
}

const STAGE_ROLE: Record<
  Exclude<Stage["status"], "interrupted" | "stale">,
  PaletteRole
> = {
  running: "running",
  done: "done",
  error: "error",
};

const STAGE_TEXT: Record<Stage["status"], string> = {
  running: "em andamento",
  done: "concluído",
  error: "falhou",
  interrupted: "interrompido",
  stale: "sem atividade",
};

/**
 * The word of an agent whose turn is over while a command of its own is
 * still out in the background: it is in the background, waiting to be woken.
 * It stays in "Sendo feito agora" like one that works.
 */
const STAGE_WAITING = "em segundo plano";

/**
 * Why a work is not running: its process is gone and nothing announced it, or
 * nothing on this machine can say. A request only counts its silence.
 */
const staleText = (work: Partial<WorkItem>): string =>
  work.unproved
    ? "sem como confirmar"
    : work.kind === "prompt"
      ? `${STAGE_TEXT.stale} há ${work.staleHours ?? 1} h`
      : "encerrou sem aviso";

/** A 20px rounded badge with an icon on a tint. */
function Badge({ tone, icon }: { tone: string; icon: IconSvgElement }) {
  return (
    <span
      className={cn(
        "flex h-5 w-5 shrink-0 items-center justify-center rounded-md",
        tone,
      )}
    >
      <HugeiconsIcon icon={icon} size={13} />
    </span>
  );
}

/** The state of a call, by shape as well as by color. */
function StateIcon({
  status,
  palette,
}: {
  status: "running" | "done" | "error";
  palette: Palette;
}) {
  if (status === "running")
    return (
      <HugeiconsIcon
        icon={Settings01Icon}
        size={13}
        className={cn(
          "motion-reduce:animate-none animate-spin",
          palette.running.text,
        )}
      />
    );
  if (status === "error")
    return (
      <HugeiconsIcon
        icon={Cancel01Icon}
        size={13}
        className={palette.error.text}
      />
    );
  return (
    <HugeiconsIcon icon={Tick02Icon} size={13} className={palette.done.text} />
  );
}

/**
 * The two states color alone does not tell, said with an icon and a word:
 * a call that was stopped, and one nobody has heard of for hours.
 */
function Selo({
  tone,
  icon,
  titulo,
  children,
}: {
  tone: string;
  icon: IconSvgElement;
  /** Set: the word goes to title and aria-label, only the icon is drawn (U11). */
  titulo?: string;
  children: ReactNode;
}) {
  return (
    <span
      title={titulo}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full py-px text-[11px] font-medium",
        titulo === undefined ? "px-1.5" : "px-1",
        tone,
      )}
    >
      <HugeiconsIcon
        icon={icon}
        size={12}
        role={titulo === undefined ? undefined : "img"}
        aria-label={titulo}
      />
      {titulo === undefined ? children : null}
    </span>
  );
}

/** "calado há 2 h 05": alive, and with nothing new since. */
function Calado({
  palette,
  children,
}: {
  palette: Palette;
  children: string;
}) {
  return (
    <span data-ai-work-calado={children} className="shrink-0">
      <Selo tone={palette.pill} icon={HourglassIcon}>
        {children}
      </Selo>
    </span>
  );
}

/** One action of the session, the same row in a zone and on a stage. */
function Row({
  item,
  background,
  now,
  onActivate,
  palette,
}: {
  item: WorkItem;
  background: boolean;
  /** The clock the times are read against, to know which day is today. */
  now: number;
  onActivate: (item: WorkItem, ctrl: boolean) => void;
  palette: Palette;
}) {
  const running = item.status === "running";
  const interrupted = item.status === "interrupted";
  const stale = item.status === "stale";
  const badge =
    item.kind === "prompt"
      ? "bg-primary/10 text-primary"
      : running
        ? palette.running.badge
        : item.status === "error"
          ? palette.error.badge
          : interrupted
            ? palette.interrupted.badge
            : stale
              ? palette.stale.badge
              : palette.neutralBadge;

  // A row that just landed blinks once: the eye finds the arrival without
  // reading. prefers-reduced-motion turns it off with the class.
  const [fresh, setFresh] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setFresh(false), FLASH_MS);
    return () => window.clearTimeout(timer);
  }, []);

  const timer = running ? runningFor(now - (epochOf(item.ts) ?? now)) : "";
  const quiet =
    running && item.kind === "tool" ? quietFor(item.quietSince, now) : "";

  return (
    <div
      data-ai-work-item={item.tool ?? item.kind}
      data-ai-work-status={item.status}
      data-ai-work-ts={item.ts ?? ""}
      data-ai-work-stale={stale ? (item.staleHours ?? 1) : undefined}
      data-ai-work-background-row={background ? "1" : "0"}
      data-ai-work-timer={timer === "" ? undefined : timer}
      className={cn(
        "border-l-2 border-l-transparent",
        running ? palette.running.rail : palette.hoverRail,
        fresh && "aiwork-flash",
      )}
    >
      <button
        type="button"
        onClick={(e) => onActivate(item, e.ctrlKey || e.metaKey)}
        title={item.file?.path ?? item.title}
        className="flex h-[30px] w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
      >
        <Badge tone={badge} icon={typeIcon(item)} />
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-xs",
            item.kind === "prompt" ? palette.prompt : palette.title,
            item.status === "error" && palette.error.text,
          )}
        >
          {displayTitle(item)}
        </span>
        {timer !== "" ? (
          <span
            className={cn(
              "shrink-0 text-[11px] tabular-nums",
              palette.running.text,
            )}
          >
            {timer}
          </span>
        ) : null}
        {quiet !== "" ? <Calado palette={palette}>{quiet}</Calado> : null}
        {item.change ? (
          <span className="flex shrink-0 gap-1.5 text-[11px] font-semibold tabular-nums">
            <span className={palette.done.text}>+{item.change.added}</span>
            <span className={palette.error.text}>-{item.change.removed}</span>
          </span>
        ) : null}
        {interrupted ? (
          <Selo tone={palette.interrupted.pill} icon={StopCircleIcon}>
            {STAGE_TEXT.interrupted}
          </Selo>
        ) : null}
        {item.status === "error" && item.backgroundTask !== undefined ? (
          <span className={cn("shrink-0 text-[11px]", palette.error.text)}>
            {STAGE_TEXT.error}
          </span>
        ) : null}
        {stale ? (
          <Selo tone={palette.stale.pill} icon={HourglassIcon}>
            {staleText(item)}
          </Selo>
        ) : null}
        <span className={cn("shrink-0 text-[11px] tabular-nums", palette.meta)}>
          <span data-ai-work-clock>{formatClock(epochOf(item.ts), now)}</span>
        </span>
        <span className="flex w-3.5 shrink-0 justify-center">
          {item.status === "running" ||
          item.status === "error" ||
          item.status === "done" ? (
            <StateIcon status={item.status} palette={palette} />
          ) : null}
        </span>
      </button>
    </div>
  );
}

/** A sub-agent's stage: a header that folds its rows, which scroll on their own. */
function StageCard({
  stage,
  name,
  nota,
  owner,
  now,
  onPeek,
  palette,
}: {
  stage: Stage;
  /** The name the app gave it at birth; null until it answers. */
  name: string | null;
  /** The grade the host gave it. */
  nota?: Nota;
  /** The name of the sub-agent that launched this command, when one did. */
  owner?: string;
  /** The clock the times are read against, to know which day is today. */
  now: number;
  /** Opens the card's rows in the side visualization. */
  onPeek: () => void;
  palette: Palette;
}) {
  const running = stage.status === "running";
  const worker = stage.worker;
  /**
   * The turn is over and a command of its own is still out: it waits. A
   * worker in execution is marked the same way by the feed: it is in the
   * background by what it is.
   */
  const waiting = running && stage.waiting === true;
  const last = stage.items[stage.items.length - 1];
  // What it is doing now: a task, the last line it printed; an agent, the
  // call it waits for, else the last thing it did or said.
  const action = worker?.kind === "task" ? undefined : stageAction(stage);
  const doing =
    worker?.kind === "task"
      ? (worker.output ?? "")
      : action === undefined
        ? ""
        : displayTitle(action);
  const added = stage.changes.reduce((sum, file) => sum + file.added, 0);
  const removed = stage.changes.reduce((sum, file) => sum + file.removed, 0);
  // Working, since it started; waiting, since its last line, which is when
  // the wait began. A worker counts from the call that launched it.
  const since = running
    ? runningFor(
        now -
          (epochOf(
            worker?.since ?? (waiting ? last?.ts : stage.items[0]?.ts),
          ) ?? now),
      )
    : "";
  const quiet =
    running || stage.unproved ? quietFor(stage.quietSince, now) : "";

  return (
    <div
      data-ai-work-stage={stage.agent}
      data-ai-work-stage-name={name ?? ""}
      data-ai-work-stage-kind={worker?.kind ?? "agent"}
      data-ai-work-stage-task-id={worker?.taskId}
      data-ai-work-stage-session={worker?.session}
      data-ai-work-stage-model={stage.model ?? ""}
      data-ai-work-stage-status={stage.status}
      data-ai-work-stage-waiting={waiting ? "1" : undefined}
      data-ai-work-ts={stage.items[0]?.ts ?? ""}
      data-ai-work-stale={
        stage.status === "stale" ? (stage.staleHours ?? 1) : undefined
      }
      className={cn(
        "shrink-0 overflow-hidden rounded-lg border border-border border-l-2 bg-card",
        running ? palette.running.rail : palette.hoverRail,
      )}
    >
      <button
        type="button"
        onClick={onPeek}
        title={[stage.title, stage.model].filter(Boolean).join(" · ")}
        className="flex w-full cursor-pointer items-start gap-2 px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
      >
        <span className="mt-px">
          {/* A task is a command at work; an agent, a sub-agent or an executor, wears the robot. */}
          <Badge
            tone={palette.agent.badge}
            icon={worker?.kind === "task" ? TerminalIcon : Robot01Icon}
          />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <span
              data-ai-work-agent-name={name ?? ""}
              className={cn(
                "shrink-0 rounded-full px-1.5 py-px text-[11px] font-medium",
                palette.agent.badge,
              )}
            >
              {name ?? shortAgent(stage.agent)}
            </span>
            <span
              data-ai-work-stage-title={stage.title}
              className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground"
            >
              {stage.title}
            </span>
            {stage.status === "interrupted" ? (
              <Selo tone={palette.interrupted.pill} icon={StopCircleIcon}>
                {STAGE_TEXT.interrupted}
              </Selo>
            ) : stage.status === "stale" ? (
              <Selo tone={palette.stale.pill} icon={HourglassIcon}>
                {staleText({ unproved: stage.unproved })}
              </Selo>
            ) : (
              <span
                data-ai-work-stage-state={
                  waiting ? STAGE_WAITING : STAGE_TEXT[stage.status]
                }
                className={cn(
                  "shrink-0 rounded-full px-2 py-px text-[11px] font-medium",
                  palette[STAGE_ROLE[stage.status]].pill,
                )}
              >
                {waiting ? STAGE_WAITING : STAGE_TEXT[stage.status]}
              </span>
            )}
            <HugeiconsIcon
              icon={EyeIcon}
              size={14}
              className={cn("shrink-0", palette.meta)}
            />
          </span>
          {doing !== "" ? (
            <span
              data-ai-work-stage-doing={doing}
              title={doing}
              className={cn(
                "line-clamp-2 min-w-0 break-words text-[11px]",
                action?.status === "error" ? palette.error.text : palette.title,
              )}
            >
              {doing}
            </span>
          ) : null}
          <span
            className={cn(
              "flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] tabular-nums",
              palette.meta,
            )}
          >
            {owner !== undefined ? (
              <>
                <span data-ai-work-owner={owner}>de {owner}</span>
                {worker?.kind === "task" && since === "" ? null : (
                  <span aria-hidden="true">·</span>
                )}
              </>
            ) : null}
            {worker?.kind === "task" ? null : (
              <span>
                {stage.items.length} {stage.items.length === 1 ? "ação" : "ações"}
              </span>
            )}
            {since !== "" ? (
              <>
                {worker?.kind === "task" ? null : (
                  <span aria-hidden="true">·</span>
                )}
                {worker !== undefined ? (
                  // "há 12 min": since the call that launched it.
                  <span data-ai-work-timer={since}>
                    {since === "agora" ? "agora" : `há ${since}`}
                  </span>
                ) : waiting ? (
                  <span data-ai-work-timer={since}>
                    {since === "agora"
                      ? "aguardando"
                      : `aguardando há ${since}`}
                  </span>
                ) : (
                  <span data-ai-work-timer>{since}</span>
                )}
              </>
            ) : null}
            {quiet !== "" ? <Calado palette={palette}>{quiet}</Calado> : null}
            {nota !== undefined && !running ? (
              <>
                <span aria-hidden="true">·</span>
                <span
                  data-ai-work-nota={nota.nota}
                  title={nota.motivo}
                  className={cn("font-semibold", palette.title)}
                >
                  {notaTexto(nota)}
                </span>
              </>
            ) : null}
            {added > 0 || removed > 0 ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="flex gap-1.5 font-semibold">
                  <span className={palette.done.text}>+{added}</span>
                  <span className={palette.error.text}>-{removed}</span>
                </span>
              </>
            ) : null}
            {stage.delegation === null ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="shrink-0">sem delegação</span>
              </>
            ) : null}
            {/* The clock closes the last line: on the first it left the task
                no room in a narrow panel (measured 20/12 at 405 px). */}
            <span
              className={cn(
                "ml-auto shrink-0 text-[11px] tabular-nums",
                palette.meta,
              )}
            >
              <span data-ai-work-clock>
                {formatClock(epochOf(last?.ts), now)}
              </span>
            </span>
          </span>
        </span>
      </button>
    </div>
  );
}

/**
 * The rows of the card being peeked, read through the turned list the same
 * way the card body read them before: newest row on top, the reading only.
 * The card itself no longer unfolds inline; the peek is where its rows live.
 */
function PeekRows({
  stage,
  clock,
  activate,
  palette,
}: {
  stage: Stage;
  /** The clock the times are read against. */
  clock: number;
  /** Opens the row's detail: the same `Row.onActivate` every list hands over. */
  activate: (item: WorkItem, ctrl: boolean) => void;
  palette: Palette;
}) {
  const rows = useMemo(() => newestOnTop(stage.items), [stage.items]);
  return (
    <>
      {rows.map((item) => (
        <Row
          key={item.id}
          item={item}
          background
          now={clock}
          onActivate={activate}
          palette={palette}
        />
      ))}
    </>
  );
}

/**
 * A grouped section: its title stays put and its body is the container that
 * scrolls. `zone` and `list` mark the body, which is what the proof reads.
 * Without a title the body is the whole section (an empty state fills it).
 */
export function Section({
  title,
  count = 0,
  live = false,
  palette,
  zone,
  list = false,
  sectionKey,
  name,
  className,
  bodyClassName,
  bodyRef,
  onBodyScroll,
  children,
}: {
  title?: string;
  count?: number;
  live?: boolean;
  palette: Palette;
  zone?: Zone;
  list?: boolean;
  /** The section's own collapse memory (localStorage); absent = not collapsible. */
  sectionKey?: string;
  /** Names the section for the proof's hooks when it has no collapse memory of its own. */
  name?: string;
  className?: string;
  bodyClassName?: string;
  bodyRef?: React.Ref<HTMLDivElement>;
  onBodyScroll?: (e: UIEvent<HTMLDivElement>) => void;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(
    sectionKey !== undefined ? sectionCollapsed(sectionKey) : false,
  );
  return (
    <section
      data-ai-work-section={sectionKey ?? name}
      data-ai-work-collapsed={collapsed ? "1" : undefined}
      className={cn(
        "flex min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card",
        className,
      )}
    >
      {title ? (
        <header className="flex h-8 shrink-0 items-center gap-2 border-b border-border bg-card px-3">
          {live ? (
            <span
              className={cn(
                "h-1.5 w-1.5 shrink-0 rounded-full",
                palette.running.bg,
              )}
            />
          ) : null}
          <h2 className="text-[11px] font-semibold text-foreground">{title}</h2>
          <span className={cn("text-[11px] tabular-nums", palette.meta)}>
            {count}
          </span>
          {sectionKey !== undefined ? (
            <button
              type="button"
              aria-expanded={!collapsed}
              aria-label={collapsed ? `Abrir ${title}` : `Recolher ${title}`}
              onClick={() => {
                const next = !collapsed;
                setCollapsed(next);
                writeSectionCollapsed(sectionKey, next);
              }}
              className={cn(
                "ml-auto flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary",
                palette.metaSurface,
              )}
            >
              <HugeiconsIcon
                icon={collapsed ? ArrowRight01Icon : ArrowDown01Icon}
                size={13}
              />
            </button>
          ) : null}
        </header>
      ) : null}
      {!collapsed ? (
        <div
          ref={bodyRef}
          onScroll={onBodyScroll}
          data-ai-work-zone={zone}
          data-ai-work-list={list ? "" : undefined}
          className={cn(
            "min-h-0 flex-1 overflow-y-auto px-1.5 py-1",
            bodyClassName,
          )}
        >
          {children}
        </div>
      ) : null}
    </section>
  );
}

/** One request of the owner, with its honest state and its check. */
function ReqRow({
  item,
  now,
  onActivate,
  palette,
}: {
  item: WorkItem;
  now: number;
  onActivate: (item: WorkItem, ctrl: boolean) => void;
  palette: Palette;
}) {
  const done = item.status === "done" && item.unanswered !== true;
  const failed = item.status === "error";
  return (
    <div
      data-ai-work-requisicao={item.id}
      data-ai-work-req-status={item.status}
    >
      <button
        type="button"
        onClick={(e) => onActivate(item, e.ctrlKey || e.metaKey)}
        title={item.title}
        className="flex h-[26px] w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
      >
        <span
          className={cn(
            "flex h-4 w-4 shrink-0 items-center justify-center rounded border",
            done
              ? palette.done.badge
              : failed
                ? palette.error.badge
                : "border-border",
          )}
        >
          {done ? <HugeiconsIcon icon={Tick02Icon} size={11} /> : null}
          {failed ? <HugeiconsIcon icon={Cancel01Icon} size={11} /> : null}
          {item.status === "running" ? (
            <HugeiconsIcon
              icon={Settings01Icon}
              size={13}
              className={cn(
                palette.running.text,
                "motion-reduce:animate-none animate-spin",
              )}
            />
          ) : null}
          {item.status === "interrupted" ? (
            <HugeiconsIcon
              icon={StopCircleIcon}
              size={11}
              className={palette.interrupted.text}
            />
          ) : null}
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-xs",
            done ? palette.title : "font-medium text-foreground",
            failed && palette.error.text,
          )}
        >
          {displayTitle(item)}
        </span>
        <span className={cn("shrink-0 text-[11px]", palette.meta)}>
          {/* Field by field: the feed settles a request in place, and the
              compiler would keep the old word for the same `item`. */}
          {requestRowWord({
            status: item.status,
            bgPending: item.bgPending,
            unanswered: item.unanswered,
          })}
        </span>
        <span className={cn("shrink-0 text-[11px] tabular-nums", palette.meta)}>
          <span data-ai-work-clock>{formatClock(epochOf(item.ts), now)}</span>
        </span>
      </button>
    </div>
  );
}

function Empty({
  title,
  hint,
  palette,
}: {
  title: string;
  hint?: string;
  palette: Palette;
}) {
  return (
    <div
      className="flex flex-1 flex-col items-center justify-center gap-1 px-6 py-4 text-center group-data-[ai-work-altura=baixa]/painel:justify-start"
      data-ai-work-empty={title}
    >
      <span className="mb-2 flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-accent group-data-[ai-work-altura=baixa]/painel:hidden">
        <HugeiconsIcon
          icon={Comment01Icon}
          size={26}
          className={palette.meta}
        />
      </span>
      <p className="text-[13px] font-medium text-foreground">{title}</p>
      {hint ? (
        <p className={cn("text-[11px] leading-relaxed", palette.meta)}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function AiWorkArea({ active, scope, onOpenFile }: AiWorkAreaProps) {
  const { resolvedMode, activeTheme } = useTheme();
  const palette = useMemo(
    () => paletteFor(activeTheme, resolvedMode),
    [activeTheme, resolvedMode],
  );
  const { pick, resolving } = useSessionScope(scope, active);
  // What the feed reads of the session is what the tab's icon glows by:
  // the same reading, handed to the tab the panel shows.
  const onWork = useCallback(
    (work: TabWork | null) => {
      if (scope.tabId !== null)
        useTabWorkStore.getState().setWork(scope.tabId, work);
    },
    [scope.tabId],
  );
  const feed = useWorkFeed({
    active: active && pick.session !== null,
    sessionId: pick.session,
    onWork,
  });
  // A frame where the feed still holds the session the tab had before the
  // rule moved it shows nothing: the accepted state is the pick, and the
  // rows of a conversation that is no longer this tab's never appear.
  const view = feed.sessionId === pick.session ? feed : EMPTY_FEED;
  // The box "Em segundo plano" is the tab's own (owner, 23/12: "cada aba tem
  // seu próprio AI at work"; "aparecer apenas o da aba respectiva aberta"):
  // the global watch of the other sessions is no longer mounted — the fold
  // of the session the panel follows is the box's one source.
  // The mirror of the Cavalo's TUI is refreshed while the panel is open, and
  // only if the user turned it on; off by default, nothing runs otherwise.
  const mirror = usePreferencesStore((s) => s.aiWorkTuiMirror);

  // Precisa de você: the same source the tab icon reads (agent-signal), so
  // the header says one truth about the tab's agents.
  const phases = useAgentActivityStore((s) => s.phases);
  const agents = useAgentActivityStore((s) => s.agents);
  // The tab's ptys are read at the moment the signal is judged, never cached
  // apart from it: the registry lives outside React (ptyIdForLeaf), and a memo
  // keyed only on the leaves froze an empty list when the pty was born after
  // the panel (the boot of etapa 2b) — the signal arrived at the right pty and
  // the button stayed dark, because no change of the leaves ever re-read it.
  // Inside these memos, each change of phases/agents — the signal itself —
  // reads the registry again: no new clock, no re-read per terminal byte.
  const ptysDaAba = useCallback(
    () =>
      scope.visibleLeafIds
        .map((leafId) => ptyIdForLeaf(leafId))
        .filter((id) => id !== null),
    [scope.visibleLeafIds],
  );
  const attention = useMemo(
    () => ptysDaAba().some((id) => phases[id] === "attention"),
    [ptysDaAba, phases],
  );
  // The same signal the tile answers to (AX2, H11): the panel's semaphore
  // judges by the detector's word, not by silence.
  const signalDaAba = useMemo(
    () => tabAgentStatus(phases, agents, ptysDaAba()).state,
    [phases, agents, ptysDaAba],
  );
  const mirrorState = useCavaloMirrorSync(active, mirror);
  const [alvo, setAlvo] = useState<Alvo | null>(null);
  const [showAll, setShowAll] = useState(false);
  // Modificações inteiras, sobre o mesmo clique do Feito (U9).
  const [tudoMod, setTudoMod] = useState(false);
  const [altura, setAltura] = useState<Altura>("media");
  const rolagemRef = useRef<HTMLDivElement | null>(null);
  // Not a container query: under the app's CSS zoom WebKitGTK compares the
  // painted height, Chromium the logical one. clientHeight is logical in both.
  useEffect(() => {
    const node = rolagemRef.current;
    if (!node) return;
    const medir = () => setAltura(faixaDeAltura(node.clientHeight));
    medir();
    const observer = new ResizeObserver(medir);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const [peek, setPeek] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [searchIdx, setSearchIdx] = useState(0);
  const [pendingNew, setPendingNew] = useState(0);
  // Grupos do Feito recolhidos, pela chave estável do pedido (requestKey):
  // em memória, não sobrevive a reabrir o painel — declarado no card 6.
  const [recolhidos, setRecolhidos] = useState<ReadonlySet<string>>(new Set());
  const toggleGroup = useCallback((key: string) => {
    setRecolhidos((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  // Linhas de edição cujo clique achou o arquivo apagado ou movido.
  const [apagados, setApagados] = useState<ReadonlySet<string>>(new Set());
  // O aviso que o Leitor do pedido diz ("apagado ou movido"), junto do id do
  // item que o abriu: outro Leitor nasce sem aviso nenhum.
  const [aviso, setAviso] = useState<{ id: string; texto: string } | null>(null);
  const cavaloTui = isCavaloTuiTab(scope.tabTitle, pick.why);
  const peekBodyRef = useRef<HTMLDivElement | null>(null);
  const peekFollowRef = useRef(true);
  const matchedRef = useRef<TopItem[]>([]);
  const [clock, setClock] = useState(() => Date.now());
  /** The binding moving to another session, shown while it is fresh. */
  const [reanchor, setReanchor] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [candidates, setCandidates] = useState<string[] | null>(null);
  /** The session the panel is showing, so a binding move is visible. */
  const shownSession = useRef<string | null>(pick.session);
  /** The tab the panel is watching, so a tab switch resets the aviso. */
  const shownTab = useRef<number | null>(scope.tabId);
  /** Set when the person picked a session themselves: no aviso for it. */
  const suppressAviso = useRef(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const listContentRef = useRef<HTMLDivElement | null>(null);
  const followRef = useRef(true);
  const nowListRef = useRef<HTMLDivElement | null>(null);
  const nowContentRef = useRef<HTMLDivElement | null>(null);
  const nowFollowRef = useRef(true);

  // "Ao vivo" is about recency and each clock about which day is today, so
  // the panel needs a clock even while no byte arrives to move anything.
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setClock(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, [active]);

  // Sub-agent rows have their stage; the zones take the main session's rows.
  const items = useMemo(() => view.items.filter((i) => !i.agent), [view.items]);
  const stages = view.stages;
  // The box's cards: the stages of the session the tab is anchored to, and
  // no other session's (owner, 23/12 — the global merge he asked for on
  // 22/12 is revoked).
  const stagesAll = useMemo(() => mergeStages(stages), [stages]);
  const names = useAgentNames(view.sessionId, stagesAll);
  const zones = useMemo(() => splitZones(items, stagesAll), [items, stagesAll]);
  // "Feito" por requisição (card 6): grupos com cabeçalho clicável, o mais
  // novo em cima; o pedido em execução não gera linha aqui — Requisições o
  // segura, com a engrenagem.
  const groups = useMemo(
    () => feitoGroups(items, stagesAll, view.firstPrompt),
    [items, stagesAll, view.firstPrompt],
  );
  // The owner's own asks, the newest on top like every list of the panel
  // (the feed holds them oldest first): each with its honest state in the
  // Requisicoes box.
  const reqs = useMemo(
    () => newestAskedFirst(items.filter((i) => i.kind === "prompt")),
    [items],
  );
  // "Modificações" linha a linha (card 6): uma linha por edição, também das
  // dos sub-agentes (o feed traz as linhas deles), mais nova em cima. As
  // janelas de comando do plugin (etapa 4) entram na mesma lista, lidas na
  // rodada da atenção; a leitura igual mantém a referência (AX6) e o join
  // só refaz quando algo mudou.
  const mudancas = useAtencaoStore((s) => s.mudancas);
  const editsDoFeed = useMemo(() => editRowsFrom(view.items), [view.items]);
  // U1: one list, one clock — edits and commands together by their hour, the
  // newest on top; no kind of row cuts in front of the other.
  const editRows = useMemo(() => {
    const todas = [
      ...editsDoFeed,
      ...linhasDeComando(view.items, mudancas, view.sessionId),
    ];
    todas.sort((a, b) => (epochOf(a.ts) ?? 0) - (epochOf(b.ts) ?? 0));
    return newestOnTop(todas);
  }, [editsDoFeed, view.items, mudancas, view.sessionId]);
  // U9: the box draws the newest RENDER_LIMIT lines and says the rest, like
  // Feito — measured: a real session carries hundreds of edits.
  const modVis = tudoMod
    ? editRows
    : editRows.slice(0, RENDER_LIMIT);
  const modHidden = tudoMod ? 0 : editRows.length - modVis.length;
  // What the header says of the session: its model and its last request,
  // read off the same rows as the "Requisições" box (lib/header.ts). Decided
  // here, once per change of the rows: nothing in the header sweeps them again.
  // The owner's gates of the request (card fix-typing-latency-0846): the
  // human closes validação/entrega/teste, kept under the feed's session and
  // the request's own key, and the facts carry them.
  const gatesBySession = useRequestGatesStore((s) => s.bySession);
  const closeGate = useRequestGatesStore((s) => s.closeGate);
  const facts = useMemo(() => {
    const gates = gatesOf(
      gatesBySession,
      view.sessionId,
      lastRequestOf(items)?.requestKey,
    );
    return headerFacts({
      model: view.model,
      items,
      sessionId: view.sessionId,
      gates: gates ?? undefined,
    });
  }, [view.model, view.sessionId, items, gatesBySession]);
  // The tab's own semaphore (card 5): the same judge the tile answers to,
  // over the reading this feed publishes — the header names its reason in
  // the estimate's layer, where "Precisa de você" already lives.
  const workDaAba = useTabWorkStore((s) =>
    scope.tabId === null ? undefined : s.byTab[scope.tabId],
  );
  const atencaoDaAba = useAtencaoStore((s) =>
    view.sessionId === null ? undefined : s.porSessao[view.sessionId],
  );
  const respostaEmDaAba = useRespostaPessoaStore((s) =>
    view.sessionId === null ? null : (s.porSessao[view.sessionId] ?? null),
  );
  const deliveredAt = useRequestGatesStore((s) => s.deliveredAt);
  const seenBySession = useRequestGatesStore((s) => s.seenBySession);
  const semaforoDaAba = useMemo(() => {
    const sessao = view.sessionId;
    const key = workDaAba?.pedido?.key;
    return semaforo({
      tab: { kind: "terminal" },
      signal: signalDaAba,
      work: workDaAba ?? null,
      atencao: atencaoDaAba ?? null,
      gates: gatesOf(gatesBySession, sessao, key),
      entregueEm:
        sessao !== null && key !== undefined
          ? (deliveredAt[sessao]?.[key] ?? null)
          : null,
      vistoEm:
        sessao !== null ? (seenBySession[sessao] ?? null) : null,
      respostaEm: respostaEmDaAba,
      agora: clock,
    });
  }, [
    workDaAba,
    atencaoDaAba,
    respostaEmDaAba,
    gatesBySession,
    deliveredAt,
    seenBySession,
    view.sessionId,
    signalDaAba,
    clock,
  ]);
  const done = useMemo(
    () =>
      showAll
        ? { visible: groups, hidden: 0 }
        : clipDoneGroups(groups, RENDER_LIMIT),
    [groups, showAll],
  );
  // The newest finished action of the whole box (T8) is what a new happening
  // replaces: it re-arms the follow of the zone even when the action landed
  // in the same group as the one before it.
  const ultimoFeitoKey = useMemo(() => lastDoneKey(groups), [groups]);

  // "Feito" follows its start while the person has not scrolled down to read.
  // The newest thing lands on top; whatever makes the list grow (rows
  // arriving, a card growing, a detail opening) keeps that start in view
  // until the person scrolls away.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new last thing done, or a new session, re-arms the observer and goes to the start at once
  useEffect(() => {
    const node = listRef.current;
    const content = listContentRef.current;
    if (!node || !content) return;
    const toStart = () => {
      if (followRef.current) node.scrollTop = 0;
    };
    toStart();
    const observer = new ResizeObserver(toStart);
    observer.observe(content);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ultimoFeitoKey]);

  // Only the person's scrolling leaves the start: the list's own jump lands there.
  const onScroll = useCallback(() => {
    const node = listRef.current;
    if (!node) return;
    followRef.current = node.scrollTop < 24;
    if (followRef.current) setPendingNew(0);
  }, []);

  // The follow paused on the person's scroll: arrivals count as news, and the
  // chip waits at the start until they are read (newest always on top).
  useEffect(() => {
    if (ultimoFeitoKey === "") return;
    if (!followRef.current) setPendingNew((n) => n + 1);
    else setPendingNew(0);
  }, [ultimoFeitoKey]);

  const catchUp = useCallback(() => {
    const node = listRef.current;
    if (node) node.scrollTop = 0;
    followRef.current = true;
    setPendingNew(0);
  }, []);

  // "/" abre a busca; Esc fecha. Busca filtra o Feito pelo titulo.
  const onPanelKey = useCallback(
    (e: ReactKeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        target !== null &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA");
      if (!searchOpen) {
        if (e.key === "/" && !typing) {
          e.preventDefault();
          setSearchOpen(true);
          setQuery("");
          setSearchIdx(0);
        }
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (peek !== null) {
          setPeek(null);
          return;
        }
        setSearchOpen(false);
        setQuery("");
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSearchIdx((i) =>
          Math.min(i + 1, Math.max(0, matchedRef.current.length - 1)),
        );
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSearchIdx((i) => Math.max(0, i - 1));
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const top = matchedRef.current[searchIdx];
        if (top === undefined) return;
        if (top.kind === "stage") {
          setPeek(top.stage.agent);
        } else {
          setAlvo({ tipo: "item", id: top.item.id });
        }
      }
    },
    [searchOpen, peek, searchIdx],
  );

  const lastNowKey = zones.now.length ? topKey(zones.now[0]) : "";

  // "Sendo feito agora" reads like the rest of the panel and scrolls like
  // the rest of it (the zone is capped and can overflow): each new happening
  // or new card lands on top of it, and the follow keeps that start in
  // view until the person scrolls down.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new last thing running, or a new session, re-arms the observer and goes to the start at once
  useEffect(() => {
    const node = nowListRef.current;
    const content = nowContentRef.current;
    if (!node || !content) return;
    const toStart = () => {
      if (nowFollowRef.current) node.scrollTop = 0;
    };
    toStart();
    const observer = new ResizeObserver(toStart);
    observer.observe(content);
    observer.observe(node);
    return () => observer.disconnect();
  }, [lastNowKey]);

  const onNowScroll = useCallback(() => {
    const node = nowListRef.current;
    if (!node) return;
    nowFollowRef.current = node.scrollTop < 24;
  }, []);

  const activate = useCallback(
    (item: WorkItem, ctrl: boolean) => {
      // Ctrl+clique abre o arquivo direto (o dono pediu o atalho); clique
      // simples abre o conteúdo inteiro no leitor.
      if (ctrl && item.file) {
        onOpenFile(item.file.path, item.file.line);
        return;
      }
      setAlvo({ tipo: "item", id: item.id });
    },
    [onOpenFile],
  );

  // A new session, or another tab (two tabs can both have none), starts a new
  // list: nothing of the previous one stays open. The same string is the
  // vista the clicks of L5 are judged against.
  const listed = useRef<string | null>(null);
  useEffect(() => {
    const agora = `${scope.tabId} ${view.sessionId}`;
    if (listed.current === agora) return;
    listed.current = agora;
    setAlvo(null);
    setShowAll(false);
    setTudoMod(false);
    setPeek(null);
    followRef.current = true;
    nowFollowRef.current = true;
  });

  // A marca lilás é a resposta do boot (card 7), e o transcript volta — uma
  // NAS montada, um arquivo restaurado — com o app aberto (2f, C1). O painel
  // re-sonda as folhas marcadas da aba que mostra em dois gatilhos: a aba
  // ativada (o painel passa a lê-la) e o feed achando a conversa (a fase
  // sai de "missing"). Mesma consulta do boot; achada viva: a marca sai e a
  // retomada entra pelo caminho de sempre (a porta registrada pelo
  // autoresume); inconclusivo: nada mexe. Nenhum relógio novo, nenhuma
  // consulta sem gatilho: o efeito sai antes de perguntar.
  const ressonarAba = useRef<number | null>(null);
  const ressonarFase = useRef<string | null>(null);
  useEffect(() => {
    const ativou = ressonarAba.current !== scope.tabId;
    ressonarAba.current = scope.tabId;
    const saiuDeMissing =
      ressonarFase.current === "missing" &&
      view.phase !== "missing" &&
      view.phase !== "idle" &&
      view.phase !== "loading";
    ressonarFase.current = view.phase;
    if (!ativou && !saiuDeMissing) return;
    const marcadas = scope.anchoredLeaves.filter((r) =>
      missingAnchors().has(r.leafId),
    );
    if (marcadas.length === 0) return;
    void ressonarAncorasAusentes(
      marcadas.map((r) => ({ leafId: r.leafId, sessionId: r.resume })),
    );
  });

  // A leitura do clique, uma só para as duas listas (U8): stat e read com os
  // mesmos invokes, e a corrida de 3 s (NAS_MS) dentro do localizar.
  const opsDeLeitura = useMemo(
    () => ({
      stat: (p: string) =>
        invoke<Stat>("fs_stat", {
          path: p,
          workspace: currentWorkspaceEnv(),
        }).catch(() => null),
      read: async (p: string) => {
        const res = await invoke<
          | { kind: "text"; content: string }
          | { kind: "binary" }
          | { kind: "toolarge" }
          | { kind: "unreadable"; missing: boolean }
        >("fs_read_file", { path: p, workspace: currentWorkspaceEnv() });
        if (res.kind === "text") return { text: res.content };
        if (res.kind === "unreadable" && res.missing) return null;
        return { binary: true } satisfies Leitura;
      },
    }),
    [],
  );
  // Emenda L5 (auditoria): o clique que resolve depois que a pessoa trocou
  // de aba não abre nada nem mexe no Leitor da outra aba, e de dois cliques
  // seguidos em linhas diferentes vale o último. A vista do clique é o que
  // `listed` guarda (a aba e a sessão que o painel mostra); a vez é um
  // contador — cada clique invalida os que vieram antes dele.
  const cliques = useRef(0);
  const abrirNoLugar = useCallback(
    (
      path: string,
      place: { line?: number | null; anchor?: string },
      id: string,
      key: string,
    ) => {
      // O que o clique viu, e qual clique é este, presos antes da corrida.
      const vista = listed.current;
      const clique = ++cliques.current;
      return localizar(path, place, opsDeLeitura).then((found) => {
        // L5: só o último clique, e só na mesma vista, entra aqui — nem o
        // Leitor da aba em que o painel agora está é tocado.
        if (clique !== cliques.current || vista !== listed.current) return;
        if (found.leitor) {
          setApagados((prev) => new Set(prev).add(key));
          setAviso({ id, texto: "apagado ou movido" });
          setAlvo({ tipo: "item", id });
          return;
        }
        // The file is there: a "apagado" said earlier of this row leaves (T9).
        setApagados((prev) => {
          if (!prev.has(key)) return prev;
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
        onOpenFile(path, found.line ?? undefined);
      });
    },
    [onOpenFile, opsDeLeitura],
  );

  /**
   * O clique de uma linha de edição relocaliza (card 6): o arquivo é pedido
   * (`fs_stat`), lido quando cabe, e o trecho novo é procurado em torno da
   * linha original; o editor abre no ponto de hoje. Arquivo ausente abre o
   * Leitor com o conteúdo da edição e o selo do porquê — destino de rename
   * nunca é inventado. Grande (mais de 1 MB) ou binário abre na linha do dia
   * sem procurar (L1) — o tamanho só se sabe no clique, e o title da linha
   * diz os dois casos. A NAS não segura o painel: corrida de 3 s (NAS_MS).
   */
  const openEdit = useCallback(
    (row: EditRow) => {
      void abrirNoLugar(
        row.path,
        {
          line: row.line,
          ...(row.anchor !== undefined ? { anchor: row.anchor } : {}),
        },
        row.item.id,
        row.key,
      );
    },
    [abrirNoLugar],
  );

  /**
   * O clique numa linha de comando (etapa 4): o mesmo caminho seguro das
   * edições (U8) — um arquivo que sumiu depois abre o Leitor com "apagado",
   * não o editor. O gancho já disse apagado, ou a linha é o "+N arquivos"
   * (U5): nenhum arquivo tem — o Leitor do comando o segura.
   */
  const openCmd = useCallback(
    (row: CmdRow) => {
      if (row.deleted || row.path === "") {
        setAlvo({ tipo: "item", id: row.item.id });
        return;
      }
      void abrirNoLugar(row.path, { line: row.line }, row.item.id, row.key);
    },
    [abrirNoLugar],
  );

  // The binding moved: say so. A re-anchor (the tab's own pane moved to
  // another session, or the person picked one after the transcript went
  // missing) is announced while it is fresh; switching tabs is not one.
  useEffect(() => {
    if (shownTab.current !== scope.tabId) {
      shownTab.current = scope.tabId;
      shownSession.current = pick.session;
      setReanchor(null);
      return;
    }
    if (shownSession.current === pick.session) return;
    const prev = shownSession.current;
    shownSession.current = pick.session;
    if (suppressAviso.current) {
      suppressAviso.current = false;
      return;
    }
    if (pick.why === "amarrada" && prev !== null) setReanchor(pick.session);
  });

  // The aviso is news: it leaves on its own, like a notification.
  useEffect(() => {
    if (reanchor === null) return;
    const timer = window.setTimeout(() => setReanchor(null), AVISO_MS);
    return () => window.clearTimeout(timer);
  }, [reanchor]);

  // The transcript of the bound session is gone: the person chooses the next
  // one from the recent list of the project (never an automatic switch). A
  // session the owner rule gives to another tab is not even offered: the
  // pick only lands when the rule accepts it.
  const openChooser = useCallback(async () => {
    setChoosing(true);
    const cwd = scope.cwd;
    try {
      const res = cwd
        ? await invoke<RecentSession[]>("claude_sessions_recent", {
            cwd,
            limit: 50,
            excludeLive: true,
          })
        : [];
      const livres = await realSessions(res ?? []);
      setCandidates(offeredSessions(livres, scope.tabId, scope.ownerOf));
    } catch {
      setCandidates([]);
    }
  }, [scope.cwd, scope.ownerOf, scope.tabId]);

  const bindCandidate = useCallback(
    (session: string) => {
      suppressAviso.current = true;
      setChoosing(false);
      setCandidates(null);
      const claim = scope.claimSession;
      if (claim !== undefined && scope.activeLeafId !== null) {
        claim({
          leafId: scope.activeLeafId,
          session: session.toLowerCase(),
          proof: "escolha",
        });
      }
    },
    [scope.claimSession, scope.activeLeafId],
  );

  const hidden = done.hidden;
  // Only the empty state centers in the body; with rows, the body is a plain
  // block, or a flex line would squeeze an agent card below its rows.
  const emptyList =
    pick.session === null ||
    view.phase === "idle" ||
    view.phase === "loading" ||
    view.phase === "missing" ||
    view.items.length === 0;
  // Busca do Feito: filtra pelo titulo, setas movem, Enter abre. A busca
  // corre sobre as linhas dos grupos (o recolher não a esconde).
  const matched = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q === "") return null;
    return groups
      .flatMap((g) => g.tops)
      .filter((top) =>
        (top.kind === "row" ? displayTitle(top.item) : top.stage.title)
          .toLowerCase()
          .includes(q),
      );
  }, [groups, query]);
  matchedRef.current = matched ?? [];
  const peekStage =
    peek === null ? null : (stagesAll.find((st) => st.agent === peek) ?? null);
  const peekNota = notaDe(view.notas, names.get(peek ?? "") ?? null);

  // The peek's rows read like the stage body they came from: newest row on
  // top, so a new one lands at the start while the person has not scrolled
  // away from it.
  useEffect(() => {
    const node = peekBodyRef.current;
    if (
      !node ||
      onStageRows(peekFollowRef.current, peekStage !== null) === "stay"
    )
      return;
    node.scrollTop = 0;
  }, [peekStage]);

  const renderTop = (top: TopItem) =>
    top.kind === "row" ? (
      <Row
        key={top.item.id}
        item={top.item}
        background={false}
        now={clock}
        onActivate={activate}
        palette={palette}
      />
    ) : (
      <StageCard
        key={top.stage.agent}
        stage={top.stage}
        name={names.get(top.stage.agent) ?? null}
        nota={notaDe(view.notas, names.get(top.stage.agent) ?? null)}
        owner={
          top.stage.worker?.owner === undefined
            ? undefined
            : (names.get(top.stage.worker.owner) ??
              shortAgent(top.stage.worker.owner))
        }
        now={clock}
        onPeek={() => {
          // A task is one call: what there is to read is its command and its output.
          if (top.stage.worker?.kind === "task") {
            setAlvo({ tipo: "item", id: top.stage.items[0].id });
            return;
          }
          nowFollowRef.current = false;
          followRef.current = false;
          setPeek(top.stage.agent);
        }}
        palette={palette}
      />
    );

  /** One request's group: a header that folds it and names it, rows like today's. */
  const renderGroup = (group: FeitoGroup) => {
    const closed = recolhidos.has(group.key);
    const pedido = group.prompt;
    const hora = (
      <span className={cn("shrink-0 text-[11px] tabular-nums", palette.meta)}>
        <span data-ai-work-clock>
          {formatClock(epochOf(group.ts), clock)}
        </span>
      </span>
    );
    return (
      <div key={group.key} data-ai-work-group={group.key}>
        <div className="flex items-center">
          <button
            type="button"
            data-ai-work-group-fold={closed ? "1" : "0"}
            onClick={() => toggleGroup(group.key)}
            aria-expanded={!closed}
            aria-label={
              closed
                ? `Abrir o grupo de ${group.header}`
                : `Recolher o grupo de ${group.header}`
            }
            title={closed ? "Abrir" : "Recolher"}
            className={cn(
              "flex h-[30px] w-6 shrink-0 cursor-pointer items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary",
              palette.meta,
            )}
          >
            <HugeiconsIcon
              icon={closed ? ArrowRight01Icon : ArrowDown01Icon}
              size={13}
            />
          </button>
          {pedido === undefined ? (
            // T10: with no request read, the header says its name and nothing
            // else — no button that does nothing.
            <span
              data-ai-work-group-header={group.header}
              title={group.header}
              className="flex h-[30px] min-w-0 flex-1 items-center gap-2 truncate px-1.5 text-left text-xs font-medium"
            >
              <span className="min-w-0 flex-1 truncate">{group.header}</span>
              {hora}
            </span>
          ) : (
            <button
              type="button"
              data-ai-work-group-header={group.header}
              onClick={() => activate(pedido, false)}
              title={pedido.title}
              className={cn(
                "flex h-[30px] min-w-0 flex-1 cursor-pointer items-center gap-2 truncate rounded-md px-1.5 text-left text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary",
                palette.title,
              )}
            >
              <span className="min-w-0 flex-1 truncate">{group.header}</span>
              {hora}
            </button>
          )}
        </div>
        {closed ? null : (
          <div className="flex flex-col">{group.tops.map(renderTop)}</div>
        )}
      </div>
    );
  };

  const itemAberto =
    alvo?.tipo === "item"
      ? (view.items.find((i) => i.id === alvo.id) ??
        stagesAll.flatMap((st) => st.items).find((i) => i.id === alvo.id))
      : undefined;
  const lido = (() => {
    if (alvo === null) return null;
    if (alvo.tipo === "item")
      return itemAberto === undefined ? null : leituraDoItem(itemAberto);
    const pedido = facts.lastRequest;
    if (alvo.tipo === "progresso" && pedido?.id !== alvo.pedido) return null;
    return leituraDoCabecalho(alvo.tipo, {
      modelo: facts.model,
      aba: scope.tabTitle ?? "aba",
      pasta: scope.cwd,
      sessao: view.sessionId,
      pedido,
      leitura: requestReading({
        request: pedido,
        nowMs: clock,
      }),
      agora: clock,
    });
  })();
  /** No conversation to show: the reason comes before the empty boxes. */
  const semConversa = pick.session === null || view.phase === "missing";
  const caixa = cn("h-[200px] shrink-0", semConversa && "order-1");

  return (
    <section
      onKeyDown={onPanelKey}
      className={cn(
        "group/painel relative h-full min-h-0 [--spacing:4px]",
        palette.surface,
      )}
      aria-label="AI at Work"
      data-ai-work-phase={view.phase}
      data-ai-work-tab={scope.tabId ?? ""}
      data-ai-work-session={view.sessionId ?? ""}
      data-ai-work-origin={pick.why}
      data-ai-work-mirror={
        mirrorState.ok === null
          ? undefined
          : `${mirrorState.ok ? "ok" : "falha"}:${mirrorState.failures}:${(mirrorState.detail ?? "").slice(0, 140)}`
      }
      data-ai-work-tz={SAO_PAULO_TZ}
      data-ai-work-count={view.items.length}
      data-ai-work-stages={stages.length}
      data-ai-work-altura={altura}
    >
      <div
        ref={rolagemRef}
        tabIndex={-1}
        data-ai-work-scroll=""
        inert={lido !== null || peekStage !== null}
        className={cn(
          "flex h-full min-h-0 flex-col gap-2 overflow-y-auto p-2 outline-none",
          altura !== "baixa" && "scroll-pt-[208px]",
        )}
      >
        <header
          data-ai-work-model={view.model ?? ""}
          data-ai-work-header=""
          className={cn(
            "z-20 -mt-2 flex h-[200px] shrink-0 flex-col px-1 pb-1 pt-2",
            // The strip under it covers the gap to the first box: a list that
            // scrolls ends there, not against the last line of the header.
            altura !== "baixa" &&
              "sticky -top-2 after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-2 after:bg-inherit after:content-['']",
            palette.surface,
          )}
        >
          <div
            data-ai-work-layer="title"
            className="flex h-5 shrink-0 items-center gap-2 overflow-hidden px-1"
          >
            <h1
              className={cn(
                "shrink-0 text-[13px] font-normal",
                palette.titleSoft,
              )}
            >
              AI at Work
            </h1>
            {/* The model's name moved up here, the title's opposite side, near
              the right edge (owner, 22/12) — it used to sit under the
              percent, on the header's last line. It gives way, and the call
              for attention never does: that one stayed on the last line's
              right end (HeaderFacts). */}
            {facts.model !== null ? (
              <button
                type="button"
                data-ai-work-model-name={facts.model}
                title={`Modelo da sessão: ${facts.model}`}
                onClick={() => setAlvo({ tipo: "modelo" })}
                className={cn(
                  "ml-auto min-w-0 truncate rounded-full border px-2 py-px font-mono text-[11px]",
                  FOCO,
                  palette.pill,
                )}
              >
                {facts.model}
              </button>
            ) : null}
          </div>
          <div
            data-ai-work-layer="tab"
            className="mt-4 flex h-[18px] shrink-0 overflow-hidden"
          >
            <button
              type="button"
              data-ai-work-tab-name={scope.tabTitle ?? ""}
              title={scope.cwd ?? ""}
              onClick={() => setAlvo({ tipo: "aba" })}
              className={cn(
                "min-w-0 truncate rounded-md px-1 text-left text-[13px] font-medium leading-[18px]",
                FOCO,
                palette.accent.text,
              )}
            >
              {scope.tabTitle ?? "aba"}
            </button>
            {cavaloTui ? (
              <p
                data-ai-work-cavalo-tui="1"
                className={cn(
                  "min-w-0 flex-1 truncate text-[11px] leading-[18px]",
                  palette.metaSurface,
                )}
              >
                Sessão do Cavalo na outra máquina · painel central vem em card
                próprio (cavalo-painel-central-2026-12-19)
              </p>
            ) : null}
          </div>
          <HeaderFacts
            lastRequest={facts.lastRequest}
            onCloseGate={closeGate}
            onAbrir={setAlvo}
            attention={attention}
            palette={palette}
            now={clock}
            cor={semaforoDaAba.cor}
            motivo={semaforoDaAba.motivo}
          />
        </header>

        {searchOpen ? (
          <input
            data-ai-work-search={query}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSearchIdx(0);
            }}
            placeholder="Buscar no feito (↑↓ Enter Esc)"
            className="shrink-0 rounded-md border border-border bg-card px-2 py-1 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
          />
        ) : null}

        {reanchor !== null ? (
          <p
            data-ai-work-reanchor={reanchor.slice(0, 8)}
            className="flex shrink-0 items-center gap-2 rounded-xl border border-border bg-card px-3 py-1.5 text-[11px] text-foreground"
          >
            <HugeiconsIcon
              icon={Alert01Icon}
              size={13}
              className={cn("mt-px shrink-0", palette.meta)}
            />
            <span className="min-w-0 flex-1">
              Sessão trocada para{" "}
              <span className="font-mono">{reanchor.slice(0, 8)}</span>.
            </span>
            <button
              type="button"
              aria-label="Dispensar o aviso"
              onClick={() => setReanchor(null)}
              className={cn(
                "cursor-pointer text-[11px] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary",
                palette.metaSurface,
              )}
            >
              <HugeiconsIcon icon={Cancel01Icon} size={13} />
            </button>
          </p>
        ) : null}

        {view.phase === "error" ? (
          <p
            className="flex shrink-0 items-start gap-2 break-words rounded-xl border border-border bg-card px-3 py-2 text-[11px] text-foreground"
            role="alert"
          >
            <HugeiconsIcon
              icon={Cancel01Icon}
              size={13}
              className={cn("mt-px shrink-0", palette.error.text)}
            />
            Não consegui ler a sessão: {view.error}
          </p>
        ) : null}
        {view.truncated ? (
          <p className="flex shrink-0 items-center gap-2 break-words rounded-xl border border-border bg-card px-3 py-2 text-[11px] text-foreground">
            <HugeiconsIcon
              icon={Alert01Icon}
              size={13}
              className={cn("shrink-0", palette.meta)}
            />
            Sessão muito longa: mostrando as últimas ações.
          </p>
        ) : null}

        <Section
          title="Requisições"
          count={reqs.length}
          live={reqs.some((r) => r.status === "running")}
          palette={palette}
          name="requisicoes"
          className={caixa}
        >
          {reqs.length === 0 ? (
            <p
              data-ai-work-reqs-empty
              className={cn("px-2 py-1.5 text-[11px]", palette.meta)}
            >
              Nenhuma requisição ainda nesta sessão.
            </p>
          ) : (
            <div className="flex flex-col">
              {reqs.map((item) => (
                <ReqRow
                  key={item.id}
                  item={item}
                  now={clock}
                  onActivate={activate}
                  palette={palette}
                />
              ))}
            </div>
          )}
        </Section>

        <Section
          title="Em segundo plano"
          name="agora"
          count={zones.now.length}
          live={zones.now.some(
            (top) =>
              (top.kind === "stage" ? top.stage : top.item).status ===
              "running",
          )}
          palette={palette}
          zone="now"
          className={caixa}
          bodyRef={nowListRef}
          onBodyScroll={onNowScroll}
        >
          {zones.now.length > 0 ? (
            <div ref={nowContentRef} className="flex flex-col gap-1">
              {zones.now.map(renderTop)}
            </div>
          ) : (
            <p
              data-ai-work-now-empty
              className={cn("px-2 py-1.5 text-[11px]", palette.meta)}
            >
              Nada em andamento
            </p>
          )}
        </Section>

        <Section
          title={emptyList ? undefined : "Feito"}
          count={groups.reduce((n, g) => n + g.tops.length, 0)}
          palette={palette}
          zone="done"
          sectionKey="feito"
          list
          className={cn(
            "flex-1",
            semConversa
              ? "min-h-[220px]"
              : altura === "alta"
                ? "min-h-[132px]"
                : "min-h-[200px]",
          )}
          bodyRef={listRef}
          onBodyScroll={onScroll}
          bodyClassName={emptyList ? "flex flex-col" : undefined}
        >
          {pick.session === null ? (
            scope.tabId === null ? (
              <Empty
                title="Nenhuma aba de terminal aberta."
                palette={palette}
              />
            ) : pick.why === "ambiguous" ? (
              <Empty
                title="Dois painéis com sessão e nenhum focado."
                hint="Clique no painel cuja IA você quer acompanhar."
                palette={palette}
              />
            ) : pick.why === "de-outra-aba" ? (
              <Empty
                title={`Esta conversa é da aba "${scope.cedida?.dona ?? "outra aba"}".`}
                hint={
                  scope.cedida !== null
                    ? `A conversa ${scope.cedida.session.slice(0, 8)} só aparece na aba dona. Abra o claude aqui para esta aba ter a sua.`
                    : "Abra o claude aqui para esta aba ter a sua."
                }
                palette={palette}
              />
            ) : resolving ? (
              <Empty title="Procurando a sessão desta aba…" palette={palette} />
            ) : scope.recomecando && scope.onRecomecar ? (
              <div data-ai-work-recomecando className="flex flex-1 flex-col">
                <Empty
                  title="Começando outra conversa nesta aba."
                  hint="Quando o claude novo abrir, ela aparece aqui."
                  palette={palette}
                />
                <div className="flex flex-col gap-1 px-4 pb-3">
                  <button
                    type="button"
                    data-ai-work-recomecar
                    disabled
                    className="cursor-default self-start rounded-md px-2 py-1 text-[11px] font-medium text-primary opacity-50 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
                  >
                    Começar outra conversa
                  </button>
                </div>
              </div>
            ) : (
              <Empty
                title="Nenhuma sessão nesta aba."
                hint="Sem conversa nos registros do micah e do Claude. Abra o micah ou o claude nesta aba: o que ele fizer aparece aqui."
                palette={palette}
              />
            )
          ) : view.phase === "idle" || view.phase === "loading" ? (
            <Empty title="Lendo a sessão…" palette={palette} />
          ) : view.phase === "missing" ? (
            scope.sessaoVivaDe?.(pick.session) ? (
              <div data-ai-work-nova className="flex flex-1 flex-col">
                <Empty
                  title="Conversa nova nesta aba."
                  hint="O primeiro pedido aparece aqui."
                  palette={palette}
                />
              </div>
            ) : (
            <div data-ai-work-missing className="flex flex-1 flex-col">
              <Empty
                title="A conversa desta aba não foi encontrada em lugar nenhum."
                hint="Pode ter nascido em outra máquina ou ter sido apagada. Nada foi inventado."
                palette={palette}
              />
              <div className="flex flex-col gap-1 px-4 pb-3">
                {scope.recomecarErroDe?.(pick.session) ? (
                  <p
                    data-ai-work-recomecar-erro
                    className={cn("px-1 py-0.5 text-[11px]", palette.meta)}
                  >
                    {scope.recomecarErroDe(pick.session)}
                  </p>
                ) : null}
                {scope.onRecomecar && pick.session !== null ? (
                  <button
                    type="button"
                    data-ai-work-recomecar
                    onClick={() => {
                      if (pick.session !== null) scope.onRecomecar?.(pick.session);
                    }}
                    className="cursor-pointer self-start rounded-md px-2 py-1 text-[11px] font-medium text-primary outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
                  >
                    Começar outra conversa
                  </button>
                ) : null}
                {choosing ? (
                  candidates === null ? (
                    <p className={cn("px-1 py-1 text-[11px]", palette.meta)}>
                      Procurando sessões…
                    </p>
                  ) : candidates.length === 0 ? (
                    <p className={cn("px-1 py-1 text-[11px]", palette.meta)}>
                      Nenhuma outra sessão recente neste projeto.
                    </p>
                  ) : (
                    candidates.slice(0, 12).map((id) => (
                      <button
                        key={id}
                        type="button"
                        data-ai-work-candidate={id}
                        onClick={() => bindCandidate(id)}
                        className={cn(
                          "flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[11px] outline-none transition-colors duration-[var(--dur-base)] hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary",
                          palette.title,
                        )}
                      >
                        <span className="font-mono">{id.slice(0, 8)}</span>
                      </button>
                    ))
                  )
                ) : (
                  <button
                    type="button"
                    onClick={() => void openChooser()}
                    className="cursor-pointer self-start rounded-md px-2 py-1 text-[11px] font-medium text-primary outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
                  >
                    Trocar sessão
                  </button>
                )}
              </div>
            </div>
            )
          ) : view.items.length === 0 ? (
            <Empty title="A sessão ainda não fez nada." palette={palette} />
          ) : (
            <div ref={listContentRef}>
              {pendingNew > 0 && !searchOpen ? (
                <button
                  type="button"
                  data-ai-work-novos={pendingNew}
                  onClick={catchUp}
                  className={cn(
                    "sticky top-0 z-10 mb-1 w-full cursor-pointer rounded-full border border-border px-2 py-1 text-center text-[11px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary",
                    palette.pill,
                  )}
                >
                  {pendingNew} novos
                </button>
              ) : null}
              {groups.length === 0 ? (
                <p className={cn("px-2 py-2 text-[11px]", palette.meta)}>
                  Nada feito ainda nesta sessão.
                </p>
              ) : null}
              {matched !== null
                ? matched.map((top, i) => (
                    <div
                      key={top.kind === "row" ? top.item.id : top.stage.agent}
                      data-ai-work-search-hit={
                        i === searchIdx ? "1" : undefined
                      }
                    >
                      {renderTop(top)}
                    </div>
                  ))
                : done.visible.map(renderGroup)}
              {hidden > 0 ? (
                <button
                  type="button"
                  onClick={() => setShowAll(true)}
                  className={cn(BOTAO_MAIS, palette.meta)}
                >
                  Mostrar as {hidden} ações anteriores
                </button>
              ) : null}
            </div>
          )}
        </Section>

        <Section
          title="Modificações"
          name="modificacoes"
          count={editRows.length}
          palette={palette}
          className={caixa}
        >
          {editRows.length === 0 ? (
            <p
              data-ai-work-changes-empty=""
              className={cn("px-2 py-1.5 text-[11px]", palette.meta)}
            >
              Nenhuma modificação ainda.
            </p>
          ) : (
            <div data-ai-work-changes className="flex flex-col">
              {modVis.map((row) => {
                const gone = apagados.has(row.key);
                // 4e (Z2): o piso de 8 letras é de quem tem mais que isso;
                // nome curto não reserva espaço que não usa.
                const nomeLongo = [...row.name].length > 8;
                // 4d (1): painel de 480 px — o selo "comando" aperta para só
                // o ícone (com title e aria-label) sempre que a linha também
                // tem "autoria incerta", ou quando há mais de dois selos; o
                // texto da autoria incerta nunca aperta.
                const apertado =
                  "comando" in row &&
                  (row.incerta ||
                    1 +
                      (row.created ? 1 : 0) +
                      (row.deleted || gone ? 1 : 0) +
                      (row.incerta ? 1 : 0) +
                      (row.corte ? 1 : 0) >
                      2);
                return (
                  <div
                    key={row.key}
                    data-ai-work-change={row.path}
                    data-ai-work-change-key={row.key}
                    className="mx-0 flex h-[26px] shrink-0 items-center gap-1"
                  >
                    {/* 4c (X1): a linha inteira, nome incluído, é UM botão que
                        abre o editor no ponto de hoje; o Leitor fica para o
                        arquivo apagado e para o "+N arquivos". 4e (Z1-Z3): a
                        ordem de quem cede é por peso de flex-shrink — o
                        "sem commit" primeiro (peso 10000), depois o agente
                        (4 letras, peso 100), e o NOME por último (peso 1),
                        com piso de 8 letras e reticências; números, L, hora e
                        "autoria incerta" nunca cedem. A soma dos pesos é
                        sempre 1 ou mais: nada vaza e nada precisa de
                        habilitador. O vão volta a gap-1 e o recuo a px-1 —
                        o respiro sai do "sem commit", que cede primeiro. */}
                    <button
                      type="button"
                      data-ai-work-change-open={row.line === null ? "—" : row.line}
                      title={
                        "comando" in row
                          ? `mudou durante o comando: ${row.titulo}${
                              row.commit ||
                              row.added === undefined ||
                              row.removed === undefined
                                ? ""
                                : " — total do arquivo desde o último commit"
                            }${row.path === "" ? "" : ` — ${row.path}`}`
                          : row.line === null
                            ? row.why === "sem-referencia"
                              ? `Sem referência no transcript; abre no começo — ${row.path}`
                              : `Sem linha no transcript; procura o trecho (grande ou binário abre no começo) — ${row.path}`
                            : `L${row.line} no dia da edição; procura o lugar de hoje (grande ou binário abre nesta linha) — ${row.path}`
                      }
                      aria-label={
                        "comando" in row && row.path === ""
                          ? `Ler o comando ${row.titulo} às ${formatClock(
                              epochOf(row.ts),
                              clock,
                            )}`
                          : row.line === null
                            ? `Abrir ${row.name}`
                            : `Abrir ${row.name} na linha ${row.line}`
                      }
                      onClick={() =>
                        "comando" in row ? openCmd(row) : openEdit(row)
                      }
                      className={cn(
                        "flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-md px-1 text-[11px] text-foreground outline-none transition-colors duration-[var(--dur-base)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary",
                        palette.chipHover,
                      )}
                    >
                      <span
                        data-ai-work-change-file={row.name}
                        className={cn(
                          nomeLongo
                            ? "min-w-[8ch] shrink truncate"
                            : "shrink-0",
                          "text-left font-mono",
                        )}
                      >
                        {row.name}
                      </span>
                      {"comando" in row ? (
                        <>
                          {row.path !== "" ? (
                            <span
                              className="shrink-0 tabular-nums"
                              data-ai-work-change-line={
                                row.line === null ? "—" : row.line
                              }
                            >
                              {row.line === null ? "—" : `L${row.line}`}
                            </span>
                          ) : null}
                          {row.agente !== undefined ? (
                            <span
                              data-ai-work-cmd-agent={row.agente}
                              className={cn(
                                "min-w-[38px] shrink-[100] truncate rounded-full px-1.5 py-px text-[11px] font-medium",
                                palette.agent.badge,
                              )}
                            >
                              {names.get(row.agente) ?? shortAgent(row.agente)}
                            </span>
                          ) : null}
                          {row.added === undefined || row.removed === undefined ? (
                            <span
                              className={cn(
                                "shrink-0 font-semibold tabular-nums",
                                palette.title,
                              )}
                            >
                              {row.commit ? "" : "sem commit "}?
                            </span>
                          ) : (
                            <>
                              {/* 4e (Z1): sem invólucro — "sem commit", +a e
                                  -b são filhos diretos do botão. Um invólucro
                                  com min-w-0 encolhia e os filhos shrink-0
                                  vazavam por cima dos ícones: na foto s9 da
                                  4d só um "2" aparecia. O "sem commit" cede
                                  primeiro (peso 10000) e é dele o respiro. */}
                              {row.commit ? null : (
                                <span
                                  className={cn(
                                    "min-w-0 shrink-[10000] truncate font-semibold tabular-nums",
                                    palette.meta,
                                  )}
                                >
                                  sem commit
                                </span>
                              )}
                              <span
                                className={cn(
                                  "shrink-0 font-semibold tabular-nums",
                                  palette.chipAdded,
                                )}
                              >
                                +{row.added}
                              </span>
                              <span
                                className={cn(
                                  "shrink-0 font-semibold tabular-nums",
                                  palette.chipRemoved,
                                )}
                              >
                                -{row.removed}
                              </span>
                            </>
                          )}
                          <Selo
                            tone={palette.pill}
                            icon={TerminalIcon}
                            titulo={apertado ? "comando" : undefined}
                          >
                            comando
                          </Selo>
                          {row.created ? (
                            <Selo
                              tone={palette.pill}
                              icon={File01Icon}
                              titulo={apertado ? "novo" : undefined}
                            >
                              novo
                            </Selo>
                          ) : null}
                          {row.deleted || gone ? (
                            <Selo
                              tone={palette.stale.pill}
                              icon={Delete01Icon}
                              titulo={apertado ? "apagado" : undefined}
                            >
                              apagado
                            </Selo>
                          ) : null}
                          {row.incerta ? (
                            <Selo tone={palette.stale.pill} icon={Link01Icon}>
                              autoria incerta
                            </Selo>
                          ) : null}
                          {row.corte ? (
                            <Selo
                              tone={palette.stale.pill}
                              icon={Alert01Icon}
                              titulo={apertado ? "varredura incompleta" : undefined}
                            >
                              varredura incompleta
                            </Selo>
                          ) : null}
                        </>
                      ) : (
                        <>
                          <span
                            className="shrink-0 tabular-nums"
                            data-ai-work-change-line={
                              row.line === null ? "—" : row.line
                            }
                          >
                            {row.line === null ? "—" : `L${row.line}`}
                          </span>
                          {row.item.agent !== undefined ? (
                            <span
                              data-ai-work-row-agent={row.item.agent}
                              className={cn(
                                "min-w-[38px] shrink-[100] truncate rounded-full px-1.5 py-px text-[11px] font-medium",
                                palette.agent.badge,
                              )}
                            >
                              {names.get(row.item.agent) ?? shortAgent(row.item.agent)}
                            </span>
                          ) : null}
                          <span
                            className={cn(
                              "shrink-0 font-semibold tabular-nums",
                              palette.chipAdded,
                            )}
                          >
                            +{row.added}
                          </span>
                          <span
                            className={cn(
                              "shrink-0 font-semibold tabular-nums",
                              palette.chipRemoved,
                            )}
                          >
                            -{row.removed}
                          </span>
                          {row.created ? (
                            <span
                              className={cn("shrink-0 font-medium", palette.chipCreated)}
                            >
                              novo
                            </span>
                          ) : null}
                          {row.why === "sem-referencia" || gone ? (
                            <Selo tone={palette.stale.pill} icon={Delete01Icon}>
                              {gone ? "apagado" : "sem referência"}
                            </Selo>
                          ) : null}
                        </>
                      )}
                      <span
                        className={cn(
                          "ml-auto shrink-0 text-[11px] tabular-nums",
                          palette.meta,
                        )}
                      >
                        <span data-ai-work-clock>
                          {formatClock(epochOf(row.ts), clock)}
                        </span>
                      </span>
                      {/* 4e (Z2): o habilitador de largura zero saiu — com o
                          nome em peso 1 (ou curto e inteiro), a soma dos
                          fatores de encolher é sempre 1 ou mais e o estouro
                          é resolvido sem ele. */}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          {modHidden > 0 ? (
            <button
              type="button"
              onClick={() => setTudoMod(true)}
              className={cn(BOTAO_MAIS, palette.meta)}
            >
              Mostrar as {modHidden} anteriores
            </button>
          ) : null}
        </Section>
      </div>

      {peekStage !== null ? (
        <Leitor
          key={peekStage.agent}
          titulo={peekStage.title}
          data-ai-work-peek={peekStage.agent}
          data-ai-work-peek-name={names.get(peekStage.agent) ?? ""}
          selo={
            <span
              data-ai-work-agent-name={names.get(peekStage.agent) ?? ""}
              className={cn(
                "shrink-0 rounded-full px-1.5 py-px text-[11px] font-medium",
                palette.agent.badge,
              )}
            >
              {names.get(peekStage.agent) ?? shortAgent(peekStage.agent)}
            </span>
          }
          onClose={() => setPeek(null)}
          inert={lido !== null}
          bodyRef={peekBodyRef}
          onBodyScroll={(e) => {
            peekFollowRef.current = e.currentTarget.scrollTop < 24;
          }}
          palette={palette}
          className="z-30"
        >
          {peekNota !== undefined && peekStage.status !== "running" ? (
            <p
              data-ai-work-peek-nota={peekNota.nota}
              className={cn("px-2 pb-2 text-xs break-words", palette.title)}
            >
              Nota do host: {notaTexto(peekNota).slice(5)}
              {peekNota.motivo === undefined ? "" : ` · ${peekNota.motivo}`}
            </p>
          ) : null}
          <PeekRows
            stage={peekStage}
            clock={clock}
            activate={activate}
            palette={palette}
          />
        </Leitor>
      ) : null}
      {lido !== null ? (
        <Leitor
          titulo={lido.titulo}
          data-ai-work-leitor={alvo?.tipo}
          onClose={() => setAlvo(null)}
          palette={palette}
          className="z-40"
          selo={
            aviso !== null && alvo?.tipo === "item" && alvo.id === aviso.id ? (
              <span data-ai-work-leitor-aviso={aviso.texto}>
                <Selo tone={palette.stale.pill} icon={Delete01Icon}>
                  {aviso.texto}
                </Selo>
              </span>
            ) : undefined
          }
        >
          <Blocos leitura={lido} palette={palette} />
          {itemAberto?.backgroundTask?.output ? (
            <SaidaDaTarefa
              path={itemAberto.backgroundTask.output}
              clock={clock}
              palette={palette}
            />
          ) : null}
        </Leitor>
      ) : null}
    </section>
  );
}
