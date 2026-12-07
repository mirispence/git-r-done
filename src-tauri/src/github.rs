//! A Repo's GitHub owner: the accounts gh can create repositories under,
//! where origin points on GitHub, whether GitHub says the repository moved,
//! and the Remote Action that moves it to another owner.

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::actions::{ActionRun, program_line, run_program_step};
use crate::git::{self, GitError};
use crate::repo_status::StatusError;
use crate::scan::is_repo_root;
use crate::setup::valid_repo_name;

/// Whether `owner` could be a GitHub account or organization name: 1 to 39
/// ASCII letters, digits and single hyphens, not starting or ending with one.
pub fn valid_owner(owner: &str) -> bool {
    (1..=39).contains(&owner.len())
        && owner.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        && !owner.starts_with('-')
        && !owner.ends_with('-')
        && !owner.contains("--")
}

/// The owners gh can create repositories under: the signed-in account and
/// its organizations.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GithubOwners {
    /// The signed-in account; None when gh isn't signed in or can't be run.
    pub login: Option<String>,
    pub orgs: Vec<String>,
    /// Why the owners couldn't all be read, if they couldn't.
    pub error: Option<String>,
}

/// The last non-empty line of a failed command's output, or why it failed to start.
fn failure(result: &std::io::Result<std::process::Output>) -> String {
    match result {
        Err(e) => format!("gh couldn't be started: {e}"),
        Ok(out) => String::from_utf8_lossy(&out.stderr)
            .lines()
            .map(str::trim)
            .rfind(|l| !l.is_empty())
            .map_or_else(|| format!("gh exited with {}", out.status), str::to_owned),
    }
}

fn ok_stdout(result: &std::io::Result<std::process::Output>) -> Option<String> {
    match result {
        Ok(out) if out.status.success() => Some(String::from_utf8_lossy(&out.stdout).into_owned()),
        _ => None,
    }
}

/// Asks gh for the signed-in account and its organizations, running gh in `dir`.
pub fn owners(dir: &Path) -> GithubOwners {
    let user = git::run_program_output("gh", dir, &["api", "user", "--jq", ".login"]);
    let Some(login) = ok_stdout(&user).map(|s| s.trim().to_owned()).filter(|s| !s.is_empty()) else {
        return GithubOwners { login: None, orgs: Vec::new(), error: Some(failure(&user)) };
    };
    let orgs = git::run_program_output("gh", dir, &["api", "--paginate", "user/orgs", "--jq", ".[].login"]);
    match ok_stdout(&orgs) {
        Some(out) => {
            let mut orgs: Vec<String> = out.lines().map(str::trim).filter(|l| valid_owner(l)).map(str::to_owned).collect();
            orgs.sort_by_key(|o| o.to_lowercase());
            orgs.dedup();
            GithubOwners { login: Some(login), orgs, error: None }
        }
        None => GithubOwners { login: Some(login), orgs: Vec::new(), error: Some(failure(&orgs)) },
    }
}

/// A GitHub repository as `owner/name`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoSlug {
    pub owner: String,
    pub name: String,
}

impl RepoSlug {
    /// Reads `owner/name`, if both parts are valid.
    pub fn parse(full: &str) -> Option<Self> {
        let (owner, name) = full.trim().split_once('/')?;
        (valid_owner(owner) && valid_repo_name(name)).then(|| Self { owner: owner.to_owned(), name: name.to_owned() })
    }

    pub fn full(&self) -> String {
        format!("{}/{}", self.owner, self.name)
    }

    /// Whether both name the same repository; GitHub ignores case in both parts.
    fn same(&self, other: &Self) -> bool {
        self.owner.eq_ignore_ascii_case(&other.owner) && self.name.eq_ignore_ascii_case(&other.name)
    }
}

/// The ways a remote address can point at github.com: the part before
/// `owner/name`. Matched without regard to case.
const GITHUB_PREFIXES: [&str; 4] =
    ["https://github.com/", "http://github.com/", "git@github.com:", "ssh://git@github.com/"];

/// Splits a github.com remote address into its prefix and the repository it
/// names; None for any other address.
fn split_remote(url: &str) -> Option<(&str, RepoSlug)> {
    let url = url.trim();
    let prefix = GITHUB_PREFIXES.iter().find(|p| url.get(..p.len()).is_some_and(|u| u.eq_ignore_ascii_case(p)))?;
    let (head, rest) = url.split_at(prefix.len());
    let rest = rest.trim_end_matches('/');
    let rest = rest.strip_suffix(".git").unwrap_or(rest);
    Some((head, RepoSlug::parse(rest)?))
}

