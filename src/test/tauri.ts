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

type Backend = {
  repos?: Repo[];
  /** Paths `add_repo` rejects as not a repo root. */
  notRepos?: string[];
  /** Status per path, or an error message; unlisted paths are CLEAN_MAIN. */
  statuses?: Record<string, RepoStatus | { error: string }>;
};

/** A fake back end holding a Repo List. Returns the live repos array. */
export function backend({ repos = [], notRepos = [], statuses = {} }: Backend = {}) {
  invoke.mockImplementation(async (command: string, args?: { path: string }) => {
    if (command === "list_repos") return [...repos];
    if (command === "add_repo") {
      const path = args!.path;
      if (notRepos.includes(path)) {
        throw { kind: "notARepoRoot", message: `${path} is not the root folder of a git repository` };
      }
      const repo = { path, name: path.split("\\").pop()! };
      if (!repos.some((r) => r.path === path)) repos.push(repo);
      return repo;
    }
    if (command === "repo_status") {
      const status = statuses[args!.path] ?? CLEAN_MAIN;
      if ("error" in status) throw { kind: "git", message: status.error };
      return status;
    }
    throw new Error(`unexpected command ${command}`);
  });
  return repos;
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
