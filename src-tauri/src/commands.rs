//! The commands the webview may call. Errors reach the UI as
//! `{ kind, message }` (typed in `src/lib/api.ts`).

use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;

use crate::actions::{self, Action, ActionRun};
use crate::branches::{self, BranchAction};
use crate::changes::{self, ChangedFile, FileAction, UnfinishedMerge};
use crate::git::GitError;
use crate::github::{self, GithubOwners, RemoteAction, RemoteInfo, valid_owner};
use crate::history::{self, HistoryAction};
use crate::pr_flow::{self, PrAction, PrInfo};
use crate::repo_list::{AddRepoError, AddScanRootError, Repo, RepoList, RepoSort, Settings, SetupDefaults, StateError, Theme};
use crate::repo_status::{RepoStatus, StatusError, read_status};
use crate::scan::{find_repos, find_repos_under, is_repo_root};
use crate::setup::{self, FolderFacts, GithubCheck, PlannedStep, SetupAnswers, SetupChecks, SetupRun};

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
            StatusError::Refused { .. } => Self { kind: "refused", message: e.to_string() },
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

/// Saves what Setup suggests for a GitHub repository it creates.
#[tauri::command]
pub fn set_setup_defaults(defaults: SetupDefaults, list: ListState<'_>) -> Result<Settings, UiError> {
    if defaults.owner.as_deref().is_some_and(|o| !valid_owner(o)) {
        return Err(UiError { kind: "invalid", message: "That is not a valid GitHub account or organization name.".into() });
    }
    let mut list = lock(&list);
    list.set_setup_defaults(defaults)?;
    Ok(list.settings())
}

/// The signed-in GitHub account and its organizations, asked of gh on a
/// worker thread, run in the user's home folder.
#[tauri::command]
pub async fn github_owners() -> Result<GithubOwners, UiError> {
    let dir = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(std::path::PathBuf::from);
    blocking(move || github::owners(&dir.unwrap_or_else(std::env::temp_dir))).await
}

/// How the Repo List is ordered.
#[tauri::command]
pub fn repo_sort(list: ListState<'_>) -> RepoSort {
    lock(&list).sort()
}

/// Saves how the Repo List is ordered.
#[tauri::command]
pub fn set_repo_sort(sort: RepoSort, list: ListState<'_>) -> Result<(), UiError> {
    Ok(lock(&list).set_sort(sort)?)
}

/// The colour theme: System, Light or Dark.
#[tauri::command]
pub fn theme(list: ListState<'_>) -> Theme {
    lock(&list).theme()
}

/// Saves the colour theme.
#[tauri::command]
pub fn set_theme(theme: Theme, list: ListState<'_>) -> Result<(), UiError> {
    Ok(lock(&list).set_theme(theme)?)
}

/// Whether the window is pinned above other windows.
#[tauri::command]
pub fn pinned(list: ListState<'_>) -> bool {
    lock(&list).pinned()
}

/// Pins the window above other windows, or unpins it, and saves the choice.
/// If it can't be saved the window is put back, so what shows matches what
/// the next start will do.
#[tauri::command]
pub fn set_pinned(pinned: bool, window: tauri::WebviewWindow, list: ListState<'_>) -> Result<(), UiError> {
    let mut list = lock(&list);
    window
        .set_always_on_top(pinned)
        .map_err(|e| UiError { kind: "window", message: e.to_string() })?;
    list.set_pinned(pinned).inspect_err(|_| {
        let _ = window.set_always_on_top(!pinned);
    })?;
    Ok(())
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

/// Now, in milliseconds since the Unix epoch.
fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// Claims `path` for an Action and, for a user-triggered one, updates its Last
/// Used. A Missing Repo is refused later, before it can count as used.
fn start_action<'a>(
    path: &str,
    user_triggered: bool,
    list: &ListState<'_>,
    busy: &'a BusyRepos,
) -> Result<Busy<'a>, UiError> {
    let claim = Busy::claim(busy, path)?;
    if user_triggered && is_repo_root(Path::new(path)) {
        lock(list).touch(path, now_ms())?;
    }
    Ok(claim)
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
    let _busy = start_action(&path, user_triggered, &list, &busy)?;
    Ok(blocking(move || actions::run(Path::new(&path), action)).await??)
}

/// A Repo's changed files, and its Unfinished Merge if any.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    files: Vec<ChangedFile>,
    unfinished: Option<UnfinishedMerge>,
}

/// A Repo's changed files and Unfinished Merge, read on a worker thread.
#[tauri::command]
pub async fn repo_changes(path: String) -> Result<Changes, UiError> {
    let read = move || -> Result<Changes, StatusError> {
        let root = Path::new(&path);
        Ok(Changes { files: changes::list_changes(root)?, unfinished: changes::unfinished_merge(root)? })
    };
    Ok(blocking(read).await??)
}

