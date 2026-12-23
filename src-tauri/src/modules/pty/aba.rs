//! App-tab sessions as detached tmux sessions (socket `micah-aba`).
//!
//! A tab's PTY runs the tmux CLIENT (`new-session -A` reattaches or creates);
//! the integrated shell of the pane is the session's command. Closing the app
//! kills only the client — SIGHUP detaches it cleanly and the session (and
//! whatever it runs) keeps going; the next boot reattaches without a single
//! human keystroke. Names are `aba-<key>` with the key persisted per leaf in
//! micah-spaces.json, so a restored tab finds ITS session, not a sibling with
//! the same cwd (the usuario keeps several tabs on one directory).
//!
//! The socket is dedicated (`micah-aba`) so the CLI wrapper's per-directory
//! sessions (socket `micah`) and the orvoton mirror never collide with tabs.
//!
//! Fallbacks keep the pre-tmux behaviour byte for byte: non-unix, no tmux
//! binary, `MICAH_NO_TMUX=1`, WSL workspace, invalid key, or a config that
//! cannot be written.
//!
//! The server itself lives under the user's systemd manager, never inside
//! the app: `ensure_service` reads the server's cgroup back instead of
//! trusting a unit's state, moves a server born elsewhere out of harm's way,
//! and only calls the server "guaranteed" after reading where it lives.

use std::path::{Path, PathBuf};
use std::process::Command;

use super::agent_detect::is_uuid;

/// Dedicated tmux server for app tabs: never the CLI wrapper's `micah`
/// socket, never the user's default server.
pub const SOCKET: &str = "micah-aba";
pub const KEY_PREFIX: &str = "aba-";
const CONFIG: &str = include_str!("scripts/abas.conf");

/// Leaf keys come from micah-spaces.json (untrusted disk) and cross the IPC
/// boundary: only a uuid reaches a tmux argument.
pub fn valid_key(key: &str) -> bool {
    key.len() == 36 && is_uuid(key)
}

pub fn session_name(key: &str) -> String {
    format!("{KEY_PREFIX}{key}")
}

fn tmux_path() -> Option<&'static str> {
    // The app may be launched from a GUI with a thin PATH; tmux lives in the
    // system dirs on every machine the app targets, so the list stays short.
    // OnceLock keeps one allocation and one probe for the process lifetime.
    static FOUND: std::sync::OnceLock<Option<&'static str>> = std::sync::OnceLock::new();
    *FOUND.get_or_init(|| {
        for dir in ["/usr/bin", "/bin", "/usr/local/bin", "/opt/homebrew/bin"] {
            let p = format!("{dir}/tmux");
            if std::path::Path::new(&p).is_file() {
                return Some(Box::leak(p.into_boxed_str()));
            }
        }
        None
    })
}

/// The tmux layer only turns on where it can actually deliver the guarantee:
/// a unix host with a tmux binary and no escape hatch.
pub fn enabled() -> bool {
    #[cfg(unix)]
    {
        std::env::var_os("MICAH_NO_TMUX").is_none() && tmux_path().is_some()
    }
    #[cfg(not(unix))]
    {
        false
    }
}

pub(super) fn tmux(args: &[&str]) -> std::io::Result<std::process::Output> {
    tmux_socket(SOCKET, args)
}

/// `tmux` on an explicit socket. Production always passes the aba socket;
/// the scroll integration test passes its own throwaway socket
/// (`aba-scroll-test`) so a test can never create a session on the user's
/// real server.
fn tmux_socket(socket: &str, args: &[&str]) -> std::io::Result<std::process::Output> {
    let Some(bin) = tmux_path() else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "tmux binary not found",
        ));
    };
    let mut cmd = Command::new(bin);
    cmd.arg("-L").arg(socket);
    cmd.args(args);
    // The tmux client must never inherit this process's stdio handles in a
    // way that leaks child pipes; capture everything.
    cmd.stdin(std::process::Stdio::null());
    cmd.output()
}

fn ok(out: std::io::Result<std::process::Output>) -> bool {
    matches!(out, Ok(o) if o.status.success())
}

/// True when the leaf's session is alive on the aba socket.
pub fn session_exists(key: &str) -> bool {
    ok(tmux(&["has-session", "-t", &format!("={}", session_name(key))]))
}

/// The shell PID of the first live pane of the leaf's session: the root the
/// claude search walks instead of the app's PTY tree (the claude is a child
/// of the tmux server, not of the detached client).
pub fn pane_pid(key: &str) -> Option<u32> {
    let out = tmux(&[
        "list-panes",
        "-t",
        &format!("={}", session_name(key)),
        "-F",
        "#{pane_pid}\t#{pane_dead}",
    ])
    .ok()?;
    String::from_utf8_lossy(&out.stdout).lines().find_map(|l| {
        let (pid, dead) = l.split_once('\t')?;
        if dead.trim() != "0" {
            return None;
        }
        pid.trim().parse::<u32>().ok()
    })
}

/// The pane's current path, as tmux itself tracks it (it consumes the shell's
/// OSC 7 — which never crosses tmux — and keeps the answer on its side).
/// This is how a tmux-backed tab keeps its cwd fresh without the OSC.
pub fn pane_path(key: &str) -> Option<String> {
    let out = tmux(&[
        "list-panes",
        "-t",
        &format!("={}", session_name(key)),
        "-F",
        "#{pane_dead}\t#{pane_current_path}",
    ])
    .ok()?;
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .find_map(|l| {
            let (dead, path) = l.split_once('\t')?;
            if dead.trim() != "0" || path.is_empty() {
                return None;
            }
            Some(path.trim().to_string())
        })
        .filter(|p| std::path::Path::new(p).is_dir())
}

/// Live scroll geometry of the leaf's first pane, read in ONE `display -p`
/// (~2 ms measured, P1 T3): the renderer needs all five fields at once to
/// draw a proportional thumb, and racing them across five calls would paint
/// a thumb that never existed. `|` separators, not spaces, because
/// `#{scroll_position}` comes back EMPTY outside copy-mode and an empty
/// field must stay locatable.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct AbaPaneState {
    /// False = normal buffer: the pane HAS scrollback and the app may drive
    /// it (the whole point of this state). True = alternate buffer (fullscreen
    /// claude): the history lives inside the TUI, nothing to scroll here.
    pub alternate_on: bool,
    pub history_size: u32,
    /// Lines the view is scrolled up from the live edge; 0 = live view.
    /// tmux reports it EMPTY outside copy-mode — parsed as 0 (O8), never as
    /// an error.
    pub scroll_position: u32,
    pub pane_height: u32,
    pub pane_in_mode: bool,
    /// The pane's TUI has mouse reporting ON (claude/GLM fullscreen, E4 mode
    /// b: the wheel belongs to the program and the app keeps a virtual thumb).
    /// False fullscreen panes (less, vim) are mode c: the PageUp path of
    /// altScrollbar.ts stays. Read in the SAME `display -p` — one round trip.
    pub mouse_any: bool,
}

