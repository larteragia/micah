//! Resuming a conversation in a tab with nobody at the keyboard.
//!
//! The backend does it because only it can read what is true at the moment
//! of each keystroke: the transcript (which bank, which folder, how the last
//! turn ended) and the pane's own screen. Nothing is typed on faith. The
//! command puts the CLI in the anchor's bank or is not typed at all, and a
//! screen that is not one of the known ones gets no key.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde::Serialize;

use super::aba;
use super::agent_detect::is_uuid;
use super::claude_proc::{ClaudeProcess, claude_in_aba, proc_args};
use crate::modules::fs::claude_session::{
    SessionEnd, home_default_dir, probe_session, transcript_roots,
};

/// What the resume types when the last turn was cut. A constant: no text
/// read from disk ever reaches a shell.
pub const NUDGE: &str = "A sessão foi interrompida (o app fechou ou a máquina reiniciou). \
Continue exatamente de onde parou a tarefa em andamento, conferindo antes o estado real dos \
arquivos e processos.";

/// How long the shepherd watches one resume, how often, how long it waits
/// for the shell prompt and for the CLI to show up.
const WATCH: Duration = Duration::from_secs(120);
const TICK: Duration = Duration::from_millis(700);
const PROMPT_WAIT: Duration = Duration::from_secs(8);
const CLI_WAIT: Duration = Duration::from_secs(15);
/// Two answers cannot land closer than this, and no screen is answered
/// more times than this.
const ANSWER_GAP: Duration = Duration::from_millis(1200);
const ANSWER_MAX: u8 = 3;

const SHELLS: [&str; 6] = ["bash", "zsh", "fish", "sh", "dash", "ksh"];
/// How a shell prompt ends when nothing is typed after it.
const PROMPT_END: [char; 5] = ['$', '%', '#', '❯', '»'];

// ---- pure: the screen ----

/// What the pane shows, read from its text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Screen {
    /// "Trust this folder?": the cursor starts on "No, exit".
    Trust,
    /// First run of a config: the text style choice.
    Theme,
    /// First run of a config: the security notes.
    Notes,
    /// Bypass mode warning: the cursor starts on "No, exit".
    BypassWarning,
    /// "Make auto mode your default?": the cursor starts on "Yes".
    AutoModeDefault,
    /// The input box is drawn and empty, nothing is running.
    Ready,
    /// The model is working.
    Busy,
    /// A permission question or any other choice: a human's call.
    Question,
    /// The bank has no credentials for this launch.
    NotLoggedIn,
    Unknown,
}

/// One printable character of the screen and whether it is shown faint or
/// reversed: a suggestion ghost or the cursor block, not something typed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Shown(char, bool);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Line {
    /// What a person reads.
    pub text: String,
    /// Same characters, same order, with what the style says about them.
    shown: Vec<Shown>,
}

/// The pane's visible screen: tmux prints exactly the rows of the pane,
/// trailing blanks trimmed, so a row's index is the cursor's row.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Capture {
    pub lines: Vec<Line>,
}

impl Capture {
    pub fn new(raw: &str) -> Self {
        Capture {
            lines: raw
                .split('\n')
                .map(|l| parse_line(l.trim_end_matches('\r')))
                .collect(),
        }
    }

    pub fn text(&self) -> String {
        self.lines
            .iter()
            .map(|l| l.text.as_str())
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// The last row that shows something, with its index.
    pub fn last_shown(&self) -> Option<(usize, &str)> {
        self.lines
            .iter()
            .enumerate()
            .rev()
            .find(|(_, l)| !l.text.trim().is_empty())
            .map(|(i, l)| (i, l.text.as_str()))
    }

    /// Whether a row shows the choice under the cursor.
    pub fn cursor_on(&self, choice: &str) -> bool {
        self.lines
            .iter()
            .any(|l| l.text.trim_start().starts_with(&format!("❯ {choice}")))
    }

    /// The input box is empty: the CLI's prompt shows and everything after
    /// it is a suggestion ghost (faint) or the cursor (reversed), never a
    /// character the person typed.
    pub fn input_box_empty(&self) -> bool {
        let Some(line) = self
            .lines
            .iter()
            .rev()
            .find(|l| l.text.trim_start().starts_with('❯'))
        else {
            return false;
        };
        let mut after_prompt = false;
        for shown in &line.shown {
            if !after_prompt {
                after_prompt = shown.0 == '❯';
                continue;
            }
            if shown.0.is_whitespace() {
                continue;
            }
            // Faint or reversed: a ghost, or the cursor over a ghost.
            if !shown.1 {
                return false;
            }
        }
        after_prompt
    }
}

/// Strip the escape sequences of one styled row, remembering which
/// characters are dim or reversed. Only SGR is interpreted; every other
/// sequence is dropped.
fn parse_line(line: &str) -> Line {
    let mut text = String::new();
    let mut shown = Vec::new();
    let mut faint = false;
    let mut reversed = false;
    let mut chars = line.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch != '\x1b' {
            text.push(ch);
            shown.push(Shown(ch, faint || reversed));
            continue;
        }
        match chars.next() {
            Some('[') => {
                let mut params = String::new();
                for next in chars.by_ref() {
                    if ('@'..='~').contains(&next) {
                        break;
                    }
                    params.push(next);
                }
                for param in params.split(';') {
                    match param.parse::<u8>() {
                        Ok(0) | Ok(21) | Ok(22) => faint = false,
                        Ok(2) => faint = true,
                        Ok(27) => reversed = false,
                        Ok(7) => reversed = true,
                        _ => {}
                    }
                    if param.is_empty() {
                        faint = false;
                        reversed = false;
                    }
                }
            }
            // A two-byte tail, such as a charset designation: gone with it.
            Some(_) => {
                chars.next();
            }
            None => break,
        }
    }
    Line { text, shown }
}

/// The CLI's own prompt: a row that opens with its marker and is not the
/// cursor of one of the known screens. While it is on show, nothing that
/// reads like a dialog is one: it is the conversation scrolling by (a
/// resumed session often prints the very words of these screens).
fn input_box_present(capture: &Capture) -> bool {
    const CURSOR: [&str; 6] = [
        "❯ No, exit",
        "❯ ✔ ",
        "❯ Yes, I trust this folder",
        "❯ Yes, I accept",
        "❯ Yes, set auto mode as my default permission mode",
        "❯ No, keep bypass permissions",
    ];
    capture.lines.iter().any(|line| {
        let text = line.text.trim_start();
        text.starts_with('❯') && !CURSOR.iter().any(|cursor| text.starts_with(cursor))
    })
}

/// A numbered choice under the cursor: a permission question. The CLI asks
/// with one of these; the conversation never prints a row that opens so.
fn question_is_showing(capture: &Capture) -> bool {
    capture.lines.iter().any(|line| {
        let text = line.text.trim_start();
        let mut chars = text.chars();
        chars.next() == Some('❯')
            && chars.next() == Some(' ')
            && chars.next().is_some_and(|c| c.is_ascii_digit())
            && chars.next() == Some('.')
    })
}

