//! Repo Status: branch, uncommitted changes and ahead/behind, read from local
//! git only (`git status` never contacts the remote).

use std::path::Path;

use serde::Serialize;

use crate::git::{self, GitError};
use crate::scan::is_repo_root;

/// A Repo's Repo Status.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoStatus {
    pub head: Head,
    /// Whether there are uncommitted changes, untracked files included.
    pub dirty: bool,
    /// Ahead/behind counts; `None` when the branch has no upstream.
    pub upstream: Option<Upstream>,
    /// When HEAD was committed, in milliseconds since the Unix epoch; `None`
    /// before the first commit.
    pub last_commit: Option<u64>,
}

/// What HEAD points at.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Head {
    Branch { name: String },
    /// Detached HEAD at this abbreviated commit.
    Detached { commit: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Upstream {
    pub ahead: u32,
    pub behind: u32,
}

#[derive(Debug, thiserror::Error)]
pub enum StatusError {
    /// A Missing Repo: its folder is gone or is no longer a git repository.
    #[error("{path} is gone or is no longer a git repository")]
    Missing { path: String },
    /// An Action that can't run in the Repo's current state; nothing was changed.
    #[error("{reason}")]
    Refused { reason: String },
    #[error(transparent)]
    Git(#[from] GitError),
}

/// Reads the Repo Status of the Repo at `root`. `--no-optional-locks` keeps a
/// background refresh from taking index locks the user's own git might need.
pub fn read_status(root: &Path) -> Result<RepoStatus, StatusError> {
    if !is_repo_root(root) {
        return Err(StatusError::Missing { path: root.display().to_string() });
    }
    let output = git::run(root, &["--no-optional-locks", "status", "--porcelain=v2", "--branch", "--untracked-files=normal"])?;
    let mut status = parse_status(&output);
    if !output.lines().any(|l| l == "# branch.oid (initial)") {
        // Only the most-recent-commit sort uses this, so failing to read it
        // leaves it unknown rather than failing the whole Repo Status.
        let seconds = git::run(root, &["--no-optional-locks", "log", "-1", "--format=%ct", "HEAD"]).ok();
        status.last_commit = seconds.and_then(|s| s.trim().parse::<u64>().ok()).map(|s| s * 1000);
    }
    Ok(status)
}

/// Parses `git status --porcelain=v2 --branch` output; `last_commit` is left
/// for the caller, as status doesn't report it.
pub fn parse_status(output: &str) -> RepoStatus {
    let mut branch = None;
    let mut commit = String::new();
    let mut upstream = None;
    let mut dirty = false;
    for line in output.lines() {
        if let Some(header) = line.strip_prefix("# ") {
            let (key, value) = header.split_once(' ').unwrap_or((header, ""));
            match key {
                "branch.oid" => commit = value.chars().take(7).collect(),
                "branch.head" if value != "(detached)" => branch = Some(value.to_string()),
                "branch.ab" => upstream = parse_ahead_behind(value),
                _ => {}
            }
        } else if !line.is_empty() {
            dirty = true;
        }
    }
    let head = match branch {
        Some(name) => Head::Branch { name },
        None => Head::Detached { commit },
    };
    RepoStatus { head, dirty, upstream, last_commit: None }
}

/// `+2 -1` → ahead 2, behind 1.
fn parse_ahead_behind(value: &str) -> Option<Upstream> {
    let (ahead, behind) = value.split_once(' ')?;
    Some(Upstream {
        ahead: ahead.strip_prefix('+')?.parse().ok()?,
        behind: behind.strip_prefix('-')?.parse().ok()?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_clean_branch_tracking_an_upstream() {
        let status = parse_status(
            "# branch.oid 1234567890abcdef1234567890abcdef12345678\n\
             # branch.head main\n\
             # branch.upstream origin/main\n\
             # branch.ab +2 -1\n",
        );
        assert_eq!(
            status,
            RepoStatus {
                head: Head::Branch { name: "main".into() },
                dirty: false,
                upstream: Some(Upstream { ahead: 2, behind: 1 }),
                last_commit: None,
            }
        );
    }

    #[test]
    fn a_detached_head_shows_the_short_commit() {
        let status = parse_status(
            "# branch.oid 1234567890abcdef1234567890abcdef12345678\n# branch.head (detached)\n",
        );
        assert_eq!(status.head, Head::Detached { commit: "1234567".into() });
        assert_eq!(status.upstream, None);
    }

    #[test]
    fn changed_or_untracked_files_mark_it_dirty() {
        let header = "# branch.oid 1234567890abcdef1234567890abcdef12345678\n# branch.head main\n";
        let changed = "1 .M N... 100644 100644 100644 abc abc src/lib.rs\n";
        let untracked = "? notes.txt\n";
        let conflict = "u UU N... 100644 100644 100644 100644 a b c x.rs\n";
        assert!(!parse_status(header).dirty);
        assert!(parse_status(&format!("{header}{changed}")).dirty);
        assert!(parse_status(&format!("{header}{untracked}")).dirty);
        assert!(parse_status(&format!("{header}{conflict}")).dirty);
    }

    #[test]
    fn a_new_repo_with_no_commits_shows_its_branch() {
        let status = parse_status("# branch.oid (initial)\n# branch.head main\n");
        assert_eq!(status.head, Head::Branch { name: "main".into() });
    }

    #[test]
    fn an_upstream_that_is_gone_has_no_counts() {
        // git prints branch.upstream but no branch.ab when the upstream is gone.
        let status = parse_status(
            "# branch.oid 1234567890abcdef1234567890abcdef12345678\n# branch.head main\n# branch.upstream origin/main\n",
        );
        assert_eq!(status.upstream, None);
    }
}
