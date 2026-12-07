// Typed wrappers for the Rust commands in src-tauri/src/commands.rs.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";

export type Repo = {
  /** The Repo's root folder. */
  path: string;
  /** The root folder's name. */
  name: string;
  /** Last Used, in milliseconds since the Unix epoch; null if never. */
  lastUsed?: number | null;
};

/** How a command error reaches the UI. */
export type UiError = { kind: string; message: string };

export type Settings = {
  scanRoots: string[];
  /** Excluded Repos: removed from the list, skipped by rescans. */
  excluded: string[];
  setupDefaults: SetupDefaults;
};

/** What Setup suggests for a GitHub repository it creates, editable each time. */
export type SetupDefaults = {
  /** The account or organization to create it under; null for the signed-in GitHub account. */
  owner: string | null;
  /** Whether it starts out private. */
  private: boolean;
};

/** Saves the Setup defaults; returns the new Settings. Rejects with kind "invalid" for an owner GitHub wouldn't allow. */
export function setSetupDefaults(defaults: SetupDefaults): Promise<Settings> {
  return invoke<Settings>("set_setup_defaults", { defaults });
}

/** The owners gh can create repositories under: the signed-in account and its organizations. */
export type GithubOwners = {
  /** The signed-in account; null when gh isn't signed in or can't be run. */
  login: string | null;
  orgs: string[];
  /** Why the owners couldn't all be read, if they couldn't. */
  error: string | null;
};

/** Asks gh for the signed-in account and its organizations. */
export function githubOwners(): Promise<GithubOwners> {
  return invoke<GithubOwners>("github_owners");
}

/** A GitHub repository, as owner/name. */
export type RepoSlug = { owner: string; name: string };

/** Where a Repo's origin points on GitHub. */
export type RemoteInfo = {
  /** Where origin points; null without an origin. */
  origin: string | null;
  /** The GitHub repository origin names; null when origin isn't on github.com. */
  repo: RepoSlug | null;
  /** Where GitHub says that repository is now, when it has been transferred or renamed. */
  movedTo: RepoSlug | null;
  /** Why GitHub couldn't be asked, if it couldn't. */
  error: string | null;
};

/** Reads where a Repo's origin points and asks GitHub whether it has moved. */
export function remoteInfo(path: string): Promise<RemoteInfo> {
  return invoke<RemoteInfo>("remote_info", { path });
}

/**
 * An Action on where a Repo's GitHub repository lives: point origin at `to`
 * (owner/name), first transferring the repository to that owner on GitHub
 * when `transfer` is set.
 */
export type RemoteAction = { kind: "retarget"; to: string; transfer: boolean };

/** The Command Preview of a Remote Action, one line per step. Rejects with kind "refused" when it can't run on this Repo. */
export function remoteActionCommands(path: string, action: RemoteAction): Promise<string[]> {
  return invoke<string[]>("remote_action_commands", { path, action });
}

/** Runs a Remote Action on a Repo; it counts as used. Resolves and rejects like `runFileAction`. */
export function runRemoteAction(path: string, action: RemoteAction): Promise<ActionRun[]> {
  return invoke<ActionRun[]>("run_remote_action", { path, action });
}

export function listRepos(): Promise<Repo[]> {
  return invoke<Repo[]>("list_repos");
}

export function addRepo(path: string): Promise<Repo> {
  return invoke<Repo>("add_repo", { path });
}

/** Drops a Repo from the list (never its files); returns the new list. */
export function removeRepo(path: string): Promise<Repo[]> {
  return invoke<Repo[]>("remove_repo", { path });
}

/** Saves a Scan Root and lists the Repos under it; returns the new list. */
export function addScanRoot(path: string): Promise<Repo[]> {
  return invoke<Repo[]>("add_scan_root", { path });
}

/** Searches every Scan Root for new Repos; returns the new list. */
export function rescan(): Promise<Repo[]> {
  return invoke<Repo[]>("rescan");
}

export function getSettings(): Promise<Settings> {
  return invoke<Settings>("settings");
}

export function unexcludeRepo(path: string): Promise<Settings> {
  return invoke<Settings>("unexclude_repo", { path });
}

