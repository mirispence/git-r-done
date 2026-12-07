//! The Repo List: the Repos this machine tracks, persisted to `state.json`.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::scan::is_repo_root;

/// A Repo as the UI sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Repo {
    /// The Repo's root folder.
    pub path: String,
    /// The root folder's name.
    pub name: String,
    /// Last Used, in milliseconds since the Unix epoch; `None` until the user
    /// first runs an Action on it.
    #[serde(default)]
    pub last_used: Option<u64>,
}

/// What the Settings view shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub scan_roots: Vec<String>,
    /// Excluded Repos: removed from the list, skipped by rescans.
    pub excluded: Vec<String>,
    pub setup_defaults: SetupDefaults,
}

/// What Setup suggests for a GitHub repository it creates, editable each time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SetupDefaults {
    /// The account or organization to create it under; None for the
    /// signed-in GitHub account.
    pub owner: Option<String>,
    /// Whether it starts out private.
    pub private: bool,
}

impl Default for SetupDefaults {
    fn default() -> Self {
        Self { owner: None, private: true }
    }
}

/// How the Repo List is ordered (the ordering itself is the UI's job).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RepoSort {
    /// A–Z by name.
    Name,
    /// Repos with uncommitted changes first.
    Changes,
    /// Most recent commit first.
    RecentCommit,
    /// Last Used, most recent first. Also what an unknown saved value loads
    /// as, so a sort this version doesn't know can't reset the whole file
    /// (serde wants that catch-all last).
    #[default]
    #[serde(other)]
    LastUsed,
}

/// The colour theme: the operating system's light or dark setting, or one
/// chosen outright.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Theme {
    Light,
    Dark,
    /// Follow the operating system. Also what an unknown saved value loads
    /// as, so a theme this version doesn't know can't reset the whole file
    /// (serde wants that catch-all last).
    #[default]
    #[serde(other)]
    System,
}

/// The on-disk shape of `state.json`.
#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct State {
    repos: Vec<Repo>,
    #[serde(default)]
    scan_roots: Vec<String>,
    #[serde(default)]
    excluded: Vec<String>,
    #[serde(default)]
    sort: RepoSort,
    /// Whether the window stays above other windows.
    #[serde(default)]
    pinned: bool,
    /// The colour theme; System until the user picks another.
    #[serde(default)]
    theme: Theme,
    /// What Setup suggests for a GitHub repository it creates.
    #[serde(default)]
    setup_defaults: SetupDefaults,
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

