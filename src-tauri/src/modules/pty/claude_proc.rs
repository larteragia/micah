//! The Claude Code CLI running in the foreground of a pane: which session it
//! drives and where it writes it.
//!
//! A pane carries the id of "the Claude session living in it" (its anchor),
//! and AI at Work follows it over anything on disk. The shell function that
//! launches `claude` announces that id; a launcher that calls the binary
//! itself (a wrapper script) announces nothing, and the anchor outlives the
//! CLI on purpose. So a pane can stay anchored to a conversation it no longer
//! runs while another one answers in it. The process at the terminal is the
//! one fact that cannot go stale: the session named on its command line,
//! else whatever it has written since it started, under its own config dir.

use std::collections::{HashMap, HashSet, VecDeque};

use serde::Serialize;

use super::agent_detect::is_uuid;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ClaudeProcess {
    pub pid: u32,
    /// Session named on the command line (`--resume`, `--session-id`); none
    /// when the CLI picks its own.
    pub session: Option<String>,
    /// `CLAUDE_CONFIG_DIR` of the process: its transcripts live under
    /// `<config_dir>/projects`.
    pub config_dir: Option<String>,
    /// When the process started, in epoch milliseconds.
    pub started_ms: u64,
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

/// The interactive Claude Code CLI: the `claude` program, or node running
/// its `cli.js`. PTY output is untrusted, and so is a command line: this
/// only decides whether to read further, never what reaches a shell.
pub(crate) fn is_claude_cmdline(args: &[String]) -> bool {
    let Some(first) = args.first() else {
        return false;
    };
    let name = program_name(first);
    let is_cli = name == "claude"
        || (name.starts_with("node")
            && args.iter().skip(1).any(|a| {
                a.contains("claude-code") && (a.ends_with("cli.js") || a.ends_with("cli.mjs"))
            }));
    is_cli && !is_headless(args) && !is_brief(args)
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
    use std::collections::HashSet;
    use std::os::unix::fs::MetadataExt;
    use std::path::Path;

    use super::{ClaudeProcess, ProcessFacts, ProcRow, claude_in_tree, parse_stat};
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

    fn facts(pid: u32) -> Option<ProcessFacts> {
        let dir = Path::new("/proc").join(pid.to_string());
        let args: Vec<String> = words(&dir.join("cmdline"))
            .iter()
            .map(|w| String::from_utf8_lossy(w).into_owned())
            .collect();
        if args.is_empty() {
            return None;
        }
        let config_dir = words(&dir.join("environ"))
            .iter()
            .find_map(|w| w.strip_prefix(b"CLAUDE_CONFIG_DIR="))
            .filter(|v| !v.is_empty())
            .map(|v| String::from_utf8_lossy(v).into_owned());
        Some(ProcessFacts { args, config_dir })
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

#[cfg(not(target_os = "linux"))]
pub(crate) fn live_claudes_jobs(_jobs: &[(u32, Option<String>)]) -> Vec<LiveClaude> {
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
            })
        };
        assert_eq!(claude_in_tree(&table, 10, 0, 10, facts), None);
    }
}
