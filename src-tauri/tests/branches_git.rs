//! Branch Actions through the real git CLI.

use std::path::{Path, PathBuf};
use std::process::Command;

use git_r_done_lib::branches::{BranchAction, list_branches, run_branch_action};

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

fn write(dir: &Path, file: &str, text: &str) {
    std::fs::write(dir.join(file), text).unwrap();
}

/// A repo on `main` with `file.txt` committed, and identity set for commits and stashes.
fn repo(tmp: &tempfile::TempDir) -> PathBuf {
    let dir = tmp.path().join("work");
    std::fs::create_dir(&dir).unwrap();
    git(&dir, &["init", "-q", "-b", "main"]);
    git(&dir, &["config", "core.autocrlf", "false"]);
    git(&dir, &["config", "user.name", "Test"]);
    git(&dir, &["config", "user.email", "test@example.com"]);
    write(&dir, "file.txt", "first");
    git(&dir, &["add", "."]);
    git(&dir, &["commit", "-q", "-m", "first"]);
    dir
}

fn current(dir: &Path) -> String {
    git(dir, &["branch", "--show-current"]).trim().to_string()
}

fn switch(name: &str, stash: bool) -> BranchAction {
    BranchAction::Switch { name: name.into(), stash }
}

#[test]
fn lists_local_branches() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    git(&dir, &["branch", "zeta"]);
    git(&dir, &["branch", "feature/alpha"]);

    assert_eq!(list_branches(&dir).unwrap(), ["feature/alpha", "main", "zeta"]);
}

#[test]
fn lists_a_branch_by_its_plain_name_when_a_tag_shares_it() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    git(&dir, &["branch", "topic"]);
    git(&dir, &["tag", "topic"]);

    assert_eq!(list_branches(&dir).unwrap(), ["main", "topic"]);
}

#[test]
fn create_makes_a_branch_and_switches_to_it() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);

    let runs = run_branch_action(&dir, &BranchAction::Create { name: "topic".into() }).unwrap();

    assert!(runs.iter().all(|r| r.ok), "{runs:?}");
    assert_eq!(runs[0].command, "git switch -c topic");
    assert_eq!(current(&dir), "topic");
}

#[test]
fn switch_moves_to_another_branch() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    git(&dir, &["branch", "other"]);

    let runs = run_branch_action(&dir, &switch("other", false)).unwrap();

    assert!(runs[0].ok, "{}", runs[0].output);
    assert_eq!(current(&dir), "other");
}

#[test]
fn stash_and_switch_leaves_the_changes_in_the_stash() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    git(&dir, &["branch", "other"]);
    write(&dir, "file.txt", "edited");
    write(&dir, "new.txt", "untracked");

    let runs = run_branch_action(&dir, &switch("other", true)).unwrap();

    assert_eq!(runs.len(), 2);
    assert!(runs.iter().all(|r| r.ok), "{runs:?}");
    assert_eq!(current(&dir), "other");
    assert_eq!(git(&dir, &["status", "--porcelain"]), "", "the working tree is clean");
    assert_eq!(git(&dir, &["stash", "list"]).lines().count(), 1);
}

#[test]
fn switch_anyway_is_refused_by_git_when_changes_would_be_overwritten() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    git(&dir, &["switch", "-q", "-c", "other"]);
    write(&dir, "file.txt", "other's");
    git(&dir, &["commit", "-q", "-am", "other"]);
    git(&dir, &["switch", "-q", "main"]);
    write(&dir, "file.txt", "uncommitted");

    let runs = run_branch_action(&dir, &switch("other", false)).unwrap();

    assert!(!runs[0].ok);
    assert_eq!(current(&dir), "main");
    assert_eq!(std::fs::read_to_string(dir.join("file.txt")).unwrap(), "uncommitted");
}

#[test]
fn a_switch_that_fails_after_stashing_says_where_the_changes_went() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    write(&dir, "file.txt", "edited");

    let runs = run_branch_action(&dir, &switch("no-such-branch", true)).unwrap();

    assert!(runs[0].ok && !runs[1].ok, "{runs:?}");
    assert!(runs[1].explanation.as_deref().unwrap().contains("stash"));
}

#[test]
fn a_switch_that_fails_with_nothing_stashed_has_no_stash_explanation() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);

    let runs = run_branch_action(&dir, &switch("no-such-branch", true)).unwrap();

    assert!(!runs[1].ok);
    assert_eq!(runs[1].explanation, None);
}

#[test]
fn delete_removes_a_merged_branch() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    git(&dir, &["branch", "done"]);

    let runs = run_branch_action(&dir, &BranchAction::Delete { name: "done".into() }).unwrap();

    assert!(runs[0].ok, "{}", runs[0].output);
    assert_eq!(runs[0].command, "git branch -d done");
    assert_eq!(list_branches(&dir).unwrap(), ["main"]);
}

#[test]
fn delete_never_forces_an_unmerged_branch() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    git(&dir, &["switch", "-q", "-c", "unmerged"]);
    write(&dir, "file.txt", "unmerged work");
    git(&dir, &["commit", "-q", "-am", "unmerged"]);
    git(&dir, &["switch", "-q", "main"]);

    let runs = run_branch_action(&dir, &BranchAction::Delete { name: "unmerged".into() }).unwrap();

    assert!(!runs[0].ok);
    assert!(!runs[0].output.is_empty(), "git's message is shown");
    assert_eq!(list_branches(&dir).unwrap(), ["main", "unmerged"]);
}
