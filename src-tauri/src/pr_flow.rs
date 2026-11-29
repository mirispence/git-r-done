//! The PR flow: find the Main Branch, start a Task Branch off it, push the
//! Task Branch and open a PR with gh, and go back to the Main Branch.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::actions::{ActionRun, program_line, run_program_step};
use crate::git::{self, GitError};
use crate::repo_status::StatusError;
use crate::scan::is_repo_root;

/// The Repo's Main Branch: the remote's default (`origin/HEAD`), else a
/// local `main`, else a local `master`; None if there is none of these.
pub fn main_branch(root: &Path) -> Option<String> {
    let remote_default = git::run(root, &["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]).ok();
    if let Some(name) = remote_default.as_deref().and_then(|r| r.trim().strip_prefix("origin/"))
        && !name.is_empty()
    {
        return Some(name.to_owned());
    }
    ["main", "master"]
        .into_iter()
        .find(|b| git::run(root, &["rev-parse", "--quiet", "--verify", &format!("refs/heads/{b}")]).is_ok())
        .map(str::to_owned)
}

/// A Task Branch's name: `<issue#>-<slug>`, or just `<slug>` with no issue.
/// The slug is the short name in lower case, each run of anything but ASCII
/// letters and digits turned into one `-`, none at either end.
pub fn task_branch_name(issue: Option<u32>, name: &str) -> String {
    let mut slug = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            slug.push(c.to_ascii_lowercase());
        } else if !slug.is_empty() && !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let slug = slug.trim_end_matches('-');
    match issue {
        Some(n) => format!("{n}-{slug}"),
        None => slug.to_owned(),
    }
}

/// An Action of the PR flow.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PrAction {
    /// Switches to the Main Branch, pulls it, then creates and switches to a
    /// Task Branch named from `issue` and `name`.
    StartTaskBranch { issue: Option<u32>, name: String },
    /// Pushes the current branch, setting its upstream, then opens a PR into
    /// the Main Branch with exactly this title and body: nothing is added.
    OpenPr { title: String, body: String },
    /// Switches to the Main Branch and pulls it.
    BackToMain,
}

/// One step of a PR flow Action: the program (git or gh) and its arguments.
type Step = (&'static str, Vec<String>);

impl PrAction {
    /// Why this Action can't run, if it can't.
    pub fn validate(&self) -> Result<(), &'static str> {
        match self {
            PrAction::StartTaskBranch { issue: Some(0), .. } => Err("The issue number must be 1 or more."),
            PrAction::StartTaskBranch { name, .. } if task_branch_name(None, name).is_empty() => {
                Err("The Task Branch needs a short name with a letter or digit in it.")
            }
            PrAction::OpenPr { title, .. } if title.trim().is_empty() => Err("The PR title is empty."),
            _ => Ok(()),
        }
    }

    /// Each step, run in order, given the Repo's Main Branch.
    fn steps(&self, main: &str) -> Vec<Step> {
        let step = |program, args: &[&str]| (program, args.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        let back_to_main = || vec![step("git", &["switch", main]), step("git", &["pull", "--ff-only"])];
        match self {
            PrAction::StartTaskBranch { issue, name } => {
                let mut steps = back_to_main();
                steps.push(step("git", &["switch", "-c", &task_branch_name(*issue, name)]));
                steps
            }
            PrAction::OpenPr { title, body } => vec![
                step("git", &["push", "--set-upstream", "origin", "HEAD"]),
                step("gh", &["pr", "create", "--base", main, "--title", title, "--body", body]),
            ],
            PrAction::BackToMain => back_to_main(),
        }
    }

    /// The Command Preview, given the Repo's Main Branch: each step's exact command line.
    pub fn command_lines(&self, main: &str) -> Vec<String> {
        self.steps(main).iter().map(|(program, args)| program_line(program, args)).collect()
    }
}

fn refuse<T>(reason: impl Into<String>) -> Result<T, StatusError> {
    Err(StatusError::Refused { reason: reason.into() })
}

/// The Repo's Main Branch, or a refusal saying there is none.
fn require_main(root: &Path) -> Result<String, StatusError> {
    if !is_repo_root(root) {
        return Err(StatusError::Missing { path: root.display().to_string() });
    }
    main_branch(root).map_or_else(
        || refuse("This Repo has no Main Branch: its remote names no default, and there is no main or master branch."),
        Ok,
    )
}

/// The checked-out branch; None for a detached HEAD.
fn current_branch(root: &Path) -> Option<String> {
    let name = git::run(root, &["branch", "--show-current"]).ok()?;
    let name = name.trim();
    (!name.is_empty()).then(|| name.to_owned())
}

/// The Command Preview of `action` on the Repo at `root`.
pub fn pr_action_commands(root: &Path, action: &PrAction) -> Result<Vec<String>, StatusError> {
    Ok(action.command_lines(&require_main(root)?))
}

/// Runs `action` on the Repo at `root`, one step at a time; a failed step
/// stops the rest. Returns a run per step that ran. A PR is refused from the
/// Main Branch or a detached HEAD, before anything runs.
pub fn run_pr_action(root: &Path, action: &PrAction) -> Result<Vec<ActionRun>, StatusError> {
    let main = require_main(root)?;
    if let PrAction::OpenPr { .. } = action {
        match current_branch(root) {
            None => return refuse("Not on a branch (detached HEAD), so there is nothing to open a PR for."),
            Some(b) if b == main => {
                return refuse(format!(
                    "You're on the Main Branch ({main}). Start a Task Branch for the work, then open the PR from it."
                ));
            }
            Some(_) => {}
        }
    }
    let mut runs: Vec<ActionRun> = Vec::new();
    for (program, args) in action.steps(&main) {
        let mut run = run_or_report(root, program, &args)?;
        let ok = run.ok;
        if !ok && args.first().is_some_and(|a| a == "pull") && !has_upstream(root, &main) {
            run.explanation = Some(format!(
                "{main} has no remote branch to pull from, so it couldn't be brought up to date. Push {main} \
                 first, or set its upstream, then try again."
            ));
        }
        runs.push(run);
        if !ok {
            break;
        }
    }
    Ok(runs)
}

/// Whether `branch` tracks a remote branch.
fn has_upstream(root: &Path, branch: &str) -> bool {
    git::run(root, &["rev-parse", "--quiet", "--verify", &format!("{branch}@{{upstream}}")]).is_ok()
}

/// Runs one step; a program that won't start (gh not installed, say) is a
/// failed step, not an error, so the steps that already ran keep their results.
fn run_or_report(root: &Path, program: &'static str, args: &[String]) -> Result<ActionRun, StatusError> {
    match run_program_step(root, program, args) {
        Err(StatusError::Git(GitError::Spawn(e))) => Ok(ActionRun {
            command: program_line(program, args),
            ok: false,
            output: format!("could not run {program}: {e}"),
            explanation: Some(format!("{program} couldn't be started. Check that it is installed and on PATH.")),
        }),
        other => other,
    }
}

/// What the PR flow needs to know of a Repo before running.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrInfo {
    /// None when the Repo has no Main Branch.
    pub main_branch: Option<String>,
    /// The latest Commit Message's subject, the PR title's default; None before the first commit.
    pub latest_commit: Option<String>,
}