const PANE_STATE_FORMAT: &str = "#{alternate_on}|#{history_size}|#{scroll_position}|#{pane_height}|#{pane_in_mode}|#{mouse_any_flag}";

/// One `display -p` line ("0|2933||69|0|1") into a state. Empty numeric fields
/// are 0 (O8); a line that is not six fields is no answer at all.
fn parse_pane_state(line: &str) -> Option<AbaPaneState> {
    let f: Vec<&str> = line.trim_end().split('|').collect();
    if f.len() != 6 {
        return None;
    }
    let n = |s: &str| s.trim().parse::<u32>().unwrap_or(0);
    Some(AbaPaneState {
        alternate_on: n(f[0]) == 1,
        history_size: n(f[1]),
        scroll_position: n(f[2]),
        pane_height: n(f[3]),
        pane_in_mode: n(f[4]) == 1,
        mouse_any: n(f[5]) == 1,
    })
}

/// What tmux should be asked to do, decided from the state alone — a pure
/// plan so every branch is unit-testable without a tmux server.
#[derive(Debug, Clone, PartialEq)]
enum ScrollPlan {
    /// At the live edge (no copy-mode) and the request is "down": nothing.
    Live,
    /// Not in copy-mode and the request is "up": enter copy-mode (`-e`, so
    /// tmux leaves it by itself when the bottom is reached) then scroll.
    EnterAndScroll,
    /// In copy-mode: scroll within it.
    Scroll,
    /// In copy-mode at position 0 (the live edge) and the request is "down":
    /// leave copy-mode instead of scrolling — view AND keyboard go back to
    /// the live pane (P1 T3: cancel → the next typed line arrives intact).
    Cancel,
}

fn scroll_plan(state: &AbaPaneState, down: bool) -> ScrollPlan {
    if !state.pane_in_mode {
        if down {
            ScrollPlan::Live
        } else {
            ScrollPlan::EnterAndScroll
        }
    } else if down && state.scroll_position == 0 {
        ScrollPlan::Cancel
    } else {
        ScrollPlan::Scroll
    }
}

/// Benign marker the IPC layer returns when tmux cannot answer (server gone
/// mid-call, session closed, pane dead): the renderer treats it as "no
/// scrollbar data this frame", never as a crash (O1 — errors are state).
pub const SCROLL_UNAVAILABLE: &str = "unavailable";

/// Pane-level target for display/copy-mode/send-keys: `=name:0.0`. The `=`
/// pins the session name exactly (no prefix match against a sibling uuid)
/// and the `:0.0` pane part is REQUIRED on this tmux (3.6, measured
/// 19/12): a bare `=name` leaves every pane variable EMPTY in `display -p`
/// and send-keys answers "can't find pane". Aba sessions are single-window
/// single-pane by construction (`new-session` in `client_command`).
fn pane_target(key: &str) -> String {
    format!("={}:0.0", session_name(key))
}

/// [`aba_pane_state`] against an explicit socket — the test seam.
fn aba_pane_state_on(socket: &str, key: &str) -> Option<AbaPaneState> {
    if !valid_key(key) {
        return None;
    }
    let target = pane_target(key);
    let out = tmux_socket(socket, &["display", "-p", "-t", &target, PANE_STATE_FORMAT]).ok()?;
    let line = String::from_utf8_lossy(&out.stdout).lines().next()?.to_string();
    parse_pane_state(&line)
}

/// Live scroll state of the leaf's first pane. `None` when tmux cannot
/// answer (no session, dead pane, no server) — benign state, never a fault.
pub fn aba_pane_state(key: &str) -> Option<AbaPaneState> {
    aba_pane_state_on(SOCKET, key)
}

fn run_scroll(socket: &str, key: &str, linhas: u32, down: bool) -> Result<AbaPaneState, String> {
    let target = pane_target(key);
    let dir = if down { "scroll-down" } else { "scroll-up" };
    // One IPC wheel burst must never become one tmux argv of millions of
    // lines; 10k covers every sane pane and the rest is clamped at the edge.
    let n = linhas.clamp(1, 10_000).to_string();
    if !ok(tmux_socket(socket, &["send-keys", "-t", &target, "-X", "-N", &n, dir])) {
        return Err(SCROLL_UNAVAILABLE.to_string());
    }
    aba_pane_state_on(socket, key).ok_or_else(|| SCROLL_UNAVAILABLE.to_string())
}

/// [`aba_scroll`] against an explicit socket — the test seam.
fn aba_scroll_on(socket: &str, key: &str, linhas: u32, down: bool) -> Result<AbaPaneState, String> {
    if !valid_key(key) {
        return Err(SCROLL_UNAVAILABLE.to_string());
    }
    let before =
        aba_pane_state_on(socket, key).ok_or_else(|| SCROLL_UNAVAILABLE.to_string())?;
    match scroll_plan(&before, down) {
        ScrollPlan::Live => Ok(before),
        ScrollPlan::Cancel => {
            // Best effort: a "not in a mode" race just means the pane already
            // left copy-mode — answer with the fresh state either way (O1).
            let _ = tmux_socket(socket, &["send-keys", "-t", &pane_target(key), "-X", "cancel"]);
            aba_pane_state_on(socket, key).ok_or_else(|| SCROLL_UNAVAILABLE.to_string())
        }
        ScrollPlan::EnterAndScroll => {
            if !ok(tmux_socket(socket, &["copy-mode", "-t", &pane_target(key), "-e"])) {
                return Err(SCROLL_UNAVAILABLE.to_string());
            }
            run_scroll(socket, key, linhas, false)
        }
        ScrollPlan::Scroll => run_scroll(socket, key, linhas, down),
    }
}

