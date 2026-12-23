//! Worker lines of a session transcript, by offset, for the global
//! "Em segundo plano" box (card aiwork-caixa-global-segundo-plano).
//!
//! A dispatch whose end note lies beyond the tail a watch reads never
//! reaches the fold, so a worker running since before that window is
//! invisible. This hands the caller the WORKER lines only — dispatch
//! results, end notes (both the user-line and the absorbed-attachment
//! form), async agent launches and task stops — to be replayed through the
//! same parser and fold the panel already runs; the call rows that name the
//! live ones are fetched wherever in the file they sit.
//!
//! Read-only: the same file a tail reads is the file this reads, and with
//! the same tolerance. The bytes are scanned RAW (every marker is ASCII),
//! each line is converted lossy only when it crosses, and the positions
//! stay byte-exact; a file with a torn multibyte character — a transcript
//! grows continuously — reads like any other, one bad byte less. The offset
//! bookkeeping is the caller's; a byte past the last complete line waits
//! there until the line closes.

use std::collections::HashSet;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

use serde::{Deserialize, Serialize};

use crate::modules::fs::claude_session::{find_session_in_roots, transcript_roots};
use crate::modules::pty::agent_detect::is_uuid;

/// The byte shapes that carry worker state. The quote-led ones only match
/// real JSON keys: text a session merely wrote arrives escaped
/// (`\"backgroundTaskId\"`) and does not match. The bare `task-notification`
/// matches every notice form; what a line MEANS stays the parser's word,
/// the same one the panel replays.
const MARKERS: [&[u8]; 5] = [
    b"\"backgroundTaskId\":\"",
    b"task-notification",
    b"\"isAsync\":true",
    b"\"status\":\"async_launched\"",
    b"\"task_id\":\"",
];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerScanRequest {
    pub session_id: String,
    pub offset: Option<u64>,
}

#[derive(Serialize)]
pub struct WorkerLine {
    /// Byte position of the line's first byte in the file.
    pub pos: u64,
    /// The whole line, without its newline, lossy.
    pub data: String,
}

#[derive(Serialize)]
pub struct WorkerScanResult {
    pub session_id: String,
    pub found: bool,
    /// Worker lines in file order; call rows fetched for live dispatches
    /// may sit before the window the caller asked from.
    pub lines: Vec<WorkerLine>,
    /// Where the next ask resumes: the first byte past the last complete
    /// line covered (the start of a trailing partial line, else the size).
    pub next_offset: u64,
    pub total: u64,
    pub mtime_ms: Option<u64>,
}

fn empty_result(session_id: &str, found: bool) -> WorkerScanResult {
    WorkerScanResult {
        session_id: session_id.to_string(),
        found,
        lines: Vec::new(),
        next_offset: 0,
        total: 0,
        mtime_ms: None,
    }
}

/// First position of a needle in raw bytes: every marker and every id this
/// module looks for is ASCII, so a plain scan is safe inside UTF-8.
fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || needle.len() > hay.len() {
        return None;
    }
    hay.windows(needle.len()).position(|window| window == needle)
}

/// The bytes between the first `"X":"` needle and the next quote after it.
fn quoted_after<'a>(line: &'a [u8], needle: &[u8]) -> Option<&'a [u8]> {
    let start = find(line, needle)? + needle.len();
    let rest = &line[start..];
    let end = rest.iter().position(|&b| b == b'"')?;
    Some(&rest[..end])
}

/// An extracted id as text: ids are ASCII, so anything else is not one.
fn id_of(bytes: &[u8]) -> Option<&str> {
    std::str::from_utf8(bytes).ok().filter(|s| !s.is_empty())
}

/// Every id a `<task-id>…</task-id>` note in the file closes: what makes a
/// dispatch not live. One pass over the whole buffer, whatever the window.
fn noticed_ids(buf: &[u8]) -> HashSet<&str> {
    const OPEN: &[u8] = b"<task-id>";
    const CLOSE: &[u8] = b"</task-id>";
    let mut ids = HashSet::new();
    let mut from = 0;
    while let Some(at) = find(&buf[from..], OPEN) {
        let start = from + at + OPEN.len();
        match find(&buf[start..], CLOSE) {
            Some(end) => {
                if let Some(id) = id_of(&buf[start..start + end]) {
                    ids.insert(id);
                }
                from = start + end + CLOSE.len();
            }
            None => break,
        }
    }
    ids
}

