//! Setup checks: what Setup would find in a folder, read before anything is
//! changed (the read-only half of the earlier `git_init_tool.py`). Every
//! command here only reads: none writes files or git state, and `status`
//! runs with `--no-optional-locks`, so it doesn't even refresh the index.

use std::path::Path;

use serde::Serialize;

use crate::actions::{ActionRun, program_line};
use crate::git;

/// GitHub rejects files larger than this.
pub const MAX_FILE_BYTES: u64 = 100 * 1024 * 1024;

/// How a check came out. An Error is blocking: Setup can't run until it is fixed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Level {
    Ok,
    Info,
    Warn,
    Error,
}

/// One line of the Setup checks.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Check {
    pub level: Level,
    pub text: String,
}

fn check(level: Level, text: impl Into<String>) -> Check {
    Check { level, text: text.into() }
}

/// A kind of project, recognised by its files, whose `.gitignore` template Setup uses.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum ProjectType {
    Laravel,
    Node,
    Python,
    Rust,
}

/// A file GitHub would reject for its size, by its path from the folder (with `/`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LargeFile {
    pub path: String,
    pub bytes: u64,
}

/// What the checks learned of a folder that Setup can work on.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderFacts {
    /// Whether the folder is already the root of a git repository.
    pub is_repo: bool,
    pub has_commits: bool,
    /// The current branch; None outside a repository or on a detached HEAD.
    pub branch: Option<String>,
    /// Whether there are uncommitted changes, untracked files included.
    pub dirty: bool,
    /// Where the remote named origin points, if there is one.
    pub origin: Option<String>,
    pub has_gitignore: bool,
    /// Whether a top-level `.env` file is (or would be) ignored.
    pub env_ignored: bool,
    pub project_types: Vec<ProjectType>,
    pub large_files: Vec<LargeFile>,
}

/// Whether a repository name is free on GitHub.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GithubCheck {
    /// The repository name checked.
    pub name: String,
    pub check: Check,
    /// The repository's web address, when it already exists.
    pub url: Option<String>,
    /// The commands the check ran, for the log.
    pub runs: Vec<ActionRun>,
}

/// Everything the Setup checks found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupChecks {
    pub folder: String,
    /// The suggested repository name: the folder's name, sanitized.
    pub name: String,
    /// The GitHub username, if gh is signed in.
    pub owner: Option<String>,
    pub checks: Vec<Check>,
    /// None when the folder can't be set up at all: git is missing, or it is
    /// inside another repository, or its `.git` is unusable.
    pub facts: Option<FolderFacts>,
    /// Whether the suggested name is free on GitHub; None without facts, or
    /// when origin is already set, so no GitHub repository will be created.
    pub github: Option<GithubCheck>,
    /// The commands the checks ran, for the log.
    pub runs: Vec<ActionRun>,
}

/// Runs every Setup check on `folder`. Changes nothing.
pub fn run_checks(folder: &Path) -> SetupChecks {
    let mut r = Runner::new(folder);
    let name = sanitize_repo_name(folder.file_name().map(|n| n.to_string_lossy()).unwrap_or_default().trim());
    let tools = check_tools(&mut r);
    let mut checks = tools.checks;
    let mut facts = None;
    if tools.git_found {
        let found = check_folder(folder);
        checks.extend(found.checks);
        r.runs.extend(found.runs);
        facts = found.facts;
    }
    let github = facts
        .as_ref()
        .filter(|f| f.origin.is_none())
        .map(|_| check_github(folder, tools.owner.as_deref(), &name));
    SetupChecks { folder: folder.display().to_string(), name, owner: tools.owner, checks, facts, github, runs: r.runs }
}

/// What the commands answered; `code` is None when the program wouldn't start.
struct Answer {
    code: Option<i32>,
    stdout: String,
    stderr: String,
}

impl Answer {
    fn ok(&self) -> bool {
        self.code == Some(0)
    }
}

/// Runs the checks' commands in one folder, keeping each for the log.
struct Runner<'a> {
    dir: &'a Path,
    runs: Vec<ActionRun>,
}

