//! Offset-based tail of a Claude Code session transcript (JSONL) for the
//! AI at Work. The transcript grows to many MB; rereading it per poll is not
//! acceptable, so the frontend keeps the offset and only new bytes cross IPC.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

use crate::modules::pty::PtyState;
use crate::modules::pty::agent_detect::is_uuid;
use crate::modules::pty::claude_proc::{LiveClaude, live_claudes_jobs};

/// Per-poll ceiling; a session mid-burst catches up over a few polls.
const MAX_CHUNK: u64 = 256 * 1024;
/// How far back the first poll looks. The frontend drops the leading
/// partial line, so starting mid-file is safe.
const FIRST_POLL_BACK: u64 = 256 * 1024;

#[derive(Serialize)]
pub struct SessionTail {
    pub found: bool,
    pub data: String,
    pub next_offset: u64,
    pub has_more: bool,
    /// True when this response did not start at byte 0, so the first line
    /// in `data` may be a fragment.
    pub clipped: bool,
    /// Size of the whole file: lets the caller decide where a bounded first
    /// read should start without a second call.
    pub total: u64,
    /// Last write of the file, in ms since the epoch: the caller tells a
    /// stream that went quiet from one whose bytes only just arrived.
    pub mtime_ms: Option<u64>,
    /// The conversation ran in another machine's home: no process here says
    /// whether it is alive.
    pub away: bool,
}

fn empty_tail(found: bool) -> SessionTail {
    SessionTail {
        found,
        data: String::new(),
        next_offset: 0,
        has_more: false,
        clipped: false,
        total: 0,
        mtime_ms: None,
        away: false,
    }
}

fn modified_ms(meta: &std::fs::Metadata) -> Option<u64> {
    meta.modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as u64)
}

/// `<root>/<project-dir>/<session>.jsonl`, one directory level deep, exactly
/// how the harness lays transcripts out. `session` is already uuid-gated, so
/// the only path components not from `read_dir` are fixed.
fn find_session_file(root: &Path, session: &str) -> Option<PathBuf> {
    let entries = std::fs::read_dir(root).ok()?;
    for entry in entries.flatten() {
        let candidate = entry.path().join(format!("{session}.jsonl"));
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Longest prefix that is complete UTF-8. A chunk boundary can split a
/// multi-byte char; only a truncated tail is deferred to the next poll.
/// Genuinely invalid bytes are consumed lossily so the offset always moves.
fn take_utf8(buf: Vec<u8>) -> (String, usize) {
    match String::from_utf8(buf) {
        Ok(s) => {
            let len = s.len();
            (s, len)
        }
        Err(e) => {
            let buf = e.into_bytes();
            match std::str::from_utf8(&buf) {
                Err(e) if e.error_len().is_none() && e.valid_up_to() > 0 => {
                    let valid = e.valid_up_to();
                    (
                        String::from_utf8_lossy(&buf[..valid]).into_owned(),
                        valid,
                    )
                }
                _ => {
                    let len = buf.len();
                    (String::from_utf8_lossy(&buf).into_owned(), len)
                }
            }
        }
    }
}

fn tail_file(path: &Path, offset: Option<u64>) -> Result<SessionTail, String> {
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    let len = meta.len();
    let mtime_ms = modified_ms(&meta);
    let start = match offset {
        // A shrunk file means the transcript was replaced; start over.
        Some(o) if o <= len => o,
        Some(_) => 0,
        None => len.saturating_sub(FIRST_POLL_BACK),
    };
    let take = (len - start).min(MAX_CHUNK) as usize;
    if take == 0 {
        return Ok(SessionTail {
            found: true,
            data: String::new(),
            next_offset: start,
            has_more: false,
            clipped: false,
            total: len,
            mtime_ms,
            away: false,
        });
    }
    file.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; take];
    file.read_exact(&mut buf).map_err(|e| e.to_string())?;
    let (data, consumed) = take_utf8(buf);
    let next_offset = start + consumed as u64;
    Ok(SessionTail {
        found: true,
        data,
        next_offset,
        has_more: next_offset < len,
        clipped: start > 0,
        total: len,
        mtime_ms,
        away: false,
    })
}

// ---------------------------------------------------------------------------
// Sub-agents of a session: the transcripts of the agents an `Agent` call
// launched, which is what runs in the background while the main turn goes on.
// ---------------------------------------------------------------------------

/// Sub-agent transcripts are named `agent-<agentId>.jsonl` under
/// `<project>/<session>/subagents/`. Measured on 248 files: 17 lowercase hex
/// digits; 16 to 20 are accepted so a harness bump does not hide agents. The
/// name arrives over IPC, so it only ever becomes a path component by
/// matching this exactly: no separator, no dot, nothing else.
pub(crate) fn is_agent_id(agent: &str) -> bool {
    let Some(id) = agent.strip_prefix("agent-") else {
        return false;
    };
    (16..=20).contains(&id.len()) && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The project folder of a transcript is its cwd with every separator turned
/// into `-`: one under another user's home came from another machine.
fn ran_elsewhere(session_file: &Path, home: &Path) -> bool {
    let project = session_file.parent().and_then(Path::file_name).unwrap_or_default();
    let project = project.to_string_lossy();
    let home = munge_project_dir(&home.to_string_lossy());
    (project.starts_with("-home-") || project.starts_with("-Users-"))
        && project != home
        && !project.starts_with(&format!("{home}-"))
}

fn subagents_dir(session_file: &Path) -> PathBuf {
    session_file
        .parent()
        .unwrap_or_else(|| Path::new(""))
        .join(session_file.file_stem().unwrap_or_default())
        .join("subagents")
}

fn agent_transcript(dir: &Path, agent: &str) -> PathBuf {
    dir.join(format!("{agent}.jsonl"))
}

/// What the sidecar `<agent>.meta.json` says about a sub-agent, read once.
struct AgentMeta {
    tool_use_id: Option<String>,
    finished: Option<bool>,
    mtime_ms: Option<u64>,
}

/// `toolUseId` of the `Agent` call that launched this sub-agent, and whether
/// the harness recorded its end (`finished`, written when the agent is over),
/// from the sidecar `<agent>.meta.json`. Bounded read: the file is a few
/// hundred bytes, and anything bigger is not the file we want. `None` leaves
/// every field of the meta unknown.
fn agent_meta(dir: &Path, agent: &str) -> Option<AgentMeta> {
    let mut file = File::open(dir.join(format!("{agent}.meta.json"))).ok()?;
    let mut buf = Vec::new();
    (&mut file)
        .take(META_SNIFF + 1)
        .read_to_end(&mut buf)
        .ok()?;
    if buf.len() as u64 > META_SNIFF {
        return None;
    }
    let value: serde_json::Value = serde_json::from_slice(&buf).ok()?;
    if !value.is_object() {
        return None;
    }
    let tool_use_id = match value.get("toolUseId") {
        Some(serde_json::Value::String(id))
            if !id.is_empty() && id.len() <= 200 && !id.contains(['\n', '\r']) =>
        {
            Some(id.clone())
        }
        _ => None,
    };
    let says = |key: &str| value.get(key).and_then(|f| f.as_bool());
    // A stop by the person closes the agent without a `finished`.
    let stopped = says("stoppedByUser") == Some(true) || says("sweptByStop") == Some(true);
    let finished = if stopped { Some(true) } else { says("finished") };
    let mtime_ms = file.metadata().ok().and_then(|m| modified_ms(&m));
    Some(AgentMeta {
        tool_use_id,
        finished,
        mtime_ms,
    })
}

const META_SNIFF: u64 = 4096;

#[derive(Serialize)]
pub struct SubagentInfo {
    pub agent_id: String,
    pub size_bytes: u64,
    /// Last write of the sub-agent's transcript, in ms since the epoch (0
    /// when the file cannot be stat'ed, like `size_bytes` then).
    pub mtime_ms: u64,
    /// The `tool_use` id of the `Agent` call, when the meta file says one.
    pub tool_use_id: Option<String>,
    /// `finished` from the meta file: `true` once the harness closed the
    /// agent. `None` when the file is missing, unreadable or says nothing.
    pub finished: Option<bool>,
    /// Last write of the meta file, in ms since the epoch; the carimbo of
    /// `finished`. `None` together with the two fields above.
    pub meta_mtime_ms: Option<u64>,
}

fn list_subagents(dir: &Path) -> Vec<SubagentInfo> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let stem = name.strip_suffix(".jsonl")?;
            is_agent_id(stem).then(|| stem.to_string())
        })
        .collect();
    names.sort();
    names
        .into_iter()
        .map(|agent| {
            let transcript = std::fs::metadata(agent_transcript(dir, &agent)).ok();
            let (tool_use_id, finished, meta_mtime_ms) = match agent_meta(dir, &agent) {
                Some(meta) => (meta.tool_use_id, meta.finished, meta.mtime_ms),
                None => (None, None, None),
            };
            SubagentInfo {
                agent_id: agent,
                size_bytes: transcript.as_ref().map(|m| m.len()).unwrap_or(0),
                mtime_ms: transcript.as_ref().and_then(modified_ms).unwrap_or(0),
                tool_use_id,
                finished,
                meta_mtime_ms,
            }
        })
        .collect()
}

/// Transcript roots to probe, in order. The default CLI writes to
/// ~/.claude/projects; wrapper configs (the micah alias sets
/// CLAUDE_CONFIG_DIR to ~/.claude-micah) write their own tree, and the local
/// AI (CLAUDE_CONFIG_DIR pinned to ~/.config/claude-micah-local) writes a
/// third one. AI at Work must follow sessions launched any of these ways on
/// the same machine; probes skip a root that is not there.
pub(crate) fn transcript_roots(home: &Path) -> Vec<PathBuf> {
    vec![
        home.join(".claude").join("projects"),
        home.join(".claude-micah").join("projects"),
        home.join(".config").join("claude-micah-local").join("projects"),
    ]
}

/// The config dir a transcript root stands for: `transcript_roots` appends
/// `projects` to the config dir, so this only ever strips that last component.
pub(crate) fn config_dir_of(root: &Path) -> String {
    root.parent()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| root.to_string_lossy().into_owned())
}

/// How many of the roots could not be listed for a reason other than not
/// being there. A root that simply does not exist is a bank with nothing in
/// it (a wrapper never used), not an error; anything else the listing raises
/// (a NAS that is away, a permission) is a bank the probe could not read, and
/// "not found in it" means nothing.
pub(crate) fn count_unreadable_roots(roots: &[PathBuf]) -> usize {
    roots
        .iter()
        .filter(|root| match std::fs::read_dir(root) {
            Ok(_) => false,
            Err(e) => e.kind() != std::io::ErrorKind::NotFound,
        })
        .count()
}

/// The transcript of a session id across every root. When the id exists in
/// more than one root (a copied transcript), the most recently written copy
/// wins: a copy is stale the moment the other root keeps moving. An equal
/// mtime goes to the primary root, so the pick never depends on `read_dir`
/// order. A root that cannot be listed is skipped, never fatal: the session
/// must still be found in the roots that remain.
pub(crate) fn find_session_in_roots(roots: &[PathBuf], session: &str) -> Option<PathBuf> {
    let mut best: Option<(std::time::SystemTime, usize, PathBuf)> = None;
    for (index, root) in roots.iter().enumerate() {
        let Some(path) = find_session_file(root, session) else {
            continue;
        };
        let mtime = std::fs::metadata(&path)
            .and_then(|m| m.modified())
            .unwrap_or(std::time::UNIX_EPOCH);
        let wins = match &best {
            None => true,
            Some((best_time, best_index, _)) => {
                mtime > *best_time || (mtime == *best_time && index < *best_index)
            }
        };
        if wins {
            best = Some((mtime, index, path));
        }
    }
    best.map(|(_, _, path)| path)
}

/// How the last turn of a conversation ended, read from its transcript.
#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "snake_case")]
pub enum SessionEnd {
    /// The model closed its turn (`end_turn`): nothing is pending.
    Finished,
    /// The turn never closed: a tool call without result, a tool result the
    /// model never answered, a prompt never answered, or an answer cut short.
    InTask,
    /// The person stopped it ("[Request interrupted by user]"): their call.
    UserInterrupted,
    /// No conversation record in the part of the transcript that was read.
    #[default]
    Unknown,
}

/// Where a session's transcript lives and how its last turn ended.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
pub struct SessionProbe {
    pub session_id: String,
    /// A transcript exists in one of the known roots.
    pub alive: bool,
    /// Config dir the transcript lives under; `None` when not alive.
    pub config_dir: Option<String>,
    /// Last working directory the conversation records.
    pub cwd: Option<String>,
    pub end: SessionEnd,
    /// Last permission mode the CLI wrote down (`permission-mode` records).
    pub permission_mode: Option<String>,
    pub mtime_ms: Option<u64>,
}

/// One probe call for many session ids, plus what the caller needs to say
/// which bank a tab's shell runs in.
#[derive(Serialize, Debug)]
pub struct ProbeReport {
    /// Claude's config dir when `CLAUDE_CONFIG_DIR` is unset: `$HOME/.claude`.
    pub home_default_dir: Option<String>,
    /// `CLAUDE_CONFIG_DIR` of the app process: a pane spawned without a value
    /// of its own inherits exactly this.
    pub app_config_dir: Option<String>,
    /// `env -u` exists (unix): the only safe way to resume the default bank
    /// inside a tab whose shell exports another config dir.
    pub can_unset_env: bool,
    /// Roots that could not be listed for a reason other than not being
    /// there (a mount away, a permission). With one of these standing, an
    /// `alive: false` is an answer about a bank the probe could not read,
    /// not about a transcript that is gone: the caller reads it as
    /// inconclusive, never as an absence.
    pub unreadable_roots: usize,
    pub sessions: Vec<SessionProbe>,
}

