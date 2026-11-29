//! Changed files, staging and committing, through the real git CLI.

use std::path::{Path, PathBuf};
use std::process::Command;

use git_r_done_lib::actions::ActionRun;
use git_r_done_lib::changes::{Change, ChangedFile, FileAction, MergeKind, list_changes, run_file_action, unfinished_merge};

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

/// A Commit of `paths`, `untracked` naming those git doesn't track yet.
fn commit(paths_: &[&str], untracked: &[&str], message: &str) -> FileAction {
    FileAction::Commit { paths: paths(paths_), untracked: paths(untracked), message: message.into() }
}

fn committed(dir: &Path) -> String {
    git(dir, &["show", "--name-status", "--format=", "HEAD"]).trim_end().to_string()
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

    let runs = run(&dir, &commit(&["edited.txt", "doomed.txt", "new.txt"], &["new.txt"], "Tidy up\n\nWith a body"));

    assert_eq!(runs.len(), 2);
    assert_eq!(git(&dir, &["log", "-1", "--format=%B"]).trim_end(), "Tidy up\n\nWith a body");
    assert_eq!(committed(&dir), "D\tdoomed.txt\nM\tedited.txt\nA\tnew.txt");
    let mut left = list_changes(&dir).unwrap();
    left.sort_by(|a, b| a.path.cmp(&b.path));
    assert_eq!(
        left,
        vec![file("kept.txt", Change::Modified, false, true), file("left out.txt", Change::Added, true, false)]
    );
}

#[test]
fn commit_takes_an_already_staged_deletion() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    std::fs::remove_file(dir.join("doomed.txt")).unwrap();
    run(&dir, &FileAction::Stage { paths: paths(&["doomed.txt"]) });

    run(&dir, &commit(&["doomed.txt"], &[], "Remove it"));

    assert_eq!(committed(&dir), "D\tdoomed.txt");
}

#[test]
fn commit_takes_both_sides_of_a_staged_rename() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    git(&dir, &["mv", "kept.txt", "moved.txt"]);

    run(&dir, &commit(&["moved.txt", "kept.txt"], &[], "Move it"));

    assert_eq!(committed(&dir), "R100\tkept.txt\tmoved.txt");
    assert_eq!(list_changes(&dir).unwrap(), vec![]);
}

#[test]
fn commit_is_refused_during_a_merge_before_anything_is_staged() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    git(&dir, &["checkout", "-q", "-b", "side"]);
    write(&dir, "kept.txt", "side");
    git(&dir, &["commit", "-q", "-am", "side"]);
    git(&dir, &["checkout", "-q", "main"]);
    write(&dir, "edited.txt", "main");
    git(&dir, &["commit", "-q", "-am", "main"]);
    git(&dir, &["merge", "-q", "--no-commit", "--no-ff", "side"]);
    write(&dir, "new.txt", "new");

    let err = run_file_action(&dir, &commit(&["kept.txt", "new.txt"], &["new.txt"], "Merge")).unwrap_err();

    assert!(err.to_string().contains("merge"), "{err}");
    let new = list_changes(&dir).unwrap().into_iter().find(|f| f.path == "new.txt").unwrap();
    assert_eq!(new.change, Change::Untracked, "nothing was staged");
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

    run(&dir, &commit(&["a.txt"], &["a.txt"], "first"));

    assert_eq!(git(&dir, &["ls-tree", "--name-only", "HEAD"]).trim_end(), "a.txt");
}

#[test]
fn a_failed_step_stops_the_ones_after_it() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);

    let runs = run_file_action(&dir, &commit(&["no such file"], &["no such file"], "x")).unwrap();

    assert_eq!(runs.len(), 1);
    assert!(!runs[0].ok);
}

