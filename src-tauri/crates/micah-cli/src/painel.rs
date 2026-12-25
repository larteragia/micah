//! What the plugin the app hands to each Claude session runs: `painel mcp`,
//! the server of the one tool the AI declares its request with, and
//! `painel gancho <dados>`, the hook behind every event the plugin listens to.
//!
//! Nothing is stored here: the declaration IS the call, which the harness
//! writes in the session's own transcript, the file the panel already reads.
//! So it belongs to that session by construction, and is there after the app
//! or the conversation is reopened.
//!
//! The hook process is under a watchdog (emenda M3): armed before the event
//! is even read, it leaves the process within 6 s whatever happens — the
//! asynchronous arms of the changes covered, the synchronous hooks exactly
//! as they were.

use std::fs::{File, OpenOptions, TryLockError};
use std::io::{BufRead, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use micah_agent_names::{claim, graded, of_session, Birth};
use serde_json::{json, Map, Value};

use crate::mudancas;

/// How the harness calls the tool of a plugin's server.
const TOOL: &str = "mcp__plugin_micah_painel__declarar";
const MAX_LINE: u64 = 1024 * 1024;
const MAX_MINUTES: f64 = 7.0 * 24.0 * 60.0;

/// The file of the waits (card 5): per session, the ms of the last
/// permission and of the last question the harness asked for. Nothing of
/// the message's text ever lands here.
const ATENCAO: &str = "micah-atencao.json";
const ATENCAO_LOCK: &str = "micah-atencao.lock";
const ATENCAO_MAX_SESSIONS: usize = 64;
/// The wait for the file lock of any recording of the plugin (the waits and
/// the changes of card 6 share the pattern).
const LOCK_WAIT: Duration = Duration::from_secs(2);

/// The hard ceiling of the whole hook PROCESS (emenda M3, auditoria): the
/// arm of the changes ends on its own in about 6 s by its inner ceilings,
/// but one filesystem syscall on a dead mount (a NAS that fell) never
/// returns to any of them — and every command of the session would leave
/// one more hook stuck forever. A clock thread, armed BEFORE any disk
/// access of the arm (before even the event's read, the first place a hook
/// hangs), kills the live git children and leaves the process at this
/// deadline. The synchronous hooks (PreToolUse, UserPromptSubmit,
/// Notification, Agent) keep their exact answer and timing: the watchdog
/// steps out of their way the moment the event says who they are. Beside
/// the thread, `run_hook` arms the kernel's own `alarm` (M3) — a thread
/// cannot always be BORN under load, and the deadline may not depend on
/// that. What this cannot promise: a process in D (dead mount) does not
/// die even to SIGKILL until the mount comes back — hook and children
/// alike. The process proof (`#[cfg(test)]`, below) pins the exit under
/// 7 s by re-executing the TEST binary itself as a child, so the code
/// under proof is always the one just built. The old integrated proof
/// went through `CARGO_BIN_EXE_micah-cli` — and the Tauri build script
/// (externalBin `binaries/micah-cli`) copies
/// `src-tauri/binaries/micah-cli-*` over `target/debug/micah-cli` on
/// EVERY build of the `micah` package, same bytes, so that variable
/// could hand the proof an old binary.
const VIGIA: Duration = Duration::from_secs(6);

/// The watchdog itself: one thread sleeping towards the deadline, callable
/// off by `cancelar`. A `Vigia` dropped without `cancelar` (the async arms'
/// normal end) just leaves the flag set — the thread ends on its own within
/// its 2 ms poll.
pub(crate) struct Vigia {
    cancelado: Arc<AtomicBool>,
    fio: Option<std::thread::JoinHandle<()>>,
}

impl Vigia {
    fn armar(prazo: Instant, ao_estourar: impl FnOnce() + Send + Clone + 'static) -> Vigia {
        let cancelado = Arc::new(AtomicBool::new(false));
        let sinais = Arc::clone(&cancelado);
        let corpo = move || {
            while !sinais.load(Ordering::Relaxed) {
                if Instant::now() >= prazo {
                    break;
                }
                std::thread::sleep(Duration::from_millis(2));
            }
            if sinais.load(Ordering::Relaxed) {
                return;
            }
            ao_estourar();
        };
        // A thread do vigia é o próprio seguro: um `clone` que falhe sob
        // carga não pode virar silêncio — insiste antes de desistir, e o
        // desistir é dito no stderr, nunca engolido. O alarme do kernel
        // cobre até o caso de a thread não nascer de jeito nenhum.
        let mut fio = None;
        for tentativa in 0..6 {
            match std::thread::Builder::new()
                .name("vigia-do-gancho".into())
                .spawn(corpo.clone())
            {
                Ok(nascido) => {
                    fio = Some(nascido);
                    break;
                }
                Err(_) if tentativa < 5 => {
                    std::thread::sleep(Duration::from_millis(25));
                }
                Err(erro) => eprintln!("micah-gancho: vigia não nasceu: {erro}"),
            }
        }
        Vigia { cancelado, fio }
    }

    /// Takes the watchdog out of the way and WAITS for it to be over: no
    /// race where an already-armed trigger falls on a synchronous hook.
    fn cancelar(&mut self) {
        self.cancelado.store(true, Ordering::Relaxed);
        if let Some(fio) = self.fio.take() {
            let _ = fio.join();
        }
    }
}

impl Drop for Vigia {
    fn drop(&mut self) {
        self.cancelado.store(true, Ordering::Relaxed);
    }
}

/// What fires at the deadline (emenda M3): the git children die first —
/// none left running orphaned — and the process leaves. The exit never
/// corrupts the changes file: the write is temp-plus-rename (`write_atomic`)
/// and the temp has ONE fixed name, recreated whole by the next writer —
/// nothing accumulates and no half file ever reaches the target.
fn estoura_o_processo() -> ! {
    mudancas::mata_filhos();
    std::process::exit(0);
}

/// The kernel's own clock as the backstop of the watchdog (emenda M3): a
/// thread is the prescribed mechanism, but BEING BORN can fail — `clone`
/// under load can answer EAGAIN for long enough to outlive any retry, and
/// a watchdog that was never born is silence. `alarm` is armed by the
/// kernel before any disk access and cannot fail; at the deadline the
/// handler kills the live git children and leaves, with only
/// signal-safe calls. Unix only; elsewhere the thread stands.
#[cfg(unix)]
extern "C" fn ao_alarmar(_sinal: libc::c_int) {
    mudancas::mata_filhos();
    unsafe { libc::_exit(0) }
}

#[cfg(unix)]
fn arma_o_alarme() {
    let mut acao: libc::sigaction = unsafe { std::mem::zeroed() };
    acao.sa_sigaction = ao_alarmar as *const () as usize;
    unsafe {
        libc::sigaction(libc::SIGALRM, &acao, std::ptr::null_mut());
    }
}

/// The arms the watchdog covers (emenda M3): only the asynchronous ones of
/// card 6 — what a Bash command changed and what an edit tool changed.
/// Everything else, synchronous hooks included, runs exactly as before.
fn e_de_mudancas(evento: &Value) -> bool {
    let nome = evento.get("hook_event_name").and_then(Value::as_str);
    let ferramenta = evento.get("tool_name").and_then(Value::as_str);
    match nome {
        Some("PostToolUse") => matches!(
            ferramenta,
            Some("Bash" | "Edit" | "MultiEdit" | "Write" | "NotebookEdit")
        ),
        Some("PostToolUseFailure") => ferramenta == Some("Bash"),
        _ => false,
    }
}

const ABOUT: &str = "O Micah mostra à pessoa o andamento de cada pedido. Ao começar um pedido, chame `declarar` com resumo, etapas, porcento e faltam_min; chame de novo a cada etapa concluída ou se o prazo mudar, só com o que mudou. Quando um agente seu terminar, dê a nota dele pelo nome que o Micah informar.";
const REMINDER: &str = "O painel do Micah mostra este pedido à pessoa só pelo que chega pela ferramenta declarar: resumo, etapas, porcento e faltam_min, no começo e a cada etapa concluída.";

/// A number, or a text that is one: "40", "40%", "8,5".
fn number(value: &Value) -> Option<f64> {
    match value {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s
            .trim()
            .trim_end_matches('%')
            .trim_end()
            .replace(',', ".")
            .parse()
            .ok(),
        _ => None,
    }
    .filter(|n: &f64| n.is_finite())
}

/// A list, also when it came as the text of one.
fn list(value: &Value) -> Option<Vec<Value>> {
    match value {
        Value::Array(items) => Some(items.clone()),
        Value::String(text) => serde_json::from_str(text).ok(),
        _ => None,
    }
}

fn grades(input: &Map<String, Value>) -> Vec<Value> {
    input.get("notas").and_then(list).unwrap_or_default()
}

/// What is wrong with a declaration, in words the model can act on. The panel
/// reads every field again by its own rules: this is for the model to fix it.
fn problem(input: &Map<String, Value>) -> Option<String> {
    let within = |key: &str, max: f64| {
        input
            .get(key)
            .filter(|v| !v.is_null())
            .is_some_and(|v| !number(v).is_some_and(|n| (0.0..=max).contains(&n)))
    };
    if !["resumo", "etapas", "porcento", "faltam_min", "notas"]
        .iter()
        .any(|key| input.get(*key).is_some_and(|v| !v.is_null()))
    {
        return Some("nada declarado: mande ao menos um campo".into());
    }
    if within("porcento", 100.0) {
        return Some("porcento vai de 0 a 99".into());
    }
    if within("faltam_min", MAX_MINUTES) {
        return Some("faltam_min vai de 0 a 10080 (7 dias)".into());
    }
    if input
        .get("etapas")
        .is_some_and(|v| !v.is_null() && list(v).is_none())
    {
        return Some("etapas é uma lista de {nome, feita}".into());
    }
    let bad = |g: &Value| {
        g.get("agente").and_then(Value::as_str).is_none()
            || !g
                .get("nota")
                .and_then(number)
                .is_some_and(|n| (0.0..=10.0).contains(&n))
    };
    if input
        .get("notas")
        .is_some_and(|v| !v.is_null() && list(v).is_none_or(|all| all.iter().any(bad)))
    {
        return Some("notas é uma lista de {agente, nota de 0 a 10, motivo}".into());
    }
    None
}

fn tool() -> Value {
    json!({
        "name": "declarar",
        "description": "Declara no painel do Micah como anda o pedido atual da pessoa. Só mande o que mudou; o resto continua valendo. Estime com honestidade: recuar é permitido. O 100% é da pessoa, quando ela valida, recebe e testa. Nunca escreva senha ou chave.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "resumo": { "type": "string", "description": "O pedido em uma frase curta, em português" },
                "etapas": {
                    "type": "array",
                    "description": "A lista inteira das etapas, até 12",
                    "items": {
                        "type": "object",
                        "properties": { "nome": { "type": "string" }, "feita": { "type": "boolean" } },
                        "required": ["nome", "feita"]
                    }
                },
                "porcento": { "type": "number", "description": "Quanto do trabalho está pronto, 0 a 99" },
                "faltam_min": { "type": "number", "description": "Minutos que faltam a partir de agora; 0 retira a estimativa" },
                "notas": {
                    "type": "array",
                    "description": "Sua nota a agentes seus que terminaram",
                    "items": {
                        "type": "object",
                        "properties": {
                            "agente": { "type": "string", "description": "O nome que o Micah deu ao agente" },
                            "nota": { "type": "number", "description": "0 a 10" },
                            "motivo": { "type": "string" }
                        },
                        "required": ["agente", "nota"]
                    }
                }
            }
        }
    })
}

