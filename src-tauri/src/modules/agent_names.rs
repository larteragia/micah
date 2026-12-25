//! The panel's way to the names of the agents (crate `micah-agent-names`).

use std::collections::BTreeMap;

use micah_agent_names::{claim, Birth};
use tauri::Manager;

#[tauri::command]
pub async fn agent_names_claim(
    app: tauri::AppHandle,
    session: String,
    births: Vec<Birth>,
) -> Result<BTreeMap<String, String>, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || claim(&dir, &session, &births))
        .await
        .map_err(|e| e.to_string())?
}