pub fn classify(capture: &Capture) -> Screen {
    let text = capture.text();
    let has = |needle: &str| text.contains(needle);
    let dialog = !input_box_present(capture);
    if dialog && has("Trust this folder?") && has("Yes, I trust this folder") {
        Screen::Trust
    } else if dialog && has("Choose the text style that looks best with your terminal") {
        Screen::Theme
    } else if dialog && has("Security notes:") && has("Press Enter to continue") {
        Screen::Notes
    } else if dialog
        && has("WARNING: Claude Code running in Bypass Permissions mode")
        && has("Yes, I accept")
    {
        Screen::BypassWarning
    } else if dialog
        && has("Make auto mode your default permission mode?")
        && has("No, keep bypass permissions")
    {
        Screen::AutoModeDefault
    } else if capture
        .last_shown()
        .is_some_and(|(_, last)| last.contains("Not logged in"))
    {
        Screen::NotLoggedIn
    } else if question_is_showing(capture) {
        Screen::Question
    } else if has("esc to interrupt") {
        Screen::Busy
    } else if capture.input_box_empty() {
        Screen::Ready
    } else {
        Screen::Unknown
    }
}

/// A shell prompt with nothing typed after it and no job in front: the only
/// place a command may be typed. A shell just born (no history, one row) is
/// read by the cursor alone; an older one has to end like a prompt.
pub fn shell_is_idle(command: &str, history: u32, capture: &Capture, cursor: (usize, usize)) -> bool {
    if !SHELLS.contains(&command) {
        return false;
    }
    let Some((row, line)) = capture.last_shown() else {
        return false;
    };
    if row != cursor.1 {
        return false;
    }
    let ends_like_prompt = line.chars().last().is_some_and(|c| PROMPT_END.contains(&c));
    if !ends_like_prompt {
        return false;
    }
    let width = line.chars().count();
    // tmux trims the prompt's trailing blank, so the cursor sits one past it.
    // A shell just born has nobody typing in it, and a prompt narrower than
    // the pane once was wraps and leaves the cursor anywhere past its end.
    if history == 0 {
        return cursor.0 >= width;
    }
    cursor.0 == width || cursor.0 == width + 1
}

// ---- pure: the command ----

/// A launcher path is typed inside single quotes, so it may only carry what
/// needs no escaping. It comes from `/proc` and from disk, both untrusted.
pub fn plain_path(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 4096
        && path.starts_with('/')
        && !path.contains("..")
        && path
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '_' | '-'))
}

/// The command that resumes `session_id` in the bank its transcript lives
/// in, or `None` when the bank cannot be matched:
/// - a launcher learned from the live process re-establishes the bank (and
///   the provider that only it knows about);
/// - the default bank is the one `claude` uses with `CLAUDE_CONFIG_DIR`
///   unset, which is why the variable is removed rather than pointed at it;
/// - any other bank without a launcher gets no keystroke.
pub fn resume_command(
    bank: &str,
    default_bank: Option<&str>,
    launcher: Option<&str>,
    session_id: &str,
    bypass: bool,
) -> Option<String> {
    if !is_uuid(session_id) {
        return None;
    }
    let flag = if bypass {
        " --dangerously-skip-permissions"
    } else {
        ""
    };
    if let Some(path) = launcher.filter(|p| plain_path(p)) {
        Some(format!("'{path}'{flag} --resume {session_id}"))
    } else if default_bank == Some(bank) {
        Some(format!(
            "env -u CLAUDE_CONFIG_DIR claude{flag} --resume {session_id}"
        ))
    } else {
        None
    }
}

/// The words that start a NEW conversation in the bank a resume of that bank
/// would land in: `resume_command` without `--resume` (emenda HA do card 7).
/// The launcher learned for the bank re-establishes it; the default bank is
/// plain `claude` with `CLAUDE_CONFIG_DIR` unset; any other bank without a
/// launcher gets no keystroke, exactly as a resume does.
pub fn new_conversation_command(
    bank: &str,
    default_bank: Option<&str>,
    launcher: Option<&str>,
) -> Option<String> {
    if let Some(path) = launcher.filter(|p| plain_path(p)) {
        Some(format!("'{path}'"))
    } else if default_bank == Some(bank) {
        Some("env -u CLAUDE_CONFIG_DIR claude".to_string())
    } else {
        None
    }
}

/// One process as `/proc` shows it: who launched it and with which words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Proc {
    pub pid: u32,
    pub ppid: u32,
    pub args: Vec<String>,
}

fn base(arg: &str) -> &str {
    arg.trim_matches('"')
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
}

/// The script the CLI was started through: the nearest ancestor that is a
/// shell running a script file. A wrapper ends in `exec claude`, so it is
/// gone from the tree and only the script above it is left to be found.
pub fn launcher_of(table: &[Proc], claude_pid: u32) -> Option<String> {
    let mut pid = claude_pid;
    let mut seen = HashSet::new();
    for _ in 0..8 {
        if !seen.insert(pid) {
            return None;
        }
        let row = table.iter().find(|r| r.pid == pid)?;
        let args = &row.args;
        if args.len() >= 2 && SHELLS.contains(&base(&args[0])) && plain_path(&args[1]) {
            return Some(args[1].clone());
        }
        if row.ppid == 0 {
            return None;
        }
        pid = row.ppid;
    }
    None
}

// ---- the registry of launchers ----

fn registry_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".cache").join("micah").join("abas").join("launchers.json"))
}

/// Bank to launcher, as learned from live processes. A cache: anything that
/// no longer passes is dropped and learned again.
pub fn load_registry(text: &str) -> HashMap<String, String> {
    serde_json::from_str::<HashMap<String, String>>(text)
        .unwrap_or_default()
        .into_iter()
        .filter(|(bank, path)| plain_path(bank) && plain_path(path))
        .collect()
}

/// The file is usable as a launcher: a regular, executable file of this
/// user that nobody else can write, small enough to be a script.
fn launcher_usable(path: &str) -> bool {
    if !plain_path(path) {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let Ok(meta) = std::fs::symlink_metadata(path) else {
            return false;
        };
        !meta.file_type().is_symlink()
            && meta.is_file()
            && meta.uid() == unsafe { libc::getuid() }
            && meta.mode() & 0o022 == 0
            && meta.mode() & 0o111 != 0
            && meta.len() <= 1024 * 1024
    }
    #[cfg(not(unix))]
    {
        false
    }
}