/// The answer to one message of the client; none to a notification.
fn answer(message: &Value) -> Option<Value> {
    let id = message.get("id").filter(|id| !id.is_null())?;
    let method = message.get("method")?.as_str()?;
    let params = message.get("params");
    let result = match method {
        "initialize" => json!({
            "protocolVersion": params
                .and_then(|p| p.get("protocolVersion"))
                .and_then(Value::as_str)
                .unwrap_or("2025-06-18"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "painel", "version": env!("CARGO_PKG_VERSION") },
            "instructions": ABOUT,
        }),
        "ping" => json!({}),
        "tools/list" => json!({ "tools": [tool()] }),
        "tools/call" => {
            let name = params.and_then(|p| p.get("name")).and_then(Value::as_str);
            let empty = Map::new();
            let input = params
                .and_then(|p| p.get("arguments"))
                .and_then(Value::as_object)
                .unwrap_or(&empty);
            let wrong = if name == Some("declarar") {
                problem(input)
            } else {
                Some("ferramenta desconhecida".into())
            };
            json!({
                "isError": wrong.is_some(),
                "content": [{ "type": "text", "text": wrong.unwrap_or_else(|| "ok".into()) }],
            })
        }
        _ => {
            return Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": "method not found" },
            }))
        }
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

/// One JSON message per line, until the client closes its end.
pub fn serve(mut input: impl BufRead, mut output: impl Write) -> std::io::Result<()> {
    loop {
        let mut line = Vec::new();
        if input.by_ref().take(MAX_LINE).read_until(b'\n', &mut line)? == 0 {
            return Ok(());
        }
        let Ok(message) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        if let Some(reply) = answer(&message) {
            writeln!(output, "{reply}")?;
            output.flush()?;
        }
    }
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// The wait the harness told: `permissao` only for the permission prompt,
/// `pergunta` for the three kinds of question it asks in the person's
/// place. Any other type — or none — records NOTHING (A1: without this,
/// every tab idle for ~60 s after an answer would light up).
fn atencao_de(tipo: Option<&str>) -> Option<&'static str> {
    match tipo? {
        "permission_prompt" => Some("permissao"),
        "elicitation_dialog" | "elicitation_url_dialog" | "agent_needs_input" => Some("pergunta"),
        _ => None,
    }
}

