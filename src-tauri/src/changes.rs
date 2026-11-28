//! A Repo's changed files, and the Actions that stage, unstage and commit them.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::actions::{ActionRun, command_line, run_step};
use crate::git;
use crate::repo_status::StatusError;
use crate::scan::is_repo_root;

/// How a file differs from the last commit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Change {
    Modified,
    Added,
    Deleted,
    Renamed,
    Copied,
    Untracked,
    Conflicted,
}

/// One changed file, by its path from the Repo's root.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    pub path: String,
    /// The path a renamed or copied file came from.
    pub orig_path: Option<String>,
    pub change: Change,
    /// Whether some of the change is staged.
    pub staged: bool,
    /// Whether some of the change is not staged (always, for untracked files).
    pub unstaged: bool,
}

/// An Action on some of a Repo's changed files, by their paths from its root.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FileAction {
    Stage { paths: Vec<String> },
    Unstage { paths: Vec<String> },
    /// Commits exactly these files, whatever else is staged, with this Commit
    /// Message. `untracked` names those of them git doesn't track yet: they
    /// are added first, as a commit can only name files git knows.
    Commit { paths: Vec<String>, untracked: Vec<String>, message: String },
}

impl FileAction {
    /// Why this Action can't run, if it can't. No files would make git act on
    /// every file; an empty Commit Message is refused by git anyway.
    pub fn validate(&self) -> Result<(), &'static str> {
        let (FileAction::Stage { paths } | FileAction::Unstage { paths } | FileAction::Commit { paths, .. }) = self;
        if paths.is_empty() {
            return Err("No files were chosen.");
        }
        if let FileAction::Commit { paths, untracked, message } = self {
            if message.trim().is_empty() {
                return Err("The Commit Message is empty.");
            }
            if !untracked.iter().all(|u| paths.contains(u)) {
                return Err("An untracked file to add is not one of the files to commit.");
            }
        }
        Ok(())
    }

    /// The git arguments of each step, run in order. Paths are taken
    /// literally (`--literal-pathspecs`), so `[id].tsx` is just a file name.
    fn steps(&self) -> Vec<Vec<String>> {
        let step = |command: &[&str], extra: &[&str], paths: &[String]| {
            let mut args: Vec<String> = ["--literal-pathspecs"].iter().chain(command).chain(extra).map(|s| s.to_string()).collect();
            args.push("--".into());
            args.extend(paths.iter().cloned());
            args
        };
        match self {
            FileAction::Stage { paths } => vec![step(&["add", "-A"], &[], paths)],
            FileAction::Unstage { paths } => vec![step(&["reset", "-q"], &[], paths)],
            // Naming the files commits only them, deletions and renames
            // included, and leaves other staged files be. Only untracked
            // files need adding first: an already-staged deletion is in
            // neither the index nor the folder, so `git add` would reject it.
            FileAction::Commit { paths, untracked, message } => {
                let commit = step(&["commit", "-m"], &[message], paths);
                if untracked.is_empty() { vec![commit] } else { vec![step(&["add"], &[], untracked), commit] }
            }
        }
    }

    /// The Command Preview: each step's exact command line.
    pub fn command_lines(&self) -> Vec<String> {
        self.steps().iter().map(|args| command_line(args)).collect()
    }
}

/// Runs `action` on the Repo at `root`, one step at a time; a failed step
/// stops the rest. Returns a run per step that ran.
pub fn run_file_action(root: &Path, action: &FileAction) -> Result<Vec<ActionRun>, StatusError> {
    if !is_repo_root(root) {
        return Err(StatusError::Missing { path: root.display().to_string() });
    }
    if let FileAction::Commit { .. } = action
        && let Some(operation) = unfinished_operation(root)
    {
        return Err(StatusError::Refused {
            reason: format!(
                "A {operation} is in progress, and git can't commit just some files during one.                  Nothing was changed. Finish the {operation} by hand (git commit), or abort it."
            ),
        });
    }
    let mut runs = Vec::new();
    for args in action.steps() {
        let run = run_step(root, &args)?;
        let ok = run.ok;
        runs.push(run);
        if !ok {
            break;
        }
    }
    Ok(runs)
}

/// The merge, cherry-pick or revert under way in the Repo, if any: git
/// refuses a commit of named files during one.
fn unfinished_operation(root: &Path) -> Option<&'static str> {
    [("MERGE_HEAD", "merge"), ("CHERRY_PICK_HEAD", "cherry-pick"), ("REVERT_HEAD", "revert")]
        .into_iter()
        .find(|(head, _)| git::run(root, &["rev-parse", "-q", "--verify", head]).is_ok())
        .map(|(_, operation)| operation)
}

/// Lists the changed files of the Repo at `root`, untracked ones included
/// (an untracked folder shows as one entry). Reads local git only.
pub fn list_changes(root: &Path) -> Result<Vec<ChangedFile>, StatusError> {
    if !is_repo_root(root) {
        return Err(StatusError::Missing { path: root.display().to_string() });
    }
    let output = git::run(root, &["--no-optional-locks", "status", "--porcelain=v2", "-z", "--untracked-files=normal"])?;
    Ok(parse_changes(&output))
}

/// Parses `git status --porcelain=v2 -z` output.
fn parse_changes(output: &str) -> Vec<ChangedFile> {
    let mut files = Vec::new();
    let mut entries = output.split('\0');
    while let Some(entry) = entries.next() {
        // The path is the last field and may itself hold spaces.
        let fields = |count: usize| -> Option<Vec<&str>> {
            let fields: Vec<&str> = entry.splitn(count, ' ').collect();
            (fields.len() == count).then_some(fields)
        };
        let file = match entry.split(' ').next() {
            Some("1") => match fields(9) {
                Some(f) => tracked(f[1], f[8], None),
                None => continue,
            },
            Some("2") => match fields(10) {
                Some(f) => tracked(f[1], f[9], entries.next()),
                None => continue,
            },
            Some("u") => ChangedFile {
                path: match fields(11) {
                    Some(f) => f[10].into(),
                    None => continue,
                },
                orig_path: None,
                change: Change::Conflicted,
                staged: false,
                unstaged: true,
            },
            Some("?") => untracked(&entry[2..]),
            _ => continue,
        };
        files.push(file);
    }
    files
}

/// An ordinary (`1`) or renamed/copied (`2`) entry with status letters `xy`:
/// the index's change, then the working tree's, `.` meaning none.
fn tracked(xy: &str, path: &str, orig_path: Option<&str>) -> ChangedFile {
    let (index, worktree) = {
        let mut letters = xy.chars();
        (letters.next().unwrap_or('.'), letters.next().unwrap_or('.'))
    };
    let letter = if index != '.' { index } else { worktree };
    let change = match letter {
        'A' => Change::Added,
        'D' => Change::Deleted,
        'R' => Change::Renamed,
        'C' => Change::Copied,
        _ => Change::Modified,
    };
    ChangedFile {
        path: path.into(),
        orig_path: orig_path.map(Into::into),
        change,
        staged: index != '.',
        unstaged: worktree != '.',
    }
}

fn untracked(path: &str) -> ChangedFile {
    ChangedFile { path: path.into(), orig_path: None, change: Change::Untracked, staged: false, unstaged: true }
}
