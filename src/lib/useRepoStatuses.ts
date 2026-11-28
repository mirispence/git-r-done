import { useEffect, useRef, useState } from "react";

import { errorMessage, repoStatus, type ListedRepo, type RepoStatus } from "@/lib/api";

/** A Repo's last read status, or why it couldn't be read. */
export type StatusEntry = { status: RepoStatus } | { error: string };

/**
 * Repo Status per Repo path, read in the background for every Repo that isn't
 * Missing whenever `repos` changes (pass a fresh list to re-read). Each Repo's
 * result lands as soon as it is ready.
 */
export function useRepoStatuses(repos: ListedRepo[]) {
  const [statuses, setStatuses] = useState<Record<string, StatusEntry>>({});

  /** The latest read per path, so an older read that finishes late is dropped. */
  const latest = useRef<Record<string, number>>({});

  useEffect(() => {
    for (const { path, missing } of repos) {
      if (missing) continue; // nothing to read; the row says Missing
      const read = (latest.current[path] ?? 0) + 1;
      latest.current[path] = read;
      const settle = (entry: StatusEntry) => {
        if (latest.current[path] === read) setStatuses((s) => ({ ...s, [path]: entry }));
      };
      repoStatus(path).then(
        (status) => settle({ status }),
        (e) => settle({ error: errorMessage(e) }),
      );
    }
  }, [repos]);

  return statuses;
}
