import type { ReactNode } from "react";
import { Monitor, Moon, Sun } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Island, PanelHeader } from "@/components/ui/island";
import type { Settings, Theme } from "@/lib/api";
import { SHORTCUTS } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

type Props = {
  settings: Settings | null;
  theme: Theme;
  onTheme: (theme: Theme) => void;
  onRemoveScanRoot: (path: string) => void;
  onUnexclude: (path: string) => void;
};

/** The theme, Scan Roots and Excluded Repos (with remove and un-exclude), and the keyboard shortcuts. */
export function SettingsView({ settings, theme, onTheme, onRemoveScanRoot, onUnexclude }: Props) {
  return (
    <Island aria-label="Settings" className="flex w-full max-w-xl flex-col gap-6 self-start p-4 text-sm">
      <PanelHeader as="h1" title="Settings" className="-mb-2" />
      <ThemeSwitch theme={theme} onTheme={onTheme} />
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
          className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-lg bg-muted px-3 py-2"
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
    </Island>
  );
}

const THEMES: { theme: Theme; label: string; Icon: typeof Sun }[] = [
  { theme: "system", label: "System", Icon: Monitor },
  { theme: "light", label: "Light", Icon: Sun },
  { theme: "dark", label: "Dark", Icon: Moon },
];

/** System / Light / Dark, as a segmented switch; a pick shows at once and is saved. */
function ThemeSwitch({ theme, onTheme }: { theme: Theme; onTheme: (theme: Theme) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <h2 className="font-medium text-foreground">Theme</h2>
      <div role="radiogroup" aria-label="Theme" className="flex w-fit gap-0.5 rounded-lg bg-muted p-0.5">
        {THEMES.map(({ theme: value, label, Icon }) => {
          const checked = value === theme;
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={checked}
              onClick={() => onTheme(value)}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-md px-3 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 [&_svg]:size-4",
                checked ? "bg-card font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon />
              {label}
            </button>
          );
        })}
      </div>
    </div>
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
      <ul aria-label={title} className="flex flex-col divide-y divide-border/60 rounded-lg bg-muted">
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