impl<'a> Runner<'a> {
    fn new(dir: &'a Path) -> Self {
        Self { dir, runs: Vec::new() }
    }

    /// Runs `program args` and logs it. A `probe` asks a question to which a
    /// non-zero exit is a normal answer ("not a repository"), so it isn't
    /// logged as a failure. `quiet` logs how many lines came out instead of
    /// the lines themselves (file lists).
    fn run(&mut self, program: &str, args: &[&str], probe: bool, quiet: bool) -> Answer {
        let command = program_line(program, args);
        let out = match git::run_program_output(program, self.dir, args) {
            Ok(out) => out,
            Err(e) => {
                let output = format!("could not start {program}: {e}");
                self.runs.push(ActionRun { command, ok: false, output, explanation: None });
                return Answer { code: None, stdout: String::new(), stderr: e.to_string() };
            }
        };
        let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
        let stderr = String::from_utf8_lossy(&out.stderr).into_owned();
        let code = out.status.code().unwrap_or(-1);
        let mut shown = Vec::new();
        let printed = stdout.trim();
        if !printed.is_empty() {
            if quiet {
                let lines = printed.split(['\n', '\0']).filter(|l| !l.is_empty()).count();
                shown.push(format!("({lines} lines of output not shown)"));
            } else {
                shown.push(printed.to_owned());
            }
        }
        if !stderr.trim().is_empty() {
            shown.push(stderr.trim().to_owned());
        }
        if code != 0 {
            shown.push(format!("(exit code {code})"));
        }
        self.runs.push(ActionRun { command, ok: code == 0 || probe, output: shown.join("\n"), explanation: None });
        Answer { code: Some(code), stdout, stderr }
    }
}

/// What the tools check found.
struct ToolChecks {
    checks: Vec<Check>,
    owner: Option<String>,
    git_found: bool,
}

/// git and gh on PATH, gh signed in, and the GitHub username.
fn check_tools(r: &mut Runner) -> ToolChecks {
    let git_found = r.run("git", &["--version"], false, false).code.is_some();
    let gh_found = r.run("gh", &["--version"], false, false).code.is_some();
    let mut checks = Vec::new();
    let mut owner = None;
    let missing: Vec<&str> = [("git", git_found), ("gh", gh_found)].iter().filter(|t| !t.1).map(|t| t.0).collect();
    if missing.is_empty() {
        checks.push(check(Level::Ok, "git and gh are on PATH"));
    } else {
        let names = missing.join(" and ");
        checks.push(check(Level::Error, format!("Not found on PATH: {names}. Install it, then restart git-r-done.")));
    }
    if gh_found {
        if r.run("gh", &["auth", "status"], false, false).ok() {
            checks.push(check(Level::Ok, "gh is signed in to GitHub"));
            let user = r.run("gh", &["api", "user", "--jq", ".login"], false, false);
            let login = user.stdout.trim();
            if user.ok() && !login.is_empty() {
                checks.push(check(Level::Ok, format!("GitHub username: {login}")));
                owner = Some(login.to_owned());
            } else {
                checks.push(check(Level::Error, "Couldn't read your GitHub username (gh api user failed)."));
            }
        } else {
            checks.push(check(Level::Error, "gh is not signed in to GitHub. Run 'gh auth login' in a terminal."));
        }
    }
    ToolChecks { checks, owner, git_found }
}

/// What the folder checks found.
pub struct FolderChecks {
    pub checks: Vec<Check>,
    /// None when the folder can't be set up at all.
    pub facts: Option<FolderFacts>,
    pub runs: Vec<ActionRun>,
}

/// The checks of the folder itself, which need git but not gh: identity,
/// repository state, `.gitignore` and `.env`, project type and large files.
pub fn check_folder(folder: &Path) -> FolderChecks {
    let mut r = Runner::new(folder);
    let (checks, facts) = folder_checks(&mut r, folder, MAX_FILE_BYTES);
    FolderChecks { checks, facts, runs: r.runs }
}

