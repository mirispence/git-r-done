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

/// An Action on some of a Repo's changed files, by their paths from its root,
/// or on its Unfinished Merge as a whole.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FileAction {
    Stage { paths: Vec<String> },
    Unstage { paths: Vec<String> },
    /// Commits exactly these files, whatever else is staged, with this Commit
    /// Message. `untracked` names those of them git doesn't track yet: they
    /// are added first, as a commit can only name files git knows.
    Commit { paths: Vec<String>, untracked: Vec<String>, message: String },
    /// Finishes the Unfinished Merge of this kind: stages `stage` (the files
    /// with changes not yet staged), then commits everything staged with this
    /// Commit Message. git commits every file during one, never just some.
    Finish { merge: MergeKind, stage: Vec<String>, message: String },
    /// Abandons the Unfinished Merge of this kind, putting the branch back.
    Abort { merge: MergeKind },
}

impl FileAction {
    /// Why this Action can't run, if it can't. No files would make git act on
    /// every file; an empty Commit Message is refused by git anyway.
    pub fn validate(&self) -> Result<(), &'static str> {
        if let FileAction::Stage { paths } | FileAction::Unstage { paths } | FileAction::Commit { paths, .. } = self
            && paths.is_empty()
        {
            return Err("No files were chosen.");
        }
        if let FileAction::Commit { message, .. } | FileAction::Finish { message, .. } = self
            && message.trim().is_empty()
        {
            return Err("The Commit Message is empty.");
        }
        if let FileAction::Commit { paths, untracked, .. } = self
            && !untracked.iter().all(|u| paths.contains(u))
        {
            return Err("An untracked file to add is not one of the files to commit.");
        }
        Ok(())
    }

    /// The Unfinished Merge this Action acts on, if it acts on one.
    fn merge(&self) -> Option<MergeKind> {
        match self {
            FileAction::Finish { merge, .. } | FileAction::Abort { merge } => Some(*merge),
            _ => None,
        }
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
            // Naming no files commits all that is staged, as git requires here.
            FileAction::Finish { stage, message, .. } => {
                let commit = vec!["commit".into(), "-m".into(), message.clone()];
                if stage.is_empty() { vec![commit] } else { vec![step(&["add", "-A"], &[], stage), commit] }
            }
            FileAction::Abort { merge } => vec![vec![merge.name().into(), "--abort".into()]],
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
        && let Some(unfinished) = unfinished_merge(root)?
    {
        let name = unfinished.kind.name();
        return Err(StatusError::Refused {
            reason: format!(
                "A {name} is in progress, and git can't commit just some files during one.                  Nothing was changed. Commit again to finish the {name} with every changed file."
            ),
        });
    }
    if let Some(merge) = action.merge() {
        let name = merge.name();
        if unfinished_merge(root)?.map(|u| u.kind) != Some(merge) {
            return Err(StatusError::Refused { reason: format!("No {name} is in progress. Nothing was changed.") });
        }
        // Staging a conflicted file would mark it resolved, conflict markers and all.
        if let FileAction::Finish { .. } = action
            && let Some(file) = list_changes(root)?.into_iter().find(|f| f.change == Change::Conflicted)
        {
            return Err(StatusError::Refused {
                reason: format!(
                    "{} is still conflicted. Nothing was changed. Resolve the conflict and stage the file,                      then commit to finish the {name}.",
                    file.path
                ),
            });
        }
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

/// Which kind of Unfinished Merge is under way.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MergeKind {
    Merge,
    CherryPick,
    Revert,
}

impl MergeKind {
    /// Its git command, as the user knows it.
    pub fn name(self) -> &'static str {
        match self {
            MergeKind::Merge => "merge",
            MergeKind::CherryPick => "cherry-pick",
            MergeKind::Revert => "revert",
        }
    }

    /// The file git keeps while this kind is under way.
    fn head(self) -> &'static str {
        match self {
            MergeKind::Merge => "MERGE_HEAD",
            MergeKind::CherryPick => "CHERRY_PICK_HEAD",
            MergeKind::Revert => "REVERT_HEAD",
        }
    }
}

/// A merge, cherry-pick or revert git has started but not yet committed,
/// usually because of conflicts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnfinishedMerge {
    pub kind: MergeKind,
    /// The Commit Message git prepared (`MERGE_MSG`), without its comment lines.
    pub message: String,
}

/// The Repo's Unfinished Merge, if any. Reads local git only.
pub fn unfinished_merge(root: &Path) -> Result<Option<UnfinishedMerge>, StatusError> {
    if !is_repo_root(root) {
        return Err(StatusError::Missing { path: root.display().to_string() });
    }
    const KINDS: [MergeKind; 3] = [MergeKind::Merge, MergeKind::CherryPick, MergeKind::Revert];
    let mut args = vec!["rev-parse"];
    for name in KINDS.iter().map(|k| k.head()).chain(["MERGE_MSG"]) {
        args.extend(["--git-path", name]);
    }
    let output = git::run(root, &args)?;
    let files: Vec<_> = output.lines().map(|line| root.join(line)).collect();
    let Some(kind) = KINDS.into_iter().zip(&files).find(|(_, head)| head.is_file()).map(|(kind, _)| kind) else {
        return Ok(None);
    };
    let prepared = files.last().and_then(|msg| std::fs::read_to_string(msg).ok()).unwrap_or_default();
    let message = prepared.lines().filter(|line| !line.starts_with('#')).collect::<Vec<_>>().join("
");
    Ok(Some(UnfinishedMerge { kind, message: message.trim().to_string() }))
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
