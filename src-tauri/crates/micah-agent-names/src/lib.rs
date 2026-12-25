//! The name of each agent, given once and kept on disk: the same after any
//! other agent ends and after the app reopens. The first choice is the one the
//! id's hash points at, so a name given before this file existed stays.
//!
//! A crate of its own because two programs give names: the app, when a card
//! shows up, and `micah-cli`, when the host launches an agent and has to be
//! told what the panel calls it.

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{ErrorKind, Write};
use std::path::Path;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use serde_json::{json, Map, Value};

const FILE: &str = "micah-agent-names.json";
const LOCK: &str = "micah-agent-names.lock";
const MAX_BYTES: usize = 8 * 1024 * 1024;
/// Marks an agent the host graded: `thin` keeps it.
const GRADED: &str = "graded";
const MAX_ASKED: usize = 5000;
const LOCK_WAIT: Duration = Duration::from_secs(2);
/// Two agents born this close do not share a name, whatever their sessions.
const NEAR_MS: u64 = 24 * 60 * 60 * 1000;
static WRITER: Mutex<()> = Mutex::new(());

fn names() -> Vec<&'static str> {
    include_str!("names.txt").lines().collect()
}

#[derive(Deserialize, Clone)]
pub struct Birth {
    pub id: String,
    /// Another id the same agent went by before: its name is this one's too.
    pub alias: Option<String>,
    /// When it was born, in epoch milliseconds.
    pub at: u64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// The hash the panel always used, FNV-1a the way JavaScript did it: a signed
/// xor and the product in a double, whose rounding is part of every name given.
fn hash(id: &str) -> usize {
    id.encode_utf16().fold(0x811c_9dc5_u32, |h, unit| {
        (f64::from((h ^ u32::from(unit)) as i32) * 16_777_619.0).rem_euclid(4_294_967_296.0) as u32
    }) as usize
}

/// The first name that is not taken, from the one the id points at on;
/// past the list, the same round again with " 2", " 3"...
fn pick(id: &str, taken: impl Fn(&str) -> bool) -> String {
    let list = names();
    let start = hash(id) % list.len();
    (1..)
        .flat_map(|round| (0..list.len()).map(move |i| (round, i)))
        .map(|(round, i)| {
            let name = list[(start + i) % list.len()];
            if round == 1 {
                name.to_string()
            } else {
                format!("{name} {round}")
            }
        })
        .find(|name| !taken(name))
        .unwrap_or_default()
}

fn is_id(id: &str) -> bool {
    (1..=80).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Names every birth, in order, keeping the names already given and every
/// field this version does not know. True when something was added.
fn give(
    root: &mut Map<String, Value>,
    session: &str,
    births: &[Birth],
) -> (BTreeMap<String, String>, bool) {
    root.entry("v").or_insert(json!(1));
    let slot = root.entry("agents").or_insert_with(|| json!({}));
    if !slot.is_object() {
        *slot = json!({});
    }
    let agents = slot.as_object_mut().expect("an object was just put there");
    let name_of = |agents: &Map<String, Value>, id: &str| {
        agents
            .get(id)?
            .get("name")?
            .as_str()
            .filter(|n| !n.is_empty())
            .map(str::to_string)
    };
    // Who has each name, read once: hundreds are born together in a file that
    // may hold tens of thousands, and every window waits for the lock.
    let mut owners: HashMap<String, Vec<(bool, Option<u64>)>> = HashMap::new();
    for a in agents.values() {
        if let Some(name) = a.get("name").and_then(Value::as_str) {
            owners.entry(name.to_string()).or_default().push((
                a.get("session").and_then(Value::as_str) == Some(session),
                a.get("at").and_then(Value::as_u64),
            ));
        }
    }
    let mut out = BTreeMap::new();
    let mut added = false;
    for birth in births.iter().filter(|b| is_id(&b.id)).take(MAX_ASKED) {
        if let Some(name) = name_of(agents, &birth.id) {
            out.insert(birth.id.clone(), name);
            continue;
        }
        let known = birth
            .alias
            .as_deref()
            .and_then(|alias| name_of(agents, alias));
        let name = known.unwrap_or_else(|| {
            pick(&birth.id, |name| {
                owners.get(name).is_some_and(|all| {
                    all.iter().any(|(mine, at)| {
                        *mine || at.is_some_and(|at| at.abs_diff(birth.at) < NEAR_MS)
                    })
                })
            })
        });
        agents.insert(
            birth.id.clone(),
            json!({ "name": name, "session": session, "at": birth.at }),
        );
        owners
            .entry(name.clone())
            .or_default()
            .push((true, Some(birth.at)));
        out.insert(birth.id.clone(), name);
        added = true;
    }
    (out, added)
}

/// Drops the oldest half once the file is near its ceiling, but for who has a
/// grade: a grade is given to a name, and is lost with it.
fn thin(root: &mut Map<String, Value>) {
    let Some(agents) = root.get_mut("agents").and_then(Value::as_object_mut) else {
        return;
    };
    let at = |a: &Value| a.get("at").and_then(Value::as_u64).unwrap_or(0);
    let mut ages: Vec<u64> = agents.values().map(at).collect();
    ages.sort_unstable();
    let Some(&middle) = ages.get(ages.len() / 2) else {
        return;
    };
    agents.retain(|_, a| at(a) >= middle || a.get(GRADED).is_some());
}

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
            Err(e) => return Err(format!("agent names lock: {e}")),
        }
    }
}

