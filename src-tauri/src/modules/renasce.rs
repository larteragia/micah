//! The app under the user's systemd manager (Linux).
//!
//! `micah-renasce.service` runs the app with `Restart=always`: every death
//! brings the app back, with its tabs, except the one the person asked for.
//! The instance the unit runs says which exit that was: closing the last
//! window is the only path that ends it with `EXIT_CLOSED`, and the unit
//! lists that code as the one it does not undo. Anywhere else the process
//! still ends with 0, as it always did.
//!
//! The unit only helps an app that runs inside it, so every opening of the
//! binary on Linux ends up there. Launched from outside (a desktop launcher, a
//! terminal, autostart, the unit an earlier install wrote), the process
//! writes the unit, asks the manager to start it and ends without opening a
//! window; what the opening carried (paths, working directory) waits for the
//! instance in a short-lived hand-off file. `MICAH_NO_RENASCE` turns all of it
//! off.

use std::sync::OnceLock;

/// The process exit code of an app closed at the window by the person, and
/// only of one the unit runs. It has no name in `systemd-analyze exit-status`
/// and keeps away from 0, 1, the 64-78 range and the 250 and 251 the tab
/// clients already use.
pub const EXIT_CLOSED: i32 = 20;

pub const SERVICE: &str = "micah-renasce.service";

/// The unit an earlier install wrote by hand to start the app at login. Left
/// enabled, it would open a second instance next to the new unit.
pub const LEGACY_SERVICE: &str = "micah-app.service";

/// Set, the app never touches the unit.
#[cfg(target_os = "linux")]
const OPT_OUT: &str = "MICAH_NO_RENASCE";

/// Who holds the process, read from its cgroup.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Owner {
    /// Inside `micah-renasce.service`: started by the unit.
    Renasce,
    /// Inside the unit an earlier install wrote: on its way out.
    Legacy,
    /// Inside any other service unit: whatever started it owns its life.
    OtherUnit,
    /// Anywhere else: a desktop launcher, a terminal, a scope.
    Free,
}

/// What an opening of the binary does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Launch {
    /// Run in place, as before this module existed.
    InPlace,
    /// Hand the opening over to the unit and end without a window.
    Service,
}

/// What an opening carried, left for the instance the unit starts.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
pub struct HandOff {
    #[serde(default)]
    pub dir: Option<String>,
    #[serde(default)]
    pub files: Vec<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub startup_id: Option<String>,
    #[serde(default)]
    pub activation_token: Option<String>,
}

impl HandOff {
    pub fn is_empty(&self) -> bool {
        self.dir.is_none()
            && self.files.is_empty()
            && self.cwd.is_none()
            && self.startup_id.is_none()
            && self.activation_token.is_none()
    }
}

pub const HANDOFF_MAX_AGE: std::time::Duration = std::time::Duration::from_secs(30);
pub const HANDOFF_MAX_BYTES: usize = 1 << 20;
#[cfg(target_os = "linux")]
const HANDOFF_FILE: &str = "abertura.json";

/// `EXIT_CLOSED` when the unit's own instance closed its last window, `None`
/// for every other exit: the process then ends the way it always did.
pub fn exit_code(in_unit: bool, closed_at_window: bool) -> Option<i32> {
    (in_unit && closed_at_window).then_some(EXIT_CLOSED)
}

/// `code` of `RunEvent::ExitRequested`: `None` when the person closed the
/// last window, whatever window that was; `Some` for a programmatic exit.
pub fn closed_last_window(code: Option<i32>) -> bool {
    code.is_none()
}

pub fn owner_of(cgroup: &str) -> Owner {
    let last = cgroup.rsplit('/').next().unwrap_or("");
    if last == SERVICE {
        Owner::Renasce
    } else if last == LEGACY_SERVICE {
        Owner::Legacy
    } else if last.ends_with(".service") && !last.starts_with("user@") {
        Owner::OtherUnit
    } else {
        Owner::Free
    }
}

