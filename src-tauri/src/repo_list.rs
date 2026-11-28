//! The Repo List: the Repos this machine tracks, persisted to `state.json`.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// A Repo as the UI sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Repo {
    /// The Repo's root folder.
    pub path: String,
    /// The root folder's name.
    pub name: String,
}

/// The on-disk shape of `state.json`.
#[derive(Default, Serialize, Deserialize)]
struct State {
    repos: Vec<Repo>,
}

#[derive(Debug, thiserror::Error)]
pub enum StateError {
    #[error("could not read or write {path}: {source}")]
    Io { path: String, source: std::io::Error },
    #[error("{path} is not valid: {source}")]
    Parse { path: String, source: serde_json::Error },
}

impl StateError {
    fn io(file: &Path) -> impl FnOnce(std::io::Error) -> Self + '_ {
        move |source| Self::Io { path: display(file), source }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum AddRepoError {
    #[error("{path} is not the root folder of a git repository")]
    NotARepoRoot { path: String },
    #[error(transparent)]
    State(#[from] StateError),
}

/// The Repo List, backed by a `state.json` file.
pub struct RepoList {
    file: PathBuf,
    state: State,
}

impl RepoList {
    /// Loads the list from `file`; a missing file is an empty list.
    pub fn load(file: &Path) -> Result<Self, StateError> {
        let state = match std::fs::read(file) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|source| StateError::Parse { path: display(file), source })?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => State::default(),
            Err(e) => return Err(StateError::io(file)(e)),
        };
        Ok(Self { file: file.to_path_buf(), state })
    }

    /// Like [`RepoList::load`], but a file that won't parse is renamed to
    /// `<name>.bad` and the list starts empty, so a bad file can't stop the app
    /// starting and is kept for the user to inspect.
    pub fn load_or_reset(file: &Path) -> Result<Self, StateError> {
        match Self::load(file) {
            Err(StateError::Parse { .. }) => {
                let mut bad = file.as_os_str().to_owned();
                bad.push(".bad");
                std::fs::rename(file, &bad).map_err(StateError::io(file))?;
                Ok(Self { file: file.to_path_buf(), state: State::default() })
            }
            other => other,
        }
    }

    pub fn repos(&self) -> &[Repo] {
        &self.state.repos
    }

    /// Adds the Repo rooted at `folder` and saves the list.
    pub fn add(&mut self, folder: &Path) -> Result<Repo, AddRepoError> {
        let not_a_root = || AddRepoError::NotARepoRoot { path: display(folder) };
        let folder = canonical(folder).map_err(|_| not_a_root())?;
        if !folder.join(".git").exists() {
            return Err(not_a_root());
        }
        let path = display(&folder);
        if let Some(existing) = self.state.repos.iter().find(|r| same_path(&r.path, &path)) {
            return Ok(existing.clone());
        }
        let repo = Repo {
            name: folder.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            path,
        };
        self.state.repos.push(repo.clone());
        if let Err(e) = self.save() {
            // Keep memory matching the file, so a retry saves again.
            self.state.repos.pop();
            return Err(e.into());
        }
        Ok(repo)
    }

    fn save(&self) -> Result<(), StateError> {
        if let Some(parent) = self.file.parent() {
            std::fs::create_dir_all(parent).map_err(StateError::io(&self.file))?;
        }
        // Write beside the file then rename over it, so a crash mid-write can't
        // leave a half-written list.
        let text = serde_json::to_string_pretty(&self.state).expect("state serialises");
        let mut temp = self.file.as_os_str().to_owned();
        temp.push(".tmp");
        std::fs::write(&temp, text).map_err(StateError::io(&self.file))?;
        std::fs::rename(&temp, &self.file).map_err(StateError::io(&self.file))
    }
}

