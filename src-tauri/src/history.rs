//! History Actions on a Repo: the log of recent commits, stash and stash pop.

use std::path::Path;

use serde::Deserialize;

use crate::actions::{ActionRun, command_line, run_step};
use crate::branches::stash_top;
use crate::git;
use crate::repo_status::StatusError;
use crate::scan::is_repo_root;

/// The most commits a Log lists.
pub const MAX_LOG_COUNT: u32 = 500;

/// What each Log line holds, tab-separated: abbreviated hash, author,
/// relative date, then the Commit Message's subject (last, as it may hold tabs).
const LOG_FORMAT: &str = "--format=%h%x09%an%x09%ar%x09%s";

/// An Action on a Repo's history or its stash.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum HistoryAction {
    /// Lists the current branch's last `count` commits, newest first.
    Log { count: u32 },
    /// Stashes uncommitted changes, untracked files included.
    Stash,
    /// Restores the latest stash and drops it; git keeps it if it conflicts.
    StashPop,
}

impl HistoryAction {
    /// Why this Action can't run, if it can't.
    pub fn validate(&self) -> Result<(), &'static str> {
        match self {
            HistoryAction::Log { count } if !(1..=MAX_LOG_COUNT).contains(count) => {
                Err("The log lists between 1 and 500 commits.")
            }
            _ => Ok(()),
        }
    }

    /// The git arguments of each step, run in order.
    fn steps(&self) -> Vec<Vec<String>> {
        let step = |args: &[&str]| args.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        match self {
            HistoryAction::Log { count } => vec![step(&["log", &format!("--max-count={count}"), LOG_FORMAT])],
            HistoryAction::Stash => vec![step(&["stash", "push", "--include-untracked"])],
            HistoryAction::StashPop => vec![step(&["stash", "pop"])],
        }
    }

    /// The Command Preview: each step's exact command line.
    pub fn command_lines(&self) -> Vec<String> {
        self.steps().iter().map(|args| command_line(args)).collect()
    }
}

/// Whether HEAD points at a commit; not so before the first one.
fn has_commits(root: &Path) -> bool {
    git::run(root, &["rev-parse", "-q", "--verify", "HEAD"]).is_ok()
}

/// The files left conflicted (unmerged), by their paths from the Repo's root.
fn conflicted_files(root: &Path) -> Vec<String> {
    let output = git::run(root, &["diff", "--name-only", "-z", "--diff-filter=U"]).unwrap_or_default();
    output.split('\0').filter(|p| !p.is_empty()).map(str::to_owned).collect()
}

/// Runs `action` on the Repo at `root`, one step at a time; a failed step
/// stops the rest. Returns a run per step that ran. Failures are explained
/// from the Repo's state, not git's message, which other locales translate.
pub fn run_history_action(root: &Path, action: &HistoryAction) -> Result<Vec<ActionRun>, StatusError> {
    if !is_repo_root(root) {
        return Err(StatusError::Missing { path: root.display().to_string() });
    }
    let stash_before = stash_top(root);
    // git won't apply a stash over unresolved conflicts, so any found after a
    // failed pop are the pop's own only if there were none before it.
    let conflicted_before = matches!(action, HistoryAction::StashPop) && !conflicted_files(root).is_empty();
    let mut runs: Vec<ActionRun> = Vec::new();
    for args in action.steps() {
        let run = run_step(root, &args)?;
        let ok = run.ok;
        runs.push(run);
        if !ok {
            break;
        }
    }
    let Some(run) = runs.last_mut().filter(|r| !r.ok) else {
        return Ok(runs);
    };
    run.explanation = match action {
        HistoryAction::Log { .. } if !has_commits(root) => {
            Some("This branch has no commits yet, so there is no history to show.".into())
        }
        HistoryAction::StashPop if stash_before.is_none() => Some("There is nothing stashed to pop.".into()),
        HistoryAction::StashPop if conflicted_before => Some(
            "The stash can't be popped while files have unresolved conflicts. Nothing was applied and the stash \
             is untouched. Resolve the conflicts and stage each file, then pop again."
                .into(),
        ),
        HistoryAction::StashPop => {
            let conflicted = conflicted_files(root);
            (!conflicted.is_empty()).then(|| {
                format!(
                    "The stash conflicts with your changes in {}. The stash was kept, not dropped. Resolve the \
                     conflicts and stage each file, then drop the stash by hand (git stash drop) once you are done.",
                    conflicted.join(", ")
                )
            })
        }
        _ => None,
    };
    Ok(runs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn previews_each_history_action() {
        assert_eq!(
            HistoryAction::Log { count: 20 }.command_lines(),
            ["git log --max-count=20 '--format=%h%x09%an%x09%ar%x09%s'"]
        );
        assert_eq!(HistoryAction::Stash.command_lines(), ["git stash push --include-untracked"]);
        assert_eq!(HistoryAction::StashPop.command_lines(), ["git stash pop"]);
    }

    #[test]
    fn refuses_a_log_of_no_commits_or_too_many() {
        assert!(HistoryAction::Log { count: 0 }.validate().is_err());
        assert!(HistoryAction::Log { count: MAX_LOG_COUNT + 1 }.validate().is_err());
        assert!(HistoryAction::Log { count: 1 }.validate().is_ok());
        assert!(HistoryAction::Log { count: MAX_LOG_COUNT }.validate().is_ok());
        assert!(HistoryAction::StashPop.validate().is_ok());
    }

    #[test]
    fn reads_history_actions_as_the_ui_sends_them() {
        let read = |json: &str| serde_json::from_str::<HistoryAction>(json).unwrap();
        assert_eq!(read(r#"{"kind":"log","count":20}"#), HistoryAction::Log { count: 20 });
        assert_eq!(read(r#"{"kind":"stash"}"#), HistoryAction::Stash);
        assert_eq!(read(r#"{"kind":"stashPop"}"#), HistoryAction::StashPop);
    }
}
