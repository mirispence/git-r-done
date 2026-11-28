import { cn } from "@/lib/utils";
import type { Repo } from "@/lib/api";

type Props = {
  repos: Repo[];
  selected: string | null;
  onSelect: (path: string) => void;
};

/** The Repo List in the sidebar. */
export function RepoList({ repos, selected, onSelect }: Props) {
  return (
    <ul aria-label="Repo List" className="flex-1 overflow-y-auto px-1.5 pb-2">
      {repos.map((repo) => (
        <li key={repo.path}>
          <button
            type="button"
            title={repo.path}
            onClick={() => onSelect(repo.path)}
            aria-current={repo.path === selected || undefined}
            className={cn(
              "w-full truncate rounded-md px-2 py-1.5 text-left hover:bg-sidebar-accent",
              repo.path === selected && "bg-card font-medium shadow-xs",
            )}
          >
            {repo.name}
          </button>
        </li>
      ))}
    </ul>
  );
}
