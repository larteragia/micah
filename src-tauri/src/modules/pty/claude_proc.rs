//! The Claude Code CLI running in the foreground of a pane: which session it
//! drives and where it writes it.
//!
//! A pane carries the id of "the Claude session living in it" (its anchor),
//! and AI at Work follows it over anything on disk. The shell function that
//! launches `claude` announces that id; a launcher that calls the binary
//! itself (a wrapper script) announces nothing, and the anchor outlives the
//! CLI on purpose. So a pane can stay anchored to a conversation it no longer
//! runs while another one answers in it. The process at the terminal is the
//! one fact that cannot go stale: the session the harness's registry says it
//! drives (`driving`: it follows a `/clear` and a resume), the session named on
//! its command line, else whatever it has written since it started, under its
//! own config dir. The last one is a guess, and a session a tool launched in
//! the same folder beats it: measured 21/12, the panel of a tab followed the
//! transcript of an auditor a sub-agent had launched there, and its two
//! background agents were gone from the box.

use std::collections::{HashMap, HashSet, VecDeque};
use std::io::Read;
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::agent_detect::is_uuid;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ClaudeProcess {
    pub pid: u32,
    /// Session named on the command line (`--resume`, `--session-id`); none
    /// when the CLI picks its own. What the process was told at its start: it
    /// says nothing of a session resumed inside the TUI since.
    pub session: Option<String>,
    /// The session the harness says the process drives now: `sessionId` of its
    /// registry `<config>/sessions/<pid>.json`, read only when the line is
    /// this process's (`registry_driving`). None when the harness writes none.
    /// It feeds what the panel follows, never what is trusted: the trust of a
    /// folder is still decided by the command line alone.
    pub driving: Option<String>,
    /// `CLAUDE_CONFIG_DIR` of the process: its transcripts live under
    /// `<config_dir>/projects`.
    pub config_dir: Option<String>,
    /// When the process started, in epoch milliseconds.
    pub started_ms: u64,
}

impl ClaudeProcess {
    /// The session the process drives now: what the harness's registry says,
    /// else what its command line named. One order for every reader (the
    /// claims of the live claudes, the anchor of a tmux pane).
    pub fn drives(&self) -> Option<&str> {
        self.driving.as_deref().or(self.session.as_deref())
    }
}

fn program_name(arg: &str) -> &str {
    arg.trim_matches('"').rsplit(['/', '\\']).next().unwrap_or("")
}

/// `-p` / `--print`: one answer and exit. Not a conversation to follow.
fn is_headless(args: &[String]) -> bool {
    args.iter()
        .skip(1)
        .take_while(|a| a.as_str() != "--")
        .any(|a| a == "-p" || a == "--print")
}

/// Flags and subcommands that answer and exit: no session is ever written.
fn is_brief(args: &[String]) -> bool {
    args.iter()
        .skip(1)
        .take_while(|a| a.as_str() != "--")
        .any(|a| {
            matches!(
                a.as_str(),
                "-v"
                    | "--version"
                    | "-h"
                    | "--help"
                    | "mcp"
                    | "doctor"
                    | "plugin"
                    | "install"
                    | "update"
                    | "auth"
                    | "project"
                    | "setup-token"
                    | "import"
                    | "gateway"
            )
        })
}

/// The Claude Code CLI as a program: the `claude` binary, or node running its
/// `cli.js`, in any mode.
fn is_cli_program(args: &[String]) -> bool {
    let Some(first) = args.first() else {
        return false;
    };
    let name = program_name(first);
    name == "claude"
        || (name.starts_with("node")
            && args.iter().skip(1).any(|a| {
                a.contains("claude-code") && (a.ends_with("cli.js") || a.ends_with("cli.mjs"))
            }))
}

/// The interactive Claude Code CLI: the `claude` program, or node running
/// its `cli.js`. PTY output is untrusted, and so is a command line: this
/// only decides whether to read further, never what reaches a shell.
pub(crate) fn is_claude_cmdline(args: &[String]) -> bool {
    is_cli_program(args) && !is_headless(args) && !is_brief(args)
}

/// A Claude Code CLI that could be an executor: the headless `-p` run counts
/// here, since that is how a tool launches one. Subcommands that answer and
/// exit are still not one.
pub(crate) fn is_executor_cmdline(args: &[String]) -> bool {
    is_cli_program(args) && !is_brief(args)
}

/// An AI session a tool of some session launched to work on its own: the
/// Claude Code CLI (headless or not) born under a tool of another session.
/// Found by the harness's own marks, never by a guess over directories and
/// clocks: every process a tool spawns carries the session it came from in
/// its environment, and the harness keeps a registry of the session each live
/// CLI drives.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ClaudeExecutor {
    pub pid: u32,
    /// When the process started, in epoch milliseconds.
    pub started_ms: u64,
    /// The session it drives: named on its command line, else read from the
    /// harness's registry. None when neither says.
    pub session: Option<String>,
    /// `CLAUDE_CONFIG_DIR` of the process; None is the default `~/.claude`.
    pub config_dir: Option<String>,
    /// cwd from `/proc/<pid>/cwd`; None when the read fails.
    pub cwd: Option<String>,
    /// The session whose tool launched it: `CLAUDE_CODE_SESSION_ID` in the
    /// environment of the process or of an ancestor. Always Some: a CLI
    /// without it is a pane's own, not an executor.
    pub launcher: String,
    /// `-p` / `--print`: one answer and exit.
    pub headless: bool,
}

/// A Claude Code CLI alive now, and the session it drives.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LiveDriver {
    pub session: String,
    /// When the process started, in epoch milliseconds: what the session did
    /// before it was done by a process that is gone.
    pub started_ms: u64,
    /// Births of the tool shells right under it that write to no task file: a
    /// Monitor writes to a pipe, and a command may send its output elsewhere.
    pub shells: Vec<u64>,
}

/// A command of the harness some process still writes the output file of.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LiveTask {
    pub id: String,
    /// The session the CLI that launched it drives now, else the one named in
    /// the command's own environment.
    pub session: Option<String>,
    pub started_ms: u64,
    /// The CLI holds the file open too: its turn waits for this command.
    pub foreground: bool,
}

