//! Bridge to another micah machine: ssh headless, the message travels on
//! stdin and the answer comes back as the final JSON envelope of
//! `claude -p --output-format json` (single object at stream end).
//! No user text ever lands in a command line argument.

use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use shared_child::SharedChild;

const MAX_RESULT_BYTES: usize = 256 * 1024;
const MAX_ERROR_TAIL: usize = 300;
const SSH_CONNECT_TIMEOUT: &str = "ConnectTimeout=10";
const SSH_BATCHMODE: &str = "BatchMode=yes";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PonteSide {
    name: String,
    host: String,
    user: String,
    port: String,
    cmd: String,
    timeout_ms: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PonteReply {
    result: String,
    session_id: Option<String>,

    is_error: bool,
}

/// The assembled argv + remote command, kept as one value so the argv test
/// the audit demanded locks the whole assembly in one place.
#[derive(Debug, PartialEq)]
pub struct PontePlan {
    pub argv: Vec<String>,
    pub remote_command: String,
}

/// Replaces `{cwd}` in the configured remote command with the single-quoted
/// path. The cmd author picks the shell syntax; bash and PowerShell 5.1
/// both read 'path' as a literal string. Without `{cwd}` (or with an unsafe
/// path) the call runs in the remote home, as configured.
pub fn build_remote_command(cmd: &str, remote_cwd: Option<&str>) -> String {
    match remote_cwd {
        Some(path) if is_safe_remote_cwd(path) => {
            cmd.replace("{cwd}", &format!("'{}'", path))
        }
        // A template that opted into {cwd} must still run when no rule
        // mapped: 'cd .' is a no-op wherever the ssh session landed.
        _ => cmd.replace("{cwd}", "'.'"),
    }
}

/// Rejects anything that could break out of the single-quoted remote cd
/// argument (bash or PowerShell 5.1). Mirrors isSafeRemoteCwd on the
/// frontend; both sides must agree or a hand-edited config could smuggle
/// shell syntax into the remote command.
pub fn is_safe_remote_cwd(path: &str) -> bool {
    !path.is_empty()
        && !path.chars().any(|c| {
            matches!(
                c,
                '\'' | '"'
                    | '`'
                    | '$'
                    | ';'
                    | '&'
                    | '|'
                    | '<'
                    | '>'
                    | '('
                    | ')'
                    | '!'
                    | '{'
                    | '}'
                    | '['
                    | ']'
                    | '\r'
                    | '\n'
                    | '\\'
                    | '*'
                    | '?'
            )
        })
}

fn valid_side(side: &PonteSide) -> Result<(), String> {
    if side.name.is_empty() {
        return Err("ponte: lado sem nome".into());
    }
    if side.host.is_empty() {
        return Err("ponte: lado sem host".into());
    }
    if side.cmd.is_empty() {
        return Err("ponte: lado sem cmd".into());
    }
    if side.timeout_ms == 0 {
        return Err("ponte: timeout invalido".into());
    }
    if side.port.is_empty() {
        return Ok(());
    }
    if !side.port.chars().all(|c| c.is_ascii_digit()) {
        return Err("ponte: porta invalida".into());
    }
    Ok(())
}

/// Raw result of one ssh run, before envelope interpretation.
struct RawRun {
    stdout: String,
    stderr: String,
    exit_code: Option<i32>,
    timed_out: bool,
}

fn drain_pipe<R: Read + Send + 'static>(
    pipe: R,
    cap: usize,
    sender: mpsc::Sender<Vec<u8>>,
) {
    thread::spawn(move || {
        let mut buf = vec![0u8; 8192];
        let mut out: Vec<u8> = Vec::new();
        let mut pipe = pipe;
        loop {
            match pipe.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if out.len() < cap {
                        let take = n.min(cap - out.len());
                        out.extend_from_slice(&buf[..take]);
                    }
                }
                Err(_) => break,
            }
        }
        let _ = sender.send(out);
    });
}