/// Remember which launcher starts the CLI in a bank, from the process
/// itself. Returns whether the registry changed.
pub fn learn(
    registry: &mut HashMap<String, String>,
    table: &[Proc],
    claude_pid: u32,
    bank: &str,
) -> bool {
    if !plain_path(bank) || registry.get(bank).is_some_and(|p| launcher_usable(p)) {
        return false;
    }
    let Some(found) = launcher_of(table, claude_pid).filter(|p| launcher_usable(p)) else {
        return false;
    };
    if registry.get(bank) == Some(&found) {
        return false;
    }
    registry.insert(bank.to_string(), found);
    true
}

fn read_registry() -> HashMap<String, String> {
    std::fs::read_to_string(registry_path().unwrap_or_default())
        .map(|t| load_registry(&t))
        .unwrap_or_default()
}

fn save_registry(registry: &HashMap<String, String>) {
    let Some(path) = registry_path() else {
        return;
    };
    let Some(dir) = path.parent() else {
        return;
    };
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    let tmp = path.with_extension("json.__micah_tmp__");
    let body = serde_json::to_string(registry).unwrap_or_default();
    if std::fs::write(&tmp, body).is_ok() {
        let _ = std::fs::rename(&tmp, &path);
    }
}

/// Learn, from every live Claude of the tabs, which script starts the CLI
/// in each bank. Runs with the status the panel polls anyway.
pub fn remember_launchers(claudes: &[(String, ClaudeProcess)]) {
    let table: Vec<Proc> = proc_args()
        .into_iter()
        .map(|(pid, ppid, args)| Proc { pid, ppid, args })
        .collect();
    let mut registry = read_registry();
    let mut learned: Vec<String> = Vec::new();
    for (_, claude) in claudes {
        let Some(bank) = claude.config_dir.as_deref() else {
            continue;
        };
        if learn(&mut registry, &table, claude.pid, bank) {
            learned.push(format!("{bank} -> {}", registry[bank]));
        }
    }
    if learned.is_empty() {
        return;
    }
    save_registry(&registry);
    log::info!("retomar: launchers aprendidos: {}", learned.join("; "));
}

// ---- live: tmux and /proc (unix) ----

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pane {
    pub command: String,
    pub cursor: (usize, usize),
    pub history: u32,
}

#[cfg(unix)]
fn pane(key: &str) -> Option<Pane> {
    let out = aba::tmux(&[
        "display-message",
        "-p",
        "-t",
        &aba::session_name(key),
        "#{pane_current_command}\t#{cursor_x}\t#{cursor_y}\t#{history_size}",
    ])
    .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut parts = text.trim().split('\t');
    let command = parts.next()?.trim().to_string();
    let cursor = (
        parts.next()?.trim().parse().ok()?,
        parts.next()?.trim().parse().ok()?,
    );
    let history = parts.next()?.trim().parse().ok()?;
    Some(Pane {
        command,
        cursor,
        history,
    })
}

#[cfg(unix)]
fn capture(key: &str) -> Option<Capture> {
    let out = aba::tmux(&["capture-pane", "-p", "-e", "-t", &aba::session_name(key)]).ok()?;
    if !out.status.success() {
        return None;
    }
    Some(Capture::new(&String::from_utf8_lossy(&out.stdout)))
}

#[cfg(unix)]
fn send(args: &[&str]) -> bool {
    aba::tmux(args)
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// Keys are typed literally and `Enter` is always its own key: glued to the
/// text it does not submit in the CLI (measured in 0.8.25).
#[cfg(unix)]
fn type_in(key: &str, text: &str) -> bool {
    let name = aba::session_name(key);
    send(&["send-keys", "-t", &name, "-l", "--", text])
        && send(&["send-keys", "-t", &name, "Enter"])
}

#[cfg(unix)]
fn press(key: &str, key_name: &str) -> bool {
    send(&["send-keys", "-t", &aba::session_name(key), key_name])
}

#[cfg(unix)]
fn sleep(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}

/// How long a key's effect takes to reach the screen, when it has to be
/// read before the next key.
#[cfg(unix)]
const KEY_SETTLE: u64 = 250;

// ---- the answer ----

/// What a screen may be answered with. Each flag is decided by the caller
/// from facts it read, never from the screen alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Allow {
    /// The conversation already ran in this folder: trusting it again is
    /// the person's own earlier decision.
    pub trust: bool,
    /// The CLI names the anchor this resume typed.
    pub ours: bool,
    /// The transcript was already in bypass: the flag came from there.
    pub bypass: bool,
}

/// Which key answers which known screen. `None` for anything else: a
/// question is a human's, and an unknown screen is left alone.
pub fn answer_to(screen: Screen, allow: Allow) -> Option<&'static str> {
    match screen {
        Screen::Trust if allow.trust => Some("trust"),
        Screen::Theme | Screen::Notes if allow.ours => Some("first-run"),
        Screen::BypassWarning if allow.bypass => Some("bypass"),
        Screen::AutoModeDefault if allow.bypass => Some("auto-default"),
        _ => None,
    }
}

/// Answer one known screen. The screens whose way out is the default
/// ("No, exit") get the cursor read on the way in before Enter means yes.
#[cfg(unix)]
fn give(key: &str, which: &'static str, shown: &Capture) {
    let tag = &key[..8.min(key.len())];
    let mut enter = false;
    match which {
        "first-run" => enter = true,
        "trust" | "bypass" | "auto-default" => {
            let choice = match which {
                "trust" => "Yes, I trust this folder",
                "bypass" => "Yes, I accept",
                _ => "No, keep bypass permissions",
            };
            if shown.cursor_on(choice) {
                enter = true;
            } else {
                press(key, "Down");
                sleep(KEY_SETTLE);
                // Read again before Enter means yes: on a screen that did
                // not move, Enter is the way out ("No, exit").
                enter = capture(key).is_some_and(|after| {
                    let on_choice = after.cursor_on(choice);
                    if !on_choice {
                        log::info!(
                            "retomar[{tag}]: o cursor nao chegou em '{choice}', Enter nao foi digitado"
                        );
                    }
                    on_choice
                });
            }
        }
        _ => {}
    }
    if enter {
        press(key, "Enter");
    }
    log::info!("retomar[{tag}]: tela respondida: {which} (enter={enter})");
}

// ---- the shepherd ----

struct Job {
    key: String,
    session: String,
    command: String,
    transcript_cwd: Option<String>,
    end: SessionEnd,
}

static IN_FLIGHT: std::sync::Mutex<Option<HashSet<String>>> = std::sync::Mutex::new(None);

fn claim(key: &str) -> bool {
    let mut guard = IN_FLIGHT.lock().unwrap_or_else(|p| p.into_inner());
    guard
        .get_or_insert_with(HashSet::new)
        .insert(key.to_string())
}

fn release(key: &str) {
    if let Some(set) = IN_FLIGHT
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .as_mut()
    {
        set.remove(key);
    }
}

fn tag(key: &str) -> &str {
    &key[..8.min(key.len())]
}

