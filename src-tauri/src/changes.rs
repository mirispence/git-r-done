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
    /// `queued` (as the Unfinished Merge says) then carries on with the
    /// commits queued after this one.
    Finish { merge: MergeKind, stage: Vec<String>, message: String, queued: bool },
    /// Abandons the Unfinished Merge of this kind, putting the branch back.
    Abort { merge: MergeKind },
    /// Skips the commit under way in a cherry-pick or revert of this kind: it
    /// is not applied, and any commits queued after it carry on. A merge has
    /// no commit to skip.
    Skip { merge: MergeKind },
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
        if let FileAction::Skip { merge: MergeKind::Merge } = self {
            return Err("A merge has no commit to skip.");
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
            // Naming no files commits all that is staged, as git requires here.
            FileAction::Finish { merge, stage, message, queued } => {
                let mut steps = Vec::new();
                if !stage.is_empty() {
                    steps.push(step(&["add", "-A"], &[], stage));
                }
                steps.push(vec!["commit".into(), "-m".into(), message.clone()]);
                if *queued {
                    steps.push(vec![merge.name().into(), "--continue".into()]);
                }
                steps
            }
            FileAction::Abort { merge } => vec![vec![merge.name().into(), "--abort".into()]],
            FileAction::Skip { merge } => vec![vec![merge.name().into(), "--skip".into()]],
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
    let refuse = |reason: String| Err(StatusError::Refused { reason });
    let unfinished = unfinished_merge(root)?;
    match (action, &unfinished) {
        (FileAction::Commit { .. }, Some(u)) => {
            let name = u.kind.name();
            return refuse(format!(
                "A {name} is in progress, and git can't commit just some files during one. \
                 Nothing was changed. Commit again to finish the {name} with every changed file."
            ));
        }
        (FileAction::Skip { merge: MergeKind::Merge }, _) => {
            return refuse("A merge has no commit to skip. Nothing was changed.".into());
        }
        (FileAction::Finish { merge, .. } | FileAction::Abort { merge } | FileAction::Skip { merge }, u) if u.as_ref().map(|u| u.kind) != Some(*merge) => {
            return refuse(format!("No {} is in progress. Nothing was changed.", merge.name()));
        }
        (FileAction::Finish { merge, queued, .. }, Some(u)) => {
            let name = merge.name();
            if *queued != u.queued {
                return refuse(format!("The {name} has changed since it was read. Nothing was changed. Try again."));
            }
            // Staging a conflicted file would mark it resolved, conflict markers and all.
            if let Some(file) = list_changes(root)?.into_iter().find(|f| f.change == Change::Conflicted) {
                return refuse(format!(
                    "{} is still conflicted. Nothing was changed. Resolve the conflict and stage the file, \
                     then commit to finish the {name}.",
                    file.path
                ));
            }
        }
        _ => {}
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
    /// The commit being merged, picked or reverted. A queued cherry-pick or
    /// revert moves on to the next one once this one is finished.
    pub commit: String,
    /// The Commit Message git prepared (`MERGE_MSG`), without the list of conflicts git adds.
    pub message: String,
    /// Whether more commits are queued after this one: a cherry-pick or revert
    /// of several commits, which finishing carries on with.
    pub queued: bool,
}

/// The Repo's Unfinished Merge, if any. Reads local git only.
pub fn unfinished_merge(root: &Path) -> Result<Option<UnfinishedMerge>, StatusError> {
    if !is_repo_root(root) {
        return Err(StatusError::Missing { path: root.display().to_string() });
    }
    const KINDS: [MergeKind; 3] = [MergeKind::Merge, MergeKind::CherryPick, MergeKind::Revert];
    let mut args = vec!["rev-parse", "--git-path", "MERGE_MSG", "--git-path", "sequencer/todo"];
    for kind in KINDS {
        args.extend(["--git-path", kind.head()]);
    }
    let output = git::run(root, &args)?;
    let mut files = output.lines().map(|line| root.join(line));
    let (Some(prepared), Some(todo)) = (files.next(), files.next()) else {
        return Ok(None);
    };
    let Some((kind, commit)) =
        KINDS.into_iter().zip(files).find_map(|(kind, head)| Some((kind, std::fs::read_to_string(head).ok()?)))
    else {
        return Ok(None);
    };
    let commit = commit.lines().next().unwrap_or_default().to_string();
    let prepared = std::fs::read_to_string(prepared).unwrap_or_default();
    let message = without_conflicts(&prepared, &comment_prefix(root));
    // git keeps a to-do list only for a cherry-pick or revert of several commits.
    let queued = kind != MergeKind::Merge && todo.is_file();
    Ok(Some(UnfinishedMerge { kind, commit, message, queued }))
}

/// What starts a comment line in a Commit Message git prepares:
/// `core.commentString`, else `core.commentChar`, else `#`. (With `auto`,
/// git picks a character per message, so `#` is a guess.)
fn comment_prefix(root: &Path) -> String {
    let setting = |key: &str| git::run(root, &["config", "--get", key]).ok().map(|v| v.trim_end().to_string());
    match setting("core.commentString").or_else(|| setting("core.commentChar")) {
        Some(prefix) if !prefix.is_empty() && prefix != "auto" => prefix,
        _ => "#".into(),
    }
}

/// `message` without the list of conflicts git appends to it: a comment line
/// `Conflicts:`, then a comment line per file. Any other line, even one that
/// starts like a comment, is the message's own text.
fn without_conflicts(message: &str, prefix: &str) -> String {
    let heading = format!("{prefix} Conflicts:");
    let lines: Vec<&str> = message.lines().collect();
    let listed = |line: &&str| line.trim().is_empty() || line.trim_end() == prefix || line.starts_with(&format!("{prefix}\t"));
    let kept = match lines.iter().rposition(|line| line.trim_end() == heading) {
        Some(at) if lines[at + 1..].iter().all(listed) => at,
        _ => lines.len(),
    };
    lines[..kept].join("\n").trim().to_string()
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
