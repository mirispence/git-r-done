import { useEffect, useId, useState } from "react";
import { ArrowUpFromLine, GitCommitHorizontal, GitPullRequestArrow, OctagonX, SkipForward } from "lucide-react";

import { ChangeBadge } from "@/components/ChangesPanel";
import { ProgressBar, RunningIcon, Spinner } from "@/components/ui/busy";
import { Button } from "@/components/ui/button";
import { mergeName, type ChangedFile, type FileAction, type UnfinishedMerge } from "@/lib/api";
import { pathsOf, renamedFrom } from "@/lib/useChanges";

type Props = {
  repoName: string;
  files: ChangedFile[];
  /** The Repo's Unfinished Merge, if any: the dialog then finishes it, with every file. */
  unfinished: UnfinishedMerge | null;
  /** Whether the Repo is running an Action; Commit waits meanwhile. */
  busy: boolean;
  /** The commit as it stands (null while it can't run), for the Command Preview. */
  onDraft: (commit: FileAction | null) => void;
  /** Whether Commit & Push is under the pointer or focus, so the preview adds the push. */
  onPreviewPush: (push: boolean) => void;
  /** An Action under the pointer or focus other than the commit (Abort, Skip), for the Command Preview. */
  onPreview: (action: FileAction | null) => void;
  /** Whether a PR can follow the commit: the Repo is on a Task Branch. */
  canOpenPr: boolean;
  /** Commits; `then` says what follows once the commit is in: a push, or the PR form. */
  onSubmit: (commit: FileAction, then: AfterCommit) => void;
  /** Abandons the Unfinished Merge, once the user has confirmed. */
  onAbort: (abort: FileAction) => void;
  /** Skips the commit under way in a cherry-pick or revert, once the user has confirmed. */
  onSkip: (skip: FileAction) => void;
  onCancel: () => void;
};

/** What follows a commit: nothing, a push (asked first), or the PR form (where the push and PR are run). */
export type AfterCommit = "none" | "push" | "pr";

/** Whether a file starts ticked: all do but conflicted ones, which may still hold conflict markers. */
const tickedAtFirst = (file: ChangedFile) => file.change !== "conflicted";

/**
 * Commits some of a Repo's changed files: all but conflicted ones ticked to
 * start with, untick one to leave it out. During an Unfinished Merge it
 * finishes that instead: git commits every file then, so none can be left
 * out, and conflicted ones must be resolved first. A cherry-pick or revert can
 * instead skip the commit under way, which it must when nothing is left to
 * commit. Commit & Push asks before
 * pushing once the commit is in; Commit, Push & Open PR opens the PR form
 * once the commit is in, where the push and PR run.
 */
