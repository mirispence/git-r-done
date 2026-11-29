import { useEffect, useRef, useState } from "react";

import { errorMessage, prInfo, type PrInfo } from "@/lib/api";

/**
 * The PrInfo of the Repo at `path` (null for none); null until read. Re-read
 * whenever `version` changes: pass the Repo's Repo Status entry, so a new
 * commit or branch is picked up.
 */
export function usePrInfo(path: string | null, version: unknown) {
  const [state, setState] = useState<{ path: string; info: PrInfo | null; error: string | null } | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    if (!path) return;
    const ticket = ++latest.current;
    const settle = (info: PrInfo | null, error: string | null) => {
      if (ticket === latest.current) setState({ path, info, error });
    };
    prInfo(path).then(
      (info) => settle(info, null),
      (e) => settle(null, errorMessage(e)),
    );
  }, [path, version]);

  // Another Repo's info is never shown, even for the moment before a re-read lands.
  const current = state && state.path === path ? state : null;
  return { info: current?.info ?? null, error: current?.error ?? null };
}
