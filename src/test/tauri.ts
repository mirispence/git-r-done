// Stand-ins for the Tauri APIs (mocked in setup.ts) and a fake back end.
import { vi } from "vitest";

import type {
  BranchAction,
  ChangedFile,
  FileAction,
  FolderFacts,
  GithubCheck,
  GithubOwners,
  HistoryAction,
  MergeKind,
  PrAction,
  RemoteAction,
  RemoteInfo,
  Repo,
  RepoSort,
  RepoStatus,
  PlannedStep,
  Theme,
  SetupAnswers,
  SetupChecks,
  SetupDefaults,
  UnfinishedMerge,
} from "@/lib/api";

export const invoke = vi.fn();
export const open = vi.fn();

let focusHandler: ((event: { payload: boolean }) => void) | null = null;
export const onFocusChanged = vi.fn(async (handler: (event: { payload: boolean }) => void) => {
  focusHandler = handler;
  return () => {
    focusHandler = null;
  };
});

let launchHandler: (() => void) | null = null;
export const listen = vi.fn(async (event: string, handler: () => void) => {
  if (event === "launch-path") launchHandler = handler;
  return () => {
    if (event === "launch-path") launchHandler = null;
  };
});

/** The path the fake app was launched with, taken once by `take_launch_path`. */
let launchPath: string | null = null;

/** Simulates `git-r-done <path>` run again while the app is open. */
export function launchAgain(path: string) {
  launchPath = path;
  launchHandler?.();
}

/** Simulates the app window gaining focus. */
export function focusWindow() {
  focusHandler?.({ payload: true });
}

export const CLEAN_MAIN: RepoStatus = { head: { kind: "branch", name: "main" }, dirty: false, upstream: null };

/** A Repo on the fake list; `missing` marks a Missing Repo. */
type FakeRepo = Repo & { missing?: boolean };

type Backend = {
  repos?: FakeRepo[];
  /** Paths `add_repo` rejects as not a repo root. */
  notRepos?: string[];
  /** Status per path, or an error message; unlisted paths are CLEAN_MAIN. */
  statuses?: Record<string, RepoStatus | { error: string }>;
  scanRoots?: string[];
  excluded?: string[];
  /** The Repos a scan finds under each folder. Mutable, to simulate new clones. */
  found?: Record<string, Repo[]>;
  /** Changed files per path; unlisted paths have none. Staging and committing change them. */
  changes?: Record<string, ChangedFile[]>;
  /** The Unfinished Merge per path; unlisted paths have none. Finishing, aborting or skipping ends it. */
  unfinished?: Record<string, UnfinishedMerge>;
  /** Per path, the queued commit a skip stops at with a conflict: the skip fails, and this is then under way. */
  skipStopsAt?: Record<string, { unfinished: UnfinishedMerge; files: ChangedFile[] }>;
  /** The saved sort; Last Used when unset. */
  sort?: RepoSort;
  /** Whether the window was left pinned on top; unpinned when unset. */
  pinned?: boolean;
  /** The saved theme; System when unset. */
  theme?: Theme;
  /** Local branches per path; unlisted paths have just main. Creating and deleting change them. */
  branches?: Record<string, string[]>;
  /** How each History Action ends per path; unlisted ones succeed with no output. `changes` replaces the Repo's changed files. */
  history?: Record<string, Partial<Record<HistoryAction["kind"], HistoryResult>>>;
  /** The PR flow per path; unlisted paths have Main Branch main, no commits and no PR link. */
  pr?: Record<string, FakePr>;
  /** The path the app was started with (`git-r-done <path>`). */
  launch?: string;
  /** The Setup checks per folder; unlisted folders are rejected as not a folder. */
  setup?: Record<string, SetupChecks>;
  /** GitHub repository names that already exist, as `owner/name`. */
  githubRepos?: string[];
  /** How running Setup goes: the command that fails (by its place in the plan), and the GitHub address read after. */
  setupRun?: { failAt?: number; url?: string };
  /** The saved Setup defaults; private under the signed-in account when unset. */
  setupDefaults?: SetupDefaults;
  /** What gh says of the signed-in account and its organizations; "someone" with none when unset. */
  owners?: GithubOwners;
  /** Where each Repo's origin points on GitHub; unlisted Repos have no origin. Retargeting changes it. */
  remotes?: Record<string, RemoteInfo>;
};

