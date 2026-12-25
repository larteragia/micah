//! The plugin that gives each Claude session of the app's tabs the tool it
//! declares its request with (`micah-cli painel`, crates/micah-cli).
//!
//! It is the app's, written in the app's data directory at boot and named to
//! the session by an environment variable of its shell. No file of the
//! person's Claude Code is read or changed, and a `claude` opened outside the
//! app never sees it.

use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde_json::{json, Value};
use tauri::Manager;

use crate::modules::fs::file::write_atomic;

/// Read by Claude Code 2.1.280 and later; the ones before ignore it, and the
/// panel says "sem estimativa".
pub const ENV: &str = "CLAUDE_CODE_PLUGIN_DIRS";
const DIR: &str = "painel-claude";
/// The tool as the harness names it: plugin `micah`, server `painel`.
const TOOL: &str = "mcp__plugin_micah_painel__declarar";
/// The waits the plugin records (card 5), in the app's data directory.
const ATENCAO: &str = "micah-atencao.json";
/// What Bash commands changed (card 6), beside the waits.
const MUDANCAS: &str = "micah-mudancas.json";
/// The types of `Notification` that are the person's to answer; the matcher
/// keeps every other out, and the CLI classifies by the same list.
const NOTIFICATION_MATCHER: &str =
    "permission_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input";

static READY: OnceLock<PathBuf> = OnceLock::new();

/// Writes the plugin and lets the shells opened from here on carry it.
pub fn start(data: &Path, cli: &Path) {
    match write(data, cli) {
        Ok(dir) => {
            let _ = READY.set(dir);
        }
        Err(e) => log::warn!("could not write the panel's plugin: {e}"),
    }
}

/// Only what changed is written, each file whole: a session may be reading it.
fn put(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if std::fs::read(path).is_ok_and(|now| now == bytes) {
        return Ok(());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    write_atomic(path, bytes)
}

fn write(data: &Path, cli: &Path) -> std::io::Result<PathBuf> {
    let root = data.join(DIR);
    // The separator splits the variable: such a path would name two others.
    if std::env::join_paths([&root]).is_err() {
        return Err(ErrorKind::InvalidInput.into());
    }
    let bin = if cfg!(windows) {
        "micah-cli.exe"
    } else {
        "micah-cli"
    };
    // A copy: a session outlives the app that opened it, and the place the
    // app was running from.
    let program = root.join(bin);
    if let Err(e) = put(&program, &std::fs::read(cli)?) {
        // Windows does not replace a program that is running: the one there serves.
        if !program.is_file() {
            return Err(e);
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755))?;
    }
    let command = format!("${{CLAUDE_PLUGIN_ROOT}}/{bin}");
    let hook = json!([{
        "type": "command",
        "command": command,
        "args": ["painel", "gancho", data.to_string_lossy()],
        "timeout": 5,
    }]);
    // What a command changed (card 6): the hook fires at the end of every
    // Bash, async INSIDE the hook (H11) — the session never waits for the
    // git of the background, and the harness applies no timeout to it (the
    // program ends on its own in at most 6 s). The timeout field stays for
    // the fake cli of the jaula, which requires it (X7).
    let hook_async = json!([{
        "type": "command",
        "command": command,
        "args": ["painel", "gancho", data.to_string_lossy()],
        "async": true,
        "timeout": 5,
    }]);
    for (path, content) in [
        (
            ".claude-plugin/plugin.json",
            json!({
                "name": "micah",
                "version": env!("CARGO_PKG_VERSION"),
                "description": "O painel AI at Work do Micah",
            }),
        ),
        (
            ".mcp.json",
            json!({ "mcpServers": { "painel": {
                "command": command,
                "args": ["painel", "mcp"],
                "alwaysLoad": true,
                // It answers at once; without this a lost answer holds the
                // session for the harness's 30 minutes.
                "timeout": 10_000,
            } } }),
        ),
        (
            "hooks/hooks.json",
            json!({ "hooks": {
                "UserPromptSubmit": [{ "hooks": hook }],
                "PreToolUse": [{ "matcher": TOOL, "hooks": hook }],
                "PostToolUse": [
                    { "matcher": "Agent|Task", "hooks": hook },
                    { "matcher": "Bash", "hooks": hook_async },
                    // The edits of the tools themselves (H2, autoria): the
                    // path and the mtime of every Edit/Write of the session
                    // are recorded too, so a command's window that crosses
                    // an edit of ANOTHER session reads "autoria incerta" on
                    // both tabs, and the session's own edits keep their own
                    // rows (never doubled).
                    {
                        "matcher": "Edit|MultiEdit|Write|NotebookEdit",
                        "hooks": hook_async,
                    },
                ],
                // A command that ran and failed also changed files: recorded
                // the same way. One denied before running fires neither
                // event, so nothing is recorded of it (H1).
                "PostToolUseFailure": [{ "matcher": "Bash", "hooks": hook_async }],
                // The wait that is the person's (card 5): the matcher is the
                // first gate — idle_prompt, auth_success, agent_completed and
                // the rest never even run the command; without it every tab
                // idle ~60 s after an answer would light up (A1).
                "Notification": [{ "matcher": NOTIFICATION_MATCHER, "hooks": hook }],
            } }),
        ),
    ] {
        put(&root.join(path), &serde_json::to_vec_pretty(&content)?)?;
    }
    Ok(root)
}