/// What the live system proves about the work of the sessions of this machine.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct LiveWork {
    /// False where processes cannot be read: absence then proves nothing.
    pub known: bool,
    /// When the look began, in epoch milliseconds: what was launched after it
    /// is not in it, and its absence proves nothing.
    pub at_ms: u64,
    /// Some CLI is alive and nothing says which session it drives.
    pub unnamed: bool,
    pub drivers: Vec<LiveDriver>,
    pub tasks: Vec<LiveTask>,
}

/// The id of a background task, from the file its command writes to:
/// `<tmp>/claude-<uid>/<project>/<session>/tasks/<id>.output`. The session in
/// that path is the one the CLI was born with, not the one it drives now
/// (measured 24/12: 98 of 457 differ), so only the id is read.
pub(crate) fn task_of_path(path: &str) -> Option<&str> {
    let path = path.strip_suffix(" (deleted)").unwrap_or(path);
    let (dir, file) = path.rsplit_once('/')?;
    let id = file.strip_suffix(".output")?;
    (dir.ends_with("/tasks")
        && dir.contains("/claude-")
        && (1..=64).contains(&id.len())
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'))
    .then_some(id)
}

/// The session a tool's environment says it came from: `CLAUDE_CODE_SESSION_ID`,
/// when it names a session. The harness writes it into every process a tool
/// spawns (measured 20/12 in the environment of a shell of the Bash tool and
/// of an executor two levels below it).
pub(crate) fn launcher_in(env: &[Vec<u8>]) -> Option<String> {
    env.iter()
        .find_map(|word| word.strip_prefix(b"CLAUDE_CODE_SESSION_ID="))
        .map(|value| String::from_utf8_lossy(value).into_owned())
        .filter(|value| is_uuid(value))
        .map(|value| value.to_ascii_lowercase())
}

/// How many ancestors are read looking for the session that launched a
/// process: a launcher that wipes its own environment is still under the
/// tool's shell, a few levels up.
const MAX_ANCESTORS: usize = 24;
/// Bound of a registry line: it is a few hundred bytes.
const REGISTRY_SNIFF: u64 = 8192;

/// `sessionId` of a line of the harness's registry, `<config>/sessions/<pid>.json`,
/// when it names a session.
pub(crate) fn registry_session(bytes: &[u8]) -> Option<String> {
    let value: serde_json::Value = serde_json::from_slice(bytes).ok()?;
    registry_value_session(&value)
}

fn registry_value_session(value: &serde_json::Value) -> Option<String> {
    value
        .get("sessionId")
        .and_then(|s| s.as_str())
        .filter(|s| is_uuid(s))
        .map(|s| s.to_ascii_lowercase())
}

/// The registry line of `pid` under its own bound: `None` when there is none
/// or when it is not the size of a registry line.
fn registry_line(config_dir: &Path, pid: u32) -> Option<Vec<u8>> {
    let mut file = std::fs::File::open(config_dir.join("sessions").join(format!("{pid}.json"))).ok()?;
    let mut buf = Vec::new();
    (&mut file)
        .take(REGISTRY_SNIFF + 1)
        .read_to_end(&mut buf)
        .ok()?;
    (buf.len() as u64 <= REGISTRY_SNIFF).then_some(buf)
}

fn registry_session_of(config_dir: &Path, pid: u32) -> Option<String> {
    registry_line(config_dir, pid).and_then(|bytes| registry_session(&bytes))
}

/// `sessionId` of the registry line of `pid` when the line is the one of the
/// process whose start time, in clock ticks, is `start_ticks`: the line's own
/// `procStart` (measured 21/12 on 2.1.354: equal to field 22 of
/// `/proc/<pid>/stat` in every live line) is that, or the line says none. A
/// line that names another start was left by an earlier process that had the
/// same pid: it is another's, and names nothing here.
fn registry_driving(config_dir: &Path, pid: u32, start_ticks: u64) -> Option<String> {
    let bytes = registry_line(config_dir, pid)?;
    let value: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    match value
        .get("procStart")
        .and_then(|p| p.as_str())
        .and_then(|s| s.parse::<u64>().ok())
    {
        Some(written) if written != start_ticks => None,
        _ => registry_value_session(&value),
    }
}

/// The session the command line names. `--resume` and `--session-id` take
/// the next argument or `=value`; a value that is not a session id (the
/// picker, a name) is skipped, not trusted. Anything after `--` is a prompt.
pub(crate) fn session_arg(args: &[String]) -> Option<String> {
    let lower_uuid = |v: &str| is_uuid(v).then(|| v.to_ascii_lowercase());
    let mut expects_id = false;
    for arg in args.iter().skip(1) {
        if arg == "--" {
            break;
        }
        if expects_id {
            expects_id = false;
            if let Some(session) = lower_uuid(arg) {
                return Some(session);
            }
            continue;
        }
        if arg == "--resume" || arg == "--session-id" || arg == "-r" {
            expects_id = true;
        } else if let Some(session) = arg
            .strip_prefix("--resume=")
            .and_then(lower_uuid)
            .or_else(|| arg.strip_prefix("--session-id=").and_then(lower_uuid))
        {
            return Some(session);
        }
    }
    None
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ProcRow {
    pid: u32,
    ppid: u32,
    /// Start time, in clock ticks since boot (field 22 of `/proc/<pid>/stat`).
    start_ticks: u64,
}

/// `/proc/<pid>/stat`: the program name sits in parentheses and may hold
/// spaces; after it come `state ppid pgrp ...`, the start time 20 fields on.
fn parse_stat(stat: &str) -> Option<ProcRow> {
    let (pid, rest) = stat.split_once(' ')?;
    let after = rest.rsplit_once(')')?.1;
    let mut fields = after.split_whitespace();
    fields.next()?;
    let ppid = fields.next()?.parse::<u32>().ok()?;
    let start_ticks = fields.nth(17)?.parse::<u64>().ok()?;
    Some(ProcRow {
        pid: pid.parse().ok()?,
        ppid,
        start_ticks,
    })
}

/// What only the live system knows about a process; injected so the search
/// is tested without a `/proc`.
struct ProcessFacts {
    args: Vec<String>,
    config_dir: Option<String>,
    /// Where the harness keeps the registry of the process's own config dir:
    /// its `CLAUDE_CONFIG_DIR`, else the default `~/.claude`. None when there
    /// is no home to read it from.
    registry_dir: Option<PathBuf>,
}

/// How much of a process tree is walked: the CLI sits right under the job
/// that launched it; a tool's own children are nobody's session.
const MAX_WALKED: usize = 64;

/// The interactive Claude of the tree rooted at `leader`, the one nearest
/// the root: a wrapper script is the root and the CLI its child, while a
/// `claude -p` a tool spawned runs deeper and is headless anyway.
fn claude_in_tree(
    table: &[ProcRow],
    leader: u32,
    boot_ms: u64,
    tick_ms: u64,
    facts: impl Fn(u32) -> Option<ProcessFacts>,
) -> Option<ClaudeProcess> {
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for row in table {
        children.entry(row.ppid).or_default().push(row.pid);
    }
    for kids in children.values_mut() {
        kids.sort_unstable();
    }
    let mut queue = VecDeque::from([leader]);
    let mut seen: HashSet<u32> = HashSet::new();
    while let Some(pid) = queue.pop_front() {
        if !seen.insert(pid) {
            continue;
        }
        if seen.len() > MAX_WALKED {
            break;
        }
        let Some(row) = table.iter().find(|r| r.pid == pid) else {
            continue;
        };
        if let Some(facts) = facts(pid) {
            if is_claude_cmdline(&facts.args) {
                return Some(ClaudeProcess {
                    pid,
                    session: session_arg(&facts.args),
                    driving: facts
                        .registry_dir
                        .as_deref()
                        .and_then(|dir| registry_driving(dir, pid, row.start_ticks)),
                    config_dir: facts.config_dir,
                    started_ms: boot_ms + row.start_ticks * tick_ms,
                });
            }
        }
        if let Some(kids) = children.get(&pid) {
            queue.extend(kids.iter().copied());
        }
    }
    None
}

#[cfg(target_os = "linux")]
mod linux {
    use std::collections::{HashMap, HashSet};
    use std::os::unix::fs::MetadataExt;
    use std::path::{Path, PathBuf};
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::{
        ClaudeExecutor, ClaudeProcess, LiveDriver, LiveTask, LiveWork, MAX_ANCESTORS, ProcessFacts,
        ProcRow, claude_in_tree, is_executor_cmdline, is_headless, launcher_in, parse_stat,
        registry_driving, registry_session_of, session_arg, task_of_path,
    };
    use crate::modules::pty::aba;

    /// Every process of this user: nobody else's command line can be read.
    fn proc_table() -> Vec<ProcRow> {
        let mut out = Vec::new();
        let Ok(entries) = std::fs::read_dir("/proc") else {
            return out;
        };
        let uid = unsafe { libc::getuid() };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(name) = name.to_str() else {
                continue;
            };
            if name.is_empty() || !name.bytes().all(|b| b.is_ascii_digit()) {
                continue;
            }
            if !std::fs::metadata(entry.path()).is_ok_and(|m| m.uid() == uid) {
                continue;
            }
            if let Ok(stat) = std::fs::read_to_string(entry.path().join("stat")) {
                if let Some(row) = parse_stat(&stat) {
                    out.push(row);
                }
            }
        }
        out
    }

    /// The NUL-separated words of a `/proc/<pid>/<file>`: the command line
    /// or the environment.
    fn words(path: &Path) -> Vec<Vec<u8>> {
        std::fs::read(path)
            .unwrap_or_default()
            .split(|b| *b == 0)
            .filter(|w| !w.is_empty())
            .map(<[u8]>::to_vec)
            .collect()
    }

    fn cmdline_of(pid: u32) -> Option<Vec<String>> {
        let args: Vec<String> = words(&Path::new("/proc").join(pid.to_string()).join("cmdline"))
            .iter()
            .map(|w| String::from_utf8_lossy(w).into_owned())
            .collect();
        (!args.is_empty()).then_some(args)
    }

    fn config_dir_of(pid: u32) -> Option<String> {
        words(&Path::new("/proc").join(pid.to_string()).join("environ"))
            .iter()
            .find_map(|w| w.strip_prefix(b"CLAUDE_CONFIG_DIR="))
            .filter(|v| !v.is_empty())
            .map(|v| String::from_utf8_lossy(v).into_owned())
    }

    fn facts(pid: u32) -> Option<ProcessFacts> {
        let args = cmdline_of(pid)?;
        let config_dir = config_dir_of(pid);
        Some(ProcessFacts {
            args,
            registry_dir: Some(
                config_dir
                    .clone()
                    .map(PathBuf::from)
                    .or_else(|| dirs::home_dir().map(|home| home.join(".claude")))?,
            ),
            config_dir,
        })
    }

    /// The session whose tool the process was born under: the mark in its own
    /// environment, else in the nearest ancestor that carries it. A launcher
    /// may wipe its own environment (`env -i`); the tool's shell above it
    /// never does. The walk ends at a process that is not this user's.
    fn launcher_of(by_pid: &HashMap<u32, ProcRow>, mut pid: u32) -> Option<String> {
        for _ in 0..MAX_ANCESTORS {
            let found = launcher_in(&words(&Path::new("/proc").join(pid.to_string()).join("environ")));
            if found.is_some() {
                return found;
            }
            let parent = by_pid.get(&pid)?.ppid;
            if parent == 0 {
                return None;
            }
            pid = parent;
        }
        None
    }

    /// Every AI session a tool launched, alive right now, over one `/proc`
    /// walk: each Claude Code CLI of this user that carries a launching
    /// session in its ancestry.
    pub(crate) fn executors() -> Vec<ClaudeExecutor> {
        let table = proc_table();
        let (boot_ms, tick_ms) = clock();
        let by_pid: HashMap<u32, ProcRow> =
            table.iter().map(|row| (row.pid, *row)).collect();
        table
            .iter()
            .filter_map(|row| {
                // The command line is read first: only a CLI is worth an environment.
                let args = cmdline_of(row.pid)?;
                if !is_executor_cmdline(&args) {
                    return None;
                }
                let launcher = launcher_of(&by_pid, row.pid)?;
                let config_dir = config_dir_of(row.pid).or_else(|| {
                    dirs::home_dir().map(|h| h.join(".claude").to_string_lossy().into_owned())
                });
                let session = session_arg(&args)
                    .or_else(|| config_dir.as_deref().and_then(|dir| registry_session_of(Path::new(dir), row.pid)));
                Some(ClaudeExecutor {
                    pid: row.pid,
                    started_ms: boot_ms + row.start_ticks * tick_ms,
                    session,
                    config_dir,
                    cwd: cwd_of(row.pid),
                    launcher,
                    headless: is_headless(&args),
                })
            })
            .collect()
    }

    /// The task files a process has open, among the descriptors asked for.
    fn task_files(pid: u32, wanted: impl Fn(u32) -> bool) -> Vec<String> {
        let Ok(entries) = std::fs::read_dir(format!("/proc/{pid}/fd")) else {
            return Vec::new();
        };
        entries
            .flatten()
            .filter(|e| e.file_name().to_str().and_then(|n| n.parse().ok()).is_some_and(&wanted))
            .filter_map(|e| std::fs::read_link(e.path()).ok())
            .filter_map(|path| task_of_path(path.to_str()?).map(str::to_string))
            .collect()
    }

    /// The CLIs alive, the session each drives, and the commands still out
    /// under them, over one `/proc` walk. A command is alive while a process
    /// has its output file as stdout or stderr: the shell the harness starts
    /// for it holds both until it ends.
    pub(crate) fn live_work() -> LiveWork {
        let at_ms = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
        let table = proc_table();
        if table.is_empty() {
            return LiveWork::default();
        }
        let (boot_ms, tick_ms) = clock();
        let born = |row: &ProcRow| boot_ms + row.start_ticks * tick_ms;
        let mut out = LiveWork { known: true, at_ms, ..LiveWork::default() };
        // By pid: where each CLI is in `out.drivers`, when its session is known.
        let mut clis: HashMap<u32, Option<usize>> = HashMap::new();
        let mut waited: HashSet<String> = HashSet::new();
        for row in &table {
            let Some(facts) = facts(row.pid).filter(|f| is_executor_cmdline(&f.args)) else {
                continue;
            };
            waited.extend(task_files(row.pid, |fd| fd > 2));
            let session = facts
                .registry_dir
                .as_deref()
                .and_then(|dir| registry_driving(dir, row.pid, row.start_ticks))
                .or_else(|| session_arg(&facts.args));
            out.unnamed |= session.is_none();
            clis.insert(row.pid, session.map(|session| {
                out.drivers.push(LiveDriver { session, started_ms: born(row), shells: Vec::new() });
                out.drivers.len() - 1
            }));
        }
        for row in &table {
            let ids = task_files(row.pid, |fd| fd == 1 || fd == 2);
            let parent = clis.get(&row.ppid).copied().flatten();
            if ids.is_empty() && (parent.is_none() || clis.contains_key(&row.pid)) {
                continue;
            }
            let env = words(&Path::new("/proc").join(row.pid.to_string()).join("environ"));
            let cli = env
                .iter()
                .find_map(|w| w.strip_prefix(b"CLAUDE_PID="))
                .and_then(|v| std::str::from_utf8(v).ok()?.parse::<u32>().ok());
            if ids.is_empty() {
                // Only a tool's shell is told the CLI's pid; an MCP server is not.
                if let (Some(at), Some(_)) = (parent, cli) {
                    out.drivers[at].shells.push(born(row));
                }
                continue;
            }
            let session = cli
                .and_then(|pid| clis.get(&pid).copied().flatten())
                .map(|at| out.drivers[at].session.clone())
                .or_else(|| launcher_in(&env));
            for id in ids {
                match out.tasks.iter_mut().find(|t| t.id == id) {
                    Some(task) => {
                        task.started_ms = task.started_ms.min(born(row));
                        task.session = task.session.take().or_else(|| session.clone());
                    }
                    None => out.tasks.push(LiveTask {
                        foreground: waited.contains(&id),
                        id,
                        session: session.clone(),
                        started_ms: born(row),
                    }),
                }
            }
        }
        out
    }

    /// Boot time is known to the second; the start time in ticks.
    fn clock() -> (u64, u64) {
        let boot_s = std::fs::read_to_string("/proc/stat")
            .ok()
            .and_then(|s| {
                s.lines()
                    .find_map(|l| l.strip_prefix("btime ").and_then(|b| b.trim().parse::<u64>().ok()))
            })
            .unwrap_or(0);
        let ticks = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
        let tick_ms = if ticks > 0 { 1000 / ticks as u64 } else { 0 };
        (boot_s * 1000, tick_ms)
    }

    /// The Claude Code CLI in the foreground job of a pane: the tree rooted
    /// at the job's process-group leader. The leader itself, a wrapper that
    /// exec's into it, or a child of that wrapper.
    pub(crate) fn claude_under(leader: u32) -> Option<ClaudeProcess> {
        let (boot_ms, tick_ms) = clock();
        claude_in_tree(&proc_table(), leader, boot_ms, tick_ms, facts)
    }

    /// The Claude inside the pane's aba tmux session: the search root is the
    /// session's pane PID (the shell under the tmux server), because the
    /// claude is a child of the tmux server, not of the app's detached client.
    pub(crate) fn claude_in_aba(key: &str) -> Option<super::ClaudeProcess> {
        let pid = aba::pane_pid(key)?;
        let (boot_ms, tick_ms) = clock();
        claude_in_tree(&proc_table(), pid, boot_ms, tick_ms, facts)
    }

    /// Every pane's Claude in one /proc walk; a pane running inside tmux adds
    /// its aba pane PID as a second root. Deduped by process pid: the same
    /// claude reachable from two roots is still one pane's claude.
    pub(crate) fn live_claudes_jobs(jobs: &[(u32, Option<String>)]) -> Vec<super::LiveClaude> {
        let table = proc_table();
        let (boot_ms, tick_ms) = clock();
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        for (leader, aba_key) in jobs {
            let mut roots = vec![*leader];
            if let Some(key) = aba_key {
                if let Some(pid) = aba::pane_pid(key) {
                    roots.push(pid);
                }
            }
            for root in roots {
                if let Some(process) = claude_in_tree(&table, root, boot_ms, tick_ms, facts) {
                    if seen.insert(process.pid) {
                        out.push(super::LiveClaude {
                            cwd: cwd_of(process.pid),
                            process,
                        });
                    }
                }
            }
        }
        out
    }

    /// Every aba session's Claude in one `/proc` walk: the status of all
    /// the tabs is asked ten times a minute, cold tabs included.
    pub(crate) fn claudes_in_abas(keys: &[String]) -> Vec<(String, ClaudeProcess)> {
        let table = proc_table();
        let (boot_ms, tick_ms) = clock();
        keys.iter()
            .filter_map(|key| {
                let process = claude_in_tree(&table, aba::pane_pid(key)?, boot_ms, tick_ms, facts)?;
                Some((key.clone(), process))
            })
            .collect()
    }

    /// The words and the parent of every process of this user, for code that
    /// reads how something was launched.
    pub(crate) fn proc_args() -> Vec<(u32, u32, Vec<String>)> {
        proc_table()
            .iter()
            .filter_map(|row| {
                let args = words(&Path::new("/proc").join(row.pid.to_string()).join("cmdline"));
                (!args.is_empty()).then(|| {
                    (
                        row.pid,
                        row.ppid,
                        args.iter()
                            .map(|w| String::from_utf8_lossy(w).into_owned())
                            .collect(),
                    )
                })
            })
            .collect()
    }

    pub(crate) fn cwd_of(pid: u32) -> Option<String> {
        std::fs::read_link(Path::new("/proc").join(pid.to_string()).join("cwd"))
            .ok()
            .map(|p| p.to_string_lossy().into_owned())
    }
}

/// A live pane's Claude and where it runs: what the cross-pane exclusion
/// needs to know which session each pane is driving right now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LiveClaude {
    pub process: ClaudeProcess,
    /// cwd from `/proc/<pid>/cwd`; None when the read fails.
    pub cwd: Option<String>,
}

