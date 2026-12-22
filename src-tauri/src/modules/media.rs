//! Media projects on disk: `<root>/<client>/<slug>/edicao.json`.
//!
//! The root is per machine and never compiled in. The webview only ever names
//! a project by its relative path, so every check on where that lands is here.

use std::ffi::OsString;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use serde::Serialize;
use serde_json::Value;

use crate::modules::fs::file::write_atomic;
use crate::modules::fs::to_canon;

const ROOT_ENV: &str = "MICAH_RAIZ_MIDIA";
const CONFIG_DIR: &str = "app.orvoton.micah";
const CONFIG_FILE: &str = "media.json";
const DOC_FILE: &str = "edicao.json";
const REVISION: &str = "revisao";
const MAX_COMPONENT: usize = 100;
const MAX_DOC_BYTES: u64 = 10 * 1024 * 1024;
const MAX_SUFFIX: u32 = 999;

/// Serializes check-then-write between windows, which share this process.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum MediaError {
    /// No root set on this machine.
    NotConfigured,
    InvalidConfig {
        detail: String,
    },
    /// The root's parent is missing: an unmounted share, most of the time.
    Unavailable {
        root: String,
    },
    InvalidPath {
        detail: String,
    },
    NotFound,
    /// The document exists and cannot be trusted. It is never overwritten.
    Corrupt {
        detail: String,
    },
    StaleRevision {
        current: u64,
    },
    Io {
        detail: String,
    },
}

impl From<std::io::Error> for MediaError {
    fn from(e: std::io::Error) -> Self {
        Self::Io {
            detail: e.to_string(),
        }
    }
}

#[derive(Debug, PartialEq, Serialize)]
pub struct MediaProject {
    /// `<client>/<slug>`, the identity the frontend keeps.
    pub path: String,
    pub absolute: String,
    pub edicao: Value,
}

fn invalid_path(detail: impl Into<String>) -> MediaError {
    MediaError::InvalidPath {
        detail: detail.into(),
    }
}

fn invalid_config(detail: impl Into<String>) -> MediaError {
    MediaError::InvalidConfig {
        detail: detail.into(),
    }
}

fn corrupt(detail: impl Into<String>) -> MediaError {
    MediaError::Corrupt {
        detail: detail.into(),
    }
}

fn strip_bom(text: &str) -> &str {
    text.strip_prefix('\u{feff}').unwrap_or(text)
}

fn resolve_root(env: Option<OsString>, config: Option<&Path>) -> Result<PathBuf, MediaError> {
    let root = match env.filter(|v| !v.is_empty()) {
        Some(value) => PathBuf::from(value),
        None => root_from_config(config.ok_or(MediaError::NotConfigured)?)?,
    };
    if !root.is_absolute() || root.parent().is_none() {
        return Err(invalid_config(format!(
            "not an absolute folder: {}",
            root.display()
        )));
    }
    Ok(root)
}

fn root_from_config(config: &Path) -> Result<PathBuf, MediaError> {
    let text = match std::fs::read_to_string(config) {
        Ok(text) => text,
        Err(e) if e.kind() == ErrorKind::NotFound => return Err(MediaError::NotConfigured),
        Err(e) => return Err(invalid_config(e.to_string())),
    };
    let json: Value =
        serde_json::from_str(strip_bom(&text)).map_err(|e| invalid_config(e.to_string()))?;
    match json.get("raiz_midia") {
        None | Some(Value::Null) => Err(MediaError::NotConfigured),
        Some(Value::String(s)) if s.trim().is_empty() => Err(MediaError::NotConfigured),
        Some(Value::String(s)) => Ok(PathBuf::from(s.trim())),
        Some(_) => Err(invalid_config("raiz_midia is not a string")),
    }
}

fn machine_root() -> Result<PathBuf, MediaError> {
    let config = dirs::config_dir().map(|d| d.join(CONFIG_DIR).join(CONFIG_FILE));
    resolve_root(std::env::var_os(ROOT_ENV), config.as_deref())
}

/// Creating the chain above the root would, with the share unmounted, quietly
/// write to the local disk under the mount point.
fn check_available(root: &Path) -> Result<(), MediaError> {
    if root.parent().is_some_and(Path::is_dir) {
        return Ok(());
    }
    Err(MediaError::Unavailable {
        root: to_canon(root),
    })
}

fn is_windows_reserved(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).to_ascii_lowercase();
    if matches!(stem.as_str(), "con" | "prn" | "aux" | "nul") {
        return true;
    }
    let numbered = stem
        .strip_prefix("com")
        .or_else(|| stem.strip_prefix("lpt"));
    numbered.is_some_and(|n| n.len() == 1 && n.as_bytes()[0].is_ascii_digit())
}

