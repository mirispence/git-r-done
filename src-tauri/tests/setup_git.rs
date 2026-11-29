//! The Setup checks of a folder through the real git CLI. (The gh checks
//! need a signed-in GitHub account, so they aren't run here.)

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::SystemTime;

use git_r_done_lib::setup::{Check, FolderChecks, Level, ProjectType, check_folder};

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

/// A repo with an identity set and one commit of `first`.
fn repo(tmp: &tempfile::TempDir, name: &str) -> PathBuf {
    let dir = tmp.path().join(name);
    std::fs::create_dir(&dir).unwrap();
    git(&dir, &["init", "-q", "-b", "main"]);
    git(&dir, &["config", "user.name", "Test"]);
    git(&dir, &["config", "user.email", "test@example.com"]);
    std::fs::write(dir.join("first"), "first").unwrap();
    git(&dir, &["add", "."]);
    git(&dir, &["commit", "-q", "-m", "first"]);
    dir
}

/// Every file under `dir`, `.git` included, with its size and modified time.
fn snapshot(dir: &Path) -> Vec<(PathBuf, u64, SystemTime)> {
    let mut files = Vec::new();
    let mut pending = vec![dir.to_path_buf()];
    while let Some(d) = pending.pop() {
        for entry in std::fs::read_dir(&d).unwrap().flatten() {
            let meta = entry.metadata().unwrap();
            if meta.is_dir() {
                pending.push(entry.path());
            } else {
                files.push((entry.path(), meta.len(), meta.modified().unwrap()));
            }
        }
    }
    files.sort();
    files
}

/// The check whose text contains `part`.
fn find<'a>(checks: &'a FolderChecks, part: &str) -> &'a Check {
    checks
        .checks
        .iter()
        .find(|c| c.text.contains(part))
        .unwrap_or_else(|| panic!("no check mentions {part:?}: {:#?}", checks.checks))
}

#[test]
fn a_plain_folder_is_not_a_repo_yet_and_gets_a_gitignore() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("plain");
    std::fs::create_dir(&dir).unwrap();
    std::fs::write(dir.join("package.json"), "{}").unwrap();
    std::fs::write(dir.join(".env"), "SECRET=1").unwrap();

    let found = check_folder(&dir);

    let facts = found.facts.as_ref().unwrap();
    assert!(!facts.is_repo);
    assert_eq!(facts.project_types, [ProjectType::Node]);
    assert!(!facts.has_gitignore && !facts.env_ignored);
    assert_eq!(find(&found, "Not a git repository yet").level, Level::Info);
    assert_eq!(find(&found, "Project type: Node").level, Level::Info);
    assert_eq!(find(&found, "No .gitignore").level, Level::Info);
    assert_eq!(find(&found, "No files over 100 MB").level, Level::Ok);
    assert!(found.checks.iter().all(|c| c.level != Level::Error || c.text.contains("knows who you are")));
}

#[test]
fn a_plain_folder_reads_its_gitignore_for_env() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("plain");
    std::fs::create_dir(&dir).unwrap();
    std::fs::write(dir.join(".gitignore"), "/vendor\n.env\n").unwrap();

    let found = check_folder(&dir);

    assert!(found.facts.as_ref().unwrap().env_ignored);
    assert_eq!(find(&found, ".gitignore exists").level, Level::Ok);
    assert_eq!(find(&found, ".env is ignored").level, Level::Ok);
}

#[test]
fn a_repo_reports_its_commits_branch_changes_and_origin() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp, "work");
    git(&dir, &["remote", "add", "origin", "https://github.com/someone/work.git"]);
    std::fs::write(dir.join("first"), "changed").unwrap();

    let found = check_folder(&dir);

    let facts = found.facts.as_ref().unwrap();
    assert!(facts.is_repo && facts.has_commits && facts.dirty);
    assert_eq!(facts.branch.as_deref(), Some("main"));
    assert_eq!(facts.origin.as_deref(), Some("https://github.com/someone/work.git"));
    assert_eq!(find(&found, "root of a git repository").level, Level::Ok);
    assert_eq!(find(&found, "git user.name and user.email are set").level, Level::Ok);
    assert_eq!(find(&found, "the current branch is main").level, Level::Ok);
    assert_eq!(find(&found, "uncommitted changes").level, Level::Warn);
    assert_eq!(find(&found, "Remote origin: https://github.com/someone/work.git").level, Level::Info);
}

#[test]
fn a_detached_head_warns_that_pushing_will_fail() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp, "work");
    git(&dir, &["switch", "-q", "--detach"]);

    let found = check_folder(&dir);

    assert_eq!(found.facts.as_ref().unwrap().branch, None);
    assert_eq!(find(&found, "HEAD is detached").level, Level::Warn);
    assert_eq!(find(&found, "No uncommitted changes").level, Level::Ok);
    assert_eq!(find(&found, "No remote named origin").level, Level::Info);
}

