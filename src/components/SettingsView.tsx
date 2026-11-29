import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import type { Settings } from "@/lib/api";
import { SHORTCUTS } from "@/lib/shortcuts";

type Props = {
  settings: Settings | null;
  onRemoveScanRoot: (path: string) => void;
  onUnexclude: (path: string) => void;
};

/** Scan Roots and Excluded Repos, with remove and un-exclude. */
export function SettingsView({ settings, onRemoveScanRoot, onUnexclude }: Props) {
  return (
    <section aria-label="Settings" className="flex w-full max-w-xl flex-col gap-6 self-start text-sm">
      <h1 className="text-base font-semibold text-foreground">Settings</h1>
      <PathList
        title="Scan Roots"
        hint="Searched for Repos at startup and on Rescan. Removing one keeps its Repos listed."
        empty="No Scan Roots."
        paths={settings?.scanRoots}
        action={(path) => (
          <Button variant="ghost" size="sm" aria-label={`Remove Scan Root ${path}`} onClick={() => onRemoveScanRoot(path)}>
            Remove
          </Button>
        )}
      />
      <PathList
        title="Excluded Repos"
        hint="Removed from the list; rescans skip them."
        empty="No Excluded Repos."
        paths={settings?.excluded}
        action={(path) => (
          <Button variant="ghost" size="sm" aria-label={`Un-exclude ${path}`} onClick={() => onUnexclude(path)}>
            Un-exclude
          </Button>
        )}
      />
      <div className="flex flex-col gap-1.5">
        <h2 className="font-medium text-foreground">Keyboard shortcuts</h2>
        <p className="text-xs text-muted-foreground">
          Each does what its button does, confirmations included. They wait while you type in a text field.
        </p>
        <dl
          aria-label="Keyboard shortcuts"
          className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md border border-border px-3 py-2"
        >
          {SHORTCUTS.map((s) => (
            <div key={s.id} className="contents">
              <dt>
                <kbd className="font-mono text-xs text-foreground">{s.keys}</kbd>
              </dt>
              <dd className="text-foreground">{s.label}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

type PathListProps = {
  title: string;
  hint: string;
  empty: string;
  paths: string[] | undefined;
  action: (path: string) => ReactNode;
};

function PathList({ title, hint, empty, paths, action }: PathListProps) {
  return (
    <div className="flex flex-col gap-1.5">
      <h2 className="font-medium text-foreground">{title}</h2>
      <p className="text-xs text-muted-foreground">{hint}</p>
      <ul aria-label={title} className="flex flex-col divide-y divide-border rounded-md border border-border">
        {paths === undefined ? (
          <li className="px-3 py-2 text-muted-foreground">…</li>
        ) : paths.length === 0 ? (
          <li className="px-3 py-2 text-muted-foreground">{empty}</li>
        ) : (
          paths.map((path) => (
            <li key={path} className="flex items-center justify-between gap-2 py-1 pr-1 pl-3">
              <span className="truncate font-mono text-xs text-foreground" title={path}>
                {path}
              </span>
              {action(path)}
            </li>
          ))
        )}
      </ul>
    </div>
  );
}