/// Everything one resume needs, read at this moment from the transcript
/// and the registry. `None` is a resume that must not be typed, with the
/// reason for the log.
fn job_for(key: &str, session: &str) -> Result<Option<Job>, String> {
    let home = dirs::home_dir().ok_or("could not resolve home dir")?;
    let probe = probe_session(&transcript_roots(&home), session);
    if !probe.alive {
        log::info!("retomar[{}]: ancora {} sem transcript, nada digitado", tag(key), &session[..8]);
        return Ok(None);
    }
    let bank = probe.config_dir.unwrap_or_default();
    let launcher = read_registry()
        .get(&bank)
        .filter(|p| launcher_usable(p))
        .cloned();
    let bypass = probe.permission_mode.as_deref() == Some("bypassPermissions");
    let Some(command) = resume_command(
        &bank,
        home_default_dir().as_deref(),
        launcher.as_deref(),
        session,
        bypass,
    ) else {
        log::info!(
            "retomar[{}]: ancora {} no banco {bank} sem launcher aprendido, nada digitado",
            tag(key),
            &session[..8]
        );
        return Ok(None);
    };
    Ok(Some(Job {
        key: key.to_string(),
        session: session.to_string(),
        command,
        transcript_cwd: probe.cwd,
        end: probe.end,
    }))
}

/// What the shepherd ended with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum End {
    /// The aba session is gone or answers nothing.
    SessionGone,
    /// No idle shell prompt to type into, or something else in front.
    PaneBusy,
    /// The CLI is at its prompt, empty.
    Resumed,
    /// The CLI was told to continue the cut turn.
    Nudged,
    /// The command was typed and the CLI never showed up in the pane.
    NoCli,
    /// A question only a human answers is on show.
    WaitingHuman,
    /// The bank has no credentials for this launch.
    NotLoggedIn,
    /// Nothing conclusive before the watch ran out.
    TimedOut,
}

impl End {
    fn name(self) -> &'static str {
        match self {
            End::SessionGone => "sessao sumiu",
            End::PaneBusy => "painel ocupado, nada digitado",
            End::Resumed => "retomada, prompt pronto",
            End::Nudged => "retomada e nudge digitado",
            End::NoCli => "claude nao apareceu no painel",
            End::WaitingHuman => "pergunta na tela, esperando humano",
            End::NotLoggedIn => "banco sem credencial (Not logged in)",
            End::TimedOut => "tempo de observacao esgotado",
        }
    }
}

/// One resume, start to finish, in its own thread.
#[cfg(unix)]
fn shepherd(job: Job) -> End {
    let started = Instant::now();
    let end = watch(&job, started);
    log::info!(
        "retomar[{}]: {}, {} ms",
        tag(&job.key),
        end.name(),
        started.elapsed().as_millis()
    );
    release(&job.key);
    end
}

#[cfg(unix)]
fn watch(job: &Job, started: Instant) -> End {
    let key = job.key.as_str();
    // 1. an idle shell prompt to type into. The client of a tab just opened
    //    takes a moment to create its session: until it answers, wait.
    let prompt_deadline = Instant::now() + PROMPT_WAIT;
    let typed = loop {
        if let (Some(pane), Some(capture)) = (pane(key), capture(key)) {
            if pane.command == "claude" || claude_in_aba(key).is_some() {
                // Somebody already started it, or the pane is not a shell's.
                return End::PaneBusy;
            }
            if shell_is_idle(&pane.command, pane.history, &capture, pane.cursor) {
                break true;
            }
        }
        if Instant::now() >= prompt_deadline {
            break false;
        }
        sleep(300);
    };
    if !typed {
        return if aba::session_exists(key) {
            End::PaneBusy
        } else {
            End::SessionGone
        };
    }
    if !type_in(key, &job.command) {
        return End::SessionGone;
    }
    log::info!(
        "retomar[{}]: retomada digitada, {} ms",
        tag(key),
        started.elapsed().as_millis()
    );
    // 2. watch the screens
    let deadline = Instant::now() + WATCH;
    let mut cli_deadline = Instant::now() + CLI_WAIT;
    let mut answered: HashMap<&'static str, u8> = HashMap::new();
    let mut last_answer = Instant::now() - ANSWER_GAP;
    let mut seen_cli = false;
    loop {
        if Instant::now() >= deadline {
            return End::TimedOut;
        }
        sleep(TICK.as_millis() as u64);
        let Some(capture) = capture(key) else {
            return End::SessionGone;
        };
        let cli = claude_in_aba(key);
        let ours = cli
            .as_ref()
            .is_some_and(|c| c.session.as_deref() == Some(job.session.as_str()));
        let pane_cwd = aba::pane_path(key);
        let screen = classify(&capture);
        let allow = Allow {
            trust: ours
                && job
                    .transcript_cwd
                    .as_deref()
                    .zip(pane_cwd.as_deref())
                    .is_some_and(|(a, b)| a == b),
            ours,
            bypass: job.command.contains("--dangerously-skip-permissions"),
        };
        if ours && !seen_cli {
            seen_cli = true;
            cli_deadline = Instant::now() + CLI_WAIT;
        }
        if let Some(which) = answer_to(screen, allow) {
            let count = answered.entry(which).or_default();
            if *count < ANSWER_MAX && last_answer.elapsed() >= ANSWER_GAP {
                *count += 1;
                last_answer = Instant::now();
                give(key, which, &capture);
            }
        } else {
            match screen {
                Screen::NotLoggedIn => return End::NotLoggedIn,
                Screen::Question => return End::WaitingHuman,
                Screen::Ready if ours => {
                    // The anchor's turn was cut: tell it to go on. Once.
                    if job.end == SessionEnd::InTask && !type_in(key, NUDGE) {
                        return End::SessionGone;
                    }
                    return if job.end == SessionEnd::InTask {
                        log::info!("retomar[{}]: nudge digitado", tag(key));
                        End::Nudged
                    } else {
                        End::Resumed
                    };
                }
                _ => {}
            }
        }
        if !ours && !seen_cli && Instant::now() >= cli_deadline {
            return End::NoCli;
        }
    }
}

#[cfg(not(unix))]
fn shepherd(_job: Job) -> End {
    End::PaneBusy
}

/// What `pty_aba_resume` did with the request.
#[derive(Debug, Serialize)]
pub struct ResumeStart {
    /// How it ended (`ended` carries the shepherd's verdict) or why nothing
    /// was typed.
    pub state: String,
}

