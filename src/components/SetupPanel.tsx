import { useEffect, useRef, useState } from "react";
import { CircleCheck, CircleX, Info, RefreshCw, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  errorMessage,
  sanitizeRepoName,
  setupChecks,
  setupGithubCheck,
  type ActionRun,
  type Check,
  type CheckLevel,
  type GithubCheck,
  type SetupChecks,
} from "@/lib/api";
import { cn } from "@/lib/utils";

/** How long the repository name must stay unchanged before GitHub is asked about it. */
export const RECHECK_DELAY_MS = 500;

type Props = {
  folder: string;
  /** Called with the commands each round of checks ran, for the log. */
  onLog: (runs: ActionRun[]) => void;
};

/**
 * The Setup checks of a folder, which change nothing: tools, git identity,
 * the folder's repository state, .gitignore and .env, project type, large
 * files, and whether the repository name is free on GitHub.
 */
export function SetupPanel({ folder, onLog }: Props) {
  const [result, setResult] = useState<SetupChecks | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The repository name as edited; GitHub is re-asked once it stops changing. */
  const [name, setName] = useState("");
  /** Whether the user has edited the name, so checking again keeps their name. */
  const edited = useRef(false);
  const [github, setGithub] = useState<GithubCheck | null>(null);
  /** Bumped by Check again. */
  const [round, setRound] = useState(0);
  const log = useRef(onLog);
  log.current = onLog;

  useEffect(() => {
    let live = true;
    setResult(null);
    setError(null);
    setupChecks(folder).then(
      (found) => {
        // Logged even if the user has moved on: these commands did run.
        log.current([...found.runs, ...(found.github?.runs ?? [])]);
        if (!live) return;
        setResult(found);
        setGithub(found.github);
        if (!edited.current) setName(found.name);
      },
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [folder, round]);

  const owner = result?.owner ?? null;
  const asksGithub = !!result?.github;
  const checkedName = github?.name;
  useEffect(() => {
    if (!asksGithub || name === checkedName) return;
    let live = true;
    const timer = setTimeout(() => {
      setupGithubCheck(folder, owner, name).then(
        (checked) => {
          log.current(checked.runs);
          if (live) setGithub(checked);
        },
        (e) =>
          live &&
          setGithub({
            name,
            check: { level: "error", text: `Couldn't check GitHub: ${errorMessage(e)}` },
            url: null,
            runs: [],
          }),
      );
    }, RECHECK_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [folder, owner, asksGithub, name, checkedName]);

  const githubLine: Check | null = !result?.github
    ? null
    : github && github.name === name
      ? github.check
      : { level: "info", text: `Checking GitHub for ${owner ? `${owner}/` : ""}${name}…` };
  const blocked = !!result && [...result.checks, ...(githubLine ? [githubLine] : [])].some((c) => c.level === "error");

  return (
    <section aria-label="Setup" className="flex w-full max-w-2xl flex-col gap-4 self-start text-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-base font-semibold text-foreground">Set Up Folder</h1>
          <p className="truncate font-mono text-xs" title={folder}>
            {folder}
          </p>
          <p className="text-xs">These checks only read: nothing in the folder has been changed.</p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => setRound((r) => r + 1)} disabled={!result && !error}>
          <RefreshCw />
          Check again
        </Button>
      </div>
      {error && (
        <p role="alert" className="rounded-md bg-destructive/10 px-2 py-1.5 text-destructive">
          {error}
        </p>
      )}
      {!result && !error && <p>Checking…</p>}
      {result && (
        <>
          {blocked && (
            <p className="rounded-md bg-destructive/10 px-2 py-1.5 font-medium text-destructive">
              Setup can't run until the blocking problems below are fixed.
            </p>
          )}
          <CheckList label="Setup checks" checks={result.checks} />
          {githubLine && (
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-1 font-medium text-foreground">
                Repository name
                <input
                  value={name}
                  onChange={(e) => {
                    edited.current = true;
                    setName(sanitizeRepoName(e.target.value));
                  }}
                  spellCheck={false}
                  className="rounded-md border border-input bg-background px-2 py-1 font-mono text-sm font-normal"
                />
              </label>
              <CheckList label="GitHub check" checks={[githubLine]} />
            </div>
          )}
        </>
      )}
    </section>
  );
}

const LEVELS: Record<CheckLevel, { Icon: typeof Info; label: string; className: string }> = {
  ok: { Icon: CircleCheck, label: "OK", className: "text-level-ok" },
  info: { Icon: Info, label: "Info", className: "text-muted-foreground" },
  warn: { Icon: TriangleAlert, label: "Warning", className: "text-level-warn" },
  error: { Icon: CircleX, label: "Error", className: "text-destructive" },
};

function CheckList({ label, checks }: { label: string; checks: Check[] }) {
  return (
    <ul aria-label={label} className="flex flex-col divide-y divide-border rounded-md border border-border">
      {checks.map((check, i) => {
        const { Icon, label: levelLabel, className } = LEVELS[check.level];
        return (
          <li key={i} data-level={check.level} className="flex items-start gap-2 px-3 py-1.5">
            <Icon role="img" aria-label={levelLabel} className={cn("mt-0.5 size-4 shrink-0", className)} />
            <span className="min-w-0 flex-1 whitespace-pre-wrap text-foreground">{check.text}</span>
            {check.level === "error" && (
              <span className="shrink-0 rounded bg-destructive/10 px-1.5 text-xs font-semibold text-destructive uppercase">
                Blocking
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