/// The cwd of a live process, for the transcript-claim path.
#[cfg(target_os = "linux")]
pub(crate) fn process_cwd(pid: u32) -> Option<String> {
    linux::cwd_of(pid)
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn process_cwd(_pid: u32) -> Option<String> {
    None
}

#[cfg(target_os = "linux")]
pub(crate) use linux::claude_under;
#[cfg(target_os = "linux")]
pub(crate) use linux::claudes_in_abas;
#[cfg(target_os = "linux")]
pub(crate) use linux::proc_args;
#[cfg(target_os = "linux")]
pub(crate) use linux::claude_in_aba;
#[cfg(target_os = "linux")]
pub(crate) use linux::live_claudes_jobs;
#[cfg(target_os = "linux")]
pub(crate) use linux::executors;
#[cfg(target_os = "linux")]
pub(crate) use linux::live_work;

/// No `/proc` to read: nothing is proved either way.
#[cfg(not(target_os = "linux"))]
pub(crate) fn live_work() -> LiveWork {
    LiveWork::default()
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn live_claudes_jobs(_jobs: &[(u32, Option<String>)]) -> Vec<LiveClaude> {
    Vec::new()
}

/// No `/proc` to read: nowhere but Linux are executors known.
#[cfg(not(target_os = "linux"))]
pub(crate) fn executors() -> Vec<ClaudeExecutor> {
    Vec::new()
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn claude_in_aba(_key: &str) -> Option<ClaudeProcess> {
    None
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn claudes_in_abas(_keys: &[String]) -> Vec<(String, ClaudeProcess)> {
    Vec::new()
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn proc_args() -> Vec<(u32, u32, Vec<String>)> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    const SESSION: &str = "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e42";

    #[test]
    fn recognizes_the_cli_and_refuses_what_runs_no_conversation() {
        assert!(is_claude_cmdline(&args(&["claude", "--continue"])));
        assert!(is_claude_cmdline(&args(&[
            "/home/u/.local/bin/claude",
            "--resume",
            SESSION
        ])));
        assert!(is_claude_cmdline(&args(&[
            "node",
            "/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js"
        ])));
        // A wrapper script, a headless run and a subcommand: none to follow.
        assert!(!is_claude_cmdline(&args(&["/bin/bash", "-c", "claude --continue"])));
        assert!(!is_claude_cmdline(&args(&["claude", "-p", "resume 3f8a1c2e"])));
        assert!(!is_claude_cmdline(&args(&["claude", "--version"])));
        assert!(!is_claude_cmdline(&args(&["claude", "mcp", "list"])));
        assert!(!is_claude_cmdline(&args(&[])));
    }

    #[test]
    fn session_of_the_command_line() {
        let session = Some(SESSION.to_string());
        assert_eq!(
            session_arg(&args(&["claude", "--resume", SESSION])),
            session
        );
        assert_eq!(session_arg(&args(&["claude", "--session-id", SESSION])), session);
        assert_eq!(session_arg(&args(&["claude", "-r", &SESSION.to_uppercase()])), session);
        assert_eq!(session_arg(&args(&["claude", &format!("--resume={SESSION}")])), session);
        assert_eq!(
            session_arg(&args(&[
                "claude",
                "--effort",
                "high",
                "--resume",
                SESSION,
                "--dangerously-skip-permissions"
            ])),
            session
        );
        // Picked by the CLI: nothing to go by.
        assert_eq!(session_arg(&args(&["claude", "--continue"])), None);
        assert_eq!(session_arg(&args(&["claude"])), None);
        assert_eq!(session_arg(&args(&["claude", "--resume"])), None);
        // The picker or a name is not a session id; a prompt is not a flag.
        assert_eq!(session_arg(&args(&["claude", "--resume", "yesterday"])), None);
        assert_eq!(session_arg(&args(&["claude", "-p", &format!("--resume {SESSION}")])), None);
        assert_eq!(session_arg(&args(&["claude", "--", "--resume", SESSION])), None);
    }

    #[test]
    fn stat_is_read_past_a_program_name_with_spaces() {
        // After `state ppid`: seventeen fields, then the start time.
        let tail: Vec<String> = (0..17).map(|i| i.to_string()).collect();
        let stat = format!("2172712 (Claude Code) S 10 {} 987654", tail.join(" "));
        assert_eq!(
            parse_stat(&stat),
            Some(ProcRow {
                pid: 2172712,
                ppid: 10,
                start_ticks: 987654,
            })
        );
        assert_eq!(parse_stat("2172712 (claude) R"), None);
        assert_eq!(parse_stat("sem parenteses"), None);
    }

    #[test]
    fn the_cli_is_found_under_the_job_that_launched_it() {
        let table = vec![
            ProcRow { pid: 1, ppid: 0, start_ticks: 5 },
            ProcRow { pid: 10, ppid: 1, start_ticks: 500 },
            ProcRow { pid: 11, ppid: 10, start_ticks: 600 },
            ProcRow { pid: 12, ppid: 11, start_ticks: 700 },
            ProcRow { pid: 13, ppid: 12, start_ticks: 800 },
            ProcRow { pid: 14, ppid: 1, start_ticks: 50 },
        ];
        let mut cmdlines: HashMap<u32, Vec<String>> = HashMap::new();
        cmdlines.insert(10, args(&["/bin/bash", "-c", "wrapper.sh --continue"]));
        cmdlines.insert(11, args(&["claude", "--effort", "high", "--continue"]));
        cmdlines.insert(12, args(&["claude", "-p", "summarize"]));
        let mut config: HashMap<u32, Option<String>> = HashMap::new();
        config.insert(11, Some("/home/u/.claude-micah".to_string()));
        config.insert(12, Some("/home/u/.claude-micah".to_string()));
        let facts = |pid: u32| {
            cmdlines.get(&pid).map(|a| ProcessFacts {
                args: a.clone(),
                config_dir: config.get(&pid).cloned().flatten(),
                registry_dir: None,
            })
        };
        // Boot at 1_700_000_000 s, 100 ticks a second: pid 11 started at
        // 600 ticks = 6 s after boot.
        let found = claude_in_tree(&table, 10, 1_700_000_000_000, 10, facts).unwrap();
        assert_eq!(
            found,
            ClaudeProcess {
                pid: 11,
                session: None,
                driving: None,
                config_dir: Some("/home/u/.claude-micah".to_string()),
                started_ms: 1_700_000_006_000,
            }
        );
        // The CLI as the job itself.
        assert_eq!(claude_in_tree(&table, 11, 0, 10, facts).unwrap().pid, 11);
        // Only the headless one below: nothing to follow.
        assert_eq!(claude_in_tree(&table, 12, 0, 10, facts), None);
        // A job with no CLI in it (pid 14: a leaf of its own).
        assert_eq!(claude_in_tree(&table, 14, 0, 10, facts), None);
        assert_eq!(claude_in_tree(&table, 99, 0, 10, facts), None);
    }

    // ---- executors: AI sessions a tool launched --------------------------

    #[test]
    fn an_executor_is_the_cli_in_any_mode_but_never_a_brief_subcommand() {
        // The headless run a tool launches, and an interactive one: both count.
        assert!(is_executor_cmdline(&args(&["claude", "-p", "faça a E01"])));
        assert!(is_executor_cmdline(&args(&[
            "/home/u/.local/bin/claude",
            "-p",
            "--model",
            "claude-opus-5-5",
            "--dangerously-skip-permissions",
            "Leia o brief e execute"
        ])));
        assert!(is_executor_cmdline(&args(&["claude", "--resume", SESSION])));
        assert!(is_executor_cmdline(&args(&[
            "node",
            "/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js",
            "-p",
            "x"
        ])));
        // A wrapper script is not the CLI yet, and a subcommand that answers and exits is no session.
        assert!(!is_executor_cmdline(&args(&["/bin/bash", "-c", "claude -p x"])));
        assert!(!is_executor_cmdline(&args(&["bash", "/home/u/.claude-micah-wrapper.sh", "-p", "x"])));
        assert!(!is_executor_cmdline(&args(&["claude", "--version"])));
        assert!(!is_executor_cmdline(&args(&["claude", "mcp", "list"])));
        assert!(!is_executor_cmdline(&args(&[])));
    }

    #[test]
    fn the_launching_session_is_the_uuid_the_environment_names() {
        let session = Some(SESSION.to_string());
        let env = |words: &[&str]| words.iter().map(|w| w.as_bytes().to_vec()).collect::<Vec<_>>();
        assert_eq!(
            launcher_in(&env(&["HOME=/home/u", "CLAUDE_CODE_SESSION_ID=3F8A1C2E-9B4D-4F6A-8E2C-1A5D7B9C0E42", "CLAUDE_CODE_CHILD_SESSION=1"])),
            session,
            "lower cased like every session id the app handles"
        );
        // Not a session, absent, another variable of the harness: nothing.
        assert_eq!(launcher_in(&env(&["CLAUDE_CODE_SESSION_ID="])), None);
        assert_eq!(launcher_in(&env(&["CLAUDE_CODE_SESSION_ID=main"])), None);
        assert_eq!(launcher_in(&env(&["CLAUDE_CODE_CHILD_SESSION=1"])), None);
        assert_eq!(launcher_in(&env(&["PATH=/usr/bin"])), None);
        assert_eq!(launcher_in(&[]), None);
    }

    #[test]
    fn the_registry_line_gives_the_session_when_it_names_one() {
        let line = format!(
            r#"{{"pid":3481453,"sessionId":"{}","cwd":"/home/u/proj","startedAt":1797761966781,"kind":"interactive","status":"busy","name":"x"}}"#,
            SESSION
        );
        assert_eq!(registry_session(line.as_bytes()), Some(SESSION.to_string()));
        // Upper case, no session, not an object, not JSON, past the bound.
        let upper = line.replace(SESSION, &SESSION.to_uppercase());
        assert_eq!(registry_session(upper.as_bytes()), Some(SESSION.to_string()));
        assert_eq!(registry_session(br#"{"pid":1,"cwd":"/x"}"#), None);
        assert_eq!(registry_session(br#"{"sessionId":"not-a-session"}"#), None);
        assert_eq!(registry_session(br#"["3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e42"]"#), None);
        assert_eq!(registry_session(b"{not json"), None);
        assert_eq!(registry_session(b""), None);
    }

    /// A registry line is read only under its own bound, and by pid.
    #[test]
    fn the_registry_file_is_read_by_pid_under_the_config_dir() {
        let tmp = tempfile::tempdir().unwrap();
        let config = tmp.path().join(".claude");
        std::fs::create_dir_all(config.join("sessions")).unwrap();
        assert_eq!(registry_session_of(&config, 7), None);
        std::fs::write(
            config.join("sessions").join("7.json"),
            format!(r#"{{"pid":7,"sessionId":"{SESSION}"}}"#),
        )
        .unwrap();
        assert_eq!(registry_session_of(&config, 7), Some(SESSION.to_string()));
        // Another pid has no line of its own.
        assert_eq!(registry_session_of(&config, 8), None);
        // Past the bound: the line is not the registry's.
        let big = format!(
            r#"{{"pid":9,"sessionId":"{SESSION}","pad":"{}"}}"#,
            "x".repeat(REGISTRY_SNIFF as usize)
        );
        std::fs::write(config.join("sessions").join("9.json"), big).unwrap();
        assert_eq!(registry_session_of(&config, 9), None);
    }

    /// Two executors ALIVE in the real /proc, as the two measured launches
    /// shape them: one carrying the launching session in its own environment
    /// (detached: adopted by the user manager), one with its environment
    /// wiped, under a shell that carries it. Each is found with its launcher,
    /// and the one the registry knows of gets its session.
    #[test]
    #[cfg(target_os = "linux")]
    fn two_live_executors_are_found_by_the_session_that_launched_them() {
        use std::os::unix::process::CommandExt;
        let tmp = tempfile::tempdir().unwrap();
        let config = tmp.path().join(".claude-wiped");
        let fake = tmp.path().join("claude");
        let detached_session = "11111111-2222-3333-4444-555555555555";
        let launcher_a = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
        let launcher_b = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
        // argv[0] is what the detection reads; /bin/sh keeps it and stays
        // alive on a child sleep. No single quote in it: the wiped one gets it
        // quoted inside another shell's command line.
        let hold = "sleep 30 & p=$!; trap \"kill $p\" TERM INT; wait $p";
        let mut detached = std::process::Command::new("/bin/sh");
        detached
            .arg0(&fake)
            .args(["-c", hold, "-p", "faça a E01"])
            .env("CLAUDE_CODE_SESSION_ID", launcher_a)
            .env("CLAUDE_CONFIG_DIR", tmp.path().join(".claude-detached"));
        let mut detached = detached.spawn().unwrap();
        // The wiped one: `env -i` leaves its environment with no mark; the
        // shell above it keeps its own. argv[0] is the fake CLI again.
        let wiped = format!(
            "env -i CLAUDE_CONFIG_DIR={} /bin/bash -c 'exec -a \"$1\" /bin/bash -p -c \"$2\" & wait' _ {} '{}' & wait",
            config.display(),
            fake.display(),
            hold
        );
        let mut shell = std::process::Command::new("/bin/bash");
        shell
            .args(["-c", &wiped])
            .env("CLAUDE_CODE_SESSION_ID", launcher_b);
        let mut shell = shell.spawn().unwrap();
        let registry = tmp.path().join(".claude-detached").join("sessions");
        std::fs::create_dir_all(&registry).unwrap();
        std::fs::write(
            registry.join(format!("{}.json", detached.id())),
            format!(r#"{{"pid":{},"sessionId":"{detached_session}"}}"#, detached.id()),
        )
        .unwrap();
        // The scan is retried within a deadline, never spun forever. Executors
        // of other sessions on this machine are not this test's.
        let ours = |e: &ClaudeExecutor| e.launcher == launcher_a || e.launcher == launcher_b;
        let mut found: Vec<ClaudeExecutor> = Vec::new();
        for _ in 0..40 {
            found = executors().into_iter().filter(ours).collect();
            if found.len() == 2 {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        let of = |launcher: &str| found.iter().find(|e| e.launcher == launcher).cloned();
        let a = of(launcher_a).expect("the detached executor is found by its own environment");
        assert_eq!(a.pid, detached.id());
        assert!(a.headless);
        assert_eq!(a.session.as_deref(), Some(detached_session));
        assert!(a.started_ms > 0);
        let b = of(launcher_b).expect("the wiped executor is found by its shell's environment");
        assert!(b.headless);
        // The registry has no line for it under its config dir: the session is unknown, not guessed.
        assert_eq!(b.session, None);
        for child in [&mut detached, &mut shell] {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    #[test]
    fn a_cycle_in_the_tree_does_not_hang() {
        let table = vec![
            ProcRow { pid: 10, ppid: 12, start_ticks: 1 },
            ProcRow { pid: 12, ppid: 10, start_ticks: 2 },
        ];
        let facts = |pid: u32| {
            (pid > 0).then(|| ProcessFacts {
                args: args(&["bash"]),
                config_dir: None,
                registry_dir: None,
            })
        };
        assert_eq!(claude_in_tree(&table, 10, 0, 10, facts), None);
    }

    // ---- the session the harness's registry says the process drives -------

    /// The registry line is the word of the harness only while it is the one
    /// of the process the table read (shapes measured 21/12 on 2.1.354).
    #[test]
    fn the_registry_line_is_read_only_while_it_is_the_live_process_s() {
        let tmp = tempfile::tempdir().unwrap();
        let config = tmp.path().join(".claude");
        std::fs::create_dir_all(config.join("sessions")).unwrap();
        let write = |pid: u32, body: String| {
            std::fs::write(config.join("sessions").join(format!("{pid}.json")), body).unwrap();
        };
        let line = |proc_start: &str| {
            format!(
                r#"{{"pid":11,"sessionId":"{SESSION}","cwd":"/home/u/projeto","startedAt":1797894400983,"procStart":"{proc_start}","status":"busy"}}"#
            )
        };
        // Start time equal to the table's: the line is this process's.
        write(11, line("805267"));
        assert_eq!(registry_driving(&config, 11, 805267), Some(SESSION.to_string()));
        // Another start: the line was left by an earlier process with the same pid.
        assert_eq!(registry_driving(&config, 11, 805268), None);
        // No line for that pid.
        assert_eq!(registry_driving(&config, 12, 805267), None);
        // A harness that writes no start time is believed as before: nothing
        // proves the line another's (the decision of 21/12, card
        // aiwork-bg-agentes; the harness cleans the line when a process exits).
        write(13, format!(r#"{{"pid":13,"sessionId":"{SESSION}"}}"#));
        assert_eq!(registry_driving(&config, 13, 805267), Some(SESSION.to_string()));
        write(14, format!(r#"{{"pid":14,"sessionId":"{SESSION}","procStart":805267}}"#));
        assert_eq!(registry_driving(&config, 14, 805268), Some(SESSION.to_string()));
        // Not a session, not JSON, torn: nothing.
        write(15, r#"{"pid":15,"sessionId":"main","procStart":"805267"}"#.to_string());
        assert_eq!(registry_driving(&config, 15, 805267), None);
        write(16, r#"{"pid":16,"sessionId":"3f8a1"#.to_string());
        assert_eq!(registry_driving(&config, 16, 805267), None);
    }

    /// Every reader asks the process the same way: the registry's session
    /// first, the command line's when there is none.
    #[test]
    fn the_session_a_process_drives_is_asked_of_it_in_one_order() {
        let mut process = ClaudeProcess {
            pid: 11,
            session: Some("11111111-2222-3333-4444-555555555555".to_string()),
            driving: Some(SESSION.to_string()),
            config_dir: None,
            started_ms: 0,
        };
        assert_eq!(process.drives(), Some(SESSION));
        process.driving = None;
        assert_eq!(
            process.drives(),
            Some("11111111-2222-3333-4444-555555555555")
        );
        process.session = None;
        assert_eq!(process.drives(), None);
    }

    /// A CLI that names no session on its command line is still known by the
    /// session its registry says it drives; the command line keeps saying
    /// nothing (the folder trust of `retomar` reads only that).
    #[test]
    fn a_cli_that_names_nothing_drives_the_session_of_its_registry() {
        let tmp = tempfile::tempdir().unwrap();
        let config = tmp.path().join(".claude-micah");
        std::fs::create_dir_all(config.join("sessions")).unwrap();
        let table = vec![
            ProcRow { pid: 10, ppid: 1, start_ticks: 500 },
            ProcRow { pid: 11, ppid: 10, start_ticks: 600 },
        ];
        let config_text = config.to_string_lossy().into_owned();
        // Each search says whether the process has a registry to read from.
        let find = |registry: Option<PathBuf>| {
            let text = config_text.clone();
            claude_in_tree(&table, 10, 1_700_000_000_000, 10, move |pid: u32| {
                (pid == 11).then(|| ProcessFacts {
                    args: args(&["claude", "--effort", "high"]),
                    config_dir: Some(text.clone()),
                    registry_dir: registry.clone(),
                })
            })
            .unwrap()
        };
        let sessions = |found: ClaudeProcess| {
            (found.session, found.driving)
        };
        // Before the harness writes its line (measured: it does so right after
        // the process starts) there is nothing to go by but the old guess.
        assert_eq!(sessions(find(Some(config.clone()))), (None, None));
        let line = config.join("sessions").join("11.json");
        std::fs::write(
            &line,
            format!(r#"{{"pid":11,"sessionId":"{SESSION}","procStart":"600","status":"busy"}}"#),
        )
        .unwrap();
        let found = find(Some(config.clone()));
        assert_eq!(found.pid, 11);
        assert_eq!(
            sessions(found),
            (None, Some(SESSION.to_string())),
            "the registry says the session; the command line still names nothing"
        );
        // A process with no home to read a registry from: only the command line.
        assert_eq!(sessions(find(None)), (None, None));
        // The line of another start (the pid was used before) names nobody.
        std::fs::write(
            &line,
            format!(r#"{{"pid":11,"sessionId":"{SESSION}","procStart":"599"}}"#),
        )
        .unwrap();
        assert_eq!(sessions(find(Some(config.clone()))), (None, None));
    }

    #[test]
    fn the_task_is_named_by_its_output_file() {
        for (path, id) in [
            ("/tmp/claude-1000/-p/s/tasks/b8lfhpg6f.output", Some("b8lfhpg6f")),
            ("/tmp/claude-1000/-p/s/tasks/b8.output (deleted)", Some("b8")),
            ("/tmp/claude-1000/-p/s/tasks/a b.output", None),
            ("/tmp/claude-1000/-p/s/b8.output", None),
            ("/home/x/tasks/b8.output", None),
        ] {
            assert_eq!(super::task_of_path(path), id, "{path}");
        }
    }

    /// Real processes: a CLI by name, with a registry line, and under it a
    /// command that writes to a task file, one that writes elsewhere, and an
    /// MCP server.
    #[cfg(target_os = "linux")]
    #[test]
    fn live_work_reads_the_commands_of_a_cli() {
        use std::process::{Command, Stdio};
        let tmp = tempfile::tempdir().unwrap();
        let tasks = tmp.path().join("claude-9/-p/s/tasks");
        std::fs::create_dir_all(&tasks).unwrap();
        std::fs::create_dir_all(tmp.path().join("sessions")).unwrap();
        let id = format!("t{}", std::process::id());
        let script = r#"
            start=$(sed 's/.*) //' /proc/$$/stat | cut -d' ' -f20)
            echo "{\"sessionId\":\"$SID\",\"procStart\":\"$start\"}" > "$CLAUDE_CONFIG_DIR/sessions/$$.json"
            CLAUDE_PID=$$ sleep 60 > "$OUT" 2>&1 &
            CLAUDE_PID=$$ sleep 61 > /dev/null 2>&1 &
            sleep 62 > /dev/null 2>&1 &
            echo pronto; wait"#;
        const SID: &str = "0f0f0f0f-aaaa-4bbb-8ccc-0123456789ab";
        let mut cli = Command::new("bash");
        std::os::unix::process::CommandExt::arg0(&mut cli, "claude");
        std::os::unix::process::CommandExt::process_group(&mut cli, 0);
        let mut cli = cli
            .args(["-c", script])
            .env("SID", SID)
            .env("CLAUDE_CONFIG_DIR", tmp.path())
            .env("OUT", tasks.join(format!("{id}.output")))
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut line = String::new();
        std::io::BufRead::read_line(
            &mut std::io::BufReader::new(cli.stdout.take().unwrap()),
            &mut line,
        )
        .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(200));
        let before = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as u64;
        let live = super::live_work();
        assert!(live.at_ms >= before && live.at_ms < before + 2000);
        // Only the group this test made.
        unsafe { libc::kill(-(cli.id() as i32), libc::SIGKILL) };
        cli.wait().unwrap();
        let driver = live.drivers.iter().find(|d| d.session == SID).unwrap();
        assert!(live.known);
        assert_eq!(driver.shells.len(), 1, "only the tool's shell without a task file");
        let task = live.tasks.iter().find(|t| t.id == id).unwrap();
        assert_eq!(task.session.as_deref(), Some(SID));
        assert!(!task.foreground);
        assert!(task.started_ms >= driver.started_ms);
        let after = super::live_work();
        assert!(after.tasks.iter().all(|t| t.id != id));
        assert!(after.drivers.iter().all(|d| d.session != SID));
    }
}