/// The absolute, resolved form of `path`, without Windows' `\\?\` prefix.
fn canonical(path: &Path) -> std::io::Result<PathBuf> {
    let resolved = std::fs::canonicalize(path)?;
    let text = resolved.display().to_string();
    Ok(match text.strip_prefix(r"\\?\") {
        Some(unc) if unc.starts_with(r"UNC\") => PathBuf::from(format!(r"\\{}", &unc[4..])),
        Some(local) => PathBuf::from(local),
        None => resolved,
    })
}

/// Windows paths compare without regard to case.
fn same_path(a: &str, b: &str) -> bool {
    if cfg!(windows) { a.eq_ignore_ascii_case(b) } else { a == b }
}

fn display(path: &Path) -> String {
    path.display().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo_root(parent: &Path, name: &str) -> PathBuf {
        let root = parent.join(name);
        std::fs::create_dir_all(root.join(".git")).unwrap();
        root
    }

    #[test]
    fn an_added_repo_is_listed_and_survives_a_reload() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state.json");
        let root = repo_root(dir.path(), "alpha");

        let mut list = RepoList::load(&state).unwrap();
        let added = list.add(&root).unwrap();
        assert!(!added.path.starts_with(r"\\?\"), "{}", added.path);

        let reloaded = RepoList::load(&state).unwrap();
        let names: Vec<_> = reloaded.repos().iter().map(|r| r.name.as_str()).collect();
        assert_eq!(names, ["alpha"]);
    }

    #[test]
    fn a_folder_that_is_not_a_repo_root_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state.json");
        let plain = dir.path().join("plain");
        std::fs::create_dir_all(&plain).unwrap();
        let inside = repo_root(dir.path(), "alpha").join("src");
        std::fs::create_dir_all(&inside).unwrap();

        let mut list = RepoList::load(&state).unwrap();
        assert!(matches!(list.add(&plain), Err(AddRepoError::NotARepoRoot { .. })));
        assert!(matches!(list.add(&inside), Err(AddRepoError::NotARepoRoot { .. })));
        assert!(list.repos().is_empty());
    }

    #[test]
    fn an_unreadable_state_file_is_set_aside_and_the_list_starts_empty() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state.json");
        std::fs::write(&state, "{ not json").unwrap();

        let list = RepoList::load_or_reset(&state).unwrap();

        assert!(list.repos().is_empty());
        let kept = std::fs::read_to_string(dir.path().join("state.json.bad")).unwrap();
        assert_eq!(kept, "{ not json");
    }

    #[test]
    fn a_state_file_that_is_not_utf8_is_set_aside_too() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state.json");
        std::fs::write(&state, [0xff, 0xfe, 0x00]).unwrap();

        let list = RepoList::load_or_reset(&state).unwrap();

        assert!(list.repos().is_empty());
        assert_eq!(std::fs::read(dir.path().join("state.json.bad")).unwrap(), [0xff, 0xfe, 0x00]);
    }

    #[test]
    fn a_repo_that_could_not_be_saved_is_not_listed() {
        let dir = tempfile::tempdir().unwrap();
        let blocker = dir.path().join("blocker");
        std::fs::write(&blocker, "").unwrap();
        let state = blocker.join("state.json"); // its parent is a file, so saving fails
        let root = repo_root(dir.path(), "alpha");

        let mut list = RepoList::load(&state).unwrap();
        assert!(matches!(list.add(&root), Err(AddRepoError::State(_))));
        assert!(list.repos().is_empty());
        assert!(list.add(&root).is_err(), "a retry must try to save again");
    }

    #[test]
    fn adding_the_same_repo_twice_keeps_one_entry() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state.json");
        let root = repo_root(dir.path(), "alpha");
        let same_root_written_differently = dir.path().join("alpha").join("src").join("..");
        std::fs::create_dir_all(root.join("src")).unwrap();

        let mut list = RepoList::load(&state).unwrap();
        let first = list.add(&root).unwrap();
        let second = list.add(&same_root_written_differently).unwrap();
        assert_eq!(first, second);
        if cfg!(windows) {
            let upper = PathBuf::from(root.display().to_string().to_uppercase());
            assert_eq!(list.add(&upper).unwrap(), first);
        }

        assert_eq!(RepoList::load(&state).unwrap().repos().len(), 1);
    }
}