/// Resume `session` in the tab's aba session with no human at the keyboard.
/// Accepts only the tab's key and the anchor: the command is built here
/// from the transcript, never sent in. With `wait`, answers only when the
/// resume is over, so boot resumes can go one at a time.
#[tauri::command]
pub async fn pty_aba_resume(
    key: String,
    session: String,
    wait: Option<bool>,
) -> Result<ResumeStart, String> {
    let (key, session) = (key.to_ascii_lowercase(), session.to_ascii_lowercase());
    if !aba::valid_key(&key) || !is_uuid(&session) {
        return Err("aba ou âncora inválida".into());
    }
    #[cfg(unix)]
    {
        if !claim(&key) {
            return Ok(ResumeStart {
                state: "already".into(),
            });
        }
        let (k, s) = (key.clone(), session.clone());
        let job = tauri::async_runtime::spawn_blocking(move || job_for(&k, &s)).await;
        let job = match job {
            Ok(Ok(Some(job))) => job,
            Ok(Ok(None)) => {
                release(&key);
                return Ok(ResumeStart {
                    state: "skipped".into(),
                });
            }
            Ok(Err(e)) => {
                release(&key);
                return Err(e);
            }
            Err(e) => {
                release(&key);
                return Err(e.to_string());
            }
        };
        let started = std::thread::Builder::new()
            .name(format!("micah-aba-resume-{}", tag(&key)))
            .spawn(move || shepherd(job));
        let handle = match started {
            Ok(handle) => handle,
            Err(e) => {
                release(&key);
                return Err(e.to_string());
            }
        };
        if wait.unwrap_or(false) {
            let end = tauri::async_runtime::spawn_blocking(move || handle.join())
                .await
                .ok()
                .and_then(|r| r.ok());
            return Ok(ResumeStart {
                state: format!("ended:{}", end.map(End::name).unwrap_or("thread lost")),
            });
        }
        Ok(ResumeStart {
            state: "started".into(),
        })
    }
    #[cfg(not(unix))]
    {
        let _ = (key, session, wait);
        Err("tmux não disponível nesta plataforma".into())
    }
}

/// Answer a known screen a LIVE session is stuck on, whatever started it:
/// the app may have been closed in the middle of a resume, or the session
/// recovered by hand. Same conditions as the resume, read again here.
#[tauri::command]
pub async fn pty_aba_answer(key: String) -> Result<String, String> {
    let key = key.to_ascii_lowercase();
    if !aba::valid_key(&key) {
        return Err("aba inválida".into());
    }
    #[cfg(unix)]
    {
        if !claim(&key) {
            return Ok("already".into());
        }
        let k = key.clone();
        let out = tauri::async_runtime::spawn_blocking(move || answer_once(&k)).await;
        release(&key);
        out.unwrap_or_else(|e| Err(e.to_string()))
    }
    #[cfg(not(unix))]
    {
        let _ = key;
        Err("tmux não disponível nesta plataforma".into())
    }
}

#[cfg(unix)]
fn answer_once(key: &str) -> Result<String, String> {
    if !aba::session_exists(key) {
        return Ok("no-session".into());
    }
    let Some(cli) = claude_in_aba(key) else {
        return Ok("no-cli".into());
    };
    // Only a CLI that names a conversation and runs in that conversation's
    // bank: a `claude` typed by hand in a new folder names nothing and
    // never has its trust answered.
    let Some(session) = cli.session.clone() else {
        return Ok("not-ours".into());
    };
    let home = dirs::home_dir().ok_or("could not resolve home dir")?;
    let probe = probe_session(&transcript_roots(&home), &session);
    let bank = probe.config_dir.clone().unwrap_or_default();
    let cli_bank = cli
        .config_dir
        .clone()
        .or_else(home_default_dir)
        .unwrap_or_default();
    if !probe.alive || cli_bank != bank {
        return Ok("not-ours".into());
    }
    let Some(capture) = capture(key) else {
        return Ok("no-screen".into());
    };
    let screen = classify(&capture);
    let allow = Allow {
        trust: probe
            .cwd
            .as_deref()
            .zip(aba::pane_path(key).as_deref())
            .is_some_and(|(a, b)| a == b),
        ours: true,
        bypass: probe.permission_mode.as_deref() == Some("bypassPermissions"),
    };
    let Some(which) = answer_to(screen, allow) else {
        return Ok("none".into());
    };
    give(key, which, &capture);
    Ok(format!("answered:{which}"))
}

/// The words for the person's own hand to start a new conversation where the
/// anchor's conversation lived (emenda HA do card 7): the same resolution the
/// resume builds, minus `--resume`, and typed into the pane by the backend
/// itself, with the very checks the resume applies (L3) — an idle shell is
/// the only place a word is typed, and a claude already in the pane is left
/// alone.
#[derive(Debug, Serialize)]
pub struct NewConversationStart {
    /// What the front may conclude: `typed` — the command went into an idle
    /// shell and the CLI showed up (or is waiting for the person on a known
    /// screen) — is the one answer that lets the link be erased; every other
    /// word keeps the link and brings the button back.
    pub state: String,
}

/// The front-facing word for how a new conversation ended. Pure, so the
/// contract is tested.
fn new_conversation_state(end: End) -> &'static str {
    match end {
        End::Resumed | End::Nudged | End::WaitingHuman | End::NotLoggedIn => "typed",
        End::PaneBusy => "busy",
        End::SessionGone => "no-session",
        End::NoCli | End::TimedOut => "no-cli",
    }
}

/// Everything one new conversation needs, read at this moment from the
/// registry and — for the bank a resume of it would land in — the transcript,
/// when the transcript still exists. A gone transcript lands in the default
/// bank, exactly what a new conversation of that shell would do.
fn new_job_for(key: &str, session: &str) -> Result<Option<Job>, String> {
    let home = dirs::home_dir().ok_or("could not resolve home dir")?;
    let probe = probe_session(&transcript_roots(&home), session);
    let bank = probe
        .config_dir
        .clone()
        .or_else(home_default_dir)
        .unwrap_or_default();
    let launcher = read_registry()
        .get(&bank)
        .filter(|p| launcher_usable(p))
        .cloned();
    let Some(command) =
        new_conversation_command(&bank, home_default_dir().as_deref(), launcher.as_deref())
    else {
        log::info!(
            "retomar[{}]: nova conversa no banco {bank} sem launcher aprendido, nada digitado",
            tag(key)
        );
        return Ok(None);
    };
    Ok(Some(Job {
        key: key.to_string(),
        session: session.to_string(),
        command,
        // A new conversation names no anchor and answers no trust screen of
        // its own: the folder's trust is the person's earlier decision, and
        // a first run stays a human's.
        transcript_cwd: None,
        end: SessionEnd::Finished,
    }))
}

/// One new conversation, start to finish, in its own thread.
#[cfg(unix)]
fn shepherd_new(job: Job) -> End {
    let started = Instant::now();
    let end = watch_new(&job, started);
    log::info!(
        "retomar[{}]: nova conversa: {}, {} ms",
        tag(&job.key),
        end.name(),
        started.elapsed().as_millis()
    );
    release(&job.key);
    end
}

