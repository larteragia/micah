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
 * "Sendo feito agora" is 300 px tall, empty or full (owner, 20/12 00:10),
 * and holds what is in execution: the calls still waiting, the sub-agents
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
import type { TabWork } from "@/modules/tabs/lib/tabGlow";
import { useTabWorkStore } from "@/modules/tabs/lib/tabWorkStore";
import { useRequestGatesStore } from "@/modules/ai-work/lib/requestGates";
import { ptyIdForLeaf, useAgentActivityStore } from "@/modules/terminal";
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
  Loading03Icon,
  Notebook01Icon,
  PencilEdit01Icon,
  Robot01Icon,
  Robot02Icon,
  Search01Icon,
  SearchList01Icon,
  SentIcon,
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
import { agentNamesFor } from "./lib/agentNames";
import {
  mergeStages,
  useGlobalWorkersStore,
  useGlobalWorkersWatch,
} from "./lib/globalWorkers";
import { useCavaloMirrorSync } from "./lib/cavaloSync";
import { formatClock, runningFor, SAO_PAULO_TZ } from "./lib/clock";
import { type Stage, shortAgent, stageAction, type WorkItem } from "./lib/fold";
import { headerFacts, REQUEST_STATE } from "./lib/header";
import {
  clipDone,
  displayTitle,
  epochOf,
  newestAskedFirst,
  newestOnTop,
  newestTouchedFirst,
  splitZones,
  type TopItem,
  topKey,
  type Zone,
} from "./lib/layout";
import { realSessions } from "./lib/maintenanceSession";
import { type Palette, type PaletteRole, paletteFor } from "./lib/palette";
import { sectionCollapsed, writeSectionCollapsed } from "./lib/sections";
import { isCavaloTuiTab, projectLabel } from "./lib/sessionPick";
import { onStageRows } from "./lib/stageCard";
import {
  type RecentSession,
  type TabScope,
  useSessionScope,
} from "./lib/useSessionScope";
import { useWorkFeed } from "./lib/useWorkFeed";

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
  error: "erro",
  interrupted: "interrompido",
  stale: "sem atividade",
};

/**
 * The word of an agent whose turn is over while a command of its own is
 * still out in the background: it is in the background, waiting to be woken.
 * It stays in "Sendo feito agora" like one that works.
 */
const STAGE_WAITING = "em segundo plano";

/** "sem atividade há N h": whole hours, said by the row and by the card. */
const staleText = (hours: number | undefined): string =>
  `${STAGE_TEXT.stale} há ${hours ?? 1} h`;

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
        icon={Loading03Icon}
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
  children,
}: {
  tone: string;
  icon: IconSvgElement;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-1.5 py-px text-[11px] font-medium",
        tone,
      )}
    >
      <HugeiconsIcon icon={icon} size={12} />
      {children}
    </span>
  );
}

/** Entrance and exit of a call, short and with secrets masked. */
function Detail({ item, palette }: { item: WorkItem; palette: Palette }) {
  const block = (label: string, text: string): ReactNode =>
    text ? (
      <div className="mt-1.5">
        <div className={cn("text-[11px] font-semibold", palette.meta)}>
          {label}
        </div>
        <pre
          className={cn(
            "mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border/60 p-2 font-mono text-[11px] leading-relaxed text-foreground",
            palette.inset,
          )}
        >
          {text}
        </pre>
      </div>
    ) : null;
  return (
    <div className="px-2 pb-2 pl-10">
      {block("Entrada", item.input)}
      {block("Saída", item.output)}
    </div>
  );
}

