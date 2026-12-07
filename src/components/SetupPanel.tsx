import { useEffect, useRef, useState } from "react";
import { CircleCheck, CircleX, Info, ListChecks, Play, RefreshCw, TriangleAlert } from "lucide-react";

import { Spinner } from "@/components/ui/busy";
import { Button } from "@/components/ui/button";
import { Island } from "@/components/ui/island";
import {
  asksCommit,
  errorMessage,
  sanitizeRepoName,
  setupChecks,
  setupGithubCheck,
  setupPlan,
  type ActionRun,
  type Check,
  type CheckLevel,
  type FolderFacts,
  type GithubCheck,
  type PlannedStep,
  type SetupAnswers,
  type SetupChecks,
  type SetupDone,
} from "@/lib/api";
import { ownerChoices, useGithubOwners } from "@/lib/useGithubOwners";
import { cn } from "@/lib/utils";

/** How long the repository name must stay unchanged before GitHub is asked about it. */
export const RECHECK_DELAY_MS = 500;

type Props = {
  folder: string;
  /** Called with the commands each round of checks ran, for the log. */
  onLog: (runs: ActionRun[]) => void;
  /** Shows the plan's commands in the Command Preview while it is confirmed and run; null clears it. */
  onPreview: (lines: string[] | null) => void;
  /** Runs the plan; resolves with what it did, or null if nothing ran. */
  onRun: (facts: FolderFacts, answers: SetupAnswers) => Promise<SetupDone | null>;
};

/** Where Setup is: answering its questions, confirming the plan, running it, or done. */
type Stage =
  | { kind: "questions" }
  | { kind: "confirm"; plan: PlannedStep[]; facts: FolderFacts; answers: SetupAnswers }
  | { kind: "running"; plan: PlannedStep[] }
  | { kind: "done"; plan: PlannedStep[]; done: SetupDone };

/**
 * Setup of a folder. First its checks, which change nothing: tools, git
 * identity, the folder's repository state, .gitignore and .env, project
 * type, large files, and whether the repository name is free on GitHub.
 * Then every question, the numbered plan to confirm, and the run, which
 * stops at the first failure with nothing undone.
 */
