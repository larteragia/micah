//! Reader of a Cavalo TUI session mirror for the AI at Work panel.
//!
//! The mirror is a plain local directory (`~/.cavalo-magico-tui`) kept fresh
//! by an rsync the panel runs only while it is open (see `cavalo_session_sync`
//! and the `aiWorkTuiMirror` preference, off by default). Everything here
//! reads that local directory: no command in this module ever touches the
//! network, so the 1 s poll of the feed never blocks on a remote host.
//!
//! The transcript format differs from Claude Code: `memory/<id>.json` is one
//! JSON array of messages rewritten whole on every turn (no per-line
//! timestamps, history can be trimmed, redacted or reordered), so a byte
//! offset is meaningless. The tail therefore speaks in MESSAGE indexes: the
//! caller keeps the index it has consumed, this reader returns the slice past
//! it, and the frontend restarts its view when the file changed underneath
//! (new `size`/`mtime` plus a different first-message fingerprint).

use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

/// Per-call slice of the message array; a long session catches up over a few
/// chained reads, the same way the JSONL tail chains 256 KB blocks.
const MAX_MESSAGES_PER_CALL: u64 = 200;
/// Ceiling for one transcript read; the source caps sessions at 2000
/// messages, so anything past this is not a transcript we want to parse.
const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;
/// First-message fingerprint ceiling: enough to tell a rewrite apart, small
/// enough to be cheap on every poll.
const HEAD_BYTES: usize = 512;
/// Session metadata files are a few hundred bytes.
const META_SNIFF: u64 = 8192;
const MAX_LISTED_PER_DIR: usize = 300;
const DEFAULT_LIMIT: usize = 5;
const HARD_LIMIT: usize = 50;

/// Slug of a TUI session (`guardas-prod-e2`, `lab-saude-tui-15out`). Unlike
/// the Claude transcript ids these are not uuids, so they get their own gate:
/// a whitelist charset, which on its own forbids separators and traversal.
pub(crate) fn is_cavalo_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| matches!(b, b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_'))
}

/// A sub-agent transcript stem: `subagent-<parent id>-<epoch ms>`, exactly how
/// the orchestrator names them. The parent id is itself a slug, so the check
/// is the prefix, the charset and an all-digit tail that must exist.
pub(crate) fn is_cavalo_subagent_id(id: &str) -> bool {
    let Some(rest) = id.strip_prefix("subagent-") else {
        return false;
    };
    let Some((parent, tail)) = rest.rsplit_once('-') else {
        return false;
    };
    is_cavalo_id(parent) && !tail.is_empty() && tail.bytes().all(|b| b.is_ascii_digit())
}

/// Local mirror root: sessions under `sessions/`, transcripts under
/// `memory/`, laid out exactly like the source tree.
pub(crate) fn mirror_root(home: &Path) -> PathBuf {
    home.join(".cavalo-magico-tui")
}

fn modified_ms(meta: &std::fs::Metadata) -> Option<u64> {
    meta.modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as u64)
}

/// `YYYY-MM-DDTHH:MM:SS(.fff)?Z`, the only shape the source writes; anything
/// else (including a missing field) falls back to the file mtime.
fn iso_to_ms(text: &str) -> Option<i64> {
    let bytes = text.as_bytes();
    if bytes.len() < 20 || bytes[4] != b'-' || bytes[7] != b'-' || bytes[10] != b'T' {
        return None;
    }
    let num = |from: usize, to: usize| -> Option<i64> {
        text.get(from..to)?.parse::<i64>().ok()
    };
    let year = num(0, 4)?;
    let month = num(5, 7)?;
    let day = num(8, 10)?;
    let hour = num(11, 13)?;
    let minute = num(14, 16)?;
    let second = num(17, 19)?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let mut rest = &text[19..];
    let mut milli = 0i64;
    if let Some(frac) = rest.strip_prefix('.') {
        let digits: String = frac.chars().take_while(|c| c.is_ascii_digit()).collect();
        if digits.is_empty() {
            return None;
        }
        let padded = format!("{digits:0<3}");
        milli = padded[..3].parse().ok()?;
        rest = &rest[1 + digits.len()..];
    }
    // Zone: `Z`, or `+hh:mm` / `-hh:mm` / `+hhmm`.
    let offset_minutes = match rest.bytes().next()? {
        b'Z' if rest.len() == 1 => 0,
        b'+' | b'-' => {
            let sign = if rest.as_bytes()[0] == b'-' { -1 } else { 1 };
            let body = &rest[1..];
            let (h, m) = if body.len() == 5 && body.as_bytes()[2] == b':' {
                (num_lossy(&body[0..2])?, num_lossy(&body[3..5])?)
            } else if body.len() == 4 {
                (num_lossy(&body[0..2])?, num_lossy(&body[2..4])?)
            } else {
                return None;
            };
            sign * (h * 60 + m)
        }
        _ => return None,
    };
    // Days from civil (Howard Hinnant's algorithm), proleptic Gregorian.
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    Some(
        days * 86_400_000
            + hour * 3_600_000
            + minute * 60_000
            + second * 1_000
            + milli
            - offset_minutes * 60_000,
    )
}

