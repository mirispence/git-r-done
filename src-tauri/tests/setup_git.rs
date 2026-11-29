//! The Setup checks of a folder, and Setup plans run, through the real git
//! CLI. (gh needs a signed-in GitHub account, so its checks and the GitHub
//! repository creation aren't run here.)

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::SystemTime;

use git_r_done_lib::setup::{
    Check, FolderChecks, Level, MAX_FILE_BYTES, ProjectType, SetupRun, SetupStep, build_gitignore, check_folder, recheck, run_plan,
};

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

// ---------------------------------------------------------------- Setup plan and run

fn commands(run: &SetupRun) -> Vec<&str> {
    run.runs.iter().map(|r| r.command.as_str()).collect()
}

#[test]
fn initialises_a_plain_folder_and_writes_its_gitignore() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("plain");
    std::fs::create_dir(&dir).unwrap();
    std::fs::write(dir.join("Cargo.toml"), "").unwrap();

    let run = run_plan(&dir, &[SetupStep::Init, SetupStep::CreateGitignore(vec![ProjectType::Rust])]);

    assert!(run.ok, "{:#?}", run.runs);
    assert_eq!(git(&dir, &["branch", "--show-current"]).trim(), "main");
    assert_eq!(std::fs::read_to_string(dir.join(".gitignore")).unwrap(), build_gitignore(&[ProjectType::Rust]));
    assert_eq!(
        commands(&run),
        ["git init -b main", "# write a new .gitignore: Rust entries, .env and OS/editor files"]
    );
    assert_eq!(run.url, None, "no origin yet");
}

#[test]
fn never_overwrites_a_gitignore_and_stops_there() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp, "work");
    std::fs::write(dir.join(".gitignore"), "mine\n").unwrap();

    let run = run_plan(&dir, &[SetupStep::CreateGitignore(vec![]), SetupStep::Commit("x".into())]);

    assert!(!run.ok);
    assert_eq!(std::fs::read_to_string(dir.join(".gitignore")).unwrap(), "mine\n");
    assert_eq!(run.runs.len(), 1, "the commit never ran: {:#?}", run.runs);
    assert!(run.runs[0].output.contains("left as it is"), "{}", run.runs[0].output);
    assert_eq!(git(&dir, &["rev-list", "--count", "HEAD"]).trim(), "1");
}

#[test]
fn adds_env_to_the_gitignore_and_commits_the_pending_changes() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp, "work");
    std::fs::write(dir.join(".gitignore"), "/target").unwrap();
    std::fs::write(dir.join(".env"), "SECRET=1").unwrap();
    std::fs::write(dir.join("first"), "changed").unwrap();

    let run = run_plan(&dir, &[SetupStep::AppendEnv, SetupStep::Commit("Pending changes".into())]);

    assert!(run.ok, "{:#?}", run.runs);
    assert_eq!(std::fs::read_to_string(dir.join(".gitignore")).unwrap(), "/target\n.env\n");
    assert_eq!(git(&dir, &["log", "-1", "--format=%s"]).trim(), "Pending changes");
    assert_eq!(git(&dir, &["status", "--porcelain"]), "", "everything but .env committed");
    assert_eq!(git(&dir, &["ls-files", ".env"]), "", ".env stayed out");
    assert_eq!(
        commands(&run),
        [
            "# append .env to .gitignore",
            "git ls-files -z -co --exclude-standard",
            "git add -A",
            "git commit -m 'Pending changes'"
        ]
    );
}

#[test]
fn refuses_to_commit_a_file_over_100_mb() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp, "work");
    let big = std::fs::File::create(dir.join("video.mp4")).unwrap();
    big.set_len(MAX_FILE_BYTES + 1).unwrap();
    drop(big);

    let run = run_plan(&dir, &[SetupStep::Commit("x".into())]);

    assert!(!run.ok);
    assert_eq!(commands(&run), ["git ls-files -z -co --exclude-standard"], "nothing staged");
    let why = run.runs[0].explanation.as_deref().unwrap();
    assert!(why.contains("video.mp4 (100 MB)"), "{why}");
    assert_eq!(git(&dir, &["status", "--porcelain"]), "?? video.mp4\n", "left as it was");
}