/** The fake's Command Preview of a Remote Action on a Repo whose origin is `info`. */
export function fakeRemoteCommands(info: RemoteInfo | undefined, action: RemoteAction): string[] {
  if (!info?.origin || !info.repo) throw { kind: "refused", message: "This Repo has no GitHub origin." };
  const lines = [];
  if (action.transfer) {
    const owner = action.to.split("/")[0];
    lines.push(`gh api --method POST repos/${info.repo.owner}/${info.repo.name}/transfer -f new_owner=${owner}`);
    lines.push(`gh repo view ${action.to} --json nameWithOwner --jq .nameWithOwner`);
  }
  lines.push(`git remote set-url origin https://github.com/${action.to}.git`);
  return lines;
}

/** The fake's Setup plan, built as the back end builds it, for the answers the tests give. */
export function fakeSetupPlan(facts: FolderFacts, answers: SetupAnswers): PlannedStep[] {
  const steps: PlannedStep[] = [];
  if (!facts.isRepo) steps.push({ description: "Initialise git on branch main", commands: ["git init -b main"] });
  if (!facts.hasGitignore) {
    steps.push({ description: "Create .gitignore", commands: ["# write a new .gitignore: generic entries, .env and OS/editor files"] });
  } else if (answers.appendEnv) {
    steps.push({ description: "Add .env to .gitignore", commands: ["# append .env to .gitignore"] });
  }
  if (answers.commitMessage !== null) {
    steps.push({
      description: "Check again for files over 100 MB, then stage everything and commit",
      commands: ["git ls-files -z -co --exclude-standard", "git add -A", `git commit -m '${answers.commitMessage}'`],
    });
  }
  const branch = facts.branch ?? "main";
  const push = { description: `Push ${branch} to origin`, commands: [`git push -u origin ${branch}`] };
  if (facts.origin) {
    if (answers.push) steps.push(push);
  } else if (answers.link) {
    steps.push({ description: `Link ${answers.link}.git as origin`, commands: [`git remote add origin ${answers.link}.git`] });
    if (answers.push) steps.push(push);
  } else {
    const vis = answers.private ? "private" : "public";
    const full = answers.owner ? `${answers.owner}/${answers.name}` : answers.name;
    steps.push({
      description: `Create the ${vis} GitHub repository ${full}, set it as origin and push`,
      commands: [`gh repo create --${vis} --source=. --remote=origin --push -- ${full}`],
    });
  }
  return steps;
}

/** What the fake's GitHub check says of `owner/name`. */
export function fakeGithubCheck(owner: string | null, name: string, githubRepos: string[] = []): GithubCheck {
  if (!name) return { owner, name, check: { level: "error", text: "The repository name is empty or not allowed" }, url: null, runs: [] };
  const full = `${owner}/${name}`;
  const command = `gh repo view ${full} --json url --jq .url`;
  const exists = githubRepos.includes(full);
  const url = exists ? `https://github.com/${full}` : null;
  return {
    owner,
    name,
    check: exists
      ? { level: "warn", text: `${full} already exists on GitHub (${url})` }
      : { level: "ok", text: `${full} doesn't exist on GitHub yet; Setup will create it` },
    url,
    runs: [{ command, ok: true, output: url ?? "", explanation: null }],
  };
}

/** The fake's PR flow on a Repo: its Main Branch, latest Commit Message, and the link gh prints. */
export type FakePr = { mainBranch?: string | null; latestCommit?: string | null; url?: string };

/** How the fake runs a History Action. */
export type HistoryResult = { ok: boolean; output: string; explanation: string | null; changes?: ChangedFile[] };

/** The fake's Command Preview for each Action. */
export const FAKE_COMMANDS = { fetch: "git fetch", pull: "git pull --ff-only", push: "git push" };

const GIT_NAMES: Record<MergeKind, string> = { merge: "merge", cherryPick: "cherry-pick", revert: "revert" };