/// A path that will still be there the next time the unit starts. An AppImage
/// lives under a mount that goes away, and so does a binary replaced on disk
/// while running; `%`, quotes, backslashes and control characters would not
/// survive the unit file.
pub fn stable_exe(path: &str) -> bool {
    if !path.starts_with('/') || path.contains("(deleted)") {
        return false;
    }
    if path.split('/').any(|part| part.starts_with(".mount_")) {
        return false;
    }
    !path
        .chars()
        .any(|c| c.is_control() || matches!(c, '%' | '"' | '\'' | '\\'))
}

pub fn unit_text(exe: &str) -> String {
    let exec = if exe.chars().any(char::is_whitespace) {
        format!("\"{exe}\"")
    } else {
        exe.to_string()
    };
    format!(
        "[Unit]
Description=Micah (comes back by itself after any death that is not the window's X)
After=graphical-session.target gnome-session.target
PartOf=graphical-session.target
# No start rate limit: the default (5 starts in 10 s) left the app dead for good.
StartLimitIntervalSec=0

[Service]
ExecStart={exec}
# Every death brings the app back, except the one the person asked for.
Restart=always
# 2 s after an isolated death; a crash loop backs off up to 30 s and never gives up.
RestartSec=2
RestartSteps=4
RestartMaxDelaySec=30
SuccessExitStatus={EXIT_CLOSED}
RestartPreventExitStatus={EXIT_CLOSED}
# The app resets the backoff once it has been up for a minute.
NotifyAccess=main

[Install]
WantedBy=graphical-session.target gnome-session.target
"
    )
}

/// `state` is the unit's `ActiveState` as the manager reports it, `None`
/// when there is no manager to ask.
pub fn launch_decision(opted_out: bool, owner: Owner, stable: bool, state: Option<&str>) -> Launch {
    if opted_out || matches!(owner, Owner::Renasce | Owner::OtherUnit) || !stable {
        return Launch::InPlace;
    }
    // The old unit hands its opening over even when the new one is already
    // up: two instances at one login resolve into one.
    if owner == Owner::Legacy {
        return match state {
            Some(_) => Launch::Service,
            None => Launch::InPlace,
        };
    }
    // An instance is already up under the unit: this opening runs as it
    // always did, next to it. Any other state (inactive, failed, starting or
    // waiting to restart) is the unit's to open.
    match state {
        Some("active") | None => Launch::InPlace,
        Some(_) => Launch::Service,
    }
}

pub fn handoff_is_fresh(age: Option<std::time::Duration>) -> bool {
    age.is_some_and(|age| age <= HANDOFF_MAX_AGE)
}

/// A hand-off nobody consumed in time is dropped, never replayed.
pub fn parse_handoff(bytes: &[u8], age: Option<std::time::Duration>) -> Option<HandOff> {
    if bytes.len() > HANDOFF_MAX_BYTES || !handoff_is_fresh(age) {
        return None;
    }
    match serde_json::from_slice::<HandOff>(bytes) {
        Ok(handoff) if !handoff.is_empty() => Some(handoff),
        _ => None,
    }
}

/// The hand-written unit is ours to retire only if it starts this very
/// executable.
pub fn legacy_is_ours(unit: &str, exe: &str) -> bool {
    let exec = format!("ExecStart={exe}");
    unit.lines().map(str::trim).any(|line| line == exec)
}

/// The old unit only lets go of an opening when its own `Restart=` does not
/// bring the process back: ending with 0 under `always` would be a loop with
/// no window. `restart` is the unit's `Restart=` as the manager reports it.
pub fn legacy_lets_go(restart: Option<&str>) -> bool {
    matches!(restart, Some(restart) if restart != "always")
}

/// Process exit code asked for when the process behind the window's content
/// ends. The process really leaves with 0 (the event loop ends it); what
/// matters is that it is not `EXIT_CLOSED`, so the unit brings the app back.
pub const EXIT_WEB_PROCESS: i32 = 1;

static IN_UNIT: OnceLock<bool> = OnceLock::new();

/// Whether an app whose window content is gone leaves so the unit can bring
/// it back. Only the unit's own instance: elsewhere nothing catches it.
pub fn web_death_exits(in_unit: bool) -> bool {
    in_unit
}

/// Whether this process is the unit's own instance. Read once; it cannot
/// change while the process lives.
pub fn in_unit() -> bool {
    *IN_UNIT.get_or_init(|| {
        #[cfg(target_os = "linux")]
        {
            let cgroup =
                crate::modules::pty::aba::cgroup_of(std::process::id()).unwrap_or_default();
            owner_of(&cgroup) == Owner::Renasce
        }
        #[cfg(not(target_os = "linux"))]
        {
            false
        }
    })
}

#[cfg(target_os = "linux")]
pub(crate) use linux::{prepare, web_process_ended};

#[cfg(target_os = "linux")]
mod linux {
    use std::io::{Read, Write};
    use std::path::{Path, PathBuf};
    use std::process::{Output, Stdio};
    use std::time::{Duration, Instant, SystemTime};

    use super::*;

    /// A manager that does not answer in time is treated as absent: opening
    /// the app never waits on it for long.
    const ASK_TIMEOUT: Duration = Duration::from_secs(5);
    const START_TIMEOUT: Duration = Duration::from_secs(15);
    /// How long the app has to be up before its next death counts as isolated.
    const STABLE_FOR: Duration = Duration::from_secs(60);

    /// Who holds this process, from its cgroup.
    fn owner() -> Owner {
        let cgroup = crate::modules::pty::aba::cgroup_of(std::process::id()).unwrap_or_default();
        owner_of(&cgroup)
    }

    /// Called when WebKitGTK reports that the process behind the window's
    /// content ended (a crash, the memory limit). The frame stays with the
    /// last picture in it and nothing answers in it, not even the X. Inside
    /// the unit the app leaves instead, and the unit brings it back with its
    /// tabs; a dead window is a death like any other.
    pub fn web_process_ended(app: &tauri::AppHandle, reason: &str) {
        if web_death_exits(in_unit()) {
            log::error!("renasce: the web process ended ({reason}); leaving so the unit brings the app back");
            // The way out goes through the event loop of a window whose
            // content is gone: if it does not come in five seconds, leave.
            let _ = std::thread::Builder::new()
                .name("micah-renasce-web".into())
                .stack_size(32 * 1024)
                .spawn(|| {
                    std::thread::sleep(Duration::from_secs(5));
                    std::process::exit(EXIT_WEB_PROCESS);
                });
            app.exit(EXIT_WEB_PROCESS);
        } else {
            log::error!("renasce: the web process ended ({reason}); the window is dead until the app is reopened");
        }
    }

    /// Called once, before any window exists. Under the unit it keeps the unit
    /// in step and returns what the opening carried; outside, it may hand the
    /// opening over to the unit, in which case this process ends here with 0.
    pub(crate) fn prepare(launch: &crate::LaunchTarget) -> Option<HandOff> {
        if std::env::var_os(OPT_OUT).is_some() {
            return None;
        }
        let owner = owner();
        let exe = std::env::current_exe().ok()?;
        let exe = exe.to_str()?;
        // Only an opening from outside has to ask the unit anything.
        let state = matches!(owner, Owner::Free | Owner::Legacy)
            .then(manager_state)
            .flatten();
        if launch_decision(false, owner, stable_exe(exe), state.as_deref()) == Launch::Service {
            if owner == Owner::Legacy && !legacy_lets_go(legacy_restart().as_deref()) {
                eprintln!(
                    "micah: renasce: {LEGACY_SERVICE} restarts on every exit; opening inside it"
                );
                ensure(exe);
                return None;
            }
            if !ensure(exe) {
                return None;
            }
            write_handoff(launch);
            match systemctl(&["start", SERVICE], START_TIMEOUT) {
                Some(out) if out.status.success() => std::process::exit(0),
                // The manager took too long to answer. Asked once more what
                // became of the unit: coming up, the opening is still its own.
                None => {
                    if matches!(manager_state().as_deref(), Some("active" | "activating")) {
                        std::process::exit(0);
                    }
                    eprintln!("micah: renasce: {SERVICE} did not answer; opening without the unit");
                }
                Some(_) => {
                    eprintln!("micah: renasce: {SERVICE} did not start; opening without the unit");
                }
            }
            return None;
        }
        match owner {
            Owner::Renasce => {
                ensure(exe);
                stable_timer();
                take_handoff()
            }
            // A unit that is not the app's own already owns this process. The
            // new unit is left ready for the next login; nothing is stopped.
            Owner::OtherUnit | Owner::Legacy => {
                ensure(exe);
                None
            }
            Owner::Free => {
                if state.as_deref() == Some("active") {
                    eprintln!("micah: renasce: {SERVICE} is already running; opening next to it");
                }
                None
            }
        }
    }

    fn handoff_path() -> Option<PathBuf> {
        Some(
            dirs::cache_dir()?
                .join("micah")
                .join("renasce")
                .join(HANDOFF_FILE),
        )
    }

    fn write_handoff(launch: &crate::LaunchTarget) {
        let handoff = HandOff {
            dir: launch.dir.clone(),
            files: launch.files.clone(),
            cwd: std::env::current_dir()
                .ok()
                .map(|cwd| cwd.to_string_lossy().into_owned()),
            startup_id: std::env::var("DESKTOP_STARTUP_ID").ok(),
            activation_token: std::env::var("XDG_ACTIVATION_TOKEN").ok(),
        };
        let Some(path) = handoff_path() else {
            return;
        };
        if let Some(dir) = path.parent() {
            if std::fs::create_dir_all(dir).is_err() {
                return;
            }
        }
        let Ok(json) = serde_json::to_vec(&handoff) else {
            return;
        };
        // Named after this process: two openings at one instant never share it.
        let tmp = path.with_file_name(format!("{HANDOFF_FILE}.{}.tmp", std::process::id()));
        let written = std::fs::File::create(&tmp).and_then(|mut file| {
            file.set_permissions(std::os::unix::fs::PermissionsExt::from_mode(0o600))?;
            file.write_all(&json)
        });
        if written.and_then(|()| std::fs::rename(&tmp, &path)).is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
    }

    fn take_handoff() -> Option<HandOff> {
        let path = handoff_path()?;
        let read = std::fs::File::open(&path).and_then(|file| {
            let age = file.metadata()?.modified().ok();
            let mut bytes = Vec::new();
            file.take(HANDOFF_MAX_BYTES as u64 + 1)
                .read_to_end(&mut bytes)?;
            Ok::<_, std::io::Error>((bytes, age))
        });
        // Ours or stale, it has been read once: a restart must not replay it.
        let _ = std::fs::remove_file(&path);
        let Ok((bytes, modified)) = read else {
            return None;
        };
        let age = modified.map(|modified| {
            SystemTime::now()
                .duration_since(modified)
                .unwrap_or(Duration::ZERO)
        });
        let handoff = parse_handoff(&bytes, age)?;
        // The window of an opening by a desktop launcher takes focus with the
        // tokens that launcher was given.
        for (name, value) in [
            ("DESKTOP_STARTUP_ID", &handoff.startup_id),
            ("XDG_ACTIVATION_TOKEN", &handoff.activation_token),
        ] {
            if let Some(value) = value.as_deref().filter(|value| !value.is_empty()) {
                std::env::set_var(name, value);
            }
        }
        eprintln!(
            "micah: renasce: opening handed over (dir {:?}, {} file(s))",
            handoff.dir,
            handoff.files.len()
        );
        Some(handoff)
    }

    /// The unit file in step with the binary and linked into the graphical
    /// session, read back rather than assumed. `false` when there is no
    /// manager to talk to.
    fn ensure(exe: &str) -> bool {
        let Some(home) = dirs::home_dir() else {
            return false;
        };
        let units = home.join(".config").join("systemd").join("user");
        let unit = units.join(SERVICE);
        let wanted = unit_text(exe);
        let same = std::fs::read_to_string(&unit).is_ok_and(|current| current == wanted);
        let linked = units.join("graphical-session.target.wants").join(SERVICE);
        if same && std::fs::symlink_metadata(&linked).is_ok() {
            retire_legacy(&units, exe);
            return true;
        }
        if !same {
            let tmp = units.join(format!("{SERVICE}.tmp"));
            let written = std::fs::create_dir_all(&units)
                .and_then(|()| std::fs::write(&tmp, &wanted))
                .and_then(|()| std::fs::rename(&tmp, &unit));
            if let Err(error) = written {
                let _ = std::fs::remove_file(&tmp);
                eprintln!(
                    "micah: renasce: could not write {}: {error}",
                    unit.display()
                );
                return false;
            }
            if !systemctl_ok(&["daemon-reload"]) {
                return false;
            }
        }
        if !systemctl_ok(&["enable", SERVICE]) {
            eprintln!("micah: renasce: could not enable {SERVICE}");
        }
        retire_legacy(&units, exe);
        true
    }

    /// Whether any target still pulls the old unit in at login: the only state
    /// in which disabling it changes anything.
    pub(super) fn legacy_linked(units: &Path) -> bool {
        let Ok(entries) = std::fs::read_dir(units) else {
            return false;
        };
        entries.flatten().any(|entry| {
            entry.file_name().to_string_lossy().ends_with(".wants")
                && entry.path().join(LEGACY_SERVICE).symlink_metadata().is_ok()
        })
    }

    /// Disabling only takes the old unit off the next login. Stopping it would
    /// close the app, which belongs to the person.
    fn retire_legacy(units: &Path, exe: &str) {
        if !legacy_linked(units) {
            return;
        }
        let file = units.join(LEGACY_SERVICE);
        let Ok(unit) = std::fs::read_to_string(&file) else {
            return;
        };
        if legacy_is_ours(&unit, exe) && systemctl_ok(&["disable", LEGACY_SERVICE]) {
            eprintln!(
                "micah: renasce: {LEGACY_SERVICE} disabled; {SERVICE} opens the app from now on"
            );
        }
    }

    fn legacy_restart() -> Option<String> {
        let out = systemctl(
            &["show", LEGACY_SERVICE, "-p", "Restart", "--value"],
            ASK_TIMEOUT,
        )?;
        out.status
            .success()
            .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
    }

    fn manager_state() -> Option<String> {
        // Without a runtime directory there is no user manager to ask.
        std::env::var_os("XDG_RUNTIME_DIR")?;
        let out = systemctl(
            &["show", SERVICE, "-p", "ActiveState", "--value"],
            ASK_TIMEOUT,
        )?;
        out.status
            .success()
            .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
    }

    fn systemctl_ok(args: &[&str]) -> bool {
        systemctl(args, ASK_TIMEOUT).is_some_and(|out| out.status.success())
    }

    /// `None` when systemctl cannot run or does not answer within `timeout`.
    fn systemctl(args: &[&str], timeout: Duration) -> Option<Output> {
        let mut child = std::process::Command::new("systemctl")
            .args(["--user", "--no-pager"])
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .ok()?;
        let deadline = Instant::now() + timeout;
        loop {
            match child.try_wait() {
                Ok(Some(_)) => return child.wait_with_output().ok(),
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(10));
                }
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
            }
        }
    }

    /// After a minute up, the app tells the manager its next death is an
    /// isolated one: the restart delay goes back to `RestartSec`. A crash
    /// loop never gets there, so it keeps backing off.
    fn stable_timer() {
        let Some(socket) = std::env::var_os("NOTIFY_SOCKET") else {
            return;
        };
        let Ok(socket) = socket.into_string() else {
            return;
        };
        if std::thread::Builder::new()
            .name("micah-renasce".into())
            .stack_size(32 * 1024)
            .spawn(move || {
                std::thread::sleep(STABLE_FOR);
                if notify(&socket, b"RESTART_RESET=1\n") {
                    log::info!("renasce: up for a minute, the restart backoff is reset");
                }
            })
            .is_err()
        {
            eprintln!("micah: renasce: could not start the renasce timer");
        }
    }

    pub(super) fn notify(socket: &str, text: &[u8]) -> bool {
        use std::os::linux::net::SocketAddrExt;
        use std::os::unix::net::{SocketAddr, UnixDatagram};

        let Ok(datagram) = UnixDatagram::unbound() else {
            return false;
        };
        // `@` names a socket in the abstract namespace.
        let connected = match socket.strip_prefix('@') {
            Some(name) => SocketAddr::from_abstract_name(name.as_bytes())
                .ok()
                .is_some_and(|address| datagram.connect_addr(&address).is_ok()),
            None => datagram.connect(socket).is_ok(),
        };
        connected && datagram.send(text).is_ok()
    }
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn prepare(_launch: &crate::LaunchTarget) -> Option<HandOff> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn only_the_unit_says_it_closed_at_the_window() {
        // Outside the unit the exit is the one it always was.
        assert_eq!(exit_code(false, true), None);
        assert_eq!(exit_code(true, false), None);
        assert_eq!(exit_code(true, true), Some(EXIT_CLOSED));
        assert_ne!(EXIT_CLOSED, 0);
    }

    #[test]
    fn the_last_window_closed_counts_whichever_window_it_was() {
        assert!(closed_last_window(None));
        // A programmatic exit: the app asked to leave, the person did not.
        for code in [0, EXIT_CLOSED, i32::MAX] {
            assert!(!closed_last_window(Some(code)), "{code}");
        }
    }

    #[test]
    fn the_unit_brings_the_app_back_except_for_that_exit() {
        let unit = unit_text("/usr/bin/micah");
        assert!(unit.contains("ExecStart=/usr/bin/micah\n"));
        assert!(unit.contains("Restart=always\n"));
        assert!(unit.contains(&format!("SuccessExitStatus={EXIT_CLOSED}\n")));
        assert!(unit.contains(&format!("RestartPreventExitStatus={EXIT_CLOSED}\n")));
        // 2 s after an isolated death, at most 30 s in a crash loop.
        assert!(unit.contains("RestartSec=2\n"));
        assert!(unit.contains("RestartSteps=4\n"));
        assert!(unit.contains("RestartMaxDelaySec=30\n"));
        // Only the unit's own process may speak to the manager.
        assert!(unit.contains("NotifyAccess=main\n"));
        // The person and a deploy must be able to stop the unit by hand.
        assert!(!unit.contains("RefuseManualStop"));
        // The app opens at the graphical login and leaves with it.
        let (head, install) = unit.split_once("[Install]").unwrap();
        assert!(head.contains("PartOf=graphical-session.target\n"));
        // No start rate limit: a limit once left the app dead for good.
        assert!(head.contains("StartLimitIntervalSec=0\n"));
        assert!(install.contains("WantedBy=graphical-session.target"));
    }

    #[test]
    fn a_path_with_a_space_is_quoted() {
        assert!(unit_text("/opt/Micah App/bin/micah")
            .contains("ExecStart=\"/opt/Micah App/bin/micah\"\n"));
    }

    #[test]
    fn the_owner_is_read_from_the_cgroup_line() {
        let base = "/user.slice/user-1000.slice/user@1000.service";
        assert_eq!(
            owner_of(&format!("{base}/app.slice/micah-renasce.service")),
            Owner::Renasce
        );
        assert_eq!(
            owner_of(&format!("{base}/app.slice/micah-app.service")),
            Owner::Legacy
        );
        // A unit of somebody else's: its rules, not ours.
        assert_eq!(
            owner_of(&format!("{base}/app.slice/outro.service")),
            Owner::OtherUnit
        );
        // Opened by the desktop: the scope gnome-shell put it in.
        assert_eq!(
            owner_of(&format!("{base}/app.slice/app-gnome-Micah-854013.scope")),
            Owner::Free
        );
        assert_eq!(
            owner_of(&format!("{base}/app.slice/tmux-spawn-1.scope")),
            Owner::Free
        );
        assert_eq!(
            owner_of("/user.slice/user-1000.slice/session-3.scope"),
            Owner::Free
        );
        // Directly under the manager is no unit at all.
        assert_eq!(owner_of(base), Owner::Free);
        assert_eq!(owner_of(""), Owner::Free);
    }

    #[test]
    fn only_an_opening_outside_the_unit_is_handed_over() {
        assert_eq!(
            launch_decision(true, Owner::Free, true, Some("inactive")),
            Launch::InPlace
        );
        assert_eq!(
            launch_decision(false, Owner::Renasce, true, Some("active")),
            Launch::InPlace
        );
        assert_eq!(
            launch_decision(false, Owner::OtherUnit, true, Some("inactive")),
            Launch::InPlace
        );
        assert_eq!(
            launch_decision(false, Owner::Free, false, Some("inactive")),
            Launch::InPlace
        );
        // No manager to ask: open as before.
        assert_eq!(
            launch_decision(false, Owner::Free, true, None),
            Launch::InPlace
        );
        // Already up under the unit: a second opening runs next to it, as before.
        assert_eq!(
            launch_decision(false, Owner::Free, true, Some("active")),
            Launch::InPlace
        );
        for state in ["inactive", "failed", "activating", "deactivating"] {
            assert_eq!(
                launch_decision(false, Owner::Free, true, Some(state)),
                Launch::Service,
                "{state}"
            );
        }
        // The old unit always hands over: two instances at one login become one.
        assert_eq!(
            launch_decision(false, Owner::Legacy, true, Some("active")),
            Launch::Service
        );
        assert_eq!(
            launch_decision(false, Owner::Legacy, true, Some("inactive")),
            Launch::Service
        );
        assert_eq!(
            launch_decision(false, Owner::Legacy, true, None),
            Launch::InPlace
        );
    }

    #[test]
    fn a_binary_that_will_move_is_never_written_into_the_unit() {
        assert!(stable_exe("/usr/bin/micah"));
        assert!(stable_exe("/opt/Micah App/bin/micah"));
        // An AppImage, and a binary replaced on disk while running.
        assert!(!stable_exe("/tmp/.mount_MicahXy12ab/usr/bin/micah"));
        assert!(!stable_exe("/usr/bin/micah (deleted)"));
        for path in [
            "/opt/a%b/micah",
            "/opt/a\"b/micah",
            "/opt/a'b/micah",
            "/opt/a\\b/micah",
            "/opt/a\nb/micah",
            "usr/bin/micah",
            "",
        ] {
            assert!(!stable_exe(path), "{path:?}");
        }
    }

    #[test]
    fn a_handoff_is_read_once_and_only_while_fresh() {
        let json = br#"{"dir":"/home/u/projeto","files":["/home/u/projeto/a.txt"],"cwd":"/home/u/projeto"}"#;
        let handoff = parse_handoff(json, Some(Duration::from_secs(29))).unwrap();
        assert_eq!(handoff.dir.as_deref(), Some("/home/u/projeto"));
        assert_eq!(handoff.files, ["/home/u/projeto/a.txt"]);
        // The opening is long gone.
        assert_eq!(parse_handoff(json, Some(Duration::from_secs(31))), None);
        assert_eq!(parse_handoff(json, None), None);
        // Nothing to carry.
        assert_eq!(
            parse_handoff(br#"{"dir":null,"files":[]}"#, Some(Duration::ZERO)),
            None
        );
        assert_eq!(parse_handoff(b"", Some(Duration::ZERO)), None);
        // Broken or mistyped: dropped, never guessed.
        assert_eq!(parse_handoff(b"{\"dir\":", Some(Duration::ZERO)), None);
        assert_eq!(
            parse_handoff(br#"{"dir":"/a","files":"b"}"#, Some(Duration::ZERO)),
            None
        );
        // Valid JSON, only too big: the limit is what refuses it.
        let huge = format!(
            "{{\"cwd\":\"/home/u/projeto{}\"}}",
            "/p".repeat(HANDOFF_MAX_BYTES / 2)
        );
        assert!(huge.len() > HANDOFF_MAX_BYTES);
        assert_eq!(parse_handoff(huge.as_bytes(), Some(Duration::ZERO)), None);
    }

    #[test]
    fn the_old_unit_is_ours_only_when_it_starts_this_executable() {
        let unit = "[Service]\nExecStart=/usr/bin/micah \nRestart=on-failure\n";
        assert!(legacy_is_ours(unit, "/usr/bin/micah"));
        // The same name starting something else is not ours to touch.
        assert!(!legacy_is_ours(unit, "/usr/local/bin/micah"));
        assert!(!legacy_is_ours(unit, "/usr/bin/micah-extra"));
        assert!(!legacy_is_ours("", "/usr/bin/micah"));
    }

    #[test]
    fn the_old_unit_lets_go_unless_it_restarts_on_every_exit() {
        assert!(legacy_lets_go(Some("on-failure")));
        assert!(legacy_lets_go(Some("no")));
        // Ending with 0 under `always` would bring the process right back.
        assert!(!legacy_lets_go(Some("always")));
        // Not known: stay where it is.
        assert!(!legacy_lets_go(None));
    }

    #[test]
    fn a_window_whose_content_is_gone_only_leaves_inside_the_unit() {
        // Elsewhere nobody would bring the app back: the window stays, as before.
        assert!(!web_death_exits(false));
        assert!(web_death_exits(true));
        // Never the code that means "closed at the window".
        assert_ne!(EXIT_WEB_PROCESS, EXIT_CLOSED);
    }

    #[test]
    fn the_window_process_death_is_wired_to_the_main_window() {
        let entry_point = include_str!("../lib.rs");
        assert!(entry_point.contains("connect_web_process_terminated("));
        assert!(entry_point.contains("renasce::web_process_ended("));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn the_old_unit_is_retired_only_while_a_target_still_wants_it() {
        let dir = tempfile::tempdir().unwrap();
        let wants = dir.path().join("graphical-session.target.wants");
        // Retired already, or never there: nothing to ask the manager.
        assert!(!linux::legacy_linked(dir.path()));
        std::fs::create_dir(&wants).unwrap();
        assert!(!linux::legacy_linked(dir.path()));
        std::fs::write(wants.join(LEGACY_SERVICE), "link").unwrap();
        assert!(linux::legacy_linked(dir.path()));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn the_reset_reaches_the_manager_socket() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notify.socket");
        let receiver = std::os::unix::net::UnixDatagram::bind(&path).unwrap();
        assert!(linux::notify(path.to_str().unwrap(), b"RESTART_RESET=1\n"));
        let mut buffer = [0u8; 32];
        let read = receiver.recv(&mut buffer).unwrap();
        assert_eq!(&buffer[..read], b"RESTART_RESET=1\n");
        // Nobody listening: failed quietly.
        let _ = std::fs::remove_file(&path);
        assert!(!linux::notify(path.to_str().unwrap(), b"RESTART_RESET=1\n"));
    }
}