/// A session id that may name an entry: the harness's uuids, nothing else.
pub(crate) fn is_sessao(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// A temporary file beside the target, then a rename: a reader never sees
/// half of it. Writers are serialized by the lock, so the fixed name is
/// one writer's alone.
pub(crate) fn write_atomic(target: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = target.with_extension("tmp");
    {
        let mut file = File::create(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
    }
    std::fs::rename(&tmp, target)
}

/// The file lock of a recording, held for at most the wait: writers
/// serialize on it, and a hook busy past the wait gives up without an
/// error — a hook of the panel never holds the work, and the next event
/// writes again. The file stays locked while it lives, so the caller keeps
/// it until its recording is done.
pub(crate) fn segura(dir: &Path, nome: &str) -> Option<std::fs::File> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(nome))
        .ok()?;
    let until = Instant::now() + LOCK_WAIT;
    loop {
        match file.try_lock() {
            Ok(()) => return Some(file),
            Err(TryLockError::WouldBlock) if Instant::now() < until => {
                std::thread::sleep(Duration::from_millis(2));
            }
            Err(_) => return None,
        }
    }
}

/// Records the wait under its own file lock, atomic, at most 64 sessions,
/// the newest kept. Busy past the wait: it gives up without an error — a
/// hook of the panel never holds the work, and the next notification
/// writes again. A file it cannot read is started over.
fn grava_atencao(dir: &Path, session: &str, campo: &str, at: u64) {
    if !is_sessao(session) {
        return;
    }
    let _ = std::fs::create_dir_all(dir);
    // Held until the end: it is the lock itself.
    let Some(_trava) = segura(dir, ATENCAO_LOCK) else {
        return;
    };
    let mut root: Map<String, Value> = std::fs::read(dir.join(ATENCAO))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|value| value.as_object().cloned())
        .unwrap_or_default();
    // A file a newer version wrote is not this writer's to rewrite (AX4):
    // its readers refuse it (`modules/painel.rs`), and so does this writer —
    // the structure a `v` it does not know carries stays as it is.
    if root
        .get("v")
        .and_then(Value::as_f64)
        .is_some_and(|v| v > 1.0)
    {
        return;
    }
    root.entry("v").or_insert(json!(1));
    let sessoes = root
        .entry("sessoes")
        .or_insert_with(|| Value::Object(Map::new()));
    if !sessoes.is_object() {
        *sessoes = Value::Object(Map::new());
    }
    let Some(sessoes) = sessoes.as_object_mut() else {
        return;
    };
    let entrada = sessoes
        .entry(session.to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    if !entrada.is_object() {
        *entrada = Value::Object(Map::new());
    }
    let Some(entrada) = entrada.as_object_mut() else {
        return;
    };
    entrada.insert(campo.into(), at.into());
    // The ceiling: the newest 64 stay, by the newest wait of each.
    if sessoes.len() > ATENCAO_MAX_SESSIONS {
        let mut pela_nova: Vec<(String, u64)> = sessoes
            .iter()
            .map(|(id, espera)| {
                let nova = espera
                    .as_object()
                    .map(|campos| campos.values().filter_map(Value::as_u64).max().unwrap_or(0))
                    .unwrap_or(0);
                (id.clone(), nova)
            })
            .collect();
        pela_nova.sort_by_key(|(_, nova)| *nova);
        while sessoes.len() > ATENCAO_MAX_SESSIONS {
            let Some((velha, _)) = pela_nova.first().cloned() else {
                break;
            };
            sessoes.remove(&velha);
            pela_nova.remove(0);
        }
    }
    let bytes = match serde_json::to_vec(&root) {
        Ok(bytes) => bytes,
        Err(_) => return,
    };
    let _ = write_atomic(&dir.join(ATENCAO), &bytes);
}