/// ASCII only: the same folder is opened from Linux and Windows, where accents
/// may come back in another normalization and stop matching.
fn check_component(name: &str) -> Result<(), MediaError> {
    let allowed = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.');
    if name.is_empty() {
        return Err(invalid_path("empty folder name"));
    }
    if name.len() > MAX_COMPONENT {
        return Err(invalid_path("folder name too long"));
    }
    if !name.chars().all(allowed) || name.starts_with('.') || name.ends_with('.') {
        return Err(invalid_path(format!("folder name not allowed: {name}")));
    }
    if is_windows_reserved(name) {
        return Err(invalid_path(format!("reserved folder name: {name}")));
    }
    Ok(())
}

fn split_path(path: &str) -> Result<(&str, &str), MediaError> {
    let (client, slug) = path
        .split_once('/')
        .ok_or_else(|| invalid_path("expected <client>/<slug>"))?;
    check_component(client)?;
    check_component(slug)?;
    Ok((client, slug))
}

fn create_dir_if_missing(dir: &Path) -> Result<(), MediaError> {
    match std::fs::create_dir(dir) {
        Err(e) if e.kind() != ErrorKind::AlreadyExists => Err(e.into()),
        _ => Ok(()),
    }
}

/// Follows links before comparing, so one pointing out of the root is refused.
fn inside_root(root: &Path, target: &Path) -> Result<PathBuf, MediaError> {
    let canonical = |p: &Path| {
        std::fs::canonicalize(p).map_err(|e| match e.kind() {
            ErrorKind::NotFound => MediaError::NotFound,
            _ => e.into(),
        })
    };
    let target = canonical(target)?;
    if !target.starts_with(canonical(root)?) {
        return Err(invalid_path("outside the media folder"));
    }
    Ok(target)
}

fn read_doc(dir: &Path, root: &Path) -> Result<Value, MediaError> {
    let file = inside_root(root, &dir.join(DOC_FILE))?;
    let mut bytes = Vec::new();
    std::fs::File::open(file)?
        .take(MAX_DOC_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_DOC_BYTES {
        return Err(corrupt("document too large"));
    }
    let text = std::str::from_utf8(&bytes).map_err(|e| corrupt(e.to_string()))?;
    let doc: Value = serde_json::from_str(strip_bom(text)).map_err(|e| corrupt(e.to_string()))?;
    revision_of(&doc)?;
    Ok(doc)
}

fn revision_of(doc: &Value) -> Result<u64, MediaError> {
    doc.get(REVISION)
        .and_then(Value::as_u64)
        .filter(|r| *r > 0)
        .ok_or_else(|| corrupt("no valid revision"))
}

fn write_doc(dir: &Path, mut doc: Value, revision: u64) -> Result<Value, MediaError> {
    let fields = doc
        .as_object_mut()
        .ok_or_else(|| corrupt("document is not an object"))?;
    fields.insert(REVISION.into(), revision.into());
    let mut text = serde_json::to_string_pretty(&doc).map_err(|e| corrupt(e.to_string()))?;
    text.push('\n');
    if text.len() as u64 > MAX_DOC_BYTES {
        return Err(corrupt("document too large"));
    }
    write_atomic(&dir.join(DOC_FILE), text.as_bytes())?;
    Ok(doc)
}

fn create_project(root: &Path, path: &str, edicao: Value) -> Result<MediaProject, MediaError> {
    let (client, slug) = split_path(path)?;
    if !edicao.is_object() {
        return Err(corrupt("document is not an object"));
    }
    check_available(root)?;
    create_dir_if_missing(root)?;
    let client_dir = root.join(client);
    create_dir_if_missing(&client_dir)?;
    let client_dir = inside_root(root, &client_dir)?;

    for n in 1..=MAX_SUFFIX {
        let name = match n {
            1 => slug.to_string(),
            _ => format!("{slug}-{n}"),
        };
        check_component(&name)?;
        let dir = client_dir.join(&name);
        match std::fs::create_dir(&dir) {
            Ok(()) => {}
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
        let edicao = write_doc(&dir, edicao, 1).inspect_err(|_| {
            // Only removes it while empty, so nothing but our own folder goes.
            let _ = std::fs::remove_dir(&dir);
        })?;
        return Ok(MediaProject {
            path: format!("{client}/{name}"),
            absolute: to_canon(&dir),
            edicao,
        });
    }
    Err(invalid_path("too many projects with this name"))
}

fn project_dir(root: &Path, path: &str) -> Result<PathBuf, MediaError> {
    let (client, slug) = split_path(path)?;
    check_available(root)?;
    inside_root(root, &root.join(client).join(slug))
}

fn load_project(root: &Path, path: &str) -> Result<MediaProject, MediaError> {
    let dir = project_dir(root, path)?;
    Ok(MediaProject {
        path: path.to_string(),
        absolute: to_canon(&dir),
        edicao: read_doc(&dir, root)?,
    })
}

/// `edicao` carries the revision it was read at; a newer one on disk wins.
fn save_project(root: &Path, path: &str, edicao: Value) -> Result<MediaProject, MediaError> {
    let dir = project_dir(root, path)?;
    let expected = revision_of(&edicao)?;
    let _guard = WRITE_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
    let current = revision_of(&read_doc(&dir, root)?)?;
    if current != expected {
        return Err(MediaError::StaleRevision { current });
    }
    let next = current
        .checked_add(1)
        .ok_or_else(|| corrupt("no valid revision"))?;
    Ok(MediaProject {
        path: path.to_string(),
        absolute: to_canon(&dir),
        edicao: write_doc(&dir, edicao, next)?,
    })
}

/// A share that stopped answering can hold a syscall for seconds; that wait
/// belongs to the blocking pool, never to the main thread.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, MediaError> + Send + 'static,
) -> Result<T, MediaError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .unwrap_or_else(|e| {
            Err(MediaError::Io {
                detail: e.to_string(),
            })
        })
}