fn folder_checks(r: &mut Runner, folder: &Path, max_bytes: u64) -> (Vec<Check>, Option<FolderFacts>) {
    let mut checks = Vec::new();
    let unset: Vec<&str> = ["user.name", "user.email"]
        .into_iter()
        .filter(|key| r.run("git", &["config", key], true, false).stdout.trim().is_empty())
        .collect();
    if unset.is_empty() {
        checks.push(check(Level::Ok, "git user.name and user.email are set"));
    } else {
        let fixes: Vec<String> = unset.iter().map(|k| format!("git config --global {k} '…'")).collect();
        checks.push(check(Level::Error, format!("git can't commit until it knows who you are. Run: {}", fixes.join("; "))));
    }

    let mut facts = FolderFacts::default();
    let top = r.run("git", &["rev-parse", "--show-toplevel"], true, false);
    if top.ok() {
        let top = top.stdout.trim();
        if same_path(Path::new(top), folder) {
            facts.is_repo = true;
            checks.push(check(Level::Ok, "The folder is the root of a git repository"));
        } else {
            let top = top.replace('/', std::path::MAIN_SEPARATOR_STR);
            checks.push(check(
                Level::Error,
                format!("The folder is inside another repository ({top}) without being a repository root itself. Choose a different folder."),
            ));
            return (checks, None);
        }
    } else if folder.join(".git").exists() {
        let reason = top.stderr.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("unknown error");
        checks.push(check(Level::Error, format!("The folder has a .git entry that git can't use: {reason}")));
        return (checks, None);
    } else if r.run("git", &["rev-parse", "--is-inside-git-dir"], true, false).stdout.trim() == "true" {
        // A bare repository, or a repository's own .git folder: git data, not a project.
        checks.push(check(
            Level::Error,
            "The folder holds git's own data (a bare repository or a .git folder), not a project. Choose the project folder instead.",
        ));
        return (checks, None);
    } else {
        checks.push(check(Level::Info, "Not a git repository yet; Setup will initialise it on branch main"));
    }

    if facts.is_repo {
        facts.has_commits = r.run("git", &["rev-parse", "--verify", "--quiet", "HEAD"], true, false).ok();
        let branch = r.run("git", &["branch", "--show-current"], false, false).stdout.trim().to_owned();
        facts.branch = (!branch.is_empty()).then_some(branch);
        let status = r.run("git", &["--no-optional-locks", "status", "--porcelain"], false, true);
        facts.dirty = !status.stdout.trim().is_empty();
        if facts.has_commits {
            checks.push(match &facts.branch {
                Some(b) => check(Level::Ok, format!("Has commits; the current branch is {b}")),
                None => check(Level::Warn, "Has commits, but HEAD is detached (not on a branch), so pushing will fail"),
            });
            if status.ok() {
                checks.push(if facts.dirty {
                    check(Level::Warn, "There are uncommitted changes; Setup will ask whether to commit them")
                } else {
                    check(Level::Ok, "No uncommitted changes")
                });
            }
        } else {
            checks.push(check(Level::Info, "No commits yet; Setup will make the first commit"));
        }
        if !status.ok() {
            let reason = status.stderr.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("git status failed");
            checks.push(check(Level::Error, format!("git can't read the folder's uncommitted changes: {reason}")));
        }
        let origin = r.run("git", &["remote", "get-url", "origin"], true, false);
        if origin.ok() {
            let url = origin.stdout.trim().to_owned();
            checks.push(check(Level::Info, format!("Remote origin: {url}, so no GitHub repository will be created")));
            facts.origin = Some(url);
        } else {
            checks.push(check(Level::Info, "No remote named origin"));
        }
    }

    facts.project_types = detect_project_types(folder);
    checks.push(if facts.project_types.is_empty() {
        check(Level::Info, "Project type: none recognised (Laravel, Node, Python and Rust are)")
    } else {
        let names: Vec<String> = facts.project_types.iter().map(|t| format!("{t:?}")).collect();
        check(Level::Info, format!("Project type: {}", names.join(", ")))
    });

    let gitignore = folder.join(".gitignore");
    facts.has_gitignore = gitignore.is_file();
    let env_exists = folder.join(".env").exists();
    let by_text = || {
        facts.has_gitignore
            && std::fs::read(&gitignore).is_ok_and(|bytes| gitignore_ignores_env(&String::from_utf8_lossy(&bytes)))
    };
    facts.env_ignored = if facts.is_repo {
        // --no-index: whether the rules ignore it, even when it is already tracked.
        match r.run("git", &["check-ignore", "-q", "--no-index", ".env"], true, false).code {
            Some(0) => true,
            Some(1) => false,
            _ => by_text(),
        }
    } else {
        by_text()
    };
    if !facts.has_gitignore {
        checks.push(check(Level::Info, "No .gitignore; Setup will create one for the project type, plus .env"));
    } else {
        checks.push(check(Level::Ok, ".gitignore exists (Setup never overwrites it)"));
        if facts.env_ignored {
            checks.push(check(Level::Ok, ".env is ignored"));
        } else {
            let level = if env_exists { Level::Warn } else { Level::Info };
            let exists = if env_exists { " and a .env file exists" } else { "" };
            checks.push(check(level, format!(".env is not ignored{exists}; Setup will ask whether to add it to .gitignore")));
        }
    }
    if env_exists
        && facts.is_repo
        && r.run("git", &["ls-files", "--error-unmatch", ".env"], true, false).ok()
    {
        checks.push(check(Level::Warn, ".env is already tracked by git; ignoring it won't remove it from the repository"));
    }

    let (large, unverified) = large_files(r, folder, facts.is_repo, max_bytes);
    checks.push(if large.is_empty() {
        check(Level::Ok, format!("No files over {} MB", max_bytes / 1024 / 1024))
    } else {
        let note = if unverified {
            " (before git init, .gitignore rules can't be applied; Setup checks again before committing)"
        } else {
            ""
        };
        let list: Vec<String> = large.iter().map(|f| format!("  {} ({} MB)", f.path, f.bytes / 1024 / 1024)).collect();
        check(Level::Warn, format!("Files over 100 MB that GitHub will reject{note}:\n{}", list.join("\n")))
    });
    facts.large_files = large;
    (checks, Some(facts))
}