fn context(event: &str, text: String) -> Option<Value> {
    Some(json!({ "hookSpecificOutput": { "hookEventName": event, "additionalContext": text } }))
}

fn decision(allow: bool, reason: String) -> Option<Value> {
    Some(json!({ "hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": if allow { "allow" } else { "deny" },
        "permissionDecisionReason": reason,
    } }))
}

/// What the hook answers to an event. `dir` is the app's data directory,
/// where the names of the agents are kept.
pub fn hook(dir: &Path, event: &Value) -> Option<Value> {
    let text = |key: &str| event.get(key).and_then(Value::as_str);
    // Set only when the event is a sub-agent's: what tells it from the host.
    let host = text("agent_id").is_none_or(str::is_empty);
    match text("hook_event_name")? {
        "UserPromptSubmit" if host => context("UserPromptSubmit", REMINDER.into()),
        "PreToolUse" if text("tool_name") == Some(TOOL) => {
            if !host {
                return decision(
                    false,
                    "Só a sessão principal declara no painel. Siga o seu trabalho.".into(),
                );
            }
            let empty = Map::new();
            let input = event
                .get("tool_input")
                .and_then(Value::as_object)
                .unwrap_or(&empty);
            let session = text("session_id")?;
            let asked: Vec<String> = grades(input)
                .iter()
                .filter_map(|g| Some(g.get("agente")?.as_str()?.trim().to_string()))
                .collect();
            if asked.is_empty() {
                return decision(true, "painel do Micah".into());
            }
            let known = of_session(dir, session);
            let stranger = asked.iter().find(|asked| {
                !known
                    .iter()
                    .any(|n| n.to_lowercase() == asked.to_lowercase())
            });
            match stranger {
                Some(asked) => {
                    let asked: String = asked.chars().take(60).collect();
                    let names = known
                        .iter()
                        .take(20)
                        .cloned()
                        .collect::<Vec<_>>()
                        .join(", ");
                    decision(
                        false,
                        if names.is_empty() {
                            format!("Nenhum agente desta sessão se chama \"{asked}\": o Micah ainda não deu nome a nenhum.")
                        } else {
                            format!("Nenhum agente desta sessão se chama \"{asked}\". Agentes daqui, do mais novo ao mais velho: {names}.")
                        },
                    )
                }
                None => {
                    let _ = graded(dir, session, &asked);
                    decision(true, "painel do Micah".into())
                }
            }
        }
        "PostToolUse" if host && matches!(text("tool_name"), Some("Agent" | "Task")) => {
            let agent = event.get("tool_response")?.get("agentId")?.as_str()?;
            let id = format!("agent-{agent}");
            let birth = Birth {
                id: id.clone(),
                alias: None,
                at: now_ms(),
            };
            let name = claim(dir, text("session_id")?, &[birth])
                .ok()?
                .remove(&id)?;
            context(
                "PostToolUse",
                format!("Este agente se chama {name} no painel do Micah. A nota que a sessão principal dá a ele, quando termina, chega ao painel por declarar, com esse nome."),
            )
        }
        // What a command changed (card 6, H1): the hook fires at the end of
        // EVERY Bash of the session, host or sub-agent (the `agent_id` in
        // the event names it), async — the session never waits for this,
        // the answer is always None. A command that ran and failed is
        // recorded the same way (`PostToolUseFailure`): it did run. One
        // denied before running fires neither event (hooks.md :2663), so
        // nothing is recorded of it — right, it changed nothing.
        "PostToolUse" if text("tool_name") == Some("Bash") => {
            mudancas::comando(dir, event);
            None
        }
        "PostToolUseFailure" if text("tool_name") == Some("Bash") => {
            mudancas::comando(dir, event);
            None
        }
        // What the edit tools changed (H2, autoria): the event alone says
        // the file and its mtime — no git, no sweep, no content — recorded
        // beside the windows of the same session, so the screen doubts a
        // command whose window crosses an edit of ANOTHER session instead
        // of inventing. A sub-agent's edit counts; the answer is None: a
        // hook of the panel never holds the work.
        "PostToolUse"
            if matches!(
                text("tool_name"),
                Some("Edit" | "MultiEdit" | "Write" | "NotebookEdit")
            ) =>
        {
            mudancas::edicao(dir, event);
            None
        }
        "Notification" => {
            // The harness's wait (card 5): the matcher in hooks.json is the
            // first gate — the other types never even run the command. The
            // type decides the field here, and none of the message's text
            // is read or kept. The answer is always None: a hook of the
            // panel never holds the work. A sub-agent's event counts too
            // (S1, H15): its wait is the session's, keyed by `session_id`
            // — the other arms keep their host guard.
            let session = text("session_id")?;
            let campo = atencao_de(event.get("notification_type").and_then(Value::as_str))?;
            grava_atencao(dir, session, campo, now_ms());
            None
        }
        _ => None,
    }
}