fn num_lossy(text: &str) -> Option<i64> {
    text.parse::<i64>().ok()
}

fn read_bounded(path: &Path, cap: u64) -> std::io::Result<Vec<u8>> {
    let mut file = File::open(path)?;
    let mut buf = Vec::new();
    (&mut file).take(cap + 1).read_to_end(&mut buf)?;
    if buf.len() as u64 > cap {
        return Err(std::io::Error::new(
            std::io::ErrorKind::FileTooLarge,
            "over the cap",
        ));
    }
    Ok(buf)
}

/// First-message fingerprint, cut on a char boundary so a multi-byte char at
/// the edge never splits.
fn head_snip(value: &serde_json::Value) -> String {
    let text = serde_json::to_string(value).unwrap_or_default();
    let mut end = HEAD_BYTES.min(text.len());
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_string()
}

#[derive(Serialize, Clone)]
pub struct CavaloRecentSession {
    pub session_id: String,
    pub mtime_ms: i64,
    pub size_bytes: u64,
    pub channel_type: Option<String>,
    pub created_at: Option<String>,
    /// Newest of the file's own `lastActivity` and its mtime, in ms: what the
    /// list is ordered by.
    pub last_activity_ms: i64,
}

fn session_meta(path: &Path) -> (Option<String>, Option<String>, Option<String>) {
    let Ok(buf) = read_bounded(path, META_SNIFF) else {
        return (None, None, None);
    };
    let Ok(value) = serde_json::from_slice::<serde_json::Value>(&buf) else {
        return (None, None, None);
    };
    let text = |key: &str| {
        value
            .get(key)
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    (text("channelType"), text("createdAt"), text("lastActivity"))
}

/// Newest sessions of the mirror, by the session's own last activity. The
/// caller filters by `channel_type` (the panel is about the TUI); every entry
/// carries it so a future consumer can pick another channel honestly.
pub(crate) fn recent_sessions(mirror: &Path, limit: usize) -> Vec<CavaloRecentSession> {
    let dir = mirror.join("sessions");
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let stem = name.strip_suffix(".json")?.to_string();
            is_cavalo_id(&stem).then_some(name)
        })
        .collect();
    names.sort();
    names.truncate(MAX_LISTED_PER_DIR);
    let mut out = Vec::new();
    for name in names {
        let path = dir.join(&name);
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        let mtime_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let (channel_type, created_at, last_activity) = session_meta(&path);
        // A metadata file the mirror caught halfway through a rewrite is not
        // a session yet: skip it and let the next sync put it right.
        let activity_iso = last_activity.as_deref().and_then(iso_to_ms);
        if channel_type.is_none() && created_at.is_none() && last_activity.is_none() {
            continue;
        }
        let last_activity_ms = activity_iso.unwrap_or(mtime_ms);
        out.push(CavaloRecentSession {
            session_id: name.trim_end_matches(".json").to_string(),
            mtime_ms,
            size_bytes: meta.len(),
            channel_type,
            created_at,
            last_activity_ms,
        });
    }
    out.sort_by(|a, b| {
        b.last_activity_ms
            .cmp(&a.last_activity_ms)
            .then(b.size_bytes.cmp(&a.size_bytes))
            .then(a.session_id.cmp(&b.session_id))
    });
    let mut seen = std::collections::HashSet::new();
    out.retain(|s| seen.insert(s.session_id.clone()));
    out.truncate(limit.clamp(1, HARD_LIMIT));
    out
}

