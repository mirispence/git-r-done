import { useEffect, useState } from "react";

import { errorMessage, githubOwners, type GithubOwners } from "@/lib/api";

/** Asks gh once for the signed-in account and its organizations; null until it answers. */
export function useGithubOwners(): GithubOwners | null {
  const [owners, setOwners] = useState<GithubOwners | null>(null);
  useEffect(() => {
    let live = true;
    githubOwners().then(
      (found) => live && setOwners(found),
      (e) => live && setOwners({ login: null, orgs: [], error: errorMessage(e) }),
    );
    return () => {
      live = false;
    };
  }, []);
  return owners;
}

/**
 * The owners to offer, each once: the signed-in account, its organizations,
 * then any of `also` gh didn't list (a saved default, say), so a choice
 * already made always shows.
 */
export function ownerChoices(owners: GithubOwners | null, ...also: (string | null | undefined)[]): string[] {
  const all = [owners?.login, ...(owners?.orgs ?? []), ...also].filter((o): o is string => !!o);
  return all.filter((o, i) => all.findIndex((p) => p.toLowerCase() === o.toLowerCase()) === i);
}
