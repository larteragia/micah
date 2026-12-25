//! What a Bash command changed (card 6, H1): the arm of `painel gancho`
//! behind `PostToolUse` and `PostToolUseFailure` with matcher `Bash`. At the
//! end of every command of the session — the host's or a sub-agent's — it
//! finds the files whose mtime fell in the command's window and records
//! them, whole paths and numbers only, in `<dados>/micah-mudancas.json`.
//! No content of a file and no text of the command ever lands there: the
//! panel already has the command by the `tool_use_id` in the transcript.
//!
//! The edits of the tools themselves (H2): `PostToolUse` of Edit, MultiEdit,
//! Write or NotebookEdit records the path and the mtime alone — the event
//! says them, no git and no sweep — under `edicoes` of the same session, so
//! the screen doubts a command that crosses an edit of ANOTHER session
//! instead of inventing who wrote. A sub-agent's edit counts too.
//!
//! The window (H7): the hook starts dozens of ms after the command, so
//! `de = fim − duração − 3 s`. Without a duration (it is optional in the
//! harness, X2) a short one stands in — attributes less, never more.
//! The roots (R1): the cwd, the folders the command names and the folder of
//! each file it names — each one looked at on its own, so a command run
//! from home on `cd ~/repo && sed …`, or from one repository onto another,
//! is seen. A root with git gets the whole git path (H8, H9): `git status
//! --porcelain -z --untracked-files=all` (paths of any name cross whole,
//! relative to the ROOT — joined with the toplevel, X3; a new folder is
//! never one entry, R2), the numbers by `git diff -U0` (the totals of the
//! file since the last commit, never presented as the command's own), the
//! files of a commit by the reflog (R7: the last 50 records — a rebase or
//! a pull writes several). A root without git is swept; a repository that
//! does not answer loses nothing of the others. Deleted files enter as `d`
//! when both conditions hold (R4); the new name of a rename by its ctime.
//! The command text is split by quotes and backslash (R3) — a NAS path
//! like `01 L'Arte Régia` is one token. Home, `/` and the app's data folder
//! are never swept. Every git runs without the person's index, checks the
//! budget before the child exists (R6) and dies at 2 s; the whole arm ends
//! on its own in at most 6 s (H11) — and the PROCESS itself is under a
//! clock thread of the same 6 s armed by the hook (emenda M3): past it, the
//! live git children die first and the process leaves, which no syscall
//! stuck on a dead mount could ever promise. A dirty submodule (M1) is one
//! more git root of the same command, its files listed by its own git.
//!
//! The race (G8, card 7): two tabs running `sed -i` on the SAME file nearly
//! together — the second tab's hook fixes `ate`, and before it reads the
//! mtime the first tab's sed rewrites the file (a `sed -i` always does,
//! even without a match). The mtime came back AHEAD of `ate`, the window
//! refused it, and the change vanished in silence. Now a file whose mtime
//! sits in (ate, the read] — one the command's text cites, or one the git
//! status says is dirty in the command's root — enters anyway, marked `u`:
//! uncertain BY ITSELF, never certain, for whoever wrote after the end may
//! have been the other tab. The door has a ceiling (B1): the read's own
//! clock plus 50 ms — a file dated hours into the future (a crooked clock,
//! a copy from another machine, `touch -d`) stays out of every command.
//! The sweep without git gains nothing: there,
//! only the cited count. The reader of an older version ignores the field;
//! the newer one shows the doubt it already knows. The same door reached
//! the deletion (2f, C4): a file the OTHER tab deleted between the end and
//! the read enters by the surviving owner folder's stamp, uncertain and
//! ceiled the same way; and the `??`'s ctime rescue never overrides a data
//! stamp of the future — the rename and the fallback obey the same ceiling.

use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, UNIX_EPOCH};

use serde_json::{json, Map, Value};

use crate::painel::{is_sessao, now_ms, segura, write_atomic};

pub(crate) const MUDANCAS: &str = "micah-mudancas.json";
const MUDANCAS_LOCK: &str = "micah-mudancas.lock";
/// The ceilings of the file (decisão 5): the newest stay.
const MAX_SESSIONS: usize = 64;
const MAX_WINDOWS: usize = 128;
/// The edits of the tools by session (H2): the same ceiling of the windows,
/// the oldest out.
const MAX_EDICOES: usize = 128;
const MAX_BYTES: usize = 256 * 1024;
/// The slack of the window (H7) and the stand-in for a missing duration (X2).
const FOLGA_MS: u64 = 3_000;
const DURACAO_CURTA_MS: u64 = 2_000;
/// The ceiling of the past-the-end door (B1, card 6 etapa 6b): an mtime
/// after `ate` enters only within (ate, the clock read right after this
/// very file's read + 50 ms] — the disk stamps in steps, and the other
/// tab's write sits inside this; a date hours ahead stays out.
const FOLGA_TARDE_MS: u64 = 50;
/// Files listed by window; the rest becomes `mais` for the screen.
const MAX_ARQUIVOS: usize = 8;
/// One git subprocess, and the sweep without git: no more than this (H9, H10).
const TETO_SUBPROCESSO: Duration = Duration::from_secs(2);
const TETO_VARREDURA: Duration = Duration::from_secs(2);
const VARREDURA_MAX_ENTRADAS: usize = 20_000;
/// The budget of the git and the sweep (H11): with the lock's own wait of
/// 2 s, the arm still ends on its own in at most 6 s.
const TETO_TOTAL: Duration = Duration::from_secs(4);
/// Any recorded path; a longer name is cut (the panel shows a short one).
const MAX_TEXTO: usize = 1024;
/// The target paths the command text may name beyond the cwd and its `cd`
/// (H10): the `cd` itself is base, not target.
const MAX_CITADOS: usize = 3;
/// Folders the sweep never enters, with every dotted one (H10).
const PASTAS_PULADAS: [&str; 4] = ["node_modules", "target", "dist", ".cache"];
/// A dirty submodule becomes one more git root of the same command (M1):
/// never more than these, all inside the deadline the arm already has.
const MAX_SUBMODULOS: usize = 3;
/// Before the subcommand: never the person's index, no terminal, raw
/// non-ASCII in the paths (H9).
const GIT_FLAGS: [&str; 5] = [
    "--no-optional-locks",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.quotepath=false",
];
/// A status of a giant repository is cut: the parse just stops at the seam.
const MAX_LEITURA: u64 = 8 * 1024 * 1024;

/// Whether the TEXT speaks the Windows path dialect: `\\?\`, a UNC `\\srv`
/// or a drive letter (`C:`, with or without the bar after it). Only such a
/// text earns the backslash treatment — on Linux a name with a `\` inside
/// is a name, and stays whole (etapa 7).
fn e_de_windows(caminho: &str) -> bool {
    if caminho.starts_with("\\\\") {
        return true;
    }
    let b = caminho.as_bytes();
    b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':'
}

/// The canonical SPELLING of a path, pure text work (card 6, etapa 7): every
/// path comparison in this arm — and every path recorded — goes through HERE,
/// once, at the source. What git answers (long name, normal bar), the hook's
/// cwd (the Windows TEMP comes as the short 8.3 name, backslashes), the text
/// of the command and the `\\?\` of a canonicalize are four spellings of the
/// same folder; unnormalized they never compare equal and the deletion is
/// never cited. Windows: the backslash becomes a normal bar, the `\\?\`
/// prefix leaves, the drive letter stands uppercase, a UNC turns
/// `//srv/share`. macOS: `/private/var` and `/private/tmp` are the same
/// folders as `/var` and `/tmp` — getcwd and canonicalize disagree on the
/// prefix, the same trap as the 8.3 name. Linux and every non-Windows text:
/// untouched (a `\` inside a name is a name).
fn normaliza(caminho: &str) -> String {
    if e_de_windows(caminho) {
        let corpo = if let Some(resto) = caminho.strip_prefix("\\\\?\\UNC\\") {
            format!("//{resto}")
        } else if let Some(resto) = caminho.strip_prefix("\\\\?\\") {
            resto.to_string()
        } else {
            caminho.to_string()
        };
        let mut texto = corpo.replace('\\', "/");
        let b = texto.as_bytes();
        if b.len() >= 2 && b[1] == b':' && b[0].is_ascii_alphabetic() {
            // O byte 0 é ASCII e o 1 é `:` — o corte em 1.. é uma borda de
            // caractere de verdade.
            texto = format!("{}{}", (b[0].to_ascii_uppercase() as char), &texto[1..]);
        }
        if texto.len() > 3 && texto.ends_with('/') {
            texto.truncate(texto.len() - 1);
        }
        texto
    } else {
        for (real, comum) in [("/private/var", "/var"), ("/private/tmp", "/tmp")] {
            if caminho == real {
                return comum.to_string();
            }
            if let Some(resto) = caminho
                .strip_prefix(real)
                .and_then(|r| r.strip_prefix('/'))
            {
                return format!("{comum}/{resto}");
            }
        }
        if caminho.len() > 1 && caminho.ends_with('/') {
            return caminho[..caminho.len() - 1].to_string();
        }
        caminho.to_string()
    }
}

/// The same normalization over a `Path` (etapa 7): the one door every
/// derived path uses when it becomes a key, a recorded string or a side of
/// a comparison.
fn normaliza_path(caminho: &Path) -> PathBuf {
    PathBuf::from(normaliza(&caminho.to_string_lossy()))
}

/// The real name of the folder (etapa 7): with the filesystem, when the
/// caller says so — on Windows the short 8.3 name of the TEMP and the long
/// name git answers are resolved by the canonicalize, whose `\\?\` the
/// normalization strips; here on Linux the same door resolves a symlink,
/// which is the test's stand-in for 8.3. WITHOUT the filesystem: the pure
/// text only — Linux and macOS keep today's behavior, byte for byte. In the
/// hook: at most per root, never per file.
fn solidifica_com(caminho: &Path, no_disco: bool) -> PathBuf {
    if no_disco {
        if let Ok(real) = std::fs::canonicalize(caminho) {
            return normaliza_path(&real);
        }
    }
    normaliza_path(caminho)
}

/// What the arm uses (etapa 7): with the disk on Windows, pure text
/// everywhere else — the Linux and the macOS spellings stay as they were.
#[cfg(windows)]
fn solidifica(caminho: &Path) -> PathBuf {
    solidifica_com(caminho, true)
}

#[cfg(not(windows))]
fn solidifica(caminho: &Path) -> PathBuf {
    solidifica_com(caminho, false)
}

/// One file the window claims: the whole path, the mtime that put it there,
/// and what the diff said — the line of the first hunk and the totals of the
/// file (`a`, `r`), only when the change came by a commit (H8: `c`). `d` is
/// a file the command deleted (R4), `raiz` the git toplevel of the root it
/// was found in (R1) — the window's own `raiz` comes from the first file.
struct Candidato {
    p: String,
    m: u64,
    a: Option<u64>,
    r: Option<u64>,
    l: Option<u64>,
    n: bool,
    c: bool,
    d: bool,
    /// Written after the command's end (G8): the mtime sits in (ate, the
    /// read] — the command may have done it, and so may another tab. It
    /// enters, but never as this command's own.
    u: bool,
    raiz: Option<PathBuf>,
}

/// The paths the command text names (H10): the files become candidates by
/// their own mtime, the folders become roots of the sweep. `alvos` counts
/// only what ate the ceiling — the target of a `cd` is a base of the
/// resolution, a root by its own right like the cwd, and does not eat the
/// ceiling of the paths the command works on.
struct Citados {
    arquivos: Vec<PathBuf>,
    pastas: Vec<PathBuf>,
    alvos: usize,
    /// Every base the command established (L2): the cwd, each `cd` and each
    /// cited folder — a deletion named RELATIVE to any of them is cited by
    /// the whole word of the command.
    bases: Vec<PathBuf>,
}

impl Citados {
    fn nenhum() -> Self {
        Self {
            arquivos: Vec::new(),
            pastas: Vec::new(),
            alvos: 0,
            bases: Vec::new(),
        }
    }
}

/// What the arm does for one event. Whatever goes wrong is silence: it
/// records nothing and answers nothing.
pub fn comando(dados: &Path, evento: &Value) {
    comando_em(dados, evento, now_ms());
}

/// The same arm with the clock injected (G8 tests): `ate` is the instant
/// given, everything else runs as it runs in the hook.
pub(crate) fn comando_em(dados: &Path, evento: &Value, agora: u64) {
    let Some(sessao) = evento
        .get("session_id")
        .and_then(Value::as_str)
        .filter(|s| is_sessao(s))
    else {
        return;
    };
    // The key the screen joins on; a stranger would sit there forever.
    let id = evento
        .get("tool_use_id")
        .and_then(Value::as_str)
        .filter(|s| (1..=160).contains(&s.len()))
        .filter(|s| {
            s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
        });
    let Some(id) = id else {
        return;
    };
    let Some(cwd) = evento
        .get("cwd")
        .and_then(Value::as_str)
        .map(PathBuf::from)
        .filter(|p| p.is_absolute() && p.is_dir())
    else {
        return;
    };
    // From here the cwd speaks the canonical spelling (etapa 7): the short
    // 8.3 name the Windows event carries and the long name git answers are
    // the same folder and compare equal from now on.
    let cwd = solidifica(&cwd);
    // Optional in the harness and excludes the wait of a permission (X2):
    // without it, or zero, the short window — attributes less, never more.
    let duracao = evento
        .get("duration_ms")
        .and_then(Value::as_f64)
        .filter(|d| *d > 0.0)
        .map(|d| (d as u64).max(1))
        .unwrap_or(DURACAO_CURTA_MS);
    let agente = evento
        .get("agent_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && s.len() <= 128)
        .map(curto);
    let texto_cmd = evento
        .get("tool_input")
        .and_then(|t| t.get("command"))
        .and_then(Value::as_str)
        .unwrap_or("");

    let ate = agora;
    let de = ate.saturating_sub(duracao.saturating_add(FOLGA_MS));
    let na_janela = move |m: u64| de <= m && m <= ate;
    let prazo = Instant::now() + TETO_TOTAL;
    let citados = citados(&cwd, texto_cmd);

    // The roots (R1): the cwd, the folders the command names and the folder
    // of every file it names — each looked at on its own, with the whole git
    // path when it has one, with a sweep when it has none. The home, `/` and
    // the app's data are never swept.
    // The roots (R1): FIRST the ones the command itself names — the command
    // says where it worked — and the cwd last, so the ceiling never eats a
    // named folder to feed a sweep of the cwd.
    let mut raizes: Vec<PathBuf> = Vec::new();
    for pasta in citados
        .pastas
        .iter()
        .map(|p| p.as_path())
        .chain(citados.arquivos.iter().filter_map(|a| a.parent()))
    {
        if !raizes.iter().any(|r| r == pasta) {
            raizes.push(pasta.to_path_buf());
        }
    }
    if !raizes.iter().any(|r| r == &cwd) {
        raizes.push(cwd.clone());
    }

    let mut mapa: BTreeMap<String, Candidato> = BTreeMap::new();
    let mut corte = false;
    // The toplevel of each root, and the toplevels whose git already ran —
    // the same repository is read once (R1).
    let mut topos_das_raizes: Vec<(PathBuf, Option<PathBuf>)> = Vec::new();
    let mut lidos: Vec<PathBuf> = Vec::new();
    // The dirty-submodule budget (M1): shared by every toplevel of this one
    // command — never more than MAX_SUBMODULOS become roots of their own.
    let mut subs: usize = 0;
    for raiz in &raizes {
        match toplevel(raiz, prazo) {
            Topo::Raiz(topo) => {
                if !lidos.contains(&topo) {
                    lidos.push(topo.clone());
                    let mut ctx = Contexto {
                        de,
                        ate,
                        prazo,
                        texto_cmd,
                        bases: &citados.bases,
                        lidos: &mut lidos,
                        subs: &mut subs,
                    };
                    git_do_topo(&topo, &mut ctx, &mut mapa);
                }
                topos_das_raizes.push((raiz.clone(), Some(topo)));
            }
            Topo::SemGit => {
                topos_das_raizes.push((raiz.clone(), None));
                let mut varre = Varre {
                    dados,
                    de,
                    ate,
                    teto: (Instant::now() + TETO_VARREDURA).min(prazo),
                    contagem: 0,
                    corte: false,
                    saida: &mut mapa,
                };
                // A sweep that hits its ceiling marks `corte` and the loop
                // goes ON to the next root (S3): a huge folder before a
                // repository must not hide the repository.
                varre.raiz(raiz);
                corte = corte || varre.corte;
            }
            Topo::SemResposta => {
                // The git of this repository does not answer in time (H9):
                // nothing is attributed from it — and it does not erase what
                // the other roots found, nor is it swept (better to lack).
                topos_das_raizes.push((raiz.clone(), None));
            }
        }
    }

    // The files the command text names count in git mode too (H10): a
    // cited file with mtime in the window enters always — even one a
    // `touch` moved, which the status would leave out. One with mtime AFTER
    // the end (G8) — the other tab's `sed -i` landing between `ate` and
    // this read — enters too, marked uncertain BY ITSELF: never presented
    // as this command's own. The loose-folder sweep gained nothing (V1):
    // past the end, only the cited count.
    for caminho in &citados.arquivos {
        let raiz = caminho
            .parent()
            .and_then(|pasta| {
                topos_das_raizes
                    .iter()
                    .find(|(r, _)| r == pasta)
                    .and_then(|(_, topo)| topo.clone())
            });
        if let Some(m) = mtime_ms(caminho) {
            // B1: the past-the-end door is ceiled — the clock read inside
            // `entra_tarde` follows this very mtime's read.
            if na_janela(m) || entra_tarde(m, ate) {
                let tarde = m > ate;
                junte(
                    &mut mapa,
                    Candidato {
                        p: caminho.to_string_lossy().into_owned(),
                        m,
                        a: None,
                        r: None,
                        l: None,
                        n: false,
                        c: false,
                        d: false,
                        u: tarde,
                        raiz,
                    },
                );
            }
        }
    }

    if mapa.is_empty() {
        return; // A command that only read: nothing is recorded at all.
    }
    let mut ordenados: Vec<Candidato> = mapa.into_values().collect();
    ordenados.sort_by(|b, a| a.m.cmp(&b.m).then_with(|| b.p.cmp(&a.p)));
    let mais = ordenados.len().saturating_sub(MAX_ARQUIVOS);
    ordenados.truncate(MAX_ARQUIVOS);
    let mut janela = Map::new();
    janela.insert("id".into(), json!(id));
    if let Some(agente) = agente {
        janela.insert("agente".into(), json!(agente));
    }
    janela.insert("pasta".into(), json!(curto(&cwd.to_string_lossy())));
    // The toplevel of the root where the files are; of several, the first
    // file's (R1).
    if let Some(raiz) = ordenados.first().and_then(|c| c.raiz.clone()) {
        janela.insert("raiz".into(), json!(curto(&raiz.to_string_lossy())));
    }
    janela.insert("de".into(), json!(de));
    janela.insert("ate".into(), json!(ate));
    // Without the slack: the crossing between sessions is decided by it (H7).
    janela.insert("dur".into(), json!(duracao));
    janela.insert(
        "arquivos".into(),
        Value::Array(
            ordenados
                .into_iter()
                .map(|c| {
                    let mut a = Map::new();
                    a.insert("p".into(), json!(c.p));
                    a.insert("m".into(), json!(c.m));
                    if let Some(l) = c.l {
                        a.insert("l".into(), json!(l));
                    }
                    if let Some(a_num) = c.a {
                        a.insert("a".into(), json!(a_num));
                    }
                    if let Some(r) = c.r {
                        a.insert("r".into(), json!(r));
                    }
                    if c.n {
                        a.insert("n".into(), json!(true));
                    }
                    if c.c {
                        a.insert("c".into(), json!(true));
                    }
                    if c.d {
                        a.insert("d".into(), json!(true));
                    }
                    // G8: only when true — the reader of the version 1 file
                    // ignores what is not there.
                    if c.u {
                        a.insert("u".into(), json!(true));
                    }
                    Value::Object(a)
                })
                .collect(),
        ),
    );
    if mais > 0 {
        janela.insert("mais".into(), json!(mais));
    }
    // Past the deadline the findings are NOT thrown away (S4): what was
    // already read is recorded, marked — the total of the arm stays at
    // 6 s (4 s of work plus 2 s of the lock).
    if Instant::now() >= prazo {
        corte = true;
    }
    if corte {
        janela.insert("corte".into(), json!(true));
    }
    grava(dados, sessao, Value::Object(janela));
}

/// What an Edit, MultiEdit, Write or NotebookEdit changed (H2, autoria): the
/// arm of `painel gancho` behind `PostToolUse` with those tool names. The
/// event alone says it — the path (`file_path`, or `notebook_path` of a
/// notebook), absolute, an existing file — and the mtime puts it in the
/// panel. No git and no sweep, no content of the file and no text of the
/// tool: the panel already has the call by the `tool_use_id`. The edits land
/// under `edicoes` of the same session as the windows, so the screen says
/// "autoria incerta" where another session's window crosses them instead of
/// inventing. A sub-agent's edit counts too. Whatever goes wrong is
/// silence: it records nothing and answers nothing.
pub fn edicao(dados: &Path, evento: &Value) {
    let Some(sessao) = evento
        .get("session_id")
        .and_then(Value::as_str)
        .filter(|s| is_sessao(s))
    else {
        return;
    };
    let Some(caminho) = evento
        .get("tool_input")
        .and_then(|t| {
            t.get("file_path")
                .and_then(Value::as_str)
                .or_else(|| t.get("notebook_path").and_then(Value::as_str))
        })
        .map(PathBuf::from)
        .filter(|p| p.is_absolute() && p.is_file())
    else {
        return;
    };
    let Some(m) = mtime_ms(&caminho) else {
        return;
    };
    grava_edicao(dados, sessao, curto(&caminho.to_string_lossy()), m);
}

/// What stays the same across the roots and the submodules of one command:
/// the window, the deadline, the command's text, its bases and the two
/// shared budgets (the toplevels already read and the dirty submodules).
struct Contexto<'a> {
    de: u64,
    ate: u64,
    prazo: Instant,
    texto_cmd: &'a str,
    bases: &'a [PathBuf],
    lidos: &'a mut Vec<PathBuf>,
    subs: &'a mut usize,
}