/** Forgets a Scan Root; its Repos stay listed. */
export function removeScanRoot(path: string): Promise<Settings> {
  return invoke<Settings>("remove_scan_root", { path });
}

/** How the Repo List is ordered: Last Used, A–Z, uncommitted changes first, or most recent commit. */
export type RepoSort = "lastUsed" | "name" | "changes" | "recentCommit";

/** The saved order of the Repo List (Last Used until the user picks another). */
export function getRepoSort(): Promise<RepoSort> {
  return invoke<RepoSort>("repo_sort");
}

/** Saves the order of the Repo List, so it survives restarts. */
export function setRepoSort(sort: RepoSort): Promise<void> {
  return invoke<void>("set_repo_sort", { sort });
}

/** The colour theme: follow the operating system, or always light or dark. */
export type Theme = "system" | "light" | "dark";

/** The saved colour theme (System until the user picks another). */
export function getTheme(): Promise<Theme> {
  return invoke<Theme>("theme");
}

/** Saves the colour theme, so it survives restarts. */
export function setTheme(theme: Theme): Promise<void> {
  return invoke<void>("set_theme", { theme });
}

/** Whether the window is pinned above other windows (off until the user pins it). */
export function getPinned(): Promise<boolean> {
  return invoke<boolean>("pinned");
}

/** Pins the window above other windows, or unpins it, and saves the choice. */
export function setPinned(pinned: boolean): Promise<void> {
  return invoke<void>("set_pinned", { pinned });
}

/** A Repo's current branch, or the commit a detached HEAD points at. */
export type Head = { kind: "branch"; name: string } | { kind: "detached"; commit: string };

export type RepoStatus = {
  head: Head;
  /** Uncommitted changes, untracked files included. */
  dirty: boolean;
  /** Ahead/behind counts; null when the branch has no upstream. */
  upstream: { ahead: number; behind: number } | null;
  /** When HEAD was committed, in milliseconds since the Unix epoch; null before the first commit. */
  lastCommit?: number | null;
};

/** Reads a Repo's Repo Status from local git (never the remote). Rejects with kind "missing" for a Missing Repo. */
export function repoStatus(path: string): Promise<RepoStatus> {
  return invoke<RepoStatus>("repo_status", { path });
}

export type Action = "fetch" | "pull" | "push";

/** What running an Action produced, for the log. */
export type ActionRun = {
  /** The command line that ran. */
  command: string;
  ok: boolean;
  /** git's stdout and stderr together. */
  output: string;
  /** A plain-language reason for a failure the user can act on. */
  explanation: string | null;
};

/** The Command Preview for every Action. */
export function actionCommands(): Promise<Record<Action, string>> {
  return invoke<Record<Action, string>>("action_commands");
}

/**
 * Runs an Action on a Repo. Only a user-triggered Action updates Last Used.
 * Rejects with kind "busy" while the Repo is running another Action, and
 * "missing" for a Missing Repo; a git failure resolves with ok false.
 */
export function runAction(path: string, action: Action, userTriggered: boolean): Promise<ActionRun> {
  return invoke<ActionRun>("run_action", { path, action, userTriggered });
}

/** How a file differs from the last commit. */
export type Change = "modified" | "added" | "deleted" | "renamed" | "copied" | "untracked" | "conflicted";

/** One changed file, by its path from the Repo's root. */
export type ChangedFile = {
  path: string;
  /** The path a renamed or copied file came from. */
  origPath: string | null;
  change: Change;
  /** Whether some of the change is staged. */
  staged: boolean;
  /** Whether some of the change is not staged (always, for untracked files). */
  unstaged: boolean;
};

/** Which kind of Unfinished Merge is under way. */
export type MergeKind = "merge" | "cherryPick" | "revert";

/** A merge, cherry-pick or revert git has started but not yet committed, usually because of conflicts. */
export type UnfinishedMerge = {
  kind: MergeKind;
  /** The commit being merged, picked or reverted; a queued cherry-pick or revert moves on to the next. */
  commit: string;
  /** The Commit Message git prepared, without the list of conflicts git adds. */
  message: string;
  /** Whether more commits are queued after this one (a cherry-pick or revert of several), which finishing carries on with. */
  queued: boolean;
};