fn validate(action: &FileAction) -> Result<(), UiError> {
    action.validate().map_err(|message| UiError { kind: "invalid", message: message.into() })
}

/// The Command Preview of a file Action: each step's command line.
#[tauri::command]
pub fn file_action_commands(action: FileAction) -> Result<Vec<String>, UiError> {
    validate(&action)?;
    Ok(action.command_lines())
}

/// Runs a file Action (stage, unstage, commit, finish, abort) like `run_action`, always as
/// user-triggered. Returns a run per step that ran; a failed step stops the rest.
#[tauri::command]
pub async fn run_file_action(
    path: String,
    action: FileAction,
    list: ListState<'_>,
    busy: tauri::State<'_, BusyRepos>,
) -> Result<Vec<ActionRun>, UiError> {
    validate(&action)?;
    let _busy = start_action(&path, true, &list, &busy)?;
    Ok(blocking(move || changes::run_file_action(Path::new(&path), &action)).await??)
}

/// A Repo's local branches, read on a worker thread.
#[tauri::command]
pub async fn repo_branches(path: String) -> Result<Vec<String>, UiError> {
    Ok(blocking(move || branches::list_branches(Path::new(&path))).await??)
}

fn validate_branch(action: &BranchAction) -> Result<(), UiError> {
    action.validate().map_err(|message| UiError { kind: "invalid", message: message.into() })
}

/// The Command Preview of a Branch Action: each step's command line.
#[tauri::command]
pub fn branch_action_commands(action: BranchAction) -> Result<Vec<String>, UiError> {
    validate_branch(&action)?;
    Ok(action.command_lines())
}

/// Runs a Branch Action (create, switch, delete) like `run_file_action`.
/// Returns a run per step that ran; a failed step stops the rest.
#[tauri::command]
pub async fn run_branch_action(
    path: String,
    action: BranchAction,
    list: ListState<'_>,
    busy: tauri::State<'_, BusyRepos>,
) -> Result<Vec<ActionRun>, UiError> {
    validate_branch(&action)?;
    let _busy = start_action(&path, true, &list, &busy)?;
    Ok(blocking(move || branches::run_branch_action(Path::new(&path), &action)).await??)
}

fn validate_history(action: &HistoryAction) -> Result<(), UiError> {
    action.validate().map_err(|message| UiError { kind: "invalid", message: message.into() })
}

/// The Command Preview of a History Action: each step's command line.
#[tauri::command]
pub fn history_action_commands(action: HistoryAction) -> Result<Vec<String>, UiError> {
    validate_history(&action)?;
    Ok(action.command_lines())
}

/// Runs a History Action (log, stash, stash pop) like `run_file_action`.
/// Returns a run per step that ran; a failed step stops the rest.
#[tauri::command]
pub async fn run_history_action(
    path: String,
    action: HistoryAction,
    list: ListState<'_>,
    busy: tauri::State<'_, BusyRepos>,
) -> Result<Vec<ActionRun>, UiError> {
    validate_history(&action)?;
    let _busy = start_action(&path, true, &list, &busy)?;
    Ok(blocking(move || history::run_history_action(Path::new(&path), &action)).await??)
}

/// The Repo's Main Branch and latest Commit Message, read on a worker thread.
#[tauri::command]
pub async fn pr_info(path: String) -> Result<PrInfo, UiError> {
    Ok(blocking(move || pr_flow::pr_info(Path::new(&path))).await??)
}

fn validate_pr(action: &PrAction) -> Result<(), UiError> {
    action.validate().map_err(|message| UiError { kind: "invalid", message: message.into() })
}

/// The Command Preview of a PR flow Action on a Repo: each step's command
/// line. It names the Repo's Main Branch, so it is read on a worker thread.
#[tauri::command]
pub async fn pr_action_commands(path: String, action: PrAction) -> Result<Vec<String>, UiError> {
    validate_pr(&action)?;
    Ok(blocking(move || pr_flow::pr_action_commands(Path::new(&path), &action)).await??)
}

/// Runs a PR flow Action (Start Task Branch, Open PR, Back to main) like
/// `run_file_action`. Returns a run per step that ran; a failed step stops the rest.
#[tauri::command]
pub async fn run_pr_action(
    path: String,
    action: PrAction,
    list: ListState<'_>,
    busy: tauri::State<'_, BusyRepos>,
) -> Result<Vec<ActionRun>, UiError> {
    validate_pr(&action)?;
    let _busy = start_action(&path, true, &list, &busy)?;
    Ok(blocking(move || pr_flow::run_pr_action(Path::new(&path), &action)).await??)
}

