pub(crate) mod aba;
pub(crate) mod agent_detect;
pub(crate) mod claude_proc;
mod da_filter;
pub(crate) mod retomar;
mod session;
#[cfg(target_os = "linux")]
mod termios;
pub(crate) mod shell_init;

use std::collections::HashMap;
use std::io::Write;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::thread;

use portable_pty::PtySize;
use tauri::ipc::{Channel, Response};

use crate::modules::control::ControlState;
use crate::modules::workspace::{user_spawn_cwd_or_home, WorkspaceEnv, WorkspaceRegistry};
use session::Session;

pub struct PtyState {
    sessions: RwLock<HashMap<u32, Arc<Session>>>,
    // Which window opened each session. Sessions are process-global but every
    // window owns only its own: without this, a second window booting would
    // reap the first window's shells in pty_close_all.
    owners: RwLock<HashMap<u32, String>>,
    // Starts at 1 so freshly-handed-out ids are never 0, which the frontend
    // sometimes treats as "unset". Increments monotonically; never reused.
    next_id: AtomicU32,
}

impl Default for PtyState {
    fn default() -> Self {
        Self {
            sessions: RwLock::new(HashMap::new()),
            owners: RwLock::new(HashMap::new()),
            next_id: AtomicU32::new(1),
        }
    }
}

/// One pane's foreground job: the PTY process-group leader the claude search
/// walks, plus the aba session name when the pane runs inside tmux (then the
/// claude lives under the tmux server, not under this leader).
pub struct ForegroundJob {
    pub leader: u32,
    pub aba: Option<String>,
}

impl PtyState {
    pub(super) fn take(&self, id: u32) -> Option<Arc<Session>> {
        self.owners.write().unwrap().remove(&id);
        self.sessions.write().unwrap().remove(&id)
    }

    /// The job leader of every live session running a foreground job: the
    /// roots under which each pane's own Claude is searched, so one caller
    /// can know what every pane drives without asking them one by one.
    pub fn foreground_job_leaders(&self) -> Vec<u32> {
        self.foreground_jobs()
            .into_iter()
            .map(|job| job.leader)
            .collect()
    }

    /// The same jobs with their aba session names, so the caller can also
    /// search inside the tmux session the pane is attached to.
    pub fn foreground_jobs(&self) -> Vec<ForegroundJob> {
        #[cfg(target_os = "linux")]
        {
            let sessions = self.sessions.read().unwrap();
            sessions
                .values()
                .filter_map(|session| {
                    let shell_pid = session.shell_pid;
                    if shell_pid == 0 {
                        return None;
                    }
                    let leader = session.master.lock().unwrap().process_group_leader();
                    match leader {
                        Some(pid) if pid > 0 && pid as u32 != shell_pid => Some(ForegroundJob {
                            leader: pid as u32,
                            aba: session.aba.clone(),
                        }),
                        _ => None,
                    }
                })
                .collect()
        }
        #[cfg(not(target_os = "linux"))]
        {
            Vec::new()
        }
    }
}

