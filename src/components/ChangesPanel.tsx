import { GitCommitHorizontal, Minus, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Island, PanelHeader } from "@/components/ui/island";
import { mergeName, type Change, type ChangedFile, type FileAction, type UnfinishedMerge } from "@/lib/api";
import { shortcutProps, withShortcut } from "@/lib/shortcuts";
import { pathsOf } from "@/lib/useChanges";
import { cn } from "@/lib/utils";

const LABELS: Record<Change, { letter: string; label: string; className: string }> = {
  modified: { letter: "M", label: "modified", className: "text-change-modified" },
  added: { letter: "A", label: "added", className: "text-change-added" },
  deleted: { letter: "D", label: "deleted", className: "text-change-deleted" },
  renamed: { letter: "R", label: "renamed", className: "text-change-renamed" },
  copied: { letter: "C", label: "copied", className: "text-change-renamed" },
  untracked: { letter: "?", label: "untracked", className: "text-muted-foreground" },
  conflicted: { letter: "!", label: "conflicted", className: "text-status-conflict" },
};

export function ChangeBadge({ change }: { change: Change }) {
  const { letter, label, className } = LABELS[change];
  return (
    <span title={label} className={cn("w-3 shrink-0 text-center font-mono text-xs font-semibold", className)}>
      {letter}
      <span className="sr-only"> {label}</span>
    </span>
  );
}

type Props = {
  /** The changed files; null while the first read is in flight. */
  files: ChangedFile[] | null;
  /** The Repo's Unfinished Merge, which the Commit dialog finishes even with no files left to change. */
  unfinished: UnfinishedMerge | null;
  error: string | null;
  /** Whether file Actions are unavailable (the Repo is busy, Missing, or Actions haven't loaded). */
  disabled: boolean;
  /** Whether a file Action (stage, unstage, commit) started here is running. */
  running?: boolean;
  onPreview: (action: FileAction | null) => void;
  onRun: (action: FileAction) => void;
  onCommit: () => void;
};

/** A Repo's changed files, each with Stage and/or Unstage, and the button that opens the Commit dialog. */
export function ChangesPanel({ files, unfinished, error, disabled, running = false, onPreview, onRun, onCommit }: Props) {
  if (error) {
    return (
      <Island aria-label="Changes" className="flex w-full flex-col gap-2">
        <PanelHeader title="Changes" />
        <p className="text-sm text-status-error">Couldn't list changed files: {error}</p>
      </Island>
    );
  }
  if (!files) return null;

  const fileButton = (file: ChangedFile, kind: "stage" | "unstage") => {
    // A staged rename's old path is gone from the index and the folder, so
    // staging further edits names only the new one; unstaging needs both.
    const action: FileAction = { kind, paths: kind === "stage" ? [file.path] : pathsOf([file]) };
    const label = kind === "stage" ? "Stage" : "Unstage";
    return (
      <Button
        variant="ghost"
        size="sm"
        className="h-6 px-1.5 text-xs"
        aria-label={`${label} ${file.path}`}
        disabled={disabled}
        onClick={() => {
          onPreview(null);
          onRun(action);
        }}
        onMouseEnter={() => onPreview(action)}
        onMouseLeave={() => onPreview(null)}
        onFocus={() => onPreview(action)}
        onBlur={() => onPreview(null)}
      >
        {kind === "stage" ? <Plus /> : <Minus />}
        {label}
      </Button>
    );
  };

  return (
    <Island aria-label="Changes" running={running} className="flex w-full flex-col gap-2">
      <PanelHeader title={<>Changes{files.length > 0 && ` (${files.length})`}</>}>
        <Button
          size="sm"
          disabled={disabled || (files.length === 0 && !unfinished)}
          onClick={onCommit}
          title={withShortcut("Commit", "commit")}
          {...shortcutProps("commit")}
        >
          <GitCommitHorizontal />
          Commit…
        </Button>
      </PanelHeader>
      {unfinished && <p className="text-sm text-foreground">A {mergeName(unfinished.kind)} is in progress.</p>}
      {files.length === 0 ? (
        <p className="text-sm">No uncommitted changes.</p>
      ) : (
        <ul aria-label="Changed files" className="-mx-1 divide-y divide-border/60 text-sm">
          {files.map((file) => (
            <li key={file.path} className="flex items-center gap-2 px-1 py-0.5">
              <ChangeBadge change={file.change} />
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground" title={file.path}>
                {file.origPath && <span className="text-muted-foreground">{file.origPath} → </span>}
                {file.path}
              </span>
              {file.staged && <span className="text-xs text-change-added">staged</span>}
              {file.unstaged && fileButton(file, "stage")}
              {file.staged && fileButton(file, "unstage")}
            </li>
          ))}
        </ul>
      )}
    </Island>
  );
}
