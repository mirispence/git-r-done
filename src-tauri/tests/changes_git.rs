//! Changed files, staging and committing, through the real git CLI.

use std::path::{Path, PathBuf};
use std::process::Command;

use git_r_done_lib::actions::ActionRun;
use git_r_done_lib::changes::{Change, ChangedFile, FileAction, list_changes, run_file_action};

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

/// A repo with `kept.txt`, `edited.txt` and `doomed.txt` committed.
fn repo(tmp: &tempfile::TempDir) -> PathBuf {
    let dir = tmp.path().join("work");
    std::fs::create_dir(&dir).unwrap();
    git(&dir, &["init", "-q", "-b", "main"]);
    git(&dir, &["config", "core.autocrlf", "false"]);
    git(&dir, &["config", "user.name", "Test"]);
    git(&dir, &["config", "user.email", "test@example.com"]);
    for file in ["kept.txt", "edited.txt", "doomed.txt"] {
        write(&dir, file, file);
    }
    git(&dir, &["add", "."]);
    git(&dir, &["commit", "-q", "-m", "first"]);
    dir
}

fn file(path: &str, change: Change, staged: bool, unstaged: bool) -> ChangedFile {
    ChangedFile { path: path.into(), orig_path: None, change, staged, unstaged }
}

#[test]
fn lists_modified_added_deleted_and_untracked_files() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    write(&dir, "edited.txt", "changed");
    std::fs::remove_file(dir.join("doomed.txt")).unwrap();
    write(&dir, "added.txt", "new");
    git(&dir, &["add", "added.txt"]);
    write(&dir, "with space [id].txt", "untracked");

    let mut files = list_changes(&dir).unwrap();
    files.sort_by(|a, b| a.path.cmp(&b.path));

    assert_eq!(
        files,
        vec![
            file("added.txt", Change::Added, true, false),
            file("doomed.txt", Change::Deleted, false, true),
            file("edited.txt", Change::Modified, false, true),
            file("with space [id].txt", Change::Untracked, false, true),
        ]
    );
}

#[test]
fn a_staged_rename_keeps_its_old_path() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    git(&dir, &["mv", "kept.txt", "moved.txt"]);

    let files = list_changes(&dir).unwrap();

    assert_eq!(
        files,
        vec![ChangedFile {
            path: "moved.txt".into(),
            orig_path: Some("kept.txt".into()),
            change: Change::Renamed,
            staged: true,
            unstaged: false,
        }]
    );
}

#[test]
fn a_clean_repo_has_no_changes() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    assert_eq!(list_changes(&dir).unwrap(), vec![]);
}

fn staged_paths(dir: &Path) -> Vec<String> {
    list_changes(dir).unwrap().into_iter().filter(|f| f.staged).map(|f| f.path).collect()
}

fn run(dir: &Path, action: &FileAction) -> Vec<ActionRun> {
    let runs = run_file_action(dir, action).unwrap();
    assert!(runs.iter().all(|r| r.ok), "{runs:?}");
    runs
}

fn paths(paths: &[&str]) -> Vec<String> {
    paths.iter().map(|p| p.to_string()).collect()
}

#[test]
fn staging_and_unstaging_a_file() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    write(&dir, "edited.txt", "changed");
    write(&dir, "new file.txt", "new");

    run(&dir, &FileAction::Stage { paths: paths(&["edited.txt", "new file.txt"]) });
    assert_eq!(staged_paths(&dir), paths(&["edited.txt", "new file.txt"]));

    run(&dir, &FileAction::Unstage { paths: paths(&["new file.txt"]) });
    assert_eq!(staged_paths(&dir), paths(&["edited.txt"]));
}

#[test]
fn staging_a_deleted_file_stages_the_deletion() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    std::fs::remove_file(dir.join("doomed.txt")).unwrap();

    run(&dir, &FileAction::Stage { paths: paths(&["doomed.txt"]) });

    assert_eq!(list_changes(&dir).unwrap(), vec![file("doomed.txt", Change::Deleted, true, false)]);
}

#[test]
fn paths_are_taken_literally_not_as_patterns() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    write(&dir, "[id].txt", "route");
    write(&dir, "i.txt", "matches the pattern [id].txt");

    run(&dir, &FileAction::Stage { paths: paths(&["[id].txt"]) });

    assert_eq!(staged_paths(&dir), paths(&["[id].txt"]));
}