/// Kill every session opened by `label`, detaching each drop onto its own
/// thread (see pty_close for why). Returns how many were reaped.
pub fn close_window_sessions(state: &PtyState, label: &str) -> usize {
    let ids: Vec<u32> = {
        let owners = state.owners.read().unwrap();
        owners
            .iter()
            .filter(|(_, owner)| owner.as_str() == label)
            .map(|(id, _)| *id)
            .collect()
    };
    let mut drained: Vec<(u32, Arc<Session>)> = Vec::with_capacity(ids.len());
    {
        let mut owners = state.owners.write().unwrap();
        let mut sessions = state.sessions.write().unwrap();
        for id in ids {
            owners.remove(&id);
            if let Some(session) = sessions.remove(&id) {
                drained.push((id, session));
            }
        }
    }
    let count = drained.len();
    for (id, s) in drained {
        if let Err(e) = s.killer.lock().unwrap().kill() {
            log::debug!("close_window_sessions: kill id={id} returned {e}");
        }
        thread::Builder::new()
            .name(format!("micah-pty-drop-{id}"))
            .spawn(move || session::drop_session(s))
            .expect("spawn pty drop thread");
    }
    count
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn pty_open(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, PtyState>,
    control: tauri::State<'_, ControlState>,
    registry: tauri::State<'_, WorkspaceRegistry>,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    workspace: Option<WorkspaceEnv>,
    blocks: Option<bool>,
    shell: Option<String>,
    pane_id: Option<u32>,
    aba: Option<String>,
    on_data: Channel<Response>,
    on_exit: Channel<i32>,
) -> Result<u32, String> {
    let workspace = WorkspaceEnv::from_option(workspace);
    let blocks = blocks.unwrap_or(false);
    let cwd = user_spawn_cwd_or_home(&registry, cwd.as_deref(), &workspace);
    // The aba key crosses IPC from micah-spaces.json: only a validated uuid
    // becomes a tmux session name (aba.rs drops the rest to the plain shell).
    let aba = match (aba, workspace.is_wsl(), blocks) {
        (Some(key), false, false) if aba::valid_key(&key) => Some(key),
        _ => None,
    };
    // A Windows helper cannot execute inside WSL without explicit path and
    // network translation. Do not inject credentials for a broken command.
    let owner = window.label().to_string();
    let control_env = if workspace.is_wsl() {
        None
    } else {
        pane_id.and_then(|pane_id| control.shell_env(pane_id))
    };
    // Route control-protocol requests from this shell back to the window that
    // owns the pane instead of always to "main".
    if let Some(pane_id) = pane_id {
        control.bind_pane(pane_id, &owner);
    }
    let id = state.next_id.fetch_add(1, Ordering::Relaxed);
    let session = tauri::async_runtime::spawn_blocking(move || {
        session::spawn(
            id,
            app,
            cols,
            rows,
            cwd,
            workspace,
            blocks,
            shell,
            control_env,
            aba,
            on_data,
            on_exit,
        )
        .map(|(s, _)| s)
    })
    .await
    .map_err(|e| {
        log::error!("pty_open join failed: {e}");
        e.to_string()
    })?
    .map_err(|e| {
        log::error!("pty_open failed: {e}");
        e
    })?;
    state.owners.write().unwrap().insert(id, owner);
    state.sessions.write().unwrap().insert(id, session);
    // The shell can exit before this insert (instant failure, `exit` in an rc
    // file); the waiter's reap then ran with the id absent. Re-check and reap
    // so the pseudoconsole isn't stranded.
    let exited = state
        .sessions
        .read()
        .unwrap()
        .get(&id)
        .map(|s| s.exited.load(Ordering::Acquire))
        .unwrap_or(false);
    if exited {
        if let Some(s) = state.take(id) {
            thread::Builder::new()
                .name(format!("micah-pty-drop-{id}"))
                .spawn(move || session::drop_session(s))
                .expect("spawn pty drop thread");
        }
    }
    log::info!("pty opened id={id} cols={cols} rows={rows}");
    Ok(id)
}

/// Is each leaf's aba session alive, and is a Claude running in it? The
/// restore gate: a session alive WITH a live Claude must never receive the
/// typed `claude --resume` replay (that would inject a prompt into a
/// running session); a session alive WITHOUT Claude means the pane is at a
/// shell prompt and the replay is the right thing; no session (reboot, tmux
/// gone) falls back to the plain-shell replay. Non-unix: everything false.
///
/// `claude_session` and `cwd` also compensate what cannot cross the tmux
/// boundary (measured on tmux 3.6: OSC 7/133/777 are all consumed by the
/// server): the session id comes from the command line or from the pick's
/// own written-since-start doctrine, the cwd from tmux's pane tracking.
#[derive(serde::Serialize)]
pub struct AbaStatus {
    pub session: bool,
    pub claude: bool,
    /// Session id the live Claude drives: the one the harness's registry
    /// names for it, else the one its command line names, else claimed from
    /// the transcripts it has written since it started.
    pub claude_session: Option<String>,
    /// Whether `claude_session` is the word of the process itself (its
    /// registry, else its command line). An id claimed from the transcripts
    /// it wrote is the folder's guess: proof of nothing, it binds nothing.
    pub claude_session_sure: bool,
    /// tmux's own pane cwd tracking (the OSC 7 that never crosses tmux).
    pub cwd: Option<String>,
}

#[tauri::command]
pub async fn pty_aba_status(keys: Vec<String>) -> Vec<AbaStatus> {
    let keys: Vec<String> = keys
        .into_iter()
        .filter(|k| aba::valid_key(k))
        .take(64)
        .collect();
    if keys.is_empty() {
        return Vec::new();
    }
    tauri::async_runtime::spawn_blocking(move || {
        // One `/proc` walk for every tab, warm or cold: this is asked for
        // them all, and it is where each bank's launcher is learned.
        let claudes: HashMap<String, claude_proc::ClaudeProcess> =
            claude_proc::claudes_in_abas(&keys).into_iter().collect();
        retomar::remember_launchers(
            &claudes
                .iter()
                .map(|(k, c)| (k.clone(), c.clone()))
                .collect::<Vec<_>>(),
        );
        keys.iter()
            .map(|key| {
                let session = aba::session_exists(key) && aba::enabled();
                let claude = if session { claudes.get(key).cloned() } else { None };
                // The harness's registry first, the command line when it says
                // nothing: the same order as every reader of a live claude.
                let claude_session = claude
                    .as_ref()
                    .and_then(|c| c.drives().map(str::to_string))
                    .or_else(|| claimed_for(&claude));
                aba_status_of(
                    session,
                    &claude,
                    claude_session,
                    if session { aba::pane_path(key) } else { None },
                )
            })
            .collect()
    })
    .await
    .unwrap_or_default()
}

/// The status of one aba key, from what the `/proc` walk found. Pure: the
/// claim (`claimed_for`) is computed by the caller and handed in.
fn aba_status_of(
    session: bool,
    claude: &Option<claude_proc::ClaudeProcess>,
    claude_session: Option<String>,
    cwd: Option<String>,
) -> AbaStatus {
    AbaStatus {
        session,
        claude_session,
        claude_session_sure: claude
            .as_ref()
            .and_then(|c| c.drives())
            .is_some(),
        claude: claude.is_some(),
        cwd,
    }
}

/// The transcript claim for a claude that names no session (neither its
/// registry nor its command line does), in the pane's own cwd: the same
/// doctrine the cross-pane pick guard uses.
fn claimed_for(claude: &Option<claude_proc::ClaudeProcess>) -> Option<String> {
    let process = claude.as_ref()?;
    let home = dirs::home_dir()?;
    let cwd = claude_proc::process_cwd(process.pid);
    let live = claude_proc::LiveClaude {
        process: process.clone(),
        cwd,
    };
    let claimed = crate::modules::fs::claude_session::claimed_sessions(&home, &[live]);
    claimed.into_iter().next()
}

/// Marker error: the aba commands are infallible (every failure mode is
/// state, returned as `None`), but `tauri::command` demands a `Result`
/// while a `State<'_>` argument borrows.
#[derive(Debug, serde::Serialize)]
pub struct AbaError;

/// Scroll geometry of one aba pane for the renderer's scrollbar. `None` is
/// the benign "no answer this frame" (session closed, server gone, pane
/// dead): state, not a fault — the renderer keeps the last thumb (O1).
#[tauri::command]
pub async fn aba_scroll_state(
    state: tauri::State<'_, PtyState>,
    key: String,
) -> Result<Option<aba::AbaPaneState>, AbaError> {
    if !aba::enabled() {
        return Ok(None);
    }
    let st = tauri::async_runtime::spawn_blocking({
        let key = key.clone();
        move || aba::aba_pane_state(&key)
    })
    .await
    .unwrap_or(None);
    if let Some(ref st) = st {
        sync_scrolled_flag(&state, &key, st);
    }
    Ok(st)
}

/// Set/clear the copy-mode gate of every PTY bound to `key`, from a fresh
/// pane state. Scrolled means the keystroke gate must cancel copy-mode
/// before the next write reaches the pane (O7).
fn sync_scrolled_flag(state: &tauri::State<'_, PtyState>, key: &str, st: &aba::AbaPaneState) {
    let scrolled = st.pane_in_mode && st.scroll_position > 0;
    let sessions = state.sessions.read().unwrap();
    for session in sessions.values() {
        if session.aba.as_deref() == Some(key) {
            session
                .scrolled
                .store(scrolled, std::sync::atomic::Ordering::Release);
        }
    }
}

/// Wheel/drag scroll of one aba pane: `direcao` is "up" (into the history;
/// the first call enters tmux copy-mode) or "down" (toward the live view; at
/// position 0 it leaves copy-mode so view and keyboard are back). Returns
/// the fresh state, or `None` when tmux cannot answer (benign, O1).
#[tauri::command]
pub async fn aba_scroll(
    state: tauri::State<'_, PtyState>,
    key: String,
    linhas: u32,
    direcao: String,
) -> Result<Option<aba::AbaPaneState>, AbaError> {
    let down = match direcao.as_str() {
        "up" => false,
        "down" => true,
        _ => return Ok(None), // dirty direction is state too, never a fault
    };
    if !aba::enabled() {
        return Ok(None);
    }
    let st = tauri::async_runtime::spawn_blocking({
        let key = key.clone();
        move || aba::aba_scroll(&key, linhas, down).ok()
    })
    .await
    .unwrap_or(None);
    if let Some(ref st) = st {
        sync_scrolled_flag(&state, &key, st);
    }
    Ok(st)
}

// Input is the latency-critical path: raw body + id header skips JSON
// serialization of every keystroke on both sides of the IPC boundary.
//
// The aba gate (O7): when the pane's tmux view is scrolled (copy-mode), a
// keystroke typed into the client would be EATEN by copy-mode — the cancel
// is a tmux CLI call while the keystroke travels the client's stdin, so the
// two arrive in whatever order the threads give them. The gate closes that
// race: under the flag, THIS thread cancels first and only then writes.
// Everything the user delivers — typing, paste, IME commit, injected text —
// funnels through `pty_write`, so the gate covers all of them, per session.
fn gated_write(
    scrolled: &std::sync::atomic::AtomicBool,
    session_key: Option<&str>,
    writer: &Mutex<Box<dyn Write + Send>>,
    bytes: &[u8],
    cancel: &dyn Fn(&str) -> bool,
) -> std::io::Result<()> {
    if scrolled.load(std::sync::atomic::Ordering::Acquire) {
        // Best effort: if the cancel cannot run (no tmux, dead server), there
        // is no live copy-mode left to eat the bytes — clear the gate and
        // write; the state poll re-syncs the flag at 250 ms. A flag without
        // a session key is stale by the same token: nothing to cancel.
        if let Some(key) = session_key {
            let _ = cancel(key);
        }
        scrolled.store(false, std::sync::atomic::Ordering::Release);
    }
    writer.lock().unwrap().write_all(bytes)
}

#[tauri::command]
pub fn pty_write(
    state: tauri::State<PtyState>,
    request: tauri::ipc::Request,
) -> Result<(), String> {
    let id: u32 = request
        .headers()
        .get("x-pty-id")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| "pty_write: missing x-pty-id header".to_string())?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("pty_write: expected raw body".to_string());
    };
    let session = state
        .sessions
        .read()
        .unwrap()
        .get(&id)
        .cloned()
        .ok_or_else(|| {
            log::warn!("pty_write: unknown id={id}");
            "no session".to_string()
        })?;
    // Bind to a local so the MutexGuard temporary drops before `session` —
    // see rustc note on tail-expression temporary drop order.
    let result =
        gated_write(&session.scrolled, session.aba.as_deref(), &session.writer, bytes, &|key| {
            aba::cancel_copy_mode(key)
        })
        .map_err(|e| {
            // EPIPE is expected if the child already exited.
            log::debug!("pty_write id={id} failed: {e}");
            e.to_string()
        });
    result
}