/// Reads the Repo's Main Branch and latest Commit Message.
pub fn pr_info(root: &Path) -> Result<PrInfo, StatusError> {
    if !is_repo_root(root) {
        return Err(StatusError::Missing { path: root.display().to_string() });
    }
    let latest = git::run(root, &["log", "-1", "--format=%s"]).ok().map(|s| s.trim().to_owned());
    Ok(PrInfo { main_branch: main_branch(root), latest_commit: latest.filter(|s| !s.is_empty()) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_program_that_will_not_start_is_a_failed_step_not_an_error() {
        let tmp = tempfile::tempdir().unwrap();
        let run = run_or_report(tmp.path(), "no-such-program-git-r-done", &["pr".into()]).unwrap();
        assert!(!run.ok);
        assert_eq!(run.command, "no-such-program-git-r-done pr");
        assert!(run.explanation.as_deref().unwrap().contains("PATH"), "{run:?}");
    }

    #[test]
    fn names_a_task_branch_from_its_issue_and_short_name() {
        assert_eq!(task_branch_name(Some(9), "PR flow"), "9-pr-flow");
        assert_eq!(task_branch_name(None, "  Fix: the *log*  view! "), "fix-the-log-view");
        assert_eq!(task_branch_name(None, "Café au lait"), "caf-au-lait");
    }

    #[test]
    fn refuses_a_task_branch_with_no_usable_name_or_issue_zero() {
        assert!(PrAction::StartTaskBranch { issue: None, name: " -!- ".into() }.validate().is_err());
        assert!(PrAction::StartTaskBranch { issue: Some(0), name: "x".into() }.validate().is_err());
        assert!(PrAction::StartTaskBranch { issue: Some(9), name: "x".into() }.validate().is_ok());
        assert!(PrAction::OpenPr { title: " ".into(), body: "b".into() }.validate().is_err());
        assert!(PrAction::OpenPr { title: "t".into(), body: String::new() }.validate().is_ok());
    }

    #[test]
    fn previews_each_pr_action() {
        let start = PrAction::StartTaskBranch { issue: Some(9), name: "PR flow".into() };
        assert_eq!(start.command_lines("main"), ["git switch main", "git pull --ff-only", "git switch -c 9-pr-flow"]);
        assert_eq!(PrAction::BackToMain.command_lines("master"), ["git switch master", "git pull --ff-only"]);
    }

    #[test]
    fn opens_a_pr_with_exactly_the_title_and_body_given() {
        let open = PrAction::OpenPr { title: "Miri's PR flow".into(), body: String::new() };
        assert_eq!(
            open.command_lines("main"),
            [
                "git push --set-upstream origin HEAD",
                "gh pr create --base main --title 'Miri''s PR flow' --body ''",
            ]
        );
    }

    #[test]
    fn reads_pr_actions_as_the_ui_sends_them() {
        let read = |json: &str| serde_json::from_str::<PrAction>(json).unwrap();
        assert_eq!(
            read(r#"{"kind":"startTaskBranch","issue":null,"name":"x"}"#),
            PrAction::StartTaskBranch { issue: None, name: "x".into() }
        );
        assert_eq!(
            read(r#"{"kind":"openPr","title":"t","body":"b"}"#),
            PrAction::OpenPr { title: "t".into(), body: "b".into() }
        );
        assert_eq!(read(r#"{"kind":"backToMain"}"#), PrAction::BackToMain);
    }
}
