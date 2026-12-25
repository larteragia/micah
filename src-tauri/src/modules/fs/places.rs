//! The quick-access places of the desktop file manager, for the Files sidebar.
//!
//! Nautilus/Files shows three groups: the user's own folders (XDG user dirs +
//! Trash), the GTK bookmarks, and everything else that is mounted. This module
//! reproduces that list from the same sources the desktop reads, so the sidebar
//! matches what the user already sees in their file manager.
//!
//! **Listing places never touches a remote filesystem.** `/mnt/nas-*` is CIFS
//! behind autofs, and a single `is_dir()` on a share whose NAS is asleep stalls
//! the SMB client for tens of seconds — the same trap `list_drives_blocking`
//! documents in `tree.rs`. Existence is only checked for the XDG user dirs and
//! the trash, which live under `$HOME` by construction; a bookmark or a mount
//! is listed as the desktop wrote it, and the error (if any) surfaces on the
//! click, where the caller already has a toast.
//!
//! Resolving a `smb://` bookmark to its gvfs mount is the one read that can
//! block on a wedged `gvfsd`, so it is NOT part of the snapshot: it is its own
//! command, called on the click.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PlaceKind {
    /// Home and the XDG user dirs.
    User,
    /// The XDG trash folder.
    Trash,
    /// A GTK bookmark that resolves to a local path.
    Bookmark,
    /// A GTK bookmark that is not mounted right now (`smb://…`). No path.
    Remote,
    /// A mounted filesystem, for the "other locations" group.
    Mount,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PlaceEntry {
    /// Stable across refreshes — derived from the URI/path, never from the line
    /// number: adding a bookmark in Files shifts every index below it, and any
    /// state keyed by id would silently migrate to the wrong row.
    pub id: String,
    pub label: String,
    /// The local path to re-root at. `None` only for `Remote`.
    pub path: Option<String>,
    /// The original URI, kept for `Remote` so the UI can name what is missing.
    pub uri: Option<String>,
    pub kind: PlaceKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PlacesSnapshot {
    /// Set when the list could not be built at all. An empty snapshot with no
    /// error means "this system has no places", which is a different fact.
    pub error: Option<String>,
    /// Home, Desktop, Documents, Downloads, Music, Pictures, Videos, Trash.
    pub user: Vec<PlaceEntry>,
    /// GTK bookmarks, minus the ones that duplicate a `user` entry (Files
    /// dedupes the same way: a bookmark on `~/Documents` is not shown twice).
    pub bookmarks: Vec<PlaceEntry>,
    /// Mounted filesystems, for "Other locations".
    pub mounts: Vec<PlaceEntry>,
}

/// The XDG user dirs in the order the desktop sidebar shows them. `Templates`
/// and `Public` exist in `user-dirs.dirs` but are not sidebar entries.
const USER_DIR_KEYS: &[(&str, &str, &str)] = &[
    ("desktop", "XDG_DESKTOP_DIR", "Desktop"),
    ("documents", "XDG_DOCUMENTS_DIR", "Documents"),
    ("downloads", "XDG_DOWNLOAD_DIR", "Downloads"),
    ("music", "XDG_MUSIC_DIR", "Music"),
    ("pictures", "XDG_PICTURES_DIR", "Pictures"),
    ("videos", "XDG_VIDEOS_DIR", "Videos"),
];

/// Pseudo filesystems: kernel bookkeeping, not volumes anyone navigates to.
const PSEUDO_FS: &[&str] = &[
    "bpf",
    "binfmt_misc",
    "cgroup",
    "cgroup2",
    "configfs",
    "debugfs",
    "devpts",
    "devtmpfs",
    "efivarfs",
    "fuse.gvfsd-fuse",
    "fuse.portal",
    "fusectl",
    "hugetlbfs",
    "mqueue",
    "proc",
    "pstore",
    "ramfs",
    "rpc_pipefs",
    "securityfs",
    "selinuxfs",
    "squashfs",
    "sysfs",
    "tmpfs",
    "tracefs",
];

// ---------------------------------------------------------------------------
// Pure parsers. Kept free of IO so they stay unit-testable on any host — the
// Windows CI never has a `user-dirs.dirs` to read.
// ---------------------------------------------------------------------------

/// `%C3%A1` -> `á`. Decodes to bytes and then to UTF-8: a percent-escape is a
/// byte, not a character, so decoding per-char would corrupt every accent (the
/// NAS bookmark is literally `Foto%20e%20V%C3%ADdeos`).
pub fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(hi), Some(lo)) = (hi, lo) {
                out.push((hi * 16 + lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// One `XDG_*_DIR="…"` line. `$HOME` is expanded; the value is shell-escaped by
/// `xdg-user-dirs-update`, so `\"` and `\\` unescape. An empty value means the
/// user disabled that dir — the caller drops it.
fn parse_user_dir_value(raw: &str, home: &str) -> Option<String> {
    let raw = raw.trim();
    let inner = raw
        .strip_prefix('"')
        .and_then(|r| r.strip_suffix('"'))
        .unwrap_or(raw);

    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(next) = chars.next() {
                out.push(next);
            }
        } else {
            out.push(c);
        }
    }

    let expanded = if let Some(rest) = out.strip_prefix("$HOME") {
        format!("{home}{rest}")
    } else {
        out
    };
    let expanded = expanded.trim_end_matches('/').to_string();
    // `XDG_DESKTOP_DIR="$HOME/"` means "the home itself" — xdg-user-dirs uses it
    // for "disabled". Home is already the first entry, so it is not a place.
    if expanded.is_empty() || expanded == home.trim_end_matches('/') {
        return None;
    }
    Some(expanded)
}

/// The whole `user-dirs.dirs`, as `(key, path)`. Unknown keys are kept; the
/// caller picks what the sidebar shows.
pub fn parse_user_dirs(contents: &str, home: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for line in contents.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim();
        if !key.starts_with("XDG_") {
            continue;
        }
        if let Some(path) = parse_user_dir_value(value, home) {
            out.push((key.to_string(), path));
        }
    }
    out
}