/// The value of [`ENV`] for a shell of the app: what the person already had
/// there, and the plugin once. None while there is no plugin to name.
pub fn env_value() -> Option<OsString> {
    with_plugin(std::env::var_os(ENV).as_deref(), READY.get()?)
}

/// A session id that may name an entry: the harness's uuids, nothing else.
fn id_de_sessao_ok(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// The waits the plugin recorded, by session: at most the two fields it
/// knows, with stamps a number can vouch for. A file that is absent, not an
/// object, of a later format, or corrupted, is no wait at all.
pub fn atencao(data: &Path) -> BTreeMap<String, BTreeMap<String, u64>> {
    let Ok(bytes) = std::fs::read(data.join(ATENCAO)) else {
        return BTreeMap::new();
    };
    let Ok(Value::Object(root)) = serde_json::from_slice::<Value>(&bytes) else {
        return BTreeMap::new();
    };
    if root
        .get("v")
        .and_then(Value::as_f64)
        .is_some_and(|v| v > 1.0)
    {
        return BTreeMap::new();
    }
    let Some(Value::Object(sessoes)) = root.get("sessoes") else {
        return BTreeMap::new();
    };
    sessoes
        .iter()
        .filter(|(id, _)| id_de_sessao_ok(id))
        .filter_map(|(id, espera)| {
            let campos = espera.as_object()?;
            let limpos: BTreeMap<String, u64> = campos
                .iter()
                .filter(|(campo, _)| matches!(campo.as_str(), "permissao" | "pergunta"))
                .filter_map(|(campo, at)| Some((campo.clone(), at.as_u64()?)))
                .collect();
            (!limpos.is_empty()).then(|| (id.clone(), limpos))
        })
        .collect()
}

/// What Bash commands changed (card 6), by session: the windows the CLI's
/// arm recorded, field by field, and only a whole window stands — and the
/// edits the CLI saw the tools make (H2), the path and the mtime alone. A
/// file that is absent, not an object, of a later format, or corrupted, is
/// no change at all (H6) — the panel then shows the tool edits alone. A
/// session of edits alone is a session too: it does not vanish.
pub fn mudancas(data: &Path) -> Value {
    let vazio = || json!({ "v": 1, "sessoes": {} });
    let Ok(bytes) = std::fs::read(data.join(MUDANCAS)) else {
        return vazio();
    };
    let Ok(Value::Object(root)) = serde_json::from_slice::<Value>(&bytes) else {
        return vazio();
    };
    if root
        .get("v")
        .and_then(Value::as_f64)
        .is_some_and(|v| v > 1.0)
    {
        return vazio();
    }
    let Some(Value::Object(sessoes)) = root.get("sessoes") else {
        return vazio();
    };
    let mut limpas = serde_json::Map::new();
    for (id, entrada) in sessoes {
        if !id_de_sessao_ok(id) {
            continue;
        }
        let janelas = entrada
            .get("janelas")
            .and_then(Value::as_array)
            .map(|todas| todas.iter().filter_map(janela_limpa).collect::<Vec<_>>());
        let edicoes = entrada
            .get("edicoes")
            .and_then(Value::as_array)
            .map(|todas| todas.iter().filter_map(edicao_limpa).collect::<Vec<_>>());
        let sem_janelas = janelas.as_ref().is_none_or(Vec::is_empty);
        let sem_edicoes = edicoes.as_ref().is_none_or(Vec::is_empty);
        if sem_janelas && sem_edicoes {
            continue;
        }
        let mut limpa = serde_json::Map::new();
        if !sem_janelas {
            limpa.insert("janelas".into(), json!(janelas.unwrap()));
        }
        if !sem_edicoes {
            limpa.insert("edicoes".into(), json!(edicoes.unwrap()));
        }
        limpas.insert(id.clone(), Value::Object(limpa));
    }
    json!({ "v": 1, "sessoes": limpas })
}

/// One edit the gancho saw (H2): only the path and the mtime — no content
/// of a file and no text of the tool ever lands in the file, and none
/// crosses this reader. One without both whole is no edit.
fn edicao_limpa(edicao: &Value) -> Option<Value> {
    let p = edicao
        .get("p")
        .and_then(Value::as_str)
        .filter(|p| !p.is_empty() && p.chars().count() <= 1024)?;
    let m = edicao.get("m").and_then(Value::as_u64)?;
    Some(json!({ "p": p, "m": m }))
}

/// One window, only with the fields the shape knows (decisão 5): the id,
/// the folder, the slack window (H7) and its duration without the slack,
/// the files with whole paths and their numbers, `mais` and `corte`.
fn janela_limpa(janela: &Value) -> Option<Value> {
    let texto = |chave: &str, maximo: usize| {
        janela
            .get(chave)
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.chars().count() <= maximo)
            .map(str::to_string)
    };
    let numero = |chave: &str| janela.get(chave).and_then(Value::as_u64);
    let mut limpa = serde_json::Map::new();
    let id = texto("id", 160)?;
    limpa.insert("id".into(), json!(id));
    if let Some(agente) = texto("agente", 128) {
        limpa.insert("agente".into(), json!(agente));
    }
    let pasta = texto("pasta", 1024)?;
    limpa.insert("pasta".into(), json!(pasta));
    if let Some(raiz) = texto("raiz", 1024) {
        limpa.insert("raiz".into(), json!(raiz));
    }
    let de = numero("de")?;
    let ate = numero("ate")?;
    let dur = numero("dur")?;
    limpa.insert("de".into(), json!(de));
    limpa.insert("ate".into(), json!(ate));
    limpa.insert("dur".into(), json!(dur));
    let arquivos = janela.get("arquivos").and_then(Value::as_array)?;
    let mut boas = Vec::new();
    for arquivo in arquivos {
        let Some(p) = arquivo
            .get("p")
            .and_then(Value::as_str)
            .filter(|p| !p.is_empty() && p.chars().count() <= 1024)
        else {
            continue;
        };
        let Some(m) = arquivo.get("m").and_then(Value::as_u64) else {
            continue;
        };
        let mut boa = serde_json::Map::new();
        boa.insert("p".into(), json!(p));
        boa.insert("m".into(), json!(m));
        for chave in ["l", "a", "r"] {
            if let Some(n) = arquivo.get(chave).and_then(Value::as_u64) {
                boa.insert(chave.into(), json!(n));
            }
        }
        // `d`: the command deleted the file (R4) — the screen shows it so.
        for chave in ["n", "c", "d"] {
            if arquivo.get(chave).and_then(Value::as_bool) == Some(true) {
                boa.insert(chave.into(), json!(true));
            }
        }
        boas.push(Value::Object(boa));
    }
    if boas.is_empty() {
        return None;
    }
    limpa.insert("arquivos".into(), json!(boas));
    if let Some(mais) = numero("mais") {
        limpa.insert("mais".into(), json!(mais));
    }
    if janela.get("corte").and_then(Value::as_bool) == Some(true) {
        limpa.insert("corte".into(), json!(true));
    }
    Some(Value::Object(limpa))
}

