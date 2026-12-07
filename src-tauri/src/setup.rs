//! Setup: turning a plain folder into a Repo, ported from the earlier
//! `git_init_tool.py`.
//!
//! First the Setup checks: what Setup would find in the folder, read before
//! anything is changed. Every check command only reads: none writes files or
//! git state, and `status` runs with `--no-optional-locks`, so it doesn't even
//! refresh the index. Then the Setup plan, built from what the checks found
//! and the user's answers, and run step by step, stopping at the first
//! failure with nothing undone.

use std::io::Write;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::actions::{ActionRun, program_line};
use crate::git;
use crate::github::valid_owner;
use crate::repo_list::SetupDefaults;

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
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ProjectType {
    Laravel,
    Node,
    Python,
    Rust,
}

/// A file GitHub would reject for its size, by its path from the folder (with `/`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LargeFile {
    pub path: String,
    pub bytes: u64,
}

/// What the checks learned of a folder that Setup can work on.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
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
    /// The owner checked under; None when no owner was known.
    pub owner: Option<String>,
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
    /// The suggested owner of a created repository: the default owner from
    /// Settings, else the signed-in GitHub account.
    pub owner: Option<String>,
    /// The signed-in GitHub account, if gh is signed in.
    pub login: Option<String>,
    /// Whether a created repository starts out private, from Settings.
    pub private: bool,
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

/// Runs every Setup check on `folder`, suggesting the owner and visibility
/// in `defaults`. Changes nothing.
pub fn run_checks(folder: &Path, defaults: &SetupDefaults) -> SetupChecks {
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
    let owner = defaults.owner.clone().filter(|o| valid_owner(o)).or_else(|| tools.owner.clone());
    let github = facts
        .as_ref()
        .filter(|f| f.origin.is_none())
        .map(|_| check_github(folder, owner.as_deref(), &name));
    SetupChecks {
        folder: folder.display().to_string(),
        name,
        owner,
        login: tools.owner,
        private: defaults.private,
        checks,
        facts,
        github,
        runs: r.runs,
    }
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
    GithubCheck { owner: owner.map(str::to_owned), name: name.to_owned(), check, url, runs: r.runs }
}

fn github_check(r: &mut Runner, owner: Option<&str>, name: &str) -> (Check, Option<String>) {
    if !valid_repo_name(name) {
        return (check(Level::Error, "The repository name is empty, too long (over 100 characters) or not allowed"), None);
    }
    let Some(owner) = owner else {
        return (check(Level::Error, "GitHub can't be checked for the name while your GitHub username is unknown"), None);
    };
    if !valid_owner(owner) {
        return (check(Level::Error, format!("{owner} is not a valid GitHub account or organization name")), None);
    }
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

// ------------------------------------------------------------ Setup plan and run

/// The `.gitignore` lines for one project type.
fn gitignore_template(kind: ProjectType) -> &'static [&'static str] {
    match kind {
        ProjectType::Laravel => &[
            "/vendor",
            "/node_modules",
            ".env",
            ".env.backup",
            "/storage/*.key",
            "/public/hot",
            "/public/storage",
            ".phpunit.result.cache",
            "/storage/framework/cache/*",
            "/storage/framework/sessions/*",
            "/storage/framework/views/*",
            "/storage/framework/testing/*",
            "/storage/logs/*.log",
            "/bootstrap/cache/*.php",
        ],
        ProjectType::Node => &["node_modules", "dist", "build", ".env"],
        ProjectType::Python => &["__pycache__", ".venv", "venv", "*.pyc", ".env", "dist", "build"],
        ProjectType::Rust => &["/target"],
    }
}

/// The `.gitignore` sections every new one gets, after the project types'.
const GITIGNORE_ALWAYS: [(&str, &[&str]); 2] =
    [("Environment", &[".env"]), ("OS / editor", &["Thumbs.db", ".DS_Store", ".vscode/", ".idea/"])];

