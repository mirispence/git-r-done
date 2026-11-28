import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { errorMessage, repoStatus, type ListedRepo, type RepoStatus } from "@/lib/api";

/** A Repo's last read status, or why it couldn't be read. */
export type StatusEntry = { status: RepoStatus } | { error: string };

/**
 * Repo Status per Repo path. Every Repo's status is read in the background
 * whenever the list changes and when the window regains focus; `refresh`
 * re-reads on demand. Each Repo's result lands as soon as it is ready.
 */
export function useRepoStatuses(repos: ListedRepo[]) {
  const [statuses, setStatuses] = useState<Record<string, StatusEntry>>({});
  const reposRef = useRef(repos);
  reposRef.current = repos;

  /** The latest read per path, so an older read that finishes late is dropped. */
  const latest = useRef<Record<string, number>>({});

  const refresh = useCallback(() => {
    for (const { path, missing } of reposRef.current) {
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
  }, []);

  useEffect(refresh, [repos, refresh]);

  useEffect(() => {
    const unlisten = getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (focused) refresh();
    });
    return () => {
      unlisten.then((stop) => stop());
    };
  }, [refresh]);

  return { statuses, refresh };
}
