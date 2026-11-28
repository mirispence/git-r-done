//! Repo Status read through the real git CLI.

use std::path::Path;
use std::process::Command;

use git_r_done_lib::repo_status::{Head, StatusError, Upstream, read_status};

fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

/// A repo with one commit, pushed to a bare "remote" next to it.
fn repo_with_upstream(dir: &Path) -> std::path::PathBuf {
    let remote = dir.join("remote.git");
    let repo = dir.join("work");
    std::fs::create_dir_all(&repo).unwrap();
    git(dir, &["init", "-q", "--bare", "-b", "main", remote.to_str().unwrap()]);
    git(&repo, &["init", "-q", "-b", "main"]);
    git(&repo, &["config", "user.email", "test@example.com"]);
    git(&repo, &["config", "user.name", "Test"]);
    git(&repo, &["commit", "-q", "--allow-empty", "-m", "first"]);
    git(&repo, &["remote", "add", "origin", remote.to_str().unwrap()]);
    git(&repo, &["push", "-q", "-u", "origin", "main"]);
    repo
}

#[test]
fn reads_branch_changes_and_ahead_count_without_the_remote() {
    let dir = tempfile::tempdir().unwrap();
    let repo = repo_with_upstream(dir.path());
    git(&repo, &["commit", "-q", "--allow-empty", "-m", "second"]);
    std::fs::write(repo.join("notes.txt"), "draft").unwrap();
    // A remote that can't be reached: status must not need it.
    git(&repo, &["remote", "set-url", "origin", "https://unreachable.invalid/x.git"]);

    let status = read_status(&repo).unwrap();

    assert_eq!(status.head, Head::Branch { name: "main".into() });
    assert!(status.dirty);
    assert_eq!(status.upstream, Some(Upstream { ahead: 1, behind: 0 }));
}

#[test]
fn a_folder_that_is_gone_or_not_a_repo_is_missing() {
    let dir = tempfile::tempdir().unwrap();
    assert!(matches!(read_status(dir.path()), Err(StatusError::Missing { .. })));
    assert!(matches!(read_status(&dir.path().join("gone")), Err(StatusError::Missing { .. })));
}

#[test]
fn untracked_files_count_even_when_config_hides_them() {
    let dir = tempfile::tempdir().unwrap();
    let repo = repo_with_upstream(dir.path());
    git(&repo, &["config", "status.showUntrackedFiles", "no"]);
    std::fs::write(repo.join("new.txt"), "new").unwrap();

    assert!(read_status(&repo).unwrap().dirty);
}