/// The line that carries a tool_use block with this id, wherever it sits:
/// it names the worker (what was asked). Its position may be before the
/// window; the caller dedupes by tool_use id.
fn call_row_of<'a>(buf: &'a [u8], tool_use_id: &str) -> Option<(u64, &'a [u8])> {
    let needle = format!("\"id\":\"{tool_use_id}\"");
    let at = find(buf, needle.as_bytes())?;
    let line_start = buf[..at]
        .iter()
        .rposition(|&b| b == b'\n')
        .map(|p| p + 1)
        .unwrap_or(0);
    let line_end = buf[at..]
        .iter()
        .position(|&b| b == b'\n')
        .map(|p| at + p)
        .unwrap_or(buf.len());
    let mut line = &buf[line_start..line_end];
    while line.last() == Some(&b'\r') {
        line = &line[..line.len() - 1];
    }
    if line.is_empty() {
        return None;
    }
    Some((line_start as u64, line))
}

/// The window this read starts at: a fresh ask reads whole; a shrunken file
/// was replaced and starts over; otherwise the window begins at the first
/// complete line at or after the offset.
fn window_start(buf: &[u8], offset: Option<u64>, total: u64) -> usize {
    let o = match offset {
        None => return 0,
        Some(o) if o > total => return 0,
        Some(o) => o as usize,
    };
    if o >= buf.len() {
        return buf.len();
    }
    if o > 0 && buf[o - 1] != b'\n' {
        match buf[o..].iter().position(|&b| b == b'\n') {
            Some(at) => o + at + 1,
            None => buf.len(), // nothing complete past the offset yet
        }
    } else {
        o
    }
}

/// The pure core: worker lines of `buf` from the window on, with the call
/// rows of the live workers fetched from the whole buffer. Scanned raw,
/// crossed lossy.
fn scan_buffer(
    session_id: &str,
    buf: &[u8],
    offset: Option<u64>,
    total: u64,
    mtime_ms: Option<u64>,
) -> WorkerScanResult {
    let start = window_start(buf, offset, total);
    let mut next_offset = start as u64;
    let noticed = noticed_ids(buf);
    let mut lines: Vec<(u64, &[u8])> = Vec::new();
    let mut call_rows_needed: HashSet<&str> = HashSet::new();

    let mut cursor = start;
    while cursor < buf.len() {
        let Some(end_rel) = buf[cursor..].iter().position(|&b| b == b'\n') else {
            break; // trailing partial line: it waits, closed, for the next ask
        };
        let line = &buf[cursor..cursor + end_rel];
        let pos = cursor as u64;
        cursor += end_rel + 1;
        next_offset = cursor as u64;
        if !MARKERS.iter().any(|m| find(line, m).is_some()) {
            continue;
        }
        if find(line, b"\"backgroundTaskId\":\"").is_some() {
            let live = quoted_after(line, b"\"backgroundTaskId\":\"")
                .and_then(id_of)
                .is_some_and(|t| !noticed.contains(t));
            if !live {
                continue;
            }
            if let Some(tui) = quoted_after(line, b"\"tool_use_id\":\"").and_then(id_of) {
                call_rows_needed.insert(tui);
            }
        } else if find(line, b"\"isAsync\":true").is_some()
            || find(line, b"\"status\":\"async_launched\"").is_some()
        {
            let live = quoted_after(line, b"\"agentId\":\"")
                .and_then(id_of)
                .is_some_and(|a| !noticed.contains(a));
            if !live {
                continue;
            }
            if let Some(tui) = quoted_after(line, b"\"tool_use_id\":\"").and_then(id_of) {
                call_rows_needed.insert(tui);
            }
        } else if find(line, b"\"task_id\":\"").is_some() {
            // a stop has a call row too, or the fold cannot consume it (A2)
            if let Some(tui) = quoted_after(line, b"\"tool_use_id\":\"").and_then(id_of) {
                call_rows_needed.insert(tui);
            }
        }
        lines.push((pos, line));
    }

    for tui in &call_rows_needed {
        if let Some((pos, row)) = call_row_of(buf, tui) {
            if !lines.iter().any(|(p, _)| *p == pos) {
                lines.push((pos, row));
            }
        }
    }
    lines.sort_by_key(|(pos, _)| *pos);

    WorkerScanResult {
        session_id: session_id.to_string(),
        found: true,
        lines: lines
            .into_iter()
            .map(|(pos, line)| WorkerLine {
                pos,
                data: String::from_utf8_lossy(line).into_owned(),
            })
            .collect(),
        next_offset,
        total,
        mtime_ms,
    }
}

