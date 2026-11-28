//! The commands the webview may call. Errors reach the UI as
//! `{ kind, message }` (typed in `src/lib/api.ts`).

use std::path::Path;
use std::sync::Mutex;

use serde::Serialize;

use crate::git::GitError;
use crate::repo_list::{AddRepoError, Repo, RepoList, StateError};
use crate::repo_status::{RepoStatus, read_status};

pub type AppRepoList = Mutex<RepoList>;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiError {
    kind: &'static str,
    message: String,
}

impl From<StateError> for UiError {
    fn from(e: StateError) -> Self {
        Self { kind: "state", message: e.to_string() }
    }
}

impl From<AddRepoError> for UiError {
    fn from(e: AddRepoError) -> Self {
        match e {
            AddRepoError::NotARepoRoot { .. } => Self { kind: "notARepoRoot", message: e.to_string() },
            AddRepoError::State(e) => e.into(),
        }
    }
}

#[tauri::command]
pub fn list_repos(list: tauri::State<'_, AppRepoList>) -> Vec<Repo> {
    list.lock().expect("repo list lock").repos().to_vec()
}

#[tauri::command]
pub fn add_repo(path: String, list: tauri::State<'_, AppRepoList>) -> Result<Repo, UiError> {
    Ok(list.lock().expect("repo list lock").add(Path::new(&path))?)
}

impl From<GitError> for UiError {
    fn from(e: GitError) -> Self {
        Self { kind: "git", message: e.to_string() }
    }
}

/// Reads one Repo's Repo Status on a worker thread, so a slow Repo never
/// blocks the window or the other Repos.
#[tauri::command]
pub async fn repo_status(path: String) -> Result<RepoStatus, UiError> {
    tauri::async_runtime::spawn_blocking(move || read_status(Path::new(&path)))
        .await
        .map_err(|e| UiError { kind: "git", message: e.to_string() })?
        .map_err(UiError::from)
}
