//! The marks of the three gates of a request (validacao, entrega, teste), kept
//! on disk by session and request key. A mark only goes from open to closed,
//! so rereading under the lock and adding never loses one of another window or
//! process.

use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Map, Value};
use tauri::{Emitter, Manager};

use crate::modules::fs::file::write_atomic;

/// Request key to gate name to the epoch milliseconds of its mark.
pub type Requests = BTreeMap<String, BTreeMap<String, u64>>;
pub type Sessions = BTreeMap<String, Requests>;

const FILE: &str = "micah-request-gates.json";
const LOCK: &str = "micah-request-gates.lock";
const MAX_BYTES: u64 = 8 * 1024 * 1024;
const LOCK_WAIT: Duration = Duration::from_secs(2);
const GATES: [&str; 3] = ["validacao", "entrega", "teste"];
static WRITER: Mutex<()> = Mutex::new(());

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// The exclusive lock across processes, released when the file is dropped.
fn lock(dir: &Path) -> Result<File, String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(LOCK))
        .map_err(|e| e.to_string())?;
    let until = Instant::now() + LOCK_WAIT;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(file),
            Err(TryLockError::WouldBlock) if Instant::now() < until => {
                std::thread::sleep(Duration::from_millis(2));
            }
            Err(e) => return Err(format!("request gates lock: {e}")),
        }
    }
}

/// A file of a later format: read what is understood, write nothing.
fn newer(root: &Map<String, Value>) -> bool {
    root.get("v")
        .and_then(Value::as_f64)
        .is_some_and(|v| v > 1.0)
}

/// The root object of the file. A file that is not one is set aside; a file
/// that cannot be read is left where it is. Call under the lock.
fn read(dir: &Path) -> Result<Map<String, Value>, String> {
    let path = dir.join(FILE);
    let size = match fs::metadata(&path) {
        Ok(meta) => meta.len(),
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Map::new()),
        Err(e) => return Err(e.to_string()),
    };
    if size <= MAX_BYTES {
        let bytes = fs::read(&path).map_err(|e| e.to_string())?;
        if bytes.iter().all(u8::is_ascii_whitespace) {
            return Ok(Map::new());
        }
        if let Ok(Value::Object(root)) = serde_json::from_slice(&bytes) {
            if newer(&root) || root.get("sessions").is_none_or(Value::is_object) {
                return Ok(root);
            }
        }
    }
    let aside = dir.join(format!("micah-request-gates.corrompido-{}.json", now_ms()));
    fs::rename(&path, aside).map_err(|e| e.to_string())?;
    Ok(Map::new())
}

fn is_session(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn is_uuid(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

/// `u:<uuid>` of the transcript line, or `h:<8 hex>:<n>` where there is none.
fn is_request(key: &str) -> bool {
    if let Some(uuid) = key.strip_prefix("u:") {
        return is_uuid(uuid);
    }
    key.strip_prefix("h:")
        .and_then(|rest| rest.split_once(':'))
        .is_some_and(|(hash, n)| {
            hash.len() == 8
                && hash.bytes().all(|b| b.is_ascii_hexdigit())
                && (1..=9).contains(&n.len())
                && n.bytes().all(|b| b.is_ascii_digit())
        })
}

/// What one session of the file says; a bad entry is skipped alone.
fn requests_of(session: &Value) -> Requests {
    let Some(requests) = session.get("requests").and_then(Value::as_object) else {
        return Requests::new();
    };
    requests
        .iter()
        .filter(|(key, _)| is_request(key))
        .filter_map(|(key, gates)| {
            let gates: BTreeMap<String, u64> = gates
                .as_object()?
                .iter()
                .filter(|(gate, _)| GATES.contains(&gate.as_str()))
                .filter_map(|(gate, at)| Some((gate.clone(), at.as_u64()?)))
                .collect();
            (!gates.is_empty()).then(|| (key.clone(), gates))
        })
        .collect()
}

fn object_at<'a>(map: &'a mut Map<String, Value>, key: &str) -> &'a mut Map<String, Value> {
    let slot = map.entry(key).or_insert_with(|| Value::Object(Map::new()));
    if !slot.is_object() {
        *slot = Value::Object(Map::new());
    }
    slot.as_object_mut().expect("an object was just put there")
}

/// Adds one mark, keeping every other field. False when it was already there.
fn mark(root: &mut Map<String, Value>, session: &str, request: &str, gate: &str, at: u64) -> bool {
    root.entry("v").or_insert(json!(1));
    let entry = object_at(object_at(root, "sessions"), session);
    let gates = object_at(object_at(entry, "requests"), request);
    if gates.get(gate).is_some_and(Value::is_u64) {
        return false;
    }
    gates.insert(gate.into(), at.into());
    entry.insert("at".into(), at.into());
    true
}

