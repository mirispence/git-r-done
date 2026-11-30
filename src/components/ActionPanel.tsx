import { useEffect } from "react";
import { ArrowDownToLine, ArrowUpFromLine, CloudDownload } from "lucide-react";

import { RunningIcon } from "@/components/ui/busy";
import { Button } from "@/components/ui/button";
import type { Action } from "@/lib/api";
import { shortcutProps, withShortcut } from "@/lib/shortcuts";
import { isEditable } from "@/lib/utils";

const ACTIONS: { action: Action; label: string; running: string; icon: React.ReactNode }[] = [
  { action: "fetch", label: "Fetch", running: "Fetching…", icon: <CloudDownload /> },
  { action: "pull", label: "Pull", running: "Pulling…", icon: <ArrowDownToLine /> },
  { action: "push", label: "Push", running: "Pushing…", icon: <ArrowUpFromLine /> },
];

type Props = {
  repoName: string;
  /** The Action this Repo is running, if any; its buttons are disabled meanwhile. */
  running: string | undefined;
  disabled: boolean;
  /** Whether the Push y/n confirmation is showing. */
  confirmingPush: boolean;
  onConfirmingPush: (asking: boolean) => void;
  commandFor: (action: Action) => string;
  /** The Action under the pointer or focus, for the Command Preview; null when none. */
  onPreview: (action: Action | null) => void;
  onRun: (action: Action) => void;
};

/** A Repo's Action buttons. Push asks y/n first. */
export function ActionPanel(props: Props) {
  const { repoName, running, disabled, confirmingPush, onConfirmingPush, commandFor, onPreview, onRun } = props;

  /** Answers the Push confirmation; a yes is held until any running Action ends. */
  function answer(yes: boolean) {
    if (yes && running) return;
    onConfirmingPush(false);
    if (yes) onRun("push");
  }

  useEffect(() => {
    if (!confirmingPush) return;
    const onKey = (e: KeyboardEvent) => {
      // Text typed into a field (the Repo filter, say) is never an answer, so it can't authorise a push.
      if (isEditable(e.target)) return;
      const key = e.key.toLowerCase();
      if (key !== "y" && key !== "n" && key !== "escape") return;
      e.preventDefault();
      answer(key === "y");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="flex flex-col items-center gap-3">
      <div role="group" aria-label="Actions" className="flex gap-2">
        {ACTIONS.map(({ action, label, running: busyLabel, icon }) => (
          <Button
            key={action}
            variant="outline"
            disabled={disabled || !!running || confirmingPush}
            onClick={() => (action === "push" ? onConfirmingPush(true) : onRun(action))}
            onMouseEnter={() => onPreview(action)}
            onMouseLeave={() => onPreview(null)}
            onFocus={() => onPreview(action)}
            onBlur={() => onPreview(null)}
            title={withShortcut(label, action)}
            {...shortcutProps(action)}
          >
            <RunningIcon running={running === action}>{icon}</RunningIcon>
            {running === action ? busyLabel : label}
          </Button>
        ))}
      </div>
      {confirmingPush && (
        <div
          role="alertdialog"
          aria-label="Confirm Push"
          className="flex items-center gap-2 rounded-md border bg-card px-3 py-2 text-sm text-foreground"
        >
          <span>
            Push <strong>{repoName}</strong>? Runs <code className="font-mono text-xs">{commandFor("push")}</code>
          </span>
          <Button size="sm" autoFocus disabled={!!running} onClick={() => answer(true)}>
            Yes (y)
          </Button>
          <Button size="sm" variant="outline" onClick={() => answer(false)}>
            No (n)
          </Button>
        </div>
      )}
    </div>
  );
}