/** The fake's Command Preview for a file Action, one line per step. */
export function fakeFileCommands(action: FileAction): string[] {
  switch (action.kind) {
    case "stage":
      return [`git add -A -- ${action.paths.join(" ")}`];
    case "unstage":
      return [`git reset -q -- ${action.paths.join(" ")}`];
    case "commit": {
      const commit = `git commit -m "${action.message}" -- ${action.paths.join(" ")}`;
      return action.untracked.length ? [`git add -- ${action.untracked.join(" ")}`, commit] : [commit];
    }
    case "finish":
      return [
        ...(action.stage.length ? [`git add -A -- ${action.stage.join(" ")}`] : []),
        `git commit -m "${action.message}"`,
        ...(action.queued ? [`git ${GIT_NAMES[action.merge]} --continue`] : []),
      ];
    case "abort":
      return [`git ${GIT_NAMES[action.merge]} --abort`];
    case "skip":
      return [`git ${GIT_NAMES[action.merge]} --skip`];
  }
}

/** The fake's Command Preview for a Branch Action, one line per step. */
export function fakeBranchCommands(action: BranchAction): string[] {
  switch (action.kind) {
    case "create":
      return [`git switch -c ${action.name}`];
    case "switch":
      return [...(action.stash ? ["git stash push --include-untracked"] : []), `git switch ${action.name}`];
    case "delete":
      return [`git branch -d ${action.name}`];
  }
}

/** The fake's Command Preview for a History Action, one line per step. */
export function fakeHistoryCommands(action: HistoryAction): string[] {
  switch (action.kind) {
    case "log":
      return [`git log --max-count=${action.count} '--format=%h%x09%an%x09%ar%x09%s'`];
    case "stash":
      return ["git stash push --include-untracked"];
    case "stashPop":
      return ["git stash pop"];
  }
}

/** The fake's Command Preview for a PR flow Action, one line per step. */
export function fakePrCommands(action: PrAction, main: string): string[] {
  const quote = (s: string) => (/^[\w./:=+-]+$/.test(s) ? s : `'${s.replace(/'/g, "''")}'`);
  const back = [`git switch ${main}`, "git pull --ff-only"];
  switch (action.kind) {
    case "startTaskBranch": {
      const slug = action.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      return [...back, `git switch -c ${action.issue ? `${action.issue}-${slug}` : slug}`];
    }
    case "openPr":
      return [
        "git push --set-upstream origin HEAD",
        `gh pr create --base ${main} --title ${quote(action.title)} --body ${quote(action.body)}`,
      ];
    case "backToMain":
      return back;
  }
}

const isUnder = (path: string, root: string) => path.startsWith(`${root}\\`);

