import { useState } from "react";
import { ArchiveRestore, Archive, History } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { ActionRun, HistoryAction } from "@/lib/api";
import { LOG_COUNT, parseLog, type LogCommit } from "@/lib/history";

type Props = {
  /** Whether the Repo has uncommitted changes; with none there is nothing to stash. */
  dirty: boolean;
  /** Whether the Repo is running an Action; History Actions wait meanwhile. */
  busy: boolean;
  disabled: boolean;
  /** The History Action under the pointer or focus, for the Command Preview; null when none. */
  onPreview: (action: HistoryAction | null) => void;
  /** Runs a History Action; resolves with whether it succeeded and a run per step that ran. */
  onRun: (action: HistoryAction) => Promise<{ ok: boolean; runs: ActionRun[] }>;
};

/**
 * A Repo's History Actions: list its last commits, stash its uncommitted
 * changes, or pop the latest stash. Give it a `key` per Repo, so one Repo's
 * commits are never shown for another. A failure's explanation (a stash pop
 * that conflicted, say) shows here as well as in the Action Log.
 */
export function HistoryPanel({ dirty, busy, disabled, onPreview, onRun }: Props) {
  /** The commits the last Log listed; null until one has run. */
  const [commits, setCommits] = useState<LogCommit[] | null>(null);
  /** Why the last History Action failed, if it did and the reason is known. */
  const [problem, setProblem] = useState<string | null>(null);
  const off = disabled || busy;
  const log: HistoryAction = { kind: "log", count: LOG_COUNT };

  /** Handlers reporting `action` to the Command Preview while under the pointer or focus. */
  const preview = (action: HistoryAction) => ({
    onMouseEnter: () => onPreview(action),
    onMouseLeave: () => onPreview(null),
    onFocus: () => onPreview(action),
    onBlur: () => onPreview(null),
  });

  /** Runs `action`; the clicked button is disabled now, so it won't report leaving. */
  async function start(action: HistoryAction) {
    onPreview(null);
    setProblem(null);
    const { ok, runs } = await onRun(action);
    const failed = runs.find((r) => !r.ok);
    setProblem(failed ? (failed.explanation ?? "It failed: see the log for git's output.") : null);
    if (action.kind === "log" && ok && runs[0]) setCommits(parseLog(runs[0].output));
  }

  return (
    <section aria-label="History" className="flex w-full max-w-xl flex-col gap-2 text-sm text-foreground">
      <div className="flex items-center gap-2">
        <h2 className="mr-auto text-xs font-semibold tracking-wide text-muted-foreground uppercase">History</h2>
        <Button variant="outline" size="sm" disabled={off} onClick={() => start(log)} {...preview(log)}>
          <History />
          Show log
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={off || !dirty}
          title={dirty ? undefined : "No uncommitted changes to stash"}
          onClick={() => start({ kind: "stash" })}
          {...preview({ kind: "stash" })}
        >
          <Archive />
          Stash
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={off}
          onClick={() => start({ kind: "stashPop" })}
          {...preview({ kind: "stashPop" })}
        >
          <ArchiveRestore />
          Stash pop
        </Button>
      </div>
      {problem && (
        <p role="alert" className="rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive">
          {problem}
        </p>
      )}
      {commits &&
        (commits.length === 0 ? (
          <p className="text-xs text-muted-foreground">No commits.</p>
        ) : (
          <ol aria-label="Commits" className="divide-y divide-border/50 rounded-md border bg-card text-xs">
            {commits.map((c) => (
              <li key={c.hash} className="flex items-baseline gap-2 px-2 py-0.5">
                <span className="shrink-0 font-mono text-muted-foreground">{c.hash}</span>
                <span className="min-w-0 flex-1 truncate" title={c.subject}>
                  {c.subject}
                </span>
                <span className="shrink-0 text-muted-foreground">{c.author}</span>
                <span className="w-24 shrink-0 text-right text-muted-foreground">{c.date}</span>
              </li>
            ))}
          </ol>
        ))}
    </section>
  );
}
