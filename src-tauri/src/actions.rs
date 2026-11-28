//! Actions that run git on a Repo (ADR 0001). Each Action's command line is
//! both its Command Preview and exactly what runs.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::git;
use crate::repo_status::{StatusError, read_status};
use crate::scan::is_repo_root;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Fetch,
    Pull,
    Push,
}

impl Action {
    /// The git arguments this Action runs.
    fn args(self) -> &'static [&'static str] {
        match self {
            Action::Fetch => &["fetch"],
            Action::Pull => &["pull", "--ff-only"],
            Action::Push => &["push"],
        }
    }

    /// The Command Preview: the exact command line this Action runs.
    pub fn command_line(self) -> String {
        format!("git {}", self.args().join(" "))
    }
}

/// What running an Action produced, for the log.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionRun {
    pub command: String,
    pub ok: bool,
    /// git's stdout and stderr together.
    pub output: String,
    /// A plain-language reason for a failure the user can act on.
    pub explanation: Option<String>,
}

/// Runs `action` on the Repo at `root`. A git failure is an `ActionRun` with
/// `ok: false`; only a Missing Repo or a git that won't start is an error.
pub fn run(root: &Path, action: Action) -> Result<ActionRun, StatusError> {
    if !is_repo_root(root) {
        return Err(StatusError::Missing { path: root.display().to_string() });
    }
    let (ok, output) = git::run_combined(root, action.args()).map_err(git::GitError::from)?;
    let explanation = if ok { None } else { explain(root, action) };
    Ok(ActionRun { command: action.command_line(), ok, output, explanation })
}

/// A plain-language reason for a failed Action, where there is one. Pull's
/// divergence is read from the Repo Status rather than git's message, which
/// is translated in other locales.
fn explain(root: &Path, action: Action) -> Option<String> {
    let upstream = read_status(root).ok()?.upstream?;
    let diverged = upstream.ahead > 0 && upstream.behind > 0;
    (action == Action::Pull && diverged).then(|| {
        format!(
            "Pull stopped: this branch and its remote have diverged ({} local and {} remote commits the other              lacks), so it can't fast-forward. Nothing was changed. Merge or rebase by hand to combine them.",
            upstream.ahead, upstream.behind
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::process::Command;

    use crate::repo_status::Upstream;

    /// Runs git for test setup, with an identity so commits work anywhere.
    fn git(dir: &Path, args: &[&str]) -> String {
        let out = Command::new("git")
            .args(["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "init.defaultBranch=main"])
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    fn commit(dir: &Path, file: &str) {
        std::fs::write(dir.join(file), file).unwrap();
        git(dir, &["add", file]);
        git(dir, &["commit", "-m", file]);
    }

    /// A bare remote and two clones of it, `mine` and `theirs`, sharing one commit.
    struct Remote {
        _tmp: tempfile::TempDir,
        bare: PathBuf,
        mine: PathBuf,
        theirs: PathBuf,
    }

    fn remote() -> Remote {
        let tmp = tempfile::tempdir().unwrap();
        let bare = tmp.path().join("remote.git");
        let mine = tmp.path().join("mine");
        let theirs = tmp.path().join("theirs");
        git(tmp.path(), &["init", "--bare", "-b", "main", bare.to_str().unwrap()]);
        git(tmp.path(), &["clone", bare.to_str().unwrap(), mine.to_str().unwrap()]);
        git(&mine, &["checkout", "-b", "main"]);
        commit(&mine, "first");
        git(&mine, &["push", "-u", "origin", "main"]);
        git(tmp.path(), &["clone", bare.to_str().unwrap(), theirs.to_str().unwrap()]);
        Remote { _tmp: tmp, bare, mine, theirs }
    }

    fn head(dir: &Path) -> String {
        git(dir, &["rev-parse", "HEAD"]).trim().to_string()
    }

    fn upstream(dir: &Path) -> Option<Upstream> {
        read_status(dir).unwrap().upstream
    }

    #[test]
    fn fetch_learns_of_new_remote_commits_without_changing_the_branch() {
        let r = remote();
        commit(&r.theirs, "theirs");
        git(&r.theirs, &["push"]);
        let before = head(&r.mine);

        let run = run(&r.mine, Action::Fetch).unwrap();

        assert!(run.ok, "{}", run.output);
        assert_eq!(run.command, "git fetch");
        assert_eq!(head(&r.mine), before);
        assert_eq!(upstream(&r.mine), Some(Upstream { ahead: 0, behind: 1 }));
    }

    #[test]
    fn pull_fast_forwards_to_the_remote() {
        let r = remote();
        commit(&r.theirs, "theirs");
        git(&r.theirs, &["push"]);

        let run = run(&r.mine, Action::Pull).unwrap();

        assert!(run.ok, "{}", run.output);
        assert_eq!(run.command, "git pull --ff-only");
        assert_eq!(head(&r.mine), head(&r.theirs));
    }

    #[test]
    fn pull_stops_with_an_explanation_when_the_branches_have_diverged() {
        let r = remote();
        commit(&r.theirs, "theirs");
        git(&r.theirs, &["push"]);
        commit(&r.mine, "mine");
        let before = head(&r.mine);

        let run = run(&r.mine, Action::Pull).unwrap();

        assert!(!run.ok);
        assert!(run.explanation.as_deref().unwrap().contains("diverged"), "{run:?}");
        assert_eq!(head(&r.mine), before, "nothing was merged");
    }

    #[test]
    fn push_sends_local_commits_to_the_remote() {
        let r = remote();
        commit(&r.mine, "mine");

        let run = run(&r.mine, Action::Push).unwrap();

        assert!(run.ok, "{}", run.output);
        assert_eq!(run.command, "git push");
        assert_eq!(git(&r.bare, &["rev-parse", "main"]).trim(), head(&r.mine));
    }

    #[test]
    fn a_failed_action_reports_gits_output() {
        let tmp = tempfile::tempdir().unwrap();
        git(tmp.path(), &["init", "-b", "main"]);
        commit(tmp.path(), "only");

        let run = run(tmp.path(), Action::Push).unwrap();

        assert!(!run.ok);
        assert!(run.output.contains("fatal"), "{}", run.output);
        assert_eq!(run.explanation, None);
    }

    #[test]
    fn an_action_on_a_missing_repo_is_refused() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(matches!(run(&tmp.path().join("gone"), Action::Fetch), Err(StatusError::Missing { .. })));
    }
}
