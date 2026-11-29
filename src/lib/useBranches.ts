import { useEffect, useRef, useState } from "react";

import { errorMessage, repoBranches } from "@/lib/api";

/**
 * The local branches of the Repo at `path` (null for none); null until read.
 * Re-read whenever `version` changes: pass the Repo's Repo Status entry, so
 * the branches are re-read every time its status is.
 */
export function useBranches(path: string | null, version: unknown) {
  const [state, setState] = useState<{ path: string; branches: string[] | null; error: string | null } | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    if (!path) return;
    const ticket = ++latest.current;
    const settle = (branches: string[] | null, error: string | null) => {
      if (ticket === latest.current) setState({ path, branches, error });
    };
    repoBranches(path).then(
      (branches) => settle(branches, null),
      (e) => settle(null, errorMessage(e)),
    );
  }, [path, version]);

  // Another Repo's branches are never shown, even for the moment before a re-read lands.
  const current = state && state.path === path ? state : null;
  return { branches: current?.branches ?? null, error: current?.error ?? null };
}
