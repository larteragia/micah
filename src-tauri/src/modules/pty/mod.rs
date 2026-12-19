pub(crate) mod aba;
pub(crate) mod agent_detect;
pub(crate) mod claude_proc;
mod da_filter;
mod session;
#[cfg(target_os = "linux")]
mod termios;
pub(crate) mod shell_init;

use std::collections::HashMap;
use std::io::Write;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, RwLock};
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
    /// Session id the live Claude drives: named on its command line, else
    /// claimed from the transcripts it has written since it started.
    pub claude_session: Option<String>,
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
        keys.into_iter()
            .map(|key| {
                let session = aba::session_exists(&key) && aba::enabled();
                let claude = if session {
                    claude_proc::claude_in_aba(&key)
                } else {
                    None
                };
                let claude_session = claude
                    .as_ref()
                    .and_then(|c| c.session.clone())
                    .or_else(|| claimed_for(&claude));
                AbaStatus {
                    session,
                    claude_session,
                    claude: claude.is_some(),
                    cwd: if session { aba::pane_path(&key) } else { None },
                }
            })
            .collect()
    })
    .await
    .unwrap_or_default()
}

/// The transcript claim for a claude whose command line names nothing, in
/// the pane's own cwd — the same doctrine the cross-pane pick guard uses.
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

// Input is the latency-critical path: raw body + id header skips JSON
// serialization of every keystroke on both sides of the IPC boundary.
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
    let result = session
        .writer
        .lock()
        .unwrap()
        .write_all(bytes)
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