/** A fake back end holding a Repo List. Returns its live state. */
export function backend({
  repos = [],
  notRepos = [],
  statuses = {},
  scanRoots = [],
  excluded = [],
  found = {},
  changes = {},
  unfinished = {},
  skipStopsAt = {},
  sort = "lastUsed",
  pinned = false,
  theme = "system",
  branches = {},
  history = {},
  pr = {},
  launch,
  setup = {},
  githubRepos = [],
  setupRun = {},
  setupDefaults = { owner: null, private: true },
  owners = { login: "someone", orgs: [], error: null },
  remotes = {},
}: Backend = {}) {
  launchPath = launch ?? null;
  const state = { repos, scanRoots, excluded, found, changes, unfinished, sort, pinned, theme, branches, setupDefaults, remotes };
  const branchesOf = (path: string) => state.branches[path] ?? ["main"];
  const branchAction = (path: string, action: BranchAction) => {
    if (action.kind === "create") state.branches[path] = [...branchesOf(path), action.name].sort();
    if (action.kind === "delete") state.branches[path] = branchesOf(path).filter((b) => b !== action.name);
    return fakeBranchCommands(action).map((command) => ({ command, ok: true, output: "", explanation: null }));
  };
  const historyAction = (path: string, action: HistoryAction) => {
    const { changes, ...result } = history[path]?.[action.kind] ?? { ok: true, output: "", explanation: null };
    if (changes) state.changes[path] = changes;
    return [{ command: fakeHistoryCommands(action)[0], ...result }];
  };
  const prOf = (path: string) => ({ mainBranch: "main", latestCommit: null, url: "", ...pr[path] });
  const prAction = (path: string, action: PrAction) => {
    const { mainBranch, url } = prOf(path);
    if (!mainBranch) throw { kind: "refused", message: "This Repo has no Main Branch." };
    const lines = fakePrCommands(action, mainBranch);
    return lines.map((command, i) => ({
      command,
      ok: true,
      output: action.kind === "openPr" && i === lines.length - 1 ? `Creating pull request\n${url}` : "",
      explanation: null,
    }));
  };
  const listed = () => state.repos.map(({ path, name, lastUsed }) => ({ path, name, lastUsed }));
  const settings = () => ({ scanRoots: [...state.scanRoots], excluded: [...state.excluded], setupDefaults: state.setupDefaults });
  const remoteOf = (path: string): RemoteInfo => state.remotes[path] ?? { origin: null, repo: null, movedTo: null, error: null };
  const scan = (root: string) => {
    for (const repo of state.found[root] ?? []) {
      const known = state.repos.some((r) => r.path === repo.path) || state.excluded.includes(repo.path);
      if (!known) state.repos.push(repo);
    }
  };

  const fileAction = (path: string, action: FileAction) => {
    const files = state.changes[path] ?? [];
    const stop = action.kind === "skip" ? skipStopsAt[path] : undefined;
    if (stop) {
      state.changes[path] = stop.files;
      state.unfinished[path] = stop.unfinished;
      const [command] = fakeFileCommands(action);
      return [{ command, ok: false, output: "CONFLICT (content)", explanation: null }];
    }
    if (action.kind === "finish" || action.kind === "abort" || action.kind === "skip") {
      state.changes[path] = [];
      delete state.unfinished[path];
    } else if (action.kind === "commit") {
      state.changes[path] = files.filter((f) => !action.paths.includes(f.path));
    } else {
      const named = (f: ChangedFile) => action.paths.includes(f.path);
      const staged = action.kind === "stage";
      state.changes[path] = files.map((f) => (named(f) ? { ...f, staged, unstaged: !staged } : f));
    }
    return fakeFileCommands(action).map((command) => ({ command, ok: true, output: "", explanation: null }));
  };

  invoke.mockImplementation(async (command: string, args?: { path: string; action?: unknown }) => {
    const path = args?.path ?? "";
    switch (command) {
      case "list_repos":
        return listed();
      case "add_repo": {
        if (notRepos.includes(path)) {
          throw { kind: "notARepoRoot", message: `${path} is not the root folder of a git repository` };
        }
        const repo = { path, name: path.split("\\").pop()! };
        if (!state.repos.some((r) => r.path === path)) state.repos.push(repo);
        state.excluded = state.excluded.filter((e) => e !== path);
        return repo;
      }
      case "remove_repo":
        state.repos = state.repos.filter((r) => r.path !== path);
        if (state.scanRoots.some((root) => isUnder(path, root))) state.excluded.push(path);
        return listed();
      case "add_scan_root":
        if (!state.scanRoots.includes(path)) state.scanRoots.push(path);
        scan(path);
        return listed();
      case "rescan":
        state.scanRoots.forEach(scan);
        return listed();
      case "settings":
        return settings();
      case "unexclude_repo":
        state.excluded = state.excluded.filter((e) => e !== path);
        return settings();
      case "remove_scan_root":
        state.scanRoots = state.scanRoots.filter((r) => r !== path);
        state.excluded = state.excluded.filter((e) => state.scanRoots.some((root) => isUnder(e, root)));
        return settings();
      case "set_setup_defaults":
        state.setupDefaults = (args as unknown as { defaults: SetupDefaults }).defaults;
        return settings();
      case "github_owners":
        return owners;
      case "remote_info":
        return remoteOf(path);
      case "remote_action_commands":
        return fakeRemoteCommands(remoteOf(path), args!.action as RemoteAction);
      case "run_remote_action": {
        const action = args!.action as RemoteAction;
        const lines = fakeRemoteCommands(remoteOf(path), action);
        const [owner, name] = action.to.split("/");
        state.remotes[path] = { origin: `https://github.com/${action.to}.git`, repo: { owner, name }, movedTo: null, error: null };
        return lines.map((command) => ({ command, ok: true, output: "", explanation: null }));
      }
      case "repo_sort":
        return state.sort;
      case "set_repo_sort":
        state.sort = (args as unknown as { sort: RepoSort }).sort;
        return;
      case "theme":
        return state.theme;
      case "set_theme":
        state.theme = (args as unknown as { theme: Theme }).theme;
        return;
      case "pinned":
        return state.pinned;
      case "set_pinned":
        state.pinned = (args as unknown as { pinned: boolean }).pinned;
        return;
      case "repo_status": {
        if (state.repos.find((r) => r.path === path)?.missing) {
          throw { kind: "missing", message: `${path} is gone or is no longer a git repository` };
        }
        const status = statuses[path] ?? CLEAN_MAIN;
        if ("error" in status) throw { kind: "git", message: status.error };
        return status;
      }
      case "action_commands":
        return FAKE_COMMANDS;
      case "run_action": {
        const action = args!.action as keyof typeof FAKE_COMMANDS;
        return { command: FAKE_COMMANDS[action], ok: true, output: "", explanation: null };
      }
      case "repo_changes":
        return { files: state.changes[path] ?? [], unfinished: state.unfinished[path] ?? null };
      case "file_action_commands":
        return fakeFileCommands(args!.action as FileAction);
      case "run_file_action":
        return fileAction(path, args!.action as FileAction);
      case "repo_branches":
        return branchesOf(path);
      case "branch_action_commands":
        return fakeBranchCommands(args!.action as BranchAction);
      case "run_branch_action":
        return branchAction(path, args!.action as BranchAction);
      case "history_action_commands":
        return fakeHistoryCommands(args!.action as HistoryAction);
      case "run_history_action":
        return historyAction(path, args!.action as HistoryAction);
      case "pr_info": {
        const { mainBranch, latestCommit } = prOf(path);
        return { mainBranch, latestCommit };
      }
      case "pr_action_commands": {
        const { mainBranch } = prOf(path);
        if (!mainBranch) throw { kind: "refused", message: "This Repo has no Main Branch." };
        return fakePrCommands(args!.action as PrAction, mainBranch);
      }
      case "run_pr_action":
        return prAction(path, args!.action as PrAction);
      case "setup_checks": {
        const found = setup[path];
        if (!found) throw { kind: "notAFolder", message: `${path} is not a folder` };
        return found;
      }
      case "setup_plan": {
        const { facts, answers } = args as unknown as { facts: FolderFacts; answers: SetupAnswers };
        return fakeSetupPlan(facts, answers);
      }
      case "run_setup": {
        const { facts, answers } = args as unknown as { facts: FolderFacts; answers: SetupAnswers };
        const lines = fakeSetupPlan(facts, answers).flatMap((step) => step.commands);
        const failAt = setupRun.failAt ?? lines.length;
        const runs = lines.slice(0, failAt + 1).map((command, i) => ({
          command,
          ok: i !== failAt,
          output: i === failAt ? "fatal: it went wrong" : "",
          explanation: null,
        }));
        const ok = failAt >= lines.length;
        let repo = null;
        if (ok) {
          repo = { path, name: path.split("\\").pop()! };
          if (!state.repos.some((r) => r.path === path)) state.repos.push(repo);
        }
        return { runs, ok, url: ok ? (setupRun.url ?? null) : null, repo, listError: null };
      }
      case "setup_github_check": {
        const { owner, name } = args as unknown as { owner: string | null; name: string };
        return fakeGithubCheck(owner, name, githubRepos);
      }
      case "take_launch_path": {
        const taken = launchPath;
        launchPath = null;
        return taken;
      }
    }
    throw new Error(`unexpected command ${command}`);
  });
  return state;
}

/** How many times `command` was invoked. */
export function calls(command: string) {
  return invoke.mock.calls.filter(([c]) => c === command).length;
}

export function resetTauri() {
  invoke.mockReset();
  open.mockReset();
  onFocusChanged.mockClear();
  focusHandler = null;
  listen.mockClear();
  launchHandler = null;
  launchPath = null;
}

/** The arguments of every call to `command`, in order. */
export function callArgs(command: string) {
  return invoke.mock.calls.filter(([c]) => c === command).map(([, args]) => args);
}
