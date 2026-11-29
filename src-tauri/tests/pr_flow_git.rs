//! The PR flow through the real git CLI: Main Branch detection, Start Task
//! Branch and Back to main and pull. (Opening the PR runs gh, so only its
//! Command Preview is tested, in `pr_flow.rs`.)

use std::path::{Path, PathBuf};
use std::process::Command;

use git_r_done_lib::pr_flow::{PrAction, main_branch, run_pr_action};
use git_r_done_lib::repo_status::StatusError;

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "core.autocrlf=false"])
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).into_owned()
}

/// A repo with one commit on `branch`, with identity set for commits.
fn repo_on(tmp: &tempfile::TempDir, name: &str, branch: &str) -> PathBuf {
    let dir = tmp.path().join(name);
    std::fs::create_dir(&dir).unwrap();
    git(&dir, &["init", "-q", "-b", branch]);
    git(&dir, &["config", "user.name", "Test"]);
    git(&dir, &["config", "user.email", "test@example.com"]);
    commit(&dir, "first");
    dir
}

fn commit(dir: &Path, file: &str) {
    std::fs::write(dir.join(file), file).unwrap();
    git(dir, &["add", "."]);
    git(dir, &["commit", "-q", "-m", file]);
}

/// A bare remote whose default branch is `branch`, and two clones of it.
struct Remote {
    _tmp: tempfile::TempDir,
    mine: PathBuf,
    theirs: PathBuf,
}

fn remote(branch: &str) -> Remote {
    let tmp = tempfile::tempdir().unwrap();
    let seed = repo_on(&tmp, "seed", branch);
    let bare = tmp.path().join("remote.git");
    git(tmp.path(), &["clone", "-q", "--bare", seed.to_str().unwrap(), bare.to_str().unwrap()]);
    let clone = |name: &str| {
        let dir = tmp.path().join(name);
        git(tmp.path(), &["clone", "-q", bare.to_str().unwrap(), dir.to_str().unwrap()]);
        git(&dir, &["config", "user.name", "Test"]);
        git(&dir, &["config", "user.email", "test@example.com"]);
        dir
    };
    let (mine, theirs) = (clone("mine"), clone("theirs"));
    Remote { _tmp: tmp, mine, theirs }
}

fn head_branch(dir: &Path) -> String {
    git(dir, &["branch", "--show-current"]).trim().to_string()
}

fn rev(dir: &Path, name: &str) -> String {
    git(dir, &["rev-parse", name]).trim().to_string()
}

#[test]
fn the_main_branch_is_the_remotes_default_first() {
    let r = remote("trunk");
    // A local main does not outrank the remote's default.
    git(&r.mine, &["branch", "main"]);

    assert_eq!(main_branch(&r.mine).as_deref(), Some("trunk"));
}

#[test]
fn without_a_remote_default_the_main_branch_is_main_then_master() {
    let tmp = tempfile::tempdir().unwrap();
    let both = repo_on(&tmp, "both", "master");
    git(&both, &["branch", "main"]);
    let only_master = repo_on(&tmp, "master-only", "master");
    let neither = repo_on(&tmp, "neither", "develop");

    assert_eq!(main_branch(&both).as_deref(), Some("main"));
    assert_eq!(main_branch(&only_master).as_deref(), Some("master"));
    assert_eq!(main_branch(&neither), None);
}

#[test]
fn start_task_branch_branches_off_an_up_to_date_main_branch() {
    let r = remote("main");
    commit(&r.theirs, "theirs");
    git(&r.theirs, &["push", "-q"]);
    git(&r.mine, &["switch", "-q", "-c", "old-work"]);

    let action = PrAction::StartTaskBranch { issue: Some(9), name: "PR flow!".into() };
    let runs = run_pr_action(&r.mine, &action).unwrap();

    assert!(runs.iter().all(|r| r.ok), "{runs:?}");
    let commands: Vec<_> = runs.iter().map(|r| r.command.as_str()).collect();
    assert_eq!(commands, ["git switch main", "git pull --ff-only", "git switch -c 9-pr-flow"]);
    assert_eq!(head_branch(&r.mine), "9-pr-flow");
    assert_eq!(rev(&r.mine, "HEAD"), rev(&r.theirs, "HEAD"), "the Task Branch starts from the pulled Main Branch");
}

#[test]
fn back_to_main_switches_to_the_main_branch_and_pulls() {
    let r = remote("main");
    git(&r.mine, &["switch", "-q", "-c", "9-pr-flow"]);
    commit(&r.theirs, "theirs");
    git(&r.theirs, &["push", "-q"]);

    let runs = run_pr_action(&r.mine, &PrAction::BackToMain).unwrap();

    assert!(runs.iter().all(|r| r.ok), "{runs:?}");
    assert_eq!(head_branch(&r.mine), "main");
    assert_eq!(rev(&r.mine, "HEAD"), rev(&r.theirs, "HEAD"));
}

#[test]
fn the_pr_flow_is_refused_without_a_main_branch() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo_on(&tmp, "work", "develop");

    let refused = run_pr_action(&dir, &PrAction::BackToMain);

    assert!(matches!(refused, Err(StatusError::Refused { .. })), "{refused:?}");
}

#[test]
fn opening_a_pr_from_the_main_branch_is_refused_before_anything_runs() {
    let r = remote("main");
    commit(&r.mine, "mine");

    let action = PrAction::OpenPr { title: "mine".into(), body: String::new() };
    let refused = run_pr_action(&r.mine, &action);

    assert!(matches!(refused, Err(StatusError::Refused { .. })), "{refused:?}");
    assert_ne!(rev(&r.mine, "HEAD"), rev(&r.mine, "origin/main"), "nothing was pushed");
}

#[test]
fn a_main_branch_with_nothing_to_pull_from_is_explained() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo_on(&tmp, "work", "main");
    git(&dir, &["switch", "-q", "-c", "9-pr-flow"]);

    let runs = run_pr_action(&dir, &PrAction::BackToMain).unwrap();

    assert_eq!(head_branch(&dir), "main");
    let pull = runs.last().unwrap();
    assert!(!pull.ok);
    let explanation = pull.explanation.as_deref().unwrap();
    assert!(explanation.contains("main") && explanation.contains("remote") && !explanation.contains("  "), "{explanation}");
}