/// Files over `max_bytes` that a commit of everything would include, sorted
/// by path, and whether ignore rules went unapplied (no repository yet, so
/// every file but `.git` was looked at).
fn large_files(r: &mut Runner, folder: &Path, is_repo: bool, max_bytes: u64) -> (Vec<LargeFile>, bool) {
    let mut found = Vec::new();
    let listed = is_repo.then(|| r.run("git", &["ls-files", "-z", "-co", "--exclude-standard"], false, true));
    let unverified = match listed {
        Some(answer) if answer.ok() => {
            for path in answer.stdout.split('\0').filter(|p| !p.is_empty()) {
                if let Ok(meta) = std::fs::metadata(folder.join(path))
                    && meta.len() > max_bytes
                {
                    found.push(LargeFile { path: path.to_owned(), bytes: meta.len() });
                }
            }
            false
        }
        _ => {
            let mut pending = vec![folder.to_path_buf()];
            while let Some(dir) = pending.pop() {
                let Ok(entries) = std::fs::read_dir(&dir) else { continue };
                for entry in entries.flatten() {
                    let Ok(kind) = entry.file_type() else { continue };
                    if kind.is_dir() {
                        if entry.file_name() != ".git" {
                            pending.push(entry.path());
                        }
                    } else if let Ok(meta) = entry.metadata()
                        && meta.is_file()
                        && meta.len() > max_bytes
                    {
                        let rel = entry.path().strip_prefix(folder).map(|p| p.display().to_string()).unwrap_or_default();
                        found.push(LargeFile { path: rel.replace('\\', "/"), bytes: meta.len() });
                    }
                }
            }
            true
        }
    };
    found.sort_by(|a, b| a.path.cmp(&b.path));
    (found, unverified)
}

/// Checks whether `name` is free under `owner` on GitHub, with gh run in `dir`.
pub fn check_github(dir: &Path, owner: Option<&str>, name: &str) -> GithubCheck {
    let mut r = Runner::new(dir);
    let (check, url) = github_check(&mut r, owner, name);
    GithubCheck { name: name.to_owned(), check, url, runs: r.runs }
}