#[derive(Serialize)]
pub struct CavaloTail {
    pub found: bool,
    /// The mirror caught a rewrite halfway (rsync copies in place): the
    /// caller keeps its last good view and tries again on the next poll.
    pub parse_error: bool,
    /// Raw messages from `offset` on, one JSON document per line, newline
    /// terminated. The frontend adapts them to the feed contract.
    pub data: String,
    /// Message index the caller should ask for next.
    pub next_offset: u64,
    pub has_more: bool,
    /// Message count of the whole array.
    pub total: u64,
    pub size_bytes: u64,
    pub mtime_ms: Option<u64>,
    /// Truncated JSON of the first message: a changed head with an unchanged
    /// count means the history moved under the caller (trim, redaction,
    /// system reordering), which only a restart can answer.
    pub head: String,
    /// `createdAt` of the session metadata, when the file exists: the fixed
    /// carimbo of every item the feed derives (the per-message timestamps the
    /// Claude Code format carries do not exist here).
    pub created_at: Option<String>,
}

fn empty_tail(found: bool) -> CavaloTail {
    CavaloTail {
        found,
        parse_error: false,
        data: String::new(),
        next_offset: 0,
        has_more: false,
        total: 0,
        size_bytes: 0,
        mtime_ms: None,
        head: String::new(),
        created_at: None,
    }
}

/// One transcript of the mirror: the session's own (or, with `agent`, one of
/// its sub-agents'). The id only ever becomes a path component after its own
/// gate, and the directory names are fixed constants of the mirror layout.
pub(crate) fn tail_session(
    mirror: &Path,
    session_id: &str,
    offset: Option<u64>,
    agent: Option<&str>,
) -> CavaloTail {
    let name = agent.unwrap_or(session_id);
    let path = mirror.join("memory").join(format!("{name}.json"));
    let Ok(meta) = std::fs::metadata(&path) else {
        return empty_tail(false);
    };
    let size_bytes = meta.len();
    let mtime_ms = modified_ms(&meta);
    let created_at = session_meta_path_created(mirror, session_id);
    let mut tail = empty_tail(true);
    tail.size_bytes = size_bytes;
    tail.mtime_ms = mtime_ms;
    tail.created_at = created_at;
    if size_bytes > MAX_FILE_BYTES {
        tail.parse_error = true;
        return tail;
    }
    let buf = match read_bounded(&path, MAX_FILE_BYTES) {
        Ok(buf) => buf,
        Err(_) => {
            tail.parse_error = true;
            return tail;
        }
    };
    let messages: Vec<serde_json::Value> = match serde_json::from_slice(&buf) {
        Ok(messages) => messages,
        Err(_) => {
            tail.parse_error = true;
            return tail;
        }
    };
    let total = messages.len() as u64;
    tail.total = total;
    if let Some(first) = messages.first() {
        tail.head = head_snip(first);
    }
    let start = offset.unwrap_or(0).min(total);
    let end = (start + MAX_MESSAGES_PER_CALL).min(total);
    let mut data = String::new();
    for message in &messages[start as usize..end as usize] {
        if let Ok(line) = serde_json::to_string(message) {
            data.push_str(&line);
            data.push('\n');
        }
    }
    tail.data = data;
    tail.next_offset = end;
    tail.has_more = end < total;
    tail
}

fn session_meta_path_created(mirror: &Path, session_id: &str) -> Option<String> {
    let (_, created_at, _) = session_meta(&mirror.join("sessions").join(format!("{session_id}.json")));
    created_at
}

#[derive(Serialize)]
pub struct CavaloSubagentInfo {
    pub agent_id: String,
    /// Message count, not bytes: the unit the consumer diffs by (a listing
    /// that said bytes would never equal the message offset it is compared
    /// against).
    pub size_bytes: u64,
    pub mtime_ms: u64,
}

/// Sub-agent transcripts of one session, by name: `memory/` holds every
/// session's files (and non-JSON neighbors), so only stems naming this
/// session are listed.
pub(crate) fn subagents(mirror: &Path, session_id: &str) -> Vec<CavaloSubagentInfo> {
    let dir = mirror.join("memory");
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let prefix = format!("subagent-{session_id}-");
    let mut names: Vec<String> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let stem = name.strip_suffix(".json")?.to_string();
            if is_cavalo_subagent_id(&stem) && stem.starts_with(&prefix) {
                Some(stem)
            } else {
                None
            }
        })
        .collect();
    names.sort();
    names
        .into_iter()
        .map(|agent_id| {
            let path = dir.join(format!("{agent_id}.json"));
            let meta = std::fs::metadata(&path).ok();
            let mtime_ms = meta.as_ref().and_then(modified_ms).unwrap_or(0);
            let count = read_bounded(&path, MAX_FILE_BYTES)
                .ok()
                .and_then(|buf| serde_json::from_slice::<Vec<serde_json::Value>>(&buf).ok())
                .map(|messages| messages.len() as u64)
                .unwrap_or(0);
            CavaloSubagentInfo {
                agent_id,
                size_bytes: count,
                mtime_ms,
            }
        })
        .collect()
}