#[test]
fn unstaging_works_before_the_first_commit() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    git(&dir, &["init", "-q", "-b", "main"]);
    write(&dir, "a.txt", "a");
    git(&dir, &["add", "a.txt"]);

    run(&dir, &FileAction::Unstage { paths: paths(&["a.txt"]) });

    assert_eq!(staged_paths(&dir), Vec::<String>::new());
}

#[test]
fn unstaging_a_rename_unstages_both_sides() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    git(&dir, &["mv", "kept.txt", "moved.txt"]);

    run(&dir, &FileAction::Unstage { paths: paths(&["moved.txt", "kept.txt"]) });

    assert_eq!(staged_paths(&dir), Vec::<String>::new());
}

#[test]
fn commit_records_only_the_chosen_files_with_the_message() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    write(&dir, "edited.txt", "changed");
    std::fs::remove_file(dir.join("doomed.txt")).unwrap();
    write(&dir, "new.txt", "new");
    write(&dir, "left out.txt", "not this one");
    git(&dir, &["add", "left out.txt"]);
    write(&dir, "kept.txt", "also left out");

    let runs = run(
        &dir,
        &FileAction::Commit {
            paths: paths(&["edited.txt", "doomed.txt", "new.txt"]),
            message: "Tidy up\n\nWith a body".into(),
        },
    );

    assert_eq!(runs.len(), 2);
    assert_eq!(git(&dir, &["log", "-1", "--format=%B"]).trim_end(), "Tidy up\n\nWith a body");
    let committed = git(&dir, &["show", "--name-status", "--format=", "HEAD"]);
    assert_eq!(committed.trim_end(), "D\tdoomed.txt\nM\tedited.txt\nA\tnew.txt");
    let mut left = list_changes(&dir).unwrap();
    left.sort_by(|a, b| a.path.cmp(&b.path));
    assert_eq!(
        left,
        vec![file("kept.txt", Change::Modified, false, true), file("left out.txt", Change::Added, true, false)]
    );
}

#[test]
fn the_first_commit_of_a_new_repo() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    git(&dir, &["init", "-q", "-b", "main"]);
    git(&dir, &["config", "user.name", "Test"]);
    git(&dir, &["config", "user.email", "test@example.com"]);
    write(&dir, "a.txt", "a");
    write(&dir, "b.txt", "b");

    run(&dir, &FileAction::Commit { paths: paths(&["a.txt"]), message: "first".into() });

    assert_eq!(git(&dir, &["ls-tree", "--name-only", "HEAD"]).trim_end(), "a.txt");
}

#[test]
fn a_failed_step_stops_the_ones_after_it() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);

    let runs = run_file_action(&dir, &FileAction::Commit { paths: paths(&["no such file"]), message: "x".into() }).unwrap();

    assert_eq!(runs.len(), 1);
    assert!(!runs[0].ok);
}

#[test]
fn each_step_shows_its_exact_command_line() {
    let commit = FileAction::Commit { paths: paths(&["a.txt", "my notes.md"]), message: "Say \"hi\"".into() };
    assert_eq!(
        commit.command_lines(),
        vec![
            r#"git --literal-pathspecs add -A -- a.txt "my notes.md""#,
            r#"git --literal-pathspecs commit -m "Say \"hi\"" -- a.txt "my notes.md""#,
        ]
    );
    let unstage = FileAction::Unstage { paths: paths(&["a.txt"]) };
    assert_eq!(unstage.command_lines(), vec!["git --literal-pathspecs reset -q -- a.txt"]);
}

#[test]
fn runs_report_the_command_that_ran() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    write(&dir, "edited.txt", "changed");
    let stage = FileAction::Stage { paths: paths(&["edited.txt"]) };

    let runs = run(&dir, &stage);

    assert_eq!(runs.iter().map(|r| r.command.clone()).collect::<Vec<_>>(), stage.command_lines());
}

#[test]
fn an_action_with_no_files_or_no_message_is_refused() {
    assert!(FileAction::Stage { paths: vec![] }.validate().is_err());
    assert!(FileAction::Commit { paths: paths(&["a"]), message: " \n".into() }.validate().is_err());
    assert!(FileAction::Commit { paths: paths(&["a"]), message: "ok".into() }.validate().is_ok());
}
