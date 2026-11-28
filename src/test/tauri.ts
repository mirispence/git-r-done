// Stand-ins for the Tauri APIs (mocked in setup.ts) and a fake back end.
import { vi } from "vitest";

import type { Repo, RepoStatus } from "@/lib/api";

export const invoke = vi.fn();
export const open = vi.fn();

let focusHandler: ((event: { payload: boolean }) => void) | null = null;
export const onFocusChanged = vi.fn(async (handler: (event: { payload: boolean }) => void) => {
  focusHandler = handler;
  return () => {
    focusHandler = null;
  };
});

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
};

const isUnder = (path: string, root: string) => path.startsWith(`${root}\\`);

/** A fake back end holding a Repo List. Returns its live state. */
export function backend({
  repos = [],
  notRepos = [],
  statuses = {},
  scanRoots = [],
  excluded = [],
  found = {},
}: Backend = {}) {
  const state = { repos, scanRoots, excluded, found };
  const listed = () => state.repos.map(({ path, name }) => ({ path, name }));
  const settings = () => ({ scanRoots: [...state.scanRoots], excluded: [...state.excluded] });
  const scan = (root: string) => {
    for (const repo of state.found[root] ?? []) {
      const known = state.repos.some((r) => r.path === repo.path) || state.excluded.includes(repo.path);
      if (!known) state.repos.push(repo);
    }
  };

  invoke.mockImplementation(async (command: string, args?: { path: string }) => {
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
      case "repo_status": {
        if (state.repos.find((r) => r.path === path)?.missing) {
          throw { kind: "missing", message: `${path} is gone or is no longer a git repository` };
        }
        const status = statuses[path] ?? CLEAN_MAIN;
        if ("error" in status) throw { kind: "git", message: status.error };
        return status;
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
}
