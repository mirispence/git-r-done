import { cn } from "@/lib/utils";
import type { Repo, RepoSort } from "@/lib/api";
import { SORT_LABELS } from "@/lib/repoSort";
import { shortcutProps, withShortcut } from "@/lib/shortcuts";
import { isMissing, type StatusEntry } from "@/lib/useRepoStatuses";

type Props = {
  repos: Repo[];
  statuses: Record<string, StatusEntry>;
  selected: string | null;
  onSelect: (path: string) => void;
};

/** Shared look of the filter box and the sort dropdown. */
const controlClass =
  "h-7 min-w-0 rounded-md border bg-background px-2 text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

type ControlsProps = {
  sort: RepoSort;
  onSort: (sort: RepoSort) => void;
  filter: string;
  onFilter: (text: string) => void;
};

/** The sort dropdown and the type-to-filter box above the Repo List. */
export function RepoListControls({ sort, onSort, filter, onFilter }: ControlsProps) {
  return (
    <div className="flex flex-col gap-1.5 px-3 pb-2">
      <input
        type="search"
        aria-label="Filter Repos"
        placeholder="Filter by name…"
        value={filter}
        onChange={(e) => onFilter(e.target.value)}
        title={withShortcut("Filter Repos", "filter")}
        {...shortcutProps("filter")}
        className={controlClass}
      />
      <select aria-label="Sort Repos" value={sort} onChange={(e) => onSort(e.target.value as RepoSort)} className={controlClass}>
        {Object.entries(SORT_LABELS).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </div>
  );
}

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
                  className={cn("truncate", isSelected && "font-medium", isMissing(entry) && "text-muted-foreground")}
                >
                  {repo.name}
                </span>
                {entry && "status" in entry && entry.status.dirty && (
                  <span role="img" aria-label="Uncommitted changes" className="size-2 shrink-0 rounded-full bg-brand" />
                )}
              </span>
              <StatusLine entry={entry} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function StatusLine({ entry }: { entry: StatusEntry | undefined }) {
  if (!entry) return <span className="text-xs text-muted-foreground">…</span>;
  if ("missing" in entry) {
    return (
      <span title="This folder is gone or is no longer a git repository" className="text-xs font-medium text-destructive">
        Missing
      </span>
    );
  }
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
