import { useEffect, useState } from "react";
import { FolderPlus, GitBranch, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { RepoList } from "@/components/RepoList";
import { addRepo, errorMessage, listRepos, pickFolder, type Repo } from "@/lib/api";
import { useRepoStatuses } from "@/lib/useRepoStatuses";

export default function App() {
  const [repos, setRepos] = useState<Repo[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { statuses, refresh } = useRepoStatuses(repos);

  useEffect(() => {
    listRepos().then(setRepos, (e) => setError(errorMessage(e)));
  }, []);

  async function onAddRepo() {
    setError(null);
    const folder = await pickFolder("Add Repo");
    if (!folder) return;
    try {
      const repo = await addRepo(folder);
      setRepos(await listRepos());
      setSelected(repo.path);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const current = repos.find((r) => r.path === selected);

  return (
    <div className="flex h-full">
      <aside className="flex w-64 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground">
        <div className="flex items-center justify-between px-3 py-2">
          <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Repos</span>
          <span className="flex items-center">
            <Button variant="ghost" size="icon" className="size-8" onClick={refresh} title="Refresh status" aria-label="Refresh status">
              <RefreshCw />
            </Button>
            <Button variant="ghost" size="sm" onClick={onAddRepo}>
              <FolderPlus />
              Add Repo…
            </Button>
          </span>
        </div>
        {error && (
          <p role="alert" className="mx-3 mb-2 rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive">
            {error}
          </p>
        )}
        <RepoList repos={repos} statuses={statuses} selected={selected} onSelect={setSelected} />
      </aside>
      <main className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-muted-foreground">
        {current ? (
          <>
            <GitBranch className="size-6" />
            <p className="font-medium text-foreground">{current.name}</p>
            <p className="font-mono text-xs">{current.path}</p>
          </>
        ) : (
          <p>{repos.length ? "Select a Repo." : "Add a Repo to get started."}</p>
        )}
      </main>
    </div>
  );
}