#[cfg(unix)]
fn watch_new(job: &Job, started: Instant) -> End {
    let key = job.key.as_str();
    // 1. an idle shell prompt to type into — the resume shepherd's very own
    //    rule: nothing is typed over ssh, vim or whatever else holds the
    //    pane, and a claude already running there is never touched.
    let prompt_deadline = Instant::now() + PROMPT_WAIT;
    let typed = loop {
        if let (Some(pane), Some(capture)) = (pane(key), capture(key)) {
            if pane.command == "claude" || claude_in_aba(key).is_some() {
                return End::PaneBusy;
            }
            if shell_is_idle(&pane.command, pane.history, &capture, pane.cursor) {
                break true;
            }
        }
        if Instant::now() >= prompt_deadline {
            break false;
        }
        sleep(300);
    };
    if !typed {
        return if aba::session_exists(key) {
            End::PaneBusy
        } else {
            End::SessionGone
        };
    }
    if !type_in(key, &job.command) {
        return End::SessionGone;
    }
    log::info!(
        "retomar[{}]: nova conversa digitada, {} ms",
        tag(key),
        started.elapsed().as_millis()
    );
    // 2. the new CLI shows itself, or a known screen says why it will not:
    //    its questions are the person's — a new conversation answers none.
    let cli_deadline = Instant::now() + CLI_WAIT;
    loop {
        if Instant::now() >= cli_deadline {
            return End::NoCli;
        }
        sleep(TICK.as_millis() as u64);
        let Some(capture) = capture(key) else {
            return End::SessionGone;
        };
        match classify(&capture) {
            Screen::NotLoggedIn => return End::NotLoggedIn,
            Screen::Question => return End::WaitingHuman,
            _ => {}
        }
        if claude_in_aba(key).is_some() {
            return End::Resumed;
        }
    }
}

#[cfg(not(unix))]
fn shepherd_new(_job: Job) -> End {
    End::PaneBusy
}

