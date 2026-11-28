import { useCallback, useEffect, useRef, useState } from "react";

import { errorMessage, repoStatus, type Repo, type RepoStatus } from "@/lib/api";

/** A Repo's last read status, that it is a Missing Repo, or why it couldn't be read. */
export type StatusEntry = { status: RepoStatus } | { missing: true } | { error: string };

export function isMissing(entry: StatusEntry | undefined): boolean {
  return !!entry && "missing" in entry;
}

/**
 * Repo Status per Repo path, read in the background whenever `repos` changes
 * (pass a fresh list to re-read), or for one Repo through `refreshStatus`.
 * Each Repo is read on its own and its result lands as soon as it is ready,
 * so one slow folder never holds up the others.
 */
export function useRepoStatuses(repos: Repo[]) {
  const [statuses, setStatuses] = useState<Record<string, StatusEntry>>({});

  /** The latest read per path, so an older read that finishes late is dropped. */
  const latest = useRef<Record<string, number>>({});

  /** Reads one Repo's status; a newer read of the same Repo wins. */
  const read = useCallback((path: string) => {
    const ticket = (latest.current[path] ?? 0) + 1;
    latest.current[path] = ticket;
    const settle = (entry: StatusEntry) => {
      if (latest.current[path] === ticket) setStatuses((s) => ({ ...s, [path]: entry }));
    };
    repoStatus(path).then(
      (status) => settle({ status }),
      (e) => settle(isMissingError(e) ? { missing: true } : { error: errorMessage(e) }),
    );
  }, []);

  useEffect(() => {
    for (const { path } of repos) read(path);
  }, [repos, read]);

  return { statuses, refreshStatus: read };
}

function isMissingError(e: unknown): boolean {
  return typeof e === "object" && e !== null && "kind" in e && e.kind === "missing";
}
