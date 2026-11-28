import { cn } from "@/lib/utils";
import type { ListedRepo } from "@/lib/api";
import type { StatusEntry } from "@/lib/useRepoStatuses";

type Props = {
  repos: ListedRepo[];
  statuses: Record<string, StatusEntry>;
  selected: string | null;
  onSelect: (path: string) => void;
};

/** The Repo List in the sidebar, each row showing its Repo Status. */
export function RepoList({ repos, statuses, selected, onSelect }: Props) {
  return (
    <ul aria-label="Repo List" className="flex-1 overflow-y-auto px-1.5 pb-2">
      {repos.map((repo) => {
        const entry = statuses[repo.path];
        const isSelected = repo.path === selected;
        return (
          <li key={repo.path}>
            <button
              type="button"
              title={repo.path}
              onClick={() => onSelect(repo.path)}
              aria-current={isSelected || undefined}
              className={cn(
                "flex w-full flex-col rounded-md px-2 py-1.5 text-left hover:bg-sidebar-accent",
                isSelected && "bg-card shadow-xs",
              )}
            >
              <span className="flex w-full items-center gap-1.5">
                <span
                  data-slot="repo-name"
                  className={cn("truncate", isSelected && "font-medium", repo.missing && "text-muted-foreground")}
                >
                  {repo.name}
                </span>
                {entry && "status" in entry && entry.status.dirty && (
                  <span role="img" aria-label="Uncommitted changes" className="size-2 shrink-0 rounded-full bg-brand" />
                )}
              </span>
              {repo.missing ? (
                <span
                  title="This folder is gone or is no longer a git repository"
                  className="text-xs font-medium text-destructive"
                >
                  Missing
                </span>
              ) : (
                <StatusLine entry={entry} />
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function StatusLine({ entry }: { entry: StatusEntry | undefined }) {
  if (!entry) return <span className="text-xs text-muted-foreground">…</span>;
  if ("error" in entry) {
    return (
      <span title={entry.error} className="text-xs text-destructive">
        Status failed
      </span>
    );
  }
  const { head, upstream } = entry.status;
  return (
    <span className="flex w-full items-center gap-2 font-mono text-xs text-muted-foreground">
      <span className="truncate">{head.kind === "branch" ? head.name : `detached @ ${head.commit}`}</span>
      {upstream && (
        <>
          <span aria-label={`${upstream.ahead} ahead`}>↑{upstream.ahead}</span>
          <span aria-label={`${upstream.behind} behind`}>↓{upstream.behind}</span>
        </>
      )}
    </span>
  );
}
