use std::path::Path;
use std::time::UNIX_EPOCH;
use std::{fs, io::Write};

use serde::Serialize;
use tauri::Emitter;
use tempfile::NamedTempFile;

use super::encoding::{self, Encoding};
use crate::modules::workspace::{resolve_path, WorkspaceEnv};

const MAX_READ_BYTES: u64 = 10 * 1024 * 1024; // 10 MB
/// Ceiling for explicit "open anyway"; mirrored as FORCE_READ_LIMIT in useDocument.ts.
const FORCE_MAX_READ_BYTES: u64 = 50 * 1024 * 1024;

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ReadResult {
    Text {
        content: String,
        size: u64,
        mtime: u64,
        /// What the bytes were in. Saving re-encodes into this, so opening a
        /// UTF-16 log and fixing a typo does not silently rewrite the file.
        encoding: Encoding,
        encoding_label: &'static str,
    },
    /// Real bytes — a NUL ruled out every text encoding. Never a dead end: the
    /// editor shows a preview when it can and a hex view when it cannot.
    Binary {
        size: u64,
        mtime: u64,
    },
    /// File exceeds MAX_READ_BYTES. UI decides whether to offer "open anyway".
    TooLarge {
        size: u64,
        limit: u64,
    },
    /// The bytes are out of reach — a deny ACL, a reparse point with no bytes
    /// of its own (Windows junctions and app-execution aliases), a directory,
    /// a dangling link. Never an Err: a click in the sidebar must always land
    /// in the editor, so the read hands back everything it COULD learn and the
    /// editor shows that instead of a bare OS error.
    Unreadable {
        size: u64,
        reason: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        link_target: Option<String>,
        is_dir: bool,
        missing: bool,
    },
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "lowercase")]
pub enum StatKind {
    File,
    Dir,
    Symlink,
}

#[derive(Serialize, Debug)]
pub struct FileStat {
    pub size: u64,
    pub mtime: u64,
    pub kind: StatKind,
}