/// Start a NEW conversation in the tab's aba session with no human at the
/// keyboard: wait for the session, check the prompt is an idle shell, type
/// the command the same resolution a resume builds (minus `--resume`), and
/// watch the CLI show up. Always waited for: the person at the panel wants
/// the verdict, and the claim keeps a resume from typing over it.
#[tauri::command]
pub async fn pty_aba_new_conversation(
    key: String,
    session: String,
) -> Result<NewConversationStart, String> {
    let (key, session) = (key.to_ascii_lowercase(), session.to_ascii_lowercase());
    if !aba::valid_key(&key) || !is_uuid(&session) {
        return Err("aba ou âncora inválida".into());
    }
    #[cfg(unix)]
    {
        if !claim(&key) {
            return Ok(NewConversationStart {
                state: "already".into(),
            });
        }
        let (k, s) = (key.clone(), session.clone());
        let job = tauri::async_runtime::spawn_blocking(move || new_job_for(&k, &s)).await;
        let job = match job {
            Ok(Ok(Some(job))) => job,
            Ok(Ok(None)) => {
                release(&key);
                return Ok(NewConversationStart {
                    state: "skipped".into(),
                });
            }
            Ok(Err(e)) => {
                release(&key);
                return Err(e);
            }
            Err(e) => {
                release(&key);
                return Err(e.to_string());
            }
        };
        let started = std::thread::Builder::new()
            .name(format!("micah-aba-new-{}", tag(&key)))
            .spawn(move || shepherd_new(job));
        let handle = match started {
            Ok(handle) => handle,
            Err(e) => {
                release(&key);
                return Err(e.to_string());
            }
        };
        let end = tauri::async_runtime::spawn_blocking(move || handle.join())
            .await
            .ok()
            .and_then(|r| r.ok())
            .unwrap_or(End::TimedOut);
        Ok(NewConversationStart {
            state: new_conversation_state(end).to_string(),
        })
    }
    #[cfg(not(unix))]
    {
        let _ = (key, session);
        Err("tmux não disponível nesta plataforma".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SESSION: &str = "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e42";

    // ---- screens captured from claude 2.1.353 on 19/12 ----

    const TRUST: &str = "────────────────────────────\n Trust this folder?\n /tmp/r2/proj2\n Files here can run code without asking. Learn more\n ❯ No, exit\n   Yes, I trust this folder\n enter to confirm · esc to cancel\n";
    const TRUST_YES: &str = " Trust this folder?\n ❯ No, exit\n   Yes, I trust this folder\n ❯ Yes, I trust this folder\n";
    const THEME: &str = " Let's get started.\n Choose the text style that looks best with your terminal\n To change this later, run /theme\n ❯ ✔ Auto (match terminal)\n     Dark mode\n";
    const NOTES: &str = " Security notes:\n 1. Claude can make mistakes.\n 2. Due to prompt injection risks, only use it with code you trust\n Press Enter to continue\n";
    const BYPASS: &str = "  WARNING: Claude Code running in Bypass Permissions mode\n  In Bypass Permissions mode, Claude Code will not ask for your approval\n  ❯ No, exit\n    Yes, I accept\n  enter to confirm · esc to cancel\n";
    const AUTO: &str = "  Make auto mode your default permission mode?\n  ❯ Yes, set auto mode as my default permission mode\n    No, keep bypass permissions\n  enter to confirm · esc to decline\n";
    const PERMISSION: &str = "Bash(git push)\nDo you want to proceed?\n❯ 1. Yes\n  2. Yes, and don't ask again\n  3. No, and tell Claude what to do differently (esc)\n❯ \n  ⏵⏵ bypass permissions on · esc to interrupt";
    const READY: &str = "✻ Baked for 5s · done 5:20 PM\n─────────────────────────────\n❯ \n─────────────────────────────\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\n";
    const BUSY: &str = "✻ Working… (5s)\n─────────────────────────────\n❯ \n─────────────────────────────\n  ⏵⏵ bypass permissions on · esc to interrupt\n";
    // The tail a resume prints often quotes these very screens: with the
    // input box on show it is the conversation, not a question.
    const ECHO: &str = "  Trust this folder?\n  ❯ No, exit\n    Yes, I trust this folder\n✻ done\n─────────────────────────────\n❯ \n─────────────────────────────\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\n";

    #[test]
    fn each_known_screen_is_named_and_the_rest_is_left_alone() {
        assert_eq!(classify(&Capture::new(TRUST)), Screen::Trust);
        assert_eq!(classify(&Capture::new(THEME)), Screen::Theme);
        assert_eq!(classify(&Capture::new(NOTES)), Screen::Notes);
        assert_eq!(classify(&Capture::new(BYPASS)), Screen::BypassWarning);
        assert_eq!(classify(&Capture::new(AUTO)), Screen::AutoModeDefault);
        assert_eq!(classify(&Capture::new(PERMISSION)), Screen::Question);
        assert_eq!(classify(&Capture::new(READY)), Screen::Ready);
        assert_eq!(classify(&Capture::new(BUSY)), Screen::Busy);
        assert_eq!(classify(&Capture::new(ECHO)), Screen::Ready);
        assert_eq!(
            classify(&Capture::new("❯ \n  ⏵⏵ bypass permissions on      Not logged in · run /login")),
            Screen::NotLoggedIn
        );
        // Said by the conversation, not by the status line.
        assert_eq!(
            classify(&Capture::new("o banco ficou Not logged in ontem\n❯ \n  ⏵⏵ bypass permissions on")),
            Screen::Ready
        );
        assert_eq!(classify(&Capture::new("")), Screen::Unknown);
        assert_eq!(classify(&Capture::new("algo que ninguém mapeou\n❯ ")), Screen::Ready);
        assert_eq!(classify(&Capture::new("algo que ninguém mapeou")), Screen::Unknown);
    }

    #[test]
    fn an_empty_input_box_is_read_by_the_style_not_by_the_text() {
        // Bytes of a real box with a suggestion ghost: the first ghost
        // character is reversed (the cursor), the rest are dim.
        let ghost = "\u{1b}[39m❯ \u{1b}(B\u{1b}[7mT\u{1b}[0;2mry\u{1b}[0m \u{1b}[2m\"write\u{1b}[0m\n───\n";
        assert!(Capture::new(ghost).input_box_empty());
        assert_eq!(classify(&Capture::new(ghost)), Screen::Ready);
        // Nothing after the prompt at all.
        assert!(Capture::new("\u{1b}[39m❯ \u{1b}(B\u{1b}[7m\n───\n").input_box_empty());
        // Typed words, measured the same way: plain, with the reversed
        // cursor block after them. Not faint, so not empty, so not ready.
        let typed = "\u{1b}[39m❯ escrevi isto\u{1b}[7m \u{1b}[0m\n";
        assert!(!Capture::new(typed).input_box_empty());
        assert_eq!(classify(&Capture::new(typed)), Screen::Unknown);
        assert!(!Capture::new("❯ continue a tarefa\n").input_box_empty());
        // No prompt box on the screen.
        assert!(!Capture::new(TRUST).input_box_empty());
    }

    #[test]
    fn the_cursor_is_read_on_the_yes_line() {
        assert!(!Capture::new(TRUST).cursor_on("Yes, I trust this folder"));
        assert!(Capture::new(TRUST_YES).cursor_on("Yes, I trust this folder"));
        assert!(Capture::new("  ❯ Yes, I accept\n").cursor_on("Yes, I accept"));
        assert!(!Capture::new("  ❯ No, exit\n    Yes, I accept\n").cursor_on("Yes, I accept"));
        assert!(Capture::new(AUTO).cursor_on("Yes, set auto mode as my default permission mode"));
    }

    fn bash_screen(history: u32, rows: &[&str], cursor: (usize, usize)) -> bool {
        shell_is_idle(
            "bash",
            history,
            &Capture::new(&rows.join("\n")),
            cursor,
        )
    }

    #[test]
    fn a_shell_just_born_is_an_idle_prompt_and_nothing_else_is() {
        // Measured 19/12: tmux trims the prompt's trailing blank, so the
        // cursor sits one past the last shown character.
        assert!(bash_screen(0, &["dev@escritorio-pc:/tmp/r2/proj$"], (32, 0)));
        // A prompt that was already there in an older pane: the cursor has
        // to be exactly at its end, and nowhere past it.
        assert!(bash_screen(12, &["ls", "a.txt", "dev@escritorio-pc:~$"], (20, 2)));
        assert!(!bash_screen(12, &["ls", "a.txt", "dev@escritorio-pc:~$"], (30, 2)));
        // A command already typed on the prompt, or the cursor elsewhere.
        assert!(!bash_screen(0, &["dev@escritorio-pc:/tmp/r2/proj$ echo oi"], (38, 0)));
        assert!(!bash_screen(12, &["ls", "a.txt", "dev@escritorio-pc:~$"], (0, 1)));
        // Something other than a shell in front.
        let capture = Capture::new("/tmp/r2/proj$");
        assert!(!shell_is_idle("vim", 0, &capture, (11, 0)));
        // A blank line that is not a prompt.
        assert!(!shell_is_idle("bash", 0, &capture, (0, 0)));
        // Measured 19/12: a prompt wrapped by a narrow pane keeps the cursor
        // past the end of its last row.
        assert!(bash_screen(0, &["micah-prova@pen", "tium5:~/projeto", "s/pA$"], (14, 2)));
        assert!(!bash_screen(0, &["micah-prova@pen", "tium5:~/projeto", "s/pA$ echo"], (9, 2)));
        // A continuation prompt is not a place to type a command.
        assert!(!bash_screen(3, &["cat <<EOF", "> "], (2, 1)));
        // No prompt at all yet.
        assert!(!bash_screen(0, &["", ""], (0, 0)));
    }

    #[test]
    fn the_command_names_the_bank_or_is_not_typed() {
        let home = Some("/home/u/.claude");
        // Default bank: the variable is removed, never pointed at it.
        assert_eq!(
            resume_command("/home/u/.claude", home, None, SESSION, false),
            Some(format!("env -u CLAUDE_CONFIG_DIR claude --resume {SESSION}"))
        );
        assert_eq!(
            resume_command("/home/u/.claude", home, None, SESSION, true),
            Some(format!(
                "env -u CLAUDE_CONFIG_DIR claude --dangerously-skip-permissions --resume {SESSION}"
            ))
        );
        // Another bank with a learned launcher: the launcher re-establishes it.
        assert_eq!(
            resume_command(
                "/home/u/.claude-micah",
                home,
                Some("/home/u/.local/bin/micah"),
                SESSION,
                true
            ),
            Some(format!(
                "'/home/u/.local/bin/micah' --dangerously-skip-permissions --resume {SESSION}"
            ))
        );
        // Another bank without a launcher: zero keystrokes. Pointing the
        // variable at the bank lands on "Not logged in" (measured 19/12).
        assert_eq!(
            resume_command("/home/u/.claude-micah", home, None, SESSION, true),
            None
        );
        // A launcher that would not survive quoting is no launcher.
        assert_eq!(resume_command("/b", home, Some("/x/it's"), SESSION, false), None);
        assert_eq!(resume_command("/b", home, Some("/x/a;rm"), SESSION, false), None);
        assert_eq!(resume_command("/b", home, Some("x/rel"), SESSION, false), None);
        // Only a session id is ever typed.
        assert_eq!(
            resume_command("/b", home, Some("/x/la"), "1; rm -rf /", false),
            None
        );
        assert_eq!(resume_command("/b", None, None, SESSION, false), None);
    }

    #[test]
    fn the_new_conversation_is_the_resume_without_resume() {
        let home = Some("/home/u/.claude");
        // The learned launcher of the bank, nothing more.
        assert_eq!(
            new_conversation_command(
                "/home/u/.claude-micah",
                home,
                Some("/home/u/.local/bin/micah")
            ),
            Some("'/home/u/.local/bin/micah'".to_string())
        );
        // The default bank: the word the shell resolves as claude, the
        // variable removed, never pointed at the bank.
        assert_eq!(
            new_conversation_command("/home/u/.claude", home, None),
            Some("env -u CLAUDE_CONFIG_DIR claude".to_string())
        );
        // Another bank without a launcher: no keystroke, as a resume.
        assert_eq!(
            new_conversation_command("/home/u/.claude-micah", home, None),
            None
        );
        // A launcher that would not survive quoting is no launcher.
        assert_eq!(
            new_conversation_command("/b", home, Some("/x/a;rm")),
            None
        );
    }

    #[test]
    fn only_a_typed_new_conversation_lets_the_link_go() {
        // The link may be erased when the command went into an idle shell
        // and the CLI showed up — even when it then waits for the person
        // (a question on the screen) or opened without credentials: the
        // conversation of the anchor is over either way, a new one began.
        assert_eq!(new_conversation_state(End::Resumed), "typed");
        assert_eq!(new_conversation_state(End::Nudged), "typed");
        assert_eq!(new_conversation_state(End::WaitingHuman), "typed");
        assert_eq!(new_conversation_state(End::NotLoggedIn), "typed");
        // Anything else keeps the link: the pane never took the command, or
        // the CLI never came.
        assert_eq!(new_conversation_state(End::PaneBusy), "busy");
        assert_eq!(new_conversation_state(End::SessionGone), "no-session");
        assert_eq!(new_conversation_state(End::NoCli), "no-cli");
        assert_eq!(new_conversation_state(End::TimedOut), "no-cli");
    }

    fn proc(pid: u32, ppid: u32, args: &[&str]) -> Proc {
        Proc {
            pid,
            ppid,
            args: args.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn the_launcher_is_the_nearest_script_above_the_cli() {
        let table = vec![
            proc(1, 0, &["/usr/lib/systemd/systemd"]),
            proc(10, 1, &["/bin/bash", "/home/u/.local/bin/micah"]),
            proc(11, 10, &["claude", "--effort", "high", "--continue"]),
            proc(20, 1, &["/bin/bash", "-c", "claude --continue"]),
            proc(21, 20, &["/home/u/.local/share/claude/versions/2.1.353", "--continue"]),
            proc(30, 1, &["/bin/bash"]),
            proc(31, 30, &["/bin/bash", "/home/u/bin/launch"]),
            proc(32, 31, &["claude"]),
            // A cycle never hangs the walk.
            proc(40, 41, &["claude"]),
            proc(41, 40, &["/bin/sh", "/x/loop"]),
        ];
        assert_eq!(
            launcher_of(&table, 11),
            Some("/home/u/.local/bin/micah".to_string())
        );
        // The nearest one wins.
        assert_eq!(
            launcher_of(&table, 32),
            Some("/home/u/bin/launch".to_string())
        );
        // `sh -c` is not a launcher; nothing above is a script.
        assert_eq!(launcher_of(&table, 21), None);
        assert_eq!(launcher_of(&table, 1), None);
        assert_eq!(launcher_of(&[], 11), None);
        // A cycle stops the walk.
        assert_eq!(launcher_of(&table, 40), Some("/x/loop".to_string()));
    }

    #[test]
    fn the_registry_keeps_only_what_can_be_typed_and_learns_from_a_real_script() {
        let mut registry = load_registry(
            r#" {"/home/u/.claude-micah":"/home/u/.local/bin/micah","":"x","/b":"it's"} "#,
        );
        assert_eq!(registry.len(), 1);
        assert_eq!(load_registry("lixo"), HashMap::new());

        // A script of this user, executable, that nobody else can write.
        let dir = tempfile::tempdir().unwrap();
        let script = dir.path().join("lanca");
        std::fs::write(&script, "#!/bin/sh\nexec claude \"$@\"\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let path = script.to_string_lossy().into_owned();
        #[cfg(unix)]
        assert!(launcher_usable(&path));
        #[cfg(not(unix))]
        assert!(!launcher_usable(&path));
        // Not executable: nobody may type it as a command.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o644)).unwrap();
            assert!(!launcher_usable(&path));
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        }

        let table = [
            proc(10, 1, &["/bin/bash", &path]),
            proc(11, 10, &["claude"]),
        ];
        let bank = dir.path().join(".claude-x").to_string_lossy().into_owned();
        // The script is above the CLI, the bank has nothing yet: learned once.
        #[cfg(unix)]
        {
            assert!(learn(&mut registry, &table, 11, &bank));
            assert_eq!(registry.get(&bank), Some(&path));
            // Already known and still usable: nothing changes.
            assert!(!learn(&mut registry, &table, 11, &bank));
        }
        // A bank that does not exist on disk teaches nothing.
        let gone = [
            proc(10, 1, &["/bin/bash", "/nao/existe/la"]),
            proc(11, 10, &["claude"]),
        ];
        let other = dir.path().join(".claude-y").to_string_lossy().into_owned();
        assert!(!learn(&mut registry, &gone, 11, &other));
        assert!(!registry.contains_key(&other));
    }

    #[test]
    fn each_screen_gets_only_the_answer_it_was_allowed() {
        let yes = Allow {
            trust: true,
            ours: true,
            bypass: true,
        };
        assert_eq!(answer_to(Screen::Trust, yes), Some("trust"));
        assert_eq!(answer_to(Screen::Theme, yes), Some("first-run"));
        assert_eq!(answer_to(Screen::Notes, yes), Some("first-run"));
        assert_eq!(answer_to(Screen::BypassWarning, yes), Some("bypass"));
        assert_eq!(answer_to(Screen::AutoModeDefault, yes), Some("auto-default"));
        // Not our conversation's folder: the trust stays with the human.
        assert_eq!(answer_to(Screen::Trust, Allow { trust: false, ..yes }), None);
        // Not the CLI this resume started, or not a bypass transcript.
        assert_eq!(answer_to(Screen::Theme, Allow { ours: false, ..yes }), None);
        assert_eq!(answer_to(Screen::BypassWarning, Allow { bypass: false, ..yes }), None);
        assert_eq!(
            answer_to(Screen::AutoModeDefault, Allow { bypass: false, ..yes }),
            None
        );
        // Never answered, whatever is allowed.
        for screen in [
            Screen::Ready,
            Screen::Busy,
            Screen::Question,
            Screen::NotLoggedIn,
            Screen::Unknown,
        ] {
            assert_eq!(answer_to(screen, yes), None, "{screen:?}");
        }
        // The nudge is a constant, in the owner's language, and says to
        // check the real state first.
        assert!(NUDGE.contains("Continue exatamente de onde parou"));
        assert!(NUDGE.contains("conferindo antes o estado real"));
    }
}