/// The root object of the file; one that is not an object is set aside.
fn read(dir: &Path) -> Result<Map<String, Value>, String> {
    let path = dir.join(FILE);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Map::new()),
        Err(e) => return Err(e.to_string()),
    };
    if bytes.iter().all(u8::is_ascii_whitespace) {
        return Ok(Map::new());
    }
    if let Ok(Value::Object(root)) = serde_json::from_slice(&bytes) {
        return Ok(root);
    }
    let aside = dir.join(format!("micah-agent-names.corrompido-{}.json", now_ms()));
    fs::rename(&path, aside).map_err(|e| e.to_string())?;
    Ok(Map::new())
}

/// The name of every birth asked, given now to the ones that had none.
pub fn claim(
    dir: &Path,
    session: &str,
    births: &[Birth],
) -> Result<BTreeMap<String, String>, String> {
    if !is_id(session) {
        return Err("agent names: invalid session".into());
    }
    let _writer = WRITER.lock().unwrap_or_else(PoisonError::into_inner);
    let _lock = lock(dir)?;
    let mut root = read(dir)?;
    let (out, added) = give(&mut root, session, births);
    if added {
        save(dir, &mut root)?;
    }
    Ok(out)
}

/// Writes the file back, unless a newer version of the app owns its shape.
fn save(dir: &Path, root: &mut Map<String, Value>) -> Result<(), String> {
    if root
        .get("v")
        .and_then(Value::as_f64)
        .is_some_and(|v| v > 1.0)
    {
        return Ok(());
    }
    let mut bytes = serde_json::to_vec(root).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_BYTES {
        thin(root);
        bytes = serde_json::to_vec(root).map_err(|e| e.to_string())?;
    }
    write_atomic(&dir.join(FILE), &bytes).map_err(|e| e.to_string())
}

/// Marks the agents of a session the host graded, by name in any case.
pub fn graded(dir: &Path, session: &str, names: &[String]) -> Result<(), String> {
    let _writer = WRITER.lock().unwrap_or_else(PoisonError::into_inner);
    let _lock = lock(dir)?;
    let mut root = read(dir)?;
    let mut marked = false;
    if let Some(agents) = root.get_mut("agents").and_then(Value::as_object_mut) {
        for a in agents.values_mut().filter_map(Value::as_object_mut) {
            let is = |key: &str| a.get(key).and_then(Value::as_str);
            if is("session") == Some(session)
                && !a.contains_key(GRADED)
                && is("name")
                    .is_some_and(|n| names.iter().any(|m| m.to_lowercase() == n.to_lowercase()))
            {
                a.insert(GRADED.into(), json!(true));
                marked = true;
            }
        }
    }
    if marked {
        save(dir, &mut root)?;
    }
    Ok(())
}

/// The names a session's agents already have, for whoever got one wrong.
/// Commands in the background have names too, and are not agents.
pub fn of_session(dir: &Path, session: &str) -> Vec<String> {
    let Some(Value::Object(agents)) = fs::read(dir.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|mut root| root.get_mut("agents").map(Value::take))
    else {
        return Vec::new();
    };
    let mut mine: Vec<(u64, String)> = agents
        .iter()
        .filter(|(id, a)| {
            !id.starts_with("task-") && a.get("session").and_then(Value::as_str) == Some(session)
        })
        .filter_map(|(_, a)| {
            Some((
                a.get("at").and_then(Value::as_u64).unwrap_or(0),
                a.get("name")?.as_str()?.to_string(),
            ))
        })
        .collect();
    // The newest first: the one being graded is almost always the last born.
    mine.sort_by(|a, b| b.cmp(a));
    mine.into_iter().map(|(_, name)| name).collect()
}

