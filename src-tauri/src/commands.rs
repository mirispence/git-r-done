//! The commands the webview may call. Errors reach the UI as
//! `{ kind, message }` (typed in `src/lib/api.ts`).

use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;

use crate::actions::{self, Action, ActionRun};
use crate::git::GitError;
use crate::repo_list::{AddRepoError, AddScanRootError, Repo, RepoList, Settings, StateError};
use crate::repo_status::{RepoStatus, StatusError, read_status};
use crate::scan::{find_repos, find_repos_under, is_repo_root};

pub type AppRepoList = Mutex<RepoList>;
type ListState<'a> = tauri::State<'a, AppRepoList>;

/// The Repos with an Action running, so each Repo runs one at a time.
pub type BusyRepos = Mutex<HashSet<String>>;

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

impl From<StatusError> for UiError {
    fn from(e: StatusError) -> Self {
        match e {
            StatusError::Missing { .. } => Self { kind: "missing", message: e.to_string() },
            StatusError::Git(e) => e.into(),
        }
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

/// The saved list. It touches no disk: whether each Repo is Missing comes
/// with its Repo Status, so one slow folder never holds up the others.
#[tauri::command]
pub fn list_repos(list: ListState<'_>) -> Vec<Repo> {
    lock(&list).repos().to_vec()
}

#[tauri::command]
pub fn add_repo(path: String, list: ListState<'_>) -> Result<Repo, UiError> {
    Ok(lock(&list).add(Path::new(&path))?)
}

/// Removes a Repo from the list (never its files); returns the new list.
#[tauri::command]
pub fn remove_repo(path: String, list: ListState<'_>) -> Result<Vec<Repo>, UiError> {
    let mut list = lock(&list);
    list.remove(&path)?;
    Ok(list.repos().to_vec())
}

/// Saves a Scan Root and lists the Repos under it; returns the new list. The
/// list is unlocked while the disk is walked.
#[tauri::command]
pub async fn add_scan_root(path: String, list: ListState<'_>) -> Result<Vec<Repo>, UiError> {
    let root = lock(&list).add_scan_root(Path::new(&path))?;
    let found = blocking(move || find_repos(&root)).await?;
    let mut list = lock(&list);
    list.add_found(&found)?;
    Ok(list.repos().to_vec())
}

/// Rescans every Scan Root; returns the new list.
#[tauri::command]
pub async fn rescan(list: ListState<'_>) -> Result<Vec<Repo>, UiError> {
    let roots = lock(&list).scan_roots();
    let found = blocking(move || find_repos_under(&roots)).await?;
    let mut list = lock(&list);
    list.add_found(&found)?;
    Ok(list.repos().to_vec())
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

/// Reads one Repo's Repo Status, or reports it Missing, on its own worker
/// thread, so a slow Repo never blocks the window or the other Repos.
#[tauri::command]
pub async fn repo_status(path: String) -> Result<RepoStatus, UiError> {
    Ok(blocking(move || read_status(Path::new(&path))).await??)
}

/// The Command Preview for every Action.
#[tauri::command]
pub fn action_commands() -> BTreeMap<Action, String> {
    [Action::Fetch, Action::Pull, Action::Push].into_iter().map(|a| (a, a.command_line())).collect()
}

/// Marks a Repo busy until dropped.
struct Busy<'a> {
    repos: &'a BusyRepos,
    path: String,
}

impl<'a> Busy<'a> {
    fn claim(repos: &'a BusyRepos, path: &str) -> Result<Self, UiError> {
        if !repos.lock().expect("busy lock").insert(path.to_owned()) {
            return Err(UiError { kind: "busy", message: format!("An Action is already running on {path}") });
        }
        Ok(Self { repos, path: path.to_owned() })
    }
}

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.repos.lock().expect("busy lock").remove(&self.path);
    }
}

/// Runs an Action on a Repo on a worker thread; different Repos run in
/// parallel, one Repo runs one Action at a time. A user-triggered Action
/// updates the Repo's Last Used; a background one (Fetch all) does not.
#[tauri::command]
pub async fn run_action(
    path: String,
    action: Action,
    user_triggered: bool,
    list: ListState<'_>,
    busy: tauri::State<'_, BusyRepos>,
) -> Result<ActionRun, UiError> {
    let _busy = Busy::claim(&busy, &path)?;
    // A Missing Repo is refused before it can count as used.
    if user_triggered && is_repo_root(Path::new(&path)) {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
        lock(&list).touch(&path, now)?;
    }
    Ok(blocking(move || actions::run(Path::new(&path), action)).await??)
}
