//! History Actions through the real git CLI.

use std::path::{Path, PathBuf};
use std::process::Command;

use git_r_done_lib::changes::{Change, list_changes, unfinished_merge};
use git_r_done_lib::history::{HistoryAction, run_history_action};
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

fn write(dir: &Path, file: &str, text: &str) {
    std::fs::write(dir.join(file), text).unwrap();
}

/// An empty repo on `main`, with identity set for commits and stashes.
fn empty_repo(tmp: &tempfile::TempDir) -> PathBuf {
    let dir = tmp.path().join("work");
    std::fs::create_dir(&dir).unwrap();
    git(&dir, &["init", "-q", "-b", "main"]);
    git(&dir, &["config", "core.autocrlf", "false"]);
    git(&dir, &["config", "user.name", "Test"]);
    git(&dir, &["config", "user.email", "test@example.com"]);
    dir
}

/// A repo on `main` with `file.txt` committed.
fn repo(tmp: &tempfile::TempDir) -> PathBuf {
    let dir = empty_repo(tmp);
    commit(&dir, "file.txt", "first", "first");
    dir
}

fn commit(dir: &Path, file: &str, text: &str, message: &str) {
    write(dir, file, text);
    git(dir, &["add", "."]);
    git(dir, &["commit", "-q", "-m", message]);
}

fn stashes(dir: &Path) -> usize {
    git(dir, &["stash", "list"]).lines().count()
}

#[test]
fn log_lists_the_last_commits_newest_first() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    commit(&dir, "file.txt", "second", "second");
    commit(&dir, "file.txt", "third", "third\twith a tab");

    let runs = run_history_action(&dir, &HistoryAction::Log { count: 2 }).unwrap();

    assert!(runs[0].ok, "{}", runs[0].output);
    let lines: Vec<Vec<&str>> = runs[0].output.lines().map(|l| l.splitn(4, '\t').collect()).collect();
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0][0], git(&dir, &["rev-parse", "--short", "HEAD"]).trim());
    assert_eq!(lines[0][1], "Test");
    assert!(lines[0][2].contains("ago"), "{:?}", lines[0]);
    assert_eq!(lines[0][3], "third\twith a tab");
    assert_eq!(lines[1][3], "second");
}

#[test]
fn log_in_a_repo_with_no_commits_explains() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = empty_repo(&tmp);

    let runs = run_history_action(&dir, &HistoryAction::Log { count: 20 }).unwrap();

    assert!(!runs[0].ok);
    assert!(runs[0].explanation.as_deref().unwrap().contains("no commits"));
}

#[test]
fn stash_saves_changes_untracked_files_included_and_pop_restores_them() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    write(&dir, "file.txt", "edited");
    write(&dir, "new.txt", "untracked");

    let runs = run_history_action(&dir, &HistoryAction::Stash).unwrap();

    assert!(runs[0].ok, "{}", runs[0].output);
    assert_eq!(runs[0].command, "git stash push --include-untracked");
    assert_eq!(git(&dir, &["status", "--porcelain"]), "", "the working tree is clean");
    assert_eq!(stashes(&dir), 1);

    let runs = run_history_action(&dir, &HistoryAction::StashPop).unwrap();

    assert!(runs[0].ok, "{}", runs[0].output);
    assert_eq!(runs[0].explanation, None);
    assert_eq!(std::fs::read_to_string(dir.join("file.txt")).unwrap(), "edited");
    assert_eq!(std::fs::read_to_string(dir.join("new.txt")).unwrap(), "untracked");
    assert_eq!(stashes(&dir), 0);
}

#[test]
fn stash_with_nothing_to_save_stashes_nothing() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);

    let runs = run_history_action(&dir, &HistoryAction::Stash).unwrap();

    assert!(runs[0].ok, "{}", runs[0].output);
    assert_eq!(stashes(&dir), 0);
}

#[test]
fn pop_with_nothing_stashed_explains() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);

    let runs = run_history_action(&dir, &HistoryAction::StashPop).unwrap();

    assert!(!runs[0].ok);
    assert!(runs[0].explanation.as_deref().unwrap().contains("nothing stashed"));
}

#[test]
fn a_conflicting_pop_explains_keeps_the_stash_and_leaves_the_conflict_visible() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    write(&dir, "file.txt", "stashed");
    git(&dir, &["stash", "push", "-q"]);
    commit(&dir, "file.txt", "committed since", "since");

    let runs = run_history_action(&dir, &HistoryAction::StashPop).unwrap();

    assert!(!runs[0].ok);
    let explanation = runs[0].explanation.as_deref().unwrap();
    assert!(explanation.contains("file.txt") && explanation.contains("kept"), "{explanation}");
    assert!(!explanation.contains("  "), "{explanation}");
    assert_eq!(stashes(&dir), 1, "git keeps the stash on a conflict");
    let changes = list_changes(&dir).unwrap();
    assert!(changes.iter().any(|f| f.path == "file.txt" && f.change == Change::Conflicted), "{changes:?}");
    assert_eq!(unfinished_merge(&dir).unwrap(), None, "a stash pop is not an Unfinished Merge");
}

#[test]
fn a_pop_over_existing_conflicts_explains_without_blaming_the_stash() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    write(&dir, "other.txt", "stashed");
    git(&dir, &["stash", "push", "-q", "--include-untracked"]);
    // Leave file.txt conflicted by a merge of two branches that both change it.
    git(&dir, &["switch", "-q", "-c", "side"]);
    commit(&dir, "file.txt", "side", "side");
    git(&dir, &["switch", "-q", "main"]);
    commit(&dir, "file.txt", "main", "main");
    let merge = Command::new("git").args(["merge", "side"]).current_dir(&dir).output().unwrap();
    assert!(!merge.status.success());

    let runs = run_history_action(&dir, &HistoryAction::StashPop).unwrap();

    assert!(!runs[0].ok);
    let explanation = runs[0].explanation.as_deref().unwrap();
    assert!(explanation.contains("untouched") && !explanation.contains("drop"), "{explanation}");
    assert_eq!(stashes(&dir), 1);
    assert!(!dir.join("other.txt").exists(), "the stash was not applied");
}

#[test]
fn a_history_action_on_a_missing_repo_is_refused() {
    let tmp = tempfile::tempdir().unwrap();
    let gone = tmp.path().join("gone");
    assert!(matches!(run_history_action(&gone, &HistoryAction::Stash), Err(StatusError::Missing { .. })));
}
