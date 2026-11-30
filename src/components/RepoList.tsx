import { cn } from "@/lib/utils";
import type { Repo, RepoSort } from "@/lib/api";
import { SORT_LABELS } from "@/lib/repoSort";
import { shortcutProps, withShortcut } from "@/lib/shortcuts";
import { actionName, type Running } from "@/lib/useActions";
import { isMissing, type StatusEntry } from "@/lib/useRepoStatuses";

type Props = {
  repos: Repo[];
  statuses: Record<string, StatusEntry>;
  selected: string | null;
  /** What each Repo is running, by path; a Repo running nothing has no entry. */
  busy: Record<string, Running>;
  onSelect: (path: string) => void;
};

/** Shared look of the filter box and the sort dropdown. */
const controlClass =
  "h-7 min-w-0 rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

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
export function RepoList({ repos, statuses, selected, busy, onSelect }: Props) {
  return (
    <ul aria-label="Repo List" className="flex flex-1 flex-col gap-px overflow-y-auto px-1.5 pb-1.5">
      {repos.map((repo) => {
        const entry = statuses[repo.path];
        const isSelected = repo.path === selected;
        const running = busy[repo.path];
        return (
          <li key={repo.path}>
            <button
              type="button"
              title={repo.path}
              onClick={() => onSelect(repo.path)}
              aria-current={isSelected || undefined}
              className={cn(
                "flex w-full flex-col rounded-lg px-2 py-1 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                isSelected ? "bg-brand-soft" : "hover:bg-accent",
              )}
            >
              <span className="flex w-full items-center gap-1.5">
                <span
                  data-slot="repo-name"
                  className={cn("truncate", isSelected && "font-medium", isMissing(entry) && "text-muted-foreground")}
                >
                  {repo.name}
                </span>
                {running && (
                  <span
                    role="img"
                    aria-label={`Running ${actionName(running.kind)}`}
                    title={`Running ${actionName(running.kind)}`}
                    data-slot="repo-running"
                    className="ml-auto size-2 shrink-0 animate-pulse rounded-full bg-brand motion-reduce:animate-none"
                  />
                )}
                {entry && "status" in entry && entry.status.dirty && (
                  <span role="img" aria-label="Uncommitted changes" className="size-2 shrink-0 rounded-full bg-change-modified" />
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
  if (!entry) return <span className="text-xs leading-4 text-muted-foreground">…</span>;
  if ("missing" in entry) {
    return (
      <span title="This folder is gone or is no longer a git repository" className="text-xs leading-4 font-medium text-status-error">
        Missing
      </span>
    );
  }
  if ("error" in entry) {
    return (
      <span title={entry.error} className="text-xs leading-4 text-status-error">
        Status failed
      </span>
    );
  }
  const { head, upstream } = entry.status;
  return (
    <span className="flex w-full items-center gap-2 font-mono text-xs leading-4 text-muted-foreground">
      <span className="truncate">{head.kind === "branch" ? head.name : `detached @ ${head.commit}`}</span>
      {upstream && (
        <>
          <span aria-label={`${upstream.ahead} ahead`} className={cn(upstream.ahead > 0 && "text-status-ahead")}>
            ↑{upstream.ahead}
          </span>
          <span aria-label={`${upstream.behind} behind`} className={cn(upstream.behind > 0 && "text-status-behind")}>
            ↓{upstream.behind}
          </span>
        </>
      )}
    </span>
  );
}
