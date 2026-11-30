import { useState } from "react";
import { GitBranchPlus, GitPullRequestArrow, Undo2 } from "lucide-react";

import { RunningIcon, Spinner } from "@/components/ui/busy";
import { Button } from "@/components/ui/button";
import { Island, PanelHeader } from "@/components/ui/island";
import { prLink, type ActionRun, type PrAction } from "@/lib/api";
import type { Running } from "@/lib/useActions";

/** Stands in for the link when gh opened the PR but printed none. */
const NO_LINK = "";

/** The PR being written before it is opened: both editable, nothing added to either. */
export type PrDraft = { title: string; body: string };

type Props = {
  /** The Repo's Main Branch; null if it has none or while unknown. */
  mainBranch: string | null;
  /** The latest Commit Message's subject, the PR title's default. */
  latestCommit: string | null;
  /** Why the Main Branch couldn't be read, if it couldn't. */
  error: string | null;
  /** Whether the Main Branch has been read (and found missing, if null). */
  known: boolean;
  /** The checked-out branch; null for a detached HEAD or while unknown. */
  head: string | null;
  /** Whether the Repo has uncommitted changes, so a branch switch asks first. */
  dirty: boolean;
  /** The Action the Repo is running, if any; PR flow Actions wait meanwhile. */
  running: Running["kind"] | undefined;
  disabled: boolean;
  /** The PR being written, if the PR form is open. */
  draft: PrDraft | null;
  onDraft: (draft: PrDraft | null) => void;
  /** The PR flow Action under the pointer or focus, for the Command Preview; null when none. */
  onPreview: (action: PrAction | null) => void;
  /** Runs a PR flow Action; resolves with whether it succeeded and a run per step that ran. */
  onRun: (action: PrAction) => Promise<{ ok: boolean; runs: ActionRun[] }>;
};

/**
 * A Repo's PR flow: start a Task Branch off the freshly pulled Main Branch,
 * push it and open a PR with gh (title and body editable first, nothing
 * added to them), and go back to the Main Branch and pull. Give it a `key`
 * per Repo, so one Repo's PR link is never shown for another.
 */