/// The whole git path of one toplevel (R1): the status with every untracked
/// file (R2), the numbers since the last commit (H8), the files of a commit
/// inside the window (H9, R7). A git that fails or does not answer leaves
/// this root with nothing — never what the other roots found. A dirty
/// submodule of this toplevel is read as one more root of its own (M1),
/// within the same deadline and the shared budget of three.
fn git_do_topo(
    topo: &Path,
    ctx: &mut Contexto<'_>,
    mapa: &mut BTreeMap<String, Candidato>,
) {
    let (de, ate) = (ctx.de, ctx.ate);
    let na_janela = move |m: u64| de <= m && m <= ate;
    let Git::Dados(bytes) = rodar_git(
        topo,
        &["status", "--porcelain", "-z", "--untracked-files=all"],
        ctx.prazo,
    ) else {
        return;
    };
    // The status paths are relative to the ROOT (X3): joined back with it,
    // every path lands absolute.
    for (x, y, rel, segundo) in porcelana(&bytes) {
        let apagado = x == 'D' || y == 'D';
        let renomeado = matches!((x, y), ('R' | 'C', _) | (_, 'R' | 'C'));
        let pares = [(Some(rel.as_str()), true), (segundo.as_deref(), false)];
        for (rel, novo_nome) in pares.into_iter().filter_map(|(r, n)| r.map(|r| (r, n))) {
            let caminho = topo.join(rel);
            if apagado {
                // R4, with the L2 amendment: `m` is the surviving owner
                // folder's own — `rm -rf build` took the folder itself, so
                // the m is the nearest living ancestor's (the repository
                // moved with the deletion, and the search climbs until it
                // finds a folder that still exists). It must still be in
                // the window, AND the command's text must name the file or
                // its folder, now also relative to any base of the command
                // — never invented.
                let Some(mut dono) = caminho.parent() else {
                    continue;
                };
                let m = loop {
                    match (mtime_ms(dono), dono.parent()) {
                        (Some(m), _) => break Some(m),
                        (None, Some(acima)) => dono = acima,
                        (None, None) => break None,
                    }
                };
                let Some(m) = m else {
                    continue;
                };
                // G8 (2f, C4): the deletion may be the OTHER tab's, landed
                // between the command's end and this read — the surviving
                // owner folder's own stamp then sits past `ate`, inside
                // (ate, the read]. It enters by the same door, marked
                // uncertain BY ITSELF; B1's ceiling is the same one — a
                // folder dated hours ahead is a crooked clock, not a
                // deletion of this minute, and stays out. The clock is read
                // right after the folder's stamp, the citation after them.
                let tarde = entra_tarde(m, ate);
                if (na_janela(m) || tarde)
                    && cita(ctx.texto_cmd, ctx.bases, &caminho)
                {
                    junte(
                        mapa,
                        Candidato {
                            p: normaliza_path(&caminho).to_string_lossy().into_owned(),
                            m,
                            a: None,
                            r: None,
                            l: None,
                            n: false,
                            c: false,
                            d: true,
                            u: tarde,
                            raiz: Some(topo.to_path_buf()),
                        },
                    );
                }
                continue;
            }
            // A folder is never a file (R2): `--untracked-files=all` already
            // keeps a new folder from folding into one entry. And a folder
            // in the status of `-uall` is a NESTED repository — the git
            // above never descends into it — so a dirty submodule (M1) is
            // read as one more root: its own status, its own numbers, the
            // same window and deadline. Never a line of its own: the screen
            // would open a folder editor. The budget is shared by the whole
            // command, and the ceiling hits it quietly, like the cited
            // roots' one.
            if caminho.is_dir() {
                let sujo = matches!((x, y), ('m' | 'M', _) | (_, 'm' | 'M') | ('?', '?'));
                if sujo && *ctx.subs < MAX_SUBMODULOS && !ctx.lidos.contains(&caminho) {
                    if let Topo::Raiz(sub) = toplevel(&caminho, ctx.prazo) {
                        if !ctx.lidos.contains(&sub) {
                            *ctx.subs += 1;
                            ctx.lidos.push(sub.clone());
                            git_do_topo(&sub, ctx, mapa);
                        }
                    }
                }
                continue;
            }
            let nao_rastreado = x == '?' && y == '?';
            let m_arquivo = mtime_ms(&caminho);
            let m = if renomeado && novo_nome {
                // R4: `mv` keeps the mtime — what moved is the ctime.
                ctime_ms(&caminho)
            } else {
                // S6: a plain `mv` (no `git mv`) shows the new name as `??`
                // still carrying the OLD mtime — the ctime is what moved.
                // It counts only for an untracked file the command's text
                // names by name. Past the end (G8) the mtime counts too —
                // the status says the file is dirty here, so it enters,
                // marked uncertain BY ITSELF. B1 (2f, C4): the ctime rescue
                // is for the moved file whose own stamp is of the past; one
                // dated hours into the future is a copy from another
                // machine, and the `??` of this minute does not make it
                // this command's — it stays out, like every future-dated
                // file does.
                m_arquivo
                    .filter(|m| na_janela(*m) || entra_tarde(*m, ate))
                    .or_else(|| {
                        if nao_rastreado
                            && cita(ctx.texto_cmd, ctx.bases, &caminho)
                            && !m_arquivo.is_some_and(|m| m > ate)
                        {
                            ctime_ms(&caminho)
                        } else {
                            None
                        }
                    })
            };
            let Some(m) = m else {
                continue;
            };
            // G8: past the end sits the other tab's write — the status says
            // the file is dirty in this root, so it enters, marked
            // uncertain BY ITSELF; never as this command's own. B1: the
            // mark carries the ceiling too — a `??` that took the ctime
            // fallback with a stamp hours ahead stays out instead of
            // entering uncertain in every command.
            let tarde = entra_tarde(m, ate);
            if tarde || na_janela(m) {
                junte(
                    mapa,
                    Candidato {
                        p: normaliza_path(&caminho).to_string_lossy().into_owned(),
                        m,
                        a: None,
                        r: None,
                        l: None,
                        n: x == '?' && y == '?',
                        c: false,
                        d: false,
                        u: tarde,
                        raiz: Some(topo.to_path_buf()),
                    },
                );
            }
        }
    }
    // The totals of each file since the last commit (H8): what the diff
    // of the working tree says, never presented as the command's own.
    let numeros = match rodar_git(topo, &["diff", "-U0", "HEAD"], ctx.prazo) {
        Git::Dados(bytes) => numeros_diff(&bytes),
        _ => BTreeMap::new(),
    };
    // A commit inside the window (H9, by the reflog's own date): its files
    // enter even out of the status (a checkout leaves the tree clean), and
    // their numbers are the commit's.
    if let Some(k) = reflog_na_janela(topo, ctx.de, ctx.ate, ctx.prazo) {
        // R7: a rebase or a pull writes several records — the HEAD before
        // all of them is @{k}, not @{1}; equal, nothing to attribute.
        let antes = format!("HEAD@{{{k}}}");
        let mudou = match (
            rodar_git(topo, &["rev-parse", "HEAD"], ctx.prazo),
            rodar_git(topo, &["rev-parse", antes.as_str()], ctx.prazo),
        ) {
            (Git::Dados(agora), Git::Dados(entao)) => agora != entao,
            _ => false,
        };
        if mudou {
            let nomes =
                match rodar_git(topo, &["diff", "--name-only", antes.as_str(), "HEAD"], ctx.prazo) {
                    Git::Dados(bytes) => Some(bytes),
                    _ => None,
                };
            let numeros_commit =
                match rodar_git(topo, &["diff", "-U0", antes.as_str(), "HEAD"], ctx.prazo) {
                    Git::Dados(bytes) => Some(numeros_diff(&bytes)),
                    _ => None,
                };
            if let Some(nomes) = nomes {
                for rel in nomes.split(|b| *b == b'\n') {
                    let rel = String::from_utf8_lossy(rel).trim().to_string();
                    if rel.is_empty() {
                        continue;
                    }
                    let caminho = topo.join(&rel);
                    if let Some(m) = mtime_ms(&caminho) {
                        if na_janela(m) {
                            let (a, r, l) = numeros_commit
                                .as_ref()
                                .and_then(|n| n.get(&rel))
                                .map_or((None, None, None), |(a, r, l)| {
                                    (Some(*a), Some(*r), *l)
                                });
                            junte(
                                mapa,
                                Candidato {
                                    p: normaliza_path(&caminho).to_string_lossy().into_owned(),
                                    m,
                                    a,
                                    r,
                                    l,
                                    n: false,
                                    c: true,
                                    d: false,
                                    u: false,
                                    raiz: Some(topo.to_path_buf()),
                                },
                            );
                        }
                    }
                }
            }
        }
    }
    for (rel, (a, r, l)) in numeros {
        let caminho = normaliza_path(&topo.join(&rel)).to_string_lossy().into_owned();
        if let Some(feito) = mapa.get_mut(&caminho) {
            if !feito.c {
                feito.a = Some(a);
                feito.r = Some(r);
                feito.l = l;
            }
        }
    }
}

/// How many of the last 50 records of the HEAD reflog fall in the window
/// (R7): a rebase or a pull writes several. None without a reflog or
/// without an answer — a record of the ref, not the date of the commit
/// (H9: a pull brings old commits with new dates).
fn reflog_na_janela(raiz: &Path, de: u64, ate: u64, prazo: Instant) -> Option<usize> {
    let bytes = match rodar_git(
        raiz,
        &["log", "-g", "-50", "--format=%gd", "--date=raw", "HEAD"],
        prazo,
    ) {
        Git::Dados(bytes) => bytes,
        _ => return None,
    };
    let texto = String::from_utf8_lossy(&bytes);
    let mut quantos = 0;
    for linha in texto.lines() {
        let Some(ini) = linha.find('{') else {
            continue;
        };
        let ini = ini + 1;
        // O deslocamento que `find` devolve é relativo a `ini` — o corte do
        // timestamp precisa de `ini + desloc`, senão o número sai cortado ao
        // meio (e o registro, fora da janela sem erro nenhum).
        let Some(desloc) = linha[ini..].find(|c: char| !c.is_ascii_digit()) else {
            continue;
        };
        let Ok(segundos) = linha[ini..ini + desloc].parse::<u64>() else {
            continue;
        };
        let ms = segundos.saturating_mul(1000);
        if de <= ms && ms <= ate {
            quantos += 1;
        }
    }
    Some(quantos)
}

/// Whether the command's text names the file (R4): by its name, by its
/// folder in an absolute path, and — emenda L2 — by the path RELATIVE to
/// any base the command established (`rm -rf build` inside the repository
/// does cite the deletion of `build/a.txt`; so does `rm build/a.txt`). The
/// relative comparison is by the WHOLE word of the command, never by a
/// piece of text: `rebuild` does not cite `build`. Best effort, never
/// stored.
fn cita(texto: &str, bases: &[PathBuf], caminho: &Path) -> bool {
    let nome = caminho
        .file_name()
        .map(|n| n.to_string_lossy().into_owned());
    let pasta = caminho.parent().map(|p| normaliza(&p.to_string_lossy()));
    if nome.is_some_and(|n| texto.contains(&n)) || pasta.is_some_and(|p| texto.contains(&p)) {
        return true;
    }
    // `build\` e `.\build` dizem o mesmo que `build` (L2).
    fn palavra(token: &str) -> &str {
        let mut t = token.trim_matches(|c| c == '/' || c == '\\');
        while let Some(depois) = t.strip_prefix("./").or_else(|| t.strip_prefix(".\\")) {
            t = depois.trim_matches(|c| c == '/' || c == '\\');
        }
        t
    }
    // O caminho inteiro e a pasta dele, na grafia canônica (etapa 7): o
    // texto pode citar o absoluto na barra do Windows ou na nossa.
    let inteiro = normaliza_path(caminho).to_string_lossy().into_owned();
    let pai = caminho
        .parent()
        .map(|p| normaliza_path(p).to_string_lossy().into_owned());
    for token in tokens(texto) {
        // A unidade montada do Git Bash é grafia do Windows (7c): o
        // `/c/Users/x` do texto e o `C:/Users/x` do disco são o mesmo
        // arquivo — convertida antes de tudo, relativo e absoluto
        // conversam.
        let da_bash = do_git_bash(&token, cfg!(windows));
        let dito = palavra(&da_bash);
        if dito.is_empty() {
            continue;
        }
        // A palavra no jeito do Windows também: `build\a.txt` é o mesmo
        // relativo que `build/a.txt` (etapa 7). A crua continua valendo —
        // no Linux um nome com `\` dentro é um nome.
        let dita = normaliza(&dito.replace('\\', "/"));
        for base in bases {
            let Ok(rel) = caminho.strip_prefix(base) else {
                continue;
            };
            if dita == rel.to_string_lossy() || dito == rel.to_string_lossy() {
                return true;
            }
            if let Some(pai_rel) = rel.parent() {
                if dita == pai_rel.to_string_lossy() || dito == pai_rel.to_string_lossy() {
                    return true;
                }
            }
        }
        if dita == inteiro || pai.as_deref() == Some(dita.as_str()) {
            return true;
        }
    }
    false
}

/// The live git children of THIS process (emenda M3): the watchdog kills
/// them BEFORE the process leaves, so none keeps running orphaned while the
/// hook that spawned it is already gone. Plain atomic slots — the watchdog
/// runs from a thread AND from the SIGALRM handler, and a signal handler is
/// never allowed to take a lock. Each birth is registered by `rodar_git`
/// and unregistered by the guard's `Drop` on ANY way out. Eight slots are
/// plenty: one command reads its roots one by one, so only a couple of git
/// children are ever alive at once.
#[cfg(unix)]
static FILHOS: [AtomicI32; 8] = [
    AtomicI32::new(0),
    AtomicI32::new(0),
    AtomicI32::new(0),
    AtomicI32::new(0),
    AtomicI32::new(0),
    AtomicI32::new(0),
    AtomicI32::new(0),
    AtomicI32::new(0),
];

#[cfg(unix)]
use std::sync::atomic::{AtomicI32, Ordering};

/// The guard of one registered child: the slot it took, from the spawn to
/// the wait.
#[cfg(unix)]
struct FilhoRegistrado(usize);

#[cfg(unix)]
impl Drop for FilhoRegistrado {
    fn drop(&mut self) {
        if self.0 < FILHOS.len() {
            FILHOS[self.0].store(0, Ordering::SeqCst);
        }
    }
}

#[cfg(unix)]
fn registra_filho(pid: u32) -> FilhoRegistrado {
    let pid = pid as libc::pid_t;
    for (i, slot) in FILHOS.iter().enumerate() {
        if slot
            .compare_exchange(0, pid, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
        {
            return FilhoRegistrado(i);
        }
    }
    // No free slot (more git children at once than these): the watchdog is
    // blind to this one — the 2 s ceiling of `rodar_git` still applies.
    FilhoRegistrado(usize::MAX)
}

#[cfg(not(unix))]
struct FilhoRegistrado;

#[cfg(not(unix))]
fn registra_filho(_pid: u32) -> FilhoRegistrado {
    FilhoRegistrado
}

/// What the watchdog does first (emenda M3): SIGKILL to every git child
/// still alive, straight over the slots — no lock, callable from the
/// SIGALRM handler too. A child stuck in D (dead mount) does not die even
/// to SIGKILL until the mount comes back — the limit that remains,
/// declared.
pub(crate) fn mata_filhos() {
    #[cfg(unix)]
    {
        for slot in FILHOS.iter() {
            let pid = slot.swap(0, Ordering::SeqCst);
            if pid > 0 {
                unsafe {
                    libc::kill(pid, libc::SIGKILL);
                }
            }
        }
    }
}

/// One git call under its ceiling (H9): never the person's index, no
/// terminal to hang on, killed in time, the answer cut when too big. R6:
/// the deadline is checked BEFORE the child exists — an expired budget
/// leaves no orphan behind. The live child is registered for the watchdog
/// (emenda M3) from the spawn to the wait.
fn rodar_git(dentro: &Path, args: &[&str], prazo: Instant) -> Git {
    if Instant::now() >= prazo {
        return Git::Teto;
    }
    let Ok(mut filho) = Command::new("git")
        .args(GIT_FLAGS)
        .args(args)
        .current_dir(dentro)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return Git::Falhou;
    };
    // Alive in the watchdog's registry until the wait (emenda M3): whatever
    // way this function leaves, the guard unregisters — and the watchdog,
    // when it fires, kills what is still here.
    let _registro = registra_filho(filho.id());
    let mut resto = TETO_SUBPROCESSO;
    if let Some(sobra) = prazo.checked_duration_since(Instant::now()) {
        resto = resto.min(sobra);
    }
    let Some(mut leitura) = filho.stdout.take() else {
        let _ = filho.kill();
        let _ = filho.wait();
        return Git::Falhou;
    };
    let leitor = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = (&mut leitura).take(MAX_LEITURA).read_to_end(&mut bytes);
        bytes
    });
    let inicio = Instant::now();
    let codigo = loop {
        match filho.try_wait() {
            Ok(Some(status)) => break status.code(),
            Ok(None) if inicio.elapsed() < resto => std::thread::sleep(Duration::from_millis(2)),
            _ => {
                let _ = filho.kill();
                let _ = filho.wait();
                return Git::Teto;
            }
        }
    };
    let Some(bytes) = leitor.join().ok() else {
        return Git::Falhou;
    };
    if codigo == Some(0) {
        Git::Dados(bytes)
    } else {
        Git::Falhou
    }
}

/// What one git call did: the answer, a fast failure (a folder that is no
/// repository, for one) or the ceiling hit — a git that does not answer,
/// which nothing may be attributed from (R1).
#[derive(Debug, PartialEq)]
enum Git {
    Dados(Vec<u8>),
    Falhou,
    Teto,
}

