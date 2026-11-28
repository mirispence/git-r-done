// Typed wrappers for the Rust commands in src-tauri/src/commands.rs.
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

export type Repo = {
  /** The Repo's root folder. */
  path: string;
  /** The root folder's name. */
  name: string;
};

/** How a command error reaches the UI. */
export type UiError = { kind: string; message: string };

/** A Repo on the list; `missing` marks a Missing Repo. */
export type ListedRepo = Repo & { missing: boolean };

export type Settings = {
  scanRoots: string[];
  /** Excluded Repos: removed from the list, skipped by rescans. */
  excluded: string[];
};

export function listRepos(): Promise<ListedRepo[]> {
  return invoke<ListedRepo[]>("list_repos");
}

export function addRepo(path: string): Promise<Repo> {
  return invoke<Repo>("add_repo", { path });
}

/** Drops a Repo from the list (never its files); returns the new list. */
export function removeRepo(path: string): Promise<ListedRepo[]> {
  return invoke<ListedRepo[]>("remove_repo", { path });
}

/** Saves a Scan Root and lists the Repos under it; returns the new list. */
export function addScanRoot(path: string): Promise<ListedRepo[]> {
  return invoke<ListedRepo[]>("add_scan_root", { path });
}

/** Searches every Scan Root for new Repos; returns the new list. */
export function rescan(): Promise<ListedRepo[]> {
  return invoke<ListedRepo[]>("rescan");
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

/** A Repo's current branch, or the commit a detached HEAD points at. */
export type Head = { kind: "branch"; name: string } | { kind: "detached"; commit: string };

export type RepoStatus = {
  head: Head;
  /** Uncommitted changes, untracked files included. */
  dirty: boolean;
  /** Ahead/behind counts; null when the branch has no upstream. */
  upstream: { ahead: number; behind: number } | null;
};

/** Reads a Repo's Repo Status from local git (never the remote). */
export function repoStatus(path: string): Promise<RepoStatus> {
  return invoke<RepoStatus>("repo_status", { path });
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
