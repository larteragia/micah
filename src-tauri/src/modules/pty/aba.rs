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

use std::path::PathBuf;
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

fn tmux(args: &[&str]) -> std::io::Result<std::process::Output> {
    let Some(bin) = tmux_path() else {
        return Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "tmux binary not found",
        ));
    };
    let mut cmd = Command::new(bin);
    cmd.arg("-L").arg(SOCKET);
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

/// The user service that OWNS the aba tmux server: started from the session,
/// a tmux server lives in the desktop session's scope and dies with it
/// (measured 19/12 13:30:32 — a logout stopped `app-gnome-Micah-*.scope` and
/// every `tmux-spawn-*.scope`, killing the server and all tab sessions with
/// it). A `systemd --user` service puts the server under `user@1000.service`,
/// which survives session teardown; with linger it survives even with no
/// session at all. The backend writes and starts it best-effort before any
/// client spawn: when the service already owns the server this is a no-op
/// (`start-server` attaches to the live one).
const SERVICE_UNIT: &str = "\
[Unit]
Description=Micah aba tmux server (sessoes das abas do app sobrevivem ao fechamento)

[Service]
Type=oneshot
# `start-server` keeps a server alive with no sessions; never ExecStop: the
# server belongs to the user, not to this unit's lifecycle.
ExecStart=/usr/bin/tmux -L micah-aba -f %h/.cache/micah/tmux/abas.conf start-server
RemainAfterExit=yes

[Install]
WantedBy=default.target
";

static SERVICE_ENSURED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Write the unit and make sure the service is active. Best-effort: a box
/// without a systemd user manager (or with tmux absent) just keeps the old
/// session-scoped behaviour. Returns quietly; failures are logged once.
pub fn ensure_service() {
    if SERVICE_ENSURED.swap(true, std::sync::atomic::Ordering::Relaxed) {
        return;
    }
    #[cfg(unix)]
    {
        if std::env::var_os("MICAH_NO_TMUX").is_some() {
            return;
        }
        let home = match dirs::home_dir() {
            Some(h) => h,
            None => return,
        };
        let dir = home.join(".config").join("systemd").join("user");
        let unit = dir.join("micah-aba.service");
        if !dir.is_dir() && std::fs::create_dir_all(&dir).is_err() {
            log::info!("aba: sem ~/.config/systemd/user, server fica no scope da sessão");
            return;
        }
        let same = std::fs::read_to_string(&unit)
            .map(|existing| existing == SERVICE_UNIT)
            .unwrap_or(false);
        if !same && std::fs::write(&unit, SERVICE_UNIT).is_err() {
            log::warn!("aba: não escrevi {}", unit.display());
            return;
        }
        // Unit changed on disk: the manager needs a reload before start.
        let _ = std::process::Command::new("systemctl")
            .args(["--user", "daemon-reload"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
        match std::process::Command::new("systemctl")
            .args(["--user", "enable", "--now", "micah-aba.service"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
        {
            Ok(s) if s.success() => {
                log::info!("aba: server garantido pelo serviço de usuário micah-aba.service");
            }
            _ => {
                log::info!("aba: systemd --user indisponível, server fica no scope da sessão");
            }
        }
    }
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
    let name = session_name(key);
    // The dedicated socket comes FIRST: without it the client would land on
    // the user's default tmux server (or, with $TMUX still around, on whoever
    // launched the app) — measured live on 19/12, session born on the wrong
    // server and micah-aba never saw it.
    let mut out: Vec<String> = vec![
        "-L".into(),
        SOCKET.into(),
        "-f".into(),
        config.to_string_lossy().into_owned(),
    ];
    let exists = session_exists(key);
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
    let bin = tmux_path().ok_or_else(|| "tmux binary not found".to_string())?;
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
    fn client_command_carries_the_session_identity() {
        // ensure_config must succeed for the builder to run; run it first so
        // the test covers the same path as production.
        ensure_config().unwrap();
        let key = "d9b4e1aa-7c2b-4f6e-9a5d-3f8c1e2b4a70";
        let (program, args) = client_command(
            key,
            Some("/home/u/proj"),
            "/bin/bash",
            &["-i".to_string()],
        )
        .unwrap();
        assert!(program.ends_with("tmux"));
        let joined = args.join(" ");
        assert!(joined.starts_with("-L micah-aba -f "), "o cliente tem que nascer no socket dedicado: {joined}");
        assert!(joined.contains("new-session -A -s aba-d9b4e1aa"));
        assert!(joined.contains("-c /home/u/proj"));
        assert!(joined.contains("-- '/bin/bash' '-i'"));
        assert!(joined.contains("abas.conf"));
    }
}