// ---------------------------------------------------------------------------
// The rsync that keeps the mirror fresh. Runs only when the panel asks for it
// (frontend, while open) and only with endpoints the user configured in the
// settings: nothing here names a host, a path or an IP.
// ---------------------------------------------------------------------------

#[derive(Serialize)]
pub struct CavaloSyncResult {
    pub ok: bool,
    pub detail: String,
    pub duration_ms: u64,
}

/// Charset both endpoints must stay inside: no whitespace, no shell, no
/// control characters (rsync is spawned without a shell, and the remote path
/// is one argument).
fn valid_endpoint(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 300
        && text
            .bytes()
            .all(|b| matches!(b, b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'@' | b'/' | b'~'))
}

/// The rsync invocation for one sync: `-a --times` keeps the source's write
/// times (what the feed reads as activity), `--timeout` bounds a stalled
/// network, and the include rules carry ONLY the two directories the panel
/// reads, JSON only (a source root can hold a heavy database or backups;
/// neither is ever asked for). The whole root is one source so the mirror
/// keeps the `sessions/` and `memory/` layout instead of merging them flat.
/// An `ssh_config` (settings, empty by default) travels as `-e "ssh -F ..."`
/// because ssh reads its config from the passwd home, never from `$HOME`,
/// and the app may run with a synthetic home in a proof.
pub(crate) fn sync_args(
    host: &str,
    remote_root: &str,
    target: &Path,
    ssh_config: &str,
) -> Result<Vec<String>, String> {
    let host = host.trim();
    let remote_root = remote_root.trim();
    let ssh_config = ssh_config.trim();
    if !host.is_empty() && !valid_endpoint(host) {
        return Err("host invalido".into());
    }
    if !valid_endpoint(remote_root) {
        return Err("raiz remota invalida".into());
    }
    if !ssh_config.is_empty() && !valid_endpoint(ssh_config) {
        return Err("config ssh invalida".into());
    }
    let source = match host {
        "" => format!("{remote_root}/"),
        _ => format!("{host}:{remote_root}/"),
    };
    let mut args = vec![
        "-a".to_string(),
        "--times".to_string(),
        "--timeout".to_string(),
        "8".to_string(),
        "--delete".to_string(),
        // Depth-1 JSON only: the source root can hold a heavy database and
        // backups (the memory dir does), and `dir/**` would take them.
        "--include=sessions/".to_string(),
        "--include=memory/".to_string(),
        "--include=sessions/*.json".to_string(),
        "--include=memory/*.json".to_string(),
        "--exclude=*".to_string(),
    ];
    if !ssh_config.is_empty() {
        args.push("-e".into());
        args.push(format!(
            "ssh -F {ssh_config} -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile={}",
            target.join(".known_hosts").to_string_lossy()
        ));
    }
    args.push(source);
    args.push(target.to_string_lossy().into_owned());
    Ok(args)
}

/// Hard ceiling in addition to the rsync `--timeout`: a wedged child is
/// killed so the caller's poll never hangs on it.
const SYNC_DEADLINE_MS: u128 = 15_000;

/// The last `keep` bytes of a detail, cut on a char boundary: a locale's
/// multi-byte stderr must never split a character and panic the reader.
fn tail_on_boundary(text: &str, keep: usize) -> String {
    if text.len() <= keep {
        return text.to_string();
    }
    let mut cut = text.len() - keep;
    while cut < text.len() && !text.is_char_boundary(cut) {
        cut += 1;
    }
    text[cut..].to_string()
}

