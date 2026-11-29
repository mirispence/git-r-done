import type { Repo, RepoStatus } from "@/lib/api";
import { filterRepos, sortRepos } from "@/lib/repoSort";
import type { StatusEntry } from "@/lib/useRepoStatuses";

const CLEAN: RepoStatus = { head: { kind: "branch", name: "main" }, dirty: false, upstream: null };

const repo = (name: string, extra: Partial<Repo> = {}): Repo => ({ path: `E:\\code\\${name}`, name, ...extra });
const names = (repos: Repo[]) => repos.map((r) => r.name);

describe("sortRepos", () => {
  it("orders by Last Used, most recent first, never-used last, ties by name", () => {
    const repos = [
      repo("delta"),
      repo("alpha", { lastUsed: 100 }),
      repo("charlie", { lastUsed: 300 }),
      repo("Bravo", { lastUsed: 100 }),
      repo("echo", { lastUsed: null }),
    ];
    expect(names(sortRepos(repos, {}, "lastUsed"))).toEqual(["charlie", "alpha", "Bravo", "delta", "echo"]);
  });

  it("orders A–Z case-insensitively, equal names by path", () => {
    const repos = [
      repo("charlie", { lastUsed: 900 }),
      { path: "F:\\alpha", name: "alpha" },
      repo("Bravo"),
      repo("alpha"),
    ];
    expect(sortRepos(repos, {}, "name").map((r) => r.path)).toEqual([
      "E:\\code\\alpha",
      "F:\\alpha",
      "E:\\code\\Bravo",
      "E:\\code\\charlie",
    ]);
  });

  it("puts Repos with uncommitted changes first, each group by name", () => {
    const repos = [repo("echo"), repo("delta"), repo("charlie"), repo("Bravo"), repo("alpha"), repo("foxtrot")];
    const statuses: Record<string, StatusEntry> = {
      [repo("echo").path]: { status: { ...CLEAN, dirty: true } },
      [repo("Bravo").path]: { status: { ...CLEAN, dirty: true } },
      [repo("alpha").path]: { status: CLEAN },
      [repo("charlie").path]: { missing: true },
      [repo("delta").path]: { error: "fatal" },
      // foxtrot's status hasn't been read yet
    };
    expect(names(sortRepos(repos, statuses, "changes"))).toEqual(["Bravo", "echo", "alpha", "charlie", "delta", "foxtrot"]);
  });

  it("orders by most recent commit, Repos without one last, ties by name", () => {
    const repos = [repo("echo"), repo("delta"), repo("charlie"), repo("Bravo"), repo("alpha")];
    const statuses: Record<string, StatusEntry> = {
      [repo("alpha").path]: { status: { ...CLEAN, lastCommit: 100 } },
      [repo("Bravo").path]: { status: { ...CLEAN, lastCommit: 500 } },
      [repo("charlie").path]: { status: { ...CLEAN, lastCommit: 100 } },
      [repo("delta").path]: { status: { ...CLEAN, lastCommit: null } }, // no commits yet
      [repo("echo").path]: { missing: true },
    };
    expect(names(sortRepos(repos, statuses, "recentCommit"))).toEqual(["Bravo", "alpha", "charlie", "delta", "echo"]);
  });
});

describe("filterRepos", () => {
  const repos = [repo("git-r-done"), repo("Dotfiles"), repo("website")];

  it("keeps Repos whose name contains the text, ignoring case", () => {
    expect(names(filterRepos(repos, "DO"))).toEqual(["git-r-done", "Dotfiles"]);
  });

  it("keeps every Repo for blank text, and matches names only, not paths", () => {
    expect(names(filterRepos(repos, "  "))).toEqual(["git-r-done", "Dotfiles", "website"]);
    expect(filterRepos(repos, "code")).toEqual([]);
  });
});