/// Scroll the leaf's pane by `linhas` lines — `down = false` walks UP into
/// the history (first call enters copy-mode), `down = true` walks toward the
/// live view and, at position 0, cancels copy-mode so view and keyboard are
/// back. Returns the fresh state; `Err(SCROLL_UNAVAILABLE)` covers every
/// benign tmux answer (O1), invalid keys included.
pub fn aba_scroll(key: &str, linhas: u32, down: bool) -> Result<AbaPaneState, String> {
    aba_scroll_on(SOCKET, key, linhas, down)
}

fn cancel_copy_mode_on(socket: &str, key: &str) -> bool {
    if !valid_key(key) {
        return false;
    }
    // Best effort by design: "not in a mode" and "can't find session/pane"
    // both mean there is nothing left to eat the next keystroke (O1 — errors
    // are state). The caller clears the scrolled gate either way and the
    // state poll corrects the flag if tmux disagrees.
    ok(tmux_socket(
        socket,
        &["send-keys", "-t", &pane_target(key), "-X", "cancel"],
    ))
}

/// Leave copy-mode on the leaf's pane — the gate [`super::mod`] runs from
/// `pty_write` BEFORE the first keystroke that follows a scrolled view (O7:
/// the cancel is a tmux CLI call and the keystroke travels the client's
/// stdin — independent paths, so the app must serialize them itself).
pub fn cancel_copy_mode(key: &str) -> bool {
    cancel_copy_mode_on(SOCKET, key)
}

/// The user service that owns the aba server. `Type=simple` with the server
/// in the foreground (`-D`: no daemon, and `exit-empty` off), so the unit's
/// main PID is the server and the server's cgroup is the unit's.
///
/// 0.8.26 shipped a oneshot here whose `start-server` is a no-op while a
/// server exists: the unit stayed "active (exited)" protecting a server that
/// was not its own, and when that one died with the app's scope the next
/// client forked a new server right back into it (measured 19/12 13:30:32
/// and 15:25:24: every tab lost, twice).
pub const SERVICE: &str = "micah-aba-srv.service";
/// The unit 0.8.26 wrote. Only ever disabled: stopping units is one of the
/// ways tabs were lost today.
const LEGACY_SERVICE: &str = "micah-aba.service";

/// The two retired aba units that could still hold the server: a stop of
/// either takes the server with it by KillMode (measured 19/12 fix2) and
/// the oneshot carries no RefuseManualStop. The plan's case iii-a: a server
/// found inside their cgroups is rescued out, never adopted.
const LEGACY_HOLDERS: [&str; 2] = ["micah-abas.service", LEGACY_SERVICE];
/// Transient scope a server born inside the app (or inside a login session)
/// is moved to, same PID, so it outlives whatever launched it.
const RESCUE_SCOPE: &str = "micah-aba-resgate.scope";

/// `%%` is systemd's escape for a literal `%`.
pub const SERVICE_UNIT: &str = "\
[Unit]
Description=Micah aba tmux server (sessoes das abas do app sobrevivem ao fechamento)
# A unit nobody stops by hand: stopping this one is how tabs are lost.
RefuseManualStop=yes
StartLimitIntervalSec=60
StartLimitBurst=5

[Service]
Type=simple
# A server already answering on the socket was born somewhere else and is
# not this unit's to replace: step aside instead of failing in a loop. The
# predicate is whether any server answers, whoever started it.
ExecCondition=/bin/sh -c '! /usr/bin/tmux -L micah-aba display-message -p \"%%{pid}\" >/dev/null 2>&1'
# `-D` keeps the server in the foreground and turns `exit-empty` off, so the
# unit's main PID is the server and it stays up with no session yet.
ExecStart=/usr/bin/tmux -L micah-aba -f %h/.cache/micah/tmux/abas.conf -D
# Bounds for the steps before and after the server, never for the server.
TimeoutStartSec=15
TimeoutStopSec=15
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
";

/// What a server born without the config file lacks. Measured 19/12 16:33:
/// a hand-made unit started the server with no `-f`, so it carried tmux's
/// defaults (prefix C-b, 500 ms escape time) and drew its green status bar
/// under every tab. Each line is in `abas.conf`; a test keeps the two in step.
const LIVE_DOCTRINE: [&[&str]; 9] = [
    &["set-option", "-g", "status", "off"],
    &["set-option", "-g", "prefix", "C-q"],
    &["unbind-key", "-T", "prefix", "C-b"],
    &["bind-key", "-T", "prefix", "C-q", "send-prefix"],
    &["set-option", "-s", "escape-time", "10"],
    &["set-option", "-g", "allow-passthrough", "on"],
    &["set-option", "-s", "exit-empty", "off"],
    &["set-option", "-g", "history-limit", "100000"],
    &["set-option", "-ga", "update-environment", "WAYLAND_DISPLAY"],
];
const LIVE_FEATURES: &str = ",tmux-256color:RGB:extkeys:hyperlinks:clipboard";

/// Exit codes the tab's client never returns on its own: what tells the app
/// the pane ended because the SERVER went down (250) or because only the
/// client went away while its session lives on (251). Either way the tab is
/// reopened and its conversation resumed; a shell closed on purpose (the
/// session is gone, the server is the same) keeps today's behaviour.
pub const EXIT_SERVER_LOST: i32 = 250;
pub const EXIT_CLIENT_LOST: i32 = 251;

/// The server each client was spawned under, by aba key.
static SPAWN_SERVER: std::sync::Mutex<Option<std::collections::HashMap<String, u32>>> =
    std::sync::Mutex::new(None);

fn remember_server(key: &str) {
    if let Some(pid) = server_pid() {
        SPAWN_SERVER
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get_or_insert_with(std::collections::HashMap::new)
            .insert(key.to_string(), pid);
    }
}

/// What the end of a tab's client means, from the server it was born under,
/// the server answering now and whether its session is still there.
pub fn exit_kind(spawn: Option<u32>, now: Option<u32>, session_alive: bool) -> Option<i32> {
    if now != spawn {
        Some(EXIT_SERVER_LOST)
    } else if session_alive {
        Some(EXIT_CLIENT_LOST)
    } else {
        None
    }
}

/// The exit code the app is told for a tab whose client ended on its own:
/// the unit brings a server back within seconds, so it is waited for first.
pub(super) fn exit_code(key: &str, code: i32) -> i32 {
    let spawn = SPAWN_SERVER
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .as_ref()
        .and_then(|m| m.get(key))
        .copied();
    let now = wait_for_server();
    exit_kind(spawn, now, session_exists(key)).unwrap_or(code)
}

