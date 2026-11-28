//! Finding the Repos under a Scan Root.

use std::path::{Path, PathBuf};

/// Every Repo root under `root`, sorted. Stops descending at a repo root, so
/// nested repos and submodules are not listed separately. Skips heavy folders
/// and links, and any folder it can't read.
pub fn find_repos(root: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut pending = vec![root.to_path_buf()];
    while let Some(folder) = pending.pop() {
        if is_repo_root(&folder) {
            found.push(folder);
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&folder) else { continue };
        for entry in entries.flatten() {
            // Links (and Windows junctions) are skipped, so a cycle can't trap the scan.
            let is_plain_dir = entry.file_type().is_ok_and(|t| t.is_dir() && !t.is_symlink());
            if is_plain_dir && !is_heavy(&entry.file_name().to_string_lossy()) {
                pending.push(entry.path());
            }
        }
    }
    found.sort();
    found
}

/// Whether `folder` is the root of a git repository. `.git` is a folder in a
/// normal repo and a file in a worktree.
pub fn is_repo_root(folder: &Path) -> bool {
    folder.join(".git").exists()
}

/// Every Repo root under any of `roots`.
pub fn find_repos_under(roots: &[PathBuf]) -> Vec<PathBuf> {
    roots.iter().flat_map(|root| find_repos(root)).collect()
}

/// Folders that hold dependencies or build output, not the user's Repos.
fn is_heavy(name: &str) -> bool {
    const HEAVY: &[&str] = &["node_modules", "target", "vendor", ".venv", "venv", "__pycache__", ".tox", ".gradle"];
    HEAVY.iter().any(|h| name.eq_ignore_ascii_case(h))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(path: PathBuf) -> PathBuf {
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    fn repo(path: PathBuf) -> PathBuf {
        dir(path.join(".git"));
        path
    }

    fn names(root: &Path) -> Vec<String> {
        find_repos(root)
            .iter()
            .map(|p| p.strip_prefix(root).unwrap().display().to_string().replace('\\', "/"))
            .collect()
    }

    #[test]
    fn finds_repos_at_any_depth() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        repo(root.join("alpha"));
        repo(root.join("work").join("client").join("beta"));
        dir(root.join("empty").join("deeper"));

        assert_eq!(names(root), ["alpha", "work/client/beta"]);
    }

    #[test]
    fn stops_descending_at_a_repo_root() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let outer = repo(root.join("outer"));
        repo(outer.join("nested"));
        // A submodule's .git is a file, not a folder.
        dir(outer.join("lib").join("sub"));
        std::fs::write(outer.join("lib").join("sub").join(".git"), "gitdir: ../../.git/modules/sub").unwrap();

        assert_eq!(names(root), ["outer"]);
    }

    #[test]
    fn a_scan_root_that_is_itself_a_repo_is_the_only_result() {
        let tmp = tempfile::tempdir().unwrap();
        let root = repo(tmp.path().join("solo"));
        repo(root.join("inner"));

        assert_eq!(find_repos(&root), [root]);
    }

    #[test]
    fn a_worktree_whose_git_is_a_file_counts_as_a_repo() {
        let tmp = tempfile::tempdir().unwrap();
        let wt = dir(tmp.path().join("wt"));
        std::fs::write(wt.join(".git"), "gitdir: elsewhere").unwrap();

        assert_eq!(names(tmp.path()), ["wt"]);
    }

    #[test]
    fn skips_heavy_folders() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        for heavy in ["node_modules", "target", "vendor", ".venv"] {
            repo(root.join("app").join(heavy).join("pkg"));
        }
        repo(root.join("kept"));

        assert_eq!(names(root), ["kept"]);
    }

    #[test]
    fn a_missing_scan_root_finds_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(find_repos(&tmp.path().join("gone")).is_empty());
    }
}