/// The text of a new `.gitignore` for these project types: a commented
/// section per type, then `.env` and OS/editor entries. A line already
/// written by an earlier section is left out; a section left empty is
/// dropped whole.
pub fn build_gitignore(types: &[ProjectType]) -> String {
    let sections = types.iter().map(|&t| (format!("{t:?}"), gitignore_template(t)));
    let always = GITIGNORE_ALWAYS.iter().map(|&(title, lines)| (title.to_owned(), lines));
    let mut seen: Vec<&str> = Vec::new();
    let mut out = String::new();
    for (title, lines) in sections.chain(always) {
        let new: Vec<&str> = lines.iter().copied().filter(|l| !seen.contains(l)).collect();
        if new.is_empty() {
            continue;
        }
        seen.extend(&new);
        out.push_str(&format!("# {title}\n"));
        for line in new {
            out.push_str(line);
            out.push('\n');
        }
        out.push('\n');
    }
    out
}

/// The user's answers to Setup's questions, all given before anything runs.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupAnswers {
    /// The account or organization to create the GitHub repository under;
    /// None for the signed-in account.
    #[serde(default)]
    pub owner: Option<String>,
    /// The GitHub repository to create; unused when origin is set or a repository is linked.
    pub name: String,
    /// Whether a created GitHub repository is private.
    pub private: bool,
    /// Whether to add `.env` to an existing `.gitignore` that doesn't ignore it.
    pub append_env: bool,
    /// The Commit Message. Needed when there are no commits yet; otherwise
    /// None leaves pending changes uncommitted.
    pub commit_message: Option<String>,
    /// The web address of an existing GitHub repository to link as origin,
    /// instead of creating one.
    pub link: Option<String>,
    /// Whether to push the current branch to an origin that is already set or
    /// linked. (A created GitHub repository is always pushed to.)
    pub push: bool,
}

/// One step of a Setup plan.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SetupStep {
    Init,
    /// Writes a new `.gitignore` for these project types; never overwrites one.
    CreateGitignore(Vec<ProjectType>),
    AppendEnv,
    /// Re-checks for files over 100 MB, then stages everything and commits.
    Commit(String),
    /// Creates the GitHub repository, sets it as origin and pushes.
    CreateGithub { owner: Option<String>, name: String, private: bool },
    /// Adds this remote address as origin.
    Link(String),
    /// Pushes this branch to origin, setting its upstream.
    Push(String),
}

/// One step of a Setup plan as the user confirms it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlannedStep {
    pub description: String,
    /// Its Command Preview: one line per command. A step that writes a file
    /// itself shows a PowerShell comment saying so, harmless if copied.
    pub commands: Vec<String>,
}

/// The `git ls-files` that lists what a commit of everything would include.
const LIST_FILES: [&str; 4] = ["ls-files", "-z", "-co", "--exclude-standard"];

impl SetupStep {
    fn describe(&self) -> PlannedStep {
        let git = |args: &[&str]| program_line("git", args);
        let (description, commands) = match self {
            SetupStep::Init => ("Initialise git on branch main".to_owned(), vec![git(&["init", "-b", "main"])]),
            SetupStep::CreateGitignore(types) => {
                let kinds: Vec<String> = types.iter().map(|t| format!("{t:?}")).collect();
                let kinds = if kinds.is_empty() { "generic".to_owned() } else { kinds.join(", ") };
                let what = format!("{kinds} entries, .env and OS/editor files");
                (format!("Create .gitignore ({what})"), vec![format!("# write a new .gitignore: {what}")])
            }
            SetupStep::AppendEnv => ("Add .env to .gitignore".to_owned(), vec!["# append .env to .gitignore".to_owned()]),
            SetupStep::Commit(message) => (
                "Check again for files over 100 MB, then stage everything and commit".to_owned(),
                vec![git(&LIST_FILES), git(&["add", "-A"]), git(&["commit", "-m", message])],
            ),
            SetupStep::CreateGithub { owner, name, private } => (
                format!(
                    "Create the {} GitHub repository {}, set it as origin and push",
                    visibility(*private),
                    full_name(owner.as_deref(), name)
                ),
                vec![program_line("gh", &create_args(owner.as_deref(), name, *private))],
            ),
            SetupStep::Link(url) => {
                (format!("Link {url} as origin"), vec![git(&["remote", "add", "origin", url])])
            }
            SetupStep::Push(branch) => {
                (format!("Push {branch} to origin"), vec![git(&["push", "-u", "origin", branch])])
            }
        };
        PlannedStep { description, commands }
    }
}