fn run_rsync(args: Vec<String>) -> CavaloSyncResult {
    let started = std::time::Instant::now();
    let child = std::process::Command::new("rsync")
        .args(&args)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn();
    let mut child = match child {
        Ok(child) => child,
        Err(e) => {
            return CavaloSyncResult {
                ok: false,
                detail: format!("rsync: {e}"),
                duration_ms: 0,
            }
        }
    };
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let mut detail = String::new();
                if let Some(mut stderr) = child.stderr.take() {
                    use std::io::Read;
                    let mut buf = Vec::new();
                    let _ = stderr.read_to_end(&mut buf);
                    detail = tail_on_boundary(String::from_utf8_lossy(&buf).trim(), 400);
                }
                return CavaloSyncResult {
                    ok: status.success(),
                    detail,
                    duration_ms: started.elapsed().as_millis() as u64,
                };
            }
            Ok(None) => {
                if started.elapsed().as_millis() > SYNC_DEADLINE_MS {
                    let _ = child.kill();
                    let _ = child.wait();
                    return CavaloSyncResult {
                        ok: false,
                        detail: "rsync estourou o prazo e foi morto".into(),
                        duration_ms: started.elapsed().as_millis() as u64,
                    };
                }
                std::thread::sleep(std::time::Duration::from_millis(40));
            }
            Err(e) => {
                return CavaloSyncResult {
                    ok: false,
                    detail: format!("rsync: {e}"),
                    duration_ms: started.elapsed().as_millis() as u64,
                }
            }
        }
    }
}

/// One mirror refresh. The endpoints come from the caller (the panel reads
/// them from the settings, default off and empty): with an empty `host` the
/// paths are local, which is also how tests drive it.
#[tauri::command]
pub async fn cavalo_session_sync(
    host: String,
    remote_root: String,
    ssh_config: Option<String>,
) -> Result<CavaloSyncResult, String> {
    let home = dirs::home_dir().ok_or("sem diretorio home")?;
    let target = mirror_root(&home);
    let args = sync_args(&host, &remote_root, &target, ssh_config.as_deref().unwrap_or(""))?;
    std::fs::create_dir_all(&target).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o700));
    }
    tauri::async_runtime::spawn_blocking(move || run_rsync(args))
        .await
        .map_err(|e| e.to_string())
}

/// Newest sessions of the mirror.
#[tauri::command]
pub async fn cavalo_session_recent(limit: Option<u32>) -> Result<Vec<CavaloRecentSession>, String> {
    let limit = limit
        .map(|l| (l as usize).clamp(1, HARD_LIMIT))
        .unwrap_or(DEFAULT_LIMIT);
    let home = match dirs::home_dir() {
        Some(home) => home,
        None => return Ok(Vec::new()),
    };
    log::debug!(
        "cavalo_session_recent -> {} sessions",
        recent_sessions(&mirror_root(&home), limit).len()
    );
    Ok(recent_sessions(&mirror_root(&home), limit))
}

/// New messages of one transcript, by message index (see the module docs).
#[tauri::command]
pub async fn cavalo_session_tail(
    session_id: String,
    offset: Option<u64>,
    agent: Option<String>,
) -> Result<CavaloTail, String> {
    if !is_cavalo_id(&session_id) {
        return Err("invalid session id".into());
    }
    if let Some(agent) = agent.as_deref() {
        if !is_cavalo_subagent_id(agent) {
            return Err("invalid sub-agent id".into());
        }
    }
    let home = match dirs::home_dir() {
        Some(home) => home,
        None => return Ok(empty_tail(false)),
    };
    Ok(tail_session(
        &mirror_root(&home),
        &session_id,
        offset,
        agent.as_deref(),
    ))
}