/** A kind of Unfinished Merge as its git command is named. */
export function mergeName(kind: MergeKind): string {
  return kind === "cherryPick" ? "cherry-pick" : kind;
}

/** A Repo's changed files, untracked ones included, and its Unfinished Merge if any. */
export type Changes = { files: ChangedFile[]; unfinished: UnfinishedMerge | null };

/** Reads a Repo's Changes. Rejects with kind "missing" for a Missing Repo. */
export function repoChanges(path: string): Promise<Changes> {
  return invoke<Changes>("repo_changes", { path });
}

/**
 * An Action on some of a Repo's changed files, or on its Unfinished Merge.
 * Commit commits exactly `paths`, whatever else is staged; `untracked` names
 * those of them git doesn't track yet, which are added first. Finish stages
 * `stage`, then commits everything staged, finishing the Unfinished Merge
 * (and, when `queued`, carries on with the commits queued after it); Abort
 * abandons it; Skip drops the commit under way in a cherry-pick or revert,
 * carrying on with any queued after it.
 */
export type FileAction =
  | { kind: "stage"; paths: string[] }
  | { kind: "unstage"; paths: string[] }
  | { kind: "commit"; paths: string[]; untracked: string[]; message: string }
  | { kind: "finish"; merge: MergeKind; stage: string[]; message: string; queued: boolean }
  | { kind: "abort"; merge: MergeKind }
  | { kind: "skip"; merge: MergeKind };

/** The Command Preview of a file Action, one line per step. Rejects with kind "invalid" for no files or an empty Commit Message. */
export function fileActionCommands(action: FileAction): Promise<string[]> {
  return invoke<string[]>("file_action_commands", { action });
}

/**
 * Runs a file Action on a Repo; it counts as used. Resolves with a run per
 * step that ran, a failed step stopping the rest. Rejects like `runAction`,
 * and with kind "refused" when the Repo's state rules it out (a Commit
 * during an Unfinished Merge, a Finish while a file is conflicted).
 */
export function runFileAction(path: string, action: FileAction): Promise<ActionRun[]> {
  return invoke<ActionRun[]>("run_file_action", { path, action });
}

/** A Repo's local branches, by name. Rejects with kind "missing" for a Missing Repo. */
export function repoBranches(path: string): Promise<string[]> {
  return invoke<string[]>("repo_branches", { path });
}

/**
 * An Action on a Repo's local branches. Create makes a branch and switches to
 * it. Switch moves to a local branch; with `stash`, uncommitted changes
 * (untracked files too) are stashed first, otherwise git carries them over or
 * refuses. Delete removes a merged branch only, never forcing.
 */
export type BranchAction =
  | { kind: "create"; name: string }
  | { kind: "switch"; name: string; stash: boolean }
  | { kind: "delete"; name: string };

/** The Command Preview of a Branch Action, one line per step. Rejects with kind "invalid" for an empty name or one starting with -. */
export function branchActionCommands(action: BranchAction): Promise<string[]> {
  return invoke<string[]>("branch_action_commands", { action });
}

/** Runs a Branch Action on a Repo; it counts as used. Resolves and rejects like `runFileAction`. */
export function runBranchAction(path: string, action: BranchAction): Promise<ActionRun[]> {
  return invoke<ActionRun[]>("run_branch_action", { path, action });
}

/**
 * An Action on a Repo's history or its stash. Log lists the current branch's
 * last `count` commits, newest first, one per line: hash, author, relative
 * date and subject, tab-separated. Stash saves uncommitted changes, untracked
 * files too; StashPop restores the latest stash (git keeps it if it conflicts).
 */
export type HistoryAction = { kind: "log"; count: number } | { kind: "stash" } | { kind: "stashPop" };

/** The Command Preview of a History Action, one line per step. Rejects with kind "invalid" for a Log count outside 1–500. */
export function historyActionCommands(action: HistoryAction): Promise<string[]> {
  return invoke<string[]>("history_action_commands", { action });
}