fn visibility(private: bool) -> &'static str {
    if private { "private" } else { "public" }
}

/// `owner/name`, or just `name` without an owner (gh then uses the signed-in account).
fn full_name(owner: Option<&str>, name: &str) -> String {
    owner.map_or_else(|| name.to_owned(), |o| format!("{o}/{name}"))
}

/// The gh arguments that create the GitHub repository, set it as origin and
/// push. The name comes after `--`, so one starting with `-` is never an option.
fn create_args(owner: Option<&str>, name: &str, private: bool) -> Vec<String> {
    let vis = if private { "--private" } else { "--public" };
    let mut args: Vec<String> =
        ["repo", "create", vis, "--source=.", "--remote=origin", "--push", "--"].map(str::to_owned).into();
    args.push(full_name(owner, name));
    args
}

/// Whether committing everything would record something beyond the folder's
/// last commit: changes already pending, or a `.gitignore` this plan writes.
fn leaves_changes(facts: &FolderFacts, answers: &SetupAnswers) -> bool {
    facts.dirty || !facts.has_gitignore || (answers.append_env && !facts.env_ignored)
}

/// Whether Setup asks for a Commit Message: always before the first commit,
/// and otherwise when something would be left uncommitted.
pub fn asks_commit(facts: &FolderFacts, answers: &SetupAnswers) -> bool {
    !facts.has_commits || leaves_changes(facts, answers)
}

/// The Setup plan for a folder, from what its checks found and the user's
/// answers, or why the answers can't be planned.
pub fn plan(facts: &FolderFacts, answers: &SetupAnswers) -> Result<Vec<SetupStep>, String> {
    let mut steps = Vec::new();
    if !facts.is_repo {
        steps.push(SetupStep::Init);
    }
    if !facts.has_gitignore {
        steps.push(SetupStep::CreateGitignore(facts.project_types.clone()));
    } else if answers.append_env && !facts.env_ignored {
        steps.push(SetupStep::AppendEnv);
    }
    let message = answers.commit_message.as_deref().map(str::trim).filter(|m| !m.is_empty());
    if answers.commit_message.is_some() && message.is_none() {
        return Err("The Commit Message is empty.".into());
    }
    match message {
        None if !facts.has_commits => return Err("The first commit needs a Commit Message.".into()),
        Some(m) if asks_commit(facts, answers) => steps.push(SetupStep::Commit(m.to_owned())),
        _ => {}
    }
    let branch = || match (&facts.branch, facts.is_repo) {
        (Some(b), _) => Ok(b.clone()),
        (None, false) => Ok("main".to_owned()),
        (None, true) => Err("HEAD is detached, so there is no branch to push. Switch to a branch first.".to_owned()),
    };
    if facts.origin.is_some() {
        if answers.push {
            steps.push(SetupStep::Push(branch()?));
        }
    } else if let Some(url) = &answers.link {
        if !url.starts_with("https://") {
            return Err(format!("{url} is not a GitHub web address."));
        }
        steps.push(SetupStep::Link(format!("{}.git", url.trim_end_matches('/'))));
        if answers.push {
            steps.push(SetupStep::Push(branch()?));
        }
    } else {
        if !valid_repo_name(&answers.name) || sanitize_repo_name(&answers.name) != answers.name {
            return Err("The repository name is empty, too long or not allowed.".into());
        }
        // gh pushes the current branch, so there must be one.
        branch()?;
        if answers.owner.as_deref().is_some_and(|o| !valid_owner(o)) {
            return Err("The owner is not a valid GitHub account or organization name.".into());
        }
        steps.push(SetupStep::CreateGithub {
            owner: answers.owner.clone(),
            name: answers.name.clone(),
            private: answers.private,
        });
    }
    Ok(steps)
}