#[tauri::command]
pub fn pty_resize(
    state: tauri::State<PtyState>,
    id: u32,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let session = state
        .sessions
        .read()
        .unwrap()
        .get(&id)
        .cloned()
        .ok_or_else(|| {
            log::warn!("pty_resize: unknown id={id}");
            "no session".to_string()
        })?;
    let result = session
        .master
        .lock()
        .unwrap()
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| {
            log::warn!("pty_resize id={id} failed: {e}");
            e.to_string()
        });
    result
}

#[tauri::command]
pub fn pty_close(state: tauri::State<PtyState>, id: u32) -> Result<(), String> {
    state.owners.write().unwrap().remove(&id);
    let session = state.sessions.write().unwrap().remove(&id);
    if let Some(s) = session {
        if let Err(e) = s.killer.lock().unwrap().kill() {
            // Non-fatal: the child may already have exited on its own (e.g. the
            // user ran `exit`). Log so this isn't invisible during debugging.
            log::debug!("pty_close: kill id={id} returned {e}");
        }
        log::info!("pty closed id={id}");
        // Detached: on Windows `ClosePseudoConsole` can block until conhost
        // drains, which would freeze this Tauri worker thread and stall IPC.
        thread::Builder::new()
            .name(format!("micah-pty-drop-{id}"))
            .spawn(move || {
                let t0 = std::time::Instant::now();
                session::drop_session(s);
                log::info!(
                    "pty session id={id} dropped in {}ms",
                    t0.elapsed().as_millis()
                );
            })
            .expect("spawn pty drop thread");
    } else {
        log::debug!("pty_close: unknown id={id}");
    }
    Ok(())
}