fn github_check(r: &mut Runner, owner: Option<&str>, name: &str) -> (Check, Option<String>) {
    if !valid_repo_name(name) {
        return (check(Level::Error, "The repository name is empty, too long (over 100 characters) or not allowed"), None);
    }
    let Some(owner) = owner else {
        return (check(Level::Error, "GitHub can't be checked for the name while your GitHub username is unknown"), None);
    };
    let full = format!("{owner}/{name}");
    let answer = r.run("gh", &["repo", "view", &full, "--json", "url", "--jq", ".url"], true, false);
    if answer.ok() {
        let url = answer.stdout.trim().to_owned();
        let text = format!(
            "{full} already exists on GitHub ({url}). Setup will ask whether to link it or use another name"
        );
        (check(Level::Warn, text), Some(url))
    } else if answer.stderr.to_lowercase().contains("could not resolve") {
        (check(Level::Ok, format!("{full} doesn't exist on GitHub yet; Setup will create it")), None)
    } else {
        let reason = answer.stderr.lines().map(str::trim).rfind(|l| !l.is_empty()).map_or_else(
            || answer.code.map_or_else(|| "gh couldn't be started".to_owned(), |c| format!("gh exited with {c}")),
            str::to_owned,
        );
        (check(Level::Error, format!("Couldn't check GitHub for {full}: {reason}")), None)
    }
}

/// A GitHub repository name made from `name`: whitespace becomes `-`, and
/// anything but ASCII letters, digits, `.`, `_` and `-` is dropped.
pub fn sanitize_repo_name(name: &str) -> String {
    name.chars()
        .map(|c| if c.is_whitespace() { '-' } else { c })
        .filter(|c| c.is_ascii_alphanumeric() || "._-".contains(*c))
        .collect()
}

/// The longest repository name GitHub takes.
const MAX_NAME_LEN: usize = 100;

/// Whether GitHub would take `name` (already sanitized) as a repository name.
pub fn valid_repo_name(name: &str) -> bool {
    !matches!(name, "" | "." | "..") && name.len() <= MAX_NAME_LEN
}

/// The project types `folder` holds, from the files at its top.
pub fn detect_project_types(folder: &Path) -> Vec<ProjectType> {
    let has = |name: &str| folder.join(name).is_file();
    let mut types = Vec::new();
    if has("composer.json") && has("artisan") {
        types.push(ProjectType::Laravel);
    }
    if has("package.json") {
        types.push(ProjectType::Node);
    }
    if ["pyproject.toml", "requirements.txt", "setup.py"].into_iter().any(has) {
        types.push(ProjectType::Python);
    }
    if has("Cargo.toml") {
        types.push(ProjectType::Rust);
    }
    types
}

/// Whether a `.gitignore` with this text ignores a top-level `.env` file: a
/// rough reading for folders git can't ask yet. The last matching line wins;
/// directory-only lines and ones naming a deeper path are skipped.
pub fn gitignore_ignores_env(text: &str) -> bool {
    let target: Vec<char> = ".env".chars().collect();
    let mut ignored = false;
    for line in text.lines().map(trim_trailing_spaces) {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (negate, pattern) = match line.strip_prefix('!') {
            Some(rest) => (true, rest),
            None => (false, line),
        };
        if pattern.ends_with('/') {
            continue;
        }
        let pattern = pattern.strip_prefix("**/").or_else(|| pattern.strip_prefix('/')).unwrap_or(pattern);
        if pattern.contains('/') {
            continue;
        }
        if glob_match(&pattern.chars().collect::<Vec<_>>(), &target) {
            ignored = !negate;
        }
    }
    ignored
}

/// A `.gitignore` line as git reads it: trailing spaces dropped unless
/// escaped with `\`; leading spaces kept, as part of the name.
fn trim_trailing_spaces(line: &str) -> &str {
    let line = line.trim_end_matches('\r');
    let trimmed = line.trim_end_matches(' ');
    if trimmed.ends_with('\\') && trimmed.len() < line.len() { &line[..trimmed.len() + 1] } else { trimmed }
}