/// The plan as the user confirms it.
pub fn describe(steps: &[SetupStep]) -> Vec<PlannedStep> {
    steps.iter().map(SetupStep::describe).collect()
}

/// What running a Setup plan did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupRun {
    /// A run per command, in the plan's order, up to and including the first
    /// that failed.
    pub runs: Vec<ActionRun>,
    pub ok: bool,
    /// The GitHub repository's web address, read from origin, after success.
    pub url: Option<String>,
}

/// Why the plan, made from `facts`, no longer fits `folder`: it became or
/// stopped being a repository (or, still plain, is now inside one), gained its first commit, or its branch or
/// origin changed since the checks ran. Only reads.
pub fn recheck(folder: &Path, facts: &FolderFacts) -> Result<(), String> {
    let changed = |what: &str| Err(format!("The folder's {what} changed since its checks ran. Check again, then review the plan."));
    if crate::scan::is_repo_root(folder) != facts.is_repo {
        return changed("repository");
    }
    if !facts.is_repo {
        // A plain folder must still be outside every repository, as the checks required.
        let inside = git::run(folder, &["rev-parse", "--show-toplevel"]).is_ok()
            || git::run(folder, &["rev-parse", "--is-inside-git-dir"]).is_ok_and(|o| o.trim() == "true");
        return if inside { changed("repository") } else { Ok(()) };
    }
    let has_commits = git::run(folder, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_ok();
    let branch = git::run(folder, &["branch", "--show-current"]).ok().map(|b| b.trim().to_owned()).filter(|b| !b.is_empty());
    let origin = git::run(folder, &["remote", "get-url", "origin"]).ok().map(|o| o.trim().to_owned());
    if has_commits != facts.has_commits {
        return changed("commits");
    }
    if branch != facts.branch {
        return changed("current branch");
    }
    if origin != facts.origin {
        return changed("origin");
    }
    Ok(())
}

/// Runs a Setup plan in `folder`, stopping at the first failure and undoing nothing.
pub fn run_plan(folder: &Path, steps: &[SetupStep]) -> SetupRun {
    let mut r = Runner::new(folder);
    for step in steps {
        if !run_step(&mut r, folder, step) {
            return SetupRun { runs: r.runs, ok: false, url: None };
        }
    }
    let origin = git::run(folder, &["remote", "get-url", "origin"]).ok();
    let url = origin.as_deref().and_then(|o| web_url_from_remote(o.trim()));
    SetupRun { runs: r.runs, ok: true, url }
}

impl Runner<'_> {
    /// Logs a step Setup does itself, such as writing a file, as its comment line.
    fn note(&mut self, command: String, result: Result<String, String>) -> bool {
        let ok = result.is_ok();
        let output = result.unwrap_or_else(|e| e);
        self.runs.push(ActionRun { command, ok, output, explanation: None });
        ok
    }

    /// Runs a command that must succeed.
    fn must(&mut self, program: &str, args: &[&str]) -> bool {
        self.run(program, args, false, false).ok()
    }
}