#[test]
fn a_fresh_repo_with_no_commits_will_get_its_first() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("fresh");
    std::fs::create_dir(&dir).unwrap();
    git(&dir, &["init", "-q", "-b", "main"]);

    let found = check_folder(&dir);

    assert!(!found.facts.as_ref().unwrap().has_commits);
    assert_eq!(find(&found, "No commits yet").level, Level::Info);
}

#[test]
fn a_repo_asks_git_whether_env_is_ignored_and_tracked() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp, "work");
    std::fs::write(dir.join(".env"), "SECRET=1").unwrap();
    git(&dir, &["add", ".env"]);
    git(&dir, &["commit", "-q", "-m", "env"]);
    std::fs::write(dir.join(".gitignore"), "*.env\n").unwrap();

    let found = check_folder(&dir);

    assert!(found.facts.as_ref().unwrap().env_ignored);
    assert_eq!(find(&found, "already tracked").level, Level::Warn);
}

#[test]
fn an_unignored_env_file_is_a_warning() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp, "work");
    std::fs::write(dir.join(".gitignore"), "/target\n").unwrap();
    std::fs::write(dir.join(".env"), "SECRET=1").unwrap();

    let found = check_folder(&dir);

    assert_eq!(find(&found, ".env is not ignored and a .env file exists").level, Level::Warn);
}

#[test]
fn a_folder_inside_another_repo_is_blocking() {
    let tmp = tempfile::tempdir().unwrap();
    let outer = repo(&tmp, "outer");
    let inner = outer.join("sub");
    std::fs::create_dir(&inner).unwrap();

    let found = check_folder(&inner);

    assert!(found.facts.is_none());
    let blocked = find(&found, "inside another repository");
    assert_eq!(blocked.level, Level::Error);
    assert!(blocked.text.contains("outer"), "{}", blocked.text);
}

#[test]
fn an_unusable_git_entry_is_blocking() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("broken");
    std::fs::create_dir(&dir).unwrap();
    std::fs::write(dir.join(".git"), "gitdir: nowhere-at-all").unwrap();

    let found = check_folder(&dir);

    assert!(found.facts.is_none());
    assert_eq!(find(&found, "a .git entry that git can't use").level, Level::Error);
}

#[test]
fn every_command_run_is_kept_for_the_log() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp, "work");

    let found = check_folder(&dir);

    let commands: Vec<&str> = found.runs.iter().map(|r| r.command.as_str()).collect();
    assert!(commands.contains(&"git rev-parse --show-toplevel"), "{commands:?}");
    assert!(commands.contains(&"git --no-optional-locks status --porcelain"), "{commands:?}");
    assert!(commands.contains(&"git ls-files -z -co --exclude-standard"), "{commands:?}");
    assert!(found.runs.iter().all(|r| r.ok), "a question answered no isn't a failure: {:#?}", found.runs);
}

#[test]
fn the_checks_change_no_files_or_git_state() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp, "work");
    std::fs::write(dir.join("first"), "changed").unwrap();
    std::fs::write(dir.join("new"), "untracked").unwrap();
    std::fs::write(dir.join(".env"), "SECRET=1").unwrap();
    let plain = tmp.path().join("plain");
    std::fs::create_dir(&plain).unwrap();
    std::fs::write(plain.join("a.txt"), "a").unwrap();
    let before = (snapshot(&dir), snapshot(&plain));

    check_folder(&dir);
    check_folder(&plain);

    assert_eq!((snapshot(&dir), snapshot(&plain)), before);
}

#[test]
fn a_status_git_cannot_read_is_blocking_not_clean() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp, "work");
    std::fs::write(dir.join(".git").join("index"), "not an index").unwrap();

    let found = check_folder(&dir);

    assert_eq!(find(&found, "can't read the folder's uncommitted changes").level, Level::Error);
    assert!(!found.checks.iter().any(|c| c.text == "No uncommitted changes"), "{:#?}", found.checks);
}

#[test]
fn a_bare_repo_or_a_git_folder_is_blocking() {
    let tmp = tempfile::tempdir().unwrap();
    let bare = tmp.path().join("bare.git");
    git(tmp.path(), &["init", "-q", "--bare", bare.to_str().unwrap()]);
    let work = repo(&tmp, "work");

    for dir in [bare, work.join(".git")] {
        let found = check_folder(&dir);

        assert!(found.facts.is_none(), "{dir:?}");
        assert_eq!(find(&found, "git's own data").level, Level::Error, "{dir:?}");
    }
}