export function CommitDialog(props: Props) {
  const {
    repoName,
    files,
    unfinished,
    busy,
    canOpenPr,
    onDraft,
    onPreviewPush,
    onPreview,
    onSubmit,
    onAbort,
    onSkip,
    onCancel,
  } = props;
  /** Files whose tick the user flipped. Kept by path, so a file that turns up later starts like the rest. */
  const [flipped, setFlipped] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState(unfinished?.message ?? "");
  /** Which way out of the Unfinished Merge awaits the user's yes. */
  const [confirming, setConfirming] = useState<"abort" | "skip" | null>(null);
  /** The commit button last clicked, which shows a spinner while the Repo is busy. */
  const [clicked, setClicked] = useState<"none" | "push" | "pr" | null>(null);
  const submit = (then: "none" | "push" | "pr") => {
    if (!commit) return;
    setClicked(then);
    onSubmit(commit, then);
  };
  const messageId = useId();

  const isTicked = (file: ChangedFile) => unfinished !== null || tickedAtFirst(file) !== flipped.has(file.path);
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
  /** A file still conflicted during an Unfinished Merge, which blocks finishing it. */
  const conflicted = unfinished ? files.find((f) => f.change === "conflicted") : undefined;
  /**
   * A cherry-pick or revert whose conflicts were resolved by keeping the
   * branch as it was: git won't commit nothing, so it can only be skipped.
   * (A merge commit records the merge even with no changes.)
   */
  const nothingToCommit = !!unfinished && unfinished.kind !== "merge" && files.length === 0;
  const hasMessage = message.trim() !== "";

  let commit: FileAction | null = null;
  if (unfinished) {
    // A staged rename's old path is gone from the index and the folder, so only new paths are staged.
    const stage = files.filter((f) => f.unstaged).map((f) => f.path);
    if (hasMessage && !conflicted && !nothingToCommit) {
      commit = { kind: "finish", merge: unfinished.kind, stage, message, queued: unfinished.queued };
    }
  } else if (ticked.length > 0 && hasMessage && !clash) {
    const untracked = ticked.filter((f) => f.change === "untracked").map((f) => f.path);
    commit = { kind: "commit", paths: pathsOf(ticked), untracked, message };
  }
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

  const pushPreview = previewWhilePointed(onPreviewPush, true, false);
  const name = unfinished && mergeName(unfinished.kind);
  const abort: FileAction | null = unfinished && { kind: "abort", merge: unfinished.kind };
  const abortPreview = previewWhilePointed(onPreview, abort, null);
  const skip: FileAction | null =
    unfinished && unfinished.kind !== "merge" ? { kind: "skip", merge: unfinished.kind } : null;
  const skipPreview = previewWhilePointed(onPreview, skip, null);
  /** Opens or closes a confirmation. The button clicked goes away now, so it won't report leaving. */
  const confirm = (which: "abort" | "skip" | null) => {
    onPreview(null);
    setConfirming(which);
  };

  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center bg-canvas/70 p-6 backdrop-blur-xs">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Commit"
        className="relative flex max-h-full w-full max-w-xl flex-col gap-3 rounded-island bg-card p-4 text-sm text-foreground shadow-lg ring-1 ring-border"
      >
        {busy && <ProgressBar />}
        <h2 className="font-semibold">Commit to {repoName}</h2>
        {unfinished && (
          <p className="rounded-lg bg-muted px-2 py-1.5 text-xs">
            A {name} is in progress. Committing finishes it, so every changed file is included
            {unfinished.queued && `, then carries on with the commits queued after it`}.
          </p>
        )}
        <ul className="min-h-0 flex-1 overflow-y-auto rounded-lg bg-muted/60 py-1">
          {files.map((file) => (
            <li key={file.path}>
              <label className="mx-1 flex items-center gap-2 rounded-md px-2 py-0.5 hover:bg-accent">
                <input
                  type="checkbox"
                  aria-label={file.path}
                  checked={isTicked(file)}
                  disabled={!!unfinished}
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
          <p className="text-xs text-status-error">
            {clash.path} was renamed from {clash.origPath}, and the new {clash.origPath} is left out. Committing the
            rename would take it too: tick both, or neither.
          </p>
        )}
        {nothingToCommit && (
          <p className="text-xs text-status-error">
            Nothing is left to commit: the conflicts were resolved by keeping the branch as it was. Skip this commit to
            {unfinished?.queued ? " carry on with the commits queued after it" : ` end the ${name}`}.
          </p>
        )}
        {conflicted && (
          <p className="text-xs text-status-error">
            {conflicted.path} is still conflicted. Resolve the conflict and stage the file before finishing the{" "}
            {name}.
          </p>
        )}
        <label htmlFor={messageId} className="font-medium text-foreground">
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
        {confirming === "abort" && abort ? (
          <div role="alertdialog" aria-label="Confirm Abort" className="flex items-center justify-end gap-2">
            <span className="mr-auto text-xs">
              Abort the {name}? Its changes, and any conflicts you resolved, are thrown away
              {unfinished?.queued && `, along with every queued commit`}.
            </span>
            <Button variant="ghost" onClick={() => confirm(null)}>
              No
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => onAbort(abort)} {...abortPreview}>
              {busy && <Spinner />}
              Yes, abort
            </Button>
          </div>
        ) : confirming === "skip" && skip ? (
          <div role="alertdialog" aria-label="Confirm Skip" className="flex items-center justify-end gap-2">
            <span className="mr-auto text-xs">
              Skip this commit? It won't be applied, and any of its changes you kept are thrown away
              {unfinished?.queued ? "; the commits queued after it carry on" : `; that ends the ${name}`}.
            </span>
            <Button variant="ghost" onClick={() => confirm(null)}>
              No
            </Button>
            <Button disabled={busy} onClick={() => onSkip(skip)} {...skipPreview}>
              {busy && <Spinner />}
              Yes, skip
            </Button>
          </div>
        ) : (
          <div className="flex justify-end gap-2">
            {abort && (
              <Button
                variant="ghost"
                className="mr-auto text-destructive"
                disabled={busy}
                onClick={() => confirm("abort")}
                {...abortPreview}
              >
                <OctagonX />
                Abort {name}…
              </Button>
            )}
            {skip && (
              <Button
                variant={nothingToCommit ? "default" : "ghost"}
                disabled={busy}
                onClick={() => confirm("skip")}
                {...skipPreview}
              >
                <SkipForward />
                Skip this commit…
              </Button>
            )}
            <Button variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            <Button variant="outline" disabled={!commit || busy} onClick={() => submit("none")}>
              <RunningIcon running={busy && clicked === "none"}>
                <GitCommitHorizontal />
              </RunningIcon>
              Commit
            </Button>
            <Button
              variant={canOpenPr ? "outline" : "default"}
              disabled={!commit || busy}
              onClick={() => submit("push")}
              {...pushPreview}
            >
              <RunningIcon running={busy && clicked === "push"}>
                <ArrowUpFromLine />
              </RunningIcon>
              Commit &amp; Push
            </Button>
            {canOpenPr && (
              <Button disabled={!commit || busy} onClick={() => submit("pr")}>
                <RunningIcon running={busy && clicked === "pr"}>
                  <GitPullRequestArrow />
                </RunningIcon>
                Commit, Push &amp; Open PR…
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** Handlers reporting `on` while a button is under the pointer or focus, and `off` once it isn't. */
function previewWhilePointed<T>(report: (value: T) => void, on: T, off: T) {
  return {
    onMouseEnter: () => report(on),
    onMouseLeave: () => report(off),
    onFocus: () => report(on),
    onBlur: () => report(off),
  };
}