/** Runs a History Action on a Repo; it counts as used. Resolves and rejects like `runFileAction`. */
export function runHistoryAction(path: string, action: HistoryAction): Promise<ActionRun[]> {
  return invoke<ActionRun[]>("run_history_action", { path, action });
}

/** What the PR flow needs to know of a Repo: its Main Branch (null if none) and latest Commit Message's subject (null before the first commit). */
export type PrInfo = { mainBranch: string | null; latestCommit: string | null };

/** Reads a Repo's PrInfo. Rejects with kind "missing" for a Missing Repo. */
export function prInfo(path: string): Promise<PrInfo> {
  return invoke<PrInfo>("pr_info", { path });
}

/**
 * An Action of the PR flow. StartTaskBranch switches to the Main Branch,
 * pulls it, then creates and switches to a Task Branch named
 * `<issue>-<slug of name>` (or just the slug). OpenPr pushes the current
 * branch with its upstream, then runs `gh pr create` into the Main Branch
 * with exactly this title and body. BackToMain switches to the Main Branch
 * and pulls it.
 */
export type PrAction =
  | { kind: "startTaskBranch"; issue: number | null; name: string }
  | { kind: "openPr"; title: string; body: string }
  | { kind: "backToMain" };

/**
 * The Command Preview of a PR flow Action on a Repo, one line per step. Rejects with kind "invalid" for a name with
 * no letter or digit, issue 0 or an empty title, and "refused" when the Repo has no Main Branch.
 */
export function prActionCommands(path: string, action: PrAction): Promise<string[]> {
  return invoke<string[]>("pr_action_commands", { path, action });
}

/**
 * Runs a PR flow Action on a Repo; it counts as used. Resolves and rejects like `runFileAction`; "refused" also
 * covers a Repo with no Main Branch, and opening a PR from the Main Branch or a detached HEAD.
 */
export function runPrAction(path: string, action: PrAction): Promise<ActionRun[]> {
  return invoke<ActionRun[]>("run_pr_action", { path, action });
}

/** The PR link in what `gh pr create` printed: its last https URL; null if none. */
export function prLink(output: string): string | null {
  const links = output.match(/https:\/\/\S+/g);
  return links ? links[links.length - 1] : null;
}

/** The folder the app was launched with (`git-r-done <path>`), once; null if none is waiting. */
export function takeLaunchPath(): Promise<string | null> {
  return invoke<string | null>("take_launch_path");
}

/** Calls `handler` whenever another launch hands the running window a path to take. */
export function onLaunchPath(handler: () => void): Promise<() => void> {
  return listen("launch-path", handler);
}

/** Opens the folder picker; null when cancelled. */
export async function pickFolder(title: string): Promise<string | null> {
  const picked = await open({ directory: true, multiple: false, title });
  return typeof picked === "string" ? picked : null;
}

/** The message to show for anything a command threw. */
export function errorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error) return String(error.message);
  return String(error);
}

/** How a Setup check came out; "error" is blocking: Setup can't run until it is fixed. */
export type CheckLevel = "ok" | "info" | "warn" | "error";

/** One line of the Setup checks. */
export type Check = { level: CheckLevel; text: string };

/** A kind of project, recognised by its files, whose .gitignore template Setup uses. */
export type ProjectType = "Laravel" | "Node" | "Python" | "Rust";

/** What the Setup checks learned of a folder Setup can work on. */
export type FolderFacts = {
  isRepo: boolean;
  hasCommits: boolean;
  /** The current branch; null outside a repository or on a detached HEAD. */
  branch: string | null;
  dirty: boolean;
  /** Where the remote named origin points, if there is one. */
  origin: string | null;
  hasGitignore: boolean;
  envIgnored: boolean;
  projectTypes: ProjectType[];
  /** Files GitHub would reject for their size, by path from the folder. */
  largeFiles: { path: string; bytes: number }[];
};

/** Whether a repository name is free on GitHub. */
export type GithubCheck = {
  /** The owner checked under; null when no owner was known. */
  owner: string | null;
  /** The repository name checked. */
  name: string;
  check: Check;
  /** The repository's web address, when it already exists. */
  url: string | null;
  /** The commands the check ran, for the log. */
  runs: ActionRun[];
};