#[test]
fn each_step_shows_its_exact_command_line() {
    assert_eq!(
        commit(&["a.txt", "my notes.md"], &["my notes.md"], "Say \"hi\" to $HOME, it's done").command_lines(),
        vec![
            r#"git --literal-pathspecs add -- 'my notes.md'"#,
            r#"git --literal-pathspecs commit -m 'Say "hi" to $HOME, it''s done' -- a.txt 'my notes.md'"#,
        ]
    );
    assert_eq!(
        commit(&["a.txt"], &[], "x").command_lines(),
        vec!["git --literal-pathspecs commit -m x -- a.txt"]
    );
    let unstage = FileAction::Unstage { paths: paths(&["a.txt"]) };
    assert_eq!(unstage.command_lines(), vec!["git --literal-pathspecs reset -q -- a.txt"]);
    // PowerShell ends a single-quoted string at curly single quotes too, so they are doubled like '.
    assert_eq!(
        commit(&["x"], &[], "It’s ‘done’ ‚ok‛").command_lines(),
        vec!["git --literal-pathspecs commit -m 'It’’s ‘‘done’’ ‚‚ok‛‛' -- x"]
    );
    // PowerShell 7.3+ passes single-quoted text to git exactly, backslashes and all.
    assert_eq!(
        commit(&["x"], &[], r#"a\"b ends\"#).command_lines(),
        vec![r#"git --literal-pathspecs commit -m 'a\"b ends\' -- x"#]
    );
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
    assert!(commit(&["a"], &[], " \n").validate().is_err());
    assert!(commit(&["a"], &["b"], "ok").validate().is_err(), "an untracked file not being committed");
    assert!(commit(&["a"], &[], "ok").validate().is_ok());
}

/// Runs git for setup where failing is expected (a conflicting merge).
fn git_status(dir: &Path, args: &[&str]) -> bool {
    Command::new("git")
        .args(["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "core.autocrlf=false"])
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap()
        .status
        .success()
}

/// Commits `text` to `kept.txt` on a new branch `side`, and other text to it
/// on `main`, so bringing `side`'s change over conflicts. Leaves `main` out.
fn conflicting_side(dir: &Path) -> String {
    git(dir, &["checkout", "-q", "-b", "side"]);
    write(dir, "kept.txt", "side");
    git(dir, &["commit", "-q", "-am", "Side change"]);
    let side = git(dir, &["rev-parse", "HEAD"]).trim().to_string();
    git(dir, &["checkout", "-q", "main"]);
    write(dir, "kept.txt", "main");
    git(dir, &["commit", "-q", "-am", "Main change"]);
    side
}

#[test]
fn a_conflicted_merge_is_unfinished_with_gits_prepared_message() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    conflicting_side(&dir);
    assert!(!git_status(&dir, &["merge", "side"]));

    let unfinished = unfinished_merge(&dir).unwrap().unwrap();

    assert_eq!(unfinished.kind, MergeKind::Merge);
    // git's "# Conflicts:" comment lines would otherwise be recorded too.
    assert_eq!(unfinished.message, "Merge branch 'side'");
    assert_eq!(list_changes(&dir).unwrap(), vec![file("kept.txt", Change::Conflicted, false, true)]);
}

#[test]
fn a_conflicted_cherry_pick_or_revert_is_unfinished() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    let side = conflicting_side(&dir);

    assert!(!git_status(&dir, &["cherry-pick", &side]));
    let picked = unfinished_merge(&dir).unwrap().unwrap();
    assert_eq!(picked.kind, MergeKind::CherryPick);
    assert!(picked.message.starts_with("Side change"), "{}", picked.message);
    git(&dir, &["cherry-pick", "--abort"]);

    write(&dir, "kept.txt", "later");
    git(&dir, &["commit", "-q", "-am", "Later change"]);
    assert!(!git_status(&dir, &["revert", "--no-edit", "HEAD~1"]));
    assert_eq!(unfinished_merge(&dir).unwrap().unwrap().kind, MergeKind::Revert);
}

#[test]
fn a_repo_with_nothing_under_way_has_no_unfinished_merge() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    assert_eq!(unfinished_merge(&dir).unwrap(), None);
}

fn finish(merge: MergeKind, stage: &[&str], message: &str) -> FileAction {
    FileAction::Finish { merge, stage: paths(stage), message: message.into(), queued: false }
}

#[test]
fn finishing_a_merge_stages_what_is_left_and_commits_it_all() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    conflicting_side(&dir);
    assert!(!git_status(&dir, &["merge", "side"]));
    write(&dir, "kept.txt", "resolved");
    write(&dir, "new.txt", "new");

    // Still conflicted: refused before anything is staged.
    let err = run_file_action(&dir, &finish(MergeKind::Merge, &["new.txt"], "Merge side")).unwrap_err();
    assert!(err.to_string().contains("conflicted"), "{err}");
    assert!(staged_paths(&dir).is_empty());

    git(&dir, &["add", "kept.txt"]);
    let runs = run(&dir, &finish(MergeKind::Merge, &["new.txt"], "Merge side"));

    assert_eq!(runs.len(), 2);
    assert_eq!(git(&dir, &["log", "-1", "--format=%B"]).trim_end(), "Merge side");
    assert_eq!(git(&dir, &["log", "-1", "--format=%P"]).split(' ').count(), 2, "a merge commit");
    assert_eq!(list_changes(&dir).unwrap(), vec![]);
    assert_eq!(unfinished_merge(&dir).unwrap(), None);
}