#[tauri::command]
pub fn pty_has_foreground_process(state: tauri::State<PtyState>, id: u32) -> Result<bool, String> {
    let sessions = state.sessions.read().unwrap();
    let session = sessions.get(&id).ok_or_else(|| {
        log::warn!("pty_has_foreground_process: unknown session id={id}");
        "no session".to_string()
    })?;
    let shell_pid = session.shell_pid;
    if shell_pid == 0 {
        return Ok(false);
    }
    Ok(shell_has_children(shell_pid))
}

// Foreground-only check for the renderer hibernation path: true while a job
// owns the tty (tcgetpgrp != shell pgid). Stricter and cheaper than
// pty_has_foreground_process, which counts background children too.
#[tauri::command]
pub fn pty_has_foreground_job(state: tauri::State<PtyState>, id: u32) -> Result<bool, String> {
    let sessions = state.sessions.read().unwrap();
    let session = sessions.get(&id).ok_or_else(|| {
        log::warn!("pty_has_foreground_job: unknown session id={id}");
        "no session".to_string()
    })?;
    let shell_pid = session.shell_pid;
    if shell_pid == 0 {
        return Ok(false);
    }
    #[cfg(unix)]
    {
        let leader = session.master.lock().unwrap().process_group_leader();
        Ok(matches!(leader, Some(pid) if pid > 0 && pid as u32 != shell_pid))
    }
    #[cfg(windows)]
    {
        Ok(shell_has_children(shell_pid))
    }
}