#[test]
fn pushes_to_an_origin_already_set_and_reads_its_web_address() {
    let tmp = tempfile::tempdir().unwrap();
    let remote = tmp.path().join("remote.git");
    git(tmp.path(), &["init", "-q", "--bare", remote.to_str().unwrap()]);
    let dir = repo(&tmp, "work");
    git(&dir, &["remote", "add", "origin", remote.to_str().unwrap()]);

    let run = run_plan(&dir, &[SetupStep::Push("main".into())]);

    assert!(run.ok, "{:#?}", run.runs);
    assert_eq!(git(&dir, &["rev-parse", "--abbrev-ref", "main@{upstream}"]).trim(), "origin/main");
    assert_eq!(run.url, None, "a folder path has no web address");

    git(&dir, &["remote", "set-url", "origin", "git@github.com:someone/work.git"]);
    assert_eq!(run_plan(&dir, &[]).url.as_deref(), Some("https://github.com/someone/work"));
}

#[test]
fn links_origin_unless_one_appeared_meanwhile() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp, "work");
    let link = SetupStep::Link("https://github.com/someone/work.git".into());

    let run = run_plan(&dir, std::slice::from_ref(&link));
    assert!(run.ok, "{:#?}", run.runs);
    assert_eq!(run.url.as_deref(), Some("https://github.com/someone/work"));

    git(&dir, &["remote", "set-url", "origin", "https://example.com/other.git"]);
    let again = run_plan(&dir, &[link]);
    assert!(!again.ok);
    assert!(again.runs[0].output.contains("origin appeared"), "{}", again.runs[0].output);
    assert_eq!(git(&dir, &["remote", "get-url", "origin"]).trim(), "https://example.com/other.git");
}

#[test]
fn a_failed_command_stops_the_plan() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp, "work");

    // Nothing to commit, so the commit fails and the push never runs.
    let run = run_plan(&dir, &[SetupStep::Commit("x".into()), SetupStep::Push("main".into())]);

    assert!(!run.ok);
    assert_eq!(commands(&run).last(), Some(&"git commit -m x"));
    assert!(!run.runs.last().unwrap().ok);
}

#[test]
fn a_plan_no_longer_fits_once_the_branch_or_origin_changes() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp, "work");
    let facts = check_folder(&dir).facts.unwrap();
    assert_eq!(recheck(&dir, &facts), Ok(()));

    git(&dir, &["switch", "-q", "-c", "other"]);
    assert!(recheck(&dir, &facts).unwrap_err().contains("current branch"));

    git(&dir, &["switch", "-q", "main"]);
    git(&dir, &["remote", "add", "origin", "https://example.com/x.git"]);
    assert!(recheck(&dir, &facts).unwrap_err().contains("origin"));

    let plain = tmp.path().join("plain");
    std::fs::create_dir(&plain).unwrap();
    let plain_facts = check_folder(&plain).facts.unwrap();
    git(&plain, &["init", "-q"]);
    assert!(recheck(&plain, &plain_facts).unwrap_err().contains("repository"));
}

#[test]
fn a_plain_folder_now_inside_a_repository_no_longer_fits() {
    let tmp = tempfile::tempdir().unwrap();
    let outer = tmp.path().join("outer");
    let plain = outer.join("plain");
    std::fs::create_dir_all(&plain).unwrap();
    let facts = check_folder(&plain).facts.unwrap();
    assert_eq!(recheck(&plain, &facts), Ok(()));

    git(&outer, &["init", "-q"]);

    assert!(recheck(&plain, &facts).unwrap_err().contains("repository"));
}