#[test]
fn finishing_is_refused_unless_that_kind_is_under_way() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    write(&dir, "edited.txt", "changed");

    let err = run_file_action(&dir, &finish(MergeKind::Merge, &["edited.txt"], "x")).unwrap_err();

    assert!(err.to_string().contains("No merge is in progress"), "{err}");
    assert!(staged_paths(&dir).is_empty());
}

#[test]
fn aborting_a_cherry_pick_puts_the_branch_back() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    let side = conflicting_side(&dir);
    let before = git(&dir, &["rev-parse", "HEAD"]);
    assert!(!git_status(&dir, &["cherry-pick", &side]));

    assert!(run_file_action(&dir, &FileAction::Abort { merge: MergeKind::Revert }).is_err(), "not a revert");
    run(&dir, &FileAction::Abort { merge: MergeKind::CherryPick });

    assert_eq!(unfinished_merge(&dir).unwrap(), None);
    assert_eq!(git(&dir, &["rev-parse", "HEAD"]), before);
    assert_eq!(list_changes(&dir).unwrap(), vec![]);
}

#[test]
fn skipping_a_cherry_pick_drops_that_commit_and_carries_on_with_the_queue() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    let side = conflicting_side(&dir);
    // A second commit on `side` that applies cleanly, queued after the conflicting one.
    git(&dir, &["checkout", "-q", "side"]);
    write(&dir, "queued.txt", "queued");
    git(&dir, &["add", "queued.txt"]);
    git(&dir, &["commit", "-q", "-m", "Queued change"]);
    git(&dir, &["checkout", "-q", "main"]);
    assert!(!git_status(&dir, &["cherry-pick", &format!("{side}~1..side")]));
    assert!(unfinished_merge(&dir).unwrap().unwrap().queued);
    // Resolved by keeping main's contents: nothing is left to commit.
    git(&dir, &["checkout", "--ours", "kept.txt"]);
    git(&dir, &["add", "kept.txt"]);
    assert_eq!(list_changes(&dir).unwrap(), vec![]);

    run(&dir, &FileAction::Skip { merge: MergeKind::CherryPick });

    assert_eq!(unfinished_merge(&dir).unwrap(), None);
    assert_eq!(git(&dir, &["log", "-2", "--format=%s"]), "Queued change
Main change
");
    assert_eq!(std::fs::read_to_string(dir.join("kept.txt")).unwrap(), "main");
}

#[test]
fn skipping_is_refused_for_a_merge_or_unless_that_kind_is_under_way() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    let side = conflicting_side(&dir);

    let err = run_file_action(&dir, &FileAction::Skip { merge: MergeKind::CherryPick }).unwrap_err();
    assert!(err.to_string().contains("No cherry-pick is in progress"), "{err}");

    assert!(!git_status(&dir, &["cherry-pick", &side]));
    let err = run_file_action(&dir, &FileAction::Skip { merge: MergeKind::Revert }).unwrap_err();
    assert!(err.to_string().contains("No revert is in progress"), "{err}");
    git(&dir, &["cherry-pick", "--abort"]);

    assert!(!git_status(&dir, &["merge", "side"]));
    let err = run_file_action(&dir, &FileAction::Skip { merge: MergeKind::Merge }).unwrap_err();
    assert!(err.to_string().contains("no commit to skip"), "{err}");
    assert!(FileAction::Skip { merge: MergeKind::Merge }.validate().is_err());
    assert_eq!(unfinished_merge(&dir).unwrap().unwrap().kind, MergeKind::Merge, "the merge is left as it was");
}