/// The GitHub repository a remote address points at, if it points at github.com.
pub fn parse_remote(url: &str) -> Option<RepoSlug> {
    split_remote(url).map(|(_, slug)| slug)
}

/// `url` pointed at `to` instead, in the same style (https or ssh), always
/// ending in `.git`; None if `url` isn't a github.com address.
pub fn retarget_remote(url: &str, to: &RepoSlug) -> Option<String> {
    let (prefix, _) = split_remote(url)?;
    Some(format!("{prefix}{}.git", to.full()))
}

/// Where a Repo's origin points on GitHub.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteInfo {
    /// Where origin points; None without an origin.
    pub origin: Option<String>,
    /// The GitHub repository origin names; None when origin isn't on github.com.
    pub repo: Option<RepoSlug>,
    /// Where GitHub says that repository is now, when it has moved (been
    /// transferred or renamed).
    pub moved_to: Option<RepoSlug>,
    /// Why GitHub couldn't be asked, if it couldn't.
    pub error: Option<String>,
}

/// The origin address, if there is one.
fn origin(root: &Path) -> Option<String> {
    git::run(root, &["remote", "get-url", "origin"]).ok().map(|o| o.trim().to_owned()).filter(|o| !o.is_empty())
}

/// Reads where origin points and asks GitHub whether that repository has moved.
pub fn remote_info(root: &Path) -> Result<RemoteInfo, StatusError> {
    if !is_repo_root(root) {
        return Err(StatusError::Missing { path: root.display().to_string() });
    }
    let origin = origin(root);
    let repo = origin.as_deref().and_then(parse_remote);
    let (mut moved_to, mut error) = (None, None);
    if let Some(repo) = &repo {
        // gh follows GitHub's redirect from an old owner or name to where the repository is now.
        let view = git::run_program_output("gh", root, &["repo", "view", &repo.full(), "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
        match ok_stdout(&view) {
            Some(now) => moved_to = RepoSlug::parse(&now).filter(|now| !now.same(repo)),
            None => error = Some(failure(&view)),
        }
    }
    Ok(RemoteInfo { origin, repo, moved_to, error })
}

/// An Action on where a Repo's GitHub repository lives.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RemoteAction {
    /// Points origin at `to` (`owner/name`). With `transfer`, first transfers
    /// the repository origin names to `to`'s owner on GitHub; the name stays.
    Retarget { to: String, transfer: bool },
}

/// One step: the program (git or gh) and its arguments.
type Step = (&'static str, Vec<String>);

impl RemoteAction {
    /// Why this Action can't run, if it can't.
    pub fn validate(&self) -> Result<(), &'static str> {
        match self {
            RemoteAction::Retarget { to, .. } if RepoSlug::parse(to).is_none() => {
                Err("The new location must be owner/name, with a valid owner and repository name.")
            }
            _ => Ok(()),
        }
    }

    /// Each step, given where origin fetches from now and any explicit push
    /// addresses it has (`remote.origin.pushurl`).
    fn steps(&self, origin: &str, push_urls: &[String]) -> Result<Vec<Step>, String> {
        let step = |program, args: &[&str]| (program, args.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        let RemoteAction::Retarget { to, transfer } = self;
        let to = RepoSlug::parse(to).ok_or("The new location must be owner/name.")?;
        let from = parse_remote(origin).ok_or_else(|| format!("origin ({origin}) is not a GitHub repository."))?;
        let url = retarget_remote(origin, &to).ok_or_else(|| format!("origin ({origin}) is not a GitHub repository."))?;
        let mut steps = Vec::new();
        if *transfer {
            if !from.name.eq_ignore_ascii_case(&to.name) {
                return Err("A transfer keeps the repository's name: only the owner can change.".into());
            }
            if from.owner.eq_ignore_ascii_case(&to.owner) {
                return Err(format!("{} already belongs to {}.", from.full(), to.owner));
            }
            let endpoint = format!("repos/{}/transfer", from.full());
            let new_owner = format!("new_owner={}", to.owner);
            steps.push(step("gh", &["api", "--method", "POST", &endpoint, "-f", &new_owner]));
            // GitHub accepts a transfer before it is done, and one to a personal
            // account waits for acceptance: origin moves only once it is there.
            steps.push(step("gh", &["repo", "view", &to.full(), "--json", "nameWithOwner", "--jq", ".nameWithOwner"]));
        } else if url == origin && push_urls.iter().all(|p| retarget_remote(p, &to).as_deref() == Some(p)) {
            return Err(format!("origin already points at {url}."));
        }
        steps.push(step("git", &["remote", "set-url", "origin", &url]));
        for push in push_urls {
            let new = retarget_remote(push, &to)
                .ok_or_else(|| format!("origin also pushes to {push}, which isn't on GitHub, so it was left alone. Change it by hand."))?;
            if &new != push {
                steps.push(step("git", &["remote", "set-url", "--push", "origin", &new, &regex_literal(push)]));
            }
        }
        Ok(steps)
    }
}

fn refuse<T>(reason: impl Into<String>) -> Result<T, StatusError> {
    Err(StatusError::Refused { reason: reason.into() })
}

/// The steps of `action` on the Repo at `root`, or a refusal.
fn steps_for(root: &Path, action: &RemoteAction) -> Result<Vec<Step>, StatusError> {
    if !is_repo_root(root) {
        return Err(StatusError::Missing { path: root.display().to_string() });
    }
    let Some(origin) = origin(root) else {
        return refuse("This Repo has no remote named origin.");
    };
    let push_urls: Vec<String> = git::run(root, &["config", "--get-all", "remote.origin.pushurl"])
        .map(|out| out.lines().map(str::trim).filter(|l| !l.is_empty()).map(str::to_owned).collect())
        .unwrap_or_default();
    action.steps(&origin, &push_urls).or_else(refuse)
}

/// The Command Preview of `action` on the Repo at `root`: each step's command line.
pub fn remote_action_commands(root: &Path, action: &RemoteAction) -> Result<Vec<String>, StatusError> {
    Ok(steps_for(root, action)?.iter().map(|(program, args)| program_line(program, args)).collect())
}

/// Runs `action` on the Repo at `root`, one step at a time; a failed step
/// stops the rest. Returns a run per step that ran.
pub fn run_remote_action(root: &Path, action: &RemoteAction) -> Result<Vec<ActionRun>, StatusError> {
    let mut runs = Vec::new();
    for (program, args) in steps_for(root, action)? {
        // The check after a transfer: `gh repo view <to>`, whose answer must be `to` itself.
        let expected = (args.first().is_some_and(|a| a == "repo")).then(|| args.get(2).and_then(|t| RepoSlug::parse(t))).flatten();
        let verifying = expected.is_some();
        let mut result = run_program_step(root, program, &args);
        if let Some(to) = &expected {
            for _ in 0..VERIFY_TRIES {
                if let Ok(run) = &mut result {
                    // gh follows GitHub's redirects, so a move still pending can answer with the old owner.
                    run.ok = run.ok && arrived(&run.output, to);
                    if run.ok {
                        break;
                    }
                }
                std::thread::sleep(std::time::Duration::from_secs(1));
                result = run_program_step(root, program, &args);
            }
            if let Ok(run) = &mut result {
                run.ok = run.ok && arrived(&run.output, to);
            }
        }
        if verifying && let Ok(run) = &mut result && !run.ok {
            run.explanation = Some(
                "GitHub accepted the transfer, but the repository isn't at its new owner yet (a transfer to a \
                 personal account waits for that account to accept it). origin was left as it is: once the \
                 transfer is done, the GitHub panel offers to point origin there."
                    .into(),
            );
        }
        let run = match result {
            Err(StatusError::Git(GitError::Spawn(e))) => ActionRun {
                command: program_line(program, &args),
                ok: false,
                output: format!("could not run {program}: {e}"),
                explanation: Some(format!("{program} couldn't be started. Check that it is installed and on PATH.")),
            },
            other => other?,
        };
        let ok = run.ok;
        runs.push(run);
        if !ok {
            break;
        }
    }
    Ok(runs)
}

/// How many more times, a second apart, a transfer is looked for at its new owner.
const VERIFY_TRIES: u32 = 10;

/// Whether `gh repo view --jq .nameWithOwner` answered with `to` itself.
fn arrived(output: &str, to: &RepoSlug) -> bool {
    output.lines().map(str::trim).rfind(|l| !l.is_empty()).and_then(RepoSlug::parse).is_some_and(|now| now.same(to))
}

/// `text` as a regular expression matching only itself, for git's
/// `remote set-url --push <new> <old regex>`.
fn regex_literal(text: &str) -> String {
    let mut out = String::from("^");
    for c in text.chars() {
        if r"\.^$|?*+()[]{}".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('$');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slug(full: &str) -> RepoSlug {
        RepoSlug::parse(full).unwrap()
    }

    #[test]
    fn owners_are_validated_like_github() {
        assert!(valid_owner("mirispence"));
        assert!(valid_owner("my-org-2"));
        assert!(!valid_owner(""));
        assert!(!valid_owner("-org"));
        assert!(!valid_owner("org-"));
        assert!(!valid_owner("a--b"));
        assert!(!valid_owner("a_b"));
        assert!(!valid_owner(&"a".repeat(40)));
    }

    #[test]
    fn remotes_parse_in_every_style() {
        for url in [
            "https://github.com/me/tool.git",
            "https://github.com/me/tool",
            "https://github.com/me/tool/",
            "git@github.com:me/tool.git",
            "ssh://git@github.com/me/tool.git",
            "HTTPS://GitHub.com/me/tool.git",
        ] {
            assert_eq!(parse_remote(url), Some(slug("me/tool")), "{url}");
        }
        assert_eq!(parse_remote("https://gitlab.com/me/tool.git"), None);
        assert_eq!(parse_remote("https://github.com/me"), None);
    }

    #[test]
    fn retargeting_keeps_the_style() {
        let to = slug("org/tool");
        assert_eq!(retarget_remote("https://github.com/me/tool", &to).as_deref(), Some("https://github.com/org/tool.git"));
        assert_eq!(retarget_remote("git@github.com:me/tool.git", &to).as_deref(), Some("git@github.com:org/tool.git"));
        assert_eq!(
            retarget_remote("ssh://git@github.com/me/tool.git", &to).as_deref(),
            Some("ssh://git@github.com/org/tool.git")
        );
        assert_eq!(retarget_remote("https://example.com/me/tool.git", &to), None);
    }

    #[test]
    fn a_transfer_then_points_origin_at_the_new_owner() {
        let action = RemoteAction::Retarget { to: "org/tool".into(), transfer: true };
        let steps = action.steps("https://github.com/me/tool.git", &[]).unwrap();
        let lines: Vec<String> = steps.iter().map(|(p, a)| program_line(p, a)).collect();
        assert_eq!(
            lines,
            [
                "gh api --method POST repos/me/tool/transfer -f new_owner=org",
                "gh repo view org/tool --json nameWithOwner --jq .nameWithOwner",
                "git remote set-url origin https://github.com/org/tool.git",
            ]
        );
    }

    #[test]
    fn following_a_move_only_points_origin() {
        let action = RemoteAction::Retarget { to: "org/renamed".into(), transfer: false };
        let steps = action.steps("git@github.com:me/tool.git", &[]).unwrap();
        assert_eq!(steps.len(), 1);
        assert_eq!(steps[0].1, ["remote", "set-url", "origin", "git@github.com:org/renamed.git"]);
    }

    #[test]
    fn nonsense_is_refused() {
        let transfer = |to: &str| RemoteAction::Retarget { to: to.into(), transfer: true };
        assert!(transfer("org/other").steps("https://github.com/me/tool.git", &[]).is_err(), "rename by transfer");
        assert!(transfer("me/tool").steps("https://github.com/me/tool.git", &[]).is_err(), "same owner");
        assert!(transfer("org/tool").steps("https://gitlab.com/me/tool.git", &[]).is_err(), "not GitHub");
        let point = RemoteAction::Retarget { to: "me/tool".into(), transfer: false };
        assert!(point.steps("https://github.com/me/tool.git", &[]).is_err(), "already there");
        assert!(RemoteAction::Retarget { to: "nope".into(), transfer: false }.validate().is_err());
        let pushes_elsewhere = ["https://example.com/me/tool.git".to_owned()];
        assert!(transfer("org/tool").steps("https://github.com/me/tool.git", &pushes_elsewhere).is_err(), "push off GitHub");
    }

    #[test]
    fn a_transfer_has_arrived_only_when_github_answers_with_the_new_owner() {
        let to = slug("org/tool");
        assert!(arrived("org/tool\n", &to));
        assert!(arrived("Org/Tool", &to));
        assert!(!arrived("me/tool\n", &to), "a redirect to where it still is");
        assert!(!arrived("", &to));
    }

    #[test]
    fn explicit_push_addresses_move_too_keeping_their_style() {
        let action = RemoteAction::Retarget { to: "org/tool".into(), transfer: false };
        let push = ["git@github.com:me/tool.git".to_owned()];
        let steps = action.steps("https://github.com/me/tool.git", &push).unwrap();
        assert_eq!(steps.len(), 2);
        assert_eq!(
            steps[1].1,
            ["remote", "set-url", "--push", "origin", "git@github.com:org/tool.git", r"^git@github\.com:me/tool\.git$"]
        );
        // origin already moved but the push address didn't: still worth doing.
        assert!(action.steps("https://github.com/org/tool.git", &push).is_ok());
    }
}