/// Sub-agent transcripts of one session, by name only.
#[tauri::command]
pub async fn cavalo_session_subagents(
    session_id: String,
) -> Result<Vec<CavaloSubagentInfo>, String> {
    if !is_cavalo_id(&session_id) {
        return Err("invalid session id".into());
    }
    let home = match dirs::home_dir() {
        Some(home) => home,
        None => return Ok(Vec::new()),
    };
    tauri::async_runtime::spawn_blocking(move || subagents(&mirror_root(&home), &session_id))
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const SESSION: &str = "guardas-prod-e2";

    fn write_memory(mirror: &Path, name: &str, body: &str) -> PathBuf {
        let dir = mirror.join("memory");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("{name}.json"));
        let mut f = File::create(&path).unwrap();
        f.write_all(body.as_bytes()).unwrap();
        path
    }

    fn write_session_meta(mirror: &Path, session: &str, body: &str) -> PathBuf {
        let dir = mirror.join("sessions");
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("{session}.json"));
        let mut f = File::create(&path).unwrap();
        f.write_all(body.as_bytes()).unwrap();
        path
    }

    /// The real shapes on the source machine, content replaced: the FORM is
    /// the fixture, never the words of a conversation.
    fn fixture_message(role: &str, text: &str) -> String {
        format!("{{\"role\":\"{role}\",\"content\":\"{text}\"}}")
    }

    #[test]
    fn slugs_are_whitelisted_and_traversal_never_passes() {
        for good in ["guardas-prod-e2", "lab-saude-tui-15out", "A1_b", "spawn-1797293917948"] {
            assert!(is_cavalo_id(good), "{good}");
        }
        for (bad, why) in [
            ("a/b", "separator"),
            ("..", "dot dot"),
            ("../etc", "traversal"),
            (".hidden", "dotfile"),
            ("a b", "space"),
            ("a\nb", "newline"),
            ("", "empty"),
        ] {
            assert!(!is_cavalo_id(bad), "{why}: {bad:?}");
        }
        let long = "a".repeat(129);
        assert!(!is_cavalo_id(&long), "over the length cap");
    }

    #[test]
    fn subagent_ids_need_the_prefix_and_a_digit_tail() {
        for good in [
            "subagent-guardas-prod-e2-1797293917948",
            "subagent-spawn-1797293917948-1797293917949",
            "subagent-heartbeat-x-iter-1-1794252662362",
        ] {
            assert!(is_cavalo_subagent_id(good), "{good}");
        }
        for (bad, why) in [
            ("guardas-prod-e2", "no prefix"),
            ("subagent-x", "no tail"),
            ("subagent-x-", "empty tail"),
            ("subagent-x-tail", "tail is not digits"),
            ("subagent-/etc-x-123", "parent with separator"),
            ("agent-ae0f48925f8d67260", "the claude shape"),
        ] {
            assert!(!is_cavalo_subagent_id(bad), "{why}: {bad:?}");
        }
    }

    #[test]
    fn iso_timestamps_parse_to_epoch_millis() {
        assert_eq!(iso_to_ms("2026-12-16T19:30:11.105Z"), Some(1_797_449_411_105));
        assert_eq!(iso_to_ms("2026-12-16T12:00:00.000Z"), Some(1_797_422_400_000));
        assert_eq!(iso_to_ms("1970-01-01T00:00:00Z"), Some(0));
        // -03:00: the instant is three hours later in UTC.
        let with_zone = iso_to_ms("2026-12-16T16:30:11-03:00").unwrap();
        let utc = iso_to_ms("2026-12-16T19:30:11Z").unwrap();
        assert_eq!(with_zone, utc);
        for bad in ["", "not a date", "2026-12-16", "2026-13-40T00:00:00Z", "2026-12-16T19:30:11"] {
            assert_eq!(iso_to_ms(bad), None, "{bad}");
        }
    }

    #[test]
    fn recent_lists_by_last_activity_with_the_metadata_fields() {
        let tmp = tempfile::tempdir().unwrap();
        let mirror = tmp.path();
        write_session_meta(
            mirror,
            SESSION,
            r#"{"id":"guardas-prod-e2","userId":"u","channelType":"tui","createdAt":"2026-12-16T10:00:00.000Z","lastActivity":"2026-12-16T12:00:00.000Z","metadata":{}}"#,
        );
        write_session_meta(
            mirror,
            "lab-saude-tui-15out",
            r#"{"id":"lab-saude-tui-15out","userId":"u","channelType":"tui","createdAt":"2026-10-15T09:00:00.000Z","lastActivity":"2026-10-15T09:30:00.000Z","metadata":{}}"#,
        );
        // Not JSON and not a session: both must never be listed.
        write_session_meta(mirror, "quebrado", "{no json");
        write_session_meta(mirror, "../escapou", "{}");
        let got = recent_sessions(mirror, 10);
        assert_eq!(got.len(), 2);
        assert_eq!(got[0].session_id, SESSION);
        assert_eq!(got[0].channel_type.as_deref(), Some("tui"));
        assert_eq!(got[0].created_at.as_deref(), Some("2026-12-16T10:00:00.000Z"));
        assert_eq!(got[0].last_activity_ms, 1_797_422_400_000);
        assert_eq!(got[1].session_id, "lab-saude-tui-15out");
    }

    #[test]
    fn tail_serves_the_array_by_message_index() {
        let tmp = tempfile::tempdir().unwrap();
        let mirror = tmp.path();
        write_session_meta(
            mirror,
            SESSION,
            r#"{"id":"x","createdAt":"2026-12-16T10:00:00.000Z"}"#,
        );
        let messages = [
            fixture_message("user", "pergunta"),
            fixture_message("assistant", "resposta"),
            fixture_message("assistant", "outra"),
        ];
        let body = format!("[{}]", messages.join(","));
        write_memory(mirror, SESSION, &body);

        let first = tail_session(mirror, SESSION, None, None);
        assert!(first.found);
        assert!(!first.parse_error);
        assert_eq!(first.total, 3);
        assert_eq!(first.next_offset, 3);
        assert!(!first.has_more);
        // Key order is the parser's (the documents are re-serialized): what
        // matters is the value of each line.
        let parsed: Vec<serde_json::Value> = first
            .data
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        let expected: Vec<serde_json::Value> = messages
            .iter()
            .map(|m| serde_json::from_str(m).unwrap())
            .collect();
        assert_eq!(parsed, expected);
        assert!(first.head.starts_with("{\"content\":\"pergunta\"") || first.head.starts_with("{\"role\":\"user\""));
        assert_eq!(first.created_at.as_deref(), Some("2026-12-16T10:00:00.000Z"));
        assert!(first.size_bytes > 0);
        assert!(first.mtime_ms.is_some());

        // The slice past an index returns only what is left.
        let mut body = String::from("[");
        for i in 0..305 {
            if i > 0 {
                body.push(',');
            }
            body.push_str(&fixture_message("user", &format!("m{i}")));
        }
        body.push(']');
        write_memory(mirror, "longa", &body);
        let t = tail_session(mirror, "longa", Some(200), None);
        assert_eq!(t.total, 305);
        assert_eq!(t.next_offset, 305);
        assert!(!t.has_more);
        assert_eq!(t.data.lines().count(), 105);
        let t2 = tail_session(mirror, "longa", Some(0), None);
        assert_eq!(t2.next_offset, 200);
        assert!(t2.has_more);
        assert_eq!(t2.data.lines().count(), 200);
    }

    #[test]
    fn a_torn_copy_reports_parse_error_and_no_data() {
        let tmp = tempfile::tempdir().unwrap();
        let mirror = tmp.path();
        write_memory(mirror, SESSION, "[{\"role\":\"user\",");
        let t = tail_session(mirror, SESSION, None, None);
        assert!(t.found);
        assert!(t.parse_error);
        assert_eq!(t.total, 0);
        assert_eq!(t.data, "");
        // A file that is not JSON at all is the same story.
        write_memory(mirror, SESSION, "isto nao e um array");
        let t = tail_session(mirror, SESSION, Some(5), None);
        assert!(t.parse_error);
    }

    #[test]
    fn the_head_fingerprint_changes_when_the_history_moves() {
        let tmp = tempfile::tempdir().unwrap();
        let mirror = tmp.path();
        write_memory(mirror, SESSION, "[{\"role\":\"user\",\"content\":\"a\"},{\"role\":\"assistant\",\"content\":\"b\"}]");
        let before = tail_session(mirror, SESSION, None, None);
        // Same count, different head: what a trim at the cap does.
        write_memory(mirror, SESSION, "[{\"role\":\"user\",\"content\":\"z\"},{\"role\":\"assistant\",\"content\":\"b\"}]");
        let after = tail_session(mirror, SESSION, Some(2), None);
        assert_eq!(after.total, before.total);
        assert_ne!(after.head, before.head);
    }

    #[test]
    fn subagent_listing_takes_only_this_session_transcripts_and_counts_messages() {
        let tmp = tempfile::tempdir().unwrap();
        let mirror = tmp.path();
        let tied = format!("subagent-{SESSION}-1797293917948");
        let tied_body = format!(
            "[{},{}]",
            fixture_message("user", "tarefa"),
            fixture_message("assistant", "feito")
        );
        write_memory(mirror, &tied, &tied_body);
        // Another session's sub-agent and a non-JSON neighbor stay out.
        write_memory(mirror, "subagent-outro-session-111", "[{}]");
        write_memory(mirror, "subagent-malformed", "no json");
        write_memory(mirror, SESSION, "[{}]");
        let got = subagents(mirror, SESSION);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].agent_id, tied);
        assert_eq!(got[0].size_bytes, 2);
        assert!(got[0].mtime_ms > 0);
        // Every one of them: a cut of the list would hide a live one.
        for n in 0..250 {
            write_memory(mirror, &format!("subagent-{SESSION}-{n}"), "[{}]");
        }
        assert_eq!(subagents(mirror, SESSION).len(), 251);
        // An id that is not a session never reaches the listing.
        assert!(subagents(mirror, "../escapou").is_empty());
    }

    #[test]
    fn tail_reads_a_subagent_transcript_by_its_own_name() {
        let tmp = tempfile::tempdir().unwrap();
        let mirror = tmp.path();
        let agent = format!("subagent-{SESSION}-1797293917948");
        write_memory(mirror, &agent, "[{\"role\":\"user\",\"content\":\"tarefa\"}]");
        let t = tail_session(mirror, SESSION, None, Some(&agent));
        assert!(t.found);
        assert_eq!(t.total, 1);
        // The carimbo comes from the session metadata, not the agent's file.
        write_session_meta(
            mirror,
            SESSION,
            r#"{"id":"x","createdAt":"2026-12-16T10:00:00.000Z"}"#,
        );
        let t = tail_session(mirror, SESSION, None, Some(&agent));
        assert_eq!(t.created_at.as_deref(), Some("2026-12-16T10:00:00.000Z"));
    }

    #[test]
    fn the_stderr_tail_cuts_on_a_char_boundary_never_inside_a_char() {
        // 16 'a' + "ção..." puts the naive cut (len 418, keep 401) at byte
        // 17: the second byte of the two-byte 'ç'. The helper must advance
        // to the boundary and the tail must start at the whole next char.
        let texto = format!("{}{}{}", "a".repeat(16), "ção é accentuada", "x".repeat(383));
        assert_eq!(texto.len(), 418);
        let cauda = tail_on_boundary(&texto, 401);
        assert!(cauda.starts_with('ã'), "cortou dentro do ç: {cauda:?}");
        assert!(cauda.len() <= 401);
        assert!(texto.ends_with(&cauda));
        assert_eq!(tail_on_boundary("curto", 400), "curto");
        assert_eq!(tail_on_boundary(&"x".repeat(400), 400), "x".repeat(400));
        // Exactly past the cap: the whole string survives.
        let nove = "ç".repeat(201); // 402 bytes
        assert_eq!(tail_on_boundary(&nove, 400), "ç".repeat(200));
    }

    #[test]
    fn sync_args_build_the_rsync_invocation_and_reject_bad_endpoints() {
        let target = Path::new("/home/u/.cavalo-magico-tui");
        let remote = sync_args("um-host", "~/.cavalo-magico", target, "").unwrap();
        assert_eq!(
            remote,
            vec![
                "-a",
                "--times",
                "--timeout",
                "8",
                "--delete",
                "--include=sessions/",
                "--include=memory/",
                "--include=sessions/*.json",
                "--include=memory/*.json",
                "--exclude=*",
                "um-host:~/.cavalo-magico/",
                "/home/u/.cavalo-magico-tui",
            ]
        );
        // With an ssh config, rsync is told to use it (-F): ssh reads its
        // own config from the passwd home, never from $HOME. The known-hosts
        // path is the one the LOCAL platform joins inside the target, so the
        // expected string derives from the same join (unix sees slashes,
        // Windows sees its own separators).
        let com_ssh = sync_args("um-host", "~/.cavalo-magico", target, " /tmp/fixture/ssh.config ").unwrap();
        let pos = com_ssh.iter().position(|a| a == "-e").unwrap();
        assert_eq!(
            com_ssh[pos + 1],
            format!(
                "ssh -F /tmp/fixture/ssh.config -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile={}",
                target.join(".known_hosts").to_string_lossy()
            )
        );
        // No host: local paths, which is how tests drive the sync.
        let local = sync_args("  ", "/tmp/fonte", target, "").unwrap();
        assert_eq!(&local[10], "/tmp/fonte/");
        assert_eq!(&local[11], "/home/u/.cavalo-magico-tui");
        for (host, root, cfg, why) in [
            ("host ruim", "~/.cavalo-magico", "", "space in host"),
            ("host", "~/.cavalo magico", "", "space in root"),
            ("", "", "", "empty root"),
            ("ho\nst", "~/.cavalo-magico", "", "newline in host"),
            ("host", "~/.cavalo-magico; rm -rf", "", "shell in root"),
            ("host", "~/.cavalo-magico", "/tmp/com espaco", "space in ssh config"),
        ] {
            assert!(sync_args(host, root, target, cfg).is_err(), "{why}");
        }
    }
}