#[tauri::command]
pub async fn media_root() -> Result<String, MediaError> {
    blocking(|| {
        let root = machine_root()?;
        check_available(&root)?;
        Ok(to_canon(&root))
    })
    .await
}

#[tauri::command]
pub async fn media_project_create(path: String, edicao: Value) -> Result<MediaProject, MediaError> {
    blocking(move || create_project(&machine_root()?, &path, edicao)).await
}

#[tauri::command]
pub async fn media_project_load(path: String) -> Result<MediaProject, MediaError> {
    blocking(move || load_project(&machine_root()?, &path)).await
}

#[tauri::command]
pub async fn media_project_save(path: String, edicao: Value) -> Result<MediaProject, MediaError> {
    blocking(move || save_project(&machine_root()?, &path, edicao)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::TempDir;

    /// `MICAH_MEDIA_TEST_DIR` points the same suite at a network share.
    fn base() -> TempDir {
        match std::env::var_os("MICAH_MEDIA_TEST_DIR") {
            Some(dir) => TempDir::new_in(dir).unwrap(),
            None => TempDir::new().unwrap(),
        }
    }

    fn doc(nome: &str) -> Value {
        json!({ "formato": 1, "revisao": 1, "tipo": "video", "nome": nome,
                "orientacao": "16:9", "rota": "nuvem-kling" })
    }

    fn entries(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    fn is_invalid_path<T>(r: Result<T, MediaError>) -> bool {
        matches!(r, Err(MediaError::InvalidPath { .. }))
    }

    fn is_corrupt<T>(r: Result<T, MediaError>) -> bool {
        matches!(r, Err(MediaError::Corrupt { .. }))
    }

    #[test]
    fn creates_the_project_and_reads_it_back() {
        let base = base();
        let root = base.path().join("midia");
        let made = create_project(&root, "sem-cliente/natal", doc("Natal em família")).unwrap();
        assert_eq!(made.path, "sem-cliente/natal");
        assert_eq!(made.edicao["nome"], "Natal em família");
        assert_eq!(load_project(&root, &made.path).unwrap(), made);
        assert_eq!(entries(&root.join("sem-cliente/natal")), [DOC_FILE]);
    }

    #[test]
    fn a_missing_parent_is_unavailable_and_creates_nothing() {
        let base = base();
        let root = base.path().join("unmounted/midia");
        let gone = MediaError::Unavailable {
            root: to_canon(&root),
        };
        assert_eq!(create_project(&root, "a/b", doc("x")).unwrap_err(), gone);
        assert_eq!(load_project(&root, "a/b").unwrap_err(), gone);
        assert_eq!(save_project(&root, "a/b", doc("x")).unwrap_err(), gone);
        assert!(entries(base.path()).is_empty());
    }

    #[test]
    fn refuses_paths_that_are_not_client_and_slug() {
        let base = base();
        let root = base.path().join("midia");
        let long = format!("a/{}", "b".repeat(200));
        for bad in [
            "",
            "a",
            "a/",
            "/b",
            "a/b/c",
            "../b",
            "a/..",
            "a/.",
            "/etc/passwd",
            "C:/x",
            "C:\\x",
            "a\\b",
            "a/b\\..\\c",
            "a/.oculto",
            "a/b.",
            "a/b ",
            "a/família",
            "a/b\0c",
            "a/b\nc",
            "con/b",
            "a/NUL",
            "a/aux.txt",
            "a/Com1",
            "a/lpt9.json",
            &long,
        ] {
            assert!(
                is_invalid_path(create_project(&root, bad, doc("x"))),
                "{bad:?}"
            );
            assert!(is_invalid_path(load_project(&root, bad)), "{bad:?}");
            assert!(
                is_invalid_path(save_project(&root, bad, doc("x"))),
                "{bad:?}"
            );
        }
        assert!(!root.exists());
        assert!(create_project(&root, "console/com10", doc("x")).is_ok());
    }

    #[test]
    fn a_repeated_name_gets_the_next_suffix() {
        let base = base();
        let root = base.path().join("midia");
        let paths: Vec<String> = (0..3)
            .map(|_| create_project(&root, "c/filme", doc("Filme")).unwrap().path)
            .collect();
        assert_eq!(paths, ["c/filme", "c/filme-2", "c/filme-3"]);
        let longest = format!("c/{}", "a".repeat(MAX_COMPONENT));
        create_project(&root, &longest, doc("x")).unwrap();
        assert!(is_invalid_path(create_project(&root, &longest, doc("x"))));
    }

    #[test]
    fn simultaneous_creations_never_share_a_folder() {
        let base = base();
        let root = base.path().join("midia");
        let mut paths: Vec<String> = std::thread::scope(|s| {
            let handles: Vec<_> = (0..8)
                .map(|_| s.spawn(|| create_project(&root, "c/filme", doc("x")).unwrap().path))
                .collect();
            handles.into_iter().map(|h| h.join().unwrap()).collect()
        });
        paths.sort();
        paths.dedup();
        assert_eq!(paths.len(), 8);
    }

    #[test]
    fn twenty_saves_in_a_row_read_back_identical_and_leave_no_temporary() {
        let base = base();
        let root = base.path().join("midia");
        let mut project = create_project(&root, "c/filme", doc("v0")).unwrap();
        for n in 1..=20u64 {
            let mut next = project.edicao.clone();
            next["nome"] = format!("versão {n}").into();
            next["linhaDoTempo"] = json!([{ "id": n, "futuro": true }]);
            project = save_project(&root, "c/filme", next).unwrap();
            assert_eq!(project.edicao[REVISION], n + 1);
            assert_eq!(load_project(&root, "c/filme").unwrap(), project);
        }
        assert_eq!(entries(&root.join("c/filme")), [DOC_FILE]);
    }

    #[test]
    fn a_stale_revision_is_refused_and_the_disk_keeps_the_newer_one() {
        let base = base();
        let root = base.path().join("midia");
        let opened = create_project(&root, "c/filme", doc("x")).unwrap().edicao;
        let mut winner = opened.clone();
        winner["nome"] = "primeira janela".into();
        save_project(&root, "c/filme", winner).unwrap();
        assert_eq!(
            save_project(&root, "c/filme", opened).unwrap_err(),
            MediaError::StaleRevision { current: 2 }
        );
        let kept = load_project(&root, "c/filme").unwrap().edicao;
        assert_eq!(kept["nome"], "primeira janela");
    }

    #[test]
    fn of_many_simultaneous_saves_exactly_one_wins() {
        let base = base();
        let root = base.path().join("midia");
        let opened = create_project(&root, "c/filme", doc("x")).unwrap().edicao;
        let wins = std::thread::scope(|s| {
            let handles: Vec<_> = (0..8)
                .map(|_| s.spawn(|| save_project(&root, "c/filme", opened.clone()).is_ok()))
                .collect();
            handles
                .into_iter()
                .map(|h| h.join().unwrap())
                .filter(|won| *won)
                .count()
        });
        assert_eq!(wins, 1);
    }

    #[test]
    fn an_unreadable_document_is_an_error_and_is_never_overwritten() {
        let base = base();
        let root = base.path().join("midia");
        create_project(&root, "c/filme", doc("x")).unwrap();
        let file = root.join("c/filme").join(DOC_FILE);
        for bad in [
            &b""[..],
            b"{\"revisao\": 1",
            b"[]",
            b"{}",
            b"{\"revisao\": 0}",
            b"{\"revisao\": \"1\"}",
            b"\xff\xfe{}",
        ] {
            std::fs::write(&file, bad).unwrap();
            assert!(is_corrupt(load_project(&root, "c/filme")), "{bad:?}");
            assert!(
                is_corrupt(save_project(&root, "c/filme", doc("x"))),
                "{bad:?}"
            );
            assert_eq!(std::fs::read(&file).unwrap(), bad);
        }
        std::fs::remove_file(&file).unwrap();
        assert_eq!(
            load_project(&root, "c/filme").unwrap_err(),
            MediaError::NotFound
        );
        assert_eq!(
            save_project(&root, "c/filme", doc("x")).unwrap_err(),
            MediaError::NotFound
        );
        assert!(!file.exists());
    }

    #[test]
    fn refuses_documents_that_are_not_objects_or_are_too_large() {
        let base = base();
        let root = base.path().join("midia");
        assert!(is_corrupt(create_project(&root, "c/a", json!([1]))));
        assert!(!root.exists());
        let huge = json!({ "nome": "x".repeat(MAX_DOC_BYTES as usize) });
        assert!(is_corrupt(create_project(&root, "c/a", huge)));
        assert!(entries(&root.join("c")).is_empty());
    }

    #[test]
    fn accepts_a_document_saved_with_a_byte_order_mark() {
        let base = base();
        let root = base.path().join("midia");
        create_project(&root, "c/filme", doc("x")).unwrap();
        let text = format!("\u{feff}{}", doc("Edição"));
        std::fs::write(root.join("c/filme").join(DOC_FILE), text).unwrap();
        assert_eq!(
            load_project(&root, "c/filme").unwrap().edicao,
            doc("Edição")
        );
    }

    #[cfg(unix)]
    #[test]
    fn links_out_of_the_root_are_refused() {
        use std::os::unix::fs::symlink;
        // Local disk on purpose: a share may not support links at all.
        let base = TempDir::new().unwrap();
        let root = base.path().join("midia");
        let outside = base.path().join("fora");
        create_project(&outside, "c/filme", doc("segredo")).unwrap();
        create_project(&root, "c/filme", doc("x")).unwrap();
        symlink(outside.join("c"), root.join("cliente")).unwrap();
        symlink(outside.join("c/filme"), root.join("c/ligado")).unwrap();
        std::fs::remove_file(root.join("c/filme").join(DOC_FILE)).unwrap();
        symlink(
            outside.join("c/filme").join(DOC_FILE),
            root.join("c/filme").join(DOC_FILE),
        )
        .unwrap();
        for path in ["cliente/filme", "c/ligado", "c/filme"] {
            assert!(is_invalid_path(load_project(&root, path)), "{path}");
            assert!(
                is_invalid_path(save_project(&root, path, doc("x"))),
                "{path}"
            );
        }
        assert!(is_invalid_path(create_project(
            &root,
            "cliente/novo",
            doc("x")
        )));
        assert_eq!(entries(&outside.join("c")), ["filme"]);
        let kept = load_project(&outside, "c/filme").unwrap().edicao;
        assert_eq!(kept["nome"], "segredo");
    }

    #[test]
    fn the_root_comes_from_the_variable_then_from_the_file() {
        let base = TempDir::new().unwrap();
        let config = base.path().join(CONFIG_FILE);
        let from_env = base.path().join("env");
        let from_file = base.path().join("mídia");
        let resolve = |env: Option<&Path>| resolve_root(env.map(Into::into), Some(&config));

        assert_eq!(resolve(None).unwrap_err(), MediaError::NotConfigured);
        assert_eq!(
            resolve_root(None, None).unwrap_err(),
            MediaError::NotConfigured
        );
        let text = json!({ "raiz_midia": from_file }).to_string();
        std::fs::write(&config, format!("\u{feff}{text}")).unwrap();
        assert_eq!(resolve(None).unwrap(), from_file);
        assert_eq!(resolve(Some(&from_env)).unwrap(), from_env);
        assert_eq!(resolve(Some(Path::new(""))).unwrap(), from_file);
    }

    #[test]
    fn a_broken_root_setting_is_reported_not_guessed() {
        let base = TempDir::new().unwrap();
        let config = base.path().join(CONFIG_FILE);
        for (text, configured) in [
            ("{}", false),
            (r#"{"raiz_midia": null}"#, false),
            (r#"{"raiz_midia": "  "}"#, false),
            (r#"{"raiz_midia": 3}"#, true),
            (r#"{"raiz_midia": "relativa/midia"}"#, true),
            ("{", true),
        ] {
            std::fs::write(&config, text).unwrap();
            let error = resolve_root(None, Some(&config)).unwrap_err();
            let invalid = matches!(error, MediaError::InvalidConfig { .. });
            assert_eq!(invalid, configured, "{text}");
            assert_eq!(error == MediaError::NotConfigured, !configured, "{text}");
        }
    }
}