fn mtime_millis(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[tauri::command]
pub async fn fs_read_file(
    path: String,
    workspace: Option<WorkspaceEnv>,
    force: Option<bool>,
) -> Result<ReadResult, String> {
    let workspace = WorkspaceEnv::from_option(workspace);
    // Thin async front, same note as tree.rs/search.rs: the disk part may
    // block for minutes (a FIFO with no writer, a dead mount) and must never
    // hold an async worker.
    tauri::async_runtime::spawn_blocking(move || {
        read_file_sync(&resolve_path(&path, &workspace), force.unwrap_or(false))
    })
    .await
    .map_err(|e| format!("read_file task: {e}"))?
}

/// Everything still knowable about a path whose bytes we cannot get. The link
/// target is the useful half on Windows: the junctions in the profile and the
/// `WindowsApps` aliases are reparse points, so the name the user clicked has
/// no content of its own but does point somewhere.
fn unreadable(p: &Path, e: &std::io::Error) -> ReadResult {
    let link_meta = std::fs::symlink_metadata(p).ok();
    let is_link = link_meta
        .as_ref()
        .is_some_and(|m| m.file_type().is_symlink());
    ReadResult::Unreadable {
        size: link_meta.as_ref().map(|m| m.len()).unwrap_or(0),
        reason: e.to_string(),
        link_target: if is_link {
            std::fs::read_link(p)
                .ok()
                .map(|t| super::to_canon(t.as_path()))
        } else {
            None
        },
        is_dir: std::fs::metadata(p)
            .map(|m| m.is_dir())
            .unwrap_or_else(|_| link_meta.as_ref().is_some_and(|m| m.is_dir())),
        missing: link_meta.is_none() && e.kind() == std::io::ErrorKind::NotFound,
    }
}

/// One hop through a link whose own read failed. `None` means there was no
/// link, or the target is no better than the name that pointed at it — in both
/// cases the caller falls back to describing the path it was handed.
fn retry_via_link(p: &Path, force: bool, follow_link: bool) -> Option<ReadResult> {
    if !follow_link {
        return None;
    }
    let raw = std::fs::read_link(p).ok()?;
    let target = if raw.is_absolute() {
        raw
    } else {
        p.parent()?.join(raw)
    };
    match read_file_following(&target, force, false) {
        Ok(ReadResult::Unreadable { .. }) | Err(_) => None,
        Ok(res) => Some(res),
    }
}

fn read_file_sync(p: &Path, force: bool) -> Result<ReadResult, String> {
    read_file_following(p, force, true)
}

/// `follow_link` is the one-hop budget for a link whose own read fails: reading
/// the target is what turns `venv/bin/python` from "access denied" into the
/// file the human actually meant. One hop only — a link chain must not become a
/// loop the editor spins on.
fn read_file_following(p: &Path, force: bool, follow_link: bool) -> Result<ReadResult, String> {
    let meta = match std::fs::metadata(p) {
        Ok(m) => m,
        Err(e) => {
            log::debug!("fs_read_file stat({}) failed: {e}", p.display());
            return Ok(retry_via_link(p, force, follow_link).unwrap_or_else(|| unreadable(p, &e)));
        }
    };

    // Reading a directory as a file is an "Access is denied" on Windows and an
    // EISDIR on unix. Neither is worth showing: say it is a folder.
    if meta.is_dir() {
        return Ok(ReadResult::Unreadable {
            size: 0,
            reason: "this is a folder, not a file".into(),
            link_target: std::fs::read_link(p)
                .ok()
                .map(|t| super::to_canon(t.as_path())),
            is_dir: true,
            missing: false,
        });
    }

    let size = meta.len();
    let limit = if force {
        FORCE_MAX_READ_BYTES
    } else {
        MAX_READ_BYTES
    };
    if size > limit {
        return Ok(ReadResult::TooLarge { size, limit });
    }

    let bytes = match std::fs::read(p) {
        Ok(b) => b,
        Err(e) => {
            log::debug!("fs_read_file read({}) failed: {e}", p.display());
            return Ok(retry_via_link(p, force, follow_link).unwrap_or_else(|| unreadable(p, &e)));
        }
    };

    // Every encoding the editor speaks gets a turn before a file is called
    // binary: a UTF-16 PowerShell transcript and a Windows-1252 .csv are text,
    // and refusing to open them is the editor's failure, not the file's.
    match encoding::decode(&bytes) {
        Some(d) => Ok(ReadResult::Text {
            content: d.text,
            size,
            mtime: mtime_millis(&meta),
            encoding: d.encoding,
            encoding_label: d.encoding.label(),
        }),
        None => Ok(ReadResult::Binary {
            size,
            mtime: mtime_millis(&meta),
        }),
    }
}

#[derive(Serialize, Clone)]
struct FileWrittenEvent {
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<String>,
}

/// Atomic write via O_EXCL tempfile in the target's parent, then rename.
/// The random suffix is what blocks pre-staged symlink attacks.
pub(crate) fn write_atomic(target: &Path, content: &[u8]) -> std::io::Result<()> {
    let parent = target.parent().ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "path has no parent")
    })?;
    let mut tmp = NamedTempFile::new_in(parent)?;
    tmp.as_file_mut().write_all(content)?;
    tmp.as_file_mut().sync_all()?;
    tmp.persist(target).map_err(|e| e.error)?;
    Ok(())
}

