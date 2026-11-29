//! A Repo's local branches, and the Branch Actions that create, switch to and
//! delete them.

use std::path::Path;

use serde::Deserialize;

use crate::actions::{ActionRun, command_line, run_step};
use crate::git;
use crate::repo_status::StatusError;
use crate::scan::is_repo_root;

/// The Repo's local branches, by name, in git's order (alphabetical). The
/// name is the ref less `refs/heads/`, never `heads/x` as when a tag shares it.
pub fn list_branches(root: &Path) -> Result<Vec<String>, StatusError> {
    if !is_repo_root(root) {
        return Err(StatusError::Missing { path: root.display().to_string() });
    }
    let output = git::run(root, &["for-each-ref", "--format=%(refname:strip=2)", "refs/heads/"])?;
    Ok(output.lines().filter(|l| !l.is_empty()).map(str::to_owned).collect())
}

/// An Action on one of a Repo's local branches.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BranchAction {
    /// Creates a branch at the current commit and switches to it, taking any
    /// uncommitted changes along.
    Create { name: String },
    /// Switches to a local branch. `stash` first stashes uncommitted changes,
    /// untracked files included; without it git carries them over, or
    /// refuses if they would be overwritten.
    Switch { name: String, stash: bool },
    /// Deletes a local branch, only if it is merged (never forced).
    Delete { name: String },
}

impl BranchAction {
    fn name(&self) -> &str {
        match self {
            BranchAction::Create { name } | BranchAction::Switch { name, .. } | BranchAction::Delete { name } => name,
        }
    }

    /// Why this Action can't run, if it can't. A name starting with `-`
    /// would be read as an option; git refuses other bad names itself.
    pub fn validate(&self) -> Result<(), &'static str> {
        let name = self.name();
        if name.trim().is_empty() {
            return Err("The branch name is empty.");
        }
        if name.starts_with('-') {
            return Err("A branch name can't start with -.");
        }
        Ok(())
    }

    /// The git arguments of each step, run in order.
    fn steps(&self) -> Vec<Vec<String>> {
        let step = |args: &[&str]| args.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        match self {
            BranchAction::Create { name } => vec![step(&["switch", "-c", name])],
            BranchAction::Switch { name, stash: false } => vec![step(&["switch", name])],
            BranchAction::Switch { name, stash: true } => {
                vec![step(&["stash", "push", "--include-untracked"]), step(&["switch", name])]
            }
            BranchAction::Delete { name } => vec![step(&["branch", "-d", name])],
        }
    }

    /// The Command Preview: each step's exact command line.
    pub fn command_lines(&self) -> Vec<String> {
        self.steps().iter().map(|args| command_line(args)).collect()
    }
}

/// The stash's top entry, if any.
pub(crate) fn stash_top(root: &Path) -> Option<String> {
    git::run(root, &["rev-parse", "-q", "--verify", "refs/stash"]).ok().map(|s| s.trim().to_owned())
}

/// Runs `action` on the Repo at `root`, one step at a time; a failed step
/// stops the rest. Returns a run per step that ran.
pub fn run_branch_action(root: &Path, action: &BranchAction) -> Result<Vec<ActionRun>, StatusError> {
    if !is_repo_root(root) {
        return Err(StatusError::Missing { path: root.display().to_string() });
    }
    let stash_before = stash_top(root);
    let mut runs: Vec<ActionRun> = Vec::new();
    for args in action.steps() {
        let run = run_step(root, &args)?;
        let ok = run.ok;
        runs.push(run);
        if !ok {
            break;
        }
    }
    // A switch that failed after its stash leaves the changes stashed, not lost.
    if let (BranchAction::Switch { stash: true, .. }, [stashed, switch]) = (action, runs.as_mut_slice())
        && stashed.ok
        && !switch.ok
        && stash_top(root) != stash_before
    {
        switch.explanation = Some(
            "The switch failed after your uncommitted changes were stashed. They are safe in the stash: \
             pop it to get them back."
                .into(),
        );
    }
    Ok(runs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn previews_each_branch_action() {
        let name = || "7-branch-actions".to_string();
        assert_eq!(BranchAction::Create { name: name() }.command_lines(), ["git switch -c 7-branch-actions"]);
        assert_eq!(BranchAction::Switch { name: name(), stash: false }.command_lines(), ["git switch 7-branch-actions"]);
        assert_eq!(
            BranchAction::Switch { name: name(), stash: true }.command_lines(),
            ["git stash push --include-untracked", "git switch 7-branch-actions"]
        );
        assert_eq!(BranchAction::Delete { name: name() }.command_lines(), ["git branch -d 7-branch-actions"]);
    }

    #[test]
    fn refuses_an_empty_name_or_one_read_as_an_option() {
        assert!(BranchAction::Create { name: " ".into() }.validate().is_err());
        assert!(BranchAction::Delete { name: "-D".into() }.validate().is_err());
        assert!(BranchAction::Switch { name: "main".into(), stash: true }.validate().is_ok());
    }
}