/// How far back the probe reads a transcript, and how many lines it keeps.
/// A transcript line can be most of a megabyte (a pasted tool result), so the
/// window is larger than the tail the AI at Work polls.
const PROBE_WINDOW: u64 = 4 * 1024 * 1024;
const PROBE_MAX_LINES: usize = 4000;

#[derive(Default, Debug, PartialEq, Eq)]
struct TailState {
    end: SessionEnd,
    cwd: Option<String>,
    permission_mode: Option<String>,
}

fn string_field(value: &serde_json::Value, key: &str) -> Option<String> {
    match value.get(key) {
        Some(serde_json::Value::String(s)) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

fn text_blocks(content: &serde_json::Value) -> Vec<String> {
    let mut out = Vec::new();
    match content {
        serde_json::Value::String(s) => out.push(s.clone()),
        serde_json::Value::Array(items) => {
            for item in items {
                if let Some(text) = string_field(item, "text") {
                    out.push(text);
                }
            }
        }
        _ => {}
    }
    out
}

const INTERRUPTED: &str = "[Request interrupted by user";

/// What one conversation record says about the turn, given the state before
/// it. `None` = the record is not a move in the conversation (a local command
/// the person ran) and the previous state stands.
#[derive(Debug)]
enum Move {
    Ended,
    Pending,
    Interrupted,
}

fn record_move(root: &serde_json::Value) -> Option<Move> {
    let message = root.get("message")?;
    let content = message.get("content").unwrap_or(&serde_json::Value::Null);
    if message.get("role").and_then(|r| r.as_str()) == Some("assistant") {
        let closed = message.get("stop_reason").and_then(|s| s.as_str()) == Some("end_turn");
        return Some(if closed { Move::Ended } else { Move::Pending });
    }
    let texts = text_blocks(content);
    let spoken = texts.iter().map(|t| t.trim_start()).find(|t| !t.is_empty());
    match spoken {
        Some(text) if text.starts_with(INTERRUPTED) => Some(Move::Interrupted),
        // `/model`, `!ls`: the CLI answers these itself, the model never moves.
        Some(text) if text.starts_with("<command-name>") || text.starts_with("<local-command") => {
            None
        }
        // A prompt, a notice the harness wrote in the user's voice: the
        // model's move is expected.
        Some(_) => Some(Move::Pending),
        // Tool results only: the model was to answer them, unless the
        // person had just interrupted and these are the calls they stopped.
        None => Some(Move::Pending),
    }
}

fn is_tool_results_only(root: &serde_json::Value) -> bool {
    match root.get("message").and_then(|m| m.get("content")) {
        Some(serde_json::Value::Array(items)) => {
            !items.is_empty()
                && items.iter().all(|item| {
                    item.get("type").and_then(|t| t.as_str()) == Some("tool_result")
                })
        }
        _ => false,
    }
}

fn head_has(line: &str, needle: &[u8]) -> bool {
    let bytes = line.as_bytes();
    let head = &bytes[..bytes.len().min(needle.len() + 96)];
    head.windows(needle.len()).any(|w| w == needle)
}

/// Folds the last records of a transcript into its end state. Only
/// conversation records (assistant/user, main chain) and permission-mode
/// records change the state; everything else the CLI bookkeeps is skipped.
fn transcript_end(lines: impl IntoIterator<Item = impl AsRef<str>>) -> TailState {
    let mut state = TailState::default();
    for line in lines {
        let full = line.as_ref();
        let Some(line) = full.strip_prefix('{') else {
            continue;
        };
        // The CLI's own bookkeeping always opens with `"type":`; a
        // conversation record opens with its parent pointer.
        if line.starts_with("\"type\":") {
            if line.starts_with("\"type\":\"permission-mode\"") {
                if let Ok(value) = serde_json::from_str::<serde_json::Value>(full) {
                    if let Some(mode) = string_field(&value, "permissionMode") {
                        state.permission_mode = Some(mode);
                    }
                }
            }
            continue;
        }
        if !line.starts_with("\"parentUuid\":") {
            continue;
        }
        // Attachments and system notes share the opening with conversation
        // records; neither changes the end state.
        if head_has(line, b"\"attachment\":") || head_has(line, b"\"type\":\"system\"") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(full) else {
            continue;
        };
        if value.get("isSidechain").and_then(|s| s.as_bool()) == Some(true) {
            continue;
        }
        if let Some(cwd) = string_field(&value, "cwd") {
            state.cwd = Some(cwd);
        }
        if let Some(mode) = string_field(&value, "permissionMode") {
            state.permission_mode = Some(mode);
        }
        match record_move(&value) {
            Some(Move::Ended) => state.end = SessionEnd::Finished,
            Some(Move::Pending) => {
                let stopped_calls = state.end == SessionEnd::UserInterrupted && is_tool_results_only(&value);
                if !stopped_calls {
                    state.end = SessionEnd::InTask;
                }
            }
            Some(Move::Interrupted) => state.end = SessionEnd::UserInterrupted,
            None => {}
        }
    }
    state
}

/// The last `PROBE_WINDOW` bytes of a transcript as whole lines (the leading
/// fragment is dropped), newest last, capped at `PROBE_MAX_LINES` lines.
fn probe_lines(path: &Path) -> Vec<String> {
    let Ok(mut file) = File::open(path) else {
        return Vec::new();
    };
    let Ok(len) = file.metadata().map(|m| m.len()) else {
        return Vec::new();
    };
    let start = len.saturating_sub(PROBE_WINDOW);
    let take = (len - start) as usize;
    if take == 0 {
        return Vec::new();
    }
    if file.seek(SeekFrom::Start(start)).is_err() {
        return Vec::new();
    }
    let mut buf = vec![0u8; take];
    if file.read_exact(&mut buf).is_err() {
        return Vec::new();
    }
    let (text, _) = take_utf8(buf);
    let mut lines: Vec<&str> = text.split('\n').filter(|l| !l.trim().is_empty()).collect();
    if start > 0 && !lines.is_empty() {
        lines.remove(0);
    }
    let skip = lines.len().saturating_sub(PROBE_MAX_LINES);
    lines[skip..].iter().map(|l| l.to_string()).collect()
}

/// Claude's config dir when `CLAUDE_CONFIG_DIR` is unset: `$HOME/.claude`.
pub(crate) fn home_default_dir() -> Option<String> {
    dirs::home_dir().map(|h| h.join(".claude").to_string_lossy().into_owned())
}

/// One session across every root: where its transcript lives and how its
/// last turn ended. No transcript: `alive` is false and nothing else is read.
pub(crate) fn probe_session(roots: &[PathBuf], session: &str) -> SessionProbe {
    let dead = |alive| SessionProbe {
        session_id: session.to_string(),
        alive,
        config_dir: None,
        cwd: None,
        end: SessionEnd::Unknown,
        permission_mode: None,
        mtime_ms: None,
    };
    let Some(path) = find_session_in_roots(roots, session) else {
        return dead(false);
    };
    let lines = probe_lines(&path);
    let state = transcript_end(&lines);
    SessionProbe {
        config_dir: path
            .parent()
            .and_then(|p| p.parent())
            .map(config_dir_of),
        cwd: state.cwd,
        end: if lines.is_empty() { SessionEnd::Unknown } else { state.end },
        permission_mode: state.permission_mode,
        mtime_ms: std::fs::metadata(&path).ok().and_then(|meta| modified_ms(&meta)),
        ..dead(true)
    }
}

/// Session ids come from micah-spaces.json: only a strict uuid is ever turned
/// into a file name, and no more than a screenful of tabs is probed at once.
#[tauri::command]
pub async fn claude_sessions_probe(ids: Vec<String>) -> ProbeReport {
    let app_config_dir = std::env::var("CLAUDE_CONFIG_DIR")
        .ok()
        .filter(|d| !d.trim().is_empty() && Path::new(d).is_absolute());
    let (sessions, unreadable_roots) = tauri::async_runtime::spawn_blocking(move || {
        let roots = dirs::home_dir()
            .map(|h| transcript_roots(&h))
            .unwrap_or_default();
        let unreadable = count_unreadable_roots(&roots);
        let mut seen = std::collections::HashSet::new();
        let sessions = ids
            .into_iter()
            .take(64)
            .filter_map(|id| {
                let id = id.to_ascii_lowercase();
                is_uuid(&id).then_some(id).filter(|id| seen.insert(id.clone()))
            })
            .map(|id| probe_session(&roots, &id))
            .collect();
        (sessions, unreadable)
    })
    .await
    .unwrap_or_default();
    ProbeReport {
        home_default_dir: home_default_dir(),
        app_config_dir,
        can_unset_env: cfg!(unix),
        unreadable_roots,
        sessions,
    }
}

/// New bytes of a session transcript. With `agent`, the transcript of that
/// sub-agent of the session instead: the path is derived from the session
/// file that was found (never by probing the roots again, which could land on
/// the other root) plus a name that has to pass `is_agent_id`.
#[tauri::command]
pub async fn claude_session_tail(
    session_id: String,
    offset: Option<u64>,
    agent: Option<String>,
) -> Result<SessionTail, String> {
    if !is_uuid(&session_id) {
        return Err("invalid session id".into());
    }
    if let Some(agent) = agent.as_deref() {
        if !is_agent_id(agent) {
            return Err("invalid sub-agent id".into());
        }
    }
    let roots = match dirs::home_dir() {
        Some(home) => transcript_roots(&home),
        None => return Ok(empty_tail(false)),
    };
    let Some(session_file) = find_session_in_roots(&roots, &session_id.to_lowercase()) else {
        return Ok(empty_tail(false));
    };
    match agent {
        Some(agent) => {
            let path = agent_transcript(&subagents_dir(&session_file), &agent);
            if path.is_file() {
                tail_file(&path, offset)
            } else {
                Ok(empty_tail(false))
            }
        }
        None => tail_file(&session_file, offset).map(|tail| SessionTail {
            away: dirs::home_dir().is_some_and(|home| ran_elsewhere(&session_file, &home)),
            ..tail
        }),
    }
}

/// Sub-agents of a session, by name only; their transcripts are read with
/// `claude_session_tail` + `agent`.
#[tauri::command]
pub async fn claude_session_subagents(
    session_id: String,
) -> Result<Vec<SubagentInfo>, String> {
    if !is_uuid(&session_id) {
        return Err("invalid session id".into());
    }
    let roots = match dirs::home_dir() {
        Some(home) => transcript_roots(&home),
        None => return Ok(Vec::new()),
    };
    tauri::async_runtime::spawn_blocking(move || {
        find_session_in_roots(&roots, &session_id.to_lowercase())
            .map(|path| list_subagents(&subagents_dir(&path)))
            .unwrap_or_default()
    })
    .await
    .map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// Work the session left in the background: the AI sessions one of its tools
// launched, and the output of the commands the harness moved to the
// background. What "Sendo feito agora" shows of them (20/12).
// ---------------------------------------------------------------------------

/// Every AI session a tool of some session launched, alive now. Which are
/// the panel's is the caller's to say: it keeps the ones whose `launcher` is
/// the session it shows.
#[tauri::command]
pub async fn claude_executors() -> Vec<crate::modules::pty::claude_proc::ClaudeExecutor> {
    tauri::async_runtime::spawn_blocking(crate::modules::pty::claude_proc::executors)
        .await
        .unwrap_or_default()
}

/// What of the sessions' work is alive on this machine, by its processes.
#[tauri::command]
pub async fn claude_live_work() -> crate::modules::pty::claude_proc::LiveWork {
    tauri::async_runtime::spawn_blocking(crate::modules::pty::claude_proc::live_work)
        .await
        .unwrap_or_default()
}

/// Bytes of a background task's output read back per ask: what it is doing
/// now is in the last lines.
const TASK_OUTPUT_TAIL: u64 = 4096;
/// Bytes read back when the person opens the task to read all of it.
const TASK_OUTPUT_WHOLE: u64 = 1024 * 1024;

#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct TaskOutput {
    /// The end of the file, starting at a whole line. The caller masks it
    /// before any of it is shown.
    pub tail: String,
    /// Last write of the file, in ms since the epoch.
    pub mtime_ms: Option<u64>,
    /// The file is longer than what was read of it.
    pub clipped: bool,
}

/// The end of the output file of a background task. The path arrives over
/// IPC from a transcript, so it is trusted with nothing: only the harness's
/// own file, under `<tmp>/claude-*`, named `*.output`, reached without `..`,
/// and a regular file (a link is refused). `tmp` is injected so the rule is
/// tested without a `/tmp` of its own.
pub(crate) fn task_output_tail(path: &str, tmp: &Path, max: u64) -> Option<TaskOutput> {
    let file = Path::new(path);
    if !file.is_absolute() {
        return None;
    }
    // The path must sit INSIDE `tmp/claude-*`, compared by components: a
    // string prefix with a literal '/' never matched on Windows (its tmp
    // carries '\'), and the old components walk refused every absolute
    // Windows path outright (their Prefix component is not RootDir/Normal).
    // Components also refuse `..` and `.` below, so traversal dies before
    // the disk is touched.
    let mut parts = file.components();
    for expected in tmp.components() {
        if parts.next() != Some(expected) {
            return None;
        }
    }
    match parts.next() {
        Some(std::path::Component::Normal(n)) if n.to_string_lossy().starts_with("claude-") => {}
        _ => return None,
    }
    for part in parts {
        if !matches!(part, std::path::Component::Normal(_)) {
            return None;
        }
    }
    if !file.file_name()?.to_str()?.ends_with(".output") {
        return None;
    }
    let meta = std::fs::symlink_metadata(file).ok()?;
    if !meta.file_type().is_file() {
        return None;
    }
    let mut handle = File::open(file).ok()?;
    let len = meta.len();
    let start = len.saturating_sub(max);
    handle.seek(SeekFrom::Start(start)).ok()?;
    let mut buf = vec![0u8; (len - start) as usize];
    handle.read_exact(&mut buf).ok()?;
    let (text, _) = take_utf8(buf);
    // What was read from the middle of the file opens with half a line.
    let tail = if start > 0 {
        text.split_once('\n').map_or(String::new(), |(_, rest)| rest.to_string())
    } else {
        text
    };
    Some(TaskOutput {
        tail,
        mtime_ms: modified_ms(&meta),
        clipped: start > 0,
    })
}

/// The end of the output of a background task of the harness, when the path
/// is one the harness wrote.
#[tauri::command]
pub async fn claude_task_output(path: String, whole: Option<bool>) -> Option<TaskOutput> {
    let max = if whole.unwrap_or(false) {
        TASK_OUTPUT_WHOLE
    } else {
        TASK_OUTPUT_TAIL
    };
    tauri::async_runtime::spawn_blocking(move || {
        task_output_tail(&path, &std::env::temp_dir(), max)
    })
    .await
    .unwrap_or_default()
}

// ---------------------------------------------------------------------------
// Recent sessions of a repository (auto-connect + manual picker).
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone, PartialEq, Eq, Debug)]
pub struct RecentSession {
    pub session_id: String,
    pub mtime_ms: i64,
    pub size_bytes: u64,
}