fn mtime_of(meta: &std::fs::Metadata) -> Option<u64> {
    meta.modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as u64)
}

/// Backward margin fetched together with an incremental window: the call
/// row that names a live dispatch of the window usually sits BEFORE it, and
/// the whole file must not come back just to fetch one line. A row farther
/// back than this sends the ask to the whole-file path (rare).
const CALL_ROW_MARGIN: u64 = 256 * 1024;

/// Incremental scan over the slice that was read (`read_from..`), where
/// `window_rel` is where the caller's offset sits INSIDE the slice — one
/// byte was read before the offset so the scan sees the line boundary the
/// offset rests on. The answer matches a whole-file scan exactly: positions
/// come back absolute (slice positions lifted by `read_from`), the window
/// alone delivers lines, and the margin alone may donate call rows. `None`
/// says the slice is shorter than the boundary byte — the file was replaced
/// while it was read; the caller starts over whole.
fn scan_from_slice(
    session_id: &str,
    slice: &[u8],
    read_from: u64,
    window_rel: u64,
    total: u64,
    mtime_ms: Option<u64>,
) -> Option<WorkerScanResult> {
    if (slice.len() as u64) < window_rel {
        return None;
    }
    let mut out = scan_buffer(session_id, slice, Some(window_rel), total, mtime_ms);
    // A live dispatch/stop/async of the window needs the call row that names
    // it; if that row does not sit in the slice either (it can lie megabytes
    // back — the task ran for hours), the ask falls back to the whole file.
    // Rare: it happens once, on the tick a dispatch lands.
    for line in &out.lines {
        let data = line.data.as_bytes();
        let needs_row = find(data, b"\"backgroundTaskId\":\"").is_some()
            || find(data, b"\"task_id:\"").is_some()
            || find(data, b"\"isAsync\":true").is_some()
            || find(data, b"\"status\":\"async_launched\"").is_some();
        if !needs_row {
            continue;
        }
        let Some(tui) = quoted_after(data, b"\"tool_use_id\":\"").and_then(id_of) else {
            continue;
        };
        let needle = format!("\"id\":\"{tui}\"");
        if find(slice, needle.as_bytes()).is_none() {
            return None;
        }
    }
    for line in &mut out.lines {
        line.pos += read_from;
    }
    out.next_offset += read_from;
    Some(out)
}