#[test]
fn finishing_and_aborting_show_their_exact_command_lines() {
    assert_eq!(
        finish(MergeKind::Merge, &["a.txt", "my notes.md"], "Merge it").command_lines(),
        vec!["git --literal-pathspecs add -A -- a.txt 'my notes.md'", "git commit -m 'Merge it'"]
    );
    assert_eq!(finish(MergeKind::Revert, &[], "x").command_lines(), vec!["git commit -m x"]);
    assert_eq!(FileAction::Abort { merge: MergeKind::CherryPick }.command_lines(), vec!["git cherry-pick --abort"]);
    assert_eq!(FileAction::Skip { merge: MergeKind::Revert }.command_lines(), vec!["git revert --skip"]);
    assert!(finish(MergeKind::Merge, &[], " ").validate().is_err());
    assert!(finish(MergeKind::Merge, &[], "ok").validate().is_ok(), "nothing may be left to stage");
}

#[test]
fn a_prepared_message_keeps_lines_that_merely_start_with_a_hash() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    git(&dir, &["checkout", "-q", "-b", "side"]);
    write(&dir, "kept.txt", "side");
    git(&dir, &["commit", "-q", "-am", "#123 Fix login\n\n#456 too"]);
    let side = git(&dir, &["rev-parse", "HEAD"]).trim().to_string();
    git(&dir, &["checkout", "-q", "main"]);
    write(&dir, "kept.txt", "main");
    git(&dir, &["commit", "-q", "-am", "Main change"]);
    assert!(!git_status(&dir, &["cherry-pick", &side]));

    assert_eq!(unfinished_merge(&dir).unwrap().unwrap().message, "#123 Fix login\n\n#456 too");
    git(&dir, &["cherry-pick", "--abort"]);

    // With another comment prefix, git's Conflicts block uses that instead.
    git(&dir, &["config", "core.commentChar", ";"]);
    assert!(!git_status(&dir, &["cherry-pick", &side]));
    assert_eq!(unfinished_merge(&dir).unwrap().unwrap().message, "#123 Fix login\n\n#456 too");
}

#[test]
fn refusals_read_as_plain_sentences() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    conflicting_side(&dir);
    assert!(!git_status(&dir, &["merge", "side"]));

    let commit_err = run_file_action(&dir, &commit(&["kept.txt"], &[], "x")).unwrap_err().to_string();
    let finish_err = run_file_action(&dir, &finish(MergeKind::Merge, &[], "x")).unwrap_err().to_string();

    for err in [commit_err, finish_err] {
        assert!(!err.contains("  "), "{err:?}");
    }
}

#[test]
fn finishing_one_commit_of_a_cherry_pick_carries_on_with_the_queued_ones() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    conflicting_side(&dir);
    git(&dir, &["checkout", "-q", "side"]);
    write(&dir, "edited.txt", "side again");
    git(&dir, &["commit", "-q", "-am", "Second side change"]);
    git(&dir, &["checkout", "-q", "main"]);
    assert!(!git_status(&dir, &["cherry-pick", "main..side"]));
    let unfinished = unfinished_merge(&dir).unwrap().unwrap();
    assert!(unfinished.queued);
    assert_eq!(unfinished.commit, git(&dir, &["rev-parse", "side~1"]).trim(), "the commit being picked");
    write(&dir, "kept.txt", "resolved");
    git(&dir, &["add", "kept.txt"]);

    let not_queued = finish(MergeKind::CherryPick, &[], "Side change");
    assert!(run_file_action(&dir, &not_queued).is_err(), "the queue would be left behind");
    let action = FileAction::Finish {
        merge: MergeKind::CherryPick,
        stage: vec![],
        message: "Side change".into(),
        queued: true,
    };
    assert_eq!(action.command_lines(), vec!["git commit -m 'Side change'", "git cherry-pick --continue"]);
    let runs = run(&dir, &action);

    assert_eq!(runs.len(), 2);
    assert_eq!(git(&dir, &["log", "-2", "--format=%s"]).trim_end(), "Second side change\nSide change");
    assert_eq!(unfinished_merge(&dir).unwrap(), None);
}

#[test]
fn a_single_commit_cherry_pick_has_nothing_queued() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = repo(&tmp);
    let side = conflicting_side(&dir);
    assert!(!git_status(&dir, &["cherry-pick", &side]));
    assert!(!unfinished_merge(&dir).unwrap().unwrap().queued);
}
