import { useEffect, useState } from "react";
import { FolderPlus, FolderSearch, GitBranch, ListX, RefreshCw, ScanSearch, Settings as SettingsIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { RepoList } from "@/components/RepoList";
import { SettingsView } from "@/components/SettingsView";
import {
  addRepo,
  addScanRoot,
  errorMessage,
  getSettings,
  listRepos,
  pickFolder,
  removeRepo,
  removeScanRoot,
  rescan,
  unexcludeRepo,
  type ListedRepo,
  type Settings,
} from "@/lib/api";
import { useRepoStatuses } from "@/lib/useRepoStatuses";

export default function App() {
  const [repos, setRepos] = useState<ListedRepo[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { statuses, refresh } = useRepoStatuses(repos);

  /** Runs `work`, showing anything it throws in the alert. */
  async function run(work: () => Promise<void>) {
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  useEffect(() => {
    // Show the saved list at once, then add whatever the Scan Roots now hold.
    run(async () => {
      setRepos(await listRepos());
      setRepos(await rescan());
    });
  }, []);

  async function onAddRepo() {
    const folder = await pickFolder("Add Repo");
    if (!folder) return;
    await run(async () => {
      const repo = await addRepo(folder);
      setRepos(await listRepos());
      select(repo.path);
    });
  }

  async function onAddScanRoot() {
    const folder = await pickFolder("Add Scan Root");
    if (!folder) return;
    await run(async () => {
      setRepos(await addScanRoot(folder));
      if (showSettings) setSettings(await getSettings());
    });
  }

  function onRescan() {
    run(async () => setRepos(await rescan()));
  }

  function onRemove(path: string) {
    run(async () => {
      setRepos(await removeRepo(path));
      setSelected(null);
    });
  }

  function onToggleSettings() {
    if (showSettings) return setShowSettings(false);
    setShowSettings(true);
    run(async () => setSettings(await getSettings()));
  }

  function onUnexclude(path: string) {
    run(async () => {
      setSettings(await unexcludeRepo(path));
      setRepos(await rescan());
    });
  }

  function onRemoveScanRoot(path: string) {
    run(async () => setSettings(await removeScanRoot(path)));
  }

  function select(path: string) {
    setSelected(path);
    setShowSettings(false);
  }

  const current = repos.find((r) => r.path === selected);

  return (
    <div className="flex h-full">
      <aside className="flex w-64 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground">
        <div className="flex items-center justify-between py-1 pr-1.5 pl-3">
          <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Repos</span>
          <span className="flex items-center">
            <IconButton label="Refresh status" onClick={refresh}>
              <RefreshCw />
            </IconButton>
            <IconButton label="Rescan" title="Rescan Scan Roots" onClick={onRescan}>
              <ScanSearch />
            </IconButton>
            <IconButton label="Settings" onClick={onToggleSettings} pressed={showSettings}>
              <SettingsIcon />
            </IconButton>
          </span>
        </div>
        <div className="flex gap-1 px-1.5 pb-2">
          <Button variant="ghost" size="sm" onClick={onAddRepo}>
            <FolderPlus />
            Add Repo…
          </Button>
          <Button variant="ghost" size="sm" onClick={onAddScanRoot}>
            <FolderSearch />
            Add Scan Root…
          </Button>
        </div>
        {error && (
          <p role="alert" className="mx-3 mb-2 rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive">
            {error}
          </p>
        )}
        <RepoList repos={repos} statuses={statuses} selected={selected} onSelect={select} />
      </aside>
      <main className="flex flex-1 flex-col items-center justify-center gap-2 overflow-y-auto p-6 text-muted-foreground">
        {showSettings ? (
          <SettingsView settings={settings} onRemoveScanRoot={onRemoveScanRoot} onUnexclude={onUnexclude} />
        ) : current ? (
          <>
            <GitBranch className="size-6" />
            <p className="font-medium text-foreground">{current.name}</p>
            <p className="font-mono text-xs">{current.path}</p>
            {current.missing && (
              <p className="text-sm text-destructive">This folder is gone or is no longer a git repository.</p>
            )}
            <Button variant="outline" size="sm" className="mt-2" onClick={() => onRemove(current.path)}>
              <ListX />
              Remove from list
            </Button>
          </>
        ) : (
          <p>{repos.length ? "Select a Repo." : "Add a Repo or a Scan Root to get started."}</p>
        )}
      </main>
    </div>
  );
}

type IconButtonProps = {
  label: string;
  title?: string;
  pressed?: boolean;
  onClick: () => void;
  children: React.ReactNode;
};

function IconButton({ label, title, pressed, onClick, children }: IconButtonProps) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-8"
      onClick={onClick}
      title={title ?? label}
      aria-label={label}
      aria-pressed={pressed}
    >
      {children}
    </Button>
  );
}