/// Runs one ssh invocation: message on stdin, output capped, force kill on
/// timeout. Modeled on shell::run_oneshot (SharedChild + watcher).
fn run_process(argv: &[&str], stdin_text: &str, timeout: Duration) -> Result<RawRun, String> {
    let mut cmd = Command::new(argv[0]);
    cmd.args(&argv[1..]);
    cmd.stdin(Stdio::piped());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let child = Arc::new(
        SharedChild::spawn(&mut cmd)
            .map_err(|e| format!("ponte: ssh indisponivel: {e}"))?,
    );
    let child_for_kill = Arc::clone(&child);
    let stdin_pipe = child
        .take_stdin()
        .ok_or_else(|| "ponte: ssh sem stdin".to_string())?;
    let stdout_pipe = child
        .take_stdout()
        .ok_or_else(|| "ponte: ssh sem stdout".to_string())?;
    let stderr_pipe = child
        .take_stderr()
        .ok_or_else(|| "ponte: ssh sem stderr".to_string())?;

    // stdin in its own thread: a slow remote must not block the drains, and
    // dropping the handle inside closes the pipe so the remote sees EOF.
    let stdin_text = stdin_text.to_string();
    thread::spawn(move || {
        let mut pipe = stdin_pipe;
        let _ = pipe.write_all(stdin_text.as_bytes());
        let _ = pipe.flush();
    });

    let (tx_out, rx_out) = mpsc::channel();
    let (tx_err, rx_err) = mpsc::channel();
    let (tx_done, rx_done) = mpsc::channel();
    drain_pipe(stdout_pipe, MAX_RESULT_BYTES, tx_out);
    drain_pipe(stderr_pipe, MAX_RESULT_BYTES, tx_err);
    {
        let child = Arc::clone(&child);
        thread::spawn(move || {
            let status = child.wait();
            let code = status.ok().and_then(|s| s.code());
            let _ = tx_done.send(code);
        });
    }

    let started = Instant::now();
    let mut exit_code = None;
    let mut timed_out = false;
    loop {
        if let Ok(code) = rx_done.recv_timeout(Duration::from_millis(50)) {
            exit_code = code;
            break;
        }
        if started.elapsed() > timeout {
            timed_out = true;
            let _ = child_for_kill.kill();
            break;
        }
    }

    let stdout = rx_out
        .recv_timeout(Duration::from_secs(3))
        .unwrap_or_default();
    let stderr = rx_err
        .recv_timeout(Duration::from_secs(3))
        .unwrap_or_default();
    let _ = child_for_kill.wait();
    Ok(RawRun {
        stdout: String::from_utf8_lossy(&stdout).into_owned(),
        stderr: String::from_utf8_lossy(&stderr).into_owned(),
        exit_code,
        timed_out,
    })
}

fn classify_exit255(stderr: &str) -> Option<String> {
    let s = stderr.to_lowercase();
    if s.contains("permission denied") || s.contains("publickey") || s.contains("authentication") {
        return Some("chave ssh recusada pelo lado de la".into());
    }
    if s.contains("connection refused")
        || s.contains("connection timed out")
        || s.contains("could not resolve hostname")
        || s.contains("no route to host")
        || s.contains("connection closed")
    {
        return Some("lado offline ou inalcancavel".into());
    }
    None
}

fn tail(s: &str, cap: usize) -> String {
    let mut chars: Vec<char> = s.chars().collect();
    if chars.len() <= cap {
        return s.to_string();
    }
    chars.drain(..chars.len() - cap);
    chars.into_iter().collect()
}

fn timed_out_message(seconds: u64) -> String {
    format!(
        "tempo esgotado ({seconds}s) - a resposta nao voltou no prazo",
    )
}

/// Interprets one run: a final JSON envelope wins, a plain-text stdout is
/// the fallback, everything else is an error with the stderr tail.
fn parse_reply(
    run: &RawRun,
    timeout_secs: u64,
    side_name: &str,
) -> Result<PonteReply, String> {
    if run.timed_out {
        return Err(format!(
            "{} (a sessao pode ter ficado la - veja o AI at Work de @{side_name})",
            timed_out_message(timeout_secs)
        ));
    }
    let trimmed = run.stdout.trim();
    if let Ok(env) = serde_json::from_str::<ClaudeResultEnvelope>(trimmed) {
        let kind_ok = env.kind.as_deref().is_none_or(|k| k == "result");
        if kind_ok {
            let result = truncate_chars(&env.result, MAX_RESULT_BYTES);
            return Ok(PonteReply {
                result,
                session_id: env.session_id,
                is_error: env.is_error.unwrap_or(false),
            });
        }
    }
    if run.exit_code != Some(0) {
        if run.exit_code == Some(255) {
            if let Some(reason) = classify_exit255(&run.stderr) {
                return Err(format!("ponte @{}: {reason}", side_name));
            }
        }
        let tail_text = tail(run.stderr.trim(), MAX_ERROR_TAIL);
        if tail_text.is_empty() {
            return Err(format!("ponte: ssh saiu com codigo {:?}", run.exit_code));
        }
        return Err(tail_text);
    }
    if trimmed.is_empty() {
        return Err("ponte: resposta vazia".into());
    }
    // A2: a silenciosidade do cap nao pode virar resposta falsa - um stdout
    // cortado no meio do envelope nao pode sair como texto "ok".
    if trimmed.len() >= MAX_RESULT_BYTES {
        return Err(
            "resposta excedeu o limite de 256KB - o resto ficou na sessao de la (AI at Work)".into(),
        );
    }
    Ok(PonteReply {
        result: truncate_chars(trimmed, MAX_RESULT_BYTES),
        session_id: None,
        is_error: false,
    })
}