fn scan_one(req: &WorkerScanRequest) -> Result<WorkerScanResult, String> {
    // the tail validates the raw id and lowercases for the lookup only (A3)
    if !is_uuid(&req.session_id) {
        return Err("invalid session id".into());
    }
    let id = req.session_id.trim().to_lowercase();
    let home = match dirs::home_dir() {
        Some(home) => home,
        None => return Ok(empty_result(&req.session_id, false)),
    };
    let roots = transcript_roots(&home);
    let Some(session_file) = find_session_in_roots(&roots, &id) else {
        return Ok(empty_result(&req.session_id, false));
    };
    let Ok(mut file) = File::open(&session_file) else {
        // the transcript went away between the find and the open: gone, the
        // way an absent session reads
        return Ok(empty_result(&req.session_id, false));
    };
    let Ok(meta) = file.metadata() else {
        return Ok(empty_result(&req.session_id, false));
    };
    let total = meta.len();
    let mtime_ms = mtime_of(&meta);

    // An incremental ask whose offset already sits at the end of the file
    // has nothing new to read: the stat above is the whole answer. Reading
    // the WHOLE transcript here — every session, every round, to deliver
    // nothing — was the burn behind the typing-latency regression (card
    // fix-typing-latency-0846-2026-12-23).
    if req.offset.is_some_and(|o| o == total) {
        return Ok(WorkerScanResult {
            session_id: req.session_id.clone(),
            found: true,
            lines: Vec::new(),
            next_offset: total,
            total,
            mtime_ms,
        });
    }
    // Whole scan: the first ask (a watch that starts again rescans whole)
    // or a shrunken file, which was replaced and starts over.
    let whole = match req.offset {
        None => true,
        Some(o) => o > total,
    };
    let read_from = if whole {
        0
    } else {
        let offset = req.offset.unwrap_or(0);
        offset
            .saturating_sub(CALL_ROW_MARGIN)
            .saturating_sub(1)
            .min(offset)
    };
    if file.seek(SeekFrom::Start(read_from)).is_err() {
        return Ok(empty_result(&req.session_id, false));
    }
    let mut bytes = Vec::new();
    if file.read_to_end(&mut bytes).is_err() {
        return Ok(empty_result(&req.session_id, false));
    }
    let rel = req.offset.unwrap_or(0).saturating_sub(read_from);
    let scanned = if whole {
        scan_buffer(&req.session_id, &bytes, req.offset, total, mtime_ms)
    } else {
        match scan_from_slice(&req.session_id, &bytes, read_from, rel, total, mtime_ms) {
            Some(out) => out,
            // the file shrank between the stat and the read: it was
            // replaced — start over whole, the way a shrunken file reads
            None => {
                if file.seek(SeekFrom::Start(0)).is_err() {
                    return Ok(empty_result(&req.session_id, false));
                }
                let mut bytes = Vec::new();
                if file.read_to_end(&mut bytes).is_err() {
                    return Ok(empty_result(&req.session_id, false));
                }
                scan_buffer(&req.session_id, &bytes, None, total, mtime_ms)
            }
        }
    };
    Ok(scanned)
}

