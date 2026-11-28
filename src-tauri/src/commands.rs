//! The commands the webview may call. Errors reach the UI as
//! `{ kind, message }` (typed in `src/lib/api.ts`).

use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use serde::Serialize;

use crate::git::GitError;
use crate::repo_list::{AddRepoError, AddScanRootError, ListedRepo, Repo, RepoList, Settings, StateError, check_missing};
use crate::repo_status::{RepoStatus, read_status};
use crate::scan::{find_repos, find_repos_under};

pub type AppRepoList = Mutex<RepoList>;
type ListState<'a> = tauri::State<'a, AppRepoList>;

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

impl From<AddScanRootError> for UiError {
    fn from(e: AddScanRootError) -> Self {
        match e {
            AddScanRootError::NotAFolder { .. } => Self { kind: "notAFolder", message: e.to_string() },
            AddScanRootError::State(e) => e.into(),
        }
    }
}

impl From<GitError> for UiError {
    fn from(e: GitError) -> Self {
        Self { kind: "git", message: e.to_string() }
    }
}

fn lock<'a>(list: &'a ListState<'_>) -> MutexGuard<'a, RepoList> {
    list.lock().expect("repo list lock")
}

/// Runs disk or git work on a worker thread, so it never blocks the window.
async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, UiError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| UiError { kind: "internal", message: e.to_string() })
}

/// The list with each Repo's Missing state. The folders are checked on a
/// worker thread from a copy, so a slow drive holds neither the window nor
/// the list lock.
async fn listed(repos: Vec<Repo>) -> Result<Vec<ListedRepo>, UiError> {
    blocking(move || check_missing(repos)).await
}

#[tauri::command]
pub async fn list_repos(list: ListState<'_>) -> Result<Vec<ListedRepo>, UiError> {
    let repos = lock(&list).repos().to_vec();
    listed(repos).await
}

#[tauri::command]
pub fn add_repo(path: String, list: ListState<'_>) -> Result<Repo, UiError> {
    Ok(lock(&list).add(Path::new(&path))?)
}

/// Removes a Repo from the list (never its files); returns the new list.
#[tauri::command]
pub async fn remove_repo(path: String, list: ListState<'_>) -> Result<Vec<ListedRepo>, UiError> {
    let repos = {
        let mut list = lock(&list);
        list.remove(&path)?;
        list.repos().to_vec()
    };
    listed(repos).await
}

/// Saves a Scan Root and lists the Repos under it; returns the new list. The
/// list is unlocked while the disk is walked.
#[tauri::command]
pub async fn add_scan_root(path: String, list: ListState<'_>) -> Result<Vec<ListedRepo>, UiError> {
    let root = lock(&list).add_scan_root(Path::new(&path))?;
    let found = blocking(move || find_repos(&root)).await?;
    let repos = {
        let mut list = lock(&list);
        list.add_found(&found)?;
        list.repos().to_vec()
    };
    listed(repos).await
}

/// Rescans every Scan Root; returns the new list.
#[tauri::command]
pub async fn rescan(list: ListState<'_>) -> Result<Vec<ListedRepo>, UiError> {
    let roots = lock(&list).scan_roots();
    let found = blocking(move || find_repos_under(&roots)).await?;
    let repos = {
        let mut list = lock(&list);
        list.add_found(&found)?;
        list.repos().to_vec()
    };
    listed(repos).await
}

#[tauri::command]
pub fn settings(list: ListState<'_>) -> Settings {
    lock(&list).settings()
}

#[tauri::command]
pub fn unexclude_repo(path: String, list: ListState<'_>) -> Result<Settings, UiError> {
    let mut list = lock(&list);
    list.unexclude(&path)?;
    Ok(list.settings())
}

#[tauri::command]
pub fn remove_scan_root(path: String, list: ListState<'_>) -> Result<Settings, UiError> {
    let mut list = lock(&list);
    list.remove_scan_root(&path)?;
    Ok(list.settings())
}

/// Reads one Repo's Repo Status, so a slow Repo never blocks the window or
/// the other Repos.
#[tauri::command]
pub async fn repo_status(path: String) -> Result<RepoStatus, UiError> {
    Ok(blocking(move || read_status(Path::new(&path))).await??)
}