fn truncate_chars(s: &str, cap: usize) -> String {
    if s.len() <= cap {
        return s.to_string();
    }
    s.chars().take(cap / 4).collect()
}

#[derive(Deserialize)]
struct ClaudeResultEnvelope {
    #[serde(rename = "type", default)]
    kind: Option<String>,
    #[serde(default)]
    result: String,
    #[serde(default)]
    session_id: Option<String>,
    #[serde(default)]
    is_error: Option<bool>,
}

fn build_ssh_argv(side: &PonteSide, remote_command: &str) -> Vec<String> {
    let mut argv = vec![
        "ssh".to_string(),
        "-o".to_string(),
        SSH_BATCHMODE.to_string(),
        "-o".to_string(),
        SSH_CONNECT_TIMEOUT.to_string(),
    ];
    if !side.port.is_empty() {
        argv.push("-p".to_string());
        argv.push(side.port.clone());
    }
    let dest = if side.user.is_empty() {
        side.host.clone()
    } else {
        format!("{}@{}", side.user, side.host)
    };
    argv.push(dest);
    argv.push(remote_command.to_string());
    argv
}

/// The bridge entry: validate, assemble, run, interpret. Runs on a blocking
/// thread (tauri async commands must not block the runtime).
#[tauri::command]
pub async fn ponte_send(
    side: PonteSide,
    remote_cwd: Option<String>,
    message: String,
) -> Result<PonteReply, String> {
    valid_side(&side)?;
    if message.is_empty() {
        return Err("ponte: mensagem vazia".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let cwd = remote_cwd
            .as_deref()
            .filter(|p| is_safe_remote_cwd(p));
        let remote_command = build_remote_command(&side.cmd, cwd);
        let argv = build_ssh_argv(&side, &remote_command);
        let argv_refs: Vec<&str> = argv.iter().map(String::as_str).collect();
        let run = run_process(&argv_refs, &message, Duration::from_millis(side.timeout_ms))?;
        parse_reply(&run, side.timeout_ms / 1000, &side.name)
    })
    .await
    .map_err(|e| format!("ponte: falha interna: {e}"))?
}


#[cfg(test)]
mod tests {
    use super::*;

    fn side(port: &str) -> PonteSide {
        PonteSide {
            name: "laptop".into(),
            host: "100.64.0.10".into(),
            user: "Usuario".into(),
            port: port.into(),
            cmd: "micah flash -p --output-format json".into(),
            timeout_ms: 120_000,
        }
    }

    #[test]
    fn argv_carries_no_message_and_has_fixed_shape() {
        let s = side("2222");
        let remote = build_remote_command(&s.cmd, None);
        let argv = build_ssh_argv(&s, &remote);
        let joined = argv.join(" ");
        assert_eq!(
            argv,
            vec![
                "ssh",
                "-o",
                "BatchMode=yes",
                "-o",
                "ConnectTimeout=10",
                "-p",
                "2222",
                "Usuario@100.64.0.10",
                "micah flash -p --output-format json",
            ]
        );
        assert!(!joined.contains("PONG"));
        assert!(!joined.contains("mensagem"));
    }

    #[test]
    fn argv_without_port_has_no_dash_p() {
        let mut s = side("");
        s.port = String::new();
        let argv = build_ssh_argv(&s, "cmd");
        assert!(!argv.contains(&"-p".to_string()));
        assert_eq!(argv[5], "Usuario@100.64.0.10");
    }

    #[test]
    fn remote_command_quotes_and_replaces_cwd() {
        assert_eq!(
            build_remote_command("cd {cwd} && micah -p", Some("/home/u/proj")),
            "cd '/home/u/proj' && micah -p"
        );
        assert_eq!(
            build_remote_command("Set-Location {cwd}; micah -p", Some("C:/Users/u/proj")),
            "Set-Location 'C:/Users/u/proj'; micah -p"
        );
        assert_eq!(build_remote_command("micah -p", Some("/x")), "micah -p");
        assert_eq!(
            build_remote_command("cd {cwd} && micah -p", None),
            "cd '.' && micah -p"
        );
        assert_eq!(build_remote_command("micah -p", None), "micah -p");
    }

    #[test]
    fn unsafe_cwd_never_reaches_the_command() {
        assert_eq!(
            build_remote_command("cd {cwd} && micah -p", Some("/home/a'b")),
            "cd '.' && micah -p"
        );
        assert!(!is_safe_remote_cwd("$(boom)"));
        assert!(!is_safe_remote_cwd("a\nb"));
        assert!(is_safe_remote_cwd("C:/Users/Usuario/ProjetoA"));
    }