/// The stamp of the file itself (R5): `<mtime em ns>-<tamanho>`, `"0"`
/// without the file. Not the newest `ate` of the windows: hooks run in the
/// background and finish out of order, and a window recorded later with a
/// smaller `ate` has to reach a screen that holds the old stamp.
pub fn carimbo(dados: &Path) -> String {
    use std::time::UNIX_EPOCH;
    let Ok(meta) = std::fs::metadata(dados.join(MUDANCAS)) else {
        return "0".into();
    };
    let ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{ns}-{}", meta.len())
}

/// What the tabs read in one round: the waits, and the changes with their
/// stamp. With the stamp the screen already holds, the changes' content
/// stays with the screen — only the stamp goes (H12). Without the
/// parameter (the screen of today), everything goes, so the shape never
/// breaks.
pub fn resposta(dados: &Path, mudancas_desde: Option<String>) -> Value {
    let sessoes = atencao(dados);
    let mudancas = mudancas(dados);
    let carimbo = carimbo(dados);
    let mut resposta = json!({ "sessoes": sessoes, "mudancasCarimbo": carimbo });
    if mudancas_desde.as_deref() != Some(&carimbo) {
        resposta["mudancas"] = mudancas;
    }
    resposta
}

/// What the tabs read to light the lilás of a wait, and now also the
/// changes of commands: the plugin's own files, once a round.
#[tauri::command]
pub async fn painel_atencao_load(
    app: tauri::AppHandle,
    mudancas_desde: Option<String>,
) -> Result<Value, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(resposta(&dir, mudancas_desde))
}