/// A `file://` URI to a local path. Returns `None` for any other scheme — the
/// caller keeps those as `Remote` instead of inventing a path for them.
pub fn file_uri_to_path(uri: &str) -> Option<String> {
    let rest = uri.strip_prefix("file://")?;
    // `file:///mnt/x` (empty authority) and `file://localhost/mnt/x` both mean
    // the local path; anything else is another host and has no local path.
    let path = if let Some(stripped) = rest.strip_prefix("localhost/") {
        format!("/{stripped}")
    } else if rest.starts_with('/') {
        rest.to_string()
    } else {
        return None;
    };
    let decoded = percent_decode(&path);
    let trimmed = decoded.trim_end_matches('/');
    Some(if trimmed.is_empty() {
        "/".to_string()
    } else {
        trimmed.to_string()
    })
}

/// `~/.config/gtk-3.0/bookmarks`: one `<uri>[ <label>]` per line. The label is
/// free text with spaces (`NAS-DSM · Documentos`), so the split is on the FIRST
/// space only.
pub fn parse_bookmarks(contents: &str) -> Vec<(String, Option<String>)> {
    let mut out = Vec::new();
    for line in contents.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        match line.split_once(' ') {
            Some((uri, label)) => {
                let label = label.trim();
                out.push((
                    uri.to_string(),
                    if label.is_empty() {
                        None
                    } else {
                        Some(label.to_string())
                    },
                ));
            }
            None => out.push((line.to_string(), None)),
        }
    }
    out
}