/// The server's PID on the aba socket; `None` when no server is running.
pub fn server_pid() -> Option<u32> {
    let out = tmux(&["display-message", "-p", "#{pid}"]).ok()?;
    if !out.status.success() {
        return None;
    }
    String::from_utf8_lossy(&out.stdout).trim().parse().ok()
}

/// Who holds the server, read from its cgroup.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Custody {
    /// Inside `micah-aba-srv.service`: started by the unit.
    Own,
    /// Anywhere else under `user@<uid>.service` that is not an app's or a
    /// session's own scope: survives the app, the graphical session and,
    /// with linger, the login.
    Adopted,
    /// Inside the app, another app's scope or a login session: dies with
    /// whatever holds it.
    Foreign,
}

/// An app the desktop launched lives in `app.slice/app-gnome-<App>-<pid>.scope`:
/// under the user manager, and gone the moment the desktop session ends
/// (measured 19/12 15:25:24, with the server and every tab inside it).
fn app_scope(last: &str) -> bool {
    last.starts_with("app-") && last.ends_with(".scope")
}

/// `app_cgroup` is the cgroup of the app itself: a server found inside it
/// was forked by one of its clients and is this app's to lose.
pub fn custody_of(cgroup: &str, uid: u32, app_cgroup: &str) -> Custody {
    let inside_app = !app_cgroup.is_empty()
        && (cgroup == app_cgroup || cgroup.starts_with(&format!("{app_cgroup}/")));
    let last = cgroup.rsplit('/').next().unwrap_or("");
    if last == SERVICE {
        Custody::Own
    } else if inside_app || app_scope(last) || LEGACY_HOLDERS.contains(&last) {
        Custody::Foreign
    } else if cgroup.contains(&format!("/user@{uid}.service/")) {
        Custody::Adopted
    } else {
        Custody::Foreign
    }
}

/// `/proc/<pid>/cgroup`, the `0::` line of the unified hierarchy.
pub fn cgroup_of(pid: u32) -> Option<String> {
    let text = std::fs::read_to_string(format!("/proc/{pid}/cgroup")).ok()?;
    text.lines()
        .find_map(|l| l.strip_prefix("0::"))
        .map(str::to_string)
}

/// The app's own cgroup, or an empty string when it cannot be read.
fn app_cgroup() -> String {
    cgroup_of(std::process::id()).unwrap_or_default()
}