/// The Claude Code CLI in the foreground of a pane: the session it names on
/// its command line, its config dir and when it started. None when the pane
/// runs no Claude: no foreground job, the job is the shell itself, or
/// nothing in the job is the CLI.
#[tauri::command]
pub fn pty_claude_process(
    state: tauri::State<PtyState>,
    id: u32,
) -> Result<Option<claude_proc::ClaudeProcess>, String> {
    let session = state
        .sessions
        .read()
        .unwrap()
        .get(&id)
        .cloned()
        .ok_or_else(|| {
            log::warn!("pty_claude_process: unknown session id={id}");
            "no session".to_string()
        })?;
    #[cfg(target_os = "linux")]
    {
        let shell_pid = session.shell_pid;
        let leader = session.master.lock().unwrap().process_group_leader();
        let under = match leader {
            Some(pid) if pid > 0 && pid as u32 != shell_pid => {
                claude_proc::claude_under(pid as u32)
            }
            _ => None,
        };
        // A pane inside tmux has the client under this PTY; its Claude lives
        // under the tmux server, so the aba session is the real root.
        if under.is_none() {
            if let Some(key) = &session.aba {
                return Ok(claude_proc::claude_in_aba(key));
            }
        }
        Ok(under)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = session;
        Ok(None)
    }
}