/// What the toplevel of a root is (R1): a repository to read whole, a plain
/// folder to sweep, or a repository that does not answer — skipped, never
/// swept, never erased.
enum Topo {
    Raiz(PathBuf),
    SemGit,
    SemResposta,
}

fn toplevel(cwd: &Path, prazo: Instant) -> Topo {
    match rodar_git(cwd, &["rev-parse", "--show-toplevel"], prazo) {
        Git::Dados(bytes) => {
            let texto = String::from_utf8_lossy(&bytes).trim().to_string();
            if Path::new(&texto).is_absolute() {
                // The toplevel in the canonical spelling (etapa 7): one disk
                // look per root, never per file — from here on, the paths
                // git hands over join against the cwd's own spelling.
                Topo::Raiz(solidifica(Path::new(&texto)))
            } else {
                Topo::SemGit
            }
        }
        Git::Falhou => Topo::SemGit,
        Git::Teto => Topo::SemResposta,
    }
}

/// The entries of `git status --porcelain -z` (X3): XY and the path, plus
/// the second path of a rename or copy — every field NUL-ended, so a name
/// with a space, an accent or a newline crosses whole.
fn porcelana(bytes: &[u8]) -> Vec<(char, char, String, Option<String>)> {
    let mut saida = Vec::new();
    let mut campos = bytes.split(|b| *b == 0);
    while let Some(campo) = campos.next() {
        if campo.len() < 4 {
            continue;
        }
        let x = campo[0] as char;
        let y = campo[1] as char;
        let rel = String::from_utf8_lossy(&campo[3..]).into_owned();
        let par = matches!(x, 'R' | 'C') || matches!(y, 'R' | 'C');
        let segundo = if par {
            campos.next().map(|c| String::from_utf8_lossy(c).into_owned())
        } else {
            None
        };
        saida.push((x, y, rel, segundo));
    }
    saida
}

/// Per file of a `git diff -U0` text run in the root (H8): the new line of
/// the first hunk (`l`) and the totals of added and removed lines of the
/// whole diff. A name with a newline cannot cross a line text and stays
/// without numbers.
fn numeros_diff(bytes: &[u8]) -> BTreeMap<String, (u64, u64, Option<u64>)> {
    let mut mapa: BTreeMap<String, (u64, u64, Option<u64>)> = BTreeMap::new();
    let mut atual: Option<String> = None;
    for linha in bytes.split(|b| *b == b'\n') {
        let linha = String::from_utf8_lossy(linha);
        if linha.starts_with("diff --git ") {
            atual = None;
        } else if let Some(resto) = linha.strip_prefix("+++ b/") {
            // A name with spaces comes with a tab after it; a name with a
            // newline splits here and just loses its numbers.
            let nome = resto.split('\t').next().unwrap_or("").to_string();
            mapa.entry(nome.clone()).or_insert((0, 0, None));
            atual = Some(nome);
        } else if linha.starts_with("@@") {
            let Some(nome) = atual.clone() else {
                continue;
            };
            let partes: Vec<&str> = linha.split_whitespace().collect();
            if partes.len() < 4 || partes[0] != "@@" {
                continue;
            }
            let (Some((_, velha)), Some((nova, quantos))) = (faixa(partes[1]), faixa(partes[2]))
            else {
                continue;
            };
            let entrada = mapa.entry(nome).or_insert((0, 0, None));
            entrada.0 += quantos;
            entrada.1 += velha;
            if entrada.2.is_none() {
                entrada.2 = Some(nova);
            }
        }
    }
    mapa
}

/// `+12,3` or `-4` of a hunk header: the start and the count (1 without).
fn faixa(texto: &str) -> Option<(u64, u64)> {
    let resto = texto
        .strip_prefix('-')
        .or_else(|| texto.strip_prefix('+'))?;
    let (inicio, quantos) = match resto.split_once(',') {
        Some((a, b)) => (a, b.parse::<u64>().ok()?),
        None => (resto, 1),
    };
    Some((inicio.parse::<u64>().ok()?, quantos))
}

fn mtime_ms(caminho: &Path) -> Option<u64> {
    std::fs::metadata(caminho)
        .ok()?
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as u64)
}

/// B1: the ceiling of the past-the-end door (G8), the ONE test for every
/// door that keeps one — the cited file, the status's dirty file and the
/// new `??`. The caller reads the file's stamp and calls this right after:
/// the clock read happens HERE, so the other tab's write that landed
/// between `ate` and this read is caught — and a stamp hours ahead (a
/// crooked clock, a copy from another machine, `touch -d`) stays out of
/// every command, for it is not within (ate, the read + 50 ms].
fn entra_tarde(m: u64, ate: u64) -> bool {
    m > ate && m <= now_ms().saturating_add(FOLGA_TARDE_MS)
}

/// The ctime — the inode's change time, what a `mv` touches (R4: the mtime
/// travels with the file, so the new name is caught by the ctime), with the
/// milliseconds of `ctime_nsec` (S6: a floor to the second could sit below
/// the window's start).
#[cfg(unix)]
fn ctime_ms(caminho: &Path) -> Option<u64> {
    use std::os::unix::fs::MetadataExt;
    let m = std::fs::metadata(caminho).ok()?;
    let segundos = u64::try_from(m.ctime()).ok()?;
    let nanos = u64::try_from(m.ctime_nsec()).ok()?;
    Some(segundos.saturating_mul(1_000).saturating_add(nanos / 1_000_000))
}

/// A mesma mudança de inode no NTFS (7c): o ChangeTime de
/// `FILE_BASIC_INFO` — o que o `mv`, o `git mv` e toda troca de metadado
/// tocam, a mesma data que o ctime do Unix decide. Abre com
/// `FILE_READ_ATTRIBUTES` só (sem escrita, sem dado) e
/// `FILE_FLAG_BACKUP_SEMANTICS`, para PASTA responder também; o share
/// completo deixa um editor com o arquivo aberto não bloquear a leitura.
/// FAT não tem ChangeTime (zero → None), como o metadado que falhou.
#[cfg(windows)]
fn ctime_ms(caminho: &Path) -> Option<u64> {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandleEx, FileBasicInfo, FILE_BASIC_INFO, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
    };
    let Ok(arquivo) = std::fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(caminho)
    else {
        return None;
    };
    let mut info: FILE_BASIC_INFO = unsafe { std::mem::zeroed() };
    // SAFETY: o handle vive no `arquivo` desta mesma chamada; o buffer é um
    // FILE_BASIC_INFO próprio, alinhado, do tamanho exato passado — a API
    // escreve só dentro dele e o `zeroed` vale para qualquer bit.
    let certo = unsafe {
        GetFileInformationByHandleEx(
            arquivo.as_raw_handle() as _,
            FileBasicInfo,
            &mut info as *mut _ as *mut _,
            std::mem::size_of::<FILE_BASIC_INFO>() as u32,
        )
    };
    if certo == 0 {
        return None;
    }
    tempo_de_windows(info.ChangeTime)
}

/// Os 100 ns desde 1601 do Windows viram os milissegundos desde 1970 do
/// resto do módulo (7c). Puro, testado no Linux: zero (o FAT que não tem a
/// data) ou negativo (antes da época) não tem milissegundo aqui — None.
#[cfg(any(windows, test))]
fn tempo_de_windows(ticks: i64) -> Option<u64> {
    const MS_EM_TICKS: i64 = 10_000;
    const EPOCA_1970_EM_MS: i64 = 11_644_473_600_000;
    u64::try_from(ticks / MS_EM_TICKS - EPOCA_1970_EM_MS).ok()
}

/// Nem Unix nem Windows: o mtime responde por tudo, como antes.
#[cfg(not(any(unix, windows)))]
fn ctime_ms(caminho: &Path) -> Option<u64> {
    mtime_ms(caminho)
}

/// Merges a candidate by its path: a commit's numbers win (H8), the status
/// fills what a cited file lacks, and a `??` stays marked. The deletion
/// (R4) and the toplevel (R1) stick when the path already stood.
fn junte(mapa: &mut BTreeMap<String, Candidato>, novo: Candidato) {
    match mapa.get_mut(&novo.p) {
        Some(velho) => {
            if novo.c || (!velho.c && velho.a.is_none()) {
                velho.a = novo.a;
                velho.r = novo.r;
                velho.l = novo.l;
                velho.c = novo.c || velho.c;
            }
            velho.n = velho.n || novo.n;
            velho.d = velho.d || novo.d;
            // G8: read once past the end, uncertain for good — a second
            // read inside the window never promotes it back to certain.
            velho.u = velho.u || novo.u;
            velho.raiz = velho.raiz.take().or(novo.raiz);
            velho.m = velho.m.max(novo.m);
        }
        None => {
            mapa.insert(novo.p.clone(), novo);
        }
    }
}

/// The tokens of the command's text (R3): single quotes, double quotes and
/// a backslash keep a name with spaces, an apostrophe or an accent whole —
/// what the shell reads as one path is one here too.
fn tokens(texto: &str) -> Vec<String> {
    tokens_com(texto, cfg!(windows))
}

/// The same split with the backslash's meaning spelled out (etapa 7): on
/// Windows the `\` SEPARATES a path (`C:\Users\x` is one token, whole) —
/// taken as an escape it shredded the path into a word no resolver and no
/// comparison ever met again. On Unix it escapes, as it always did. Pure
/// text, both ways tested here.
fn tokens_com(texto: &str, barra_de_windows: bool) -> Vec<String> {
    let mut saida = Vec::new();
    let mut atual = String::new();
    let mut aberto = false;
    let mut caracteres = texto.chars();
    while let Some(c) = caracteres.next() {
        match c {
            '\'' => {
                aberto = true;
                for sc in caracteres.by_ref() {
                    if sc == '\'' {
                        break;
                    }
                    atual.push(sc);
                }
            }
            '"' => {
                aberto = true;
                while let Some(sc) = caracteres.next() {
                    match sc {
                        '"' => break,
                        '\\' if barra_de_windows => {
                            // Entre aspas duplas o Git Bash só dá poder à
                            // barra diante da aspa de fechamento (a aspa
                            // escapada NÃO fecha — `"C:\pasta\"` segue na
                            // mesma palavra, texto que um bash que rodou
                            // nunca fechou aí), de `$` e de crase. Diante de
                            // qualquer outra a barra é letra do caminho e as
                            // duas ficam (`C:\Users` inteiro).
                            match caracteres.next() {
                                Some(aspa @ ('"' | '$' | '`')) => atual.push(aspa),
                                Some(outra) => {
                                    atual.push('\\');
                                    atual.push(outra);
                                }
                                None => atual.push('\\'),
                            }
                        }
                        '\\' if !barra_de_windows => {
                            if let Some(nc) = caracteres.next() {
                                atual.push(nc);
                            }
                        }
                        _ => atual.push(sc),
                    }
                }
            }
            '\\' if barra_de_windows => {
                // Fora de aspas, a barra do Git Bash: diante de caractere
                // especial do shell ela ESCAPA — solta a barra e guarda o
                // caractere, que não abre aspas nem parte a palavra
                // (`terceiro\ um.txt` é um). Diante de qualquer outra —
                // letra, dígito, outra barra (a UNC) — é letra do caminho e
                // as duas ficam (`C:\Users`, `\\srv` inteiros).
                match caracteres.next() {
                    Some(nc) if barra_escapa(nc) => {
                        atual.push(nc);
                        aberto = true;
                    }
                    Some(nc) => {
                        atual.push('\\');
                        atual.push(nc);
                        aberto = true;
                    }
                    None => {
                        atual.push('\\');
                        aberto = true;
                    }
                }
            }
            '\\' if !barra_de_windows => {
                if let Some(nc) = caracteres.next() {
                    atual.push(nc);
                    aberto = true;
                }
            }
            c if c.is_whitespace() => {
                if aberto {
                    saida.push(std::mem::take(&mut atual));
                    aberto = false;
                }
            }
            // S2: a shell metacharacter OUTSIDE quotes ends the word —
            // `cd /a/b; sed` names /a/b, not "/a/b;sed". Inside quotes it
            // never gets here (the quote arms consume it whole); escaped,
            // the backslash arm ate it first.
            ';' | '|' | '&' | '<' | '>' | '(' | ')' | '`' => {
                if aberto {
                    saida.push(std::mem::take(&mut atual));
                    aberto = false;
                }
            }
            c => {
                atual.push(c);
                aberto = true;
            }
        }
    }
    if aberto {
        saida.push(atual);
    }
    saida
}

/// O caractere que, depois da barra fora de aspas, o Git Bash trata como
/// escapado (7c): os brancos, as aspas, os de expansão (`$`, crase), os de
/// agrupamento e separação (`(`, `)`, `&`, `;`, `|`, `<`, `>`), os de
/// globbing (`*`, `?`, `[`, `]`, `{`, `}`), o `#` de comentário e o `!` de
/// história. Puro texto, testado do Linux pelas duas grafias.
fn barra_escapa(c: char) -> bool {
    c.is_whitespace()
        || matches!(
            c,
            '\'' | '"' | '$' | '`' | '(' | ')' | '&' | ';' | '|' | '<' | '>' | '*' | '?' | '#'
                | '!' | '[' | ']' | '{' | '}'
        )
}

/// O caminho da unidade montada do Git Bash no Windows (7c): lá o Bash põe
/// cada unidade em `/<letra>`, então o texto do comando diz `/c/Users/x` e
/// o arquivo vive em `C:/Users/x`. Só `/letra/resto` vira — `/tmp` não é
/// unidade, `/cat/x` não é uma letra, `/c` de uma palavra só é caminho do
/// Unix também, e `~/x` não é daqui. O parâmetro é explícito para o Linux
/// provar a conversão; no produto é o `cfg!(windows)` — no Linux e no
/// macOS nada muda, nunca.
fn do_git_bash(parte: &str, no_windows: bool) -> String {
    let b = parte.as_bytes();
    if no_windows
        && b.len() >= 3
        && b[0] == b'/'
        && b[1].is_ascii_alphabetic()
        && b[2] == b'/'
    {
        // Os três primeiros bytes são ASCII de verdade: o corte em 3.. é
        // borda de caractere.
        format!("{}:/{}", (b[1].to_ascii_uppercase() as char), &parte[3..])
    } else {
        parte.to_string()
    }
}

/// The paths the command text names (H10), best effort: tokens with a
/// slash, a tilde or a dot, absolute, with `~/` or relative to the cwd and
/// to the `cd` of the command itself — at most three that exist. The text
/// is read here and never goes anywhere.
fn citados(cwd: &Path, texto: &str) -> Citados {
    let mut achados = Citados::nenhum();
    let mut bases: Vec<PathBuf> = vec![cwd.to_path_buf()];
    let mut anterior = String::new();
    for parte in tokens(texto) {
        if parte.is_empty() {
            continue;
        }
        let alvo_de_cd = anterior == "cd";
        anterior = parte.clone();
        if alvo_de_cd {
            if let Some(pasta) = resolver(&bases, &parte) {
                if pasta.is_dir() && !achados.pastas.contains(&pasta) {
                    achados.pastas.push(pasta.clone());
                    bases.push(pasta);
                }
            }
            continue;
        }
        if achados.alvos >= MAX_CITADOS || !parece_caminho(&parte) {
            continue;
        }
        match resolver(&bases, &parte) {
            Some(p) if p.is_file() && !achados.arquivos.contains(&p) => {
                achados.arquivos.push(p);
                achados.alvos += 1;
            }
            Some(p) if p.is_dir() && !achados.pastas.contains(&p) => {
                achados.pastas.push(p.clone());
                bases.push(p);
                achados.alvos += 1;
            }
            _ => {}
        }
    }
    achados.bases = bases;
    achados
}

/// A token that may be a path: it carries a slash, a tilde or a dotted
/// name. Flags like `-i` and words like `cat` never become candidates.
fn parece_caminho(parte: &str) -> bool {
    if parte.starts_with('-') {
        return parte.contains('/');
    }
    parte.contains('/')
        || (cfg!(windows) && parte.contains('\\'))
        || parte.starts_with('~')
        || (parte.contains('.') && parte.chars().any(|c| c.is_ascii_alphanumeric()))
}

fn resolver(bases: &[PathBuf], parte: &str) -> Option<PathBuf> {
    // A unidade montada do Git Bash é grafia do Windows (7c): o `/c/Users/x`
    // chega ao disco como `C:/Users/x`.
    let da_bash = do_git_bash(parte, cfg!(windows));
    let parte = da_bash.as_str();
    let caminho = if let Some(resto) = parte.strip_prefix("~/") {
        PathBuf::from(std::env::var("HOME").ok()?).join(resto)
    } else if parte == "~" {
        PathBuf::from(std::env::var("HOME").ok()?)
    } else if Path::new(parte).is_absolute() {
        // An ABSOLUTE token, whoever spells it (etapa 7): `C:\a\b` and
        // `C:/a/b` are absolute on Windows and `Path` is who knows — before,
        // only the leading `/` counted and a Windows drive path was joined
        // onto the base and never found.
        PathBuf::from(parte)
    } else {
        // S5: from the NEWEST base down — after `cd repo` a bare `f.txt`
        // names repo's file, not one the cwd happens to have with the same
        // name.
        bases.iter().rev().map(|b| b.join(parte)).find(|p| p.exists())?
    };
    // The found path in the canonical spelling (etapa 7): it becomes a root
    // and a base, and must compare equal to the cwd and to the toplevel of
    // git, whoever spelled them.
    caminho.exists().then(|| solidifica(&caminho))
}

/// The sweep of one root (H10): the files whose mtime is in the window,
/// bounded by a time, an entry count and the folders it must never enter.
/// False when the ceiling hit — no more roots are swept.
struct Varre<'a> {
    dados: &'a Path,
    de: u64,
    ate: u64,
    teto: Instant,
    contagem: usize,
    corte: bool,
    saida: &'a mut BTreeMap<String, Candidato>,
}

impl Varre<'_> {
    fn raiz(&mut self, raiz: &Path) -> bool {
        if proibida(raiz, self.dados) {
            return true;
        }
        let mut pilha = vec![raiz.to_path_buf()];
        while let Some(pasta) = pilha.pop() {
            if self.estourou() {
                return false;
            }
            let Ok(leitura) = std::fs::read_dir(&pasta) else {
                continue;
            };
            for entrada in leitura.flatten() {
                self.contagem += 1;
                if self.estourou() {
                    return false;
                }
                let Ok(tipo) = entrada.file_type() else {
                    continue;
                };
                let caminho = entrada.path();
                if tipo.is_dir() {
                    // A dotted folder is never entered (H10); a symlink is
                    // not a folder here — the sweep cannot loop. The home,
                    // `/` and the app's data are never swept even by descent
                    // from another root (R1).
                    let nome = entrada.file_name();
                    let nome = nome.to_string_lossy();
                    if nome.starts_with('.') || PASTAS_PULADAS.contains(&nome.as_ref()) {
                        continue;
                    }
                    if desce_proibida(&caminho, self.dados) {
                        continue;
                    }
                    pilha.push(caminho);
                } else if let Some(m) = mtime_ms(&caminho) {
                    if self.de <= m && m <= self.ate {
                        junte(
                            self.saida,
                            Candidato {
                                p: normaliza_path(&caminho).to_string_lossy().into_owned(),
                                m,
                                a: None,
                                r: None,
                                l: None,
                                n: false,
                                c: false,
                                d: false,
                                u: false,
                                raiz: None,
                            },
                        );
                    }
                }
            }
        }
        true
    }

    fn estourou(&mut self) -> bool {
        let estourou = Instant::now() >= self.teto || self.contagem > VARREDURA_MAX_ENTRADAS;
        if estourou {
            self.corte = true;
        }
        estourou
    }
}