fn systemctl(args: &[&str]) -> bool {
    std::process::Command::new("systemctl")
        .args(["--user"])
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// `show-options -gv <name>` on the live server.
fn show_option(name: &str) -> Option<String> {
    let out = tmux(&["show-options", "-gv", name]).ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

pub fn doctrine_needed(status: &str, prefix: &str, hands_over_display: bool) -> bool {
    status != "off" || prefix != "C-q" || !hands_over_display
}

const DOCTRINE_DISPLAY: &[&str] = &["set-option", "-ga", "update-environment", "WAYLAND_DISPLAY"];
const DOCTRINE_FEATURES: &[&str] = &["set-option", "-ga", "terminal-features"];

/// A doctrine line tmux refused is said, not swallowed: a server born
/// without the config has to end up exactly like the others.
fn applied(args: &[&str], out: std::io::Result<std::process::Output>) {
    match out {
        Ok(o) if o.status.success() => {}
        Ok(o) => log::warn!(
            "aba: doutrina recusada ({}): {}",
            args.join(" "),
            String::from_utf8_lossy(&o.stderr).trim()
        ),
        Err(e) => log::warn!("aba: doutrina nao aplicada ({}): {e}", args.join(" ")),
    }
}

/// Bring a live server up to the doctrine when it was born without it. The
/// status bar is the part the owner saw and hated: it must never come back.
pub fn apply_doctrine() {
    let (Some(status), Some(prefix)) = (show_option("status"), show_option("prefix")) else {
        return;
    };
    let display = show_option("update-environment").is_some_and(|v| v.contains("WAYLAND_DISPLAY"));
    if !doctrine_needed(&status, &prefix, display) {
        return;
    }
    // A server from before the display was handed over to the sessions: it
    // already reads like the config, only that line is missing.
    if status == "off" && prefix == "C-q" {
        applied(DOCTRINE_DISPLAY, tmux(DOCTRINE_DISPLAY));
        return;
    }
    if let Some(pid) = server_pid() {
        log::info!("aba: server {pid} nasceu sem a doutrina (status={status} prefix={prefix}), aplicando");
    }
    for args in LIVE_DOCTRINE {
        applied(args, tmux(args));
    }
    let features = show_option("terminal-features").unwrap_or_default();
    if !features.contains(LIVE_FEATURES) {
        applied(
            DOCTRINE_FEATURES,
            tmux(&["set-option", "-ga", "terminal-features", LIVE_FEATURES]),
        );
    }
}

/// Move a live server into the rescue scope. systemd only re-homes the PID:
/// the server, its panes and whatever runs in them keep running (measured
/// 19/12: same PID, same pane PIDs, tab count unchanged).
fn rescue(pid: u32) -> bool {
    let pid = pid.to_string();
    std::process::Command::new("busctl")
        .args([
            "--user",
            "call",
            "org.freedesktop.systemd1",
            "/org/freedesktop/systemd1",
            "org.freedesktop.systemd1.Manager",
            "StartTransientUnit",
            "ssa(sv)a(sa(sv))",
            RESCUE_SCOPE,
            "fail",
            "1",
            "PIDs",
            "au",
            "1",
            &pid,
            "0",
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// A server that is already running: keep it, and make sure it is not held
/// by something that dies before it should. Nothing here stops a server.
fn adopt_or_rescue(pid: u32, uid: u32, rescues: &mut u8) {
    let Some(cgroup) = cgroup_of(pid) else {
        log::warn!("aba: server {pid} sem cgroup legível");
        return;
    };
    match custody_of(&cgroup, uid, &app_cgroup()) {
        custody @ (Custody::Own | Custody::Adopted) => {
            log::info!("aba: server {pid} adotado, cgroup {cgroup} ({custody:?})");
        }
        Custody::Foreign if *rescues >= RESCUE_TRIES => {
            log::warn!("aba: server {pid} em custódia frágil ({cgroup}), resgate esgotado");
        }
        Custody::Foreign => {
            *rescues += 1;
            log::info!("aba: server {pid} em custódia frágil ({cgroup}), resgatando para {RESCUE_SCOPE}");
            if !rescue(pid) {
                log::warn!("aba: resgate do server {pid} falhou; nada foi tocado, nova tentativa na próxima chamada");
                return;
            }
            let after = cgroup_of(pid).unwrap_or_default();
            if custody_of(&after, uid, &app_cgroup()) == Custody::Foreign {
                log::warn!("aba: resgate do server {pid} não tirou o server do cgroup alheio ({after})");
            } else {
                log::info!("aba: server {pid} resgatado, cgroup {after}");
            }
        }
    }
}

const RESCUE_TRIES: u8 = 3;

/// Writes the unit when it changed and makes sure the manager knows it and
/// starts it at boot. `false` when there is no user manager to talk to.
fn install_unit(units: &Path) -> bool {
    let unit = units.join(SERVICE);
    let same = std::fs::read_to_string(&unit)
        .map(|existing| existing == SERVICE_UNIT)
        .unwrap_or(false);
    if same {
        return true;
    }
    if std::fs::write(&unit, SERVICE_UNIT).is_err() {
        log::warn!("aba: não escrevi {}", unit.display());
        return false;
    }
    if !systemctl(&["daemon-reload"]) {
        log::info!("aba: systemd --user indisponível, server fica no scope da sessão");
        return false;
    }
    systemctl(&["enable", SERVICE]);
    true
}

/// No server: the unit starts one, and only a server read back under the
/// user manager counts. The app never forks one into its own scope while a
/// user manager exists: that is the server that died with the app.
fn start_under_service(units: &Path, uid: u32) -> bool {
    if !install_unit(units) {
        return false;
    }
    // The race with a server born elsewhere can have left the unit failed.
    if !systemctl(&["reset-failed", SERVICE]) {
        log::info!("aba: systemd --user indisponível, server fica no scope da sessão");
        return false;
    }
    if !systemctl(&["start", SERVICE]) {
        log::info!("aba: systemd --user indisponível, server fica no scope da sessão");
        return false;
    }
    let Some(pid) = wait_for_server() else {
        log::warn!("aba: unidade {SERVICE} iniciada mas o server não apareceu");
        return false;
    };
    let cgroup = cgroup_of(pid).unwrap_or_default();
    match custody_of(&cgroup, uid, &app_cgroup()) {
        Custody::Own => log::info!("aba: server {pid} garantido pela unidade {SERVICE}, cgroup {cgroup}"),
        _ => log::warn!("aba: server {pid} fora da unidade {SERVICE}, cgroup {cgroup}"),
    }
    true
}

/// How long the app waits for the unit's server before calling the start a
/// failure. Nothing is killed when it runs out: the next tab asks again.
const SERVER_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

fn wait_for_server() -> Option<u32> {
    let deadline = std::time::Instant::now() + SERVER_WAIT;
    loop {
        if let Some(pid) = server_pid() {
            return Some(pid);
        }
        if std::time::Instant::now() >= deadline {
            return None;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
}

static LAST_ENSURE: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);
static LEGACY_DISABLED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Make sure the aba server lives under the user manager, reading the answer
/// back instead of assuming it. Best-effort: a box without a systemd user
/// manager (or with tmux absent) keeps the session-scoped behaviour. Runs at
/// most once every 10 s, so a failed rescue is retried on the next tab.
pub fn ensure_service() {
    #[cfg(unix)]
    {
        if std::env::var_os("MICAH_NO_TMUX").is_some() || !enabled() {
            return;
        }
        let mut last = LAST_ENSURE.lock().unwrap_or_else(|p| p.into_inner());
        if last.is_some_and(|t| t.elapsed() < std::time::Duration::from_secs(10)) {
            return;
        }
        *last = Some(std::time::Instant::now());
        drop(last);
        ensure_now();
    }
}

#[cfg(unix)]
fn ensure_now() {
    let Some(home) = dirs::home_dir() else {
        return;
    };
    let units = home.join(".config").join("systemd").join("user");
    if !units.is_dir() && std::fs::create_dir_all(&units).is_err() {
        log::info!("aba: sem ~/.config/systemd/user, server fica no scope da sessão");
        return;
    }
    // The 0.8.26 oneshot is only ever disabled, never stopped.
    if !LEGACY_DISABLED.swap(true, std::sync::atomic::Ordering::Relaxed)
        && units.join(LEGACY_SERVICE).exists()
        && systemctl(&["disable", LEGACY_SERVICE])
    {
        log::info!("aba: unidade antiga {LEGACY_SERVICE} desativada (sem stop)");
    }
    let uid = unsafe { libc::getuid() };
    static RESCUES: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);
    match server_pid() {
        Some(pid) => {
            let mut rescues = RESCUES.load(std::sync::atomic::Ordering::Relaxed);
            adopt_or_rescue(pid, uid, &mut rescues);
            RESCUES.store(rescues, std::sync::atomic::Ordering::Relaxed);
            // The unit has to be there for the next boot even while this
            // server lives; starting it now is a no-op (the condition sees
            // the server), and the race with it may have left it failed.
            if install_unit(&units) {
                systemctl(&["reset-failed", SERVICE]);
                systemctl(&["start", SERVICE]);
            }
        }
        None => {
            start_under_service(&units, uid);
        }
    }
    apply_doctrine();
}

/// The config the aba server starts with (best effort; the file only matters
/// on server start and later calls see it already written).
pub fn ensure_config() -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or_else(|| "could not resolve home dir".to_string())?;
    let dir = home.join(".cache").join("micah").join("tmux");
    std::fs::create_dir_all(&dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
    let path = dir.join("abas.conf");
    let same = std::fs::read_to_string(&path)
        .map(|existing| existing == CONFIG)
        .unwrap_or(false);
    if !same {
        // Atomic replace: a server starting concurrently must never read a
        // half-written file.
        let tmp = dir.join("abas.conf.__micah_tmp__");
        std::fs::write(&tmp, CONFIG).map_err(|e| format!("write {}: {e}", tmp.display()))?;
        std::fs::rename(&tmp, &path)
            .map_err(|e| format!("rename {} -> {}: {e}", tmp.display(), path.display()))?;
    }
    Ok(path)
}

/// Single-quote one word for the `sh -c` string tmux runs; `'` becomes
/// `'"'"'`, the only safe escape inside single quotes.
pub fn quoted(word: &str) -> String {
    let mut out = String::with_capacity(word.len() + 2);
    out.push('\'');
    for ch in word.chars() {
        if ch == '\'' {
            out.push_str("'\\''");
        } else {
            out.push(ch);
        }
    }
    out.push('\'');
    out
}

/// The shell-command string tmux hands to `sh -c` when it creates the
/// session's window: the exact program+args the pane would have spawned.
pub fn command_string(program: &str, args: &[String]) -> String {
    let mut words = vec![quoted(program)];
    words.extend(args.iter().map(|a| quoted(a)));
    words.join(" ")
}

/// How the tab's PTY child is spawned: `attach` when the session already
/// lives, `create` runs `new -A` (creates when absent, attaches when alive).
/// No size flags: the attached client IS the pane's PTY, so the window
/// adopts the PTY size (`window-size` defaults to `latest`).
pub fn client_command(
    key: &str,
    cwd: Option<&str>,
    program: &str,
    args: &[String],
) -> Result<(String, Vec<String>), String> {
    // Config first (the unit's ExecStart points at it), then the service.
    let config = ensure_config()?;
    ensure_service();
    let config = config.to_string_lossy().into_owned();
    let bin = tmux_path().ok_or_else(|| "tmux binary not found".to_string())?;
    remember_server(key);
    client(key, cwd, program, args, session_exists(key), &config, bin)
}

/// The argv of a tab's tmux client. Pure over what it is told (the binary
/// included), so a test never reaches the user's units, their live server
/// or the filesystem probe (it used to: on 19/12 a unit test applied the
/// doctrine to the production server, and on runners without tmux the
/// probe panicked the unit test).
pub fn client(
    key: &str,
    cwd: Option<&str>,
    program: &str,
    args: &[String],
    exists: bool,
    config: &str,
    bin: &str,
) -> Result<(String, Vec<String>), String> {
    let name = session_name(key);
    // The dedicated socket comes FIRST: without it the client would land on
    // the user's default tmux server (or, with $TMUX still around, on whoever
    // launched the app): measured live on 19/12, session born on the wrong
    // server and micah-aba never saw it.
    let mut out: Vec<String> = vec!["-L".into(), SOCKET.into(), "-f".into(), config.to_string()];
    if exists {
        out.push("attach-session".into());
        out.push("-t".into());
        out.push(format!("={name}"));
    } else {
        out.push("new-session".into());
        out.push("-A".into());
        out.push("-s".into());
        out.push(name);
        if let Some(cwd) = cwd {
            out.push("-c".into());
            out.push(cwd.into());
        }
        out.push("--".into());
        out.push(command_string(program, args));
    }
    Ok((bin.to_string(), out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_validation_accepts_only_uuids() {
        assert!(valid_key("d9b4e1aa-7c2b-4f6e-9a5d-3f8c1e2b4a70"));
        assert!(!valid_key(""));
        assert!(!valid_key("not-a-uuid"));
        // Path/option injection must never reach a tmux argument.
        assert!(!valid_key("=micah-home; send-keys x"));
        assert!(!valid_key("../../etc/passwd"));
        assert!(!valid_key("d9b4e1aa-7c2b-4f6e-9a5d-3f8c1e2b4a7"));
    }

    #[test]
    fn session_name_is_prefixed() {
        assert_eq!(
            session_name("d9b4e1aa-7c2b-4f6e-9a5d-3f8c1e2b4a70"),
            "aba-d9b4e1aa-7c2b-4f6e-9a5d-3f8c1e2b4a70"
        );
    }

    #[test]
    fn quoting_survives_single_quotes() {
        assert_eq!(quoted("plain"), "'plain'");
        assert_eq!(quoted("it's"), "'it'\\''s'");
        assert_eq!(quoted(""), "''");
        assert_eq!(quoted("a b"), "'a b'");
    }

    #[test]
    fn command_string_matches_the_plain_spawn() {
        let args = vec!["--rcfile".to_string(), "/home/u/.cache/x bashrc".to_string(), "-i".to_string()];
        assert_eq!(
            command_string("/bin/bash", &args),
            "'/bin/bash' '--rcfile' '/home/u/.cache/x bashrc' '-i'"
        );
    }

    #[test]
    fn the_unit_owns_the_server_and_refuses_to_be_stopped() {
        assert!(SERVICE_UNIT.contains("Type=simple"));
        assert!(SERVICE_UNIT.contains(
            "ExecStart=/usr/bin/tmux -L micah-aba -f %h/.cache/micah/tmux/abas.conf -D"
        ));
        // Any server answering on the socket makes the unit step aside,
        // whichever process started it.
        assert!(SERVICE_UNIT.contains(
            "ExecCondition=/bin/sh -c '! /usr/bin/tmux -L micah-aba display-message -p \"%%{pid}\" >/dev/null 2>&1'"
        ));
        assert!(SERVICE_UNIT.contains("Restart=always"));
        assert!(SERVICE_UNIT.contains("TimeoutStartSec=15"));
        assert!(SERVICE_UNIT.contains("WantedBy=default.target"));
        // In [Unit]: inside [Service] systemd drops the key without a word.
        let (unit, service) = SERVICE_UNIT.split_once("[Service]").unwrap();
        assert!(unit.contains("RefuseManualStop=yes"));
        assert!(!service.contains("RefuseManualStop"));
    }

    #[test]
    fn custody_is_read_from_the_cgroup_line() {
        // The app is not the server's: a cgroup nothing else is inside.
        let outside = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-gnome-Micah-17896.scope";
        let own = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/micah-aba-srv.service";
        assert_eq!(custody_of(own, 1000, outside), Custody::Own);
        // Started by another unit or parked in the rescue scope: under the
        // same user manager, so it outlives the app just the same.
        for line in [
            "0::/user.slice/user-1000.slice/user@1000.service/app.slice/micah-aba-resgate.scope",
            "0::/user.slice/user-1000.slice/user@1000.service/init.scope",
        ] {
            assert_eq!(custody_of(line, 1000, outside), Custody::Adopted, "{line}");
        }
        // Case iii-a: the two retired aba units would take the server with
        // them on a stop (KillMode; the oneshot has no RefuseManualStop),
        // so a server found there is rescued, never adopted.
        for line in [
            "0::/user.slice/user-1000.slice/user@1000.service/app.slice/micah-abas.service",
            "0::/user.slice/user-1000.slice/user@1000.service/app.slice/micah-aba.service",
        ] {
            assert_eq!(custody_of(line, 1000, outside), Custody::Foreign, "{line}");
        }
        // Another user's manager is not this one's.
        assert_eq!(
            custody_of("0::/user.slice/user-1001.slice/user@1001.service/app.slice/x.service", 1000, outside),
            Custody::Foreign
        );
        // The app's own scope, whoever launched it: the server and every
        // tab inside it die together (measured 19/12 13:30:32 and 15:25:24).
        assert_eq!(custody_of(outside, 1000, outside), Custody::Foreign);
        assert_eq!(
            custody_of(&format!("{outside}/tmux-spawn-1.scope"), 1000, outside),
            Custody::Foreign
        );
        // Another desktop app's scope dies with that app.
        assert_eq!(
            custody_of("0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-gnome-Terminal-9.scope", 1000, outside),
            Custody::Foreign
        );
        // The app running as a unit of its own: a server forked inside it is
        // still the app's to lose, however much the cgroup looks like a unit's.
        let app_unit = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/micah-app.service";
        assert_eq!(custody_of(app_unit, 1000, app_unit), Custody::Foreign);
        // A login session.
        assert_eq!(custody_of("0::/user.slice/user-1000.slice/session-2.scope", 1000, outside), Custody::Foreign);
        assert_eq!(custody_of("", 1000, outside), Custody::Foreign);
        // Without knowing where the app is, only a desktop scope is foreign by name.
        assert_eq!(custody_of(app_unit, 1000, ""), Custody::Adopted);
    }

    #[test]
    fn the_end_of_a_client_is_read_against_the_server_it_was_born_under() {
        // The server is another one now (or none): every tab went down with
        // it, and the tab has to be opened again.
        assert_eq!(exit_kind(Some(10), Some(11), false), Some(EXIT_SERVER_LOST));
        assert_eq!(exit_kind(Some(10), None, false), Some(EXIT_SERVER_LOST));
        assert_eq!(exit_kind(Some(10), None, true), Some(EXIT_SERVER_LOST));
        // Same server, the session lives: only the client went away.
        assert_eq!(exit_kind(Some(10), Some(10), true), Some(EXIT_CLIENT_LOST));
        // Same server, the session is gone: the shell was closed on purpose.
        assert_eq!(exit_kind(Some(10), Some(10), false), None);
    }

    #[test]
    fn the_live_doctrine_is_the_config_file() {
        // A server born without `-f` gets exactly what the file says.
        for needle in [
            "status off",
            "prefix C-q",
            "C-b",
            "C-q send-prefix",
            "escape-time 10",
            "allow-passthrough on",
            "exit-empty off",
            "history-limit 100000",
            "update-environment",
            "WAYLAND_DISPLAY",
        ] {
            let line = LIVE_DOCTRINE
                .iter()
                .find(|args| args[2..].join(" ").contains(needle))
                .unwrap_or_else(|| panic!("no doctrine line for {needle}"));
            assert!(CONFIG.contains(needle), "{needle} ({line:?}) is not in abas.conf");
        }
        assert!(CONFIG.contains(LIVE_FEATURES));
        // tmux 3.6 refuses `-t` on key commands: the table is `-T`. A line
        // with it would be refused and the binding would never land.
        for args in LIVE_DOCTRINE {
            assert!(!args.contains(&"-t"), "{args:?}");
        }
    }

    #[test]
    fn a_server_born_without_the_config_needs_the_doctrine() {
        assert!(!doctrine_needed("off", "C-q", true));
        // What the hand-made unit left on 19/12 16:33: tmux's own defaults,
        // and the green bar the owner saw under every tab.
        assert!(doctrine_needed("on", "C-b", true));
        assert!(doctrine_needed("off", "C-b", true));
        assert!(doctrine_needed("on", "C-q", true));
        // A server from before the display was handed over to the sessions.
        assert!(doctrine_needed("off", "C-q", false));
    }

    #[test]
    fn the_client_carries_the_session_identity() {
        let key = "d9b4e1aa-7c2b-4f6e-9a5d-3f8c1e2b4a70";
        let (program, args) = client(
            key,
            Some("/home/u/proj"),
            "/bin/bash",
            &["-i".to_string()],
            false,
            "/home/u/.cache/micah/tmux/abas.conf",
            "/usr/bin/tmux",
        )
        .unwrap();
        assert!(program.ends_with("tmux"));
        let joined = args.join(" ");
        assert!(joined.starts_with("-L micah-aba -f "), "o cliente tem que nascer no socket dedicado: {joined}");
        assert!(joined.contains("new-session -A -s aba-d9b4e1aa"));
        assert!(joined.contains("-c /home/u/proj"));
        assert!(joined.contains("-- '/bin/bash' '-i'"));
        assert!(joined.contains("abas.conf"));

        // A session that already lives is only attached, never recreated.
        let (_, args) = client(key, Some("/home/u/proj"), "/bin/bash", &[], true, "/x/abas.conf", "/usr/bin/tmux")
            .unwrap();
        assert_eq!(args.join(" "), "-L micah-aba -f /x/abas.conf attach-session -t =aba-d9b4e1aa-7c2b-4f6e-9a5d-3f8c1e2b4a70");
    }

    #[test]
    fn pane_state_parses_the_display_line() {
        let st = parse_pane_state("0|2933|12|69|0|1").unwrap();
        assert!(!st.alternate_on);
        assert_eq!(st.history_size, 2933);
        assert_eq!(st.scroll_position, 12);
        assert_eq!(st.pane_height, 69);
        assert!(!st.pane_in_mode);
        assert!(st.mouse_any);
        let fs = parse_pane_state("1|0|0|69|1|1").unwrap();
        assert!(fs.alternate_on && fs.pane_in_mode && fs.history_size == 0);
        let nomouse = parse_pane_state("1|0|0|69|1|0").unwrap();
        assert!(nomouse.alternate_on && !nomouse.mouse_any);
    }

    #[test]
    fn empty_scroll_position_is_zero_not_an_error() {
        // O8: outside copy-mode tmux reports `#{scroll_position}` as EMPTY.
        let st = parse_pane_state("0|2933||69|0|0").unwrap();
        assert_eq!(st.scroll_position, 0);
        assert!(!st.pane_in_mode);
    }

    #[test]
    fn garbage_is_no_answer() {
        assert!(parse_pane_state("").is_none());
        assert!(parse_pane_state("no server running").is_none());
        assert!(parse_pane_state("1|2|3").is_none());
    }

    #[test]
    fn scroll_plan_follows_the_state() {
        let live = AbaPaneState {
            alternate_on: false,
            history_size: 2933,
            scroll_position: 0,
            pane_height: 69,
            pane_in_mode: false,
            mouse_any: false,
        };
        // Live view: "down" is a no-op; the first "up" enters copy-mode.
        assert_eq!(scroll_plan(&live, true), ScrollPlan::Live);
        assert_eq!(scroll_plan(&live, false), ScrollPlan::EnterAndScroll);
        // Scrolled: both directions scroll inside copy-mode.
        let scrolled = AbaPaneState { scroll_position: 50, pane_in_mode: true, ..live.clone() };
        assert_eq!(scroll_plan(&scrolled, false), ScrollPlan::Scroll);
        assert_eq!(scroll_plan(&scrolled, true), ScrollPlan::Scroll);
        // Back at the live edge inside copy-mode: "down" cancels (keyboard back).
        let at_bottom = AbaPaneState { scroll_position: 0, pane_in_mode: true, ..live.clone() };
        assert_eq!(scroll_plan(&at_bottom, true), ScrollPlan::Cancel);
        assert_eq!(scroll_plan(&at_bottom, false), ScrollPlan::Scroll);
    }

    #[test]
    fn scroll_moves_a_real_throwaway_socket() {
        // The live half of the E1 passe: real tmux, synthetic history, hist
        // and position measured before/after — on socket `aba-scroll-test`,
        // NEVER on the user's real `micah-aba`.
        const TEST_SOCKET: &str = "aba-scroll-test";
        let key = "d9b4e1aa-7c2b-4f6e-9a5d-3f8c1e2b4a70";
        let name = session_name(key);
        // A leftover from a crashed run sits on OUR socket name: kill it.
        let _ = tmux_socket(TEST_SOCKET, &["kill-server"]);
        // tmux's default history-limit is 2000, which would cap the synthetic
        // history at ~pane-height lines below the cap; the test writes its own
        // throwaway conf so the limit never decides the outcome.
        let conf = std::env::temp_dir().join("micah-aba-scroll-test.conf");
        let _ = std::fs::write(&conf, "set -g history-limit 100000\n");
        let conf_str = conf.to_string_lossy().into_owned();
        // The window command is ONE shell-command word for tmux (it runs via
        // sh -c): a raw ";" would split at the tmux layer, not inside sh.
        let window = command_string("/bin/sh", &["-c".to_string(), "seq 1 4000; exec /bin/sh".to_string()]);
        let created = ok(tmux_socket(
            TEST_SOCKET,
            &["-f", &conf_str, "new-session", "-d", "-s", &name, "-x", "80", "-y", "24", &window],
        ));
        if !created {
            let _ = std::fs::remove_file(&conf);
            return; // no tmux on this box: the pure tests above already ran
        }
        // 4000 lines minus the visible pane: ~3976 scrolled off, never 4000.
        let mut history = 0u32;
        for _ in 0..100 {
            if let Some(st) = aba_pane_state_on(TEST_SOCKET, key) {
                if st.history_size >= 3500 {
                    history = st.history_size;
                    break;
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let _ = std::fs::remove_file(&conf);
        assert!(history >= 3500, "histórico sintético não acumulou");
        // First "up": enters copy-mode and moves the view.
        let st = aba_scroll_on(TEST_SOCKET, key, 50, false).unwrap();
        assert!(st.pane_in_mode && st.scroll_position > 0, "subiu? {st:?}");
        // Huge "up": clamped at the top, pos == history_size (P1 T3).
        let st = aba_scroll_on(TEST_SOCKET, key, 10_000, false).unwrap();
        assert_eq!(st.scroll_position, history, "clamp no topo");
        // "down" past the edge: copy-mode `-e` exits BY ITSELF at the bottom
        // (measured: pos 0, in_mode 0) — view and keyboard are back.
        let st = aba_scroll_on(TEST_SOCKET, key, 10_000, true).unwrap();
        assert!(!st.pane_in_mode && st.scroll_position == 0, "voltou ao fundo? {st:?}");
        // "down" at the live view is a no-op that keeps answering state.
        let st = aba_scroll_on(TEST_SOCKET, key, 1, true).unwrap();
        assert!(!st.pane_in_mode && st.scroll_position == 0);
        // The Cancel branch is defense-in-depth: a mode WITHOUT `-e` (plain
        // copy-mode here) stays in mode at pos 0, and a "down" must cancel.
        let target = pane_target(key);
        assert!(ok(tmux_socket(TEST_SOCKET, &["copy-mode", "-t", &target])));
        let st = aba_scroll_on(TEST_SOCKET, key, 1, true).unwrap();
        assert!(!st.pane_in_mode && st.scroll_position == 0, "cancelou? {st:?}");
        // Invalid keys never reach a tmux argument (the IPC boundary).
        assert_eq!(
            aba_scroll_on(TEST_SOCKET, "=x; send-keys pwned", 1, false),
            Err(SCROLL_UNAVAILABLE.to_string())
        );
        // The pty_write gate (O7): cancel leaves a scrolled pane, and a
        // cancel on a pane NOT in a mode is benign state — rc may differ,
        // but the pane must stay live and outside the mode either way.
        assert!(ok(tmux_socket(
            TEST_SOCKET,
            &["copy-mode", "-t", &target]
        )));
        let st = aba_pane_state_on(TEST_SOCKET, key).unwrap();
        assert!(st.pane_in_mode);
        assert!(cancel_copy_mode_on(TEST_SOCKET, key));
        let st = aba_pane_state_on(TEST_SOCKET, key).unwrap();
        assert!(!st.pane_in_mode, "cancel deixou o pane fora do mode? {st:?}");
        // Again with no mode at all: benign, pane keeps answering.
        let _ = cancel_copy_mode_on(TEST_SOCKET, key);
        let st = aba_pane_state_on(TEST_SOCKET, key).unwrap();
        assert!(!st.pane_in_mode && st.history_size > 0);
        // Invalid key: never a tmux argument.
        assert!(!cancel_copy_mode_on(TEST_SOCKET, "not a key"));
        let _ = tmux_socket(TEST_SOCKET, &["kill-server"]);
    }
}