/// Runs one step; false if it failed.
fn run_step(r: &mut Runner, folder: &Path, step: &SetupStep) -> bool {
    let line = || step.describe().commands.remove(0);
    match step {
        SetupStep::Init => r.must("git", &["init", "-b", "main"]),
        SetupStep::CreateGitignore(types) => {
            let text = build_gitignore(types);
            let written = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(folder.join(".gitignore"))
                .and_then(|mut f| f.write_all(text.as_bytes()));
            let result = match written {
                Ok(()) => Ok(format!("Created .gitignore:\n{}", text.trim_end())),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    Err("A .gitignore appeared since the checks ran; it was left as it is.".to_owned())
                }
                Err(e) => Err(format!("Couldn't create .gitignore: {e}")),
            };
            r.note(line(), result)
        }
        SetupStep::AppendEnv => {
            let path = folder.join(".gitignore");
            let result = std::fs::read(&path)
                .and_then(|old| {
                    let newline = if old.is_empty() || old.ends_with(b"\n") { "" } else { "\n" };
                    std::fs::OpenOptions::new().append(true).open(&path)?.write_all(format!("{newline}.env\n").as_bytes())
                })
                .map(|()| "Added .env to .gitignore".to_owned())
                .map_err(|e| format!("Couldn't add .env to .gitignore: {e}"));
            r.note(line(), result)
        }
        SetupStep::Commit(message) => {
            let (large, unverified) = large_files(r, folder, true, MAX_FILE_BYTES);
            if unverified {
                return false;
            }
            if !large.is_empty() {
                let list: Vec<String> = large.iter().map(|f| format!("  {} ({} MB)", f.path, f.bytes / 1024 / 1024)).collect();
                let last = r.runs.last_mut().expect("ls-files was run");
                last.ok = false;
                last.explanation = Some(format!(
                    "Not committed: these files are over 100 MB, and GitHub would reject them. Ignore or remove them first.\n{}",
                    list.join("\n")
                ));
                return false;
            }
            r.must("git", &["add", "-A"]) && r.must("git", &["commit", "-m", message])
        }
        SetupStep::CreateGithub { owner, name, private } => {
            let args = create_args(owner.as_deref(), name, *private);
            r.must("gh", &args.iter().map(String::as_str).collect::<Vec<_>>())
        }
        SetupStep::Link(url) => {
            if git::run(folder, &["remote", "get-url", "origin"]).is_ok() {
                return r.note(line(), Err("A remote named origin appeared since the checks ran; it was left as it is.".into()));
            }
            r.must("git", &["remote", "add", "origin", url])
        }
        SetupStep::Push(branch) => r.must("git", &["push", "-u", "origin", branch]),
    }
}