/// Project dir name the harness derives from a cwd: every non
/// ascii-alphanumeric char becomes '-' ("C:\repo x" -> "C--repo-x"). Accents
/// are a premise (unverifiable on this machine's disk evidence); a diverging
/// harness convention yields an empty list, which fails safe.
fn munge_project_dir(cwd: &str) -> String {
    cwd.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

/// Comparison base for paths from different sources (OSC 7, JSON-escaped
/// transcript fields): segments, case folded, JSON escapes undone. Segment
/// equality gives "micah" a hard boundary against "micah-old".
fn path_segments(p: &str) -> Vec<String> {
    p.replace("\\\\", "\\")
        .replace("\\/", "/")
        .replace('\\', "/")
        .split('/')
        .filter(|s| !s.is_empty() && *s != ".")
        .map(|s| s.to_lowercase())
        .collect()
}

/// True when `cwd` is `root` itself or a path inside it.
fn segments_inside(cwd: &[String], root: &[String]) -> bool {
    if root.is_empty() || cwd.len() < root.len() {
        return false;
    }
    cwd[..root.len()] == *root
}

/// Cap on transcripts considered per project dir: a busy repo accumulates
/// hundreds of jsonl and the caller only ever wants a top list.
const MAX_LISTED_PER_DIR: usize = 300;
const DEFAULT_LIMIT: usize = 5;
const HARD_LIMIT: usize = 50;
/// Bytes of the first line read to recover the session's real cwd; line one
/// of a transcript carries "cwd" for every harness version seen so far.
const CWD_SNIFF: u64 = 4096;

/// True when the transcript's own first-line cwd sits inside `root`. Falls
/// back to `true` (dir-based candidate stands) when the line is unreadable
/// or has no cwd field: verification tightens, never drops silently.
fn transcript_cwd_inside(path: &Path, root: &[String]) -> bool {
    let Ok(mut file) = File::open(path) else {
        return true;
    };
    let mut buf = vec![0u8; CWD_SNIFF as usize];
    let Ok(n) = file.read(&mut buf) else {
        return true;
    };
    let text = String::from_utf8_lossy(&buf[..n]);
    // Line one carries the session cwd ("cwd":"C:\\proj"); compact and
    // spaced variants both accepted. No match keeps the dir-based verdict.
    let rest = text
        .find("\"cwd\":\"")
        .map(|i| &text[i + "\"cwd\":\"".len()..])
        .or_else(|| {
            text.find("\"cwd\": \"").map(|i| &text[i + "\"cwd\": \"".len()..])
        });
    let Some(rest) = rest else {
        return true;
    };
    let cwd: String = rest.chars().take_while(|&c| c != '"').collect();
    if cwd.is_empty() {
        return true;
    }
    segments_inside(&path_segments(&cwd), root)
}

fn list_recent_in_dir(
    dir: &Path,
    out: &mut Vec<RecentSession>,
) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut names: Vec<String> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let stem = name.strip_suffix(".jsonl")?.to_string();
            if is_uuid(&stem) {
                Some(name)
            } else {
                None
            }
        })
        .collect();
    names.sort();
    names.truncate(MAX_LISTED_PER_DIR);
    for name in names {
        let path = dir.join(&name);
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        let mtime_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let session_id = name.trim_end_matches(".jsonl").to_string();
        out.push(RecentSession {
            session_id,
            mtime_ms,
            size_bytes: meta.len(),
        });
    }
}

/// Repo-scoped candidates for ONE candidate root: munged dir of the root
/// exactly plus dirs extending it (launches from subdirs), each verified by
/// the transcript's own first-line cwd, so sibling dirs like "micah-old" do
/// not leak in.
fn collect_for_candidate(
    roots: &[PathBuf],
    candidate: &str,
) -> Vec<RecentSession> {
    let munged = munge_project_dir(candidate);
    let root_segs = path_segments(candidate);
    let extending: String = format!("{munged}-");
    let mut out: Vec<RecentSession> = Vec::new();
    for root in roots {
        let Ok(entries) = std::fs::read_dir(root) else {
            continue;
        };
        for entry in entries.flatten() {
            let dir_name = entry.file_name().to_string_lossy().into_owned();
            if dir_name != munged && !dir_name.starts_with(&extending) {
                continue;
            }
            if !entry.path().is_dir() {
                continue;
            }
            list_recent_in_dir(&entry.path(), &mut out);
        }
    }
    out.retain(|s| {
        // Verified per transcript: the session's own cwd must sit in the
        // candidate. A candidate we cannot even find again keeps its
        // dir-based verdict (verification tightens, never invents).
        find_session_in_roots(roots, &s.session_id)
            .map(|p| transcript_cwd_inside(&p, &root_segs))
            .unwrap_or(true)
    });
    out
}

/// Root of a repository: holds a `.git` directory, or a `.git` file (linked
/// worktrees and submodules keep a pointer).
fn is_repo_root(dir: &Path) -> bool {
    std::fs::metadata(dir.join(".git")).is_ok()
}

/// Sessions for a pane cwd: those of the cwd itself, else those of the one
/// repository the cwd is inside. No other ancestor is ever probed, so a pane
/// in a loose directory never inherits the sessions of its parent, of the
/// home dir or of a mount: the pane shows the AI of its own directory or of
/// its repository, and nothing otherwise.
fn collect_repo_sessions(roots: &[PathBuf], cwd: &str) -> Vec<RecentSession> {
    collect_repo_sessions_with(roots, cwd, is_repo_root)
}

/// A cwd under /mnt sits on a remote mount (CIFS/NFS): probing its ancestors
/// for a repository root would stat the mount itself, and a mount that is
/// down hangs the worker instead of answering with an error (measured in the
/// NAS outage of 15/12, os error 112). Under /mnt the walk stops at the cwd:
/// the directory itself is still matched against the transcript roots, which
/// live on the local disk, but no ancestor is ever probed.
fn is_remote_mount_path(cwd: &str) -> bool {
    let slashed = cwd.replace('\\', "/");
    slashed == "/mnt" || slashed.starts_with("/mnt/")
}

/// `is_repo_root` is injected so the walk is tested without a `.git` on disk.
fn collect_repo_sessions_with(
    roots: &[PathBuf],
    cwd: &str,
    is_repo_root: impl Fn(&Path) -> bool,
) -> Vec<RecentSession> {
    let slashed = cwd.replace('\\', "/");
    let raw_parts: Vec<&str> = slashed
        .split('/')
        .filter(|s| !s.is_empty() && *s != ".")
        .collect();
    // The leading slash is part of the path: without it "/tmp/proj" would be
    // probed as "tmp-proj" and never match the directory the harness made.
    let absolute = slashed.starts_with('/');
    // Depth 1 is the bare drive ("C:") on Windows: its munge prefix would
    // match every project on the machine with a vacuous cwd check, and the
    // explicit global collect covers that case far cheaper (auditor 5). On a
    // rooted path depth 1 is a real directory ("/tmp").
    let shallowest = if absolute { 1 } else { 2 };
    let path_at = |depth: usize| {
        let mut candidate = raw_parts[..depth].join("/");
        if absolute {
            candidate.insert(0, '/');
        }
        candidate
    };
    if raw_parts.len() < shallowest {
        return Vec::new();
    }
    let found = collect_for_candidate(roots, &path_at(raw_parts.len()));
    if !found.is_empty() {
        return found;
    }
    // The nearest enclosing repo root is the only ancestor probed and the
    // walk stops there: any further and an ancestor's sessions would leak in
    // through the back door of a global fallback. One `metadata` per level
    // walked (at most the depth of the path), only once the cwd has nothing.
    // A remote-mount cwd never walks: see `is_remote_mount_path`.
    if is_remote_mount_path(cwd) {
        return Vec::new();
    }
    for depth in (shallowest..raw_parts.len()).rev() {
        let parent = path_at(depth);
        if is_repo_root(Path::new(&parent)) {
            return collect_for_candidate(roots, &parent);
        }
    }
    Vec::new()
}

/// Freshest sessions across every project dir (auto-connect fallback when
/// the pane cwd is not inside a repository).
fn collect_global_sessions(roots: &[PathBuf]) -> Vec<RecentSession> {
    let mut out: Vec<RecentSession> = Vec::new();
    for root in roots {
        let Ok(entries) = std::fs::read_dir(root) else {
            continue;
        };
        let mut dirs: Vec<std::fs::DirEntry> =
            entries.flatten().filter(|e| e.path().is_dir()).collect();
        dirs.sort_by_key(|e| e.file_name());
        for entry in dirs {
            list_recent_in_dir(&entry.path(), &mut out);
        }
    }
    out
}

/// Roots to list when the caller speaks for one Claude process. A process
/// that names its config dir keeps its transcripts under that root alone:
/// the session it is writing is looked for there, never in the other root,
/// where a conversation closed a second ago is still the newest by mtime.
/// Anything but an absolute path is not a config dir and lists every root.
fn roots_of(home: &Path, config_dir: Option<&str>) -> Vec<PathBuf> {
    match config_dir.map(str::trim).filter(|d| !d.is_empty() && Path::new(d).is_absolute()) {
        Some(dir) => vec![Path::new(dir).join("projects")],
        None => transcript_roots(home),
    }
}

/// Newest first. Deterministic tie-break: mtime desc, size desc, id asc.
fn sort_newest_first(out: &mut [RecentSession]) {
    out.sort_by(|a, b| {
        b.mtime_ms
            .cmp(&a.mtime_ms)
            .then(b.size_bytes.cmp(&a.size_bytes))
            .then(a.session_id.cmp(&b.session_id))
    });
}

/// How much older than a process' start its first write may still be timed:
/// the start is known to the second, file times to the millisecond (the same
/// slack the frontend's live-recent lookup uses).
const START_SLACK_MS: u64 = 5000;

/// Session ids the live claudes of the app's panes drive right now: the one
/// the harness's registry names for the process, else the one its command
/// line names, else the newest session of its own cwd written since it
/// started, under its own config dir only, among those not born headless. A
/// claude without a readable cwd claims nothing.
///
/// The registry comes first: it says what the process drives now (it follows
/// a `/clear` and a resume inside the TUI), where the command line says what
/// it was told at its start.
pub(crate) fn claimed_sessions(home: &Path, live: &[LiveClaude]) -> Vec<String> {
    let mut out = Vec::new();
    for claude in live {
        if let Some(session) = claude.process.drives() {
            out.push(session.to_string());
            continue;
        }
        let Some(cwd) = claude.cwd.as_deref() else {
            continue;
        };
        let roots = roots_of(home, claude.process.config_dir.as_deref());
        let mut recent = collect_repo_sessions(&roots, cwd);
        sort_newest_first(&mut recent);
        let since = claude.process.started_ms.saturating_sub(START_SLACK_MS) as i64;
        if let Some(claim) = recent
            .iter()
            .find(|s| s.mtime_ms >= since && !session_born_headless(&roots, &s.session_id))
        {
            out.push(claim.session_id.clone());
        }
    }
    out
}

/// How much of a transcript is read to find its first prompt. Measured 21/12
/// over 1611 sessions of a machine: the first prompt sat 159 KB in at the
/// median and 305 KB at the farthest.
const BIRTH_SNIFF: u64 = 512 * 1024;

/// How the harness signs a line it wrote in the user's voice (a task
/// notification, a slash command echo, the note of an interruption), the
/// prefixes of `isHarnessNotice` on the frontend.
fn harness_note(text: &str) -> bool {
    let text = text.trim_start();
    [
        "<task-notification",
        "<command-",
        "<local-command",
        "<bash-",
        "<artifact",
        "<ide_opened_file",
        "<env",
        "[Request interrupted by user",
        "[SYSTEM NOTIFICATION - NOT USER INPUT]",
    ]
    .iter()
    .any(|prefix| text.starts_with(prefix))
}