pub fn load(dir: &Path) -> Result<Sessions, String> {
    read_all(dir).map(|(sessions, _)| sessions)
}

/// What the file says: the gates by session, and the visits (`visto`) by
/// session. The visits do NOT take the `!requests.is_empty()` filter of the
/// gates: a session with only a visit and no gate has to come out of the
/// answer (A10).
fn read_all(dir: &Path) -> Result<(Sessions, BTreeMap<String, u64>), String> {
    let _writer = WRITER.lock().unwrap_or_else(PoisonError::into_inner);
    let _lock = lock(dir)?;
    let root = read(dir)?;
    let sessions = match root.get("sessions").and_then(Value::as_object) {
        None => Sessions::new(),
        Some(sessions) => sessions
            .iter()
            .filter(|(id, _)| is_session(id))
            .map(|(id, session)| (id.clone(), requests_of(session)))
            .filter(|(_, requests)| !requests.is_empty())
            .collect(),
    };
    Ok((sessions, seen_of(&root)))
}

/// The visits recorded, by session. Field of the session level, which the
/// readers of yesterday never looked at (`requests_of` only reads
/// `requests.<key>.<gate>`), so it survives them and they survive it (A10).
fn seen_of(root: &Map<String, Value>) -> BTreeMap<String, u64> {
    root.get("sessions")
        .and_then(Value::as_object)
        .map(|sessions| {
            sessions
                .iter()
                .filter(|(id, _)| is_session(id))
                .filter_map(|(id, session)| {
                    Some((id.clone(), session.get("visto")?.as_u64()?))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Records the visit (`sessions.<session>.visto`), keeping every other
/// field, and answers the stamp it wrote. A later visit overwrites an
/// earlier one: the stamp is when the person last saw the delivery.
pub fn seen(dir: &Path, session: &str) -> Result<u64, String> {
    if !is_session(session) {
        return Err("request gates: invalid session".into());
    }
    let _writer = WRITER.lock().unwrap_or_else(PoisonError::into_inner);
    let _lock = lock(dir)?;
    let mut root = read(dir)?;
    if newer(&root) {
        return Err("request gates: the file is of a newer version".into());
    }
    let at = now_ms();
    root.entry("v").or_insert(json!(1));
    let entry = object_at(object_at(&mut root, "sessions"), session);
    entry.insert("visto".into(), at.into());
    let bytes = serde_json::to_vec(&root).map_err(|e| e.to_string())?;
    // Past the ceiling the next read would set every mark aside.
    if bytes.len() as u64 > MAX_BYTES {
        return Err("request gates: the file is full".into());
    }
    write_atomic(&dir.join(FILE), &bytes).map_err(|e| e.to_string())?;
    Ok(at)
}

/// Closes one gate and answers what the session has closed.
pub fn close(dir: &Path, session: &str, request: &str, gate: &str) -> Result<Requests, String> {
    if !is_session(session) || !is_request(request) || !GATES.contains(&gate) {
        return Err("request gates: invalid mark".into());
    }
    let _writer = WRITER.lock().unwrap_or_else(PoisonError::into_inner);
    let _lock = lock(dir)?;
    let mut root = read(dir)?;
    if newer(&root) {
        return Err("request gates: the file is of a newer version".into());
    }
    if mark(&mut root, session, request, gate, now_ms()) {
        let bytes = serde_json::to_vec(&root).map_err(|e| e.to_string())?;
        // Past the ceiling the next read would set every mark aside.
        if bytes.len() as u64 > MAX_BYTES {
            return Err("request gates: the file is full".into());
        }
        write_atomic(&dir.join(FILE), &bytes).map_err(|e| e.to_string())?;
    }
    Ok(requests_of(&root["sessions"][session]))
}

fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn request_gates_load(app: tauri::AppHandle) -> Result<Value, String> {
    let dir = data_dir(&app)?;
    let (sessions, seen) = tauri::async_runtime::spawn_blocking(move || read_all(&dir))
        .await
        .map_err(|e| e.to_string())??;
    Ok(json!({ "sessions": sessions, "seen": seen }))
}

#[tauri::command]
pub async fn request_gates_close(
    app: tauri::AppHandle,
    session: String,
    request: String,
    gate: String,
) -> Result<(), String> {
    let dir = data_dir(&app)?;
    let id = session.clone();
    let requests = tauri::async_runtime::spawn_blocking(move || close(&dir, &id, &request, &gate))
        .await
        .map_err(|e| e.to_string())??;
    let payload = json!({ "session": session, "requests": requests });
    if let Err(e) = app.emit("micah:request-gates", payload) {
        log::warn!("request gates: could not tell the windows: {e}");
    }
    Ok(())
}

/// Records the visit and tells every window, so the other one drops the
/// orange too.
#[tauri::command]
pub async fn request_gates_seen(app: tauri::AppHandle, session: String) -> Result<(), String> {
    let dir = data_dir(&app)?;
    let id = session.clone();
    let at = tauri::async_runtime::spawn_blocking(move || seen(&dir, &id))
        .await
        .map_err(|e| e.to_string())??;
    let payload = json!({ "session": session, "at": at });
    if let Err(e) = app.emit("micah:request-seen", payload) {
        log::warn!("request gates: could not tell the windows: {e}");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const S: &str = "0a1b2c3d-1a2b-4c3d-8e4f-001122334455";
    const K: &str = "u:11223344-5566-4777-8899-aabbccddeeff";
    const CHILD: &str = "MICAH_TEST_GATES_DIR";

    fn text(dir: &Path) -> String {
        fs::read_to_string(dir.join(FILE)).unwrap()
    }

    fn aside(dir: &Path) -> usize {
        fs::read_dir(dir)
            .unwrap()
            .filter(|e| {
                let name = e.as_ref().unwrap().file_name();
                name.to_string_lossy().contains(".corrompido-")
            })
            .count()
    }

    /// Retries a busy lock, as the app does.
    fn mark_many(dir: &Path, from: usize, count: usize) {
        for i in from..from + count {
            let key = format!("h:00000000:{i}");
            while let Err(e) = close(dir, S, &key, "teste") {
                assert!(e.contains("lock"), "{e}");
            }
        }
    }

    #[test]
    fn an_absent_folder_or_an_empty_file_starts_empty() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("nada");
        assert!(load(&dir).unwrap().is_empty());
        fs::write(dir.join(FILE), "  \n").unwrap();
        assert!(load(&dir).unwrap().is_empty());
        assert_eq!(aside(&dir), 0);
    }

    #[test]
    fn a_broken_or_oversized_file_is_set_aside_and_work_goes_on() {
        let huge = format!("{{\"v\":1,\"x\":\"{}\"}}", "a".repeat(MAX_BYTES as usize));
        for bad in [
            "{\"v\":1,\"sess",
            "[1,2]",
            "{\"v\":1,\"sessions\":7}",
            &huge,
        ] {
            let tmp = tempfile::tempdir().unwrap();
            fs::write(tmp.path().join(FILE), bad).unwrap();
            assert!(load(tmp.path()).unwrap().is_empty());
            assert_eq!(aside(tmp.path()), 1);
            close(tmp.path(), S, K, "teste").unwrap();
            assert_eq!(load(tmp.path()).unwrap()[S][K].len(), 1);
        }
    }

    #[test]
    fn a_mark_that_would_pass_the_ceiling_is_refused_and_the_file_stays() {
        let tmp = tempfile::tempdir().unwrap();
        let body = |pad: usize| {
            json!({"v":1,"x":"a".repeat(pad),"sessions":{S:{"requests":{K:{"teste":5}}}}})
                .to_string()
        };
        let full = body(MAX_BYTES as usize - body(0).len());
        fs::write(tmp.path().join(FILE), &full).unwrap();
        assert!(close(tmp.path(), S, K, "entrega").is_err());
        assert_eq!(text(tmp.path()), full);
        assert_eq!(load(tmp.path()).unwrap()[S][K]["teste"], 5);
        assert_eq!(aside(tmp.path()), 0);
    }

    #[test]
    fn a_file_that_cannot_be_read_stays_where_it_is() {
        let tmp = tempfile::tempdir().unwrap();
        fs::create_dir(tmp.path().join(FILE)).unwrap();
        assert!(load(tmp.path()).is_err());
        assert!(close(tmp.path(), S, K, "teste").is_err());
        assert!(tmp.path().join(FILE).is_dir());
        assert_eq!(aside(tmp.path()), 0);
    }

    #[test]
    fn a_bad_entry_is_skipped_alone() {
        let tmp = tempfile::tempdir().unwrap();
        let body = json!({"v":1,"sessions":{
            "ruim": 3,
            "../x": {"requests":{K:{"teste":1}}},
            S: {"requests":{"main:0":{"teste":1}, "h:0123abcd:0": "x", K:{"teste":5,"entrega":"y"}}}
        }});
        fs::write(tmp.path().join(FILE), body.to_string()).unwrap();
        let got = load(tmp.path()).unwrap();
        assert_eq!(got.len(), 1);
        assert_eq!(got[S].len(), 1);
        assert_eq!(got[S][K], BTreeMap::from([("teste".to_string(), 5)]));
    }

    #[test]
    fn a_mark_goes_and_comes_back_keeping_the_first_time_and_unknown_fields() {
        let tmp = tempfile::tempdir().unwrap();
        let body = json!({"v":1,"extra":"a","sessions":{S:{"nota":"b","requests":{K:{"outro":2,"teste":5}}}}});
        fs::write(tmp.path().join(FILE), body.to_string()).unwrap();
        let before = text(tmp.path());
        close(tmp.path(), S, K, "teste").unwrap();
        assert_eq!(text(tmp.path()), before);
        let got = close(tmp.path(), S, K, "validacao").unwrap();
        assert_eq!(got[K]["teste"], 5);
        assert!(got[K]["validacao"] > 5);
        assert_eq!(load(tmp.path()).unwrap()[S], got);
        let root: Value = serde_json::from_str(&text(tmp.path())).unwrap();
        assert_eq!(root["extra"], "a");
        assert_eq!(root["sessions"][S]["nota"], "b");
        assert_eq!(root["sessions"][S]["requests"][K]["outro"], 2);
        assert!(root["sessions"][S]["at"].is_u64());
    }

    #[test]
    fn a_newer_file_is_read_and_never_overwritten() {
        let tmp = tempfile::tempdir().unwrap();
        let body = json!({"v":2,"sessions":{S:{"requests":{K:{"teste":5}}}}}).to_string();
        fs::write(tmp.path().join(FILE), &body).unwrap();
        assert_eq!(load(tmp.path()).unwrap()[S][K]["teste"], 5);
        assert!(close(tmp.path(), S, K, "entrega").is_err());
        assert_eq!(text(tmp.path()), body);
    }

    #[test]
    fn a_bad_session_key_or_gate_is_refused_and_nothing_is_written() {
        let tmp = tempfile::tempdir().unwrap();
        for (session, request, gate) in [
            ("../x", K, "teste"),
            ("", K, "teste"),
            (S, "u:../x", "teste"),
            (S, "main:0", "teste"),
            (S, "h:0123abcd:../", "teste"),
            (S, K, "../teste"),
            (S, K, "outro"),
        ] {
            assert!(close(tmp.path(), session, request, gate).is_err());
        }
        assert!(!tmp.path().join(FILE).exists());
        close(tmp.path(), "guardas-prod-e2", "h:0123abcd:12", "teste").unwrap();
    }

    #[test]
    fn eight_threads_lose_no_mark() {
        let tmp = tempfile::tempdir().unwrap();
        std::thread::scope(|scope| {
            for t in 0..8 {
                let dir = tmp.path();
                scope.spawn(move || mark_many(dir, t * 50, 50));
            }
        });
        assert_eq!(load(tmp.path()).unwrap()[S].len(), 400);
    }

    #[test]
    fn two_processes_lose_no_mark() {
        if let Some(dir) = std::env::var_os(CHILD) {
            mark_many(Path::new(&dir), 1000, 200);
            return;
        }
        let tmp = tempfile::tempdir().unwrap();
        let mut child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "modules::request_gates::tests::two_processes_lose_no_mark",
            ])
            .env(CHILD, tmp.path())
            .spawn()
            .unwrap();
        let until = Instant::now() + Duration::from_secs(30);
        while !tmp.path().join(FILE).exists() {
            assert!(Instant::now() < until, "the child never wrote");
            std::thread::sleep(Duration::from_millis(1));
        }
        mark_many(tmp.path(), 0, 200);
        assert!(child.wait().unwrap().success());
        assert_eq!(load(tmp.path()).unwrap()[S].len(), 400);
    }

    /// Retries a busy lock, as the app does.
    fn see_many(dir: &Path, count: usize) {
        for _ in 0..count {
            while let Err(e) = seen(dir, S) {
                assert!(e.contains("lock"), "{e}");
            }
        }
    }

    #[test]
    fn a_visit_is_recorded_and_read_back_with_its_stamp() {
        let tmp = tempfile::tempdir().unwrap();
        let at = seen(tmp.path(), S).unwrap();
        assert!(at > 0);
        let root: Value = serde_json::from_str(&text(tmp.path())).unwrap();
        assert_eq!(root["v"], 1);
        assert_eq!(root["sessions"][S]["visto"], at);
        assert_eq!(read_all(tmp.path()).unwrap().1[S], at);
        // A later visit overwrites the earlier stamp.
        let older = at.saturating_sub(1);
        let body = json!({"v":1,"sessions":{S:{"visto":older}}}).to_string();
        fs::write(tmp.path().join(FILE), body).unwrap();
        let again = seen(tmp.path(), S).unwrap();
        assert!(again >= at);
        assert_eq!(read_all(tmp.path()).unwrap().1[S], again);
    }

    #[test]
    fn a_visit_keeps_every_other_field_and_the_gates_intact() {
        let tmp = tempfile::tempdir().unwrap();
        let body = json!({"v":1,"extra":"a","sessions":{S:{"nota":"b","requests":{K:{"outro":2,"teste":5}}}}}).to_string();
        fs::write(tmp.path().join(FILE), body).unwrap();
        let before_requests = load(tmp.path()).unwrap()[S].clone();
        seen(tmp.path(), S).unwrap();
        let root: Value = serde_json::from_str(&text(tmp.path())).unwrap();
        assert_eq!(root["extra"], "a");
        assert_eq!(root["sessions"][S]["nota"], "b");
        assert_eq!(root["sessions"][S]["requests"][K]["outro"], 2);
        assert!(root["sessions"][S]["visto"].is_u64());
        // The gates read the same as before, and the visit rides along.
        let (sessions, seen_map) = read_all(tmp.path()).unwrap();
        assert_eq!(sessions[S], before_requests);
        assert!(seen_map.contains_key(S));
    }

    #[test]
    fn a_session_with_only_a_visit_still_comes_out_of_the_reading() {
        // A10: no `!requests.is_empty()` filter over the visits.
        let tmp = tempfile::tempdir().unwrap();
        let body = json!({"v":1,"sessions":{S:{"visto":5}}}).to_string();
        fs::write(tmp.path().join(FILE), body).unwrap();
        assert!(load(tmp.path()).unwrap().is_empty());
        let (_, seen_map) = read_all(tmp.path()).unwrap();
        assert_eq!(seen_map.len(), 1);
        assert_eq!(seen_map[S], 5);
        // A bad session key is skipped alone, as the gates' are.
        let body = json!({"v":1,"sessions":{"../x":{"visto":6}, S:{"visto":7}}}).to_string();
        fs::write(tmp.path().join(FILE), body).unwrap();
        let (_, seen_map) = read_all(tmp.path()).unwrap();
        assert_eq!(seen_map.len(), 1);
        assert_eq!(seen_map[S], 7);
    }

    #[test]
    fn a_bad_session_key_is_refused_and_nothing_is_written() {
        let tmp = tempfile::tempdir().unwrap();
        for session in ["../x", "", "s p a ç o", &"a".repeat(129)] {
            assert!(seen(tmp.path(), session).is_err());
        }
        assert!(!tmp.path().join(FILE).exists());
        seen(tmp.path(), "guardas-prod-e2").unwrap();
    }

    #[test]
    fn a_visit_that_would_pass_the_ceiling_is_refused_and_the_file_stays() {
        let tmp = tempfile::tempdir().unwrap();
        let body = |pad: usize| {
            json!({"v":1,"x":"a".repeat(pad),"sessions":{S:{"requests":{K:{"teste":5}}}}})
                .to_string()
        };
        let full = body(MAX_BYTES as usize - body(0).len());
        fs::write(tmp.path().join(FILE), &full).unwrap();
        assert!(seen(tmp.path(), S).is_err());
        assert_eq!(text(tmp.path()), full);
        assert_eq!(aside(tmp.path()), 0);
    }

    #[test]
    fn a_visit_of_a_newer_file_is_refused_without_writing() {
        let tmp = tempfile::tempdir().unwrap();
        let body = json!({"v":2,"sessions":{S:{"visto":5}}}).to_string();
        fs::write(tmp.path().join(FILE), &body).unwrap();
        assert!(seen(tmp.path(), S).is_err());
        assert_eq!(text(tmp.path()), body);
    }

    #[test]
    fn eight_threads_lose_no_visit_nor_mark() {
        let tmp = tempfile::tempdir().unwrap();
        std::thread::scope(|scope| {
            for t in 0..8 {
                let dir = tmp.path();
                if t % 2 == 0 {
                    scope.spawn(move || mark_many(dir, t * 50, 50));
                } else {
                    scope.spawn(move || see_many(dir, 10));
                }
            }
        });
        assert_eq!(load(tmp.path()).unwrap()[S].len(), 200);
        let (_, seen_map) = read_all(tmp.path()).unwrap();
        assert!(seen_map.contains_key(S));
    }
}
