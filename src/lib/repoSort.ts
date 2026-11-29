// Ordering and filtering the Repo List.
import type { Repo, RepoSort } from "@/lib/api";
import type { StatusEntry } from "@/lib/useRepoStatuses";

export type { RepoSort };

/** Each sort as the sort dropdown names it, in the order it lists them. */
export const SORT_LABELS: Record<RepoSort, string> = {
  lastUsed: "Last Used",
  name: "A–Z",
  changes: "Uncommitted changes first",
  recentCommit: "Most recent commit",
};

/** By name, case-insensitively, then by path, so equal names keep a fixed order. */
function byName(a: Repo, b: Repo): number {
  return a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

/** Larger first; a missing value sorts after every present one. */
function descending(a: number | null | undefined, b: number | null | undefined): number {
  return (b ?? -Infinity) - (a ?? -Infinity) || 0;
}

/** The Repos in `sort` order, ties broken by name. Doesn't change `repos`. */
export function sortRepos(repos: Repo[], statuses: Record<string, StatusEntry>, sort: RepoSort): Repo[] {
  /** 1 for uncommitted changes; a Missing, failed or unread Repo counts as clean. */
  const dirty = (r: Repo) => {
    const entry = statuses[r.path];
    return entry && "status" in entry && entry.status.dirty ? 1 : 0;
  };
  /** When HEAD was committed; unknown for a Missing, failed or unread Repo. */
  const committed = (r: Repo) => {
    const entry = statuses[r.path];
    return entry && "status" in entry ? entry.status.lastCommit : null;
  };
  const first: Record<RepoSort, (a: Repo, b: Repo) => number> = {
    lastUsed: (a, b) => descending(a.lastUsed, b.lastUsed),
    name: () => 0,
    changes: (a, b) => dirty(b) - dirty(a),
    recentCommit: (a, b) => descending(committed(a), committed(b)),
  };
  return [...repos].sort((a, b) => first[sort](a, b) || byName(a, b));
}

/** The Repos whose name contains `text`, ignoring case and surrounding spaces; blank text keeps them all. */
export function filterRepos(repos: Repo[], text: string): Repo[] {
  const needle = text.trim().toLowerCase();
  return needle ? repos.filter((r) => r.name.toLowerCase().includes(needle)) : repos;
}