/// Whether the session of a transcript was born headless: its first prompt
/// record carries `promptSource:"sdk"`, the mark of a prompt handed on the
/// command line of a `claude -p`. Measured 21/12 over 1611 sessions: every
/// headless one (1562) has it, no interactive one does (`"typed"`,
/// `"suggestion_accepted"`, `"queued"`, all with a human origin). False when
/// the first prompt is not found in what was read: what cannot be told is
/// never hidden.
///
/// An interactive CLI writes no such session: it is what a tool of another
/// session launched (measured 21/12: the newest transcript of a folder was an
/// auditor's, and the tab that worked there followed it instead of its own
/// Claude).
pub(crate) fn transcript_born_headless(path: &Path) -> bool {
    let Ok(mut file) = File::open(path) else {
        return false;
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let take = len.min(BIRTH_SNIFF) as usize;
    if take == 0 {
        return false;
    }
    let mut buf = vec![0u8; take];
    if file.read_exact(&mut buf).is_err() {
        return false;
    }
    let text = String::from_utf8_lossy(&buf);
    // What was read from the middle of the file ends in half a line.
    let complete = if (take as u64) < len {
        text.rfind('\n').unwrap_or(0)
    } else {
        text.len()
    };
    for line in text[..complete].split('\n') {
        // Only a prompt record says where its prompt came from.
        if !line.contains("\"promptSource\"") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let text_of = |key: &str| value.get(key).and_then(|v| v.as_str());
        if text_of("type") != Some("user")
            || value.get("isMeta").and_then(|v| v.as_bool()) == Some(true)
            // What the harness itself wrote in the user's voice.
            || text_of("promptSource") == Some("system")
        {
            continue;
        }
        let Some(content) = value.get("message").and_then(|m| m.get("content")) else {
            continue;
        };
        let only_results = content.as_array().is_some_and(|items| {
            !items.is_empty()
                && items
                    .iter()
                    .all(|item| item.get("type").and_then(|t| t.as_str()) == Some("tool_result"))
        });
        if only_results {
            continue;
        }
        let spoken = text_blocks(content).join("\n");
        if spoken.trim().is_empty() || harness_note(&spoken) {
            continue;
        }
        return text_of("promptSource") == Some("sdk");
    }
    false
}

/// Whether the session `id` was born headless, by the transcript the roots
/// hold of it (the copy that was written last). False when there is none.
fn session_born_headless(roots: &[PathBuf], session_id: &str) -> bool {
    find_session_in_roots(roots, session_id)
        .is_some_and(|path| transcript_born_headless(&path))
}

/// The answer to a caller that speaks for one interactive CLI and has kept
/// what was written since it started: the first of the list not born headless,
/// the only one that CLI can have written, alone. Nothing when every candidate
/// was born headless. The caller reads the first of what it is given, so a
/// session born headless may not stay ahead of the answer.
fn written_by_an_interactive(out: Vec<RecentSession>, roots: &[PathBuf]) -> Vec<RecentSession> {
    out.into_iter()
        .find(|s| !session_born_headless(roots, &s.session_id))
        .into_iter()
        .collect()
}

/// Candidates a live Claude of another pane is driving stay out: that
/// conversation belongs to its own pane, not to the asking one. The pane's
/// own live session never reaches this list (the live pick outranks the
/// automatic one), so nothing the pane follows itself is dropped here.
fn without_live_claimed(out: Vec<RecentSession>, claimed: &[String]) -> Vec<RecentSession> {
    if claimed.is_empty() {
        return out;
    }
    let claimed: std::collections::HashSet<String> = claimed
        .iter()
        .map(|s| s.to_ascii_lowercase())
        .collect();
    let mut out = out;
    out.retain(|s| !claimed.contains(&s.session_id.to_ascii_lowercase()));
    out
}

/// Sessions of one repository (when `cwd` is Some) or the freshest across
/// every project (when None), newest first. Deterministic tie-break:
/// mtime desc, size desc, id asc.
///
/// `config_dir` narrows the search to that Claude config dir and
/// `written_since_ms` keeps only the sessions written at or after that
/// instant, born headless ones aside: the interactive Claude of a pane has
/// written none of the others.
///
/// `exclude_live` drops the sessions a live Claude of any pane is driving:
/// the automatic match must never hand a pane the conversation another
/// pane's Claude is writing (the incident of 19/12: the newest session of
/// the directory was the live session of a sibling pane).
#[tauri::command]
pub async fn claude_sessions_recent(
    state: tauri::State<'_, PtyState>,
    cwd: Option<String>,
    limit: Option<u32>,
    config_dir: Option<String>,
    written_since_ms: Option<i64>,
    exclude_live: Option<bool>,
) -> Result<Vec<RecentSession>, String> {
    let limit = limit
        .map(|l| (l as usize).clamp(1, HARD_LIMIT))
        .unwrap_or(DEFAULT_LIMIT);
    let home = match dirs::home_dir() {
        Some(home) => home,
        None => return Ok(Vec::new()),
    };
    let roots = roots_of(&home, config_dir.as_deref());
    let mut out = match cwd.as_deref().map(str::trim).filter(|c| !c.is_empty())
    {
        // Repo-scoped only: the caller decides between scoped and global
        // (it knows whether the cwd smells like a project); a repo with no
        // sessions must stay empty so the dark city has its honest moment.
        Some(cwd) => collect_repo_sessions(&roots, cwd),
        None => collect_global_sessions(&roots),
    };
    log::debug!(
        "claude_sessions_recent cwd={:?} -> {} sessions",
        cwd,
        out.len()
    );
    sort_newest_first(&mut out);
    // The same id can surface from both roots (copied transcript): keep the
    // first (newest) occurrence of each id, not just adjacent duplicates.
    let mut seen = std::collections::HashSet::new();
    out.retain(|s| seen.insert(s.session_id.clone()));
    if exclude_live.unwrap_or(false) {
        let jobs: Vec<(u32, Option<String>)> = state
            .foreground_jobs()
            .into_iter()
            .map(|job| (job.leader, job.aba))
            .collect();
        let claimed = claimed_sessions(&home, &live_claudes_jobs(&jobs));
        out = without_live_claimed(out, &claimed);
    }
    if let Some(since) = written_since_ms {
        out.retain(|s| s.mtime_ms >= since);
        out = written_by_an_interactive(out, &roots);
    }
    out.truncate(limit);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::modules::pty::claude_proc::ClaudeProcess;
    use std::cell::Cell;
    use std::io::Write;

    fn write_session(root: &Path, project: &str, session: &str, body: &[u8]) -> PathBuf {
        let dir = root.join(project);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("{session}.jsonl"));
        let mut f = File::create(&path).unwrap();
        f.write_all(body).unwrap();
        path
    }

    const SESSION: &str = "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e42";

    #[test]
    fn finds_the_session_one_level_deep() {
        let tmp = tempfile::tempdir().unwrap();
        let path = write_session(tmp.path(), "C--proj", SESSION, b"{}\n");
        assert_eq!(find_session_file(tmp.path(), SESSION), Some(path));
        assert_eq!(find_session_file(tmp.path(), "0000-missing"), None);
    }

    #[test]
    fn a_root_that_is_not_there_is_not_an_unread_root() {
        let present = tempfile::tempdir().unwrap();
        let absent = present.path().join("nao-existe");
        // A file where a root should be: listing it fails with something
        // other than NotFound — the probe could not read that bank.
        let impostor = present.path().join("impostor");
        std::fs::write(&impostor, b"x").unwrap();
        assert_eq!(count_unreadable_roots(&[present.path().to_path_buf()]), 0);
        assert_eq!(count_unreadable_roots(std::slice::from_ref(&absent)), 0);
        assert_eq!(
            count_unreadable_roots(&[absent, impostor, present.path().to_path_buf()]),
            1
        );
    }

    #[test]
    fn falls_through_to_the_second_root() {
        let primary = tempfile::tempdir().unwrap();
        let secondary = tempfile::tempdir().unwrap();
        let path = write_session(secondary.path(), "C--proj", SESSION, b"{}\n");
        let roots = vec![primary.path().to_path_buf(), secondary.path().to_path_buf()];
        assert_eq!(find_session_in_roots(&roots, SESSION), Some(path));
        // the primary root still wins when both hold the id
        let first = write_session(primary.path(), "C--proj", SESSION, b"{}\n");
        assert_eq!(find_session_in_roots(&roots, SESSION), Some(first));
    }

    #[test]
    fn a_fresher_copy_in_the_secondary_root_wins() {
        let primary = tempfile::tempdir().unwrap();
        let secondary = tempfile::tempdir().unwrap();
        let roots = vec![primary.path().to_path_buf(), secondary.path().to_path_buf()];
        let old = write_session(primary.path(), "C--proj", SESSION, b"{}\n");
        let newer = write_session(secondary.path(), "C--proj", SESSION, b"{}\n");
        let written = std::time::UNIX_EPOCH + std::time::Duration::from_millis(1_700_000_000_000);
        File::options().write(true).open(&old).unwrap().set_modified(written).unwrap();
        let later = written + std::time::Duration::from_millis(500);
        File::options().write(true).open(&newer).unwrap().set_modified(later).unwrap();
        // The copy that kept moving is the transcript: the stale primary copy
        // must not be what gets tailed.
        assert_eq!(find_session_in_roots(&roots, SESSION), Some(newer));
    }

    #[test]
    fn equal_mtime_takes_the_primary_root() {
        let primary = tempfile::tempdir().unwrap();
        let secondary = tempfile::tempdir().unwrap();
        let roots = vec![primary.path().to_path_buf(), secondary.path().to_path_buf()];
        let first = write_session(primary.path(), "C--proj", SESSION, b"{}\n");
        let second = write_session(secondary.path(), "C--proj", SESSION, b"{}\n");
        let written = std::time::UNIX_EPOCH + std::time::Duration::from_millis(1_700_000_000_000);
        File::options().write(true).open(&first).unwrap().set_modified(written).unwrap();
        File::options().write(true).open(&second).unwrap().set_modified(written).unwrap();
        // Copied transcript, never rewritten: the primary root decides, not
        // the order read_dir happened to list.
        assert_eq!(find_session_in_roots(&roots, SESSION), Some(first));
    }

    #[test]
    fn an_unlistable_root_is_skipped_not_fatal() {
        let primary = tempfile::tempdir().unwrap();
        let secondary = tempfile::tempdir().unwrap();
        let path = write_session(secondary.path(), "C--proj", SESSION, b"{}\n");
        // The first root does not exist: the search must still reach the
        // second one (the old early-return hid every later root behind a
        // failing first read_dir).
        let roots = vec![primary.path().join("missing"), secondary.path().to_path_buf()];
        assert_eq!(find_session_in_roots(&roots, SESSION), Some(path));
    }

    // ---- probe: how the last turn ended (shapes measured on 2.1.353) ----

    fn assistant(stop: Option<&str>, blocks: &str) -> String {
        let stop = match stop {
            Some(s) => format!(r#""stop_reason":"{s}""#),
            None => "\"stop_reason\":null".to_string(),
        };
        r#"{"parentUuid":"6f1c2e9a-3b4d-4e5f-8a7b-1c2d3e4f5a6b","isSidechain":false,"cwd":"/home/u/proj","type":"assistant","message":{"role":"assistant","#.to_string()
            + &stop
            + r#","content":[{"#
            + blocks
            + "}]}}"
    }

    fn user(content: &str) -> String {
        format!(
            "{{\"parentUuid\":\"6f1c2e9a-3b4d-4e5f-8a7b-1c2d3e4f5a6b\",\"isSidechain\":false,\"promptId\":\"a1b2c3d4-0000-4000-8000-000000000001\",\"cwd\":\"/home/u/proj\",\"type\":\"user\",\"permissionMode\":\"bypassPermissions\",\"message\":{{\"role\":\"user\",\"content\":{content}}}}}"
        )
    }

    const TOOL_USE: &str = r#""type":"tool_use","id":"toolu_1","name":"Bash","input":{"command":"sleep 2"}"#;
    const TOOL_RESULT: &str = r#"[{"type":"tool_result","tool_use_id":"toolu_1","content":"done"}]"#;
    const BOOKKEEPING: [&str; 6] = [
        r#"{"type":"last-prompt","lastPrompt":"x"}"#,
        r#"{"type":"api-request-route","provider":"firstParty","credential":"oauth"}"#,
        r#"{"type":"cost-state","v":1}"#,
        r#"{"type":"mode","mode":"normal","sessionId":"x"}"#,
        r#"{"type":"api-request-blob","sessionId":"x","hash":"h","message":{"role":"user","content":[{"type":"text","text":"fake prompt"}]}}"#,
        r#"{"type":"call-started","timestamp":"2026-12-19T18:51:19.807Z"}"#,
    ];

    fn end_of(lines: &[String]) -> SessionEnd {
        transcript_end(lines.iter().map(|l| l.as_str())).end
    }


    #[test]
    fn a_closed_turn_is_finished_whatever_the_cli_wrote_after_it() {
        let mut lines = vec![
            user(r#""continue a tarefa""#),
            assistant(Some("tool_use"), TOOL_USE),
            user(TOOL_RESULT),
            assistant(Some("end_turn"), r#""type":"text","text":"pronto""#),
        ];
        lines.extend(BOOKKEEPING.iter().map(|s| s.to_string()));
        lines.push(
            r#"{"parentUuid":"x","isSidechain":false,"type":"system","subtype":"turn_duration","durationMs":181931}"#.to_string(),
        );
        assert_eq!(end_of(&lines), SessionEnd::Finished);
    }

    #[test]
    fn a_turn_cut_by_a_kill_is_in_task_in_every_measured_shape() {
        // Killed while the tool ran: the call has no result.
        let mut a = vec![user(r#""faca""#), assistant(Some("tool_use"), TOOL_USE)];
        a.extend(BOOKKEEPING.iter().map(|s| s.to_string()));
        assert_eq!(end_of(&a), SessionEnd::InTask);
        // Killed after the tool returned, before the model answered.
        assert_eq!(
            end_of(&[
                user(r#""faca""#),
                assistant(Some("tool_use"), TOOL_USE),
                user(TOOL_RESULT),
            ]),
            SessionEnd::InTask
        );
        // Killed before the first answer.
        assert_eq!(end_of(&[user(r#""faca""#)]), SessionEnd::InTask);
        // Cut mid-answer, or stopped by a usage limit.
        assert_eq!(end_of(&[assistant(None, r#""type":"text","text":"…""#)]), SessionEnd::InTask);
        assert_eq!(
            end_of(&[
                user(r#""faca""#),
                assistant(Some("stop_sequence"), r#""type":"text","text":"You've hit your 5-hour limit""#),
            ]),
            SessionEnd::InTask
        );
        // A harness notice the model never answered (background task ended).
        assert_eq!(end_of(&[user(r#""<task-notification>\n<status>completed</status>""#)]), SessionEnd::InTask);
    }

    #[test]
    fn the_persons_interrupt_stays_their_call_even_with_the_calls_they_stopped() {
        assert_eq!(end_of(&[user(r#""[Request interrupted by user]""#)]), SessionEnd::UserInterrupted);
        assert_eq!(
            end_of(&[
                user(r#""faca""#),
                assistant(Some("tool_use"), TOOL_USE),
                user(r#""[Request interrupted by user for tool use]""#),
                user(TOOL_RESULT),
            ]),
            SessionEnd::UserInterrupted
        );
        // A new prompt after the interrupt is work again.
        assert_eq!(
            end_of(&[
                user(r#""[Request interrupted by user]""#),
                user(r#""agora sim""#),
                assistant(Some("tool_use"), TOOL_USE),
            ]),
            SessionEnd::InTask
        );
    }

    #[test]
    fn a_local_command_or_an_empty_transcript_decides_nothing() {
        let mut lines = vec![assistant(Some("end_turn"), r#""type":"text","text":"pronto""#)];
        lines.push(user(r#""<command-name>/model</command-name>\n<command-message>model</command-message>""#));
        lines.push(user(r#""<local-command-stdout>Set model to glm</local-command-stdout>""#));
        assert_eq!(end_of(&lines), SessionEnd::Finished);
        // The interrupt marker is in a tool result's content, not spoken.
        assert_eq!(
            end_of(&[
                assistant(Some("tool_use"), TOOL_USE),
                user(r#"[{"type":"tool_result","tool_use_id":"toolu_1","content":"[Request interrupted by user for tool use]"}]"#),
            ]),
            SessionEnd::InTask
        );
        assert_eq!(end_of(&[]), SessionEnd::Unknown);
        assert_eq!(end_of(&BOOKKEEPING.iter().map(|s| s.to_string()).collect::<Vec<_>>()), SessionEnd::Unknown);
    }

    #[test]
    fn the_probe_reads_the_bank_the_cwd_and_the_permission_mode() {
        let mut lines = vec![r#"{"type":"permission-mode","permissionMode":"auto","sessionId":"x"}"#.to_string()];
        lines.push(user(r#""faca""#));
        lines.push(r#"{"type":"mode","mode":"normal","sessionId":"x"}"#.to_string());
        let state = transcript_end(lines.iter().map(|l| l.as_str()));
        assert_eq!(state.cwd.as_deref(), Some("/home/u/proj"));
        assert_eq!(state.permission_mode.as_deref(), Some("bypassPermissions"));

        // The transcript lives only in the secondary bank: alive there, and
        // the config dir is the bank, not the `projects` folder.
        let primary = tempfile::tempdir().unwrap();
        let secondary = tempfile::tempdir().unwrap();
        let session = "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e42";
        let path = write_session(&secondary.path().join("projects"), "-home-u-proj", session, b"{}\n");
        let roots = vec![primary.path().join("projects"), secondary.path().join("projects")];
        let found = find_session_in_roots(&roots, session).unwrap();
        assert_eq!(found, path);
        assert_eq!(config_dir_of(roots[1].as_path()), secondary.path().to_string_lossy());
        // A record glued to a bookkeeping line is not a conversation record.
        let clipped = write_session(
            &secondary.path().join("projects"),
            "-home-u-proj",
            "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e43",
            format!("{}{}\n", "{\"type\":\"cost-state\",\"v\":1}", user(r#""oi""#)).as_bytes(),
        );
        assert_eq!(end_of(&probe_lines(&clipped)), SessionEnd::Unknown);
    }

    #[test]
    fn the_probe_says_dead_only_when_no_root_has_the_transcript() {
        let primary = tempfile::tempdir().unwrap();
        let secondary = tempfile::tempdir().unwrap();
        let roots = vec![primary.path().join("projects"), secondary.path().join("projects")];
        let missing = "94144000-8101-401c-808b-f7c2291aa747";
        let dead = probe_session(&roots, missing);
        assert!(!dead.alive);
        assert_eq!((dead.config_dir, dead.cwd, dead.mtime_ms), (None, None, None));
        // A dead transcript is a dead transcript with no roots at all too.
        assert!(!probe_session(&[], missing).alive);

        // The anchor lives only in the secondary bank (the micah wrapper's).
        let session = "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e42";
        write_session(
            &secondary.path().join("projects"),
            "-home-u-proj",
            session,
            format!(
                "{}\n{}\n",
                user(r#""faca""#),
                assistant(Some("tool_use"), TOOL_USE)
            )
            .as_bytes(),
        );
        let alive = probe_session(&roots, session);
        assert!(alive.alive);
        assert_eq!(alive.config_dir.as_deref(), Some(secondary.path().to_string_lossy().as_ref()));
        assert_eq!(alive.cwd.as_deref(), Some("/home/u/proj"));
        assert_eq!(alive.end, SessionEnd::InTask);
        assert_eq!(alive.permission_mode.as_deref(), Some("bypassPermissions"));
        assert!(alive.mtime_ms.is_some());
        assert_eq!(home_default_dir(), dirs::home_dir().map(|h| h.join(".claude").to_string_lossy().into_owned()));
    }

    #[test]
    fn the_local_ai_bank_is_the_third_root() {
        let roots = transcript_roots(Path::new("/home/u"));
        assert_eq!(
            roots,
            vec![
                Path::new("/home/u/.claude/projects"),
                Path::new("/home/u/.claude-micah/projects"),
                Path::new("/home/u/.config/claude-micah-local/projects"),
            ]
        );
    }

    #[test]
    fn a_session_that_only_exists_in_the_local_bank_is_found() {
        let primary = tempfile::tempdir().unwrap();
        let secondary = tempfile::tempdir().unwrap();
        let local = tempfile::tempdir().unwrap();
        let path = write_session(
            local.path(),
            "-mnt-dsm-documents-micah-local",
            SESSION,
            b"{}\n",
        );
        let roots = vec![
            primary.path().to_path_buf(),
            secondary.path().to_path_buf(),
            local.path().to_path_buf(),
        ];
        assert_eq!(find_session_in_roots(&roots, SESSION), Some(path));
    }

    #[test]
    fn across_three_roots_the_freshest_copy_wins_and_a_tie_keeps_the_primary() {
        let primary = tempfile::tempdir().unwrap();
        let secondary = tempfile::tempdir().unwrap();
        let local = tempfile::tempdir().unwrap();
        let roots = vec![
            primary.path().to_path_buf(),
            secondary.path().to_path_buf(),
            local.path().to_path_buf(),
        ];
        let first = write_session(primary.path(), "C--proj", SESSION, b"{}\n");
        let _mid = write_session(secondary.path(), "C--proj", SESSION, b"{}\n");
        let third = write_session(local.path(), "-mnt-x", SESSION, b"{}\n");
        let written = std::time::UNIX_EPOCH + std::time::Duration::from_millis(1_700_000_000_000);
        File::options().write(true).open(&first).unwrap().set_modified(written).unwrap();
        File::options().write(true).open(&_mid).unwrap().set_modified(written).unwrap();
        File::options().write(true).open(&third).unwrap().set_modified(written).unwrap();
        // Equal mtimes on every root: the primary root decides, not read_dir
        // order (the copied-transcript rule of two roots holds for three).
        assert_eq!(find_session_in_roots(&roots, SESSION), Some(first));
        // The local copy that kept moving is the transcript: it wins over the
        // stale copies in the older roots.
        let later = written + std::time::Duration::from_millis(500);
        File::options().write(true).open(&third).unwrap().set_modified(later).unwrap();
        assert_eq!(find_session_in_roots(&roots, SESSION), Some(third));
    }

    #[test]
    fn a_config_dir_narrows_the_roots_to_its_own() {
        let home = Path::new("/home/u");
        let every = transcript_roots(home);
        assert_eq!(roots_of(home, None), every);
        // Relative, empty or blank: not a config dir, every root is listed.
        assert_eq!(roots_of(home, Some("  ")), every);
        assert_eq!(roots_of(home, Some("claude-x")), every);
        let dir = std::env::temp_dir().join(".claude-micah");
        let named = format!(" {} ", dir.to_str().unwrap());
        assert_eq!(
            roots_of(home, Some(&named)),
            vec![dir.join("projects")]
        );
    }

    #[test]
    fn first_poll_reads_from_the_start_of_a_small_file() {
        let tmp = tempfile::tempdir().unwrap();
        let path = write_session(tmp.path(), "p", SESSION, b"{\"a\":1}\n");
        let t = tail_file(&path, None).unwrap();
        assert_eq!(t.data, "{\"a\":1}\n");
        assert_eq!(t.next_offset, 8);
        assert!(!t.has_more);
        assert!(!t.clipped);
    }

    #[test]
    fn continuation_returns_only_new_bytes() {
        let tmp = tempfile::tempdir().unwrap();
        let path = write_session(tmp.path(), "p", SESSION, b"line1\n");
        let first = tail_file(&path, None).unwrap();
        std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap()
            .write_all(b"line2\n")
            .unwrap();
        let second = tail_file(&path, Some(first.next_offset)).unwrap();
        assert_eq!(second.data, "line2\n");
        assert_eq!(second.next_offset, 12);
    }

    #[test]
    fn offset_beyond_len_restarts_from_zero() {
        let tmp = tempfile::tempdir().unwrap();
        let path = write_session(tmp.path(), "p", SESSION, b"ab\n");
        let t = tail_file(&path, Some(999)).unwrap();
        assert_eq!(t.data, "ab\n");
        assert_eq!(t.next_offset, 3);
    }

    #[test]
    fn large_file_first_poll_is_clipped_and_capped() {
        let tmp = tempfile::tempdir().unwrap();
        let mut body = Vec::new();
        while body.len() < (FIRST_POLL_BACK as usize) * 2 {
            body.extend_from_slice(b"{\"pad\":\"xxxxxxxxxxxxxxxx\"}\n");
        }
        let path = write_session(tmp.path(), "p", SESSION, &body);
        let t = tail_file(&path, None).unwrap();
        assert!(t.clipped);
        assert!(t.data.len() as u64 <= MAX_CHUNK);
        assert_eq!(t.next_offset, body.len() as u64);
        assert!(!t.has_more);
    }

    #[test]
    fn sub_agent_names_are_agent_and_lower_hex_only() {
        assert!(is_agent_id("agent-ae0f48925f8d67260"));
        assert!(is_agent_id("agent-0000000000000000"));
        assert!(is_agent_id("agent-00000000000000000000"));
        assert!(!is_agent_id("agent-000000000000000"));
        for (bad, why) in [
            ("agent-ae0f48925f8d67", "short"),
            ("agent-ae0f48925f8d672600000", "long"),
            ("agent-AE0F48925F8D6726", "upper case"),
            ("agent-../../etc/passwd", "traversal"),
            ("agent-..", "dot"),
            ("agent-ae0f48925f8d6726.jsonl", "suffix smuggled in"),
            ("agent-ae0f48925f8d6726\n", "newline"),
            ("ae0f48925f8d67260", "no prefix"),
            ("", "empty"),
        ] {
            assert!(!is_agent_id(bad), "{why}: {bad:?}");
        }
    }

    #[test]
    fn sub_agent_listing_takes_only_well_named_transcripts() {
        let tmp = tempfile::tempdir().unwrap();
        let session_file = write_session(tmp.path(), "p", SESSION, b"{}\n");
        let dir = subagents_dir(&session_file);
        assert_eq!(dir, tmp.path().join("p").join(SESSION).join("subagents"));
        assert!(list_subagents(&dir).is_empty());
        std::fs::create_dir_all(&dir).unwrap();
        let good = "agent-1111111111111111";
        let good2 = "agent-2222222222222222";
        std::fs::write(agent_transcript(&dir, good), b"12345").unwrap();
        std::fs::write(agent_transcript(&dir, good2), b"1").unwrap();
        std::fs::write(
            dir.join(format!("{good2}.meta.json")),
            br#"{"toolUseId":"toolu_01ABC","finished":true}"#,
        )
        .unwrap();
        // Neighbors that must never be listed: the meta file itself, a
        // journal, an upper-case name, and a name with a path separator.
        std::fs::write(dir.join("journal.jsonl"), b"{}").unwrap();
        std::fs::write(dir.join("agent-ABCDEFabcdef0123.jsonl"), b"1").unwrap();
        // A newline is a legal filename byte only on unix; Windows refuses to
        // create it, and the filter under test is name-shape based anyway.
        #[cfg(unix)]
        std::fs::write(dir.join("..\n.jsonl"), b"1").unwrap();
        let got = list_subagents(&dir);
        assert_eq!(got.len(), 2);
        assert_eq!(got[0].agent_id, good);
        assert_eq!(got[0].size_bytes, 5);
        assert_eq!(got[0].tool_use_id, None);
        assert_eq!(got[0].finished, None);
        assert_eq!(got[0].meta_mtime_ms, None);
        assert!(got[0].mtime_ms > 0);
        assert_eq!(got[1].agent_id, good2);
        // Verbatim: the harness mingles upper case letters in tool ids, and the
        // transcript index keeps them as they are.
        assert_eq!(got[1].tool_use_id.as_deref(), Some("toolu_01ABC"));
        assert_eq!(got[1].finished, Some(true));
        assert!(got[1].meta_mtime_ms.is_some());
    }

    #[test]
    fn sub_agent_meta_is_read_once_and_says_whether_the_agent_finished() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let agent = "agent-3333333333333333";
        let meta_path = dir.join(format!("{agent}.meta.json"));

        std::fs::write(&meta_path, br#"{"toolUseId":"toolu_01A","finished":true}"#).unwrap();
        let meta = agent_meta(dir, agent).unwrap();
        assert_eq!(meta.tool_use_id.as_deref(), Some("toolu_01A"));
        assert_eq!(meta.finished, Some(true));
        assert!(meta.mtime_ms.is_some());

        // No `finished`: the harness has not closed the agent; the id is still read.
        std::fs::write(&meta_path, br#"{"toolUseId":"toolu_01B"}"#).unwrap();
        let meta = agent_meta(dir, agent).unwrap();
        assert_eq!(meta.tool_use_id.as_deref(), Some("toolu_01B"));
        assert_eq!(meta.finished, None);

        std::fs::write(&meta_path, br#"{"finished":false}"#).unwrap();
        let meta = agent_meta(dir, agent).unwrap();
        assert_eq!(meta.tool_use_id, None);
        assert_eq!(meta.finished, Some(false));

        // A meta file as long as the bound and not one byte more is still read.
        let shell = "{\"toolUseId\":\"x\",\"finished\":true,\"pad\":\"\"}";
        let with_pad = |pad: usize| {
            format!(
                "{{\"toolUseId\":\"x\",\"finished\":true,\"pad\":\"{}\"}}",
                "x".repeat(pad)
            )
        };
        let at_bound = with_pad(META_SNIFF as usize - shell.len());
        assert_eq!(at_bound.len(), META_SNIFF as usize);
        std::fs::write(&meta_path, &at_bound).unwrap();
        let meta = agent_meta(dir, agent).expect("a meta file of exactly the bound is read");
        assert_eq!(meta.finished, Some(true));

        // Not JSON, not an object, or past the bound: every field is unknown,
        // the meta file's mtime included.
        let over_bound = with_pad(META_SNIFF as usize - shell.len() + 1);
        for (body, why) in [
            ("{not json".to_string(), "invalid JSON"),
            ("[1,2]".to_string(), "not an object"),
            (over_bound, "past the bound"),
        ] {
            std::fs::write(&meta_path, body).unwrap();
            assert!(agent_meta(dir, agent).is_none(), "{why}");
        }
        assert!(
            agent_meta(dir, "agent-4444444444444444").is_none(),
            "no meta file"
        );
    }

    #[test]
    fn sub_agent_listing_gives_the_mtime_of_a_known_transcript_and_meta() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let agent = "agent-5555555555555555";
        let transcript = agent_transcript(dir, agent);
        let written =
            std::time::UNIX_EPOCH + std::time::Duration::from_millis(1_700_000_000_123);
        let mut file = File::create(&transcript).unwrap();
        file.write_all(b"{}\n").unwrap();
        file.set_modified(written).unwrap();
        let meta_path = dir.join(format!("{agent}.meta.json"));
        let mut file = File::create(&meta_path).unwrap();
        file.write_all(br#"{"toolUseId":"toolu_55","finished":true}"#)
            .unwrap();
        let meta_written = written + std::time::Duration::from_millis(500);
        file.set_modified(meta_written).unwrap();

        let got = list_subagents(dir);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].agent_id, agent);
        assert_eq!(got[0].size_bytes, 3);
        assert_eq!(got[0].mtime_ms, 1_700_000_000_123);
        assert_eq!(got[0].tool_use_id.as_deref(), Some("toolu_55"));
        assert_eq!(got[0].finished, Some(true));
        assert_eq!(got[0].meta_mtime_ms, Some(1_700_000_000_623));
    }

    #[test]
    fn tail_reports_the_whole_file_size() {
        let tmp = tempfile::tempdir().unwrap();
        let path = write_session(tmp.path(), "p", SESSION, b"line1\nline2\n");
        let t = tail_file(&path, Some(6)).unwrap();
        assert_eq!(t.data, "line2\n");
        assert_eq!(t.total, 12);
        assert_eq!(t.next_offset, 12);
    }

    #[test]
    fn tail_reports_when_the_file_was_last_written() {
        let tmp = tempfile::tempdir().unwrap();
        let path = write_session(tmp.path(), "p", SESSION, b"{}\n");
        let written = std::time::UNIX_EPOCH + std::time::Duration::from_millis(1_700_000_000_000);
        std::fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(written)
            .unwrap();
        assert_eq!(
            tail_file(&path, None).unwrap().mtime_ms,
            Some(1_700_000_000_000)
        );
        assert_eq!(
            tail_file(&path, Some(3)).unwrap().mtime_ms,
            Some(1_700_000_000_000)
        );
        assert_eq!(empty_tail(false).mtime_ms, None);
    }

    #[test]
    fn multibyte_char_split_at_chunk_edge_is_deferred_not_mangled() {
        // "é" is two bytes; hand take_utf8 a buffer cut inside it.
        let text = "abc\u{e9}";
        let bytes = text.as_bytes();
        let (data, consumed) = take_utf8(bytes[..bytes.len() - 1].to_vec());
        assert_eq!(data, "abc");
        assert_eq!(consumed, 3);
        let (rest, _) = take_utf8(bytes[consumed..].to_vec());
        assert_eq!(rest, "\u{e9}");
    }

    #[test]
    fn invalid_bytes_are_consumed_lossily_so_the_offset_advances() {
        let (data, consumed) = take_utf8(vec![0xff, 0xfe, b'o', b'k']);
        assert_eq!(consumed, 4);
        assert!(data.ends_with("ok"));
    }

    // ------------------------------------------------------------------
    // The output of a background task
    // ------------------------------------------------------------------

    fn task_file(tmp: &Path, name: &str, body: &str) -> PathBuf {
        let dir = tmp
            .join("claude-1000")
            .join("-home-u-proj")
            .join(SESSION)
            .join("tasks");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        std::fs::write(&path, body).unwrap();
        path
    }

    #[test]
    fn the_output_of_a_background_task_is_read_from_its_end_at_a_whole_line() {
        let tmp = tempfile::tempdir().unwrap();
        let small = task_file(
            tmp.path(),
            "bikt9guhh.output",
            "poll 1: E01=nao\npoll 2: E01=nao\n",
        );
        let got = task_output_tail(small.to_str().unwrap(), tmp.path(), TASK_OUTPUT_TAIL).unwrap();
        assert_eq!(got.tail, "poll 1: E01=nao\npoll 2: E01=nao\n");
        assert!(got.mtime_ms.is_some());
        // Empty: nothing to say, and still the file's.
        let empty = task_file(tmp.path(), "btkvl1gbd.output", "");
        let got = task_output_tail(empty.to_str().unwrap(), tmp.path(), TASK_OUTPUT_TAIL).unwrap();
        assert_eq!(got.tail, "");
        // Past the bound: only the end comes back, from the first whole line.
        let long: String = (0..2000).map(|i| format!("poll {i}: E01=nao\n")).collect();
        let big = task_file(tmp.path(), "bofp4qeyp.output", &long);
        let got = task_output_tail(big.to_str().unwrap(), tmp.path(), TASK_OUTPUT_TAIL).unwrap();
        assert!(got.tail.len() <= TASK_OUTPUT_TAIL as usize);
        assert!(long.ends_with(&got.tail));
        assert!(got.tail.starts_with("poll "), "read from a whole line");
        assert!(got.clipped, "the poll says it read only the end");
        // Asked whole: all of it, from the first line.
        let got = task_output_tail(big.to_str().unwrap(), tmp.path(), TASK_OUTPUT_WHOLE).unwrap();
        assert_eq!(got.tail, long);
        assert!(!got.clipped);
    }

    #[test]
    fn only_the_harness_output_file_is_read_never_another_path() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("claude-1000").join("tasks");
        std::fs::create_dir_all(&dir).unwrap();
        let outside = tmp.path().join("segredo.output");
        // Longer than the link's own path: a read that followed the link
        // would have bytes to answer with.
        std::fs::write(&outside, "chave=nao-mostrar\n".repeat(400)).unwrap();
        let inside = dir.join("bikt9guhh.output");
        std::fs::write(&inside, "ok\n").unwrap();
        let ask = |p: &Path| task_output_tail(p.to_str().unwrap(), tmp.path(), TASK_OUTPUT_TAIL);
        // Outside `claude-*`: not the harness's, whatever it is called.
        assert_eq!(ask(&outside), None);
        // A link inside the tree that leads out of it.
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, dir.join("bqwevoxq9.output")).unwrap();
            assert_eq!(ask(&dir.join("bqwevoxq9.output")), None);
        }
        // Reaching out with `..`, a relative path, another suffix, a
        // directory, a missing file.
        assert_eq!(ask(&dir.join("..").join("tasks").join("bikt9guhh.output")), None);
        assert_eq!(
            task_output_tail("claude-1000/tasks/bikt9guhh.output", tmp.path(), TASK_OUTPUT_TAIL),
            None
        );
        assert_eq!(ask(&dir.join("bikt9guhh.json")), None);
        assert_eq!(ask(&dir), None);
        assert_eq!(ask(&dir.join("nenhum.output")), None);
        // The harness's own file, under this tmp: read.
        assert_eq!(ask(&inside).map(|o| o.tail), Some("ok\n".to_string()));
    }

    // ------------------------------------------------------------------
    // claude_sessions_recent helpers
    // ------------------------------------------------------------------

    #[test]
    fn munge_keeps_ascii_alnum_and_dashes_the_rest() {
        assert_eq!(
            munge_project_dir(r"C:\Users\Usuario\projetos\micah"),
            "C--Users-Usuario-projetos-micah"
        );
        assert_eq!(munge_project_dir("C:\\repo x.y"), "C--repo-x-y");
        assert_eq!(munge_project_dir("C:\\.claude"), "C---claude");
    }

    #[test]
    fn segments_undone_json_escapes_and_give_boundaries() {
        // JSON-escaped windows path: double backslashes, case folds.
        let cwd = path_segments("C:\\\\Users\\\\Usuario\\\\Projetos\\\\micah");
        assert_eq!(cwd, ["c:", "users", "usuario", "projetos", "micah"]);
        let root = path_segments(r"C:\Users\Usuario\projetos\micah");
        assert!(segments_inside(&cwd, &root));
        // micah-old is a sibling, not inside micah (hard boundary).
        let sibling = path_segments(r"C:\Users\Usuario\projetos\micah-old");
        assert!(!segments_inside(&sibling, &root));
        // A subdir launch is inside.
        let sub = path_segments(r"C:\Users\Usuario\projetos\micah\src");
        assert!(segments_inside(&sub, &root));
        assert!(segments_inside(&root, &root));
    }

    #[test]
    fn transcript_cwd_inside_reads_the_first_line_verdict() {
        let tmp = tempfile::tempdir().unwrap();
        let inside = write_session(
            tmp.path(),
            "p",
            SESSION,
            b"{\"cwd\":\"C:\\\\Users\\\\zig\\\\proj\\\\micah\",\"x\":1}\n",
        );
        let root = path_segments(r"C:\Users\zig\proj\micah");
        let sibling_root = path_segments(r"C:\Users\zig\proj\micah-old");
        assert!(transcript_cwd_inside(&inside, &root));
        assert!(!transcript_cwd_inside(&inside, &sibling_root));
        // No cwd in the file: dir-based verdict stands (true).
        let bare = write_session(tmp.path(), "q", SESSION, b"{}\n");
        assert!(transcript_cwd_inside(&bare, &root));
    }

    #[test]
    fn repo_scoping_takes_exact_and_extending_but_verifies_cwd() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        // Session launched at the repo root (cwd inside repo).
        write_session(
            &root,
            "C--repo-micah",
            SESSION,
            b"{\"cwd\":\"C:\\\\repo\\\\micah\"}\n",
        );
        // Session launched from a subdir: dir extends the munged root.
        let sub = "11111111-2222-3333-4444-555555555555";
        write_session(
            &root,
            "C--repo-micah-src",
            sub,
            b"{\"cwd\":\"C:\\\\repo\\\\micah\\\\src\"}\n",
        );
        // Sibling dir whose munge extends by dash but whose transcript cwd
        // is NOT inside the repo: dir matches, verification must drop it.
        let sibling = "99999999-8888-7777-6666-555555555555";
        write_session(
            &root,
            "C--repo-micah-old",
            sibling,
            b"{\"cwd\":\"C:\\\\repo\\\\micah-old\"}\n",
        );
        // Unrelated dir: never listed.
        write_session(
            &root,
            "C--other",
            "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
            b"{\"cwd\":\"C:\\\\other\"}\n",
        );
        let got = collect_repo_sessions_with(
            std::slice::from_ref(&root),
            r"C:\repo\micah",
            repo_roots(&[]),
        );
        let ids: Vec<&str> = got.iter().map(|s| s.session_id.as_str()).collect();
        assert!(ids.contains(&SESSION));
        assert!(ids.contains(&sub));
        assert!(!ids.contains(&sibling));
        assert_eq!(got.len(), 2);
    }

    #[test]
    fn global_collects_from_all_project_dirs_uuid_gated() {
        let tmp = tempfile::tempdir().unwrap();
        write_session(
            tmp.path(),
            "C--one",
            SESSION,
            b"{\"cwd\":\"C:\\\\one\"}\n",
        );
        write_session(
            tmp.path(),
            "C--two",
            "11111111-2222-3333-4444-555555555555",
            b"{\"cwd\":\"C:\\\\two\"}\n",
        );
        // Non-uuid stem is never a session.
        write_session(tmp.path(), "C--two", "not-a-uuid", b"{}\n");
        let got = collect_global_sessions(&[tmp.path().to_path_buf()]);
        assert_eq!(got.len(), 2);
    }

    /// Repo roots the probe may see, as literal paths: no test needs a `.git`
    /// on the real disk.
    fn repo_roots(roots: &[&str]) -> impl Fn(&Path) -> bool {
        let roots: Vec<PathBuf> = roots.iter().map(PathBuf::from).collect();
        move |p| roots.iter().any(|r| r == p)
    }

    fn ids_of(got: &[RecentSession]) -> Vec<&str> {
        got.iter().map(|s| s.session_id.as_str()).collect()
    }

    #[test]
    fn subdir_cwd_finds_the_sessions_of_the_repository_it_belongs_to() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        // Session launched at the repo root.
        write_session(
            &root,
            "C--repo-micah",
            SESSION,
            b"{\"cwd\":\"C:\\\\repo\\\\micah\"}\n",
        );
        // Pane two levels below the root, which holds the .git: the walk has
        // to pass the non-root "src" and stop at the root.
        let got = collect_repo_sessions_with(
            std::slice::from_ref(&root),
            r"C:\repo\micah\src\lib",
            repo_roots(&["C:/repo/micah"]),
        );
        assert!(ids_of(&got).contains(&SESSION));
        // Same pane without a repository around it: nothing to show.
        let got = collect_repo_sessions_with(
            std::slice::from_ref(&root),
            r"C:\repo\micah\src\lib",
            repo_roots(&[]),
        );
        assert!(got.is_empty(), "{:?}", ids_of(&got));
    }

    #[test]
    fn loose_directory_under_a_session_ancestor_stays_empty() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        // Sessions launched at the home dir and at Documents, both ancestors
        // of the pane: neither is the pane's directory nor its repository.
        write_session(
            &root,
            "C--Users-zig",
            SESSION,
            b"{\"cwd\":\"C:\\\\Users\\\\zig\"}\n",
        );
        write_session(
            &root,
            "C--Users-zig-Documents",
            "11111111-2222-3333-4444-555555555555",
            b"{\"cwd\":\"C:\\\\Users\\\\zig\\\\Documents\"}\n",
        );
        let got = collect_repo_sessions_with(
            std::slice::from_ref(&root),
            r"C:\Users\zig\Documents\solta",
            repo_roots(&[]),
        );
        assert!(
            got.is_empty(),
            "ancestor sessions leaked: {:?}",
            ids_of(&got)
        );
    }

    #[test]
    fn nested_repositories_stop_at_the_innermost_root() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        write_session(&root, "C--outer", SESSION, b"{\"cwd\":\"C:\\\\outer\"}\n");
        let inner = "11111111-2222-3333-4444-555555555555";
        write_session(
            &root,
            "C--outer-inner",
            inner,
            b"{\"cwd\":\"C:\\\\outer\\\\inner\"}\n",
        );
        let nested = || repo_roots(&["C:/outer/inner", "C:/outer"]);
        // The pane belongs to the inner repository: its sessions, never the
        // outer repository's.
        let got = collect_repo_sessions_with(
            std::slice::from_ref(&root),
            r"C:\outer\inner\sub",
            nested(),
        );
        assert_eq!(ids_of(&got), [inner]);
        // Same pane in an inner repository without sessions: the walk stops
        // at the inner root, the outer session stays out.
        std::fs::remove_file(root.join("C--outer-inner").join(format!("{inner}.jsonl"))).unwrap();
        let got = collect_repo_sessions_with(
            std::slice::from_ref(&root),
            r"C:\outer\inner\sub",
            nested(),
        );
        assert!(
            got.is_empty(),
            "walk went past the inner root: {:?}",
            ids_of(&got)
        );
    }

    #[test]
    fn own_directory_session_wins_and_no_repo_root_is_looked_up() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        let repo = "11111111-2222-3333-4444-555555555555";
        write_session(
            &root,
            "C--repo-micah",
            repo,
            b"{\"cwd\":\"C:\\\\repo\\\\micah\"}\n",
        );
        // A home-launched session also exists (an ancestor).
        write_session(
            &root,
            "C--Users-zig",
            SESSION,
            b"{\"cwd\":\"C:\\\\Users\\\\zig\"}\n",
        );
        // Pane in the repo: its own session, and the walk never starts.
        let consultou = Cell::new(false);
        let got = collect_repo_sessions_with(std::slice::from_ref(&root), r"C:\repo\micah", |_| {
            consultou.set(true);
            true
        });
        assert_eq!(ids_of(&got), [repo]);
        assert!(
            !consultou.get(),
            "repo roots consulted with a session of its own"
        );
        // Pane at home: home is its own directory, that is where it matches.
        let consultou = Cell::new(false);
        let got = collect_repo_sessions_with(std::slice::from_ref(&root), r"C:\Users\zig", |_| {
            consultou.set(true);
            true
        });
        assert_eq!(ids_of(&got), [SESSION]);
        assert!(!consultou.get());
    }

    #[test]
    fn a_remote_mount_cwd_never_walks_its_ancestors() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        // The project dir of a NAS project in the LOCAL transcript root: the
        // collect itself only ever touches ~/.claude*/projects, never /mnt.
        write_session(&root, "-mnt-nas-arquivos-ProjetoA", SESSION, b"{}\n");
        let consultou = Cell::new(0);
        let got = collect_repo_sessions_with(
            std::slice::from_ref(&root),
            "/mnt/nas-arquivos/ProjetoA",
            |_: &Path| {
                consultou.set(consultou.get() + 1);
                true
            },
        );
        // Zero ancestor probes: a NAS that is down must not hang the lookup
        // (auditor A1). The cwd itself was still matched against the roots.
        assert_eq!(consultou.get(), 0, "ancestor probe on a remote mount");
        assert_eq!(ids_of(&got), [SESSION]);
        // A repo root that would have been probed stays out of the walk.
        let got = collect_repo_sessions_with(
            std::slice::from_ref(&root),
            "/mnt/nas-arquivos/ProjetoA/sub/dir",
            |_: &Path| {
                consultou.set(consultou.get() + 1);
                false
            },
        );
        assert_eq!(consultou.get(), 0);
        assert!(got.is_empty());
    }

    #[test]
    fn a_remote_mount_cwd_still_finds_subdir_sessions() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        // A session launched in a subdirectory of the NAS project (extending
        // dirs still count: only the ANCESTOR walk is barred).
        write_session(
            &root,
            "-mnt-nas-arquivos-ProjetoA-subprojetoB",
            "11111111-2222-3333-4444-555555555555",
            b"{\"cwd\":\"/mnt/nas-arquivos/ProjetoA/subprojetoB\"}\n",
        );
        let got = collect_repo_sessions_with(
            std::slice::from_ref(&root),
            "/mnt/nas-arquivos/ProjetoA",
            repo_roots(&[]),
        );
        assert_eq!(
            ids_of(&got),
            ["11111111-2222-3333-4444-555555555555"],
            "subdir launches of the mount project still surface"
        );
    }

    #[test]
    fn a_local_cwd_still_walks_ancestors_for_the_repo_root() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        write_session(&root, "C--repo-micah", SESSION, b"{\"cwd\":\"C:\\\\repo\\\\micah\"}\n");
        let consultou = Cell::new(0);
        let got = collect_repo_sessions_with(
            std::slice::from_ref(&root),
            "C:\\repo\\micah\\src\\lib",
            |p: &Path| {
                consultou.set(consultou.get() + 1);
                p == Path::new("C:/repo/micah")
            },
        );
        assert!(consultou.get() > 0, "local walk must keep probing");
        assert_eq!(ids_of(&got), [SESSION]);
    }

    #[test]
    fn drive_level_is_never_probed_and_an_unrelated_session_stays_out() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        // Session in a project unrelated to the pane cwd, and every level
        // above the pane claiming to be a repo root: the walk stops above
        // the bare drive, so the session never surfaces.
        write_session(
            &root,
            "D--other-repo",
            SESSION,
            b"{\"cwd\":\"D:\\\\other-repo\"}\n",
        );
        let got =
            collect_repo_sessions_with(std::slice::from_ref(&root), r"C:\Users\zig", |_: &Path| {
                true
            });
        assert!(got.is_empty(), "probe must stay inside the cwd tree");
        // A bare drive is not a directory of its own.
        let got = collect_repo_sessions_with(std::slice::from_ref(&root), "D:\\", repo_roots(&[]));
        assert!(got.is_empty(), "the bare drive must not be probed");
    }

    #[test]
    fn rooted_cwd_keeps_its_leading_slash_and_finds_the_project_sessions() {
        // Found by the E4 proof on Linux: the probe dropped the leading
        // slash, asked for "tmp-proj" and came back empty for every pane.
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        write_session(
            &root,
            "-tmp-proj",
            SESSION,
            b"{\"cwd\":\"/tmp/proj\"}\n",
        );
        write_session(
            &root,
            "-tmp-proj-src",
            "11111111-2222-3333-4444-555555555555",
            b"{\"cwd\":\"/tmp/proj/src\"}\n",
        );
        let raiz = || repo_roots(&["/tmp/proj"]);
        for cwd in ["/tmp/proj", "/tmp/proj/docs"] {
            let got = collect_repo_sessions_with(std::slice::from_ref(&root), cwd, raiz());
            let ids = ids_of(&got);
            assert!(
                ids.contains(&SESSION),
                "cwd {cwd} did not reach the project session: {ids:?}"
            );
        }
        // A pane two levels inside the repository shows what was launched at
        // its root and at its subdirectories, the slash of each kept.
        let got =
            collect_repo_sessions_with(std::slice::from_ref(&root), "/tmp/proj/src/lib", raiz());
        let ids = ids_of(&got);
        assert!(
            ids.contains(&SESSION) && ids.contains(&"11111111-2222-3333-4444-555555555555"),
            "{ids:?}"
        );
        // Without a repository, the same panes have nothing to show.
        let got = collect_repo_sessions_with(
            std::slice::from_ref(&root),
            "/tmp/proj/src/lib",
            repo_roots(&[]),
        );
        assert!(got.is_empty(), "{:?}", ids_of(&got));
        // A single-segment rooted directory is probed too.
        write_session(
            &root,
            "-tmp",
            "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
            b"{\"cwd\":\"/tmp\"}\n",
        );
        let got = collect_repo_sessions_with(std::slice::from_ref(&root), "/tmp", repo_roots(&[]));
        let ids = ids_of(&got);
        assert!(
            ids.contains(&"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"),
            "{ids:?}"
        );
    }

    #[test]
    fn listing_is_deterministic_on_ties_by_size_then_id() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("C--proj");
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join(format!("{SESSION}.jsonl"));
        let b = dir.join("11111111-2222-3333-4444-555555555555.jsonl");
        std::fs::write(&a, b"same").unwrap();
        std::fs::write(&b, b"same").unwrap();
        let mut out = Vec::new();
        list_recent_in_dir(&dir, &mut out);
        // mtime and size equal: id ascending breaks the tie.
        assert_eq!(out[0].session_id, "11111111-2222-3333-4444-555555555555");
        assert_eq!(out[1].session_id, SESSION);
    }

    // ------------------------------------------------------------------
    // The live claude of another pane never feeds this pane's panel
    // ------------------------------------------------------------------

    fn recent(id: &str, mtime_ms: i64) -> RecentSession {
        RecentSession {
            session_id: id.to_string(),
            mtime_ms,
            size_bytes: 10,
        }
    }

    fn live_pane(pid: u32, session: Option<String>, config: &Path, started_ms: u64, cwd: Option<&Path>) -> LiveClaude {
        LiveClaude {
            process: ClaudeProcess {
                pid,
                session,
                driving: None,
                config_dir: Some(config.to_string_lossy().into_owned()),
                started_ms,
            },
            cwd: cwd.map(|p| p.to_string_lossy().into_owned()),
        }
    }

    #[test]
    fn a_session_another_panes_live_claude_drives_stays_out_of_the_list() {
        let alive = recent("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", 2_000);
        let own = recent(SESSION, 1_000);
        // The newest candidate is the session a live claude of another pane
        // is writing: it stays out and the next one stands for the panel.
        let got = without_live_claimed(
            vec![alive.clone(), own.clone()],
            std::slice::from_ref(&alive.session_id),
        );
        assert_eq!(got, vec![own.clone()]);
        // The claim is matched case-insensitively: the harness may hand the
        // id in any case and the transcript stems keep theirs.
        let got = without_live_claimed(
            vec![alive.clone(), own.clone()],
            &[alive.session_id.to_ascii_uppercase()],
        );
        assert_eq!(got, vec![own.clone()]);
        // No live claude anywhere: the list is untouched.
        let both = vec![alive, own];
        assert_eq!(
            without_live_claimed(both.clone(), &[]),
            both
        );
    }

    #[test]
    fn claimed_sessions_take_the_named_session_and_the_fresh_write() {
        let tmp = tempfile::tempdir().unwrap();
        let config = tmp.path().join(".claude-micah");
        let started = 1_700_000_000_000u64;
        // The write of the unnamed claude, fresh enough to be its claim.
        let fresh = "11111111-2222-3333-4444-555555555555";
        let fresh_path = write_session(
            &config.join("projects"),
            "-tmp-proj",
            fresh,
            b"{}\n",
        );
        let written = std::time::UNIX_EPOCH + std::time::Duration::from_millis(started + 100);
        std::fs::OpenOptions::new()
            .write(true)
            .open(&fresh_path)
            .unwrap()
            .set_modified(written)
            .unwrap();
        let named = "22222222-3333-4444-5555-666666666666";
        let got = claimed_sessions(
            tmp.path(),
            &[
                live_pane(1, Some(named.to_string()), &config, started, None),
                // The cwd's munge must match the project dir above: the same
                // convention the harness uses ("/tmp/proj" -> "-tmp-proj").
                live_pane(2, None, &config, started, Some(Path::new("/tmp/proj"))),
            ],
        );
        // Named on the command line, else the newest write of its own cwd
        // since it started, under its own config dir.
        assert_eq!(
            got,
            vec![named.to_string(), fresh.to_string()]
        );
    }

    #[test]
    fn an_older_write_claims_nothing_and_a_claude_without_cwd_neither() {
        let tmp = tempfile::tempdir().unwrap();
        let config = tmp.path().join(".claude-micah");
        let started = 1_700_000_000_000u64;
        let old = "11111111-2222-3333-4444-555555555555";
        let old_path = write_session(
            &config.join("projects"),
            "-tmp-proj",
            old,
            b"{}\n",
        );
        // Written long before the claude started: not a session of its own.
        let written = std::time::UNIX_EPOCH + std::time::Duration::from_millis(started - 10_000);
        std::fs::OpenOptions::new()
            .write(true)
            .open(&old_path)
            .unwrap()
            .set_modified(written)
            .unwrap();
        let writer = live_pane(2, None, &config, started, Some(Path::new("/tmp/proj")));
        assert!(claimed_sessions(tmp.path(), &[writer]).is_empty());
        // No readable cwd: the claude claims only what its command line
        // names, and it names nothing.
        let cwdless = live_pane(3, None, &config, started, None);
        assert!(claimed_sessions(tmp.path(), &[cwdless]).is_empty());
    }

    /// Two claudes ALIVE in the real /proc, one per pane: each is found in
    /// its job tree and claims the session its command line names, and the
    /// candidate list keeps only what no live claude drives (the incident of
    /// 19/12: the sibling pane's live session was the directory's newest).
    #[test]
    #[cfg(target_os = "linux")]
    fn two_live_claude_processes_claim_their_own_sessions_and_the_list_keeps_the_rest() {
        use std::os::unix::process::CommandExt;
        let tmp = tempfile::tempdir().unwrap();
        let config = tmp.path().join(".claude-micah");
        // argv[0] is what the detection reads ("claude"); /bin/sh keeps it
        // (no exec: replacing itself would hide the command line) and stays
        // alive waiting on a child sleep, forwarding the test's kill.
        let fake = tmp.path().join("claude");
        let s_a = "11111111-2222-3333-4444-555555555555";
        let s_b = "22222222-3333-4444-5555-666666666666";
        let spawn_fake = |session: &str| {
            let mut cmd = std::process::Command::new("/bin/sh");
            cmd.arg0(&fake)
                .args([
                    "-c",
                    "sleep 30 & p=$!; trap 'kill $p' TERM INT; wait $p",
                    "--resume",
                    session,
                ])
                .env("CLAUDE_CONFIG_DIR", &config);
            cmd.spawn().unwrap()
        };
        let mut child_a = spawn_fake(s_a);
        let mut child_b = spawn_fake(s_b);
        // One leader per pane, as in production: each job tree yields the
        // claude nearest its root. The scan is retried within a deadline,
        // never spun forever.
        let mut found = Vec::new();
        for _ in 0..40 {
            found = crate::modules::pty::claude_proc::live_claudes_jobs(&[
                (child_a.id(), None),
                (child_b.id(), None),
            ]);
            if found.len() == 2 {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        assert_eq!(
            found.len(),
            2,
            "os dois claudes vivos tem de ser achados na arvore: {found:?}"
        );
        let claimed = claimed_sessions(tmp.path(), &found);
        assert!(
            claimed.contains(&s_a.to_string()) && claimed.contains(&s_b.to_string()),
            "cada claude vivo reclama a propria sessao: {claimed:?}"
        );
        // The directory's newest candidates ARE those live sessions; the
        // automatic match keeps only what none of them drives.
        let own = recent(SESSION, 1);
        let got = without_live_claimed(
            vec![recent(s_a, 3), recent(s_b, 2), own.clone()],
            &claimed,
        );
        assert_eq!(got, vec![own]);
        for child in [&mut child_a, &mut child_b] {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    // ---- what a live claude drives: the registry first, and never a guess
    // ---- over a session born headless (measured 21/12)

    const HEADLESS: &str = "33333333-4444-5555-6666-777777777777";
    const INTERACTIVE: &str = "44444444-5555-6666-7777-888888888888";

    /// The records the harness writes before the first prompt, in the shapes
    /// measured 21/12 on 2.1.354 (content replaced), newline terminated.
    fn before_the_prompt() -> Vec<u8> {
        let mut body = String::new();
        for value in [
            serde_json::json!({"type":"api-request-route","provider":"customEndpoint","credential":"token","sessionId":"x"}),
            serde_json::json!({"type":"queue-operation","operation":"enqueue","timestamp":"2026-12-21T23:30:55.167Z","sessionId":"x","content":"um pedido qualquer"}),
            serde_json::json!({"isSidechain":false,"attachment":{"type":"hook_success","hookName":"SessionStart:startup","stdout":"{\n  \"hookSpecificOutput\": {\n    \"a\": 1 }"}}),
            serde_json::json!({"isSidechain":false,"type":"user","isMeta":true,"timestamp":"2026-12-21T23:30:55.686Z","message":{"role":"user","content":"<system-reminder>contexto</system-reminder>"}}),
        ] {
            body.push_str(&value.to_string());
            body.push('\n');
        }
        body.into_bytes()
    }

    /// A prompt record in the shape measured 21/12: a headless run is handed
    /// its prompt (`promptSource:"sdk"`), a person types theirs.
    fn prompt_record(source: &str, text: &str) -> Vec<u8> {
        serde_json::json!({
            "parentUuid": "2a2cf35b", "isSidechain": false, "promptId": "8d8dd6d4", "type": "user",
            "uuid": "024d4a0e", "timestamp": "2026-12-21T23:30:55.341Z", "permissionMode": "bypassPermissions",
            "promptSource": source, "rowSource": "local", "userType": "external", "entrypoint": "cli",
            "cwd": "/tmp/proj", "version": "2.1.354",
            "message": {"role": "user", "content": text}
        })
        .to_string()
        .into_bytes()
    }

    /// A line, newline terminated.
    fn feed(body: &mut Vec<u8>, record: &[u8]) {
        body.extend_from_slice(record);
        body.push(b'\n');
    }

    /// The task notification of an agent, in the shape measured 21/12: a
    /// `user` line the harness signs `promptSource:"system"`.
    fn agent_notice() -> Vec<u8> {
        serde_json::json!({
            "type": "user", "promptSource": "system", "origin": {"kind": "task-notification"},
            "timestamp": "2026-12-22T00:00:16.844Z",
            "message": {"role": "user", "content": "<task-notification>\n<task-id>a1b2c3d4e5f60718</task-id>\n<status>completed</status>\n<summary>Agent \"Card 1\" finished</summary>\n</task-notification>"}
        })
        .to_string()
        .into_bytes()
    }

    #[test]
    fn a_session_born_headless_is_told_by_its_first_prompt() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("um.jsonl");
        let mut body = before_the_prompt();
        feed(&mut body, &prompt_record("sdk", "Voce e o auditor independente do Card 1"));
        std::fs::write(&path, &body).unwrap();
        assert!(transcript_born_headless(&path));
        // Typed, or taken from a suggestion or the queue: a person's.
        for source in ["typed", "suggestion_accepted", "queued"] {
            let mut body = before_the_prompt();
            feed(&mut body, &prompt_record(source, "roda a su\u{ed}te do painel"));
            std::fs::write(&path, &body).unwrap();
            assert!(!transcript_born_headless(&path), "{source}");
        }
        // Nothing told: no prompt where it was read, an empty file, no file at
        // all. Never hidden.
        std::fs::write(&path, before_the_prompt()).unwrap();
        assert!(!transcript_born_headless(&path));
        std::fs::write(&path, []).unwrap();
        assert!(!transcript_born_headless(&path));
        assert!(!transcript_born_headless(&tmp.path().join("ausente.jsonl")));
        // What the harness wrote in the user's voice is passed over, a tool
        // result names no birth: the first prompt of the person decides.
        let mut body = before_the_prompt();
        feed(&mut body, &agent_notice());
        let tool_result = serde_json::json!({
            "type": "user",
            "timestamp": "2026-12-21T23:30:56Z",
            "message": {
                "role": "user",
                "content": [{"type": "tool_result", "tool_use_id": "c1", "content": "ok"}]
            }
        });
        feed(&mut body, tool_result.to_string().as_bytes());
        std::fs::write(&path, &body).unwrap();
        assert!(!transcript_born_headless(&path));
        feed(&mut body, &prompt_record("sdk", "[tarefa: EXECUTOR da etapa 1] faca a etapa"));
        std::fs::write(&path, &body).unwrap();
        assert!(transcript_born_headless(&path));
        // A prompt of the person that opens with what looks like a notice is a prompt.
        let mut body = before_the_prompt();
        feed(&mut body, &prompt_record("typed", "<pasted_content id=\"1\">o texto</pasted_content>"));
        std::fs::write(&path, &body).unwrap();
        assert!(!transcript_born_headless(&path));
    }

    /// The first prompt sits past what is read of a long transcript: not
    /// told, so not hidden.
    #[test]
    fn a_first_prompt_past_what_was_read_hides_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("longa.jsonl");
        let padding = serde_json::json!({"isSidechain":false,"attachment":{"type":"hook_additional_context","content":"x".repeat(600_000)}});
        let mut body = Vec::new();
        feed(&mut body, padding.to_string().as_bytes());
        feed(&mut body, &prompt_record("sdk", "um pedido"));
        std::fs::write(&path, &body).unwrap();
        assert!(!transcript_born_headless(&path));
        // The same record, within the read: told.
        let mut body = before_the_prompt();
        feed(&mut body, &prompt_record("sdk", "um pedido"));
        feed(&mut body, padding.to_string().as_bytes());
        std::fs::write(&path, &body).unwrap();
        assert!(transcript_born_headless(&path));
    }

    #[test]
    fn the_registry_session_is_claimed_before_the_one_the_command_line_names() {
        let tmp = tempfile::tempdir().unwrap();
        let config = tmp.path().join(".claude-micah");
        let mut pane = live_pane(
            1,
            Some("11111111-2222-3333-4444-555555555555".to_string()),
            &config,
            1_700_000_000_000,
            None,
        );
        // Resumed inside the TUI: the registry says what it drives now, the
        // command line what it was told at its start.
        pane.process.driving = Some("22222222-3333-4444-5555-666666666666".to_string());
        assert_eq!(
            claimed_sessions(tmp.path(), &[pane]),
            vec!["22222222-3333-4444-5555-666666666666".to_string()]
        );
    }

    /// A transcript of the folder of the claude's cwd, written `age_ms` after
    /// the claude started, born the way `source` says.
    fn written_since(config: &Path, id: &str, source: &str, started: u64, age_ms: u64) {
        let mut body = before_the_prompt();
        feed(&mut body, &prompt_record(source, "um pedido do Card 1"));
        let path = write_session(&config.join("projects"), "-tmp-proj", id, &body);
        let written = std::time::UNIX_EPOCH + std::time::Duration::from_millis(started + age_ms);
        std::fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(written)
            .unwrap();
    }

    #[test]
    fn the_guess_never_names_a_session_born_headless() {
        let tmp = tempfile::tempdir().unwrap();
        let config = tmp.path().join(".claude-micah");
        let started = 1_700_000_000_000u64;
        // The executor a tool launched is the folder's newest write; the
        // claude of the pane wrote its own session before it.
        written_since(&config, HEADLESS, "sdk", started, 1_900);
        written_since(&config, INTERACTIVE, "typed", started, 100);
        let pane = live_pane(2, None, &config, started, Some(Path::new("/tmp/proj")));
        assert_eq!(
            claimed_sessions(tmp.path(), &[pane]),
            vec![INTERACTIVE.to_string()]
        );
        // The answer to the pane's own lookup (the live guess of the panel)
        // is that same session alone, newest first.
        let roots = roots_of(tmp.path(), config.to_str());
        let listed = collect_repo_sessions(&roots, "/tmp/proj");
        assert_eq!(ids_of(&listed), vec![HEADLESS, INTERACTIVE]);
        let got = written_by_an_interactive(listed, &roots);
        assert_eq!(ids_of(&got), vec![INTERACTIVE]);
        // Nothing of its own was written since it started: no answer, never
        // the executor's. An id with no transcript is not hidden.
        let got = written_by_an_interactive(vec![recent(HEADLESS, 2)], &roots);
        assert!(got.is_empty(), "{got:?}");
        // An id with no transcript is not told: it is the answer, alone.
        let stranger = recent(SESSION, 3);
        let got = written_by_an_interactive(vec![recent(HEADLESS, 5), stranger.clone()], &roots);
        assert_eq!(got, vec![stranger]);
        assert!(written_by_an_interactive(vec![recent(HEADLESS, 5), recent(HEADLESS, 4)], &roots).is_empty());
    }

    #[test]
    fn with_only_headless_sessions_written_the_pane_claims_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        let config = tmp.path().join(".claude-micah");
        let started = 1_700_000_000_000u64;
        written_since(&config, HEADLESS, "sdk", started, 100);
        // A `claude -p` typed by hand in the pane is no pane's Claude
        // (`is_claude_cmdline` refuses headless): the one that runs there
        // claims nothing, and the directory's list still offers that session
        // to a tab of its own.
        let pane = live_pane(2, None, &config, started, Some(Path::new("/tmp/proj")));
        assert!(claimed_sessions(tmp.path(), &[pane]).is_empty());
        let roots = roots_of(tmp.path(), config.to_str());
        assert_eq!(
            ids_of(&collect_repo_sessions(&roots, "/tmp/proj")),
            vec![HEADLESS]
        );
    }

    #[test]
    fn every_sub_agent_is_listed_and_a_stop_by_the_person_closes_it() {
        let tmp = tempfile::tempdir().unwrap();
        for i in 0..350 {
            std::fs::write(tmp.path().join(format!("agent-{i:017x}.jsonl")), "{}\n").unwrap();
        }
        let meta = tmp.path().join(format!("agent-{:017x}.meta.json", 349));
        std::fs::write(meta, r#"{"toolUseId":"t","stoppedByUser":true}"#).unwrap();
        let listed = list_subagents(tmp.path());
        assert_eq!(listed.len(), 350);
        assert_eq!(listed[349].finished, Some(true));
        assert_eq!(listed[0].finished, None);
    }

    #[test]
    fn a_conversation_of_another_home_ran_elsewhere() {
        let home = Path::new("/home/ze.x");
        for (dir, away) in [
            ("-home-ubuntu-proj", true),
            ("-Users-ana", true),
            ("-home-ze-x", false),
            ("-home-ze-x-proj", false),
            ("-home-ze-xis", true),
            ("-mnt-dsm-proj", false),
        ] {
            let file = PathBuf::from(format!("/r/{dir}/s.jsonl"));
            assert_eq!(ran_elsewhere(&file, home), away, "{dir}");
        }
    }
}