/// Returns the new mtime so the editor can track disk state for conflict
/// detection without a follow-up stat.
#[tauri::command]
pub async fn fs_write_file(
    path: String,
    content: String,
    workspace: Option<WorkspaceEnv>,
    source: Option<String>,
    encoding: Option<Encoding>,
    app: tauri::AppHandle,
) -> Result<u64, String> {
    let workspace = WorkspaceEnv::from_option(workspace);
    let target = resolve_path(&path, &workspace);
    let original_permissions = fs::metadata(&target).ok().map(|m| m.permissions());
    // Saving a file the editor decoded from UTF-16 or Windows-1252 writes it
    // back the same way. Absent (a new file, a caller that never read) is UTF-8.
    let bytes = encoding::encode(&content, encoding.unwrap_or(Encoding::Utf8));
    write_atomic(&target, &bytes).map_err(|e| {
        log::warn!("fs_write_file({}) failed: {e}", target.display());
        e.to_string()
    })?;

    if let Some(perms) = original_permissions {
        let _ = fs::set_permissions(&target, perms);
    }
    let mtime = fs::metadata(&target)
        .map(|m| mtime_millis(&m))
        .unwrap_or(0);
    let _ = app.emit(
        "fs:file-written",
        FileWrittenEvent {
            path: path.clone(),
            source,
        },
    );

    Ok(mtime)
}

/// A window of raw bytes, base64'd, for the hex view. Paged on purpose: a
/// 300 MB firmware image is browsable one screen at a time instead of being
/// declared unsupported.
#[derive(Serialize)]
pub struct ByteWindow {
    /// base64 of the bytes actually read (may be shorter than `len` at EOF).
    pub base64: String,
    pub offset: u64,
    pub total: u64,
}

/// Ceiling per call, so a bad offset cannot ask for the whole file at once.
const MAX_BYTE_WINDOW: u64 = 1024 * 1024;

#[tauri::command]
pub async fn fs_read_bytes(
    path: String,
    offset: u64,
    len: u64,
    workspace: Option<WorkspaceEnv>,
) -> Result<ByteWindow, String> {
    use base64::Engine as _;
    use std::io::{Read, Seek, SeekFrom};

    let workspace = WorkspaceEnv::from_option(workspace);
    let p = resolve_path(&path, &workspace);
    let mut f = std::fs::File::open(&p).map_err(|e| e.to_string())?;
    let total = f.metadata().map_err(|e| e.to_string())?.len();
    let offset = offset.min(total);
    f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    let want = len.min(MAX_BYTE_WINDOW).min(total - offset) as usize;
    let mut buf = vec![0u8; want];
    let mut read = 0usize;
    while read < want {
        match f.read(&mut buf[read..]) {
            Ok(0) => break,
            Ok(n) => read += n,
            Err(e) => return Err(e.to_string()),
        }
    }
    buf.truncate(read);
    Ok(ByteWindow {
        base64: base64::engine::general_purpose::STANDARD.encode(&buf),
        offset,
        total,
    })
}

#[tauri::command]
pub async fn fs_canonicalize(
    path: String,
    workspace: Option<WorkspaceEnv>,
) -> Result<String, String> {
    let workspace = WorkspaceEnv::from_option(workspace);
    let p = resolve_path(&path, &workspace);
    let canon = std::fs::canonicalize(&p).map_err(|e| e.to_string())?;
    Ok(super::to_canon(&canon))
}

#[tauri::command]
pub async fn fs_stat(path: String, workspace: Option<WorkspaceEnv>) -> Result<FileStat, String> {
    let workspace = WorkspaceEnv::from_option(workspace);
    // Thin async front, same note as tree.rs/search.rs: `fs_stat` on a dead
    // mount (CIFS hard) may never answer and must never hold an async worker
    // — the boot's folder watcher probes it once every few seconds.
    tauri::async_runtime::spawn_blocking(move || {
        stat_blocking(&resolve_path(&path, &workspace))
    })
    .await
    .map_err(|e| format!("stat task: {e}"))?
}