/// The folders a sweep ROOT may not be (H10): `/`, the person's home and
/// the app's data folder itself, by their real names. What merely sits UNDER
/// the data folder is a root like any other (a repository of the person's
/// can live there); what the sweep must never do is start AT the data
/// folder — the file this very arm writes is in it.
fn proibida(caminho: &Path, dados: &Path) -> bool {
    // Both sides WITH the disk, as before, and then through the canonical
    // spelling (etapa 7): the raw fallback of a failed canonicalize and the
    // `\\?\` answer of a good one are the same folder and must not read as
    // two — and on macOS the `/private/var` of the canonicalize meets the
    // `/var` of the event (the same trap as the 8.3 name).
    let real = solidifica_com(caminho, true);
    if real == Path::new("/") || real.parent().is_none() {
        return true;
    }
    if let Ok(home) = std::env::var("HOME") {
        if real == solidifica_com(Path::new(home.as_str()), true) {
            return true;
        }
    }
    real == solidifica_com(dados, true)
}

/// The folders a sweep may not DESCEND into (H10): the same ones, plus the
/// whole data-folder subtree — the app's own files in it are never
/// candidates, wherever they hang.
fn desce_proibida(caminho: &Path, dados: &Path) -> bool {
    if proibida(caminho, dados) {
        return true;
    }
    let real = solidifica_com(caminho, true);
    real.starts_with(solidifica_com(dados, true).as_path())
}

/// Records the window under the file lock, atomic, with the same ceilings
/// of the waits (decisão 5): 64 sessions, 128 windows by session, 256 KB in
/// the file — the oldest leave. A file a newer version wrote is not this
/// writer's to rewrite; a corrupted one is started over.
fn grava(dados: &Path, sessao: &str, janela: Value) {
    if !is_sessao(sessao) {
        return;
    }
    let _ = std::fs::create_dir_all(dados);
    // Held until the end: it is the lock itself. V3: a window lost in
    // silence (the lock never opened) is said once on stderr — no file
    // path, no command — and the hook still leaves with 0.
    let Some(_trava) = segura(dados, MUDANCAS_LOCK) else {
        eprintln!("micah-gancho: mudanca nao gravada: a trava nao abriu");
        return;
    };
    let Some(mut raiz) = ler(dados) else {
        return;
    };
    let Some(sessoes) = raiz.get_mut("sessoes").and_then(Value::as_object_mut) else {
        return;
    };
    let entrada = sessoes
        .entry(sessao.to_string())
        .or_insert_with(|| json!({}));
    if !entrada.is_object() {
        *entrada = json!({});
    }
    let Some(entrada) = entrada.as_object_mut() else {
        return;
    };
    let janelas = entrada
        .entry("janelas")
        .or_insert_with(|| json!([]));
    if !janelas.is_array() {
        *janelas = json!([]);
    }
    let Some(janelas) = janelas.as_array_mut() else {
        return;
    };
    janelas.push(janela);
    if janelas.len() > MAX_WINDOWS {
        janelas.sort_by_key(|j| std::cmp::Reverse(j.get("ate").and_then(Value::as_u64).unwrap_or(0)));
        janelas.truncate(MAX_WINDOWS);
    }
    teto_de_sessoes(sessoes);
    encaixa(&mut raiz);
    // V3: an error here loses the window without a trace — said once on
    // stderr, no path in it, and the hook still leaves with 0.
    if write_atomic(&dados.join(MUDANCAS), &bytes_de(&raiz)).is_err() {
        eprintln!("micah-gancho: mudanca nao gravada: a escrita falhou");
    }
}

/// Records the edit under the same lock and the ceilings over the whole
/// file (H2): 128 edits by session, the oldest out — and the 256 KB shared
/// with the windows, the oldest EDITS leaving before the windows. A file a
/// newer version wrote is not this writer's to rewrite; a corrupted one is
/// started over.
fn grava_edicao(dados: &Path, sessao: &str, p: String, m: u64) {
    let _ = std::fs::create_dir_all(dados);
    // Held until the end: it is the lock itself. V3: a window lost in
    // silence (the lock never opened) is said once on stderr — no file
    // path, no command — and the hook still leaves with 0.
    let Some(_trava) = segura(dados, MUDANCAS_LOCK) else {
        eprintln!("micah-gancho: mudanca nao gravada: a trava nao abriu");
        return;
    };
    let Some(mut raiz) = ler(dados) else {
        return;
    };
    let Some(sessoes) = raiz.get_mut("sessoes").and_then(Value::as_object_mut) else {
        return;
    };
    let entrada = sessoes
        .entry(sessao.to_string())
        .or_insert_with(|| json!({}));
    if !entrada.is_object() {
        *entrada = json!({});
    }
    let Some(entrada) = entrada.as_object_mut() else {
        return;
    };
    let edicoes = entrada
        .entry("edicoes")
        .or_insert_with(|| json!([]));
    if !edicoes.is_array() {
        *edicoes = json!([]);
    }
    let Some(edicoes) = edicoes.as_array_mut() else {
        return;
    };
    edicoes.push(json!({ "p": p, "m": m }));
    if edicoes.len() > MAX_EDICOES {
        edicoes.sort_by_key(|e| std::cmp::Reverse(e.get("m").and_then(Value::as_u64).unwrap_or(0)));
        edicoes.truncate(MAX_EDICOES);
    }
    teto_de_sessoes(sessoes);
    encaixa(&mut raiz);
    // V3: an error here loses the window without a trace — said once on
    // stderr, no path in it, and the hook still leaves with 0.
    if write_atomic(&dados.join(MUDANCAS), &bytes_de(&raiz)).is_err() {
        eprintln!("micah-gancho: mudanca nao gravada: a escrita falhou");
    }
}

/// The file as this writer may rewrite it: a corrupted one is started over,
/// and one a newer version wrote is not this writer's to touch (H6, AX4) —
/// None leaves it byte for byte.
fn ler(dados: &Path) -> Option<Map<String, Value>> {
    let mut raiz: Map<String, Value> = std::fs::read(dados.join(MUDANCAS))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|value| value.as_object().cloned())
        .unwrap_or_default();
    if raiz
        .get("v")
        .and_then(Value::as_f64)
        .is_some_and(|v| v > 1.0)
    {
        return None;
    }
    raiz.entry("v").or_insert(json!(1));
    if !raiz.get("sessoes").is_some_and(Value::is_object) {
        raiz.insert("sessoes".into(), json!({}));
    }
    Some(raiz)
}

/// The ceilings of the sessions (decisão 5, H2): the newest 64 stay, by the
/// newest stamp of each — the newest `ate` of its windows AND the newest
/// `m` of its edits (a session of edits alone is alive, and takes its place
/// in the age order); one left with neither is not a session.
fn teto_de_sessoes(sessoes: &mut Map<String, Value>) {
    if sessoes.len() > MAX_SESSIONS {
        let mut pela_nova: Vec<(String, u64)> = sessoes
            .iter()
            .map(|(id, entrada)| (id.clone(), idade(entrada)))
            .collect();
        pela_nova.sort_by_key(|(_, nova)| *nova);
        while sessoes.len() > MAX_SESSIONS {
            let Some((velha, _)) = pela_nova.first().cloned() else {
                break;
            };
            sessoes.remove(&velha);
            pela_nova.remove(0);
        }
    }
    sessoes.retain(|_, entrada| idade(entrada) > 0);
}

/// The newest stamp of a session's items — the `ate` of its windows and the
/// `m` of its edits (H2): what the age order and the liveness read.
fn idade(entrada: &Value) -> u64 {
    let da = |lista: &str, chave: &str| {
        entrada
            .get(lista)
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.get(chave).and_then(Value::as_u64))
                    .max()
                    .unwrap_or(0)
            })
            .unwrap_or(0)
    };
    da("janelas", "ate").max(da("edicoes", "m"))
}

/// The ceiling of the file over EVERYTHING (H2): the oldest edits leave
/// first, then the oldest windows, until it fits — or nothing is left.
fn encaixa(raiz: &mut Map<String, Value>) {
    let mut bytes = bytes_de(raiz);
    while bytes.len() > MAX_BYTES && remove_a_mais_velha(raiz) {
        bytes = bytes_de(raiz);
    }
}

fn bytes_de(raiz: &Map<String, Value>) -> Vec<u8> {
    serde_json::to_vec(&Value::Object(raiz.clone())).unwrap_or_default()
}

/// Removes the oldest edit of the whole file; when no edit is left, the
/// oldest window (H2: the edits leave first). False when neither is left.
fn remove_a_mais_velha(raiz: &mut Map<String, Value>) -> bool {
    remove_mais_velha_das(raiz, "edicoes", "m") || remove_mais_velha_das(raiz, "janelas", "ate")
}

/// Removes the item with the oldest stamp of one list of every session; a
/// session left with neither list goes with it.
fn remove_mais_velha_das(raiz: &mut Map<String, Value>, lista: &str, chave: &str) -> bool {
    let Some(sessoes) = raiz.get_mut("sessoes").and_then(Value::as_object_mut) else {
        return false;
    };
    let mut mais_velha: Option<(u64, String, usize)> = None;
    for (id, entrada) in sessoes.iter() {
        let Some(items) = entrada.get(lista).and_then(Value::as_array) else {
            continue;
        };
        for (i, item) in items.iter().enumerate() {
            let carimbo = item.get(chave).and_then(Value::as_u64).unwrap_or(0);
            if mais_velha.as_ref().is_none_or(|(m, _, _)| carimbo < *m) {
                mais_velha = Some((carimbo, id.clone(), i));
            }
        }
    }
    let Some((_, id, i)) = mais_velha else {
        return false;
    };
    let Some(items) = sessoes
        .get_mut(&id)
        .and_then(|e| e.get_mut(lista))
        .and_then(Value::as_array_mut)
    else {
        return false;
    };
    items.remove(i);
    if items.is_empty() {
        if let Some(entrada) = sessoes.get_mut(&id).and_then(Value::as_object_mut) {
            entrada.remove(lista);
            if !entrada.contains_key("janelas") && !entrada.contains_key("edicoes") {
                sessoes.remove(&id);
            }
        }
    }
    true
}