/// Whether `text` matches a shell-style `pattern`: `*`, `?`, `[a-z]` and
/// `[!x]` classes, and `\` escapes.
fn glob_match(pattern: &[char], text: &[char]) -> bool {
    let Some((&first, rest)) = pattern.split_first() else { return text.is_empty() };
    match first {
        '*' => (0..=text.len()).any(|i| glob_match(rest, &text[i..])),
        '?' => !text.is_empty() && glob_match(rest, &text[1..]),
        '\\' => match rest.split_first() {
            Some((&c, after)) => text.first() == Some(&c) && glob_match(after, &text[1..]),
            None => false,
        },
        '[' => {
            let negate = matches!(rest.first(), Some('!' | '^'));
            let start = usize::from(negate);
            // A ']' first in the class is one of its members, not its end.
            let close = rest.iter().skip(start + 1).position(|&c| c == ']').map(|p| p + start + 1);
            let Some(close) = close else {
                return text.first() == Some(&'[') && glob_match(rest, &text[1..]);
            };
            let Some(&c) = text.first() else { return false };
            let set = &rest[start..close];
            let mut hit = false;
            let mut i = 0;
            while i < set.len() {
                if i + 2 < set.len() && set[i + 1] == '-' {
                    hit |= set[i] <= c && c <= set[i + 2];
                    i += 3;
                } else {
                    hit |= set[i] == c;
                    i += 1;
                }
            }
            hit != negate && glob_match(&rest[close + 1..], &text[1..])
        }
        c => text.first() == Some(&c) && glob_match(rest, &text[1..]),
    }
}

