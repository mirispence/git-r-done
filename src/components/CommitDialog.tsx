import { useEffect, useId, useState } from "react";
import { ArrowUpFromLine, GitCommitHorizontal } from "lucide-react";

import { ChangeBadge } from "@/components/ChangesPanel";
import { Button } from "@/components/ui/button";
import type { ChangedFile, FileAction } from "@/lib/api";
import { pathsOf, renamedFrom } from "@/lib/useChanges";

type Props = {
  repoName: string;
  files: ChangedFile[];
  /** Whether the Repo is running an Action; Commit waits meanwhile. */
  busy: boolean;
  /** The commit as it stands (null while it can't run), for the Command Preview. */
  onDraft: (commit: FileAction | null) => void;
  /** Whether Commit & Push is under the pointer or focus, so the preview adds the push. */
  onPreviewPush: (push: boolean) => void;
  onSubmit: (commit: FileAction, push: boolean) => void;
  onCancel: () => void;
};

/** Whether a file starts ticked: all do but conflicted ones, which may still hold conflict markers. */
const tickedAtFirst = (file: ChangedFile) => file.change !== "conflicted";

/**
 * Commits some of a Repo's changed files: all but conflicted ones ticked to
 * start with, untick one to leave it out. Commit & Push asks before pushing
 * once the commit is in.
 */
export function CommitDialog({ repoName, files, busy, onDraft, onPreviewPush, onSubmit, onCancel }: Props) {
  /** Files whose tick the user flipped. Kept by path, so a file that turns up later starts like the rest. */
  const [flipped, setFlipped] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState("");
  const messageId = useId();

  const isTicked = (file: ChangedFile) => tickedAtFirst(file) !== flipped.has(file.path);
  const ticked = files.filter(isTicked);
  /**
   * A ticked rename whose old path now holds a new, unticked file. Committing
   * the rename names the old path, and git would take the new file with it.
   */
  const clash = ticked.find((f) => {
    const from = renamedFrom(f);
    const reused = from ? files.find((other) => other.path === from) : undefined;
    return reused && !isTicked(reused);
  });
  const ready = ticked.length > 0 && message.trim() !== "" && !clash;
  const untracked = ticked.filter((f) => f.change === "untracked").map((f) => f.path);
  const commit: FileAction | null = ready ? { kind: "commit", paths: pathsOf(ticked), untracked, message } : null;
  const draftKey = commit && JSON.stringify(commit);

  useEffect(() => {
    onDraft(draftKey ? (JSON.parse(draftKey) as FileAction) : null);
  }, [draftKey, onDraft]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  function toggle(path: string) {
    setFlipped((out) => {
      const next = new Set(out);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  }

  const pushPreview = {
    onMouseEnter: () => onPreviewPush(true),
    onMouseLeave: () => onPreviewPush(false),
    onFocus: () => onPreviewPush(true),
    onBlur: () => onPreviewPush(false),
  };

  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/70 p-6 backdrop-blur-xs">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Commit"
        className="flex max-h-full w-full max-w-xl flex-col gap-3 rounded-lg border bg-card p-4 text-sm text-foreground shadow-lg"
      >
        <h2 className="font-medium">
          Commit to <strong>{repoName}</strong>
        </h2>
        <ul className="min-h-0 flex-1 overflow-y-auto rounded-md border">
          {files.map((file) => (
            <li key={file.path}>
              <label className="flex items-center gap-2 px-2 py-0.5 hover:bg-accent">
                <input
                  type="checkbox"
                  aria-label={file.path}
                  checked={isTicked(file)}
                  onChange={() => toggle(file.path)}
                />
                <ChangeBadge change={file.change} />
                <span className="truncate font-mono text-xs" title={file.path}>
                  {file.path}
                </span>
              </label>
            </li>
          ))}
        </ul>
        {clash && (
          <p className="text-xs text-destructive">
            {clash.path} was renamed from {clash.origPath}, and the new {clash.origPath} is left out. Committing the
            rename would take it too: tick both, or neither.
          </p>
        )}
        <label htmlFor={messageId} className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          Commit Message
        </label>
        <textarea
          id={messageId}
          autoFocus
          rows={3}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          className="resize-y rounded-md border bg-background px-2 py-1.5 font-mono text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="outline" disabled={!commit || busy} onClick={() => commit && onSubmit(commit, false)}>
            <GitCommitHorizontal />
            Commit
          </Button>
          <Button disabled={!commit || busy} onClick={() => commit && onSubmit(commit, true)} {...pushPreview}>
            <ArrowUpFromLine />
            Commit &amp; Push
          </Button>
        </div>
      </div>
    </div>
  );
}