    #[test]
    fn side_validation_rejects_the_broken_shapes() {
        assert!(valid_side(&side("2222")).is_ok());
        let mut s = side("2222");
        s.host = String::new();
        assert!(valid_side(&s).is_err());
        let mut s = side("2222");
        s.port = "22x".into();
        assert!(valid_side(&s).is_err());
        let mut s = side("2222");
        s.timeout_ms = 0;
        assert!(valid_side(&s).is_err());
        let mut s = side("");
        s.timeout_ms = 0;
        assert!(valid_side(&s).is_err());
    }

    fn envelope_stdout(result: &str, session: Option<&str>, is_error: bool) -> String {
        let session_json = session
            .map(|s| format!("\"{s}\""))
            .unwrap_or_else(|| "null".into());
        format!(
            "{{\"type\":\"result\",\"result\":\"{result}\",\"session_id\":{session_json},\"is_error\":{is_error}}}"
        )
    }

    #[test]
    fn envelope_parses_to_reply() {
        let run = RawRun {
            stdout: envelope_stdout("PONG ponte", Some("abc-123"), false),
            stderr: String::new(),
            exit_code: Some(0),
            timed_out: false,
        };
        let reply = parse_reply(&run, 120, "laptop").expect("envelope");
        assert_eq!(reply.result, "PONG ponte");
        assert_eq!(reply.session_id.as_deref(), Some("abc-123"));
        assert!(!reply.is_error);
    }

    #[test]
    fn envelope_is_error_surfaces_as_reply_error() {
        let run = RawRun {
            stdout: envelope_stdout("boom", None, true),
            stderr: String::new(),
            exit_code: Some(0),
            timed_out: false,
        };
        let reply = parse_reply(&run, 120, "laptop").expect("envelope");
        assert!(reply.is_error);
        assert_eq!(reply.result, "boom");
    }

    #[test]
    fn plain_stdout_is_the_fallback_result() {
        let run = RawRun {
            stdout: "PONG cru\n".into(),
            stderr: String::new(),
            exit_code: Some(0),
            timed_out: false,
        };
        let reply = parse_reply(&run, 120, "laptop").expect("raw");
        assert_eq!(reply.result, "PONG cru");
        assert!(reply.session_id.is_none());
    }

    #[test]
    fn failure_without_envelope_brings_the_stderr_tail() {
        let run = RawRun {
            stdout: String::new(),
            stderr: "Permission denied (publickey).\n".into(),
            exit_code: Some(255),
            timed_out: false,
        };
        let err = parse_reply(&run, 120, "laptop").unwrap_err();
        assert!(err.contains("chave ssh recusada"));
    }

    #[test]
    fn timeout_brings_the_far_side_hint() {
        let run = RawRun {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: None,
            timed_out: true,
        };
        let err = parse_reply(&run, 120, "laptop").unwrap_err();
        assert!(err.contains("tempo esgotado"));
        assert!(err.contains("AI at Work de @laptop"));
    }

    #[test]
    fn capped_non_envelope_stdout_does_not_lie() {
        let big = "x".repeat(256 * 1024);
        let run = RawRun {
            stdout: big,
            stderr: String::new(),
            exit_code: Some(0),
            timed_out: false,
        };
        let err = parse_reply(&run, 120, "laptop").unwrap_err();
        assert!(err.contains("256KB"));
    }

    #[test]
    fn wrong_envelope_type_falls_back() {
        let run = RawRun {
            stdout: "{\"type\":\"system\",\"result\":\"x\"}".into(),
            stderr: String::new(),
            exit_code: Some(0),
            timed_out: false,
        };
        let reply = parse_reply(&run, 120, "laptop").expect("raw");
        assert!(reply.session_id.is_none());
    }

    #[cfg(unix)]
    #[test]
    fn run_process_kills_on_timeout() {
        let run = run_process(
            &["/bin/sh", "-c", "sleep 5; echo late"],
            "",
            Duration::from_millis(300),
        )
        .expect("run");
        assert!(run.timed_out);
        assert_ne!(run.exit_code, Some(0));
    }

    #[cfg(unix)]
    #[test]
    fn run_process_carries_stdin_to_the_remote() {
        let run = run_process(&["/bin/sh", "-c", "cat"], "texto utf8 çãé\n", Duration::from_secs(5))
            .expect("run");
        assert_eq!(run.stdout.trim_end(), "texto utf8 çãé");
        assert_eq!(run.exit_code, Some(0));
    }
}