/// Where a Repo's origin points on GitHub, and whether GitHub says it has
/// moved, read on a worker thread.
#[tauri::command]
pub async fn remote_info(path: String) -> Result<RemoteInfo, UiError> {
    Ok(blocking(move || github::remote_info(Path::new(&path))).await??)
}

fn validate_remote(action: &RemoteAction) -> Result<(), UiError> {
    action.validate().map_err(|message| UiError { kind: "invalid", message: message.into() })
}

/// The Command Preview of a Remote Action: each step's command line. It
/// names origin, so it is read on a worker thread.
#[tauri::command]
pub async fn remote_action_commands(path: String, action: RemoteAction) -> Result<Vec<String>, UiError> {
    validate_remote(&action)?;
    Ok(blocking(move || github::remote_action_commands(Path::new(&path), &action)).await??)
}

/// Runs a Remote Action (transfer to another owner, point origin elsewhere)
/// like `run_file_action`. Returns a run per step that ran; a failed step stops the rest.
#[tauri::command]
pub async fn run_remote_action(
    path: String,
    action: RemoteAction,
    list: ListState<'_>,
    busy: tauri::State<'_, BusyRepos>,
) -> Result<Vec<ActionRun>, UiError> {
    validate_remote(&action)?;
    let _busy = start_action(&path, true, &list, &busy)?;
    Ok(blocking(move || github::run_remote_action(Path::new(&path), &action)).await??)
}

/// The Setup checks of a folder, run on a worker thread. They change nothing.
#[tauri::command]
pub async fn setup_checks(path: String, list: ListState<'_>) -> Result<SetupChecks, UiError> {
    if !Path::new(&path).is_dir() {
        return Err(UiError { kind: "notAFolder", message: format!("{path} is not a folder") });
    }
    let defaults = lock(&list).setup_defaults();
    blocking(move || setup::run_checks(Path::new(&path), &defaults)).await
}

/// Whether `name` is free under `owner` on GitHub, asked with gh in the
/// folder being set up, on a worker thread.
#[tauri::command]
pub async fn setup_github_check(path: String, owner: Option<String>, name: String) -> Result<GithubCheck, UiError> {
    blocking(move || setup::check_github(Path::new(&path), owner.as_deref(), &name)).await
}

fn setup_plan_of(facts: &FolderFacts, answers: &SetupAnswers) -> Result<Vec<setup::SetupStep>, UiError> {
    setup::plan(facts, answers).map_err(|message| UiError { kind: "invalid", message })
}

/// The Setup plan for a folder, from what its checks found and the user's
/// answers, for the user to confirm: each step and its Command Preview.
#[tauri::command]
pub fn setup_plan(facts: FolderFacts, answers: SetupAnswers) -> Result<Vec<PlannedStep>, UiError> {
    Ok(setup::describe(&setup_plan_of(&facts, &answers)?))
}

/// What Setup did, and the Repo it made, once it is on the Repo List.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupDone {
    #[serde(flatten)]
    run: SetupRun,
    repo: Option<Repo>,
    /// Why the Repo couldn't join the Repo List, though Setup succeeded.
    list_error: Option<String>,
}

/// Runs the Setup plan on a worker thread, stopping at the first failure
/// with nothing undone. On success the folder joins the Repo List, Last Used now.
#[tauri::command]
pub async fn run_setup(
    path: String,
    facts: FolderFacts,
    answers: SetupAnswers,
    list: ListState<'_>,
    busy: tauri::State<'_, BusyRepos>,
) -> Result<SetupDone, UiError> {
    let steps = setup_plan_of(&facts, &answers)?;
    if !Path::new(&path).is_dir() {
        return Err(UiError { kind: "notAFolder", message: format!("{path} is not a folder") });
    }
    let _busy = Busy::claim(&busy, &path)?;
    let folder = path.clone();
    // Re-read under the claim: what was confirmed must still be what runs.
    let run = blocking(move || {
        let folder = Path::new(&folder);
        setup::recheck(folder, &facts).map(|()| setup::run_plan(folder, &steps))
    })
    .await?
    .map_err(|message| UiError { kind: "changed", message })?;
    let (mut repo, mut list_error) = (None, None);
    if run.ok {
        let mut list = lock(&list);
        match list.add(Path::new(&path)) {
            Ok(added) => {
                if let Err(e) = list.touch(&added.path, now_ms()) {
                    list_error = Some(e.to_string());
                }
                repo = Some(added);
            }
            Err(e) => list_error = Some(e.to_string()),
        }
    }
    Ok(SetupDone { run, repo, list_error })
}

/// The path the app was launched with, once: a later call returns `None`
/// until another launch hands one over.
#[tauri::command]
pub fn take_launch_path(launch: tauri::State<'_, crate::launch::LaunchPath>) -> Option<String> {
    launch.lock().expect("launch path lock").take()
}