/// The web address of the repository a remote address points at, for
/// `https://[user@]host/path`, `ssh://git@host/path` and `git@host:path`,
/// with any `.git` or trailing `/` dropped.
pub fn web_url_from_remote(remote: &str) -> Option<String> {
    let rest = if let Some(rest) = remote.strip_prefix("https://").or_else(|| remote.strip_prefix("http://")) {
        let (host_part, path) = rest.split_once('/')?;
        let host = host_part.rsplit_once('@').map_or(host_part, |(_, h)| h);
        format!("{host}/{path}")
    } else if let Some(rest) = remote.strip_prefix("ssh://") {
        let rest = rest.split_once('@').map_or(rest, |(_, r)| r);
        rest.to_owned()
    } else {
        let (user_host, path) = remote.split_once(':')?;
        let (_, host) = user_host.split_once('@')?;
        format!("{host}/{path}")
    };
    let rest = rest.trim_end_matches('/');
    let rest = rest.strip_suffix(".git").unwrap_or(rest);
    let (host, path) = rest.split_once('/')?;
    (!host.is_empty() && !path.is_empty()).then(|| format!("https://{host}/{path}"))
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
    #[test]
    fn builds_a_gitignore_per_project_type_without_repeating_lines() {
        let text = build_gitignore(&[ProjectType::Node, ProjectType::Python]);
        assert_eq!(
            text,
            "# Node\nnode_modules\ndist\nbuild\n.env\n\n\
             # Python\n__pycache__\n.venv\nvenv\n*.pyc\n\n\
             # OS / editor\nThumbs.db\n.DS_Store\n.vscode/\n.idea/\n\n"
        );
        assert!(!text.contains("# Environment"), "a section left empty is dropped");
    }

    #[test]
    fn a_generic_gitignore_still_ignores_env_and_editor_files() {
        assert_eq!(
            build_gitignore(&[]),
            "# Environment\n.env\n\n# OS / editor\nThumbs.db\n.DS_Store\n.vscode/\n.idea/\n\n"
        );
        let rust = build_gitignore(&[ProjectType::Rust]);
        assert!(rust.starts_with("# Rust\n/target\n\n# Environment\n.env\n"), "{rust}");
    }

    #[test]
    fn every_built_gitignore_ignores_env() {
        for types in [vec![], vec![ProjectType::Laravel], vec![ProjectType::Rust, ProjectType::Node]] {
            assert!(gitignore_ignores_env(&build_gitignore(&types)), "{types:?}");
        }
    }

    fn answers() -> SetupAnswers {
        SetupAnswers {
            owner: None,
            name: "my-app".into(),
            private: true,
            append_env: false,
            commit_message: Some("Initial commit".into()),
            link: None,
            push: false,
        }
    }

    #[test]
    fn plans_a_plain_folder_from_init_to_github() {
        let facts = FolderFacts { project_types: vec![ProjectType::Node], ..Default::default() };
        assert_eq!(
            plan(&facts, &answers()).unwrap(),
            [
                SetupStep::Init,
                SetupStep::CreateGitignore(vec![ProjectType::Node]),
                SetupStep::Commit("Initial commit".into()),
                SetupStep::CreateGithub { owner: None, name: "my-app".into(), private: true },
            ]
        );
    }

    #[test]
    fn describes_each_step_with_its_exact_commands() {
        let steps = [
            SetupStep::Init,
            SetupStep::CreateGitignore(vec![]),
            SetupStep::AppendEnv,
            SetupStep::Commit("It's done".into()),
            SetupStep::CreateGithub { owner: None, name: "x".into(), private: false },
            SetupStep::CreateGithub { owner: Some("my-org".into()), name: "x".into(), private: true },
            SetupStep::Link("https://github.com/me/x.git".into()),
            SetupStep::Push("main".into()),
        ];
        let lines: Vec<Vec<String>> = describe(&steps).into_iter().map(|s| s.commands).collect();
        assert_eq!(
            lines,
            [
                vec!["git init -b main".to_owned()],
                vec!["# write a new .gitignore: generic entries, .env and OS/editor files".into()],
                vec!["# append .env to .gitignore".into()],
                vec![
                    "git ls-files -z -co --exclude-standard".into(),
                    "git add -A".into(),
                    "git commit -m 'It''s done'".into()
                ],
                vec!["gh repo create --public --source=. --remote=origin --push -- x".into()],
                vec!["gh repo create --private --source=. --remote=origin --push -- my-org/x".into()],
                vec!["git remote add origin https://github.com/me/x.git".into()],
                vec!["git push -u origin main".into()],
            ]
        );
    }

    #[test]
    fn the_first_commit_needs_a_message() {
        let facts = FolderFacts::default();
        let none = SetupAnswers { commit_message: None, ..answers() };
        assert!(plan(&facts, &none).is_err());
        let blank = SetupAnswers { commit_message: Some("  ".into()), ..answers() };
        assert!(plan(&facts, &blank).is_err());
    }

    fn repo_facts() -> FolderFacts {
        FolderFacts {
            is_repo: true,
            has_commits: true,
            branch: Some("work".into()),
            has_gitignore: true,
            env_ignored: true,
            ..Default::default()
        }
    }

    #[test]
    fn pending_changes_are_committed_only_when_asked() {
        let facts = FolderFacts { dirty: true, ..repo_facts() };
        let skip = SetupAnswers { commit_message: None, ..answers() };
        assert_eq!(plan(&facts, &skip).unwrap(), [SetupStep::CreateGithub { owner: None, name: "my-app".into(), private: true }]);
        let commit = SetupAnswers { commit_message: Some("Pending".into()), ..answers() };
        assert_eq!(plan(&facts, &commit).unwrap()[0], SetupStep::Commit("Pending".into()));
    }

    #[test]
    fn a_clean_repo_has_nothing_to_commit() {
        assert!(!asks_commit(&repo_facts(), &answers()));
        assert_eq!(plan(&repo_facts(), &answers()).unwrap().len(), 1, "only the GitHub repository");
    }

    #[test]
    fn the_chosen_owner_is_planned_and_checked() {
        let org = SetupAnswers { owner: Some("my-org".into()), ..answers() };
        assert_eq!(
            plan(&repo_facts(), &org).unwrap(),
            [SetupStep::CreateGithub { owner: Some("my-org".into()), name: "my-app".into(), private: true }]
        );
        let bad = SetupAnswers { owner: Some("not/an owner".into()), ..answers() };
        assert!(plan(&repo_facts(), &bad).is_err());
    }

    #[test]
    fn adding_env_to_the_gitignore_leaves_something_to_commit() {
        let facts = FolderFacts { env_ignored: false, ..repo_facts() };
        let add = SetupAnswers { append_env: true, ..answers() };
        assert!(asks_commit(&facts, &add));
        assert_eq!(plan(&facts, &add).unwrap()[..2], [SetupStep::AppendEnv, SetupStep::Commit("Initial commit".into())]);
        let keep = SetupAnswers { append_env: false, commit_message: None, ..answers() };
        assert!(!asks_commit(&facts, &keep));
    }

    #[test]
    fn an_existing_gitignore_is_never_planned_over() {
        let facts = FolderFacts { has_gitignore: true, ..Default::default() };
        let steps = plan(&facts, &answers()).unwrap();
        assert!(!steps.iter().any(|s| matches!(s, SetupStep::CreateGitignore(_))), "{steps:?}");
    }

    #[test]
    fn links_an_existing_repository_and_pushes_if_asked() {
        let link = SetupAnswers { link: Some("https://github.com/me/my-app".into()), push: true, ..answers() };
        assert_eq!(
            plan(&repo_facts(), &link).unwrap(),
            [SetupStep::Link("https://github.com/me/my-app.git".into()), SetupStep::Push("work".into())]
        );
        let bad = SetupAnswers { link: Some("file:///c/x".into()), ..answers() };
        assert!(plan(&repo_facts(), &bad).is_err());
    }

    #[test]
    fn an_origin_already_set_is_only_pushed_to() {
        let facts = FolderFacts { origin: Some("git@github.com:me/x.git".into()), ..repo_facts() };
        assert_eq!(plan(&facts, &answers()).unwrap(), []);
        let push = SetupAnswers { push: true, name: String::new(), ..answers() };
        assert_eq!(plan(&facts, &push).unwrap(), [SetupStep::Push("work".into())]);
    }

    #[test]
    fn a_detached_head_cannot_be_pushed() {
        let facts = FolderFacts { origin: Some("x".into()), branch: None, ..repo_facts() };
        assert!(plan(&facts, &SetupAnswers { push: true, ..answers() }).is_err());
        let no_origin = FolderFacts { branch: None, ..repo_facts() };
        assert!(plan(&no_origin, &answers()).is_err(), "gh would push the detached HEAD");
    }

    #[test]
    fn refuses_a_repository_name_github_would_not_take() {
        for name in ["", "..", "has space", &"a".repeat(101)] {
            let named = SetupAnswers { name: name.to_owned(), ..answers() };
            assert!(plan(&FolderFacts::default(), &named).is_err(), "{name:?}");
        }
    }

    #[test]
    fn reads_the_web_address_of_a_remote() {
        let web = |r: &str| web_url_from_remote(r);
        assert_eq!(web("https://github.com/me/x.git").as_deref(), Some("https://github.com/me/x"));
        assert_eq!(web("https://token@github.com/me/x/").as_deref(), Some("https://github.com/me/x"));
        assert_eq!(web("git@github.com:me/x.git").as_deref(), Some("https://github.com/me/x"));
        assert_eq!(web("ssh://git@github.com/me/x").as_deref(), Some("https://github.com/me/x"));
        assert_eq!(web("C:/repos/x.git"), None);
        assert_eq!(web("../x"), None);
    }
}