fn with_plugin(now: Option<&OsStr>, ours: &Path) -> Option<OsString> {
    let theirs = now
        .into_iter()
        .flat_map(std::env::split_paths)
        .filter(|p| !p.as_os_str().is_empty() && p != ours);
    std::env::join_paths(theirs.chain([ours.to_path_buf()])).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn the_plugin_is_whole_and_written_once() {
        let tmp = tempfile::tempdir().unwrap();
        let cli = tmp.path().join("cli-de-origem");
        std::fs::write(&cli, "um").unwrap();
        let root = write(tmp.path(), &cli).unwrap();
        let read = |p: &str| -> Value {
            serde_json::from_slice(&std::fs::read(root.join(p)).unwrap()).unwrap()
        };
        assert_eq!(read(".claude-plugin/plugin.json")["name"], "micah");
        assert_eq!(
            read(".mcp.json")["mcpServers"]["painel"]["alwaysLoad"],
            true
        );
        assert_eq!(read(".mcp.json")["mcpServers"]["painel"]["timeout"], 10_000);
        let hooks = read("hooks/hooks.json");
        assert_eq!(hooks["hooks"]["PreToolUse"][0]["matcher"], TOOL);
        assert_eq!(
            hooks["hooks"]["UserPromptSubmit"][0]["hooks"][0]["args"][2],
            tmp.path().to_str().unwrap()
        );
        // O pedido de espera (card 5): o evento está lá, e o matcher é o
        // primeiro portão com os quatro tipos e nenhum outro (A1).
        assert_eq!(
            hooks["hooks"]["Notification"][0]["matcher"],
            "permission_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input"
        );
        assert_eq!(
            hooks["hooks"]["Notification"][0]["hooks"][0]["args"][2],
            tmp.path().to_str().unwrap()
        );
        assert_eq!(hooks["hooks"]["Notification"][0]["hooks"][0]["timeout"], 5);
        // A mudança por comando (card 6, H1): o PostToolUse segue com o do
        // Agent|Task e ganha o do Bash; o async fica DENTRO do gancho (H11),
        // com o timeout que o cli de mentira da jaula exige (X7). Um comando
        // que falhou também rodou: PostToolUseFailure grava igual.
        assert_eq!(hooks["hooks"]["PostToolUse"][0]["matcher"], "Agent|Task");
        assert!(hooks["hooks"]["PostToolUse"][0]["hooks"][0]["async"].is_null());
        assert_eq!(hooks["hooks"]["PostToolUse"][1]["matcher"], "Bash");
        assert_eq!(
            hooks["hooks"]["PostToolUse"][1]["hooks"][0]["async"],
            true
        );
        assert_eq!(hooks["hooks"]["PostToolUse"][1]["hooks"][0]["timeout"], 5);
        assert_eq!(
            hooks["hooks"]["PostToolUse"][1]["hooks"][0]["args"][2],
            tmp.path().to_str().unwrap()
        );
        assert_eq!(hooks["hooks"]["PostToolUseFailure"][0]["matcher"], "Bash");
        assert_eq!(
            hooks["hooks"]["PostToolUseFailure"][0]["hooks"][0]["async"],
            true
        );
        assert_eq!(
            hooks["hooks"]["PostToolUseFailure"][0]["hooks"][0]["timeout"],
            5
        );
        // A autoria (H2): o braço das ferramentas de edição segue no mesmo
        // gancho async do Bash, com os quatro nomes no matcher.
        assert_eq!(
            hooks["hooks"]["PostToolUse"][2]["matcher"],
            "Edit|MultiEdit|Write|NotebookEdit"
        );
        assert_eq!(hooks["hooks"]["PostToolUse"][2]["hooks"][0]["async"], true);
        assert_eq!(hooks["hooks"]["PostToolUse"][2]["hooks"][0]["timeout"], 5);
        assert_eq!(
            hooks["hooks"]["PostToolUse"][2]["hooks"][0]["args"][2],
            tmp.path().to_str().unwrap()
        );
        let at = |p: &str| std::fs::metadata(root.join(p)).unwrap().modified().unwrap();
        let before = at(".mcp.json");
        std::fs::write(&cli, "dois").unwrap();
        write(tmp.path(), &cli).unwrap();
        assert_eq!(at(".mcp.json"), before);
        let bin = if cfg!(windows) {
            "micah-cli.exe"
        } else {
            "micah-cli"
        };
        assert_eq!(std::fs::read(root.join(bin)).unwrap(), b"dois");
    }

    #[test]
    fn the_variable_keeps_what_the_person_put_there_and_never_repeats_ours() {
        let ours = Path::new("/dados/painel-claude");
        let join = |all: &[&str]| std::env::join_paths(all).unwrap();
        assert_eq!(
            with_plugin(None, ours),
            Some(join(&["/dados/painel-claude"]))
        );
        assert_eq!(
            with_plugin(Some(&join(&["/meu", "/dados/painel-claude"])), ours),
            Some(join(&["/meu", "/dados/painel-claude"]))
        );
    }

    /// A janela inteira passa; a de campo torto fica de fora (decisão 5).
    fn janela_de_exemplo(id: &str, ate: u64) -> Value {
        json!({
            "id": id, "pasta": "/pasta", "raiz": "/raiz", "de": ate.saturating_sub(3002),
            "ate": ate, "dur": 2,
            "arquivos": [
                { "p": "/raiz/f.txt", "m": ate - 62, "l": 1, "a": 1, "r": 1 },
                { "p": "/raiz/novo.txt", "m": ate - 10, "n": true },
                { "p": "/raiz/apagado.txt", "m": ate - 5, "d": true },
            ],
            "mais": 3, "corte": true,
        })
    }

    #[test]
    fn the_changes_reader_keeps_whole_windows_only() {
        let tmp = tempfile::tempdir().unwrap();
        // Ausente: vazio, sem erro (H6).
        assert_eq!(
            mudancas(tmp.path()),
            json!({ "v": 1, "sessoes": {} })
        );
        std::fs::write(
            tmp.path().join(MUDANCAS),
            json!({ "v": 1, "sessoes": { "0a1b2c3d-1a2b-4c3d-8e4f-001122334455": {
                "janelas": [
                    janela_de_exemplo("t1", 1_000),
                    // Sem id: a janela inteira sai.
                    json!({ "pasta": "/p", "de": 1, "ate": 2, "dur": 1,
                        "arquivos": [{ "p": "/p/f", "m": 1 }] }),
                    // Sem arquivos: sai também.
                    json!({ "id": "t3", "pasta": "/p", "de": 1, "ate": 2, "dur": 1 }),
                    // Arquivo sem m: só ele sai, a janela fica.
                    json!({ "id": "t4", "pasta": "/p", "de": 1, "ate": 2, "dur": 1,
                        "arquivos": [{ "p": "/p/f" }, { "p": "/p/g", "m": 2 }] }),
                ],
            } } }).to_string(),
        )
        .unwrap();
        // A leitura do meio, conferida (R8): só as janelas inteiras ficam.
        let meio = mudancas(tmp.path());
        let do_meio = meio["sessoes"]["0a1b2c3d-1a2b-4c3d-8e4f-001122334455"]["janelas"]
            .as_array()
            .unwrap();
        assert_eq!(do_meio.len(), 2, "t1 e t4");
        assert_eq!(do_meio[0]["id"], "t1");
        assert_eq!(do_meio[1]["id"], "t4");
        assert_eq!(
            do_meio[1]["arquivos"].as_array().unwrap().len(),
            1,
            "o arquivo sem m sai, a janela fica"
        );
        // Corrompido: vazio, sem erro.
        std::fs::write(tmp.path().join(MUDANCAS), "{\"v\":1,\"sess").unwrap();
        assert_eq!(
            mudancas(tmp.path()),
            json!({ "v": 1, "sessoes": {} })
        );
        // De uma versão futura: vazio, sem erro (H6, AX4).
        std::fs::write(tmp.path().join(MUDANCAS), "{\"v\":2,\"sessoes\":{}}").unwrap();
        assert_eq!(
            mudancas(tmp.path()),
            json!({ "v": 1, "sessoes": {} })
        );
        std::fs::write(
            tmp.path().join(MUDANCAS),
            json!({ "v": 1, "sessoes": { "0a1b2c3d-1a2b-4c3d-8e4f-001122334455": {
                "janelas": [janela_de_exemplo("t1", 1_000), janela_de_exemplo("t2", 2_000)],
            }, "../estranho": { "janelas": [janela_de_exemplo("t9", 3_000)] } } }).to_string(),
        )
        .unwrap();
        let lidas = mudancas(tmp.path());
        let janelas = lidas["sessoes"]["0a1b2c3d-1a2b-4c3d-8e4f-001122334455"]["janelas"]
            .as_array()
            .unwrap();
        assert_eq!(janelas.len(), 2);
        assert_eq!(janelas[0]["id"], "t1");
        assert_eq!(janelas[0]["arquivos"][0]["l"], 1);
        assert_eq!(janelas[0]["arquivos"][0]["a"], 1);
        assert_eq!(janelas[0]["arquivos"][0]["r"], 1);
        assert_eq!(janelas[0]["arquivos"][1]["n"], true);
        assert!(janelas[0]["arquivos"][1]["a"].is_null());
        // O campo novo `d` passa (R4): o comando apagou o arquivo.
        assert_eq!(janelas[0]["arquivos"][2]["d"], true);
        assert_eq!(janelas[0]["mais"], 3);
        assert_eq!(janelas[0]["corte"], true);
        assert!(lidas["sessoes"].get("../estranho").is_none());
    }

    /// H2: o leitor devolve `edicoes` limpo campo a campo — só `p` e `m` —
    /// e a sessão que só tem edições não some, nem quando todas as janelas
    /// dela saem tortas; só edição ruim, e a sessão some.
    #[test]
    fn the_reader_keeps_editions_clean_and_a_session_of_edits_alone() {
        let tmp = tempfile::tempdir().unwrap();
        let sessao = "0a1b2c3d-1a2b-4c3d-8e4f-001122334455";
        std::fs::write(
            tmp.path().join(MUDANCAS),
            json!({ "v": 1, "sessoes": {
                sessao: {
                    "edicoes": [
                        { "p": "/p/f.txt", "m": 5, "conteudo": "CONTEUDO-SECRETO-k9",
                            "texto": "comando-SECRETO-7p" },
                        { "p": "/p/sem-m.txt", "m": "cinco" },
                        { "p": "", "m": 6 },
                        { "p": format!("/p/{}", "c".repeat(1100)), "m": 7 },
                    ],
                },
                "sessao-000000000000000000000000000002": {
                    "janelas": [{ "pasta": "/p", "de": 1, "ate": 2, "dur": 1,
                        "arquivos": [{ "p": "/p/f" }] }],
                    "edicoes": [{ "p": "/p/g.txt", "m": 9 }],
                },
                "sessao-000000000000000000000000000003": {
                    "edicoes": [{ "m": 4 }],
                },
            } }).to_string(),
        )
        .unwrap();
        let lidas = mudancas(tmp.path());
        let primeiras = lidas["sessoes"][sessao]["edicoes"].as_array().unwrap();
        assert_eq!(primeiras.len(), 1, "uma edição boa de quatro");
        assert_eq!(primeiras[0], json!({ "p": "/p/f.txt", "m": 5 }));
        assert!(lidas["sessoes"][sessao].get("janelas").is_none());
        // A sessão de janelas tortas e uma edição boa: fica, só de edições.
        let segundas = &lidas["sessoes"]["sessao-000000000000000000000000000002"];
        assert_eq!(segundas["edicoes"].as_array().unwrap().len(), 1);
        assert!(segundas.get("janelas").is_none());
        assert!(
            lidas["sessoes"]
                .get("sessao-000000000000000000000000000003")
                .is_none(),
            "sem edição nem janela inteira, a sessão some"
        );
    }

    /// H12 e R5: a rodada de 5 s só carrega o conteúdo quando o carimbo do
    /// ARQUIVO mudou — não o maior `ate`: ganchos em 2º plano gravam fora
    /// de ordem, e uma janela gravada depois com `ate` menor é vista.
    /// Sem o parâmetro, tudo vai — a tela de hoje segue lendo.
    #[test]
    fn the_answer_carries_the_changes_only_when_the_stamp_moved() {
        let tmp = tempfile::tempdir().unwrap();
        let sessao = "0a1b2c3d-1a2b-4c3d-8e4f-001122334455";
        // Sem arquivo nenhum: carimbo "0", esperas vazias, mudanças vazias.
        let saida = resposta(tmp.path(), None);
        assert_eq!(
            saida,
            json!({ "sessoes": {}, "mudancasCarimbo": "0", "mudancas": { "v": 1, "sessoes": {} } })
        );
        std::fs::write(
            tmp.path().join(MUDANCAS),
            json!({ "v": 1, "sessoes": { sessao: {
                "janelas": [janela_de_exemplo("t1", 5_000)],
            } } }).to_string(),
        )
        .unwrap();
        let primeiro = carimbo(tmp.path());
        assert_ne!(primeiro, "0");
        let saida = resposta(tmp.path(), None);
        assert_eq!(saida["mudancasCarimbo"], json!(primeiro));
        assert_eq!(saida["mudancas"]["sessoes"][sessao]["janelas"].as_array().unwrap().len(), 1);
        // Mesmo carimbo: só o carimbo volta; o conteúdo fica com a tela.
        let saida = resposta(tmp.path(), Some(primeiro.clone()));
        assert_eq!(saida["mudancasCarimbo"], json!(primeiro));
        assert!(saida.get("mudancas").is_none(), "{saida}");
        assert_eq!(saida["sessoes"], json!({}));
        // R5: uma janela gravada depois com `ate` menor — o carimbo do
        // arquivo muda, e a tela com o carimbo velho a recebe.
        std::fs::write(
            tmp.path().join(MUDANCAS),
            json!({ "v": 1, "sessoes": { sessao: {
                "janelas": [janela_de_exemplo("t1", 5_000), janela_de_exemplo("t2", 3_000)],
            } } }).to_string(),
        )
        .unwrap();
        let segundo = carimbo(tmp.path());
        assert_ne!(segundo, primeiro, "o carimbo é do arquivo, não o maior ate");
        let saida = resposta(tmp.path(), Some(primeiro));
        assert_eq!(saida["mudancasCarimbo"], json!(segundo));
        assert_eq!(saida["mudancas"]["sessoes"][sessao]["janelas"].as_array().unwrap().len(), 2);
        // Carimbo atual: o conteúdo fica com a tela.
        let saida = resposta(tmp.path(), Some(segundo));
        assert!(saida.get("mudancas").is_none());
        // Carimbo velho: o conteúdo volta inteiro.
        let saida = resposta(tmp.path(), Some("0".into()));
        assert!(saida.get("mudancas").is_some());
    }
}