/** Everything the Setup checks found in a folder. */
export type SetupChecks = {
  folder: string;
  /** The suggested repository name: the folder's name, sanitized. */
  name: string;
  /** The suggested owner of a created repository: the default owner from Settings, else the signed-in account. */
  owner: string | null;
  /** The signed-in GitHub account, if gh is signed in. */
  login: string | null;
  /** Whether a created repository starts out private, from Settings. */
  private: boolean;
  checks: Check[];
  /** Null when the folder can't be set up at all (git missing, inside another repository, unusable .git). */
  facts: FolderFacts | null;
  /** Whether the suggested name is free on GitHub; null without facts, or when origin is already set. */
  github: GithubCheck | null;
  /** The commands the checks ran, for the log. */
  runs: ActionRun[];
};

/** Runs the read-only Setup checks on a folder. Rejects with kind "notAFolder" for anything but a folder. */
export function setupChecks(path: string): Promise<SetupChecks> {
  return invoke<SetupChecks>("setup_checks", { path });
}

/** Checks whether `name` is free under `owner` on GitHub, running gh in the folder being set up. */
export function setupGithubCheck(path: string, owner: string | null, name: string): Promise<GithubCheck> {
  return invoke<GithubCheck>("setup_github_check", { path, owner, name });
}

/** A GitHub repository name made from `name`, as the back end makes one: whitespace becomes -, and anything but ASCII letters, digits, ., _ and - is dropped. */
export function sanitizeRepoName(name: string): string {
  return name.replace(/\s/g, "-").replace(/[^A-Za-z0-9._-]/g, "");
}

/** The user's answers to Setup's questions, all given before anything runs. */
export type SetupAnswers = {
  /** The account or organization to create the GitHub repository under; null for the signed-in account. */
  owner: string | null;
  /** The GitHub repository to create; unused when origin is set or a repository is linked. */
  name: string;
  /** Whether a created GitHub repository is private. */
  private: boolean;
  /** Whether to add .env to an existing .gitignore that doesn't ignore it. */
  appendEnv: boolean;
  /** The Commit Message; needed when there are no commits yet, otherwise null leaves pending changes uncommitted. */
  commitMessage: string | null;
  /** The web address of an existing GitHub repository to link as origin, instead of creating one. */
  link: string | null;
  /** Whether to push the current branch to an origin already set or linked. A created repository is always pushed to. */
  push: boolean;
};

/** Whether Setup asks for a Commit Message, as the back end decides: always before the first commit, else when something would be left uncommitted. */
export function asksCommit(facts: FolderFacts, appendEnv: boolean): boolean {
  return !facts.hasCommits || facts.dirty || !facts.hasGitignore || (appendEnv && !facts.envIgnored);
}

/** One step of a Setup plan as the user confirms it. */
export type PlannedStep = {
  description: string;
  /** Its Command Preview, one line per command; a step that writes a file itself shows a `#` comment. */
  commands: string[];
};

/** The Setup plan for what the checks found and the user's answers. Rejects with kind "invalid" for answers that can't be planned. */
export function setupPlan(facts: FolderFacts, answers: SetupAnswers): Promise<PlannedStep[]> {
  return invoke<PlannedStep[]>("setup_plan", { facts, answers });
}

/** What running Setup did. */
export type SetupDone = {
  /** A run per command, up to and including the first that failed. */
  runs: ActionRun[];
  ok: boolean;
  /** The GitHub repository's web address, after success. */
  url: string | null;
  /** The new Repo, once it is on the Repo List. */
  repo: Repo | null;
  /** Why the Repo couldn't join the Repo List, though Setup succeeded. */
  listError: string | null;
};

/** Runs the Setup plan in a folder, stopping at the first failure with nothing undone; on success the folder joins the Repo List. */
export function runSetup(path: string, facts: FolderFacts, answers: SetupAnswers): Promise<SetupDone> {
  return invoke<SetupDone>("run_setup", { path, facts, answers });
}