#[tauri::command]
pub async fn claude_worker_updates(
    sessions: Vec<WorkerScanRequest>,
) -> Result<Vec<WorkerScanResult>, String> {
    tauri::async_runtime::spawn_blocking(move || sessions.iter().map(scan_one).collect())
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    const CALL: &str = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"call_t1","name":"Bash","input":{"command":"sleep 30","description":"Run the check"}}]}}"#;
    const DISPATCH: &str = r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"call_t1"}]},"toolUseResult":{"backgroundTaskId":"bt1","backgroundOutputPath":"/tmp/claude-1001/x/tasks/bt1.output"}}"#;
    const NOTICE: &str = r#"{"type":"queue-operation","operation":"enqueue","content":"<task-notification>\n<task-id>bt1</task-id>\n<status>completed</status>\n</task-notification>"}"#;
    const ASYNC_CALL: &str = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"call_a1","name":"Agent","input":{"description":"Run the audit"}}]}}"#;
    const ASYNC_RESULT: &str = r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"call_a1"}]},"toolUseResult":{"isAsync":true,"status":"async_launched","agentId":"abf0fa3c5da5dd021","description":"Run the audit"}}"#;
    const AGENT_NOTICE: &str = r#"{"type":"user","message":{"role":"user","content":"<task-notification><task-id>abf0fa3c5da5dd021</task-id><status>completed</status></task-notification>"}}"#;
    const STOP_CALL: &str = r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"call_s1","name":"TaskStop","input":{"task_id":"bt1"}}]}}"#;
    const STOP: &str = r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"call_s1"}]},"toolUseResult":{"task_id":"bt1","interrupted":false}}"#;

    fn ids(out: &WorkerScanResult) -> Vec<String> {
        out.lines.iter().map(|l| l.data.clone()).collect()
    }

    #[test]
    fn quoted_after_reads_the_value() {
        assert_eq!(
            quoted_after(DISPATCH.as_bytes(), b"\"backgroundTaskId\":\""),
            Some(&b"bt1"[..])
        );
        assert_eq!(
            quoted_after(ASYNC_RESULT.as_bytes(), b"\"agentId\":\""),
            Some(&b"abf0fa3c5da5dd021"[..])
        );
        assert_eq!(quoted_after(CALL.as_bytes(), b"\"tool_use_id\":\""), None);
        // text merely written comes escaped and matches no key
        let written = r#"{"type":"user","message":{"content":"she wrote \"backgroundTaskId\":\"fake\" in the doc"}}"#;
        assert_eq!(
            quoted_after(written.as_bytes(), b"\"backgroundTaskId\":\""),
            None
        );
    }

    #[test]
    fn noticed_ids_collect_every_note() {
        let buf = format!("{NOTICE}\n{AGENT_NOTICE}\n");
        let ids = noticed_ids(buf.as_bytes());
        assert!(ids.contains("bt1"));
        assert!(ids.contains("abf0fa3c5da5dd021"));
    }

    #[test]
    fn call_row_is_found_anywhere_in_the_file() {
        let buf = format!("{DISPATCH}\n{CALL}\n");
        let (pos, row) = call_row_of(buf.as_bytes(), "call_t1").unwrap();
        assert!(String::from_utf8_lossy(row).contains("Run the check"));
        assert_eq!(pos, DISPATCH.len() as u64 + 1);
        assert!(call_row_of(buf.as_bytes(), "call_missing").is_none());
    }

    #[test]
    fn full_scan_brings_the_live_dispatch_with_its_call_row() {
        let buf = format!("{CALL}\n{DISPATCH}\n");
        let out = scan_buffer("s", buf.as_bytes(), None, buf.len() as u64, None);
        let got = ids(&out);
        assert_eq!(got.len(), 2);
        assert!(got[0].contains("Run the check"));
        assert!(got[1].contains("backgroundTaskId"));
        assert_eq!(out.next_offset, buf.len() as u64);
    }

    #[test]
    fn a_dispatch_already_noticed_is_not_brought() {
        let buf = format!("{CALL}\n{DISPATCH}\n{NOTICE}\n");
        let out = scan_buffer("s", buf.as_bytes(), None, buf.len() as u64, None);
        let got = ids(&out);
        // only the notice crosses: the fold never learns of the dispatch
        assert_eq!(got.len(), 1);
        assert!(got[0].contains("task-notification"));
    }

    #[test]
    fn incremental_scan_does_not_repeat_and_brings_new_lines() {
        let mut buf = format!("{CALL}\n{DISPATCH}\n");
        let first = scan_buffer("s", buf.as_bytes(), None, buf.len() as u64, None);
        assert_eq!(first.lines.len(), 2);
        let resume = first.next_offset as usize;
        buf.push_str(&format!("{NOTICE}\n"));
        let second = scan_buffer("s", buf.as_bytes(), Some(resume as u64), buf.len() as u64, None);
        let got = ids(&second);
        assert_eq!(got.len(), 1);
        assert!(got[0].contains("task-notification"));
        assert_eq!(second.next_offset, buf.len() as u64);
    }

    #[test]
    fn a_dispatch_noticed_before_the_window_is_not_fetched() {
        // the dispatch closed long ago; the notice for it arrives in this window
        let buf = format!("{CALL}\n{DISPATCH}\n");
        let resume = buf.len() as u64;
        let longer = format!("{buf}{NOTICE}\n");
        let out = scan_buffer("s", longer.as_bytes(), Some(resume), longer.len() as u64, None);
        let got = ids(&out);
        assert_eq!(got.len(), 1);
        assert!(got[0].contains("task-notification"));
    }

    #[test]
    fn a_live_dispatch_past_the_window_brings_its_call_row() {
        let buf = format!("{CALL}\n{DISPATCH}\n");
        let out = scan_buffer("s", buf.as_bytes(), Some(2), buf.len() as u64, None);
        let got = ids(&out);
        assert_eq!(got.len(), 2); // window clipped to the first complete line
        assert!(got.iter().any(|l| l.contains("Run the check")));
    }

    #[test]
    fn async_launch_live_comes_with_its_call_row_and_dies_by_its_notice() {
        let buf = format!("{ASYNC_CALL}\n{ASYNC_RESULT}\n");
        let out = scan_buffer("s", buf.as_bytes(), None, buf.len() as u64, None);
        let got = ids(&out);
        assert_eq!(got.len(), 2);
        assert!(got.iter().any(|l| l.contains("\"isAsync\":true")));
        let closed = format!("{buf}{AGENT_NOTICE}\n");
        let out2 = scan_buffer("s", closed.as_bytes(), None, closed.len() as u64, None);
        let got2 = ids(&out2);
        assert_eq!(got2.len(), 1);
        assert!(got2[0].contains("task-notification"));
    }

    #[test]
    fn task_stop_comes_with_its_call_row() {
        let buf = format!("{CALL}\n{DISPATCH}\n{STOP_CALL}\n{STOP}\n");
        let out = scan_buffer("s", buf.as_bytes(), None, buf.len() as u64, None);
        let got = ids(&out);
        assert!(got.iter().any(|l| l.contains("\"task_id\":\"bt1\"")));
        // the fold pairs call and result: the stop's call row crosses with it
        assert!(got.iter().any(|l| l.contains("\"id\":\"call_s1\"")));
    }

    #[test]
    fn a_trailing_partial_line_waits_and_next_offset_points_at_it() {
        let mut buf = format!("{CALL}\n{DISPATCH}\n{NOTICE}");
        buf.pop(); // cut the closing brace: an open write, not a line yet
        let out = scan_buffer("s", buf.as_bytes(), None, (buf.len() + 1) as u64, None);
        let got = ids(&out);
        // the dispatch was noticed, so nothing of it crosses; the partial
        // tail is not a line and the resume sits at its start
        assert!(got.is_empty());
        assert_eq!(out.next_offset, 346);
    }

    #[test]
    fn a_shrunken_file_starts_over() {
        let big = format!("{CALL}\n{DISPATCH}\n{NOTICE}\n");
        let out = scan_buffer("s", big.as_bytes(), Some(10_000_000), big.len() as u64, None);
        let got = ids(&out);
        // full rescan: the dispatch is already noticed, so only the notice
        assert_eq!(got.len(), 1);
        assert_eq!(out.next_offset, big.len() as u64);
    }

    #[test]
    fn an_offset_at_the_total_says_nothing_new() {
        let buf = format!("{CALL}\n{DISPATCH}\n");
        let out = scan_buffer("s", buf.as_bytes(), Some(buf.len() as u64), buf.len() as u64, None);
        assert!(out.lines.is_empty());
        assert_eq!(out.next_offset, buf.len() as u64);
    }

    #[test]
    fn escaped_mentions_of_markers_in_written_text_do_not_cross() {
        // escaped quote-led keys never match; what a bare-tag line MEANS is
        // the parser's word, not this scan's
        let written = r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"call_w1"}]},"toolUseResult":{"content":"o fix lê a forma \"backgroundTaskId\":\" e segue"}}"#;
        let buf = format!("{written}\n");
        let out = scan_buffer("s", buf.as_bytes(), None, buf.len() as u64, None);
        assert!(out.lines.is_empty());
    }

    #[test]
    fn a_torn_multibyte_character_never_stops_the_read() {
        // a transcript grows continuously: a write cut mid-character leaves
        // an invalid byte in the file, and the read still crosses every line
        let mut buf = format!("{CALL}\n{DISPATCH}\n").into_bytes();
        let at = buf.len() - 10;
        buf[at] = 0xC3; // a lone lead byte, no continuation
        buf.insert(at + 1, b'\n');
        buf.extend_from_slice(format!("{NOTICE}\n").as_bytes());
        let out = scan_buffer("s", &buf, None, buf.len() as u64, None);
        let got = ids(&out);
        // the dispatch was noticed, so only the notice crosses; no error rose
        assert_eq!(got.len(), 1);
        assert!(got[0].contains("task-notification"));
    }
    // --- fix-typing-latency-0846-2026-12-23: the windowed incremental read ---

    fn filler_lines(n: usize) -> String {
        (0..n)
            .map(|i| {
                format!(
                    r#"{{"type":"assistant","message":{{"role":"assistant","content":"linha {i} grande o bastante para encher o transcript"}}}}"#
                )
            })
            .collect::<Vec<_>>()
            .join("\n")
            + "\n"
    }

    #[test]
    fn windowed_incremental_read_equals_the_whole_scan() {
        // call row LONG before the window, dispatch inside it, no notice:
        // both lines cross, positions and resume come out absolute and
        // identical to the whole-file scan
        // filler A pushes the call row past where the margin starts; filler
        // B (smaller than the margin) keeps the call row INSIDE the slice
        let filler_a = filler_lines(1_000);
        let filler_b = filler_lines(1_800);
        let whole = format!("{filler_a}{CALL}\n{filler_b}{DISPATCH}\n");
        let total = whole.len() as u64;
        let expected = scan_buffer("s", whole.as_bytes(), None, total, None);
        assert_eq!(expected.lines.len(), 2);

        let dispatch_at = whole.find(r#"{"type":"user""#).unwrap() as u64;
        assert!(dispatch_at > CALL_ROW_MARGIN + 1);
        let call_at = whole.find(r#"{"type":"assistant","message":{"content":[{"type":"tool_use""#).unwrap() as u64;
        let read_from = dispatch_at - CALL_ROW_MARGIN - 1;
        assert!(call_at >= read_from);
        let slice = &whole.as_bytes()[read_from as usize..];
        let rel = dispatch_at - read_from;
        let got = scan_from_slice("s", slice, read_from, rel, total, None).unwrap();
        assert_eq!(got.lines.len(), 2);
        assert_eq!(
            got.lines.iter().map(|l| l.pos).collect::<Vec<_>>(),
            expected.lines.iter().map(|l| l.pos).collect::<Vec<_>>()
        );
        assert_eq!(
            got.lines.iter().map(|l| &l.data).collect::<Vec<_>>(),
            expected.lines.iter().map(|l| &l.data).collect::<Vec<_>>()
        );
        assert_eq!(got.next_offset, expected.next_offset);
        assert_eq!(got.total, total);
    }

    #[test]
    fn a_call_row_farther_than_the_margin_sends_the_ask_whole() {
        // the task ran for hours: its call row sits megabytes back, beyond
        // the margin — the window says so, and the caller reads whole once
        let filler = filler_lines(20_000);
        let whole = format!("{CALL}\n{filler}{DISPATCH}\n");
        let total = whole.len() as u64;
        let dispatch_at = whole.find(r#"{"type":"user""#).unwrap() as u64;
        assert!(dispatch_at > CALL_ROW_MARGIN + 1);
        let read_from = dispatch_at - CALL_ROW_MARGIN - 1;
        let slice = &whole.as_bytes()[read_from as usize..];
        let rel = dispatch_at - read_from;
        assert!(scan_from_slice("s", slice, read_from, rel, total, None).is_none());
    }

    #[test]
    fn a_window_past_a_partial_line_starts_at_the_next_whole_line() {
        // the caller's offset rests INSIDE a line (the harness wrote half of
        // it): the fragment does not cross; the whole lines after it do
        let mut buf = b"AAAA\nBBBBBBBB\n".to_vec();
        let offset = 9u64; // inside the second line: buf[8] is 'B', not a newline
        assert_eq!(buf[(offset - 1) as usize], b'B');
        buf.extend_from_slice(NOTICE.as_bytes());
        buf.extend_from_slice(b"\n");
        let total = buf.len() as u64;
        let got = scan_from_slice("s", &buf, 0, offset, total, None).unwrap();
        let datas: Vec<&str> = got.lines.iter().map(|l| l.data.as_str()).collect();
        assert_eq!(datas.len(), 1);
        assert!(datas[0].contains("task-notification"));
        assert_eq!(got.next_offset, total);
    }

    #[test]
    fn a_slice_shorter_than_the_boundary_says_start_over() {
        let got = scan_from_slice("s", b"abc", 0, 10, 100, None);
        assert!(got.is_none());
    }

    #[test]
    fn an_empty_window_answers_empty_with_the_resume_where_it_was() {
        // slice only holds the boundary byte: nothing complete past it
        let got = scan_from_slice("s", b"\n", 0, 1, 1, None).unwrap();
        assert!(got.lines.is_empty());
        assert_eq!(got.next_offset, 1);
    }

}