/// A temporary file beside the target, then a rename.
fn write_atomic(target: &Path, content: &[u8]) -> std::io::Result<()> {
    let parent = target.parent().ok_or(ErrorKind::InvalidInput)?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    tmp.write_all(content)?;
    tmp.as_file().sync_all()?;
    tmp.persist(target).map_err(|e| e.error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    const S: &str = "0a1b2c3d-1a2b-4c3d-8e4f-001122334455";
    const DAY: u64 = 86_400_000;

    fn born(id: &str, at: u64) -> Birth {
        Birth {
            id: id.into(),
            alias: None,
            at,
        }
    }

    /// Ids whose hash points at the same name.
    fn twins(count: usize) -> Vec<String> {
        let target = hash("task-bf3pipa8z") % 400;
        (0..)
            .map(|i| format!("task-t{i}"))
            .filter(|id| hash(id) % 400 == target)
            .take(count)
            .collect()
    }

    #[test]
    fn a_name_given_before_the_file_existed_stays() {
        let list = names();
        assert_eq!(list.len(), 400);
        for (id, name) in [
            ("task-b3v1qsprd", "Gunnar"),
            ("task-bf3pipa8z", "Yaw"),
            ("agent-a108bbe1ba96e7fd8", "Stefan"),
        ] {
            assert_eq!(list[hash(id) % 400], name);
        }
    }

    #[test]
    fn names_are_kept_when_others_end_and_when_the_app_reopens() {
        let tmp = tempfile::tempdir().unwrap();
        let ids = twins(3);
        let all: Vec<Birth> = ids.iter().map(|id| born(id, 5)).collect();
        let first = claim(tmp.path(), S, &all).unwrap();
        assert_eq!(first.values().collect::<HashSet<_>>().len(), 3);
        assert_eq!(first[&ids[0]], "Yaw");
        // The first is over: the ones left are asked alone, in another order.
        let left = claim(tmp.path(), S, &[all[2].clone(), all[1].clone()]).unwrap();
        assert_eq!(left[&ids[1]], first[&ids[1]]);
        assert_eq!(left[&ids[2]], first[&ids[2]]);
    }

    #[test]
    fn two_tabs_do_not_share_a_name_on_the_same_day() {
        let tmp = tempfile::tempdir().unwrap();
        let ids = twins(4);
        let one = claim(tmp.path(), S, &[born(&ids[0], DAY)]).unwrap();
        let near = claim(tmp.path(), "outra", &[born(&ids[1], DAY + 5)]).unwrap();
        let far = claim(tmp.path(), "outra", &[born(&ids[2], DAY * 9)]).unwrap();
        assert_ne!(one[&ids[0]], near[&ids[1]]);
        assert_eq!(far[&ids[2]], one[&ids[0]]);
        // In one conversation, never, however far apart.
        let late = claim(tmp.path(), S, &[born(&ids[3], DAY * 20)]).unwrap();
        assert_ne!(late[&ids[3]], one[&ids[0]]);
    }

    #[test]
    fn past_the_list_no_name_repeats_and_an_alias_keeps_it() {
        let tmp = tempfile::tempdir().unwrap();
        let many: Vec<Birth> = (0..900).map(|i| born(&format!("agent-{i}"), 5)).collect();
        let got = claim(tmp.path(), S, &many).unwrap();
        assert_eq!(got.values().collect::<HashSet<_>>().len(), 900);
        let renamed = Birth {
            id: "exec-novo".into(),
            alias: Some("agent-7".into()),
            at: 5,
        };
        assert_eq!(
            claim(tmp.path(), S, &[renamed]).unwrap()["exec-novo"],
            got["agent-7"]
        );
    }

    #[test]
    fn a_broken_file_is_set_aside_and_unknown_fields_stay() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join(FILE);
        fs::write(&path, "{\"v\":1,").unwrap();
        claim(tmp.path(), S, &[born("task-a", 5)]).unwrap();
        assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 3);
        let mut root: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        root["agents"]["task-a"]["nota"] = json!(9);
        fs::write(&path, root.to_string()).unwrap();
        claim(tmp.path(), S, &[born("task-b", 5), born("../x", 5)]).unwrap();
        let root: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(root["agents"]["task-a"]["nota"], 9);
        assert_eq!(root["agents"].as_object().unwrap().len(), 2);
        assert!(claim(tmp.path(), "../x", &[]).is_err());
    }

    #[test]
    fn a_session_lists_its_own_agents_the_newest_first_and_no_command() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(of_session(tmp.path(), S).is_empty());
        let got = claim(
            tmp.path(),
            S,
            &[born("agent-a", 5), born("agent-b", 9), born("task-c", 7)],
        )
        .unwrap();
        claim(tmp.path(), "outra", &[born("agent-d", 5)]).unwrap();
        assert_eq!(
            of_session(tmp.path(), S),
            [got["agent-b"].clone(), got["agent-a"].clone()]
        );
    }

    #[test]
    fn the_cut_of_the_file_keeps_who_has_a_grade() {
        let tmp = tempfile::tempdir().unwrap();
        let many: Vec<Birth> = (0..40).map(|i| born(&format!("agent-{i}"), i)).collect();
        let got = claim(tmp.path(), S, &many).unwrap();
        graded(tmp.path(), S, &[got["agent-3"].to_uppercase()]).unwrap();
        graded(tmp.path(), "outra", &[got["agent-4"].clone()]).unwrap();
        let mut root = read(tmp.path()).unwrap();
        thin(&mut root);
        let left = root["agents"].as_object().unwrap();
        assert_eq!(left.len(), 21);
        assert!(left.contains_key("agent-3") && !left.contains_key("agent-4"));
    }
}