// pgrep -P exits 0 when shell_pid has at least one child, 1 when none.
#[cfg(unix)]
fn shell_has_children(shell_pid: u32) -> bool {
    std::process::Command::new("pgrep")
        .args(["-P", &shell_pid.to_string()])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[cfg(windows)]
fn shell_has_children(shell_pid: u32) -> bool {
    use std::mem::{size_of, zeroed};
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32First, Process32Next, PROCESSENTRY32,
        TH32CS_SNAPPROCESS,
    };
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return false;
        }
        let mut entry: PROCESSENTRY32 = zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32>() as u32;
        let mut found = false;
        if Process32First(snapshot, &mut entry) != 0 {
            loop {
                if entry.th32ParentProcessID == shell_pid {
                    found = true;
                    break;
                }
                if Process32Next(snapshot, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snapshot);
        found
    }
}

// A fresh webview load orphans the previous frontend's sessions in this still
// running process; reap them on boot before any new tab spawns. Scoped to the
// calling window so booting a second window leaves the first one's shells.
#[tauri::command]
pub fn pty_close_all(window: tauri::Window, state: tauri::State<PtyState>) -> Result<usize, String> {
    let label = window.label();
    let count = close_window_sessions(&state, label);
    if count > 0 {
        log::info!("pty_close_all: reaped {count} orphaned session(s) of window {label}");
    }
    Ok(count)
}

#[tauri::command]
pub fn pty_shell_name() -> String {
    shell_init::detect_shell_name()
}

#[tauri::command]
pub fn pty_list_shells() -> Vec<shell_init::ShellInfo> {
    shell_init::list_shells()
}

#[cfg(all(test, unix))]
mod gate_tests {
    use super::*;
    use std::sync::atomic::AtomicBool;
    use std::sync::{Arc, Mutex};

    /// Writer de prova: cada write vira "write:<texto>" no log compartilhado,
    /// na MESMA ordem em que os bytes chegariam ao pty.
    struct OrderVec {
        log: Arc<Mutex<Vec<String>>>,
    }
    impl Write for OrderVec {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.log
                .lock()
                .unwrap()
                .push(format!("write:{}", String::from_utf8_lossy(buf)));
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    /// O que o gate recebe (o writer do pty) e o que ele deixou passar.
    type ProofWriter = Arc<Mutex<Box<dyn Write + Send>>>;
    type ProofLog = Arc<Mutex<Vec<String>>>;

    fn gate_setup(scrolled: bool) -> (AtomicBool, ProofWriter, ProofLog) {
        let log = Arc::new(Mutex::new(Vec::new()));
        let writer: Arc<Mutex<Box<dyn Write + Send>>> = Arc::new(Mutex::new(
            Box::new(OrderVec { log: log.clone() }) as Box<dyn Write + Send>,
        ));
        (AtomicBool::new(scrolled), writer, log)
    }