#[derive(Debug, thiserror::Error)]
pub enum AddScanRootError {
    #[error("{path} is not a folder")]
    NotAFolder { path: String },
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
        if !is_repo_root(&folder) {
            return Err(not_a_root());
        }
        let path = display(&folder);
        if let Some(existing) = self.state.repos.iter().find(|r| same_path(&r.path, &path)) {
            return Ok(existing.clone());
        }
        let repo = repo_at(&folder);
        self.change(|state| {
            // Adding an Excluded Repo by hand is the user taking it back.
            state.excluded.retain(|e| !same_path(e, &repo.path));
            state.repos.push(repo.clone());
        })?;
        Ok(repo)
    }

    pub fn settings(&self) -> Settings {
        Settings {
            scan_roots: self.state.scan_roots.clone(),
            excluded: self.state.excluded.clone(),
            setup_defaults: self.state.setup_defaults.clone(),
        }
    }

    pub fn scan_roots(&self) -> Vec<PathBuf> {
        self.state.scan_roots.iter().map(PathBuf::from).collect()
    }

    /// Saves `folder` as a Scan Root; returns it as stored. Scanning it is the
    /// caller's job (see [`RepoList::add_found`]), so the list isn't locked
    /// while the disk is walked.
    pub fn add_scan_root(&mut self, folder: &Path) -> Result<PathBuf, AddScanRootError> {
        let not_a_folder = || AddScanRootError::NotAFolder { path: display(folder) };
        let folder = canonical(folder).map_err(|_| not_a_folder())?;
        if !folder.is_dir() {
            return Err(not_a_folder());
        }
        let path = display(&folder);
        if !self.state.scan_roots.iter().any(|r| same_path(r, &path)) {
            self.change(|state| state.scan_roots.push(path))?;
        }
        Ok(folder)
    }

    /// Lists the Repos a scan found, except those already listed or excluded.
    /// A Repo no longer under any Scan Root is skipped too: its root was
    /// removed while the scan was still walking the disk.
    pub fn add_found(&mut self, found: &[PathBuf]) -> Result<(), StateError> {
        let new: Vec<Repo> = found
            .iter()
            .map(|f| repo_at(f))
            .filter(|f| {
                let known = |p: &String| same_path(p, &f.path);
                let rooted = self.state.scan_roots.iter().any(|root| is_under(&f.path, root));
                rooted && !self.state.repos.iter().any(|r| known(&r.path)) && !self.state.excluded.iter().any(known)
            })
            .collect();
        if new.is_empty() {
            return Ok(());
        }
        self.change(|state| {
            for repo in new {
                if !state.repos.iter().any(|r| same_path(&r.path, &repo.path)) {
                    state.repos.push(repo);
                }
            }
        })
    }

    /// Drops a Repo from the list; its files are never touched. A Repo under a
    /// Scan Root becomes an Excluded Repo so rescans skip it.
    pub fn remove(&mut self, path: &str) -> Result<(), StateError> {
        self.change(|state| {
            state.repos.retain(|r| !same_path(&r.path, path));
            let under_a_root = state.scan_roots.iter().any(|root| is_under(path, root));
            if under_a_root && !state.excluded.iter().any(|e| same_path(e, path)) {
                state.excluded.push(path.to_owned());
            }
        })
    }

    /// Records that the user ran an Action on the Repo at `path` at `when`
    /// (milliseconds since the Unix epoch). A Repo no longer listed is ignored.
    pub fn touch(&mut self, path: &str, when: u64) -> Result<(), StateError> {
        if !self.state.repos.iter().any(|r| same_path(&r.path, path)) {
            return Ok(());
        }
        self.change(|state| {
            for repo in state.repos.iter_mut().filter(|r| same_path(&r.path, path)) {
                repo.last_used = Some(when);
            }
        })
    }

    /// How the Repo List is ordered; Last Used until the user picks another.
    pub fn sort(&self) -> RepoSort {
        self.state.sort
    }

    /// Saves how the Repo List is ordered.
    pub fn set_sort(&mut self, sort: RepoSort) -> Result<(), StateError> {
        self.change(|state| state.sort = sort)
    }

    /// Whether the window is pinned above other windows; off until the user pins it.
    pub fn pinned(&self) -> bool {
        self.state.pinned
    }

    /// Saves whether the window is pinned above other windows.
    pub fn set_pinned(&mut self, pinned: bool) -> Result<(), StateError> {
        self.change(|state| state.pinned = pinned)
    }

    /// The colour theme; System until the user picks another.
    pub fn theme(&self) -> Theme {
        self.state.theme
    }

    /// Saves the colour theme.
    pub fn set_theme(&mut self, theme: Theme) -> Result<(), StateError> {
        self.change(|state| state.theme = theme)
    }

    /// What Setup suggests for a GitHub repository it creates.
    pub fn setup_defaults(&self) -> SetupDefaults {
        self.state.setup_defaults.clone()
    }

    /// Saves what Setup suggests for a GitHub repository it creates.
    pub fn set_setup_defaults(&mut self, defaults: SetupDefaults) -> Result<(), StateError> {
        self.change(|state| state.setup_defaults = defaults)
    }

    /// Lets rescans find an Excluded Repo again.
    pub fn unexclude(&mut self, path: &str) -> Result<(), StateError> {
        self.change(|state| state.excluded.retain(|e| !same_path(e, path)))
    }

    /// Forgets a Scan Root. Its Repos stay listed; exclusions no remaining
    /// root covers are dropped, since nothing rescans them.
    pub fn remove_scan_root(&mut self, path: &str) -> Result<(), StateError> {
        self.change(|state| {
            state.scan_roots.retain(|r| !same_path(r, path));
            let roots = &state.scan_roots;
            state.excluded.retain(|e| roots.iter().any(|root| is_under(e, root)));
        })
    }

    /// Applies `edit` and saves; if saving fails, memory is put back to match
    /// the file, so a retry saves again.
    fn change(&mut self, edit: impl FnOnce(&mut State)) -> Result<(), StateError> {
        let before = self.state.clone();
        edit(&mut self.state);
        self.save().inspect_err(|_| self.state = before)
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

fn repo_at(root: &Path) -> Repo {
    Repo {
        name: root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        path: display(root),
        last_used: None,
    }
}

/// Windows paths compare without regard to case.
fn same_path(a: &str, b: &str) -> bool {
    if cfg!(windows) { a.to_lowercase() == b.to_lowercase() } else { a == b }
}

/// Whether `path` is `root` or inside it, compared folder by folder.
fn is_under(path: &str, root: &str) -> bool {
    let fold = |s: &str| if cfg!(windows) { s.to_lowercase() } else { s.to_owned() };
    Path::new(&fold(path)).starts_with(fold(root))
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

    fn rescan(list: &mut RepoList) {
        let found = crate::scan::find_repos_under(&list.scan_roots());
        list.add_found(&found).unwrap();
    }

    fn listed_names(list: &RepoList) -> Vec<String> {
        let mut names: Vec<_> = list.repos().iter().map(|r| r.name.clone()).collect();
        names.sort();
        names
    }

    /// A Scan Root holding the Repos `alpha` and `beta`, already added and scanned.
    fn scanned_root(dir: &Path) -> (RepoList, PathBuf) {
        let root = dir.join("code");
        repo_root(&root, "alpha");
        repo_root(&root, "beta");
        let mut list = RepoList::load(&dir.join("state.json")).unwrap();
        list.add_scan_root(&root).unwrap();
        rescan(&mut list);
        (list, root)
    }

    fn path_of(list: &RepoList, name: &str) -> String {
        list.repos().iter().find(|r| r.name == name).unwrap().path.clone()
    }

    #[test]
    fn a_scan_root_lists_the_repos_under_it_and_both_survive_a_reload() {
        let dir = tempfile::tempdir().unwrap();
        let (list, _) = scanned_root(dir.path());
        assert_eq!(listed_names(&list), ["alpha", "beta"]);

        let reloaded = RepoList::load(&dir.path().join("state.json")).unwrap();
        assert_eq!(listed_names(&reloaded), ["alpha", "beta"]);
        assert_eq!(reloaded.settings().scan_roots.len(), 1);
    }

    #[test]
    fn a_folder_that_does_not_exist_cannot_be_a_scan_root() {
        let dir = tempfile::tempdir().unwrap();
        let mut list = RepoList::load(&dir.path().join("state.json")).unwrap();
        assert!(matches!(list.add_scan_root(&dir.path().join("gone")), Err(AddScanRootError::NotAFolder { .. })));
        assert!(list.settings().scan_roots.is_empty());
    }

    #[test]
    fn adding_the_same_scan_root_twice_keeps_one() {
        let dir = tempfile::tempdir().unwrap();
        let (mut list, root) = scanned_root(dir.path());
        list.add_scan_root(&root.join("alpha").join("..")).unwrap();
        assert_eq!(list.settings().scan_roots.len(), 1);
    }

    #[test]
    fn removing_a_repo_under_a_scan_root_excludes_it_from_rescans() {
        let dir = tempfile::tempdir().unwrap();
        let (mut list, root) = scanned_root(dir.path());
        let beta = path_of(&list, "beta");

        list.remove(&beta).unwrap();
        rescan(&mut list);
        assert_eq!(listed_names(&list), ["alpha"]);
        assert!(root.join("beta").join(".git").exists(), "files on disk are untouched");

        let mut reloaded = RepoList::load(&dir.path().join("state.json")).unwrap();
        assert_eq!(reloaded.settings().excluded, [beta]);
        rescan(&mut reloaded);
        assert_eq!(listed_names(&reloaded), ["alpha"]);
    }

    #[test]
    fn removing_a_repo_outside_any_scan_root_does_not_exclude_it() {
        let dir = tempfile::tempdir().unwrap();
        let (mut list, _) = scanned_root(dir.path());
        let loose = list.add(&repo_root(dir.path(), "loose")).unwrap();

        list.remove(&loose.path).unwrap();

        assert_eq!(listed_names(&list), ["alpha", "beta"]);
        assert!(list.settings().excluded.is_empty());
    }

    #[test]
    fn an_unexcluded_repo_is_found_by_the_next_rescan() {
        let dir = tempfile::tempdir().unwrap();
        let (mut list, _) = scanned_root(dir.path());
        let beta = path_of(&list, "beta");
        list.remove(&beta).unwrap();

        list.unexclude(&beta).unwrap();
        rescan(&mut list);

        assert_eq!(listed_names(&list), ["alpha", "beta"]);
        assert!(list.settings().excluded.is_empty());
    }

    #[test]
    fn adding_an_excluded_repo_by_hand_unexcludes_it() {
        let dir = tempfile::tempdir().unwrap();
        let (mut list, root) = scanned_root(dir.path());
        list.remove(&path_of(&list, "beta")).unwrap();

        list.add(&root.join("beta")).unwrap();

        assert!(list.settings().excluded.is_empty());
    }

    #[test]
    fn removing_a_scan_root_keeps_its_repos_and_drops_its_exclusions() {
        let dir = tempfile::tempdir().unwrap();
        let (mut list, _) = scanned_root(dir.path());
        list.remove(&path_of(&list, "beta")).unwrap();
        let root = list.settings().scan_roots[0].clone();

        list.remove_scan_root(&root).unwrap();

        assert_eq!(listed_names(&list), ["alpha"]);
        let settings = RepoList::load(&dir.path().join("state.json")).unwrap().settings();
        assert!(settings.scan_roots.is_empty());
        assert!(settings.excluded.is_empty());
    }

    #[test]
    fn a_scan_that_finishes_after_its_scan_root_was_removed_adds_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let (mut list, root) = scanned_root(dir.path());
        list.remove(&path_of(&list, "beta")).unwrap();
        let in_flight = crate::scan::find_repos_under(&list.scan_roots());
        repo_root(&root, "gamma");
        let in_flight_with_gamma = [in_flight, vec![root.join("gamma")]].concat();

        list.remove_scan_root(&list.settings().scan_roots[0].clone()).unwrap();
        list.add_found(&in_flight_with_gamma).unwrap();

        assert_eq!(listed_names(&list), ["alpha"]);
    }

    #[test]
    fn a_rescan_keeps_missing_repos_listed() {
        let dir = tempfile::tempdir().unwrap();
        let (mut list, root) = scanned_root(dir.path());
        std::fs::remove_dir_all(root.join("alpha")).unwrap();

        rescan(&mut list);

        assert_eq!(listed_names(&list), ["alpha", "beta"]);
    }

    #[test]
    fn the_sort_is_last_used_until_chosen_and_the_choice_survives_a_reload() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state.json");
        let mut list = RepoList::load(&state).unwrap();
        assert_eq!(list.sort(), RepoSort::LastUsed);

        list.set_sort(RepoSort::RecentCommit).unwrap();

        assert_eq!(RepoList::load(&state).unwrap().sort(), RepoSort::RecentCommit);
        assert!(std::fs::read_to_string(&state).unwrap().contains(r#""sort": "recentCommit""#));
    }

    #[test]
    fn a_state_file_from_before_sorting_or_with_an_unknown_sort_loads_as_last_used() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state.json");
        std::fs::write(&state, r#"{ "repos": [] }"#).unwrap();
        assert_eq!(RepoList::load(&state).unwrap().sort(), RepoSort::LastUsed);

        std::fs::write(&state, r#"{ "repos": [], "sort": "byStars" }"#).unwrap();
        assert_eq!(RepoList::load(&state).unwrap().sort(), RepoSort::LastUsed);
    }

    #[test]
    fn the_window_is_unpinned_until_pinned_and_the_pin_survives_a_reload() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state.json");
        std::fs::write(&state, r#"{ "repos": [] }"#).unwrap();
        let mut list = RepoList::load(&state).unwrap();
        assert!(!list.pinned());

        list.set_pinned(true).unwrap();

        assert!(RepoList::load(&state).unwrap().pinned());
    }

    #[test]
    fn the_theme_is_system_until_chosen_and_the_choice_survives_a_reload() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state.json");
        let mut list = RepoList::load(&state).unwrap();
        assert_eq!(list.theme(), Theme::System);

        list.set_theme(Theme::Dark).unwrap();

        assert_eq!(RepoList::load(&state).unwrap().theme(), Theme::Dark);
        assert!(std::fs::read_to_string(&state).unwrap().contains(r#""theme": "dark""#));
    }

    #[test]
    fn a_state_file_from_before_themes_or_with_an_unknown_theme_loads_as_system() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state.json");
        std::fs::write(&state, r#"{ "repos": [] }"#).unwrap();
        assert_eq!(RepoList::load(&state).unwrap().theme(), Theme::System);

        std::fs::write(&state, r#"{ "repos": [], "theme": "solarized" }"#).unwrap();
        assert_eq!(RepoList::load(&state).unwrap().theme(), Theme::System);
    }

    #[test]
    fn setup_defaults_start_private_under_the_signed_in_account_and_survive_a_reload() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state.json");
        std::fs::write(&state, r#"{ "repos": [] }"#).unwrap();
        let mut list = RepoList::load(&state).unwrap();
        assert_eq!(list.setup_defaults(), SetupDefaults { owner: None, private: true });

        let chosen = SetupDefaults { owner: Some("my-org".into()), private: false };
        list.set_setup_defaults(chosen.clone()).unwrap();

        assert_eq!(RepoList::load(&state).unwrap().settings().setup_defaults, chosen);
    }
}
