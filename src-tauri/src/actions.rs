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
        command_line(self.args())
    }
}

/// How `git <args>` reads on a PowerShell 7.3+ command line, so it can be
/// copied and run by hand (ADR 0001): an argument holding anything but plain
/// path characters is single-quoted, which PowerShell takes literally, with
/// its single quotes (curly ones too) doubled. (Windows PowerShell 5.1 drops double quotes
/// inside an argument on the way to git, so it is not the target.)
pub fn command_line<S: AsRef<str>>(args: &[S]) -> String {
    program_line("git", args)
}

/// How `<program> <args>` reads on a PowerShell 7.3+ command line, quoted as
/// `command_line` quotes git's.
pub fn program_line<S: AsRef<str>>(program: &str, args: &[S]) -> String {
    let plain = |c: char| c.is_ascii_alphanumeric() || "-_./:=+".contains(c);
    let mut line = String::from(program);
    for arg in args {
        let arg = arg.as_ref();
        line.push(' ');
        if !arg.is_empty() && arg.chars().all(plain) {
            line.push_str(arg);
        } else {
            line.push('\'');
            // PowerShell ends a single-quoted string at any of these; doubling one keeps it.
            for c in arg.chars() {
                if matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}') {
                    line.push(c);
                }
                line.push(c);
            }
            line.push('\'');
        }
    }
    line
}

/// Runs `git <args>` in the Repo at `root` as one step of an Action.
pub(crate) fn run_step(root: &Path, args: &[String]) -> Result<ActionRun, StatusError> {
    run_program_step(root, "git", args)
}

/// Runs `<program> <args>` (git or gh) in the Repo at `root` as one step of an Action.
pub(crate) fn run_program_step(root: &Path, program: &str, args: &[String]) -> Result<ActionRun, StatusError> {
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let (ok, output) = git::run_program_combined(program, root, &args).map_err(git::GitError::from)?;
    Ok(ActionRun { command: program_line(program, &args), ok, output, explanation: None })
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
    let fetched_before = fetch_time(root);
    let (ok, output) = git::run_combined(root, action.args()).map_err(git::GitError::from)?;
    let fetched = fetch_time(root).is_some_and(|after| Some(after) != fetched_before);
    let explanation = if ok || action != Action::Pull || !fetched { None } else { explain_pull(root) };
    Ok(ActionRun { command: action.command_line(), ok, output, explanation })
}

/// When the Repo last fetched successfully. Every fetch, including the one
/// inside a Pull, rewrites `FETCH_HEAD`; a failed one leaves it empty.
fn fetch_time(root: &Path) -> Option<std::time::SystemTime> {
    let file = git::run(root, &["rev-parse", "--git-path", "FETCH_HEAD"]).ok()?;
    let meta = std::fs::metadata(root.join(file.trim())).ok()?;
    if meta.len() == 0 {
        return None;
    }
    meta.modified().ok()
}

/// Why a Pull whose fetch succeeded still failed, if the branches diverged.
/// Read from the Repo Status, not git's message, which other locales translate.
fn explain_pull(root: &Path) -> Option<String> {
    let upstream = read_status(root).ok()?.upstream?;
    let diverged = upstream.ahead > 0 && upstream.behind > 0;
    diverged.then(|| {
        format!(
            "Pull stopped: this branch and its remote have diverged ({} local and {} remote commits the \
             other lacks), so it can't fast-forward. Nothing was changed. Merge or rebase by hand to combine them.",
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
        let explanation = run.explanation.as_deref().unwrap();
        assert!(explanation.contains("diverged") && !explanation.contains("  "), "{explanation}");
        assert_eq!(head(&r.mine), before, "nothing was merged");
    }

    #[test]
    fn a_pull_that_cannot_reach_the_remote_is_not_blamed_on_divergence() {
        let r = remote();
        commit(&r.theirs, "theirs");
        git(&r.theirs, &["push"]);
        commit(&r.mine, "mine");
        git(&r.mine, &["fetch"]);
        std::fs::rename(&r.bare, r.bare.with_extension("moved")).unwrap();

        let run = run(&r.mine, Action::Pull).unwrap();

        assert!(!run.ok);
        assert_eq!(run.explanation, None, "{}", run.output);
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