/// Whether `a` and `b` are the same folder, however each is spelled.
fn same_path(a: &Path, b: &Path) -> bool {
    matches!((std::fs::canonicalize(a), std::fs::canonicalize(b)), (Ok(a), Ok(b)) if a == b)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_a_folder_name_into_a_repository_name() {
        assert_eq!(sanitize_repo_name("My Project"), "My-Project");
        assert_eq!(sanitize_repo_name("café_v2.0 (old)"), "caf_v2.0-old");
        assert_eq!(sanitize_repo_name("a\tb"), "a-b");
        assert_eq!(sanitize_repo_name("!!!"), "");
    }

    #[test]
    fn refuses_empty_and_dot_names() {
        assert!(!valid_repo_name(""));
        assert!(!valid_repo_name("."));
        assert!(!valid_repo_name(".."));
        assert!(valid_repo_name(".github"));
        assert!(valid_repo_name("git-r-done"));
        assert!(valid_repo_name(&"a".repeat(100)));
        assert!(!valid_repo_name(&"a".repeat(101)), "GitHub takes at most 100 characters");
    }

    fn touch(dir: &Path, names: &[&str]) {
        for name in names {
            std::fs::write(dir.join(name), "").unwrap();
        }
    }

    #[test]
    fn detects_project_types_from_their_files() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(detect_project_types(tmp.path()).is_empty());

        touch(tmp.path(), &["composer.json"]);
        assert!(detect_project_types(tmp.path()).is_empty(), "composer.json alone isn't Laravel");

        touch(tmp.path(), &["artisan", "package.json", "requirements.txt", "Cargo.toml"]);
        assert_eq!(
            detect_project_types(tmp.path()),
            [ProjectType::Laravel, ProjectType::Node, ProjectType::Python, ProjectType::Rust]
        );
    }

    #[test]
    fn detects_python_from_any_of_its_files() {
        for file in ["pyproject.toml", "requirements.txt", "setup.py"] {
            let tmp = tempfile::tempdir().unwrap();
            touch(tmp.path(), &[file]);
            assert_eq!(detect_project_types(tmp.path()), [ProjectType::Python], "{file}");
        }
    }

    #[test]
    fn a_folder_named_like_a_project_file_does_not_count() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir(tmp.path().join("package.json")).unwrap();
        assert!(detect_project_types(tmp.path()).is_empty());
    }

    #[test]
    fn reads_whether_a_gitignore_ignores_env() {
        assert!(gitignore_ignores_env(".env\n"));
        assert!(gitignore_ignores_env("/.env"));
        assert!(gitignore_ignores_env("**/.env"));
        assert!(gitignore_ignores_env(".env  "), "trailing spaces are dropped");
        assert!(gitignore_ignores_env("*.env"));
        assert!(gitignore_ignores_env(".env*"));
        assert!(gitignore_ignores_env(".en[uvw]"));
        assert!(gitignore_ignores_env("node_modules\r\n.env\r\n"));

        assert!(!gitignore_ignores_env(""));
        assert!(!gitignore_ignores_env("# .env"));
        assert!(!gitignore_ignores_env(".env/"), "directory-only");
        assert!(!gitignore_ignores_env("config/.env"), "a deeper path");
        assert!(!gitignore_ignores_env(".env.example"));
        assert!(!gitignore_ignores_env("  .env"), "leading spaces are part of the name");
        assert!(!gitignore_ignores_env(".env\\ "), "an escaped trailing space is kept");
        assert!(!gitignore_ignores_env(".en[!v]"));
        assert!(gitignore_ignores_env("\\.env"), "an escaped dot is a plain dot");
    }

    #[test]
    fn the_last_matching_gitignore_line_wins() {
        assert!(!gitignore_ignores_env(".env\n!.env"));
        assert!(gitignore_ignores_env("!.env\n.env"));
        assert!(gitignore_ignores_env(".env*\n!.env.example"));
    }

    #[test]
    fn matches_shell_style_patterns() {
        let m = |p: &str, t: &str| glob_match(&p.chars().collect::<Vec<_>>(), &t.chars().collect::<Vec<_>>());
        assert!(m("a*c", "abbbc"));
        assert!(m("a?c", "abc"));
        assert!(!m("a?c", "ac"));
        assert!(m("[]a]", "]"));
        assert!(m("[a-c]x", "bx"));
        assert!(!m("[!a-c]x", "bx"));
        assert!(m("[abc", "[abc"), "an unclosed class is literal");
        assert!(m("\\*", "*"));
        assert!(!m("\\*", "x"));
    }

    #[test]
    fn finds_files_over_the_limit_in_a_folder_that_is_not_a_repo_yet() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join("media").join("raw")).unwrap();
        std::fs::create_dir(tmp.path().join(".git-not")).unwrap();
        std::fs::write(tmp.path().join("small.txt"), "12").unwrap();
        std::fs::write(tmp.path().join("media").join("raw").join("big.bin"), "123456").unwrap();
        std::fs::write(tmp.path().join("big.txt"), "12345").unwrap();

        let mut r = Runner::new(tmp.path());
        let (found, unverified) = large_files(&mut r, tmp.path(), false, 4);

        assert!(unverified);
        assert_eq!(
            found,
            [
                LargeFile { path: "big.txt".into(), bytes: 5 },
                LargeFile { path: "media/raw/big.bin".into(), bytes: 6 },
            ]
        );
        assert!(r.runs.is_empty(), "no git needed");
    }

    #[test]
    fn a_program_that_will_not_start_is_logged_as_failed() {
        let tmp = tempfile::tempdir().unwrap();
        let mut r = Runner::new(tmp.path());
        let answer = r.run("no-such-program-git-r-done", &["x"], true, false);
        assert_eq!(answer.code, None);
        assert_eq!(r.runs.len(), 1);
        assert!(!r.runs[0].ok, "even a probe fails when nothing ran");
        assert_eq!(r.runs[0].command, "no-such-program-git-r-done x");
    }

    #[test]
    fn a_probe_answering_no_is_logged_as_done_with_its_exit_code() {
        let tmp = tempfile::tempdir().unwrap();
        let mut r = Runner::new(tmp.path());
        let answer = r.run("git", &["rev-parse", "--show-toplevel"], true, false);
        assert!(!answer.ok());
        assert!(r.runs[0].ok);
        assert!(r.runs[0].output.contains("(exit code"), "{}", r.runs[0].output);
    }
}