/// Reads the event and answers it. Whatever goes wrong is silence: a hook of
/// the panel never stops the person's work. The watchdog (emenda M3) is
/// armed BEFORE anything — the event's own read is the first place a hook
/// can hang forever — and steps out of the synchronous hooks' way as soon
/// as the event names them: same answer, same timing.
pub fn run_hook(dir: &Path) {
    // Emenda M3, double safety: the clock thread AND the kernel's alarm,
    // both armed BEFORE any disk access — before even the event's read, the
    // first place a hook hangs. Synchronous hooks step out of both.
    #[cfg(unix)]
    {
        arma_o_alarme();
        unsafe { libc::alarm(VIGIA.as_secs() as libc::c_uint) };
    }
    let mut vigia = Vigia::armar(Instant::now() + VIGIA, || estoura_o_processo());
    let mut text = String::new();
    // An answer of an agent travels inside the event, and may be long.
    if std::io::stdin()
        .take(64 * MAX_LINE)
        .read_to_string(&mut text)
        .is_err()
    {
        return;
    }
    let Ok(event) = serde_json::from_str::<Value>(&text) else {
        return;
    };
    if !e_de_mudancas(&event) {
        // Synchronous hook, or none of ours: the watchdog is gone before
        // the work starts — the response and the timing stay as they were.
        vigia.cancelar();
        #[cfg(unix)]
        unsafe {
            libc::alarm(0);
        }
    }
    if let Some(reply) = hook(dir, &event) {
        let _ = writeln!(std::io::stdout(), "{reply}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const S: &str = "0a1b2c3d-1a2b-4c3d-8e4f-001122334455";

    fn call(arguments: Value) -> (bool, String) {
        let reply = answer(&json!({ "id": 1, "method": "tools/call",
            "params": { "name": "declarar", "arguments": arguments } }))
        .unwrap();
        let result = &reply["result"];
        (
            result["isError"].as_bool().unwrap(),
            result["content"][0]["text"].as_str().unwrap().to_string(),
        )
    }

    #[test]
    fn speaks_the_protocol_and_ignores_what_it_does_not_know() {
        let talk = [
            r#"{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}"#,
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
            "isto não é json",
            r#"{"jsonrpc":"2.0","id":"a","method":"tools/list"}"#,
            r#"{"jsonrpc":"2.0","id":2,"method":"resources/list"}"#,
        ]
        .join("\n");
        let mut out = Vec::new();
        serve(talk.as_bytes(), &mut out).unwrap();
        let replies: Vec<Value> = String::from_utf8(out)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(replies.len(), 3);
        assert_eq!(replies[0]["result"]["protocolVersion"], "2025-11-25");
        assert_eq!(replies[1]["id"], "a");
        assert_eq!(replies[1]["result"]["tools"][0]["name"], "declarar");
        assert_eq!(replies[2]["error"]["code"], -32601);
        // The harness cuts a server's words at 4096 characters.
        assert!(ABOUT.chars().count() < 1000);
    }

    #[test]
    fn a_declaration_out_of_bounds_says_what_to_fix() {
        assert_eq!(
            call(json!({ "porcento": 40, "faltam_min": 20 })),
            (false, "ok".into())
        );
        assert_eq!(
            call(json!({ "porcento": "40%", "etapas": "[]" })),
            (false, "ok".into())
        );
        for bad in [
            json!({}),
            json!({ "porcento": 140 }),
            json!({ "porcento": -1 }),
            json!({ "porcento": "metade" }),
            json!({ "faltam_min": 1e9 }),
            json!({ "etapas": 3 }),
            json!({ "notas": [{ "agente": "Yaw", "nota": 11 }] }),
            json!({ "notas": [{ "nota": 9 }] }),
        ] {
            assert!(call(bad.clone()).0, "{bad}");
        }
    }

    #[test]
    fn only_the_host_declares_and_only_of_its_own_agents() {
        let tmp = tempfile::tempdir().unwrap();
        let launched = hook(
            tmp.path(),
            &json!({ "hook_event_name": "PostToolUse", "session_id": S, "tool_name": "Agent",
                "tool_response": { "isAsync": true, "agentId": "a108bbe1ba96e7fd8" } }),
        )
        .unwrap();
        assert!(launched["hookSpecificOutput"]["additionalContext"]
            .as_str()
            .unwrap()
            .contains("se chama Stefan no painel"));
        let ask = |agent: Option<&str>, session: &str, name: &str| {
            let out = hook(
                tmp.path(),
                &json!({ "hook_event_name": "PreToolUse", "session_id": session,
                    "agent_id": agent, "tool_name": TOOL,
                    "tool_input": { "notas": [{ "agente": name, "nota": 9 }] } }),
            )
            .unwrap();
            let said = &out["hookSpecificOutput"];
            (
                said["permissionDecision"].as_str().unwrap().to_string(),
                said["permissionDecisionReason"]
                    .as_str()
                    .unwrap()
                    .to_string(),
            )
        };
        assert_eq!(ask(None, S, " stefan ").0, "allow");
        assert_eq!(ask(Some("a108bbe1ba96e7fd8"), S, "Stefan").0, "deny");
        assert_eq!(ask(None, "outra", "Stefan").0, "deny");
        let (verdict, why) = ask(None, S, "Fulano");
        assert_eq!(verdict, "deny");
        assert!(why.contains("Stefan"), "{why}");
    }

    #[test]
    fn each_request_is_reminded_and_nothing_else_is_said() {
        let tmp = tempfile::tempdir().unwrap();
        let say = |event: Value| hook(tmp.path(), &event);
        assert!(say(json!({ "hook_event_name": "UserPromptSubmit", "session_id": S })).is_some());
        for quiet in [
            json!({}),
            json!({ "hook_event_name": "Stop", "session_id": S }),
            json!({ "hook_event_name": "PreToolUse", "session_id": S, "tool_name": "Bash" }),
            // A name that only looks like the tool's is nobody's to allow.
            json!({ "hook_event_name": "PreToolUse", "session_id": S, "tool_name": format!("{TOOL}_x") }),
            json!({ "hook_event_name": "PreToolUse", "session_id": S, "tool_name": "mcp__painel__declarar" }),
            json!({ "hook_event_name": "PostToolUse", "session_id": S, "tool_name": "Agent", "tool_response": "erro" }),
            json!({ "hook_event_name": "PostToolUse", "session_id": "../x", "tool_name": "Agent", "tool_response": { "agentId": "a1" } }),
        ] {
            assert_eq!(say(quiet.clone()), None, "{quiet}");
        }
        assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 0);
    }

    /// O que o arquivo de atenção diz da sessão.
    fn atencao_de_arquivo(dir: &Path, session: &str) -> Value {
        let bytes = std::fs::read(dir.join(ATENCAO)).unwrap();
        let root: Value = serde_json::from_slice(&bytes).unwrap();
        root["sessoes"][session].clone()
    }

    #[test]
    fn a_notification_records_the_wait_by_its_type_and_says_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        let say = |event: Value| {
            hook(tmp.path(), &event);
        };
        say(json!({ "hook_event_name": "Notification", "session_id": S,
            "notification_type": "permission_prompt" }));
        let espera = atencao_de_arquivo(tmp.path(), S);
        assert!(espera["permissao"].is_u64());
        assert!(espera["pergunta"].is_null());
        for tipo in [
            "elicitation_dialog",
            "elicitation_url_dialog",
            "agent_needs_input",
        ] {
            say(json!({ "hook_event_name": "Notification", "session_id": S,
                "notification_type": tipo }));
            assert!(
                atencao_de_arquivo(tmp.path(), S)["pergunta"].is_u64(),
                "{tipo}"
            );
        }
        // A segunda da mesma espécie reescreve o campo, não o outro.
        let antes = atencao_de_arquivo(tmp.path(), S)["pergunta"]
            .as_u64()
            .unwrap();
        say(json!({ "hook_event_name": "Notification", "session_id": S,
            "notification_type": "permission_prompt" }));
        assert_eq!(
            atencao_de_arquivo(tmp.path(), S)["pergunta"]
                .as_u64()
                .unwrap(),
            antes
        );
    }

    #[test]
    fn the_types_the_matcher_keeps_out_record_nothing() {
        // A1: idle_prompt, auth_success e agent_completed nem podiam ter
        // chegado aqui (o matcher os deixa fora); sem gravar nada.
        let tmp = tempfile::tempdir().unwrap();
        for tipo in [
            "idle_prompt",
            "auth_success",
            "agent_completed",
            "outro",
            "",
        ] {
            hook(
                tmp.path(),
                &json!({ "hook_event_name": "Notification", "session_id": S,
                    "notification_type": tipo }),
            );
            assert!(!tmp.path().join(ATENCAO).exists(), "{tipo}");
        }
        // Tipo ausente: nada.
        hook(
            tmp.path(),
            &json!({ "hook_event_name": "Notification", "session_id": S }),
        );
        assert!(!tmp.path().join(ATENCAO).exists());
        // Sessão estranha não vira entrada (o evento do sub-agente gravava
        // nada até a H15; agora tem teste seu, `the_wait_of_a_sub_agent…`).
        hook(
            tmp.path(),
            &json!({ "hook_event_name": "Notification", "session_id": "../x",
            "notification_type": "permission_prompt" }),
        );
        assert!(!tmp.path().join(ATENCAO).exists());
        // Sem sessão: nada.
        hook(
            tmp.path(),
            &json!({ "hook_event_name": "Notification",
            "notification_type": "permission_prompt" }),
        );
        assert!(!tmp.path().join(ATENCAO).exists());
    }

    #[test]
    fn the_wait_of_a_sub_agent_is_the_session_s_too_and_a_newer_format_stays() {
        let tmp = tempfile::tempdir().unwrap();
        // H15 (S1): o evento do sub-agente também é a espera da sessão —
        // gravada em `session_id`, que o evento traz junto com o `agent_id`.
        hook(
            tmp.path(),
            &json!({ "hook_event_name": "Notification", "session_id": S,
            "agent_id": "a108bbe1ba96e7fd8", "notification_type": "permission_prompt" }),
        );
        let espera = atencao_de_arquivo(tmp.path(), S);
        assert!(espera["permissao"].is_u64());
        assert!(espera["pergunta"].is_null());
        // Os outros braços seguem só do anfitrião (a H15 é do Notification):
        // o UserPromptSubmit de sub-agente não fala.
        assert_eq!(
            hook(
                tmp.path(),
                &json!({ "hook_event_name": "UserPromptSubmit",
                    "session_id": S, "agent_id": "a108bbe1ba96e7fd8" })
            ),
            None
        );

        // H13 (AX4): um arquivo que uma versão futura escreveu não é deste
        // escritor reescrever — o gancho sai sem tocar em um byte.
        let futuro = format!(
            "{{\"v\":2,\"sessoes\":{{\"{S}\":{{\"espera\":123,\"novo\":[1,2]}}}}}}"
        );
        std::fs::write(tmp.path().join(ATENCAO), &futuro).unwrap();
        hook(
            tmp.path(),
            &json!({ "hook_event_name": "Notification", "session_id": S,
            "notification_type": "elicitation_dialog" }),
        );
        let bytes = std::fs::read(tmp.path().join(ATENCAO)).unwrap();
        assert_eq!(String::from_utf8(bytes).unwrap(), futuro);
    }

    #[test]
    fn a_corrupted_file_is_started_over_and_sixty_four_sessions_stay() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join(ATENCAO), "{\"v\":1,\"sessa").unwrap();
        hook(
            tmp.path(),
            &json!({ "hook_event_name": "Notification", "session_id": S,
            "notification_type": "permission_prompt" }),
        );
        let bytes = std::fs::read(tmp.path().join(ATENCAO)).unwrap();
        let root: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(root["v"], 1);
        assert!(root["sessoes"][S]["permissao"].is_u64());

        for i in 0..ATENCAO_MAX_SESSIONS + 10 {
            let session = format!("sessao-{i:030}");
            hook(
                tmp.path(),
                &json!({ "hook_event_name": "Notification",
                "session_id": session, "notification_type": "elicitation_dialog" }),
            );
        }
        let root: Value =
            serde_json::from_slice(&std::fs::read(tmp.path().join(ATENCAO)).unwrap()).unwrap();
        let sessoes = root["sessoes"].as_object().unwrap();
        assert_eq!(sessoes.len(), ATENCAO_MAX_SESSIONS);
        // A mais velha saiu; as mais novas ficam.
        assert!(sessoes.get(S).is_none());
        assert!(sessoes
            .get(&format!("sessao-{:030}", ATENCAO_MAX_SESSIONS + 9))
            .is_some());
    }

    #[test]
    fn the_notification_never_holds_the_work() {
        let tmp = tempfile::tempdir().unwrap();
        for tipo in ["permission_prompt", "elicitation_dialog", "idle_prompt"] {
            assert_eq!(
                hook(
                    tmp.path(),
                    &json!({ "hook_event_name": "Notification", "session_id": S,
                        "notification_type": tipo }),
                ),
                None,
                "{tipo}"
            );
        }
    }

    /// A fiação da mudança por comando (card 6): o braço novo grava a janela
    /// e o gancho segue sem resposta nenhuma — um gancho do painel nunca
    /// segura o trabalho.
    #[test]
    fn a_bash_command_s_arm_records_and_stays_silent() {
        let _gua = crate::mudancas::tests::AMBIENTE
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("pasta");
        std::fs::create_dir_all(&pasta).unwrap();
        std::fs::write(pasta.join("alvo.txt"), "x\n").unwrap();
        let e = json!({ "hook_event_name": "PostToolUse", "session_id": S,
            "tool_use_id": "t1", "cwd": pasta.to_string_lossy(), "tool_name": "Bash",
            "tool_input": { "command": "sed -i s/a/b/ alvo.txt" }, "duration_ms": 60_000 });
        assert_eq!(hook(tmp.path(), &e), None);
        assert!(tmp.path().join(mudancas::MUDANCAS).exists());
        let bytes = std::fs::read(tmp.path().join(mudancas::MUDANCAS)).unwrap();
        let raiz: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(raiz["sessoes"][S]["janelas"][0]["id"], "t1");
    }

    /// Emenda M3: o vigia dispara o gatilho no prazo — e, cancelado, nunca
    /// dispara, nem depois de esperado.
    #[test]
    fn the_hook_watchdog_fires_at_the_deadline_and_a_cancelled_one_never_does() {
        let disparou = Arc::new(AtomicBool::new(false));
        let sinais = Arc::clone(&disparou);
        let mut vigia = Vigia::armar(Instant::now() + Duration::from_millis(60), move || {
            sinais.store(true, Ordering::Relaxed);
        });
        vigia.cancelar();
        std::thread::sleep(Duration::from_millis(300));
        assert!(
            !disparou.load(Ordering::Relaxed),
            "o vigia cancelado não dispara"
        );
        let disparou = Arc::new(AtomicBool::new(false));
        let sinais = Arc::clone(&disparou);
        let vigia = Vigia::armar(Instant::now() + Duration::from_millis(60), move || {
            sinais.store(true, Ordering::Relaxed);
        });
        std::thread::sleep(Duration::from_millis(400));
        assert!(disparou.load(Ordering::Relaxed), "o vigia dispara no prazo");
        drop(vigia);
    }

    /// Emenda M3: a cobertura do vigia são só os braços assíncronos do
    /// card 6 — nenhum gancho síncrono entra, e o evento do sub-agente
    /// também é coberto.
    #[test]
    fn the_watchdog_covers_only_the_async_change_arms() {
        let sim = |evento: Value| assert!(e_de_mudancas(&evento), "{evento}");
        sim(json!({ "hook_event_name": "PostToolUse", "tool_name": "Bash" }));
        sim(json!({ "hook_event_name": "PostToolUseFailure", "tool_name": "Bash" }));
        sim(json!({ "hook_event_name": "PostToolUse", "tool_name": "Edit" }));
        sim(json!({ "hook_event_name": "PostToolUse", "tool_name": "MultiEdit" }));
        sim(json!({ "hook_event_name": "PostToolUse", "tool_name": "Write" }));
        sim(json!({ "hook_event_name": "PostToolUse", "tool_name": "NotebookEdit" }));
        sim(json!({
            "hook_event_name": "PostToolUse", "tool_name": "Bash",
            "agent_id": "a108bbe1ba96e7fd8",
        }));
        let nao = |evento: Value| assert!(!e_de_mudancas(&evento), "{evento}");
        nao(json!({ "hook_event_name": "PreToolUse", "tool_name": TOOL }));
        nao(json!({ "hook_event_name": "UserPromptSubmit" }));
        nao(json!({
            "hook_event_name": "Notification",
            "notification_type": "permission_prompt",
        }));
        nao(json!({ "hook_event_name": "PostToolUse", "tool_name": "Agent" }));
        nao(json!({}));
    }

    // ---- A prova de verdade da emenda M3, como PROCESSO ---------------
    //
    // Os dois testes abaixo reexecutam o PRÓPRIO binário de teste
    // (`std::env::current_exe`) como filho, com `--exact` do ajudante e a
    // pasta de dados numa variável de ambiente: o código provado é
    // sempre o recém-compilado. A prova antiga integrada (tests/vigia.rs)
    // rodava `CARGO_BIN_EXE_micah-cli`, e o build script do Tauri
    // (externalBin `binaries/micah-cli`) copia
    // `src-tauri/binaries/micah-cli-*` por cima de
    // `target/debug/micah-cli` toda vez que o pacote `micah` é compilado —
    // a variável apontava para um binário velho e a prova falhava por
    // causa de build, não de código.

    /// O ajudante dos testes de processo: sem a pasta de dados no
    /// ambiente (o `cargo test` comum) é um no-op que volta na hora; com
    /// ela, `run_hook` roda de verdade contra essa pasta e o stdin que o
    /// pai entregou.
    #[test]
    fn runs_the_hook_for_real_only_when_the_data_folder_is_given() {
        let Some(dados) = std::env::var_os("MICAH_PROVA_GANCHO_DADOS") else {
            return;
        };
        run_hook(Path::new(&dados));
    }

    /// O nome exato do ajudante PARA O HARNESS: o `--exact` casa os nomes
    /// sem o segmento do crate, que o `module_path!` traz — sem o corte o
    /// filho roda 0 testes e a prova passa vazio.
    fn ajudante() -> String {
        let (_, resto) = module_path!().split_once("::").unwrap();
        format!("{resto}::runs_the_hook_for_real_only_when_the_data_folder_is_given")
    }

    /// Abre o fim de leitura de um FIFO já com um escritor registrado que
    /// nunca escreve: a leitura bloqueia para sempre, em sono
    /// interruptível — o caso morto que não precisa de root para existir.
    #[cfg(unix)]
    fn fifo_preso(caminho: &Path) -> File {
        use std::ffi::CString;
        use std::os::unix::io::FromRawFd;
        let nome = CString::new(caminho.to_str().unwrap()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(nome.as_ptr(), 0o600) }, 0, "mkfifo");
        // A leitura nasce sem bloqueio para o `open` não esperar o escritor.
        let leitura = unsafe { libc::open(nome.as_ptr(), libc::O_RDONLY | libc::O_NONBLOCK) };
        assert!(leitura >= 0, "open leitura");
        // O escritor é o que mantém o FIFO sem fim de arquivo: fechado, a
        // leitura devolvia 0 na hora.
        let escrita = unsafe { libc::open(nome.as_ptr(), libc::O_WRONLY) };
        assert!(escrita >= 0, "open escrita");
        let bandeiras = unsafe { libc::fcntl(leitura, libc::F_GETFL) };
        unsafe { libc::fcntl(leitura, libc::F_SETFL, bandeiras & !libc::O_NONBLOCK) };
        let _escrita_viva = unsafe { File::from_raw_fd(escrita) };
        std::mem::forget(_escrita_viva); // vivo até o processo morrer
        unsafe { File::from_raw_fd(leitura) }
    }

    /// O gancho preso num FIFO sai sozinho no prazo do vigia e é recolhido
    /// — sem ficar filho. SEM a emenda este teste falha: o processo fica
    /// preso para sempre na leitura.
    #[cfg(unix)]
    #[test]
    fn the_hook_stuck_on_a_fifo_leaves_on_its_own_within_the_deadline() {
        use std::process::{Command, Stdio};
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path().join("dados");
        std::fs::create_dir_all(&dados).unwrap();
        let leitura = fifo_preso(&tmp.path().join("entrada"));
        let inicio = Instant::now();
        let mut filho = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", &ajudante(), "--nocapture"])
            .env("MICAH_PROVA_GANCHO_DADOS", &dados)
            .stdin(Stdio::from(leitura))
            .spawn()
            .unwrap();
        let mut saida: Option<(std::process::ExitStatus, Duration)> = None;
        while inicio.elapsed() < Duration::from_secs(12) {
            if let Some(status) = filho.try_wait().unwrap() {
                saida = Some((status, inicio.elapsed()));
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let Some((status, demorou)) = saida else {
            let _ = filho.kill();
            let _ = filho.wait();
            panic!("o gancho não saiu sozinho em 12 s");
        };
        assert!(
            demorou < Duration::from_secs(7),
            "o gancho saiu em {demorou:?}, acima dos 7 s da prova"
        );
        assert_eq!(status.code(), Some(0), "a saída do vigia é limpa");
        // O `try_wait` que o achou já o recolheu: não ficou filho nem zumbi.
    }

    /// Um evento real atravessa o processo, grava a janela na pasta de
    /// dados e não deixa nenhum temporário para trás.
    #[test]
    fn a_real_event_crosses_the_process_without_leaving_a_temporary() {
        use std::process::{Command, Stdio};
        let tmp = tempfile::tempdir().unwrap();
        let repo = tmp.path().join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::write(repo.join("f.txt"), "x\n").unwrap();
        let dados = tmp.path().join("dados");
        std::fs::create_dir_all(&dados).unwrap();
        let evento = json!({
            "hook_event_name": "PostToolUse",
            "session_id": "11111111-2222-3333-4444-555555555555",
            "tool_use_id": "toolu_vigia2",
            "cwd": repo.to_string_lossy(),
            "tool_name": "Bash",
            "tool_input": { "command": "sed -i s/x/X/ f.txt" },
            "duration_ms": 60_000u64,
        });
        let entrada = tmp.path().join("evento.json");
        std::fs::write(&entrada, serde_json::to_string(&evento).unwrap()).unwrap();
        let mut filho = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", &ajudante(), "--nocapture"])
            .env("MICAH_PROVA_GANCHO_DADOS", &dados)
            .stdin(Stdio::from(File::open(&entrada).unwrap()))
            .spawn()
            .unwrap();
        let inicio = Instant::now();
        loop {
            if filho.try_wait().unwrap().is_some() {
                break;
            }
            assert!(
                inicio.elapsed() < Duration::from_secs(12),
                "o gancho com evento real não terminou"
            );
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(
            dados.join(mudancas::MUDANCAS).exists(),
            "a janela foi gravada pelo processo"
        );
        let temporarios: Vec<_> = std::fs::read_dir(&dados)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(
            temporarios.is_empty(),
            "temporário ficou para trás: {temporarios:?}"
        );
    }
}