fn curto(texto: &str) -> String {
    texto.chars().take(MAX_TEXTO).collect()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    // Só os testes do Unix escrevem scripts de mentira (`write!`); no
    // Windows o import sobraria.
    #[cfg(unix)]
    use std::io::Write as _;
    use std::sync::{Arc, Barrier, Mutex};

    const S: &str = "0a1b2c3d-1a2b-4c3d-8e4f-001122334455";

    /// O ambiente do processo é global: os testes que mudam o PATH ou o HOME
    /// — e os que chamam git de verdade — se revezam nele.
    pub(crate) static AMBIENTE: Mutex<()> = Mutex::new(());

    fn evento(
        nome: &str,
        sessao: &str,
        id: &str,
        cwd: &Path,
        cmd: &str,
        dur: Option<u64>,
        agente: Option<&str>,
    ) -> Value {
        let mut e = json!({
            "hook_event_name": nome,
            "session_id": sessao,
            "tool_use_id": id,
            "cwd": cwd.to_string_lossy(),
            "tool_name": "Bash",
            "tool_input": { "command": cmd },
        });
        if let Some(d) = dur {
            e["duration_ms"] = json!(d);
        }
        if let Some(a) = agente {
            e["agent_id"] = json!(a);
        }
        e
    }

    fn bash(cwd: &Path, cmd: &str, dur: Option<u64>) -> Value {
        evento("PostToolUse", S, "toolu_01ABC", cwd, cmd, dur, None)
    }

    fn janelas(dados: &Path, sessao: &str) -> Vec<Value> {
        let bytes = std::fs::read(dados.join(MUDANCAS)).unwrap();
        let raiz: Value = serde_json::from_slice(&bytes).unwrap();
        raiz["sessoes"][sessao]["janelas"]
            .as_array()
            .cloned()
            .unwrap_or_default()
    }

    fn arquivo<'a>(janela: &'a Value, fim: &str) -> Option<&'a Value> {
        janela["arquivos"]
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["p"].as_str().unwrap().ends_with(fim))
    }

    /// O MESMO caminho escrito de dois jeitos (etapa 7): a comparação do
    /// teste passa pelo normalizador do produto, com o disco (no Windows o
    /// TEMP do runner é nome curto 8.3 e o git responde nome longo com
    /// barra normal; os dois lados existem aqui, e o canonicalize os
    /// iguala). Nunca enfraquece: é a igualdade da mesma pasta, não a de
    /// duas grafias.
    fn mesmo_caminho(a: &str, b: &Path) -> bool {
        solidifica_com(Path::new(a), true) == solidifica_com(b, true)
    }

    fn escreve(caminho: &Path, conteudo: &str) {
        std::fs::write(caminho, conteudo).unwrap();
    }

    /// O mtime de mentira: o tempo do arquivo, não o do setup.
    fn pon_mtime(caminho: &Path, ms: u64) {
        let f = std::fs::OpenOptions::new().append(true).open(caminho).unwrap();
        f.set_times(
            std::fs::FileTimes::new().set_modified(UNIX_EPOCH + Duration::from_millis(ms)),
        )
        .unwrap();
    }

    /// O mesmo, para uma PASTA (o apagado lê o m do ascendente vivo): abre
    /// somente-leitura — datar por esse fd basta para o dono. No Windows a
    /// pasta não abre por `File::open` (acesso negado, 7c): abre com o
    /// FILE_WRITE_ATTRIBUTES, que é o que datar pede, e
    /// FILE_FLAG_BACKUP_SEMANTICS, que é o que deixa a pasta abrir.
    fn pon_mtime_pasta(caminho: &Path, ms: u64) {
        #[cfg(not(windows))]
        let f = std::fs::File::open(caminho).unwrap();
        #[cfg(windows)]
        let f = {
            use std::os::windows::fs::OpenOptionsExt;
            use windows_sys::Win32::Storage::FileSystem::{
                FILE_FLAG_BACKUP_SEMANTICS, FILE_WRITE_ATTRIBUTES,
            };
            std::fs::OpenOptions::new()
                .access_mode(FILE_WRITE_ATTRIBUTES)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
                .open(caminho)
                .unwrap()
        };
        f.set_times(
            std::fs::FileTimes::new().set_modified(UNIX_EPOCH + Duration::from_millis(ms)),
        )
        .unwrap();
    }

    fn git(dentro: &Path, args: &[&str]) -> String {
        let mut chamar = Command::new("git");
        chamar.args(args).current_dir(dentro);
        if args.first() == Some(&"commit") {
            // Os commits do setup ficam datados no passado: o registro do
            // reflog deles não cai na janela de nenhum teste — só o
            // checkout do teste do reflog, que é de agora.
            let passado = now_ms().saturating_sub(120_000) / 1000;
            let data = format!("{passado} +0000");
            chamar
                .env("GIT_AUTHOR_DATE", &data)
                .env("GIT_COMMITTER_DATE", &data);
        }
        let saida = chamar.output().unwrap();
        assert!(
            saida.status.success(),
            "git {:?} falhou: {}",
            args,
            String::from_utf8_lossy(&saida.stderr)
        );
        String::from_utf8_lossy(&saida.stdout).trim().to_string()
    }

    fn repo_novo(pasta: &Path) -> PathBuf {
        let repo = pasta.to_path_buf();
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-q"]);
        git(&repo, &["config", "user.email", "t@t"]);
        git(&repo, &["config", "user.name", "t"]);
        git(&repo, &["commit", "--allow-empty", "-q", "-m", "raiz"]);
        repo
    }

    /// O mesmo git de setup, com as datas no passado — qualquer registro no
    /// reflog sai fora da janela de qualquer teste.
    fn git_velho(dentro: &Path, args: &[&str]) -> String {
        let passado = now_ms().saturating_sub(120_000) / 1000;
        let data = format!("{passado} +0000");
        let mut chamar = Command::new("git");
        chamar
            .args(args)
            .current_dir(dentro)
            .env("GIT_AUTHOR_DATE", &data)
            .env("GIT_COMMITTER_DATE", &data);
        let saida = chamar.output().unwrap();
        assert!(
            saida.status.success(),
            "git {:?} falhou: {}",
            args,
            String::from_utf8_lossy(&saida.stderr)
        );
        String::from_utf8_lossy(&saida.stdout).trim().to_string()
    }

    /// H7: um `sed` de 2 ms e o gancho 60 ms atrasado — o mtime do arquivo
    /// cai fora da janela sem folga e dentro dela com a folga; a folga é
    /// só do `de`, e o `dur` fica sem ela.
    #[test]
    fn a_delayed_hook_still_catches_a_fast_command() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let f = repo.join("f.txt");
        escreve(&f, "um\ndois\n");
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "base"]);
        let t0 = now_ms();
        escreve(&f, "UM\ndois\n");
        pon_mtime(&f, t0 - 62);
        let isca = repo.join("isca.txt");
        escreve(&isca, "velha\n");
        pon_mtime(&isca, t0 - 4_000);
        comando(tmp.path(), &bash(&repo, "sed -i s/um/UM/ f.txt", Some(2)));
        let janelas = janelas(tmp.path(), S);
        assert_eq!(janelas.len(), 1);
        let janela = &janelas[0];
        let de = janela["de"].as_u64().unwrap();
        let ate = janela["ate"].as_u64().unwrap();
        assert_eq!(janela["dur"].as_u64().unwrap(), 2);
        assert_eq!(ate - de, 2 + FOLGA_MS, "a folga é só do começo");
        assert!(
            mesmo_caminho(janela["raiz"].as_str().unwrap(), &repo),
            "a raiz da janela é o topo onde o arquivo está"
        );
        let feita = arquivo(janela, "f.txt").unwrap();
        assert_eq!(feita["a"].as_u64().unwrap(), 1);
        assert_eq!(feita["r"].as_u64().unwrap(), 1);
        assert_eq!(feita["l"].as_u64().unwrap(), 1);
        assert!(feita["n"].is_null());
        assert!(feita["u"].is_null(), "o certo de sempre não ganha incerteza");
        assert!(arquivo(janela, "isca.txt").is_none(), "isca fora da janela");
    }

    /// G8 (jaula 6B): o `sed -i` da OUTRA aba regrava o arquivo entre o `ate`
    /// do gancho e a leitura do mtime — o mtime sai alguns ms DEPOIS do fim
    /// e a janela de sempre o recusava, calada. O arquivo citado entra
    /// mesmo assim, incerto por si mesmo; o relógio é injetado, sem sleep.
    #[test]
    fn a_file_the_other_tab_wrote_after_the_end_enters_uncertain() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let f = repo.join("comum.txt");
        escreve(&f, "um\ndois\n");
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "base"]);
        // `ate` será t0: o comando terminou 100 ms atrás e a escrita da
        // outra aba pousou 37 ms depois do fim (e 63 ms antes da leitura).
        let t0 = now_ms().saturating_sub(100);
        escreve(&f, "UM\ndois\n");
        pon_mtime(&f, t0 + 37);
        comando_em(
            tmp.path(),
            &bash(&repo, "sed -i s/um/UM/ comum.txt", Some(2)),
            t0,
        );
        let janela = &janelas(tmp.path(), S)[0];
        let feita = arquivo(janela, "comum.txt").unwrap();
        assert!(feita["u"].as_bool().unwrap(), "entra incerto por si mesmo");
        assert_eq!(feita["m"].as_u64().unwrap(), t0 + 37);
        // A segunda fonte (V1): sujo no status da raiz do comando, sem
        // citação nenhuma no texto — entra incerto também.
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "base2"]);
        pon_mtime(&f, t0 - 5_000);
        let alheio = repo.join("alheio.txt");
        escreve(&alheio, "de outra aba\n");
        pon_mtime(&alheio, t0 + 55);
        comando_em(tmp.path(), &bash(&repo, "sh escreve.sh", Some(60_000)), t0);
        let janelas = janelas(tmp.path(), S);
        let feita = arquivo(janelas.last().unwrap(), "alheio.txt").unwrap();
        assert!(
            feita["u"].as_bool().unwrap(),
            "o sujo do status entra incerto, sem citação"
        );
        assert_eq!(feita["m"].as_u64().unwrap(), t0 + 55);
    }

    /// G8 (V1): na pasta solta (sem git), a porta nova é só do CITADO — o
    /// arquivo não citado com mtime depois do fim continua fora; a varredura
    /// não ganhou nada.
    #[test]
    fn in_a_loose_folder_only_the_cited_file_enters_after_the_end() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("solta");
        std::fs::create_dir_all(&pasta).unwrap();
        let citado = pasta.join("citado.txt");
        let solto = pasta.join("solto.txt");
        escreve(&citado, "a\n");
        escreve(&solto, "s\n");
        let t0 = now_ms().saturating_sub(100);
        pon_mtime(&citado, t0 + 37);
        pon_mtime(&solto, t0 + 37);
        comando_em(
            tmp.path(),
            &bash(&pasta, "sed -i s/a/b/ citado.txt", Some(60_000)),
            t0,
        );
        let janela = &janelas(tmp.path(), S)[0];
        let feita = arquivo(janela, "citado.txt").unwrap();
        assert!(feita["u"].as_bool().unwrap(), "o citado entra incerto");
        assert!(
            arquivo(janela, "solto.txt").is_none(),
            "o não citado fica fora da varredura"
        );
    }

    /// G8 (V4c): gancho atrasado 10 s — o citado mudado depois do fim entra,
    /// e SÓ como incerto: quem escreveu pode ter sido outro.
    #[test]
    fn a_file_changed_ten_seconds_after_the_end_enters_only_uncertain() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let f = repo.join("citado.txt");
        escreve(&f, "um\n");
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "base"]);
        let t0 = now_ms().saturating_sub(11_000);
        escreve(&f, "UM\n");
        pon_mtime(&f, t0 + 10_000);
        comando_em(
            tmp.path(),
            &bash(&repo, "sed -i s/um/UM/ citado.txt", Some(2)),
            t0,
        );
        let janela = &janelas(tmp.path(), S)[0];
        let feita = arquivo(janela, "citado.txt").unwrap();
        assert_eq!(feita["m"].as_u64().unwrap(), t0 + 10_000);
        assert!(feita["u"].as_bool().unwrap(), "entra, mas só incerto");
    }

    /// B1: o teto da porta de depois do fim — um CITADO com o mtime 1 h no
    /// futuro (relógio torto, cópia de outra máquina, `touch -d`) fica fora
    /// de todo comando: a porta era só o (ate, leitura], e 1 h não é a
    /// regravação da outra aba. O arquivo está limpo no status: só a citação
    /// poderia alistá-lo — e não alista, nada é gravado.
    #[test]
    fn a_cited_file_dated_an_hour_ahead_stays_out() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let f = repo.join("citado.txt");
        escreve(&f, "um\n");
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "base"]);
        let t0 = now_ms().saturating_sub(100);
        pon_mtime(&f, t0 + 3_600_000);
        comando_em(
            tmp.path(),
            &bash(&repo, "sed -i s/um/UM/ citado.txt", Some(2)),
            t0,
        );
        assert!(
            !tmp.path().join(MUDANCAS).exists(),
            "o citado com data 1 h no futuro fica fora: nada entra"
        );
    }

    /// B1: o SUJO do status com o mtime 1 h no futuro fica fora também — sem
    /// citação nenhuma no texto, era ele que entrava como incerto em TODO
    /// comando da raiz. O `??` novo corre na mesma porta do status: o teto
    /// vale para os dois.
    #[test]
    fn a_dirty_file_dated_an_hour_ahead_stays_out() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let f = repo.join("sujo.txt");
        escreve(&f, "um\n");
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "base"]);
        let t0 = now_ms().saturating_sub(100);
        escreve(&f, "UM\n");
        pon_mtime(&f, t0 + 3_600_000);
        comando_em(tmp.path(), &bash(&repo, "sh escreve.sh", Some(60_000)), t0);
        assert!(
            !tmp.path().join(MUDANCAS).exists(),
            "o sujo com data 1 h no futuro fica fora do status"
        );
    }

    /// G8 (2f, C4): o apagado feito pela OUTRA aba — entre o fim do comando
    /// e a leitura — entra pelo carimbo do ascendente vivo, incerto por si
    /// mesmo e com o mesmo teto (B1); sem citação no texto, continua fora;
    /// e o apagado da janela de sempre não ganha incerteza.
    #[test]
    fn a_deletion_by_the_other_tab_enters_uncertain() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let citado = repo.join("citado.txt");
        let calado = repo.join("calado.txt");
        escreve(&citado, "c\n");
        escreve(&calado, "s\n");
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "base"]);
        // `ate` será t0; os dois apagados pousam DEPOIS do fim (a outra aba).
        let t0 = now_ms().saturating_sub(100);
        let _ = std::fs::remove_file(&citado);
        let _ = std::fs::remove_file(&calado);
        // O carimbo da pasta sobrevivente é o m do apagado: preso no tempo
        // da outra aba (37 ms depois do fim), sem depender do disco.
        pon_mtime_pasta(&repo, t0 + 37);
        comando_em(tmp.path(), &bash(&repo, "rm citado.txt", Some(2)), t0);
        let janela = &janelas(tmp.path(), S)[0];
        let feita = arquivo(janela, "citado.txt").unwrap();
        assert!(feita["d"].as_bool().unwrap(), "o apagado depois do fim entra");
        assert!(feita["u"].as_bool().unwrap(), "incerto por si mesmo");
        assert!(feita["a"].is_null(), "apagado não tem número");
        assert!(arquivo(janela, "calado.txt").is_none(), "sem citação, fora");
        // O teto de B1 vale para a porta do apagado: pasta datada 1 h no
        // futuro é relógio torto, não apagado deste minuto — fica fora.
        pon_mtime_pasta(&repo, t0 + 3_600_000);
        comando_em(tmp.path(), &bash(&repo, "rm citado.txt", Some(2)), t0);
        assert_eq!(
            janelas(tmp.path(), S).len(),
            1,
            "o apagado com data 1 h no futuro fica fora"
        );
    }

    /// B1 (2f, C4): o `??` citado cujo PRÓPRIO carimbo está 1 h no futuro
    /// não é resgatado pelo ctime de agora — o rescate é do `mv` de antes,
    /// cujo mtime ficou no passado; data no futuro fica fora, como em
    /// todas as outras portas.
    #[test]
    fn an_untracked_file_dated_an_hour_ahead_is_not_rescued_by_its_ctime() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let novo = repo.join("novo.txt");
        escreve(&novo, "de outra máquina\n");
        // O dado é do futuro; o ctime fica em agora (datar o mtime é
        // mudança de inode) — era ele que entrava, incerto, em todo comando.
        pon_mtime(&novo, now_ms().saturating_sub(100) + 3_600_000);
        comando_em(
            tmp.path(),
            &bash(&repo, "sed -i s/a/b/ novo.txt", Some(60_000)),
            now_ms().saturating_sub(100),
        );
        assert!(
            !tmp.path().join(MUDANCAS).exists(),
            "o `??` futuro não é resgatado pelo ctime"
        );
    }

    /// G8 (2f, C4): o renome feito pela outra aba DEPOIS do fim entra pela
    /// porta de depois do fim, incerto por si mesmo — a mesma que o sujo do
    /// status; o teto de B1 já é o julgamento do renome (`tarde || na_janela`).
    #[test]
    fn a_rename_made_after_the_end_enters_uncertain() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        escreve(&repo.join("citado.txt"), "c\n");
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "base"]);
        let t0 = now_ms().saturating_sub(100);
        git(&repo, &["mv", "citado.txt", "movido.txt"]);
        comando_em(
            tmp.path(),
            &bash(&repo, "git mv citado.txt movido.txt", Some(60_000)),
            t0,
        );
        let janela = &janelas(tmp.path(), S)[0];
        let feita = arquivo(janela, "movido.txt").unwrap();
        assert!(feita["u"].as_bool().unwrap(), "o renome depois do fim entra incerto");
        assert!(
            arquivo(janela, "citado.txt").is_none(),
            "a origem do renome palavras não entra"
        );
    }

    /// X2: sem `duration_ms` (ou zero), a janela curta — atribui de menos.
    #[test]
    fn without_a_duration_the_window_is_short() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("pasta");
        std::fs::create_dir_all(&pasta).unwrap();
        let alvo = pasta.join("alvo.txt");
        escreve(&alvo, "coisa\n");
        let evento = json!({
            "hook_event_name": "PostToolUse", "session_id": S, "tool_use_id": "t1",
            "cwd": pasta.to_string_lossy(), "tool_name": "Bash",
            "tool_input": { "command": "cat alvo.txt" },
            "duration_ms": 0,
        });
        comando(tmp.path(), &evento);
        let janelas = janelas(tmp.path(), S);
        assert_eq!(janelas.len(), 1);
        let janela = &janelas[0];
        assert_eq!(janela["dur"].as_u64().unwrap(), DURACAO_CURTA_MS);
        assert_eq!(
            janela["ate"].as_u64().unwrap() - janela["de"].as_u64().unwrap(),
            DURACAO_CURTA_MS + FOLGA_MS
        );
        assert!(arquivo(janela, "alvo.txt").is_some());
    }

    /// Nomes com acento, espaço e quebra de linha atravessam o `-z` e o
    /// JSON inteiros; os números vêm do diff de um nome torto com espaços.
    #[test]
    fn names_with_accent_space_and_newline_cross_whole() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let com_espaco = repo.join("relatório final.txt");
        escreve(&com_espaco, "uma\n");
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "base"]);
        escreve(&com_espaco, "UMA\n");
        // A quebra de linha no nome o NTFS não aceita (7c): só essa parte é
        // do Unix; o acento e o espaço continuam provados nos dois.
        #[cfg(unix)]
        {
            let com_quebra = repo.join("quebra\nlinha ção e espaço.txt");
            escreve(&com_quebra, "nova\n");
        }
        comando(tmp.path(), &bash(&repo, "sh escreve.sh", Some(60_000)));
        let janela = &janelas(tmp.path(), S)[0];
        let feita = arquivo(janela, "relatório final.txt").unwrap();
        assert_eq!(feita["a"].as_u64().unwrap(), 1);
        assert_eq!(feita["r"].as_u64().unwrap(), 1);
        assert_eq!(feita["l"].as_u64().unwrap(), 1);
        #[cfg(unix)]
        {
            let quebra = arquivo(janela, "quebra\nlinha ção e espaço.txt").unwrap();
            assert!(quebra["n"].as_bool().unwrap());
            assert!(quebra["a"].is_null(), "arquivo não rastreado não tem número");
        }
    }

    /// Um renome no `--porcelain -z` traz dois campos separados por NUL: o
    /// parser segue inteiro e o próximo arquivo não se perde.
    #[test]
    fn a_rename_in_the_porcelain_takes_two_paths() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        escreve(&repo.join("a.txt"), "velho\n");
        escreve(&repo.join("z.txt"), "z\n");
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "base"]);
        git(&repo, &["mv", "a.txt", "b.txt"]);
        escreve(&repo.join("z.txt"), "Z\n");
        comando(tmp.path(), &bash(&repo, "git mv a.txt b.txt", Some(60_000)));
        let janela = &janelas(tmp.path(), S)[0];
        assert!(arquivo(janela, "b.txt").is_some(), "o destino entra");
        assert!(arquivo(janela, "z.txt").is_some(), "o depois dele também");
        assert!(arquivo(janela, "a.txt").is_none(), "a origem já não existe");
        assert_eq!(janela["arquivos"].as_array().unwrap().len(), 2);
    }

    /// H9: nenhum git do gancho toma o índice de quem trabalha. Com o
    /// `.git` inteiro somente-leitura, um git que quisesse o lock opcional
    /// falharia; o nosso passa, e nada de lock fica para trás.
    #[cfg(unix)]
    #[test]
    fn git_runs_without_taking_the_index_lock() {
        use std::os::unix::fs::PermissionsExt;
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let f = repo.join("f.txt");
        escreve(&f, "um\n");
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "base"]);
        escreve(&f, "UM\n");
        git(&repo, &["add", "f.txt"]);
        let git_dir = repo.join(".git");
        let mudar = |arquivo: u32, pasta: u32| {
            fn passe(p: &Path, arquivo: u32, pasta: u32) {
                for entrada in std::fs::read_dir(p).unwrap().flatten() {
                    let tipo = entrada.file_type().unwrap();
                    let _ = std::fs::set_permissions(
                        entrada.path(),
                        std::fs::Permissions::from_mode(if tipo.is_dir() { pasta } else { arquivo }),
                    );
                    if tipo.is_dir() {
                        passe(&entrada.path(), arquivo, pasta);
                    }
                }
            }
            let _ = std::fs::set_permissions(&git_dir, std::fs::Permissions::from_mode(pasta));
            passe(&git_dir, arquivo, pasta);
        };
        mudar(0o444, 0o555);
        comando(tmp.path(), &bash(&repo, "git add f.txt", Some(60_000)));
        mudar(0o644, 0o755);
        let janela = &janelas(tmp.path(), S)[0];
        let feita = arquivo(janela, "f.txt").unwrap();
        assert_eq!(feita["a"].as_u64().unwrap(), 1);
        assert!(!git_dir.join("index.lock").exists());
    }

    /// O checkout de um commit antigo muda arquivos sem sair no status:
    /// entram pela data do reflog, com os números do commit (H8, H9).
    #[test]
    fn a_checkout_of_an_old_commit_enters_by_the_reflog() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let f = repo.join("f.txt");
        escreve(&f, "um\n");
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "primeiro"]);
        escreve(&f, "um\ndois\n");
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "segundo"]);
        let velho = git(&repo, &["rev-parse", "HEAD~1"]);
        git(&repo, &["checkout", "-q", velho.as_str()]);
        let isca = repo.join("isca.txt");
        escreve(&isca, "nova\n");
        comando(tmp.path(), &bash(&repo, "git checkout velho", Some(60_000)));
        let janela = &janelas(tmp.path(), S)[0];
        let feita = arquivo(janela, "f.txt").unwrap();
        assert!(feita["c"].as_bool().unwrap(), "os números são do commit");
        assert_eq!(feita["l"].as_u64().unwrap(), 1);
        // O `git diff -U0` real do segundo para o primeiro é `@@ -2 +1,0 @@`
        // (a linha "dois" sai; o mínimo que o git acha não é a reescrita
        // toda): 0 adicionadas, 1 removida, o primeiro trecho na linha 1.
        assert_eq!(feita["a"].as_u64().unwrap(), 0);
        assert_eq!(feita["r"].as_u64().unwrap(), 1);
        let isca = arquivo(janela, "isca.txt").unwrap();
        assert!(isca["n"].as_bool().unwrap());
        assert!(isca["c"].is_null());
    }

    /// H10: a pessoa abre o Claude na pasta pessoal — o cwd dela não é
    /// varrido; o `cd ~/repo` do comando e o caminho absoluto são achados.
    #[test]
    fn the_cwd_in_home_is_not_swept_but_cited_paths_are() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let repo = home.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let fora = tmp.path().join("fora.txt");
        escreve(&home.join("solto.txt"), "solto\n");
        escreve(&repo.join("alvo.txt"), "a\n");
        escreve(&repo.join("menos.txt"), "m\n");
        escreve(&fora, "f\n");
        let guarda = std::env::var("HOME").ok();
        std::env::set_var("HOME", &home);
        let de_casa = evento(
            "PostToolUse", S, "t1", &home,
            "cd ~/repo && sed -i s/a/b/ alvo.txt", Some(60_000), None,
        );
        comando(tmp.path(), &de_casa);
        let de_fora = evento(
            "PostToolUse", S, "t2", &home,
            &format!("sed -i s/a/b/ {}", fora.to_string_lossy()),
            Some(60_000), None,
        );
        comando(tmp.path(), &de_fora);
        match guarda {
            Some(h) => std::env::set_var("HOME", h),
            None => std::env::remove_var("HOME"),
        }
        let janelas = janelas(tmp.path(), S);
        assert_eq!(janelas.len(), 2);
        let primeira = janelas
            .iter()
            .find(|j| j["id"] == "t1")
            .unwrap();
        assert!(
            mesmo_caminho(primeira["pasta"].as_str().unwrap(), &home),
            "a pasta da janela é o cwd do evento"
        );
        assert!(primeira["raiz"].is_null());
        assert!(
            arquivo(primeira, "solto.txt").is_none(),
            "a pasta pessoal não é varrida"
        );
        assert!(
            arquivo(primeira, "repo/alvo.txt").is_some(),
            "o relativo ao cd do comando entra"
        );
        assert!(
            arquivo(primeira, "repo/menos.txt").is_some(),
            "a pasta do cd é varrida"
        );
        let segunda = janelas.iter().find(|j| j["id"] == "t2").unwrap();
        assert!(arquivo(segunda, "fora.txt").is_some(), "o absoluto entra");
        assert!(arquivo(segunda, "solto.txt").is_none());
    }

    /// Mais de 8 arquivos: 8 listados e o resto em `mais`.
    #[test]
    fn more_than_eight_files_overflow_into_mais() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("pasta");
        std::fs::create_dir_all(&pasta).unwrap();
        for i in 0..12 {
            escreve(&pasta.join(format!("a{i}.txt")), "x\n");
        }
        comando(tmp.path(), &bash(&pasta, "sh escreve.sh", Some(60_000)));
        let janela = &janelas(tmp.path(), S)[0];
        assert_eq!(janela["arquivos"].as_array().unwrap().len(), MAX_ARQUIVOS);
        assert_eq!(janela["mais"].as_u64().unwrap(), 4);
        assert!(janela["corte"].is_null());
    }

    /// O teto da varredura sem git: estourou, `corte` fica no arquivo.
    #[test]
    fn a_huge_folder_marks_the_sweep_cut() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("grande");
        std::fs::create_dir_all(&pasta).unwrap();
        for i in 0..20_010 {
            let _ = std::fs::write(pasta.join(format!("f{i:05}")), "");
        }
        comando(tmp.path(), &bash(&pasta, "sh escreve.sh", Some(60_000)));
        let janela = &janelas(tmp.path(), S)[0];
        assert!(janela["corte"].as_bool().unwrap());
        assert_eq!(janela["arquivos"].as_array().unwrap().len(), MAX_ARQUIVOS);
        assert!(janela["mais"].as_u64().unwrap() >= 19_000);
    }

    /// Comando que só lê, ou sem candidato: nada é gravado.
    #[test]
    fn a_command_that_only_reads_records_nothing() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("pasta");
        std::fs::create_dir_all(&pasta).unwrap();
        let alvo = pasta.join("alvo.txt");
        escreve(&alvo, "parado\n");
        pon_mtime(&alvo, now_ms().saturating_sub(120_000));
        comando(tmp.path(), &bash(&pasta, "cat alvo.txt", Some(60_000)));
        assert!(!tmp.path().join(MUDANCAS).exists());
    }

    /// Um comando que falhou também rodou: `PostToolUseFailure` grava igual.
    #[test]
    fn a_failed_command_records_the_same() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("pasta");
        std::fs::create_dir_all(&pasta).unwrap();
        let alvo = pasta.join("alvo.txt");
        escreve(&alvo, "mudou\n");
        let falhou = evento(
            "PostToolUseFailure", S, "toolu_01ERR", &pasta,
            "grep nada alvo.txt", Some(60_000), None,
        );
        comando(tmp.path(), &falhou);
        let janelas = janelas(tmp.path(), S);
        assert_eq!(janelas.len(), 1);
        assert!(arquivo(&janelas[0], "alvo.txt").is_some());
    }

    /// Entrada suja: sessão estranha, sem `tool_use_id`, cwd que não existe
    /// — nada gravado; o braço responde silêncio ao gancho inteiro.
    #[test]
    fn an_event_without_whole_identity_records_nothing() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("pasta");
        std::fs::create_dir_all(&pasta).unwrap();
        escreve(&pasta.join("alvo.txt"), "x\n");
        let sujos = [
            evento("PostToolUse", "../x", "t1", &pasta, "sed -i s/a/b/ alvo.txt", Some(1), None),
            evento("PostToolUse", S, "", &pasta, "sed -i s/a/b/ alvo.txt", Some(1), None),
            evento("PostToolUse", S, "t3", &pasta.join("nada"), "cat", Some(1), None),
            evento("PostToolUse", S, "t4 com espaço", &pasta, "cat", Some(1), None),
        ];
        for sujo in &sujos {
            comando(tmp.path(), sujo);
            assert!(!tmp.path().join(MUDANCAS).exists());
        }
        // O arquivo fica velho: o gancho de um `cat` não acha candidato.
        pon_mtime(&pasta.join("alvo.txt"), now_ms().saturating_sub(120_000));
        assert_eq!(
            crate::painel::hook(tmp.path(), &bash(&pasta, "cat", Some(1))),
            None
        );
        assert!(!tmp.path().join(MUDANCAS).exists());
    }

    /// H3: o evento do sub-agente leva o `agent_id`, e a janela guarda o
    /// nome dele; o da sessão principal não tem `agente`.
    #[test]
    fn a_sub_agent_s_window_carries_its_name() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("pasta");
        std::fs::create_dir_all(&pasta).unwrap();
        escreve(&pasta.join("alvo.txt"), "x\n");
        let de_agente = evento(
            "PostToolUse", S, "t1", &pasta, "sed -i s/a/b/ alvo.txt",
            Some(60_000), Some("a108bbe1ba96e7fd8"),
        );
        comando(tmp.path(), &de_agente);
        comando(tmp.path(), &evento(
            "PostToolUse", S, "t2", &pasta, "sed -i s/a/b/ alvo.txt",
            Some(60_000), None,
        ));
        let janelas = janelas(tmp.path(), S);
        assert_eq!(janelas.len(), 2);
        assert_eq!(janelas[0]["agente"].as_str().unwrap(), "a108bbe1ba96e7fd8");
        assert!(janelas[1]["agente"].is_null());
    }

    /// Nem o texto do comando nem o conteúdo de um arquivo chegam ao disco.
    #[test]
    fn the_command_text_never_lands_in_the_file() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("pasta");
        std::fs::create_dir_all(&pasta).unwrap();
        let alvo = pasta.join("alvo.txt");
        escreve(&alvo, "CONTEUDO-SECRETO-k2\n");
        comando(
            tmp.path(),
            &bash(&pasta, "sed -i s/PALAVRA-SECRETA-7q/x/ alvo.txt", Some(60_000)),
        );
        let bytes = std::fs::read(tmp.path().join(MUDANCAS)).unwrap();
        let texto = String::from_utf8(bytes).unwrap();
        assert!(!texto.contains("PALAVRA-SECRETA-7q"), "{texto}");
        assert!(!texto.contains("CONTEUDO-SECRETO-k2"), "{texto}");
    }

    /// Dez ganchos ao mesmo tempo: nenhum janela perdida, arquivo inteiro.
    #[test]
    fn ten_hooks_at_once_keep_every_window() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let dados = Arc::new(tmp.path().to_path_buf());
        let barreira = Arc::new(Barrier::new(10));
        let mut fios = Vec::new();
        for i in 0..10 {
            let dados = dados.clone();
            let repo = repo.clone();
            let barreira = barreira.clone();
            fios.push(std::thread::spawn(move || {
                escreve(&repo.join(format!("f{i}.txt")), "x\n");
                let e = evento(
                    "PostToolUse", S, &format!("toolu_{i:02}"), &repo, "sh escreve.sh",
                    Some(60_000), None,
                );
                barreira.wait();
                comando(&dados, &e);
            }));
        }
        for fio in fios {
            fio.join().unwrap();
        }
        let janelas = janelas(&dados, S);
        assert_eq!(janelas.len(), 10);
        let mut ids: Vec<&str> = janelas
            .iter()
            .map(|j| j["id"].as_str().unwrap())
            .collect();
        ids.sort();
        assert_eq!(
            ids,
            (0..10).map(|i| format!("toolu_{i:02}")).collect::<Vec<_>>()
        );
        assert!(janelas.iter().all(|j| !j["arquivos"].as_array().unwrap().is_empty()));
    }

    /// H11 e R1: um git que não responde morre no teto de 2 s e o braço
    /// inteiro termina sozinho em até 6 s — e o que a OUTRA raiz achou não
    /// se apaga: o arquivo citado fora do repositório entra mesmo assim,
    /// e do repositório mudo não entra nada.
    #[cfg(unix)]
    #[test]
    fn a_hanging_git_is_killed_in_time_and_does_not_erase_the_others() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let bin = tmp.path().join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let falso = bin.join("git");
        let mut script = std::fs::File::create(&falso).unwrap();
        let repo_texto = repo.to_string_lossy().replace('\\', "/");
        write!(
            script,
            "#!/bin/sh\nif [ \"$6\" = \"rev-parse\" ]; then echo \"{repo_texto}\"; exit 0; fi\nexec sleep 30\n"
        )
        .unwrap();
        drop(script);
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&falso, std::fs::Permissions::from_mode(0o755)).unwrap();
        let outro = tmp.path().join("outro");
        std::fs::create_dir_all(&outro).unwrap();
        escreve(&outro.join("alvo.txt"), "x\n");
        let pasta = repo.join("src");
        std::fs::create_dir_all(&pasta).unwrap();
        let antes_do_path = std::env::var("PATH").unwrap();
        std::env::set_var("PATH", format!("{}:{}", bin.display(), antes_do_path));
        let inicio = Instant::now();
        comando(
            tmp.path(),
            &bash(
                &pasta,
                &format!("sh escreve.sh {}", outro.join("alvo.txt").to_string_lossy()),
                Some(60_000),
            ),
        );
        let demorou = inicio.elapsed();
        std::env::set_var("PATH", antes_do_path);
        assert!(
            demorou < Duration::from_secs(6),
            "o gancho não termina sozinho: {demorou:?}"
        );
        let janelas = janelas(tmp.path(), S);
        assert_eq!(janelas.len(), 1);
        assert!(
            arquivo(&janelas[0], "alvo.txt").is_some(),
            "a raiz que não responde não apaga o que a outra achou"
        );
        assert_eq!(
            janelas[0]["arquivos"].as_array().unwrap().len(),
            1,
            "do repositório que não responde, nada"
        );
    }

    /// R6: o prazo vencido é conferido ANTES do filho nascer — nenhum
    /// processo fica solto, e o git falso nem começa.
    #[cfg(unix)]
    #[test]
    fn an_expired_budget_never_spawns_the_child() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let bin = tmp.path().join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let marcador = tmp.path().join("marcador");
        let falso = bin.join("git");
        let mut script = std::fs::File::create(&falso).unwrap();
        let marcador_texto = marcador.to_string_lossy().replace('\\', "/");
        write!(script, "#!/bin/sh\ntouch \"{marcador_texto}\"\nexec sleep 30\n").unwrap();
        drop(script);
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&falso, std::fs::Permissions::from_mode(0o755)).unwrap();
        let antes_do_path = std::env::var("PATH").unwrap();
        std::env::set_var("PATH", format!("{}:{}", bin.display(), antes_do_path));
        let prazo = Instant::now() - Duration::from_secs(1);
        let saida = rodar_git(&repo, &["status", "--porcelain", "-z"], prazo);
        std::env::set_var("PATH", antes_do_path);
        assert_eq!(saida, Git::Teto, "o prazo vencido não roda nada");
        assert!(!marcador.exists(), "o filho nem devia ter nascido");
    }

    /// R1: o cwd num repositório e o comando mexendo em outro — a outra
    /// raiz é lida inteira (status e números), e a `raiz` da janela é o
    /// topo onde o arquivo está.
    #[test]
    fn a_command_from_one_repo_touching_another_is_seen_whole() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let um = repo_novo(&tmp.path().join("um"));
        let dois = repo_novo(&tmp.path().join("dois"));
        let f = dois.join("f.txt");
        escreve(&f, "um\n");
        git(&dois, &["add", "."]);
        git(&dois, &["commit", "-q", "-m", "base"]);
        escreve(&f, "UM\n");
        let cmd = format!("sed -i s/um/UM/ {}", f.to_string_lossy());
        comando(tmp.path(), &bash(&um, &cmd, Some(60_000)));
        let janela = &janelas(tmp.path(), S)[0];
        let feita = arquivo(janela, "f.txt").unwrap();
        assert_eq!(
            feita["a"].as_u64().unwrap(),
            1,
            "os números vêm do git da raiz do arquivo"
        );
        assert!(
            mesmo_caminho(janela["raiz"].as_str().unwrap(), &dois),
            "a raiz da janela é o topo da raiz onde o arquivo está"
        );
    }

    /// R2: uma pasta nova não é um arquivo — `--untracked-files=all` lista
    /// os arquivos dela, e a pasta nunca vira entrada de arquivo.
    #[test]
    fn a_new_folder_is_not_recorded_as_a_file() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let nova = repo.join("nova");
        std::fs::create_dir_all(&nova).unwrap();
        escreve(&nova.join("f.txt"), "x\n");
        comando(
            tmp.path(),
            &bash(&repo, "mkdir -p nova && sh escreve.sh", Some(60_000)),
        );
        let janela = &janelas(tmp.path(), S)[0];
        assert!(
            arquivo(janela, "nova/f.txt").is_some(),
            "o arquivo da pasta nova entra"
        );
        assert!(
            !janela["arquivos"]
                .as_array()
                .unwrap()
                .iter()
                .any(|a| mesmo_caminho(a["p"].as_str().unwrap(), &nova)),
            "a pasta não é registrada como arquivo"
        );
    }

    /// R3: caminho entre aspas com espaço, apóstrofo e acento é um token
    /// só — os nomes reais da NAS atravessam; barra invertida também.
    #[test]
    fn a_quoted_path_with_spaces_stays_whole() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let nas = tmp.path().join("01 L'Arte Régia");
        std::fs::create_dir_all(&nas).unwrap();
        escreve(&nas.join("alvo.txt"), "a\n");
        let dois = tmp.path().join("arquivo dois.txt");
        escreve(&dois, "d\n");
        let _ = std::fs::write(tmp.path().join("terceiro um.txt"), "t\n");
        let cmd = format!(
            "cd \"{}\" && sed -i s/a/b/ alvo.txt && sed -i s/a/b/ '{}' && sed -i s/a/b/ {}\\ um.txt",
            nas.to_string_lossy(),
            dois.to_string_lossy(),
            tmp.path().join("terceiro").to_string_lossy(),
        );
        comando(tmp.path(), &bash(&repo, &cmd, Some(60_000)));
        let janela = &janelas(tmp.path(), S)[0];
        assert!(
            arquivo(janela, "alvo.txt").is_some(),
            "a pasta entre aspas duplas com apóstrofo é achada"
        );
        assert!(
            arquivo(janela, "arquivo dois.txt").is_some(),
            "aspas simples guardam o espaço"
        );
        assert!(
            arquivo(janela, "terceiro um.txt").is_some(),
            "a barra invertida guarda o espaço"
        );
    }

    /// R4: o apagado entra com `d` quando a pasta-mãe ainda existe, mudou
    /// na janela E o texto cita o arquivo; sem citação, não entra.
    #[test]
    fn a_deleted_file_enters_as_d_only_when_cited_and_the_folder_moved() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let citado = repo.join("citado.txt");
        let calado = repo.join("calado.txt");
        escreve(&citado, "c\n");
        escreve(&calado, "s\n");
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "base"]);
        let _ = std::fs::remove_file(&citado);
        let _ = std::fs::remove_file(&calado);
        comando(tmp.path(), &bash(&repo, "rm citado.txt", Some(60_000)));
        let janela = &janelas(tmp.path(), S)[0];
        let feita = arquivo(janela, "citado.txt").unwrap();
        assert!(feita["d"].as_bool().unwrap(), "o apagado é marcado");
        assert!(feita["a"].is_null(), "apagado não tem número");
        assert!(feita["r"].is_null());
        let m = feita["m"].as_u64().unwrap();
        assert!(
            janela["de"].as_u64().unwrap() <= m && m <= janela["ate"].as_u64().unwrap(),
            "o m é o da pasta-mãe, na janela"
        );
        assert!(
            arquivo(janela, "calado.txt").is_none(),
            "sem citação no texto, não entra"
        );
    }

    /// R4: o `mv` conserva o mtime — o novo nome entra pelo ctime.
    #[test]
    fn a_renamed_file_enters_by_its_ctime() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let velho = repo.join("velho.txt");
        escreve(&velho, "v\n");
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "base"]);
        pon_mtime(&velho, now_ms().saturating_sub(120_000));
        git(&repo, &["mv", "velho.txt", "novo.txt"]);
        comando(tmp.path(), &bash(&repo, "mv velho.txt novo.txt", Some(60_000)));
        let janela = &janelas(tmp.path(), S)[0];
        assert!(
            arquivo(janela, "novo.txt").is_some(),
            "o novo nome entra pelo ctime"
        );
        assert!(arquivo(janela, "velho.txt").is_none(), "a origem não entra");
    }

    /// S2: fora de aspas, os sinais do shell terminam a palavra — o `cd`
    /// antes de cada um é achado e a pasta dele varrida. Entre aspas duplas,
    /// o apóstrofo fica e o `;` depois da aspa separa de verdade.
    #[test]
    fn a_metacharacter_outside_quotes_ends_the_word() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let fora = tmp.path().join("fora");
        std::fs::create_dir_all(&fora).unwrap();
        let separadores = [";", "|", "&&", "&", "<", ">", "(", ")", "`"];
        for (i, sep) in separadores.iter().enumerate() {
            let pasta = tmp.path().join(format!("d{i}"));
            std::fs::create_dir_all(&pasta).unwrap();
            escreve(&pasta.join("f.txt"), "um\n");
            escreve(&pasta.join("menos.txt"), "m\n");
            let cmd = format!("cd {}{} sed -i s/a/b/ f.txt", pasta.to_string_lossy(), sep);
            comando(
                tmp.path(),
                &evento(
                    "PostToolUse", S, &format!("t{i}"), &fora, &cmd, Some(60_000), None,
                ),
            );
            let janela = janelas(tmp.path(), S)
                .into_iter()
                .find(|j| j["id"] == format!("t{i}"))
                .unwrap_or_else(|| panic!("{sep}: nenhuma janela"));
            assert!(arquivo(&janela, "f.txt").is_some(), "{sep}: o arquivo do cd entra");
            assert!(
                arquivo(&janela, "menos.txt").is_some(),
                "{sep}: a pasta do cd é varrida"
            );
        }
        let nas = tmp.path().join("01 L'Arte Régia");
        std::fs::create_dir_all(&nas).unwrap();
        escreve(&nas.join("alvo.txt"), "a\n");
        escreve(&nas.join("menos.txt"), "m\n");
        let cmd = format!("cd \"{}\"; sed -i s/a/b/ alvo.txt", nas.to_string_lossy());
        comando(
            tmp.path(),
            &evento("PostToolUse", S, "tnas", &fora, &cmd, Some(60_000), None),
        );
        let janela = janelas(tmp.path(), S)
            .into_iter()
            .find(|j| j["id"] == "tnas")
            .unwrap();
        assert!(
            arquivo(&janela, "alvo.txt").is_some(),
            "o caminho entre aspas é um só, com o apóstrofo"
        );
        assert!(
            arquivo(&janela, "menos.txt").is_some(),
            "o `;` logo após a aspa separa de verdade"
        );
    }

    /// S3: a varredura que estoura o teto marca `corte` e a raiz seguinte é
    /// olhada mesmo assim — e a raiz citada vem antes do cwd.
    #[test]
    fn a_cut_sweep_does_not_skip_the_roots_after_it() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let grande = tmp.path().join("grande");
        std::fs::create_dir_all(&grande).unwrap();
        let velho = now_ms().saturating_sub(120_000);
        for i in 0..20_010 {
            let g = grande.join(format!("f{i:05}"));
            let _ = std::fs::write(&g, "");
            // Fora da janela de propósito: o que se quer aqui é o CORTE da
            // varredura (20 mil entradas), não os arquivos dela — e, sem
            // isto, todas as 20 mil empatam no mesmo milissegundo e o
            // desempate pelo caminho esconde a pasta citada.
            pon_mtime(&g, velho);
        }
        let pequena = tmp.path().join("pequena");
        std::fs::create_dir_all(&pequena).unwrap();
        escreve(&pequena.join("f.txt"), "um\n");
        escreve(&pequena.join("menos.txt"), "m\n");
        let cmd = format!("sed -i s/a/b/ {}", pequena.join("f.txt").to_string_lossy());
        comando(tmp.path(), &bash(&grande, &cmd, Some(60_000)));
        let janela = &janelas(tmp.path(), S)[0];
        assert!(
            janela["corte"].as_bool().unwrap(),
            "a varredura da grande marca o corte"
        );
        assert!(
            arquivo(janela, "f.txt").is_some() && arquivo(janela, "menos.txt").is_some(),
            "a raiz citada foi olhada apesar do cwd enorme"
        );
        assert_eq!(
            janela["arquivos"].as_array().unwrap().len(),
            2,
            "da grande, nada entra: a varredura cortou antes de alistá-las"
        );
    }

    /// S4: o prazo vencido não joga fora o que já foi achado — grava com
    /// `corte`, e o braço inteiro continua terminando em até 6 s.
    #[cfg(unix)]
    #[test]
    fn a_past_deadline_still_records_what_was_found() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let achada = tmp.path().join("achada");
        std::fs::create_dir_all(&achada).unwrap();
        escreve(&achada.join("f.txt"), "x\n");
        escreve(&achada.join("menos.txt"), "m\n");
        let lenta1 = tmp.path().join("lenta1");
        let lenta2 = tmp.path().join("lenta2");
        std::fs::create_dir_all(lenta1.join(".git")).unwrap();
        std::fs::create_dir_all(lenta2.join(".git")).unwrap();
        let bin = tmp.path().join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let falso = bin.join("git");
        let mut script = std::fs::File::create(&falso).unwrap();
        write!(
            script,
            "#!/bin/sh\nif [ \"$6\" = \"rev-parse\" ]; then\n  if [ -d \"$PWD/.git\" ]; then echo \"$PWD\"; exit 0; fi\n  exit 1\nfi\nexec sleep 30\n"
        )
        .unwrap();
        drop(script);
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&falso, std::fs::Permissions::from_mode(0o755)).unwrap();
        let antes_do_path = std::env::var("PATH").unwrap();
        std::env::set_var("PATH", format!("{}:{}", bin.display(), antes_do_path));
        let inicio = Instant::now();
        comando(
            tmp.path(),
            &bash(
                &lenta2,
                &format!(
                    "sh escreve.sh {} {}",
                    achada.to_string_lossy(),
                    lenta1.to_string_lossy()
                ),
                Some(60_000),
            ),
        );
        let demorou = inicio.elapsed();
        std::env::set_var("PATH", antes_do_path);
        assert!(demorou < Duration::from_secs(6), "{demorou:?}");
        let janelas = janelas(tmp.path(), S);
        assert_eq!(janelas.len(), 1);
        let janela = &janelas[0];
        assert!(
            janela["corte"].as_bool().unwrap(),
            "o prazo vencido marca o corte"
        );
        assert!(
            arquivo(janela, "f.txt").is_some() && arquivo(janela, "menos.txt").is_some(),
            "o que a raiz citada achou fica"
        );
    }

    /// S5: um relativo procura da base mais nova (o `cd` do comando) para a
    /// mais velha (o cwd) — o homônimo do cwd não rouba a citação.
    #[test]
    fn a_relative_path_searches_from_the_newest_base() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let casa = tmp.path().join("casa");
        let sub = casa.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        escreve(&casa.join("f.txt"), "do cwd\n");
        escreve(&sub.join("f.txt"), "do cd\n");
        let guarda = std::env::var("HOME").ok();
        std::env::set_var("HOME", &casa);
        comando(tmp.path(), &bash(&casa, "cd sub && sed -i s/a/b/ f.txt", Some(60_000)));
        match guarda {
            Some(h) => std::env::set_var("HOME", h),
            None => std::env::remove_var("HOME"),
        }
        let janela = &janelas(tmp.path(), S)[0];
        assert!(
            arquivo(janela, "sub/f.txt").is_some(),
            "o f.txt do cd é o que o relativo nomeia"
        );
        assert!(
            !janela["arquivos"]
                .as_array()
                .unwrap()
                .iter()
                .any(|a| mesmo_caminho(a["p"].as_str().unwrap(), &casa.join("f.txt"))),
            "o f.txt homônimo do cwd não entra"
        );
    }

    /// S6: o `mv` sem `git mv` deixa o novo nome como `??` com o mtime
    /// velho — entra pelo ctime, em milissegundos, e só porque o texto
    /// cita o nome; sem citação, fica fora.
    #[test]
    fn a_plain_mv_enters_by_the_ctime_when_cited() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let velho = repo.join("a.txt");
        escreve(&velho, "v\n");
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "base"]);
        pon_mtime(&velho, now_ms().saturating_sub(120_000));
        std::fs::rename(&velho, repo.join("b.txt")).unwrap();
        comando(tmp.path(), &bash(&repo, "mv a.txt b.txt", Some(60_000)));
        let janela = &janelas(tmp.path(), S)[0];
        let b = arquivo(janela, "b.txt").unwrap();
        assert!(b["n"].as_bool().unwrap(), "o novo nome é não rastreado");
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let m = std::fs::metadata(repo.join("b.txt")).unwrap();
            let esperado = u64::try_from(m.ctime()).unwrap() * 1_000
                + u64::try_from(m.ctime_nsec()).unwrap() / 1_000_000;
            assert_eq!(
                b["m"].as_u64().unwrap(),
                esperado,
                "o m é o ctime em milissegundos"
            );
        }
        let a = arquivo(janela, "a.txt").unwrap();
        assert!(a["d"].as_bool().unwrap(), "a origem do mv é o apagado do status");
        let repo2 = repo_novo(&tmp.path().join("repo2"));
        let c = repo2.join("c.txt");
        escreve(&c, "c\n");
        git(&repo2, &["add", "."]);
        git(&repo2, &["commit", "-q", "-m", "base"]);
        pon_mtime(&c, now_ms().saturating_sub(120_000));
        std::fs::rename(&c, repo2.join("d.txt")).unwrap();
        comando(tmp.path(), &bash(&repo2, "sh escreve.sh", Some(60_000)));
        assert_eq!(
            janelas(tmp.path(), S).len(),
            1,
            "sem citação no texto, o `??` pelo ctime fica fora"
        );
    }

    /// R7: dois registros de reflog caem na janela (os dois cherry-picks) —
    /// o HEAD antes de todos é @{k}, não @{1}: os DOIS arquivos entram.
    #[test]
    fn several_reflog_records_in_the_window_take_the_whole_range() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        escreve(&repo.join("z.txt"), "z\n");
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "base"]);
        let principal = git(&repo, &["rev-parse", "--abbrev-ref", "HEAD"]);
        git_velho(&repo, &["checkout", "-q", "-b", "lado"]);
        escreve(&repo.join("a.txt"), "a\n");
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "um"]);
        escreve(&repo.join("b.txt"), "b\n");
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "dois"]);
        git_velho(&repo, &["checkout", "-q", principal.as_str()]);
        let um_sha = git(&repo, &["rev-parse", "lado~1"]);
        let dois_sha = git(&repo, &["rev-parse", "lado"]);
        git(&repo, &["cherry-pick", um_sha.as_str(), dois_sha.as_str()]);
        comando(
            tmp.path(),
            &bash(&repo, "git cherry-pick um dois", Some(60_000)),
        );
        let janela = &janelas(tmp.path(), S)[0];
        let a = arquivo(janela, "a.txt").unwrap();
        assert!(a["c"].as_bool().unwrap(), "os números são do commit");
        assert_eq!(a["a"].as_u64().unwrap(), 1);
        assert_eq!(
            arquivo(janela, "b.txt").unwrap()["a"].as_u64().unwrap(),
            1,
            "o primeiro pick também entra: @{{k}}, não @{{1}}"
        );
    }

    /// H6/AX4: um arquivo que uma versão futura escreveu fica intocado; um
    /// corrompido recomeça.
    #[test]
    fn a_newer_format_is_untouched_and_a_corrupted_one_restarts() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("pasta");
        std::fs::create_dir_all(&pasta).unwrap();
        escreve(&pasta.join("alvo.txt"), "x\n");
        let futuro = format!(
            "{{\"v\":2,\"sessoes\":{{\"{S}\":{{\"janelas\":[{{\"novo\":1}}]}}}}}}"
        );
        std::fs::write(tmp.path().join(MUDANCAS), &futuro).unwrap();
        comando(tmp.path(), &bash(&pasta, "sed -i s/a/b/ alvo.txt", Some(60_000)));
        let bytes = std::fs::read(tmp.path().join(MUDANCAS)).unwrap();
        assert_eq!(String::from_utf8(bytes).unwrap(), futuro);
        std::fs::write(tmp.path().join(MUDANCAS), "{\"v\":1,\"sessa").unwrap();
        comando(tmp.path(), &bash(&pasta, "sed -i s/a/b/ alvo.txt", Some(60_000)));
        let raiz: Value =
            serde_json::from_slice(&std::fs::read(tmp.path().join(MUDANCAS)).unwrap()).unwrap();
        assert_eq!(raiz["v"], 1);
        assert_eq!(raiz["sessoes"][S]["janelas"].as_array().unwrap().len(), 1);
    }

    /// 129ª janela e 65ª sessão: as mais velhas saem.
    #[test]
    fn the_129th_window_and_the_65th_session_drop_the_oldest() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path();
        for i in 0..MAX_WINDOWS + 1 {
            grava(
                dados,
                S,
                json!({ "id": format!("t{i}"), "pasta": "/p", "de": i as u64, "ate": i as u64, "dur": 1 }),
            );
        }
        let raiz: Value =
            serde_json::from_slice(&std::fs::read(dados.join(MUDANCAS)).unwrap()).unwrap();
        let janelas = raiz["sessoes"][S]["janelas"].as_array().unwrap();
        assert_eq!(janelas.len(), MAX_WINDOWS);
        assert!(janelas.iter().all(|j| j["id"] != "t0"), "a mais velha saiu");
        assert!(janelas.iter().any(|j| j["id"] == format!("t{}", MAX_WINDOWS)));
        for i in 0..MAX_SESSIONS + 1 {
            grava(
                dados,
                &format!("sessao-{i:030}"),
                json!({ "id": "u", "pasta": "/p", "de": i as u64, "ate": 1000 + i as u64, "dur": 1 }),
            );
        }
        let raiz: Value =
            serde_json::from_slice(&std::fs::read(dados.join(MUDANCAS)).unwrap()).unwrap();
        let sessoes = raiz["sessoes"].as_object().unwrap();
        assert_eq!(sessoes.len(), MAX_SESSIONS);
        assert!(sessoes.get(&format!("sessao-{:030}", 0)).is_none());
        assert!(sessoes
            .get(&format!("sessao-{:030}", MAX_SESSIONS))
            .is_some());
    }

    /// O arquivo nunca passa de 256 KB: as janelas mais antigas saem.
    #[test]
    fn the_file_never_passes_its_byte_ceiling() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path();
        let caminho_longo = format!("/p/{}", "a".repeat(MAX_TEXTO - 4));
        for i in 0..40 {
            let arquivos: Vec<Value> = (0..MAX_ARQUIVOS)
                .map(|j| json!({ "p": format!("{caminho_longo}-{i}-{j}"), "m": i, "a": 1, "r": 1 }))
                .collect();
            grava(
                dados,
                S,
                json!({ "id": format!("t{i}"), "pasta": "/p", "de": i as u64,
                    "ate": i as u64 + 1, "dur": 1, "arquivos": arquivos }),
            );
        }
        let bytes = std::fs::read(dados.join(MUDANCAS)).unwrap();
        assert!(bytes.len() <= MAX_BYTES, "{} bytes", bytes.len());
        let raiz: Value = serde_json::from_slice(&bytes).unwrap();
        let janelas = raiz["sessoes"][S]["janelas"].as_array().unwrap();
        assert_eq!(janelas.last().unwrap()["id"], format!("t{}", 39));
    }

    /// H2: a edição grava `p` e `m` — e nada mais: nem conteúdo de arquivo,
    /// nem texto da ferramenta. NotebookEdit pelo `notebook_path`; o evento
    /// de sub-agente também grava. A resposta do gancho é None.
    #[test]
    fn an_edit_records_its_path_and_mtime_and_nothing_more() {
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("pasta");
        std::fs::create_dir_all(&pasta).unwrap();
        let f = pasta.join("f.txt");
        escreve(&f, "CONTEUDO-EDITADO-3k\n");
        let m = now_ms();
        pon_mtime(&f, m);
        let e = json!({
            "hook_event_name": "PostToolUse", "session_id": S,
            "tool_use_id": "toolu_01E", "tool_name": "Edit",
            "cwd": pasta.to_string_lossy(),
            "tool_input": { "file_path": f.to_string_lossy(),
                "old_string": "VELHO-SECRETO-9d", "new_string": "CONTEUDO-EDITADO-3k" },
        });
        assert_eq!(crate::painel::hook(tmp.path(), &e), None);
        let raiz: Value = serde_json::from_slice(&std::fs::read(tmp.path().join(MUDANCAS)).unwrap())
            .unwrap();
        let edicoes = raiz["sessoes"][S]["edicoes"].as_array().unwrap();
        assert_eq!(edicoes.len(), 1);
        assert_eq!(edicoes[0]["p"].as_str().unwrap(), f.to_str().unwrap());
        assert_eq!(edicoes[0]["m"].as_u64().unwrap(), m);
        let texto = String::from_utf8(std::fs::read(tmp.path().join(MUDANCAS)).unwrap()).unwrap();
        assert!(!texto.contains("CONTEUDO-EDITADO-3k"), "{texto}");
        assert!(!texto.contains("VELHO-SECRETO-9d"), "{texto}");
        assert!(raiz["sessoes"][S].get("janelas").is_none());
        // NotebookEdit pelo notebook_path, de um sub-agente.
        let nb = pasta.join("caderno.ipynb");
        escreve(&nb, "{}\n");
        pon_mtime(&nb, m + 1);
        edicao(
            tmp.path(),
            &json!({
                "hook_event_name": "PostToolUse", "session_id": S,
                "tool_name": "NotebookEdit", "cwd": pasta.to_string_lossy(),
                "agent_id": "a108bbe1ba96e7fd8",
                "tool_input": { "notebook_path": nb.to_string_lossy() },
            }),
        );
        let raiz: Value = serde_json::from_slice(&std::fs::read(tmp.path().join(MUDANCAS)).unwrap())
            .unwrap();
        let edicoes = raiz["sessoes"][S]["edicoes"].as_array().unwrap();
        assert_eq!(edicoes.len(), 2);
        assert_eq!(edicoes[1]["p"].as_str().unwrap(), nb.to_str().unwrap());
        assert_eq!(edicoes[1]["m"].as_u64().unwrap(), m + 1);
    }

    /// H2: uma sessão que só tem edições é viva — a gravação da janela de
    /// OUTRA sessão não a apaga (antes, o retain a via sem janelas e a
    /// tirava).
    #[test]
    fn a_session_of_edits_alone_survives_another_s_window() {
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("pasta");
        std::fs::create_dir_all(&pasta).unwrap();
        let f = pasta.join("f.txt");
        escreve(&f, "x\n");
        edicao(
            tmp.path(),
            &json!({
                "hook_event_name": "PostToolUse", "session_id": S,
                "tool_name": "Write", "cwd": pasta.to_string_lossy(),
                "tool_input": { "file_path": f.to_string_lossy() },
            }),
        );
        let outra = "sessao-000000000000000000000000000001";
        grava(
            tmp.path(),
            outra,
            json!({ "id": "t1", "pasta": "/p", "de": 1, "ate": now_ms() + 10_000, "dur": 1 }),
        );
        let raiz: Value = serde_json::from_slice(&std::fs::read(tmp.path().join(MUDANCAS)).unwrap())
            .unwrap();
        assert_eq!(
            raiz["sessoes"][S]["edicoes"].as_array().unwrap().len(),
            1,
            "a sessão de edições só ficou"
        );
        assert_eq!(
            raiz["sessoes"][outra]["janelas"].as_array().unwrap().len(),
            1
        );
    }

    /// A 129ª edição: a mais velha sai, a mais nova fica primeiro.
    #[test]
    fn the_129th_edit_drops_the_oldest() {
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("pasta");
        std::fs::create_dir_all(&pasta).unwrap();
        let f = pasta.join("f.txt");
        escreve(&f, "x\n");
        let e = json!({
            "hook_event_name": "PostToolUse", "session_id": S,
            "tool_name": "Edit", "cwd": pasta.to_string_lossy(),
            "tool_input": { "file_path": f.to_string_lossy() },
        });
        for m in 1..=129u64 {
            pon_mtime(&f, m);
            edicao(tmp.path(), &e);
        }
        let raiz: Value = serde_json::from_slice(&std::fs::read(tmp.path().join(MUDANCAS)).unwrap())
            .unwrap();
        let edicoes = raiz["sessoes"][S]["edicoes"].as_array().unwrap();
        assert_eq!(edicoes.len(), MAX_EDICOES);
        assert_eq!(edicoes[0]["m"].as_u64().unwrap(), 129, "a mais nova primeiro");
        assert!(
            edicoes.iter().all(|x| x["m"].as_u64().unwrap() != 1),
            "a mais velha (m=1) saiu"
        );
    }

    /// Dez ganchos misturados ao mesmo tempo: as 5 janelas do Bash e as 5
    /// edições ficam — nenhum braço apaga o que o outro gravou.
    #[test]
    fn ten_mixed_hooks_at_once_keep_every_window_and_edit() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let dados = Arc::new(tmp.path().to_path_buf());
        let barreira = Arc::new(Barrier::new(10));
        let mut fios = Vec::new();
        for i in 0..10u32 {
            let dados = dados.clone();
            let repo = repo.clone();
            let barreira = barreira.clone();
            fios.push(std::thread::spawn(move || {
                let n = i / 2;
                if i % 2 == 0 {
                    escreve(&repo.join(format!("f{n}.txt")), "x\n");
                    let e = evento(
                        "PostToolUse", S, &format!("toolu_{n:02}"), &repo, "sh escreve.sh",
                        Some(60_000), None,
                    );
                    barreira.wait();
                    comando(&dados, &e);
                } else {
                    let f = repo.join(format!("e{n}.txt"));
                    escreve(&f, "x\n");
                    let e = json!({
                        "hook_event_name": "PostToolUse", "session_id": S,
                        "tool_name": "Edit", "cwd": repo.to_string_lossy(),
                        "tool_input": { "file_path": f.to_string_lossy() },
                    });
                    barreira.wait();
                    edicao(&dados, &e);
                }
            }));
        }
        for fio in fios {
            fio.join().unwrap();
        }
        let raiz: Value = serde_json::from_slice(&std::fs::read(dados.join(MUDANCAS)).unwrap())
            .unwrap();
        let janelas = raiz["sessoes"][S]["janelas"].as_array().unwrap();
        let edicoes = raiz["sessoes"][S]["edicoes"].as_array().unwrap();
        assert_eq!(janelas.len(), 5);
        assert_eq!(edicoes.len(), 5);
        let mut ids: Vec<String> = janelas
            .iter()
            .map(|j| j["id"].as_str().unwrap().to_string())
            .collect();
        ids.sort();
        assert_eq!(
            ids,
            (0..5).map(|n| format!("toolu_{n:02}")).collect::<Vec<_>>()
        );
        let mut ps: Vec<String> = edicoes
            .iter()
            .map(|x| x["p"].as_str().unwrap().to_string())
            .collect();
        ps.sort();
        assert_eq!(
            ps,
            (0..5)
                .map(|n| repo.join(format!("e{n}.txt")).to_string_lossy().into_owned())
                .collect::<Vec<_>>()
        );
    }

    /// Caminho relativo, inexistente ou pasta: o braço da edição não grava
    /// nada — e sem `tool_input`, também não.
    #[test]
    fn a_relative_missing_or_folder_path_records_no_edit() {
        let tmp = tempfile::tempdir().unwrap();
        let pasta = tmp.path().join("pasta");
        std::fs::create_dir_all(&pasta).unwrap();
        let e = |caminho: &str| {
            json!({
                "hook_event_name": "PostToolUse", "session_id": S,
                "tool_name": "Edit", "cwd": pasta.to_string_lossy(),
                "tool_input": { "file_path": caminho },
            })
        };
        for caminho in [
            "f.txt".to_string(),
            pasta.join("nada.txt").to_string_lossy().into_owned(),
            pasta.to_string_lossy().into_owned(),
        ] {
            assert_eq!(crate::painel::hook(tmp.path(), &e(&caminho)), None, "{caminho}");
            assert!(!tmp.path().join(MUDANCAS).exists(), "{caminho}");
        }
        assert_eq!(
            crate::painel::hook(
                tmp.path(),
                &json!({
                    "hook_event_name": "PostToolUse", "session_id": S, "tool_name": "Edit",
                })
            ),
            None
        );
        assert!(!tmp.path().join(MUDANCAS).exists());
    }

    /// O teto de 256 KB vale para as edições também: sai primeiro a edição
    /// mais velha — as janelas ficam inteiras; sem edições, é que as
    /// janelas saem.
    #[test]
    fn the_byte_ceiling_sheds_the_oldest_edit_before_the_windows() {
        let tmp = tempfile::tempdir().unwrap();
        let dados = tmp.path();
        let velha = format!("/p/{}", "v".repeat(MAX_TEXTO - 4));
        let raiz_com = |arquivos: &[Value]| {
            json!({ "v": 1, "sessoes": { S: {
                "edicoes": [ { "p": velha, "m": 1 } ],
                "janelas": [ { "id": "w", "pasta": "/p", "de": 1, "ate": 2,
                    "dur": 1, "arquivos": arquivos } ],
            } } })
        };
        // A janela cresce arquivo a arquivo (~520 bytes cada) até o total
        // passar o teto por menos do que o tamanho da edição velha: tirar
        // só ela basta.
        let mut arquivos: Vec<Value> = Vec::new();
        let mut n = 0usize;
        loop {
            arquivos.push(json!({ "p": format!("/p/{}-{}", "a".repeat(500), n), "m": n }));
            let bytes = serde_json::to_vec(&raiz_com(&arquivos)).unwrap();
            if bytes.len() > MAX_BYTES {
                break;
            }
            n += 1;
        }
        std::fs::write(
            dados.join(MUDANCAS),
            serde_json::to_vec(&raiz_com(&arquivos)).unwrap(),
        )
        .unwrap();
        let novo = tmp.path().join("novo.txt");
        escreve(&novo, "n\n");
        edicao(
            dados,
            &json!({
                "hook_event_name": "PostToolUse", "session_id": S,
                "tool_name": "Edit", "cwd": tmp.path().to_string_lossy(),
                "tool_input": { "file_path": novo.to_string_lossy() },
            }),
        );
        let bytes = std::fs::read(dados.join(MUDANCAS)).unwrap();
        assert!(bytes.len() <= MAX_BYTES, "{} bytes", bytes.len());
        let raiz: Value = serde_json::from_slice(&bytes).unwrap();
        let edicoes = raiz["sessoes"][S]["edicoes"].as_array().unwrap();
        assert_eq!(edicoes.len(), 1, "a velha saiu, a nova ficou");
        assert_ne!(edicoes[0]["m"].as_u64().unwrap(), 1);
        let janelas = raiz["sessoes"][S]["janelas"].as_array().unwrap();
        assert_eq!(janelas.len(), 1);
        assert_eq!(
            janelas[0]["arquivos"].as_array().unwrap().len(),
            n + 1,
            "a janela fica inteira: a edição sai antes"
        );
    }

    /// V4: o custo dos dois ganchos num repositório pequeno — a mediana de
    /// 20 chamadas de cada, com aquecimento. A suíte captura o stdout, então
    /// os números vão a um arquivo do TMPDIR; o teste não trava teto: mede.
    #[test]
    fn measures_the_edit_hook_and_a_reading_bash_hook() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let f = repo.join("f.txt");
        escreve(&f, "um\ndois\n");
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-q", "-m", "base"]);
        // O comando que só lê não grava nada: o que se mede é o custo do
        // gancho inteiro, git de fundo incluído.
        pon_mtime(&f, now_ms().saturating_sub(120_000));
        let de_edicao = json!({
            "hook_event_name": "PostToolUse", "session_id": S,
            "tool_name": "Edit", "cwd": repo.to_string_lossy(),
            "tool_input": { "file_path": f.to_string_lossy() },
        });
        let de_bash = bash(&repo, "cat f.txt", Some(5));
        let mede = |evento: &Value, quantas: usize| {
            let mut tempos: Vec<Duration> = Vec::new();
            for _ in 0..quantas {
                let inicio = Instant::now();
                crate::painel::hook(tmp.path(), evento);
                tempos.push(inicio.elapsed());
            }
            tempos.sort();
            tempos[quantas / 2].as_secs_f64() * 1_000.0
        };
        let _ = mede(&de_edicao, 3);
        let _ = mede(&de_bash, 3);
        let edicao_ms = mede(&de_edicao, 20);
        let bash_ms = mede(&de_bash, 20);
        let _ = std::fs::write(
            std::env::temp_dir().join("medida-ganchos-048-6.txt"),
            format!("gancho_edit_ms={edicao_ms:.1}\ngancho_bash_leitura_ms={bash_ms:.1}\n"),
        );
    }

    /// M1: um submódulo sujo é mais uma raiz de git — os arquivos DELE
    /// entram pela lista do git dele, com os números do git dele; a pasta
    /// do submódulo nunca vira uma linha (a tela abriria um editor de
    /// pasta).
    #[test]
    fn a_dirty_submodule_is_read_as_one_more_git_root() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let filho = repo_novo(&tmp.path().join("filho"));
        let f = filho.join("f.txt");
        escreve(&f, "um\n");
        git(&filho, &["add", "."]);
        git(&filho, &["commit", "-q", "-m", "base"]);
        let pai = repo_novo(&tmp.path().join("pai"));
        let origem = filho.to_string_lossy().replace('\\', "/");
        git_velho(
            &pai,
            &[
                "-c",
                "protocol.file.allow=always",
                "submodule",
                "add",
                &origem,
                "sub",
            ],
        );
        git(&pai, &["commit", "-q", "-m", "sub"]);
        // O submódulo fica sujo DEPOIS do add: o status do pai diz ` m sub`.
        // A cópia do submódulo é pai/sub — mexer no repo de origem não suja
        // nada.
        escreve(&pai.join("sub/f.txt"), "UM\n");
        comando(tmp.path(), &bash(&pai, "sh escreve.sh", Some(60_000)));
        let janela = &janelas(tmp.path(), S)[0];
        let feita = arquivo(janela, "sub/f.txt").unwrap();
        assert_eq!(
            feita["a"].as_u64().unwrap(),
            1,
            "os números vêm do git do submódulo"
        );
        assert_eq!(feita["r"].as_u64().unwrap(), 1);
        assert!(
            !janela["arquivos"]
                .as_array()
                .unwrap()
                .iter()
                .any(|a| mesmo_caminho(a["p"].as_str().unwrap(), &pai.join("sub"))),
            "a pasta do submódulo não é uma linha"
        );
    }

    /// M1: no máximo 3 submódulos sujos viram raiz — o quarto fica de fora.
    #[test]
    fn at_most_three_dirty_submodules_are_read() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let mut filhos: Vec<PathBuf> = Vec::new();
        for i in 0..4 {
            let filho = repo_novo(&tmp.path().join(format!("filho{i}")));
            escreve(&filho.join("f.txt"), "um\n");
            git(&filho, &["add", "."]);
            git(&filho, &["commit", "-q", "-m", "base"]);
            filhos.push(filho);
        }
        let pai = repo_novo(&tmp.path().join("pai"));
        for (i, filho) in filhos.iter().enumerate() {
            let origem = filho.to_string_lossy().replace('\\', "/");
            git_velho(
                &pai,
                &[
                    "-c",
                    "protocol.file.allow=always",
                    "submodule",
                    "add",
                    &origem,
                    &format!("sub{i}"),
                ],
            );
        }
        git(&pai, &["commit", "-q", "-m", "subs"]);
        // A sujeira é na CÓPIA do submódulo (pai/sub{i}), não na origem.
        for i in 0..4 {
            escreve(&pai.join(format!("sub{i}/f.txt")), &format!("UM{i}\n"));
        }
        comando(tmp.path(), &bash(&pai, "sh escreve.sh", Some(60_000)));
        let janela = &janelas(tmp.path(), S)[0];
        for i in 0..3 {
            assert!(
                arquivo(janela, &format!("sub{i}/f.txt")).is_some(),
                "sub{i} entra"
            );
        }
        assert!(
            arquivo(janela, "sub3/f.txt").is_none(),
            "o quarto fica fora do teto"
        );
        assert_eq!(janela["arquivos"].as_array().unwrap().len(), 3);
    }

    /// L2: o apagado por pasta relativa — `rm -rf build` leva a pasta e o
    /// ascendente vivo dá o m; `rm build/a.txt` entra pelo relativo; do
    /// outro cwd é o `cd` do comando que dá a base; e `rebuild` não cita
    /// `build` — palavra inteira.
    #[test]
    fn a_deleted_folder_by_relative_path_is_recorded() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let de_fora = tmp.path().join("fora");
        std::fs::create_dir_all(&de_fora).unwrap();
        let posta = |repo: &Path, n: u32| {
            std::fs::create_dir_all(repo.join("build")).unwrap();
            std::fs::create_dir_all(repo.join("rebuild")).unwrap();
            escreve(&repo.join("build/a.txt"), &format!("a{n}\n"));
            escreve(&repo.join("rebuild/r.txt"), &format!("r{n}\n"));
            git(repo, &["add", "."]);
            let mensagem = format!("pastas{n}");
            git(repo, &["commit", "-q", "-m", mensagem.as_str()]);
        };
        // 1) `rm -rf build`: a pasta do arquivo sumiu — o m é do repo vivo.
        posta(&repo, 1);
        std::fs::remove_dir_all(repo.join("build")).unwrap();
        comando(tmp.path(), &bash(&repo, "rm -rf build", Some(60_000)));
        let janela = &janelas(tmp.path(), S)[0];
        let feita = arquivo(janela, "build/a.txt").unwrap();
        assert!(feita["d"].as_bool().unwrap(), "o apagado da pasta entra");
        assert!(arquivo(janela, "rebuild/r.txt").is_none());
        // 2) `rm build/a.txt`, o arquivo sozinho, relativo ao cwd.
        posta(&repo, 2);
        std::fs::remove_file(repo.join("build/a.txt")).unwrap();
        comando(tmp.path(), &bash(&repo, "rm build/a.txt", Some(60_000)));
        let janelas_todas = janelas(tmp.path(), S);
        let ultima = janelas_todas.last().unwrap();
        assert!(
            arquivo(ultima, "build/a.txt").unwrap()["d"]
                .as_bool()
                .unwrap(),
            "o apagado do arquivo relativo entra"
        );
        // 3) De fora, com o `cd` do comando como base do relativo.
        posta(&repo, 3);
        std::fs::remove_dir_all(repo.join("build")).unwrap();
        let cmd = format!("cd {} && rm -rf build", repo.to_string_lossy());
        comando(
            tmp.path(),
            &evento("PostToolUse", S, "toolu_L2CD", &de_fora, &cmd, Some(60_000), None),
        );
        let janela = janelas(tmp.path(), S)
            .into_iter()
            .find(|j| j["id"] == "toolu_L2CD")
            .unwrap();
        assert!(
            arquivo(&janela, "build/a.txt").unwrap()["d"].as_bool().unwrap(),
            "o relativo à base do cd cita o apagado"
        );
        // 4) Palavra inteira: `rebuild` não cita `build`.
        let bases_do_repo = [repo.clone()];
        let bases_duas = [de_fora.clone(), repo.clone()];
        let so_fora = [de_fora.clone()];
        let alvo = repo.join("build/a.txt");
        assert!(cita("rm -rf build", &bases_do_repo, &alvo));
        assert!(cita("rm build/a.txt", &bases_do_repo, &alvo));
        assert!(cita("rm -rf build/", &bases_do_repo, &alvo));
        assert!(cita("rm -rf build", &bases_duas, &alvo));
        assert!(!cita("rm -rf rebuild", &bases_do_repo, &alvo));
        assert!(!cita("sed -i s/a/b/ rebuild", &bases_do_repo, &alvo));
        assert!(!cita("rm -rf build", &so_fora, &alvo));
    }

    /// M3: o registro dos filhos vivos — o vigia mata o git que segue
    /// correndo ANTES de o processo sair, e o registro fica vazio.
    #[cfg(unix)]
    #[test]
    fn the_watchdog_kills_the_live_git_child_before_leaving() {
        let _gua = AMBIENTE.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = tempfile::tempdir().unwrap();
        let repo = repo_novo(&tmp.path().join("repo"));
        let bin = tmp.path().join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let falso = bin.join("git");
        let mut script = std::fs::File::create(&falso).unwrap();
        write!(script, "#!/bin/sh\ntrap '' TERM\nexec sleep 30\n").unwrap();
        drop(script);
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&falso, std::fs::Permissions::from_mode(0o755)).unwrap();
        let antes_do_path = std::env::var("PATH").unwrap();
        std::env::set_var("PATH", format!("{}:{}", bin.display(), antes_do_path));
        let dentro = repo.clone();
        let fio = std::thread::spawn(move || {
            rodar_git(
                &dentro,
                &["status", "--porcelain", "-z"],
                Instant::now() + Duration::from_secs(15),
            )
        });
        std::thread::sleep(Duration::from_millis(300));
        assert!(
            FILHOS.iter().any(|slot| slot.load(Ordering::SeqCst) != 0),
            "o filho vivo está no registro do vigia"
        );
        let inicio = Instant::now();
        mata_filhos();
        let saida = fio.join().unwrap();
        let demorou = inicio.elapsed();
        std::env::set_var("PATH", antes_do_path);
        assert!(
            demorou < Duration::from_secs(2),
            "matar o filho não espera nada: {demorou:?}"
        );
        assert_eq!(
            saida,
            Git::Falhou,
            "o filho morto por sinal não é sucesso nem teto"
        );
        assert!(
            FILHOS.iter().all(|slot| slot.load(Ordering::SeqCst) == 0),
            "nenhum filho fica no registro"
        );
    }

    /// Etapa 7 (W3): a normalização é pura e corre AQUI, com textos do
    /// Windows — `\\?\`, barra invertida, letra da unidade em caixa
    /// diferente, UNC — e do macOS (`/private/var`); o texto do Linux não é
    /// Windows e fica de pé, com `\` dentro de nome incluído.
    #[test]
    fn windows_path_texts_normalize_to_one_form() {
        assert_eq!(normaliza("\\\\?\\C:\\Users\\x\\y"), "C:/Users/x/y");
        assert_eq!(normaliza("c:/users/x/y"), "C:/users/x/y");
        assert_eq!(
            normaliza("C:\\Users\\x\\y"),
            normaliza("c:/Users/x/y"),
            "a barra e a caixa da unidade não separam"
        );
        assert_eq!(normaliza("\\\\?\\UNC\\srv\\share\\a"), "//srv/share/a");
        // A UNC tem DUAS barras no começo do texto: uma só não é Windows e
        // o texto fica como está.
        assert_eq!(normaliza("\\srv\\share\\a"), "\\srv\\share\\a");
        assert_eq!(normaliza("\\\\srv\\share\\a"), "//srv/share/a");
        assert_eq!(normaliza("\\\\?\\C:\\"), "C:/");
        // Barra solta no fim sai; a raiz da unidade fica.
        assert_eq!(normaliza("C:\\repo\\"), "C:/repo");
        // O texto do Linux (mesmo com `\` no nome) não é Windows: fica como
        // está.
        assert_eq!(
            normaliza("/home/pessoa/C:\\estranho"),
            "/home/pessoa/C:\\estranho"
        );
        assert_eq!(normaliza("/tmp/r/a.txt"), "/tmp/r/a.txt");
        // macOS: o getcwd responde /var/... e o canonicalize /private/var/…
        // — a mesma pasta, uma grafia só.
        assert_eq!(normaliza("/private/var/folders/x"), "/var/folders/x");
        assert_eq!(normaliza("/private/var"), "/var");
        assert_eq!(normaliza("/private/tmp"), "/tmp");
        assert_eq!(
            normaliza("/private/var/folders/x"),
            normaliza("/var/folders/x")
        );
        // Barra solta no fim sai no POSIX também (nunca na raiz).
        assert_eq!(normaliza("/tmp/r/"), "/tmp/r");
        assert_eq!(normaliza("/"), "/");
    }

    /// Etapa 7 (W3): o nome curto x longo se resolve pelo sistema de
    /// arquivos QUANDO a pasta existe — aqui no Linux o atalho (symlink) é
    /// o análogo do 8.3 do TEMP do Windows; o que não existe cai no texto
    /// normalizado puro; e sem disco nenhuma volta ao sistema decide.
    #[test]
    fn the_short_and_long_names_meet_only_when_the_folder_exists() {
        let tmp = tempfile::tempdir().unwrap();
        let real = tmp.path().join("real");
        std::fs::create_dir_all(&real).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let atalho = tmp.path().join("atalho");
            symlink(&real, &atalho).unwrap();
            assert_eq!(
                solidifica_com(&atalho, true),
                solidifica_com(&real, true),
                "o atalho e o nome real são a mesma pasta no disco"
            );
            assert_ne!(
                normaliza_path(&atalho),
                normaliza_path(&real),
                "sem disco, as grafias ficam como são"
            );
        }
        // O que não existe: o canonicalize falha e cai no texto normalizado.
        let nada = tmp.path().join("nada");
        assert_eq!(solidifica_com(&nada, true), normaliza_path(&nada));
        // Sem disco: só o texto.
        assert_eq!(solidifica_com(&real, false), normaliza_path(&real));
    }

    /// Etapa 7 (W1): no Windows a barra invertida do texto do comando
    /// SEPARA o caminho — `sed -i s/a/b/ C:\Users\x\f.txt` chega ao token
    /// inteiro, como o resolver e o `cita` precisam; no Unix ela escapa, e
    /// o que sempre fez continua fazendo.
    #[test]
    fn the_windows_backslash_carries_the_whole_path_in_the_command_text() {
        assert_eq!(
            tokens_com("sed -i s/a/b/ C:\\Users\\x\\f.txt", true),
            vec!["sed", "-i", "s/a/b/", "C:\\Users\\x\\f.txt"]
        );
        assert_eq!(
            tokens_com("cd \"C:\\arquivos com espaço\" && rm -rf build", true),
            vec!["cd", "C:\\arquivos com espaço", "rm", "-rf", "build"]
        );
        // O escape segue no Unix — fora e dentro das aspas; o comando e as
        // bandeiras seguem no texto.
        assert_eq!(
            tokens_com("echo um\\ dois", false),
            vec!["echo", "um dois"]
        );
        assert_eq!(
            tokens_com("sed -i 's/a\\ b/c/' arquivo", false),
            vec!["sed", "-i", "s/a\\ b/c/", "arquivo"]
        );
    }

    /// 7c: no Windows o shell é o Git Bash e a barra ESCAPA diante de um
    /// caractere especial — `\ ` guarda o espaço na palavra (e solta a
    /// barra), `\` diante de letra do caminho fica (`C:\a\b` inteiro), a
    /// UNC de duas barras fica, e dentro de aspas duplas a barra só escapa
    /// a aspa de fechamento (`"C:\pasta\"` NÃO fecha aí), `$` e crase.
    /// Puro texto, provado aqui no Linux.
    #[test]
    fn the_git_bash_backslash_escapes_only_the_specials_on_windows() {
        // `\ ` escapa: a barra sai, o espaço fica na palavra.
        assert_eq!(
            tokens_com("sed -i s/a/b/ C:\\Temp\\terceiro\\ um.txt", true),
            vec!["sed", "-i", "s/a/b/", "C:\\Temp\\terceiro um.txt"]
        );
        // `\` diante de letra comum é letra do caminho: fica.
        assert_eq!(tokens_com("cat C:\\a\\b", true), vec!["cat", "C:\\a\\b"]);
        // UNC: `\` diante de `\` não escapa — as duas ficam.
        assert_eq!(
            tokens_com("cat \\\\srv\\share\\a.txt", true),
            vec!["cat", "\\\\srv\\share\\a.txt"]
        );
        // Dentro de aspas duplas a barra só tem poder diante da aspa de
        // fechamento: `"C:\pasta\"` não fecha aí — a aspa vira letra da
        // palavra (a barra se gasta no escape, como no bash de verdade) e o
        // resto da linha segue na MESMA palavra.
        assert_eq!(
            tokens_com("cd \"C:\\pasta\\\" resto", true),
            vec!["cd", "C:\\pasta\" resto"]
        );
        // `\` diante de `$` escapa a expansão (e a barra se gasta, como no
        // bash); diante de letra, a barra fica.
        assert_eq!(
            tokens_com("cat \"C:\\caixa\\$tmp\\x\"", true),
            vec!["cat", "C:\\caixa$tmp\\x"]
        );
    }

    /// 7c: os 100 ns desde 1601 do ChangeTime do NTFS viram os milissegundos
    /// desde 1970 — um ms cheio, o resto de tick por baixo; zero (o FAT que
    /// não tem a data) e qualquer negativo (antes da época) não têm
    /// milissegundo aqui. Puro, provado aqui no Linux.
    #[test]
    fn the_windows_change_time_becomes_milliseconds_since_1970() {
        // 2001-09-09T01:46:40Z: 1e12 ms desde 1970, nos ticks do NTFS.
        assert_eq!(
            tempo_de_windows(126_444_736_000_000_000),
            Some(1_000_000_000_000)
        );
        // O resto de tick (menos de um ms) fica por baixo.
        assert_eq!(
            tempo_de_windows(126_444_736_000_000_009),
            Some(1_000_000_000_000)
        );
        // Um ms antes de 1970: antes da época, sem milissegundo.
        assert_eq!(tempo_de_windows(116_444_736_000_000_000 - 10_000), None);
        assert_eq!(tempo_de_windows(0), None, "o FAT não tem ChangeTime");
        assert_eq!(tempo_de_windows(-1), None);
    }

    /// 7c: a unidade montada do Git Bash só vira no Windows, e só quando o
    /// texto é `/letra/resto` — `/tmp` não é unidade, `/cat/x` não é uma
    /// letra, `/c` de uma palavra só é caminho do Unix também, e `~/x` não
    /// é daqui; no Linux e no macOS nada vira, nunca. Puro, provado no
    /// Linux.
    #[test]
    fn the_git_bash_mounted_drive_is_the_windows_path_only_there() {
        assert_eq!(do_git_bash("/c/Users/x", true), "C:/Users/x");
        assert_eq!(do_git_bash("/d/música/a.txt", true), "D:/música/a.txt");
        assert_eq!(do_git_bash("/C/maiúscula", true), "C:/maiúscula");
        assert_eq!(do_git_bash("/tmp/a", true), "/tmp/a", "não é unidade");
        assert_eq!(do_git_bash("/cat/x", true), "/cat/x", "não é uma letra");
        assert_eq!(do_git_bash("/c", true), "/c", "sem a barra do resto, fica");
        assert_eq!(do_git_bash("~/x", true), "~/x", "o til não é daqui");
        assert_eq!(do_git_bash("relativo/a.txt", true), "relativo/a.txt");
        // No Linux e no macOS: nada vira, nem o que viria lá.
        assert_eq!(do_git_bash("/c/Users/x", false), "/c/Users/x");
        assert_eq!(do_git_bash("/d/m", false), "/d/m");
    }
}