/** One action of the session, the same row in a zone and on a stage. */
function Row({
  item,
  open,
  background,
  now,
  onActivate,
  palette,
}: {
  item: WorkItem;
  open: boolean;
  background: boolean;
  /** The clock the times are read against, to know which day is today. */
  now: number;
  onActivate: (item: WorkItem, ctrl: boolean) => void;
  palette: Palette;
}) {
  const expandable = item.kind === "tool" && !item.file;
  const running = item.status === "running";
  const interrupted = item.status === "interrupted";
  const stale = item.status === "stale";
  const rowRef = useRef<HTMLDivElement | null>(null);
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

  // The detail opens under the row: bring the whole of it into view, or
  // a row near the end would open half outside the list.
  useEffect(() => {
    if (open) rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [open]);

  // A row that just landed blinks once: the eye finds the arrival without
  // reading. prefers-reduced-motion turns it off with the class.
  const [fresh, setFresh] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setFresh(false), FLASH_MS);
    return () => window.clearTimeout(timer);
  }, []);

  const timer = running ? runningFor(now - (epochOf(item.ts) ?? now)) : "";

  return (
    <div
      ref={rowRef}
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
        className="flex h-[30px] w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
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
        {stale ? (
          <Selo tone={palette.stale.pill} icon={HourglassIcon}>
            {staleText(item.staleHours)}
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
        {expandable ? (
          <HugeiconsIcon
            icon={open ? ArrowDown01Icon : ArrowRight01Icon}
            size={14}
            className={cn("shrink-0", palette.meta)}
          />
        ) : null}
      </button>
      {open ? <Detail item={item} palette={palette} /> : null}
    </div>
  );
}

/** A sub-agent's stage: a header that folds its rows, which scroll on their own. */
function StageCard({
  stage,
  name,
  now,
  onPeek,
  palette,
}: {
  stage: Stage;
  /** The curated name of the sub-agent (list[hash(id) % N]). */
  name: string | null;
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
        className="flex w-full cursor-pointer items-start gap-2 px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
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
                {staleText(stage.staleHours)}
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
              "flex min-w-0 items-center gap-1.5 text-[11px] tabular-nums",
              palette.meta,
            )}
          >
            {worker?.kind === "task" ? null : (
              <span>{stage.items.length} ações</span>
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
  expanded,
  activate,
  palette,
}: {
  stage: Stage;
  /** The clock the times are read against. */
  clock: number;
  /** The id of the row currently unfolded, if any. */
  expanded: string | null;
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
          open={expanded === item.id}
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
                "ml-auto flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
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
  open,
  now,
  onActivate,
  palette,
}: {
  item: WorkItem;
  open: boolean;
  now: number;
  onActivate: (item: WorkItem, ctrl: boolean) => void;
  palette: Palette;
}) {
  const done = item.status === "done";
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
        className="flex h-[26px] w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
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
              icon={Loading03Icon}
              size={11}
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
          {REQUEST_STATE[item.status] ?? item.status}
        </span>
        <span className={cn("shrink-0 text-[11px] tabular-nums", palette.meta)}>
          <span data-ai-work-clock>{formatClock(epochOf(item.ts), now)}</span>
        </span>
      </button>
      {open ? <Detail item={item} palette={palette} /> : null}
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
      className="flex flex-1 flex-col items-center justify-center gap-1 px-6 py-10 text-center"
      data-ai-work-empty={title}
    >
      <span className="mb-2 flex h-14 w-14 items-center justify-center rounded-full bg-accent">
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

export function AiWorkArea({ active, scope, tabSessions, onOpenFile }: AiWorkAreaProps) {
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
  // A caixa "Em segundo plano" é GLOBAL (card aiwork-caixa-global-segundo-plano):
  // com o painel aberto, os workers ainda rodando de TODAS as outras sessões —
  // as das abas vinculadas e as escritas recentemente, espelho incluído — entram
  // na caixa com o nome do acervo, e saem quando o trabalho acaba. A sessão que
  // o painel segue nunca é agregada: a feed dela a mostra inteira.
  useGlobalWorkersWatch({
    active,
    tabSessions: tabSessions ?? [],
    panelSession: pick.session,
  });
  const globalBySession = useGlobalWorkersStore((s) => s.bySession);
  // The mirror of the Cavalo's TUI is refreshed while the panel is open, and
  // only if the user turned it on; off by default, nothing runs otherwise.
  const mirror = usePreferencesStore((s) => s.aiWorkTuiMirror);

  // Precisa de você: the same source the tab icon reads (agent-signal), so
  // the header says one truth about the tab's agents.
  const phases = useAgentActivityStore((s) => s.phases);
  const attentionPtyIds = useMemo(
    () =>
      scope.visibleLeafIds
        .map((leafId) => ptyIdForLeaf(leafId))
        .filter((id) => id !== null),
    [scope.visibleLeafIds],
  );
  const attention = useMemo(
    () => attentionPtyIds.some((id) => phases[id] === "attention"),
    [attentionPtyIds, phases],
  );
  const mirrorState = useCavaloMirrorSync(active, mirror);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [peek, setPeek] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [searchIdx, setSearchIdx] = useState(0);
  const [pendingNew, setPendingNew] = useState(0);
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
  const items = useMemo(() => feed.items.filter((i) => !i.agent), [feed.items]);
  const stages = feed.stages;
  // The box's cards: the session's own stages first, then the still-running
  // workers of the other sessions (mergeStages cuts a global stage's
  // delegation, so ids per-fold never suppress a local row). A stage id names
  // its card everywhere — two sessions holding the same id wear the same name
  // by the same hash, so one card is the display, either way.
  const stagesAll = useMemo(
    () => mergeStages(stages, globalBySession, pick.session),
    [stages, globalBySession, pick.session],
  );
  // Deterministic names for every card, newest-last stage order.
  const names = useMemo(
    () => agentNamesFor(stagesAll.map((st) => st.agent)),
    [stagesAll],
  );
  const zones = useMemo(() => splitZones(items, stagesAll), [items, stagesAll]);
  // The owner's own asks, the newest on top like every list of the panel
  // (the feed holds them oldest first): each with its honest state in the
  // Requisicoes box.
  const reqs = useMemo(
    () => newestAskedFirst(items.filter((i) => i.kind === "prompt")),
    [items],
  );
  // What the header says of the session: its model and its last request,
  // read off the same rows as the "Requisições" box (lib/header.ts). Decided
  // here, once per change of the rows: nothing in the header sweeps them again
  // (the bar of the estimate reads the clock on its own, O(1) per tick).
  const facts = useMemo(
    () => headerFacts({ model: feed.model, items, sessionId: feed.sessionId }),
    [feed.model, feed.sessionId, items],
  );
  // The owner's gates of the request (card fix-typing-latency-0846): the
  // human closes validação/entrega/teste; the panel never paints 100 while
  // one stands open.
  const gatesByRequest = useRequestGatesStore((s) => s.byRequest);
  const closeGate = useRequestGatesStore((s) => s.closeGate);
  const lastRequestId = facts.lastRequest?.id ?? null;
  const done = useMemo(
    () =>
      showAll
        ? { visible: zones.done, hidden: 0 }
        : clipDone(zones.done, RENDER_LIMIT),
    [zones.done, showAll],
  );
  // The newest thing done is the one on top: it is what a new happening
  // replaces there, and what re-arms the follow of the zone.
  const lastDoneKey = zones.done.length ? topKey(zones.done[0]) : "";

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
  }, [lastDoneKey]);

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
    if (lastDoneKey === "") return;
    if (!followRef.current) setPendingNew((n) => n + 1);
    else setPendingNew(0);
  }, [lastDoneKey]);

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
          setExpanded(top.item.id);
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
      // simples expande o detalhe na própria lista.
      if (ctrl && item.file) {
        onOpenFile(item.file.path, item.file.line);
        return;
      }
      // Opening a detail grows the list below the chosen row: nothing must
      // jump back to the end and push that row out of view.
      followRef.current = false;
      nowFollowRef.current = false;
      setExpanded((current) => (current === item.id ? null : item.id));
    },
    [onOpenFile],
  );

  // A new session starts a new list: nothing of the previous one stays open.
  const listedSession = useRef<string | null>(null);
  useEffect(() => {
    if (listedSession.current === feed.sessionId) return;
    listedSession.current = feed.sessionId;
    setExpanded(null);
    setShowAll(false);
    setPeek(null);
    followRef.current = true;
    nowFollowRef.current = true;
  });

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
  // one from the recent list of the project (never an automatic switch).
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
      setCandidates(await realSessions(res ?? []));
    } catch {
      setCandidates([]);
    }
  }, [scope.cwd]);

  const bindCandidate = useCallback(
    (session: string) => {
      suppressAviso.current = true;
      setChoosing(false);
      setCandidates(null);
      const bind = scope.bindSessao;
      if (scope.tabId !== null && bind)
        bind(scope.tabId, session.toLowerCase());
    },
    [scope.bindSessao, scope.tabId],
  );

  const hidden = done.hidden;
  // Only the empty state centers in the body; with rows, the body is a plain
  // block, or a flex line would squeeze an agent card below its rows.
  const emptyList =
    pick.session === null ||
    feed.phase === "idle" ||
    feed.phase === "loading" ||
    feed.phase === "missing" ||
    feed.items.length === 0;
  // Busca do Feito: filtra pelo titulo, setas movem, Enter abre.
  const matched = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q === "") return null;
    return zones.done.filter((top) =>
      (top.kind === "row" ? displayTitle(top.item) : top.stage.title)
        .toLowerCase()
        .includes(q),
    );
  }, [zones.done, query]);
  matchedRef.current = matched ?? [];
  const peekStage =
    peek === null ? null : (stagesAll.find((st) => st.agent === peek) ?? null);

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
        open={expanded === top.item.id}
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
        now={clock}
        onPeek={() => {
          nowFollowRef.current = false;
          followRef.current = false;
          setPeek(top.stage.agent);
        }}
        palette={palette}
      />
    );

  return (
    <section
      onKeyDown={onPanelKey}
      className={cn(
        "relative flex h-full min-h-0 flex-col gap-2 overflow-y-auto p-2",
        palette.surface,
      )}
      aria-label="AI at Work"
      data-ai-work-phase={feed.phase}
      data-ai-work-tab={scope.tabId ?? ""}
      data-ai-work-session={feed.sessionId ?? ""}
      data-ai-work-origin={pick.why}
      data-ai-work-mirror={
        mirrorState.ok === null
          ? undefined
          : `${mirrorState.ok ? "ok" : "falha"}:${mirrorState.failures}:${(mirrorState.detail ?? "").slice(0, 140)}`
      }
      data-ai-work-tz={SAO_PAULO_TZ}
      data-ai-work-count={feed.items.length}
      data-ai-work-stages={stages.length}
    >
      <header
        data-ai-work-model={feed.model ?? ""}
        data-ai-work-header=""
        className={cn(
          "sticky top-0 z-10 -mt-2 flex h-[200px] shrink-0 flex-col gap-0.5 px-1 pb-1 pt-2",
          palette.surface,
        )}
      >
        <div
          data-ai-work-layer="title"
          className="flex h-8 shrink-0 items-center gap-2 overflow-hidden px-1"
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
            <span
              data-ai-work-model-name={facts.model}
              title={`Modelo da sessão: ${facts.model}`}
              className={cn(
                "ml-auto min-w-0 truncate rounded-full border px-2 py-px font-mono text-[11px]",
                palette.pill,
              )}
            >
              {facts.model}
            </span>
          ) : null}
        </div>
        <div
          data-ai-work-layer="tab"
          className="flex h-10 shrink-0 flex-col justify-center gap-0.5 overflow-hidden"
        >
          <span
            data-ai-work-tab-name={scope.tabTitle ?? ""}
            className={cn(
              "truncate text-[13px] font-medium",
              palette.accent.text,
            )}
            title={scope.cwd ?? ""}
          >
            {scope.tabTitle ?? "aba"}
          </span>
          {cavaloTui ? (
            <p
              data-ai-work-cavalo-tui="1"
              className={cn("truncate text-[11px]", palette.metaSurface)}
            >
              Sessão do Cavalo no santiago · painel central vem em card próprio
              (cavalo-painel-central-2026-12-19)
            </p>
          ) : null}
        </div>
        <HeaderFacts
          lastRequest={facts.lastRequest}
          gates={lastRequestId === null ? null : gatesByRequest[lastRequestId] ?? null}
          onCloseGate={(id, gate) => closeGate(id, gate)}
          attention={attention}
          palette={palette}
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
          className="shrink-0 rounded-md border border-border bg-card px-2 py-1 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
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
              "cursor-pointer text-[11px] outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
              palette.metaSurface,
            )}
          >
            <HugeiconsIcon icon={Cancel01Icon} size={13} />
          </button>
        </p>
      ) : null}

      {feed.phase === "error" ? (
        <p
          className="flex shrink-0 items-start gap-2 break-words rounded-xl border border-border bg-card px-3 py-2 text-[11px] text-foreground"
          role="alert"
        >
          <HugeiconsIcon
            icon={Cancel01Icon}
            size={13}
            className={cn("mt-px shrink-0", palette.error.text)}
          />
          Não consegui ler a sessão: {feed.error}
        </p>
      ) : null}
      {feed.truncated ? (
        <p className="flex shrink-0 items-center gap-2 break-words rounded-xl border border-border bg-card px-3 py-2 text-[11px] text-foreground">
          <HugeiconsIcon
            icon={Alert01Icon}
            size={13}
            className={cn("shrink-0", palette.meta)}
          />
          Sessão muito longa: mostrando as últimas ações.
        </p>
      ) : null}

      {pick.session !== null ? (
        <Section
          title="Requisições"
          count={reqs.length}
          live={reqs.some((r) => r.status === "running")}
          palette={palette}
          sectionKey="requisicoes"
          className="max-h-[200px] shrink-0"
          bodyClassName={reqs.length === 0 ? "flex flex-col" : undefined}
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
                  open={expanded === item.id}
                  now={clock}
                  onActivate={activate}
                  palette={palette}
                />
              ))}
            </div>
          )}
        </Section>
      ) : null}

      <Section
        title="Em segundo plano"
        name="agora"
        count={zones.now.length}
        live={zones.now.length > 0}
        palette={palette}
        zone="now"
        className="h-[300px] shrink-0"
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
        count={zones.done.length}
        palette={palette}
        zone="done"
        sectionKey="feito"
        list
        className="min-h-[88px] flex-1"
        bodyRef={listRef}
        onBodyScroll={onScroll}
        bodyClassName={emptyList ? "flex flex-col" : undefined}
      >
        {pick.session === null ? (
          scope.tabId === null ? (
            <Empty title="Nenhuma aba de terminal aberta." palette={palette} />
          ) : pick.why === "ambiguous" ? (
            <Empty
              title="Dois painéis com sessão e nenhum focado."
              hint="Clique no painel cuja IA você quer acompanhar."
              palette={palette}
            />
          ) : resolving ? (
            <Empty title="Procurando a sessão desta aba…" palette={palette} />
          ) : (
            <Empty
              title={
                scope.cwd
                  ? `Nenhuma sessão neste projeto (${projectLabel(scope.cwd)}).`
                  : "Nenhuma sessão nesta aba."
              }
              hint="Sem conversa nos registros do micah e do Claude. Abra o micah ou o claude nesta aba: o que ele fizer aparece aqui."
              palette={palette}
            />
          )
        ) : feed.phase === "idle" || feed.phase === "loading" ? (
          <Empty title="Lendo a sessão…" palette={palette} />
        ) : feed.phase === "missing" ? (
          <div data-ai-work-missing className="flex flex-1 flex-col">
            <Empty
              title="O transcript dessa sessão não existe mais."
              hint="A aba continua amarrada a ela; nada é trocado sem você pedir."
              palette={palette}
            />
            <div className="flex flex-col gap-1 px-4 pb-3">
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
                        "flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[11px] outline-none transition-colors duration-[var(--dur-base)] hover:bg-accent focus-visible:ring-2 focus-visible:ring-primary/40",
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
                  className="cursor-pointer self-start rounded-md px-2 py-1 text-[11px] font-medium text-primary outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  Trocar sessão
                </button>
              )}
            </div>
          </div>
        ) : feed.items.length === 0 ? (
          <Empty title="A sessão ainda não fez nada." palette={palette} />
        ) : (
          <div ref={listContentRef}>
            {pendingNew > 0 && !searchOpen ? (
              <button
                type="button"
                data-ai-work-novos={pendingNew}
                onClick={catchUp}
                className={cn(
                  "sticky top-0 z-10 mb-1 w-full cursor-pointer rounded-full border border-border px-2 py-1 text-center text-[11px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
                  palette.pill,
                )}
              >
                {pendingNew} novos
              </button>
            ) : null}
            {zones.done.length === 0 ? (
              <p className={cn("px-2 py-2 text-[11px]", palette.meta)}>
                Nada feito ainda nesta sessão.
              </p>
            ) : null}
            {matched !== null
              ? matched.map((top, i) => (
                  <div
                    key={top.kind === "row" ? top.item.id : top.stage.agent}
                    data-ai-work-search-hit={i === searchIdx ? "1" : undefined}
                  >
                    {renderTop(top)}
                  </div>
                ))
              : done.visible.map(renderTop)}
            {hidden > 0 ? (
              <button
                type="button"
                onClick={() => setShowAll(true)}
                className={cn(
                  "mt-1 w-full cursor-pointer rounded-md px-2 py-1.5 text-left text-[11px] font-medium outline-none transition-colors duration-[var(--dur-base)] hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/40",
                  palette.meta,
                )}
              >
                Mostrar as {hidden} ações anteriores
              </button>
            ) : null}
          </div>
        )}
      </Section>

      {feed.changes.length > 0 ? (
        <Section
          title="Modificações"
          sectionKey="modificacoes"
          count={feed.changes.length}
          live={false}
          palette={palette}
          className="max-h-[200px] shrink-0"
        >
          <div
            data-ai-work-changes
            className="flex max-h-[164px] flex-wrap gap-1.5 overflow-y-auto px-1 py-1.5"
          >
            {newestTouchedFirst(feed.changes).map((file) => (
              <button
                key={file.path}
                type="button"
                data-ai-work-change={file.path}
                title={file.path}
                onClick={() => onOpenFile(file.path, file.last.file?.line)}
                className={cn(
                  "flex h-6 min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-[11px] text-foreground outline-none transition-colors duration-[var(--dur-base)] focus-visible:ring-2 focus-visible:ring-primary/40",
                  palette.chip,
                  palette.chipHover,
                )}
              >
                <span className="truncate font-mono">{file.name}</span>
                <span
                  className={cn(
                    "shrink-0 font-semibold tabular-nums",
                    palette.chipAdded,
                  )}
                >
                  +{file.added}
                </span>
                <span
                  className={cn(
                    "shrink-0 font-semibold tabular-nums",
                    palette.chipRemoved,
                  )}
                >
                  -{file.removed}
                </span>
                {file.created ? (
                  <span
                    className={cn("shrink-0 font-medium", palette.chipCreated)}
                  >
                    novo
                  </span>
                ) : null}
              </button>
            ))}
          </div>
        </Section>
      ) : null}

      {peekStage !== null ? (
        <aside
          data-ai-work-peek={peekStage.agent}
          data-ai-work-peek-name={names.get(peekStage.agent) ?? ""}
          className={cn(
            "absolute inset-y-0 right-0 z-20 flex w-[300px] max-w-[85%] flex-col rounded-xl border border-border bg-card",
          )}
        >
          <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border px-3">
            <span
              data-ai-work-agent-name={names.get(peekStage.agent) ?? ""}
              className={cn(
                "shrink-0 rounded-full px-1.5 py-px text-[11px] font-medium",
                palette.agent.badge,
              )}
            >
              {names.get(peekStage.agent) ?? shortAgent(peekStage.agent)}
            </span>
            <span className="min-w-0 flex-1 truncate text-[11px] font-semibold text-foreground">
              {peekStage.title}
            </span>
            <button
              type="button"
              aria-label="Fechar a visualização"
              onClick={() => setPeek(null)}
              className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              <HugeiconsIcon icon={Cancel01Icon} size={13} />
            </button>
          </div>
          <div
            ref={peekBodyRef}
            onScroll={(e) => {
              const node = e.currentTarget;
              peekFollowRef.current = node.scrollTop < 24;
            }}
            className={cn(
              "min-h-0 flex-1 overflow-y-auto px-1.5 py-1",
              palette.inset,
            )}
          >
            <PeekRows
              stage={peekStage}
              clock={clock}
              expanded={expanded}
              activate={activate}
              palette={palette}
            />
          </div>
        </aside>
      ) : null}
    </section>
  );
}