export function PrPanel(props: Props) {
  const { mainBranch, latestCommit, error, known, head, dirty, running, disabled, draft, onDraft, onPreview, onRun } = props;
  /** A branch-switching Action held until the user says to take the uncommitted changes along. */
  const [asking, setAsking] = useState<PrAction | null>(null);
  const [issue, setIssue] = useState("");
  const [name, setName] = useState("");
  /** The link to the PR this panel last opened. */
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const busy = !!running;
  const off = disabled || busy || !mainBranch;
  const issueNumber = issue.trim() === "" ? null : Number(issue);
  const issueOk = issueNumber === null || (Number.isInteger(issueNumber) && issueNumber >= 1);
  const start: PrAction | null =
    name.trim() && issueOk ? { kind: "startTaskBranch", issue: issueNumber, name: name.trim() } : null;
  /** A PR is opened from a Task Branch, never the Main Branch or a detached HEAD. */
  const onTask = head !== null && mainBranch !== null && head !== mainBranch;
  const open: PrAction | null = draft && draft.title.trim() ? { kind: "openPr", ...draft } : null;

  /** Handlers reporting `action` to the Command Preview while under the pointer or focus. */
  const preview = (action: PrAction | null) => ({
    onMouseEnter: () => onPreview(action),
    onMouseLeave: () => onPreview(null),
    onFocus: () => onPreview(action),
    onBlur: () => onPreview(null),
  });

  /** Runs `action`; the clicked button is disabled or gone now, so it won't report leaving. */
  async function run(action: PrAction) {
    onPreview(null);
    setLink(null);
    setCopied(false);
    return onRun(action);
  }

  /**
   * Runs a branch-switching Action (Start Task Branch, Back to main), or with
   * uncommitted changes first asks: git would take them along to the Main
   * Branch, or refuse if they clash.
   */
  async function switching(action: PrAction, confirmed = false) {
    if (dirty && !confirmed) {
      onPreview(null);
      setAsking(action);
      return;
    }
    setAsking(null);
    if ((await run(action)).ok && action.kind === "startTaskBranch") {
      setIssue("");
      setName("");
    }
  }

  function onStart(e: React.FormEvent) {
    e.preventDefault();
    if (start && !off) switching(start);
  }

  async function onOpen(e: React.FormEvent) {
    e.preventDefault();
    if (!open || off) return;
    // On success the parent closes the form, if this Repo is still the one shown.
    const { ok, runs } = await run(open);
    if (ok) setLink(prLink(runs[runs.length - 1]?.output ?? "") ?? NO_LINK);
  }

  function copyLink(e: React.MouseEvent) {
    // The window has no browser to follow the link in, so a click copies it instead.
    e.preventDefault();
    if (!link) return;
    navigator.clipboard?.writeText(link).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  }

  const field =
    "h-8 min-w-0 rounded-md border bg-background px-2 font-mono text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

  return (
    <Island
      aria-label="Pull Requests"
      running={running === "startTaskBranch" || running === "openPr" || running === "backToMain"}
      className="flex w-full flex-col gap-2 text-sm text-foreground">
      <PanelHeader title="Pull requests">
        {mainBranch && (
          <span className="text-xs text-muted-foreground">
            Main Branch <strong className="font-mono text-foreground">{mainBranch}</strong>
          </span>
        )}
      </PanelHeader>
      {error && <p className="text-xs text-status-error">Couldn't read the Main Branch: {error}</p>}
      {known && !error && !mainBranch && (
        <p className="text-xs text-muted-foreground">
          This Repo has no Main Branch: its remote names no default, and there is no main or master branch.
        </p>
      )}
      <form className="flex items-center gap-2" onSubmit={onStart}>
        <input
          type="number"
          min={1}
          aria-label="Issue number"
          placeholder="Issue #"
          value={issue}
          disabled={disabled}
          onChange={(e) => setIssue(e.target.value)}
          className={`${field} w-20`}
        />
        <input
          aria-label="Short name"
          placeholder="Short name"
          value={name}
          disabled={disabled}
          onChange={(e) => setName(e.target.value)}
          className={`${field} flex-1`}
        />
        <Button type="submit" variant="outline" size="sm" disabled={off || !start} {...preview(start)}>
          <RunningIcon running={running === "startTaskBranch"}>
            <GitBranchPlus />
          </RunningIcon>
          Start Task Branch
        </Button>
      </form>
      <div className="flex items-center justify-end gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={off || !onTask || draft !== null}
          title={onTask ? undefined : "Open a PR from a Task Branch"}
          onClick={() => onDraft({ title: latestCommit ?? "", body: "" })}
        >
          <GitPullRequestArrow />
          Open PR…
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={off}
          onClick={() => switching({ kind: "backToMain" })}
          {...preview({ kind: "backToMain" })}
        >
          <RunningIcon running={running === "backToMain"}>
            <Undo2 />
          </RunningIcon>
          Back to {mainBranch ?? "main"} and pull
        </Button>
      </div>
      {asking && (
        <div
          role="alertdialog"
          aria-label="Uncommitted changes"
          className="flex flex-wrap items-center gap-2 rounded-lg bg-muted px-3 py-2"
        >
          <span className="mr-auto text-xs">
            There are uncommitted changes. Switching to <strong className="font-mono">{mainBranch}</strong> takes them
            along{asking.kind === "startTaskBranch" && " to the new Task Branch"}, or stops if they clash. To keep them
            here instead, commit or stash them first.
          </span>
          <Button size="sm" autoFocus disabled={busy} onClick={() => switching(asking, true)} {...preview(asking)}>
            {running === asking.kind && <Spinner />}
            Take them along
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setAsking(null)}>
            Cancel
          </Button>
        </div>
      )}
      {draft && (
        <form
          aria-label="Open PR"
          className="flex flex-col gap-2 rounded-lg bg-muted px-3 py-2"
          onSubmit={onOpen}
        >
          <p className="text-xs text-muted-foreground">
            Pushes <strong className="font-mono text-foreground">{head}</strong> and opens a PR into{" "}
            <strong className="font-mono text-foreground">{mainBranch}</strong>.
          </p>
          <input
            aria-label="PR title"
            placeholder="Title"
            autoFocus
            value={draft.title}
            onChange={(e) => onDraft({ ...draft, title: e.target.value })}
            className={field}
          />
          <textarea
            aria-label="PR body"
            placeholder="Body (optional)"
            rows={3}
            value={draft.body}
            onChange={(e) => onDraft({ ...draft, body: e.target.value })}
            className="resize-y rounded-md border bg-background px-2 py-1.5 font-mono text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => onDraft(null)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={off || !open} {...preview(open)}>
              <RunningIcon running={running === "openPr"}>
                <GitPullRequestArrow />
              </RunningIcon>
              Push &amp; Open PR
            </Button>
          </div>
        </form>
      )}
      {link === NO_LINK && (
        <p className="text-xs">The PR was opened, but gh printed no link: see the log for its output.</p>
      )}
      {link && (
        <p className="text-xs">
          Opened{" "}
          <a href={link} onClick={copyLink} title="Click to copy" className="font-mono text-primary underline">
            {link}
          </a>
          {copied && <span className="text-muted-foreground"> (copied)</span>}
        </p>
      )}
    </Island>
  );
}