/// `/proc/mounts` escapes space, tab, newline and backslash as octal.
fn unescape_mount_field(field: &str) -> String {
    let bytes = field.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        // Byte-wise on purpose: slicing `&field[i + 1..i + 4]` would panic on a
        // backslash that happens to sit before a multi-byte character.
        if bytes[i] == b'\\' && i + 3 < bytes.len() {
            let digits = &bytes[i + 1..i + 4];
            if digits.iter().all(|b| (b'0'..=b'7').contains(b)) {
                let value = digits
                    .iter()
                    .fold(0u32, |acc, b| acc * 8 + u32::from(b - b'0'));
                if value <= 0xFF {
                    out.push(value as u8);
                    i += 4;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// `(device, mount point, fstype)` for every line of `/proc/mounts`.
pub fn parse_proc_mounts(contents: &str) -> Vec<(String, String, String)> {
    contents
        .lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            let device = fields.next()?;
            let target = fields.next()?;
            let fstype = fields.next()?;
            Some((
                unescape_mount_field(device),
                unescape_mount_field(target),
                fstype.to_string(),
            ))
        })
        .collect()
}

/// The mounts worth showing as navigable volumes: everything under the usual
/// mount roots that is not a pseudo filesystem. `/mnt/nas-*` can appear twice in
/// `/proc/mounts` (the autofs trigger and the real cifs mount); both are kept as
/// one row, with the real mount winning over the trigger.
pub fn navigable_mounts(entries: &[(String, String, String)]) -> Vec<(String, String, String)> {
    let mut out: Vec<(String, String, String)> = Vec::new();
    for (device, target, fstype) in entries {
        // `/` is deliberately absent. Re-rooting there would authorize the whole
        // filesystem as a workspace root (`WorkspaceRegistry::is_authorized` is a
        // prefix test), and no click in a sidebar should widen the app's reach
        // that far by accident.
        let under_mount_root = ["/mnt", "/media", "/run/media"]
            .iter()
            .any(|root| target == root || target.starts_with(&format!("{root}/")));
        if !under_mount_root {
            continue;
        }
        if PSEUDO_FS.contains(&fstype.as_str()) {
            continue;
        }
        // A NAS that has not been woken yet exists ONLY as its autofs trigger:
        // dropping autofs lines would hide the share in exactly the case that
        // matters. The real mount, when it shows up, replaces the trigger.
        let is_trigger = fstype == "autofs";
        match out.iter().position(|(_, seen, _)| seen == target) {
            Some(index) => {
                if !is_trigger && out[index].2 == "autofs" {
                    out[index] = (device.clone(), target.clone(), fstype.clone());
                }
            }
            None => out.push((device.clone(), target.clone(), fstype.clone())),
        }
    }
    out
}

/// The schemes gvfs mounts as a browsable share. Anything else on a bookmark
/// line is not a place this panel can reach.
const NETWORK_SCHEMES: &[&str] = &[
    "smb", "sftp", "ssh", "ftp", "ftps", "dav", "davs", "nfs", "afp", "google-drive", "mtp",
    "gphoto2", "afc",
];

/// `smb://host/share` yes; `trash:///`, `recent:///`, `file://` no.
pub fn is_network_uri(uri: &str) -> bool {
    let Some((scheme, rest)) = uri.split_once("://") else {
        return false;
    };
    !rest.is_empty() && NETWORK_SCHEMES.contains(&scheme.to_lowercase().as_str())
}

/// `smb://usuario@host/C$` -> `smb://host/C$`. A place label is rendered, and
/// a username in a tooltip is a credential hint the sidebar does not need.
pub fn hide_userinfo(uri: &str) -> String {
    let Some((scheme, rest)) = uri.split_once("://") else {
        return uri.to_string();
    };
    let Some((authority, tail)) = rest.split_once('/') else {
        let host = rest.rsplit('@').next().unwrap_or(rest);
        return format!("{scheme}://{host}");
    };
    let host = authority.rsplit('@').next().unwrap_or(authority);
    format!("{scheme}://{host}/{tail}")
}

/// The last path segment, percent-decoding already done by the caller.
fn basename(path: &str) -> String {
    let trimmed = path.trim_end_matches('/');
    match trimmed.rsplit_once('/') {
        Some((_, name)) if !name.is_empty() => name.to_string(),
        _ => {
            if trimmed.is_empty() {
                "/".to_string()
            } else {
                trimmed.to_string()
            }
        }
    }
}

/// Two paths that name the same folder, for the bookmark dedupe. Only a
/// textual normalization — no `canonicalize`, which would hit the network.
fn same_path(a: &str, b: &str) -> bool {
    let norm = |p: &str| {
        let t = p.trim_end_matches('/');
        if t.is_empty() {
            "/".to_string()
        } else {
            t.to_string()
        }
    };
    norm(a) == norm(b)
}

/// Builds the bookmark group from the raw file, dropping the ones that
/// duplicate a place already in `user`.
pub fn build_bookmarks(contents: &str, user_paths: &[String]) -> Vec<PlaceEntry> {
    let mut out = Vec::new();
    for (uri, label) in parse_bookmarks(contents) {
        match file_uri_to_path(&uri) {
            Some(path) => {
                if user_paths.iter().any(|known| same_path(known, &path)) {
                    continue;
                }
                out.push(PlaceEntry {
                    id: format!("bookmark:{uri}"),
                    label: label.unwrap_or_else(|| basename(&path)),
                    path: Some(path),
                    uri: Some(uri),
                    kind: PlaceKind::Bookmark,
                });
            }
            None => {
                // `smb://…`, `sftp://…`: a gvfs location. It only has a POSIX
                // path while it is mounted, and resolving that is the caller's
                // job (it reads the local gvfs dir).
                //
                // A URI that is not a network location — GTK's own `trash:///`
                // and `recent:///`, or a truncated line — is NOT a share, and
                // listing it as one would produce a row whose only behaviour is
                // to lie about a mount that never existed.
                if !is_network_uri(&uri) {
                    continue;
                }
                out.push(PlaceEntry {
                    id: format!("bookmark:{}", hide_userinfo(&uri)),
                    label: label.unwrap_or_else(|| hide_userinfo(&percent_decode(&uri))),
                    path: None,
                    uri: Some(hide_userinfo(&uri)),
                    kind: PlaceKind::Remote,
                });
            }
        }
    }
    out
}

// ---------------------------------------------------------------------------
// IO
// ---------------------------------------------------------------------------

/// Prefix test on path segments — `/home/zig` is not under `/home/usuario`.
fn is_under(path: &str, home: &str) -> bool {
    let home = home.trim_end_matches('/');
    path == home || path.starts_with(&format!("{home}/"))
}

fn home_dir() -> Option<String> {
    #[cfg(windows)]
    {
        std::env::var("USERPROFILE")
            .ok()
            .map(|p| p.replace('\\', "/"))
            .filter(|p| !p.is_empty())
    }
    #[cfg(not(windows))]
    {
        std::env::var("HOME").ok().filter(|p| !p.is_empty())
    }
}

fn config_home(home: &str) -> String {
    std::env::var("XDG_CONFIG_HOME")
        .ok()
        .filter(|p| !p.is_empty())
        .unwrap_or_else(|| format!("{home}/.config"))
}

#[cfg(not(windows))]
fn data_home(home: &str) -> String {
    std::env::var("XDG_DATA_HOME")
        .ok()
        .filter(|p| !p.is_empty())
        .unwrap_or_else(|| format!("{home}/.local/share"))
}

/// The gvfs fuse dir of a mounted remote, or `None`. Matching is by scanning
/// the local fuse root instead of rebuilding gvfs' naming scheme (which orders
/// its keys and includes `user=`/`domain=` only sometimes): the scan is one
/// local `read_dir`, and a wrong guess would silently point at nothing.
#[cfg(not(windows))]
fn gvfs_path_for(uri: &str) -> Option<String> {
    let rest = uri.split_once("://")?.1;
    let (authority, share) = rest.split_once('/')?;
    let host = authority.rsplit('@').next()?.to_lowercase();
    let share = percent_decode(share.trim_end_matches('/')).to_lowercase();
    if host.is_empty() || share.is_empty() {
        return None;
    }

    // `XDG_RUNTIME_DIR` is where gvfs puts its fuse root; reading it beats
    // rebuilding `/run/user/<uid>` from a libc call the crate does not need.
    let runtime_dir = std::env::var("XDG_RUNTIME_DIR")
        .ok()
        .filter(|p| !p.is_empty())?;
    let root = format!("{}/gvfs", runtime_dir.trim_end_matches('/'));
    let read = std::fs::read_dir(&root).ok()?;
    for entry in read.flatten() {
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if gvfs_dir_matches(&name, &host, &share) {
            return Some(format!("{root}/{}", entry.file_name().to_string_lossy()));
        }
    }
    None
}

/// Whether a gvfs fuse dirname is the mounted `host`/`share`. gvfs keeps its
/// own escaping in the dirname (`Foto%20e%20V%C3%ADdeos` mounts as
/// `share=foto%20e%20vídeos`: `%20` stays literal, the accent does not), so a
/// contains of the decoded share misses a MOUNTED volume — that `None` is
/// exactly the "nao esta montado" toast. Decoding the fuse share too accepts
/// raw-escaped and plain dirnames alike, and the exact match stops `home`
/// from hitting a `home2` share.
#[cfg(not(windows))]
fn gvfs_dir_matches(name: &str, host: &str, share: &str) -> bool {
    if !name.contains(&format!("server={host}")) {
        return false;
    }
    let Some((_head, rest)) = name.split_once("share=") else {
        return false;
    };
    let fuse_share = rest.split(',').next().unwrap_or("");
    percent_decode(fuse_share) == share
}

#[cfg(windows)]
fn gvfs_path_for(_uri: &str) -> Option<String> {
    None
}

fn snapshot_blocking() -> PlacesSnapshot {
    let Some(home) = home_dir() else {
        return PlacesSnapshot {
            error: Some("sem HOME/USERPROFILE no ambiente".to_string()),
            user: Vec::new(),
            bookmarks: Vec::new(),
            mounts: Vec::new(),
        };
    };
    let home = home.trim_end_matches('/').to_string();

    let mut user = vec![PlaceEntry {
        id: "home".to_string(),
        label: "Home".to_string(),
        path: Some(home.clone()),
        uri: None,
        kind: PlaceKind::User,
    }];

    let user_dirs = std::fs::read_to_string(format!("{}/user-dirs.dirs", config_home(&home)))
        .map(|contents| parse_user_dirs(&contents, &home))
        .unwrap_or_default();

    for (id, key, fallback_name) in USER_DIR_KEYS {
        let path = user_dirs
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.clone())
            .unwrap_or_else(|| format!("{home}/{fallback_name}"));
        // Stat ONLY under `$HOME`. `user-dirs.dirs` may point a user dir at an
        // absolute path anywhere — including the NAS — and a stat there stalls
        // the SMB client for tens of seconds with the whole panel waiting. A
        // dir outside home is listed as configured; the click reports the error.
        if is_under(&path, &home) && !std::path::Path::new(&path).is_dir() {
            continue;
        }
        user.push(PlaceEntry {
            id: (*id).to_string(),
            label: basename(&path),
            path: Some(path),
            uri: None,
            kind: PlaceKind::User,
        });
    }

    #[cfg(not(windows))]
    {
        let trash = format!("{}/Trash/files", data_home(&home));
        if !is_under(&trash, &home) || std::path::Path::new(&trash).is_dir() {
            user.push(PlaceEntry {
                id: "trash".to_string(),
                label: "Trash".to_string(),
                path: Some(trash),
                uri: None,
                kind: PlaceKind::Trash,
            });
        }
    }

    let user_paths: Vec<String> = user.iter().filter_map(|p| p.path.clone()).collect();

    let bookmarks_file = format!("{}/gtk-3.0/bookmarks", config_home(&home));
    let bookmarks = std::fs::read_to_string(&bookmarks_file)
        .map(|contents| build_bookmarks(&contents, &user_paths))
        .unwrap_or_default();

    let mounts = mounts_blocking();

    PlacesSnapshot {
        error: None,
        user,
        bookmarks,
        mounts,
    }
}

#[cfg(not(windows))]
fn mounts_blocking() -> Vec<PlaceEntry> {
    let Ok(contents) = std::fs::read_to_string("/proc/mounts") else {
        return Vec::new();
    };
    let parsed = parse_proc_mounts(&contents);
    navigable_mounts(&parsed)
        .into_iter()
        // The device (`//192.168.1.201/Documents`) is deliberately dropped: it
        // carries the server address and share name, the UI has no use for it,
        // and everything the webview holds is readable by any local process
        // while the WebKit inspector is on.
        .map(|(_device, target, _fstype)| PlaceEntry {
            id: format!("mount:{target}"),
            label: basename(&target),
            path: Some(target),
            uri: None,
            kind: PlaceKind::Mount,
        })
        .collect()
}

#[cfg(windows)]
fn mounts_blocking() -> Vec<PlaceEntry> {
    super::tree::list_drives_blocking()
        .into_iter()
        .map(|drive| PlaceEntry {
            id: format!("mount:{drive}"),
            label: drive.trim_end_matches('/').to_string(),
            path: Some(drive),
            uri: None,
            kind: PlaceKind::Mount,
        })
        .collect()
}

/// The sidebar's places. Async front for the same reason the tree reads are:
/// a blocking command runs inline on the main thread, and these are file reads.
#[tauri::command]
pub async fn fs_list_places() -> PlacesSnapshot {
    tauri::async_runtime::spawn_blocking(snapshot_blocking)
        .await
        .unwrap_or_else(|e| PlacesSnapshot {
            error: Some(format!("places task: {e}")),
            user: Vec::new(),
            bookmarks: Vec::new(),
            mounts: Vec::new(),
        })
}

/// The local path of a gvfs location (`smb://…`), or `None` when it is not
/// mounted. Its own command, called on the click and never during the listing:
/// it reads the `gvfsd` fuse directory, which is the one read here that can
/// block when the daemon is wedged.
#[tauri::command]
pub async fn fs_resolve_gvfs_place(uri: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || gvfs_path_for(&uri))
        .await
        .unwrap_or(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    const USER_DIRS: &str = r#"# This file is written by xdg-user-dirs-update
XDG_DESKTOP_DIR="$HOME/Desktop"
XDG_DOWNLOAD_DIR="$HOME/Downloads"
XDG_TEMPLATES_DIR="$HOME/Templates"
XDG_PUBLICSHARE_DIR="$HOME/Public"
XDG_DOCUMENTS_DIR="$HOME/Documents"
XDG_MUSIC_DIR="$HOME/Music"
XDG_PICTURES_DIR="$HOME/Pictures"
XDG_VIDEOS_DIR="$HOME/Videos"
"#;

    // The real file on the machine this card was written for.
    const BOOKMARKS: &str = "file:///home/usuario/Documents\n\
file:///home/usuario/Music\n\
file:///home/usuario/Pictures\n\
file:///home/usuario/Videos\n\
file:///home/usuario/Downloads\n\
file:///mnt/nas-documentos NAS-DSM · Documentos\n\
file:///mnt/nas-home NAS-DSM · Home\n\
file:///mnt/nas-fotos NAS-DSM · Fotos e Vídeos\n\
smb://usuario@100.64.0.10/C$ laptop\n";

    #[test]
    fn user_dirs_expand_home_and_skip_comments() {
        let dirs = parse_user_dirs(USER_DIRS, "/home/usuario");
        assert!(dirs.contains(&(
            "XDG_PICTURES_DIR".to_string(),
            "/home/usuario/Pictures".to_string()
        )));
        assert_eq!(dirs.len(), 8);
    }

    #[test]
    fn user_dir_pointing_at_home_is_not_a_place() {
        assert_eq!(parse_user_dir_value("\"$HOME/\"", "/home/usuario"), None);
        assert_eq!(parse_user_dir_value("\"\"", "/home/usuario"), None);
    }

    #[test]
    fn user_dir_unescapes_shell_escapes() {
        assert_eq!(
            parse_user_dir_value(r#""$HOME/My \"Docs\"""#, "/home/usuario"),
            Some(r#"/home/usuario/My "Docs""#.to_string())
        );
    }

    #[test]
    fn user_dir_can_be_absolute() {
        assert_eq!(
            parse_user_dir_value("\"/mnt/nas-fotos/Pictures\"", "/home/usuario"),
            Some("/mnt/nas-fotos/Pictures".to_string())
        );
    }

    #[test]
    fn percent_decode_is_byte_wise_so_accents_survive() {
        assert_eq!(percent_decode("Foto%20e%20V%C3%ADdeos"), "Foto e Vídeos");
        // A stray `%` is not an escape and must survive untouched.
        assert_eq!(percent_decode("100% sure"), "100% sure");
        assert_eq!(percent_decode("tail%"), "tail%");
    }

    /// gvfs keeps `%20` literal in the fuse dirname (`Foto%20e%20V%C3%ADdeos`
    /// mounts as `share=foto%20e%20vídeos`), so the old decoded-only contains
    /// missed a MOUNTED volume — Lei da casa 23/12/2026: that was the "nao
    /// esta montado" toast on a share that was up. The caller lowercases the
    /// dirname, as `gvfs_path_for` does before calling this.
    #[test]
    #[cfg(not(windows))]
    fn gvfs_dir_matches_decodes_the_fuse_share_too() {
        let foto = "smb-share:server=192.168.1.200,share=foto%20e%20vídeos";
        assert!(gvfs_dir_matches(
            foto,
            "192.168.1.200",
            &percent_decode("Foto%20e%20V%C3%ADdeos").to_lowercase()
        ));
        // Plain dirnames keep matching.
        assert!(gvfs_dir_matches(
            "smb-share:server=192.168.1.200,share=documents",
            "192.168.1.200",
            "documents"
        ));
        // An alternate gvfs spelling, fully escaped, decodes to the same share.
        let escaped = "smb-share:server=192.168.1.200,share=foto%20e%20v%C3%ADdeos".to_lowercase();
        assert!(gvfs_dir_matches(&escaped, "192.168.1.200", "foto e vídeos"));
        // Exact share: `home` must not hit `home2`.
        assert!(!gvfs_dir_matches(
            "smb-share:server=192.168.1.200,share=home2",
            "192.168.1.200",
            "home"
        ));
        // Wrong host never matches.
        assert!(!gvfs_dir_matches(
            "smb-share:server=10.0.0.5,share=documents",
            "192.168.1.200",
            "documents"
        ));
    }

    #[test]
    fn bookmark_label_keeps_spaces_and_middot() {
        let parsed = parse_bookmarks(BOOKMARKS);
        assert_eq!(
            parsed[5],
            (
                "file:///mnt/nas-documentos".to_string(),
                Some("NAS-DSM · Documentos".to_string())
            )
        );
        assert_eq!(parsed[0], ("file:///home/usuario/Documents".to_string(), None));
    }

    #[test]
    fn bookmarks_drop_the_ones_that_duplicate_user_dirs() {
        let user_paths = vec![
            "/home/usuario".to_string(),
            "/home/usuario/Desktop".to_string(),
            "/home/usuario/Documents".to_string(),
            "/home/usuario/Downloads".to_string(),
            "/home/usuario/Music".to_string(),
            "/home/usuario/Pictures".to_string(),
            "/home/usuario/Videos".to_string(),
        ];
        let built = build_bookmarks(BOOKMARKS, &user_paths);
        let labels: Vec<&str> = built.iter().map(|b| b.label.as_str()).collect();
        assert_eq!(
            labels,
            vec![
                "NAS-DSM · Documentos",
                "NAS-DSM · Home",
                "NAS-DSM · Fotos e Vídeos",
                "laptop"
            ]
        );
        assert_eq!(built[0].path.as_deref(), Some("/mnt/nas-documentos"));
        assert_eq!(built[3].kind, PlaceKind::Remote);
        assert_eq!(built[3].path, None);
        // The username is stripped before it can reach the webview.
        assert_eq!(built[3].uri.as_deref(), Some("smb://100.64.0.10/C$"));
        // The id must survive a bookmark being inserted above it.
        // The id is rendered nowhere, but it crosses into the webview like
        // everything else in the payload: it carries no username either.
        assert_eq!(built[3].id, "bookmark:smb://100.64.0.10/C$");
    }

    #[test]
    fn bookmark_without_label_falls_back_to_the_decoded_basename() {
        let built = build_bookmarks("file:///mnt/nas-fotos/Foto%20e%20V%C3%ADdeos\n", &[]);
        assert_eq!(built[0].label, "Foto e Vídeos");
    }

    #[test]
    fn empty_and_dirty_bookmarks_do_not_produce_rows() {
        let built = build_bookmarks("\n   \n# comment\n", &[]);
        assert!(built.is_empty());
    }

    #[test]
    fn file_uri_rejects_other_hosts_and_schemes() {
        assert_eq!(
            file_uri_to_path("file:///mnt/nas-home"),
            Some("/mnt/nas-home".to_string())
        );
        assert_eq!(
            file_uri_to_path("file://localhost/mnt/x"),
            Some("/mnt/x".to_string())
        );
        assert_eq!(file_uri_to_path("file://otherhost/mnt/x"), None);
        assert_eq!(file_uri_to_path("smb://host/share"), None);
        assert_eq!(file_uri_to_path("file:///"), Some("/".to_string()));
    }

    // Verbatim from `/proc/mounts` on the machine: the NAS shows up twice, once
    // as the autofs trigger and once as the real cifs mount, and the share name
    // carries an octal-escaped space.
    const PROC_MOUNTS: &str = "sysfs /sys sysfs rw,nosuid 0 0\n\
/dev/nvme0n1p2 / ext4 rw,relatime 0 0\n\
tmpfs /run tmpfs rw,nosuid 0 0\n\
systemd-1 /mnt/nas-documentos autofs rw,relatime 0 0\n\
systemd-1 /mnt/nas-fotos autofs rw,relatime 0 0\n\
//192.168.1.201/Documents /mnt/nas-documentos cifs rw,relatime 0 0\n\
//192.168.1.201/Foto\\040e\\040Vídeos /mnt/nas-fotos cifs rw,relatime 0 0\n\
/dev/loop12 /snap/core22/2010 squashfs ro 0 0\n";

    #[test]
    fn mounts_unescape_octal_and_drop_pseudo_filesystems() {
        let parsed = parse_proc_mounts(PROC_MOUNTS);
        let mounts = navigable_mounts(&parsed);
        let targets: Vec<&str> = mounts.iter().map(|(_, t, _)| t.as_str()).collect();
        // `/` is not a place (it would authorize the whole filesystem), and the
        // squashfs snap loop is not a volume anyone navigates to.
        assert_eq!(targets, vec!["/mnt/nas-documentos", "/mnt/nas-fotos"]);
        // The autofs trigger came first; the real cifs line must replace it.
        assert_eq!(mounts[1].0, "//192.168.1.201/Foto e Vídeos");
        assert_eq!(mounts[1].2, "cifs");
    }

    /// The case that matters: right after boot the NAS has not been woken, so
    /// `/proc/mounts` carries ONLY the autofs trigger. Dropping autofs would
    /// hide the share exactly when the user wants to click it.
    #[test]
    fn a_share_that_is_only_an_autofs_trigger_is_still_a_place() {
        let parsed = parse_proc_mounts(
            "systemd-1 /mnt/nas-home autofs rw,relatime 0 0\n\
/dev/nvme0n1p2 / ext4 rw 0 0\n",
        );
        let mounts = navigable_mounts(&parsed);
        assert_eq!(mounts.len(), 1);
        assert_eq!(mounts[0].1, "/mnt/nas-home");
    }

    #[test]
    fn the_real_mount_replaces_the_trigger_in_either_order() {
        let trigger_last = parse_proc_mounts(
            "//host/share /mnt/x cifs rw 0 0\nsystemd-1 /mnt/x autofs rw 0 0\n",
        );
        let mounts = navigable_mounts(&trigger_last);
        assert_eq!(mounts.len(), 1);
        assert_eq!(mounts[0].2, "cifs");
    }

    #[test]
    fn a_gtk_internal_uri_is_not_a_share() {
        // GTK writes these into the same file; neither is a place this panel
        // can open, and listing them as unmounted shares would be a lie.
        let built = build_bookmarks("trash:///\nrecent:///\nfile://\nsmb://host/x\n", &[]);
        assert_eq!(built.len(), 1);
        assert_eq!(built[0].uri.as_deref(), Some("smb://host/x"));
    }

    #[test]
    fn a_mount_point_spelled_without_a_trailing_slash_still_counts() {
        let parsed = parse_proc_mounts("/dev/sdb1 /mnt ext4 rw 0 0\n");
        assert_eq!(navigable_mounts(&parsed).len(), 1);
    }

    #[test]
    fn is_under_does_not_match_a_sibling_with_the_same_prefix() {
        assert!(is_under("/home/usuario/Pictures", "/home/usuario"));
        assert!(is_under("/home/usuario", "/home/usuario/"));
        assert!(!is_under("/home/usuario2/Pictures", "/home/usuario"));
        assert!(!is_under("/mnt/nas-fotos/Pictures", "/home/usuario"));
    }

    #[test]
    fn userinfo_is_stripped_from_a_uri_before_it_is_shown() {
        assert_eq!(
            hide_userinfo("smb://usuario@100.64.0.10/C$"),
            "smb://100.64.0.10/C$"
        );
        assert_eq!(hide_userinfo("smb://host/share"), "smb://host/share");
        // No path part, and no scheme at all: both must survive untouched.
        assert_eq!(hide_userinfo("smb://user@host"), "smb://host");
        assert_eq!(hide_userinfo("/mnt/nas-home"), "/mnt/nas-home");
    }

    #[test]
    fn mounts_survive_a_truncated_line() {
        let parsed = parse_proc_mounts("/dev/sda1 /mnt ext4 rw 0 0\nbroken\n");
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].1, "/mnt");
    }

    /// Not an assertion: the snapshot depends on the machine. Kept `ignore`d so
    /// the real list can be read back on demand
    /// (`cargo test places::tests::dump_real_places -- --ignored --nocapture`).
    #[test]
    #[ignore]
    fn dump_real_places() {
        let snap = snapshot_blocking();
        println!("{}", serde_json::to_string_pretty(&snap).unwrap());
    }

    #[test]
    fn basename_handles_root_and_trailing_slash() {
        assert_eq!(basename("/"), "/");
        assert_eq!(basename("/mnt/nas-home/"), "nas-home");
        assert_eq!(basename("/home/usuario"), "usuario");
    }
}