    #[test]
    fn gate_cancels_before_the_first_byte_when_scrolled() {
        let (flag, writer, log) = gate_setup(true);
        let cancels = Arc::new(Mutex::new(0));
        let c2 = cancels.clone();
        let log_c = log.clone();
        let cancel = move |key: &str| -> bool {
            assert_eq!(key, "aba-k");
            log_c.lock().unwrap().push(format!("cancel:{key}"));
            *c2.lock().unwrap() += 1;
            true
        };
        gated_write(&flag, Some("aba-k"), &writer, b"o", &cancel).unwrap();
        gated_write(&flag, Some("aba-k"), &writer, b"i", &cancel).unwrap();
        assert_eq!(
            *log.lock().unwrap(),
            vec!["cancel:aba-k", "write:o", "write:i"],
            "o cancel tem que vir antes do 1º byte e não se repete sem flag"
        );
        assert_eq!(*cancels.lock().unwrap(), 1, "uma tecla com flag = um cancel");
        assert!(!flag.load(std::sync::atomic::Ordering::Acquire));
    }

    #[test]
    fn gate_is_a_passthrough_when_not_scrolled() {
        let (flag, writer, log) = gate_setup(false);
        let cancel = |_: &str| -> bool { panic!("nenhum cancel sem flag de vista rolada") };
        gated_write(&flag, Some("aba-k"), &writer, b"normal", &cancel).unwrap();
        assert_eq!(*log.lock().unwrap(), vec!["write:normal"]);
        assert!(!flag.load(std::sync::atomic::Ordering::Acquire));
    }

    #[test]
    fn gate_clears_a_stale_flag_without_a_session_key() {
        let (flag, writer, log) = gate_setup(true);
        let cancel = |_: &str| -> bool { panic!("sem chave nao ha cancel") };
        gated_write(&flag, None, &writer, b"x", &cancel).unwrap();
        assert_eq!(*log.lock().unwrap(), vec!["write:x"]);
        assert!(!flag.load(std::sync::atomic::Ordering::Acquire));
    }

    #[test]
    fn gate_writes_even_when_the_cancel_reports_failure() {
        // Servidor tmux morto no meio: o cancel não rodou, mas não há mais
        // copy-mode vivo para comer a tecla — escrever é o correto.
        let (flag, writer, log) = gate_setup(true);
        let cancel = |key: &str| -> bool {
            log.lock().unwrap().push(format!("cancel-falhou:{key}"));
            false
        };
        gated_write(&flag, Some("aba-k"), &writer, b"tecla", &cancel).unwrap();
        assert_eq!(*log.lock().unwrap(), vec!["cancel-falhou:aba-k", "write:tecla"]);
        assert!(!flag.load(std::sync::atomic::Ordering::Acquire));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The mounted status says `sure` only when the id is the word of the
    /// process itself (its registry, else its command line); an id claimed
    /// from the transcripts a claude wrote is a guess and binds nothing.
    #[test]
    fn the_session_id_is_sure_only_when_the_process_answers_what_it_drives() {
        let id = "0a1b2c3d-1a2b-4c3d-8e4f-001122334455".to_string();
        let registry = Some(claude_proc::ClaudeProcess {
            pid: 11,
            session: None,
            driving: Some(id.clone()),
            config_dir: None,
            started_ms: 0,
        });
        let status = aba_status_of(true, &registry, Some(id.clone()), None);
        assert!(status.claude_session_sure);
        assert_eq!(status.claude_session.as_deref(), Some(id.as_str()));
        let command_line = Some(claude_proc::ClaudeProcess {
            pid: 11,
            session: Some(id.clone()),
            driving: None,
            config_dir: None,
            started_ms: 0,
        });
        assert!(aba_status_of(true, &command_line, Some(id.clone()), None).claude_session_sure);
        let claimed = Some(claude_proc::ClaudeProcess {
            pid: 11,
            session: None,
            driving: None,
            config_dir: None,
            started_ms: 0,
        });
        let status = aba_status_of(true, &claimed, Some(id.clone()), None);
        assert!(!status.claude_session_sure);
        // No claude at all: nothing is sure, whatever the id field says.
        assert!(!aba_status_of(true, &None, Some(id), None).claude_session_sure);
    }
}