/// The disk part of `fs_stat`. Response and error text are the ones the
/// inline version gave; only the thread that pays for them changed.
fn stat_blocking(p: &Path) -> Result<FileStat, String> {
    let meta = std::fs::metadata(p).map_err(|e| e.to_string())?;
    // fs::metadata follows symlinks, so the link check needs symlink_metadata.
    let kind = if std::fs::symlink_metadata(p)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false)
    {
        StatKind::Symlink
    } else if meta.is_dir() {
        StatKind::Dir
    } else {
        StatKind::File
    };
    Ok(FileStat {
        size: meta.len(),
        mtime: mtime_millis(&meta),
        kind,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_file_classifies_utf8_as_text() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("a.txt");
        std::fs::write(&f, b"hello world").unwrap();
        match read_file_sync(&f, false).unwrap() {
            ReadResult::Text {
                content,
                size,
                mtime,
                encoding,
                ..
            } => {
                assert_eq!(encoding, Encoding::Utf8);
                assert_eq!(content, "hello world");
                assert_eq!(size, 11);
                assert!(mtime > 0);
            }
            _ => panic!("expected text"),
        }
    }

    #[test]
    fn read_file_detects_binary_via_null_byte() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("a.bin");
        std::fs::write(&f, b"PNG\0\x89image").unwrap();
        assert!(matches!(
            read_file_sync(&f, false).unwrap(),
            ReadResult::Binary { .. }
        ));
    }

    #[test]
    fn invalid_utf8_without_nul_opens_as_legacy_text() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("legado.csv");
        // "não;ação" in Windows-1252. Not UTF-8, no NUL — a super editor opens
        // it as the text it is instead of calling it unsupported.
        std::fs::write(&f, [0x6e, 0xe3, 0x6f, 0x3b, 0x61, 0xe7, 0xe3, 0x6f]).unwrap();
        match read_file_sync(&f, false).unwrap() {
            ReadResult::Text {
                content, encoding, ..
            } => {
                assert_eq!(content, "não;ação");
                assert_eq!(encoding, Encoding::Windows1252);
            }
            _ => panic!("expected text"),
        }
    }

    #[test]
    fn a_utf16_file_round_trips_through_a_save() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("transcript.txt");
        std::fs::write(&f, encoding::encode("linha um
", Encoding::Utf16Le)).unwrap();
        let enc = match read_file_sync(&f, false).unwrap() {
            ReadResult::Text {
                content, encoding, ..
            } => {
                assert_eq!(content, "linha um
");
                encoding
            }
            _ => panic!("expected text"),
        };
        // The save path must put the bytes back in the same encoding.
        write_atomic(&f, &encoding::encode("linha dois
", enc)).unwrap();
        match read_file_sync(&f, false).unwrap() {
            ReadResult::Text {
                content, encoding, ..
            } => {
                assert_eq!(content, "linha dois
");
                assert_eq!(encoding, Encoding::Utf16Le);
            }
            _ => panic!("expected text"),
        }
    }

    #[test]
    fn force_lifts_the_default_size_limit() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("big.txt");
        std::fs::write(&f, vec![b'a'; (MAX_READ_BYTES + 1) as usize]).unwrap();
        assert!(matches!(
            read_file_sync(&f, false).unwrap(),
            ReadResult::TooLarge { .. }
        ));
        assert!(matches!(
            read_file_sync(&f, true).unwrap(),
            ReadResult::Text { .. }
        ));
    }

    #[test]
    fn a_folder_reads_as_unreadable_not_an_os_error() {
        let dir = tempfile::tempdir().unwrap();
        let sub = dir.path().join("sub");
        std::fs::create_dir(&sub).unwrap();
        match read_file_sync(&sub, false).unwrap() {
            ReadResult::Unreadable { is_dir, reason, .. } => {
                assert!(is_dir);
                assert!(!reason.is_empty());
            }
            _ => panic!("expected unreadable"),
        }
    }

    #[test]
    fn a_missing_path_still_lands_in_the_editor() {
        let dir = tempfile::tempdir().unwrap();
        // Never an Err: the editor pane must always have something to render.
        match read_file_sync(&dir.path().join("ghost.txt"), false).unwrap() {
            ReadResult::Unreadable { missing, .. } => assert!(missing),
            _ => panic!("expected unreadable"),
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_dangling_link_reports_its_target() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let link = dir.path().join("python");
        symlink(dir.path().join("nowhere"), &link).unwrap();
        match read_file_sync(&link, false).unwrap() {
            ReadResult::Unreadable { link_target, .. } => {
                assert!(link_target.unwrap().ends_with("nowhere"));
            }
            _ => panic!("expected unreadable"),
        }
    }

    #[test]
    fn overwrites_existing_target() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("note.txt");
        std::fs::write(&target, b"old").unwrap();
        write_atomic(&target, b"new").unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"new");
    }

    #[cfg(unix)]
    #[test]
    fn does_not_follow_legacy_staging_symlink() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let outside = dir.path().join("outside.txt");
        std::fs::write(&outside, b"untouched").unwrap();

        let target = dir.path().join("note.txt");
        // Pre-stage a symlink at the legacy deterministic staging path.
        let legacy = dir.path().join(".note.txt.micah.tmp");
        symlink(&outside, &legacy).unwrap();

        write_atomic(&target, b"payload").unwrap();

        assert_eq!(std::fs::read(&target).unwrap(), b"payload");
        // The pre-staged symlink target must not have been written through.
        assert_eq!(std::fs::read(&outside).unwrap(), b"untouched");
    }

    /// The proof the commands are thin async fronts: on a runtime with ONE
    /// worker thread, a `fs_read_file` stuck on a FIFO with no writer (the
    /// local stand-in for a dead mount) must not stop another task from
    /// walking. Inline disk work starves the second task and the test dies
    /// on the `recv_timeout` instead of finishing.
    #[cfg(unix)]
    #[test]
    fn a_fifo_without_a_writer_does_not_hold_the_only_runtime_worker() {
        use std::ffi::CString;
        use std::time::Duration;

        let dir = tempfile::tempdir().unwrap();
        let fifo = dir.path().join("presa.fifo");
        // No std mkfifo (unstable): libc's own, like the rest of the crate.
        let nome = CString::new(fifo.to_string_lossy().into_owned()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(nome.as_ptr(), 0o600) }, 0);

        let rt = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        // This test binary has no other tauri runtime user; the shared
        // handle is what makes the single worker the one that matters.
        tauri::async_runtime::set(rt.handle().clone());

        let (tx, rx) = std::sync::mpsc::channel::<()>();
        let caminho = fifo.to_string_lossy().into_owned();
        let motor = std::thread::spawn(move || {
            rt.block_on(async move {
                // Stuck forever on the blocking pool: opening a FIFO with no
                // writer blocks until one shows up. Detached on purpose —
                // the test never waits for it.
                let _presa =
                    tauri::async_runtime::spawn(fs_read_file(caminho, None, None));
                // The other task walks while the read stays stuck.
                let _outra = tauri::async_runtime::spawn(async move {
                    tx.send(()).unwrap();
                });
                for _ in 0..100 {
                    tokio::task::yield_now().await;
                }
            });
            // The stuck read outlives the test; the runtime goes with it.
            std::mem::forget(rt);
        });
        assert!(
            rx.recv_timeout(Duration::from_secs(10)).is_ok(),
            "fs_read_file starved the single worker: the blocked read held it"
        );
        motor.join().unwrap();

        // Same front for fs_stat, with the answer and the error text the
        // inline version gave.
        let arquivo = dir.path().join("regular.txt");
        std::fs::write(&arquivo, b"conteudo").unwrap();
        let stat = tauri::async_runtime::block_on(fs_stat(
            arquivo.to_string_lossy().into_owned(),
            None,
        ))
        .unwrap();
        assert!(matches!(stat.kind, StatKind::File));
        assert_eq!(stat.size, 8);
        assert!(stat.mtime > 0);
        let erro = tauri::async_runtime::block_on(fs_stat(
            dir.path()
                .join("fantasma.txt")
                .to_string_lossy()
                .into_owned(),
            None,
        ))
        .unwrap_err();
        assert!(erro.contains("No such file or directory"));
    }
}