export function SetupPanel({ folder, onLog, onPreview, onRun }: Props) {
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
  const preview = useRef(onPreview);
  preview.current = onPreview;
  const [stage, setStage] = useState<Stage>({ kind: "questions" });
  const [planError, setPlanError] = useState<string | null>(null);
  const [appendEnv, setAppendEnv] = useState(true);
  const [commitPending, setCommitPending] = useState(true);
  /** The Commit Message as edited; null until edited, for the suggested one. */
  const [message, setMessage] = useState<string | null>(null);
  const [isPrivate, setIsPrivate] = useState(true);
  /** The owner to create the GitHub repository under; the checks suggest one, from Settings or the signed-in account. */
  const [owner, setOwner] = useState<string | null>(null);
  /** Whether the user has chosen the owner or visibility, so checking again keeps their choice. */
  const ownerEdited = useRef(false);
  const privacyEdited = useRef(false);
  const owners = useGithubOwners();
  /** The existing GitHub repository the user chose to link; it counts only while the name still points at it. */
  const [linkUrl, setLinkUrl] = useState<string | null>(null);
  const [push, setPush] = useState(true);
  const nameInput = useRef<HTMLInputElement>(null);

  /** Shows the plan's commands in the Command Preview, or clears it. */
  function showPlan(plan: PlannedStep[] | null) {
    preview.current(plan && plan.flatMap((step) => step.commands));
  }

  useEffect(() => () => preview.current(null), []);

  useEffect(() => {
    let live = true;
    setResult(null);
    setError(null);
    setStage({ kind: "questions" });
    setPlanError(null);
    preview.current(null);
    setupChecks(folder).then(
      (found) => {
        // Logged even if the user has moved on: these commands did run.
        log.current([...found.runs, ...(found.github?.runs ?? [])]);
        if (!live) return;
        setResult(found);
        setGithub(found.github);
        if (!edited.current) setName(found.name);
        if (!ownerEdited.current) setOwner(found.owner);
        if (!privacyEdited.current) setIsPrivate(found.private);
      },
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [folder, round]);

  const asksGithub = !!result?.github;
  const checkedName = github?.name;
  const checkedOwner = github?.owner;
  /** Whether GitHub's last answer is for the owner and name as they are now. */
  const answered = !!github && github.name === name && github.owner === owner;
  useEffect(() => {
    if (!asksGithub || (name === checkedName && owner === checkedOwner)) return;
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
            owner,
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
  }, [folder, owner, asksGithub, name, checkedName, checkedOwner]);

  const githubLine: Check | null = !result?.github
    ? null
    : answered
      ? github.check
      : { level: "info", text: `Checking GitHub for ${owner ? `${owner}/` : ""}${name}…` };
  const blocked = !!result && [...result.checks, ...(githubLine ? [githubLine] : [])].some((c) => c.level === "error");

  const facts = result?.facts ?? null;
  /** The existing GitHub repository with the typed name, once GitHub has answered for that name. */
  const existing = !facts?.origin && answered ? github.url : null;
  const linking = !!existing && linkUrl === existing;
  const asksEnv = !!facts && facts.hasGitignore && !facts.envIgnored;
  const envAnswer = asksEnv && appendEnv;
  const asksMessage = !!facts && asksCommit(facts, envAnswer);
  const commits = asksMessage && (!facts?.hasCommits || commitPending);
  const commitMessage = message ?? (facts?.hasCommits ? "Commit pending changes" : "Initial commit");
  const asksPush = !!facts?.origin || linking;
  /** The branch a push would push; null on a detached HEAD. */
  const pushBranch = facts && (facts.branch ?? (facts.isRepo ? null : "main"));
  const answers: SetupAnswers = {
    owner,
    name,
    private: isPrivate,
    appendEnv: envAnswer,
    commitMessage: commits ? commitMessage : null,
    link: linking ? existing : null,
    push: asksPush && push && !!pushBranch,
  };
  /** Why the plan can't be reviewed yet; null when it can. */
  const notReady =
    githubLine && !answered
      ? "Waiting for GitHub to answer for the repository name…"
      : existing && !linking
        ? "That repository already exists: link it, or type another name."
        : commits && !commitMessage.trim()
          ? "The Commit Message is empty."
          : null;
  const answering = stage.kind === "questions";

  async function review() {
    if (!facts) return;
    setPlanError(null);
    // The answers as they are now: what the plan shows is exactly what runs, even if edited meanwhile.
    const asked = answers;
    try {
      const plan = await setupPlan(facts, asked);
      setStage({ kind: "confirm", plan, facts, answers: asked });
      showPlan(plan);
    } catch (e) {
      setPlanError(errorMessage(e));
    }
  }

  async function run() {
    if (stage.kind !== "confirm") return;
    const confirmed = stage;
    const { plan } = confirmed;
    setPlanError(null);
    setStage({ kind: "running", plan });
    const done = await onRun(confirmed.facts, confirmed.answers);
    if (done) {
      setStage({ kind: "done", plan, done });
      showPlan(null);
    } else {
      setStage(confirmed);
      setPlanError("Setup didn't run: see the log.");
    }
  }

  function back() {
    setStage({ kind: "questions" });
    showPlan(null);
  }

  return (
    <Island aria-label="Setup" running={stage.kind === "running"} className="flex w-full flex-col gap-4 self-start p-4 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-sm font-semibold text-foreground">Set Up Folder</h1>
          <p className="truncate font-mono text-xs" title={folder}>
            {folder}
          </p>
          <p className="text-xs">
            {stage.kind === "running"
              ? "Setup is running…"
              : stage.kind === "done"
                ? "Setup has run: check again to see the folder as it is now."
                : "These checks only read: nothing in the folder has been changed."}
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setRound((r) => r + 1)}
          disabled={(!result && !error) || stage.kind === "running"}
        >
          <RefreshCw />
          Check again
        </Button>
      </div>
      {error && (
        <p role="alert" className="rounded-lg bg-status-error/10 px-2 py-1.5 text-status-error">
          {error}
        </p>
      )}
      {!result && !error && <p>Checking…</p>}
      {result && (
        <>
          {blocked && (
            <p className="rounded-lg bg-status-error/10 px-2 py-1.5 font-medium text-status-error">
              Setup can't run until the blocking problems below are fixed.
            </p>
          )}
          <CheckList label="Setup checks" checks={result.checks} />
          {githubLine && (
            <div className="flex flex-col gap-1.5">
              <label className="flex flex-col gap-1 font-medium text-foreground">
                Owner
                <select
                  value={owner ?? ""}
                  disabled={!answering}
                  onChange={(e) => {
                    ownerEdited.current = true;
                    setOwner(e.target.value || null);
                  }}
                  className="rounded-md border border-input bg-background px-2 py-1 font-mono text-sm font-normal"
                >
                  {ownerChoices(owners, owner).map((o) => (
                    <option key={o} value={o}>
                      {o === owners?.login ? `${o} (you)` : o}
                    </option>
                  ))}
                </select>
              </label>
              {owners?.error && (
                <p className="text-xs">Couldn't list your organizations: {owners.error}</p>
              )}
              <label className="flex flex-col gap-1 font-medium text-foreground">
                Repository name
                <input
                  ref={nameInput}
                  value={name}
                  disabled={!answering}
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
          {facts && !blocked && (
            <fieldset disabled={!answering} className="flex flex-col gap-2 rounded-lg border border-border px-3 py-2">
              <legend className="px-1 font-medium text-foreground">Questions</legend>
              {asksEnv && <Tick label="Add .env to .gitignore" checked={appendEnv} onChange={setAppendEnv} />}
              {asksMessage && facts.hasCommits && (
                <Tick label="Commit the pending changes" checked={commitPending} onChange={setCommitPending} />
              )}
              {commits && (
                <label className="flex flex-col gap-1 text-foreground">
                  Commit Message
                  <input
                    value={commitMessage}
                    onChange={(e) => setMessage(e.target.value)}
                    className="rounded-md border border-input bg-background px-2 py-1 text-sm"
                  />
                </label>
              )}
              {existing && (
                <div role="radiogroup" aria-label="Existing repository" className="flex flex-col gap-1 text-foreground">
                  <label className="flex items-center gap-2">
                    <input type="radio" checked={linking} onChange={() => setLinkUrl(existing)} />
                    Link {existing} as origin
                  </label>
                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      checked={!linking}
                      onChange={() => {
                        setLinkUrl(null);
                        nameInput.current?.focus();
                        nameInput.current?.select();
                      }}
                    />
                    Choose another name
                  </label>
                </div>
              )}
              {!facts.origin && !existing && (
                <Tick
                  label="Private"
                  checked={isPrivate}
                  onChange={(ticked) => {
                    privacyEdited.current = true;
                    setIsPrivate(ticked);
                  }}
                />
              )}
              {asksPush &&
                (pushBranch ? (
                  <Tick
                    label={`Push ${pushBranch} to origin${linking ? " after linking" : ""}`}
                    checked={push}
                    onChange={setPush}
                  />
                ) : (
                  <p className="text-xs">HEAD is detached, so there is no branch to push.</p>
                ))}
            </fieldset>
          )}
          {facts && !blocked && answering && (
            <div className="flex items-center justify-end gap-2">
              {notReady && <p className="mr-auto text-xs">{notReady}</p>}
              <Button size="sm" onClick={review} disabled={!!notReady}>
                <ListChecks />
                Review plan…
              </Button>
            </div>
          )}
          {planError && (
            <p role="alert" className="rounded-lg bg-status-error/10 px-2 py-1.5 text-status-error">
              {planError}
            </p>
          )}
          {stage.kind !== "questions" && <PlanView folder={folder} stage={stage} onRun={run} onBack={back} />}
        </>
      )}
    </Island>
  );
}

function Tick({ label, checked, onChange }: { label: string; checked: boolean; onChange: (ticked: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-foreground">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

type PlanViewProps = {
  folder: string;
  stage: Exclude<Stage, { kind: "questions" }>;
  onRun: () => void;
  onBack: () => void;
};

/** The numbered plan to confirm, then how its run went. */
function PlanView({ folder, stage, onRun, onBack }: PlanViewProps) {
  const [copied, setCopied] = useState(false);
  const { plan } = stage;
  const done = stage.kind === "done" ? stage.done : null;
  const url = done?.url ?? null;

  function copyLink(e: React.MouseEvent) {
    // The window has no browser to follow the link in, so a click copies it instead.
    e.preventDefault();
    if (!url) return;
    navigator.clipboard?.writeText(url).then(
      () => setCopied(true),
      () => setCopied(false),
    );
  }

  return (
    <section aria-label="Setup plan" className="flex flex-col gap-2 rounded-lg bg-muted px-3 py-2">
      <h2 className="font-medium text-foreground">Plan</h2>
      {plan.length === 0 ? (
        <p>Nothing needs doing: running Setup only adds the folder to the Repo List.</p>
      ) : (
        <>
          <p className="text-xs">
            These steps run in order in <span className="font-mono">{folder}</span>, stopping at the first that fails.
          </p>
          <ol className="flex list-decimal flex-col gap-1.5 pl-5">
            {plan.map((step, i) => (
              <li key={i} className="text-foreground">
                {step.description}
                {step.commands.map((line, j) => (
                  <p key={j} className="font-mono text-xs break-all text-muted-foreground">
                    {line.startsWith("#") ? line : `$ ${line}`}
                  </p>
                ))}
              </li>
            ))}
          </ol>
        </>
      )}
      {stage.kind === "confirm" && (
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onBack}>
            Back
          </Button>
          <Button size="sm" onClick={onRun}>
            <Play />
            Run Setup
          </Button>
        </div>
      )}
      {stage.kind === "running" && (
        <p className="flex items-center gap-1.5">
          <Spinner className="size-4" />
          Running…
        </p>
      )}
      {done && !done.ok && (
        <p role="alert" className="rounded-lg bg-status-error/10 px-2 py-1.5 text-status-error">
          Setup stopped at a step that failed. The folder was left as it is, with nothing undone: see the log.
        </p>
      )}
      {done?.ok && (
        <div className="flex flex-col gap-1 text-foreground">
          <p className="font-medium text-level-ok">Setup is done.</p>
          {url && (
            <p className="text-xs">
              GitHub repository:{" "}
              <a href={url} onClick={copyLink} title="Click to copy" className="font-mono text-primary underline">
                {url}
              </a>
              {copied && " (copied)"}
            </p>
          )}
          {done.repo && <p className="text-xs">{done.repo.name} is now on the Repo List.</p>}
          {done.listError && (
            <p className="text-xs text-status-error">It couldn't be added to the Repo List: {done.listError}</p>
          )}
        </div>
      )}
    </section>
  );
}

const LEVELS: Record<CheckLevel, { Icon: typeof Info; label: string; className: string }> = {
  ok: { Icon: CircleCheck, label: "OK", className: "text-level-ok" },
  info: { Icon: Info, label: "Info", className: "text-muted-foreground" },
  warn: { Icon: TriangleAlert, label: "Warning", className: "text-level-warn" },
  error: { Icon: CircleX, label: "Error", className: "text-status-error" },
};

function CheckList({ label, checks }: { label: string; checks: Check[] }) {
  return (
    <ul aria-label={label} className="flex flex-col divide-y divide-border/60 rounded-lg bg-muted">
      {checks.map((check, i) => {
        const { Icon, label: levelLabel, className } = LEVELS[check.level];
        return (
          <li key={i} data-level={check.level} className="flex items-start gap-2 px-3 py-1.5">
            <Icon role="img" aria-label={levelLabel} className={cn("mt-0.5 size-4 shrink-0", className)} />
            <span className="min-w-0 flex-1 whitespace-pre-wrap text-foreground">{check.text}</span>
            {check.level === "error" && (
              <span className="shrink-0 rounded bg-status-error/10 px-1.5 text-xs font-semibold text-status-error uppercase">
                Blocking
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
