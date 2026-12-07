import { useCallback, useEffect, useRef, useState } from "react";

import {
  actionCommands,
  branchActionCommands,
  errorMessage,
  fileActionCommands,
  historyActionCommands,
  prActionCommands,
  remoteActionCommands,
  runAction,
  runBranchAction,
  runFileAction,
  runHistoryAction,
  runPrAction,
  runRemoteAction,
  runSetup as runSetupPlan,
  setupPlan,
  type Action,
  type ActionRun,
  type BranchAction,
  type FileAction,
  type HistoryAction,
  type PrAction,
  type RemoteAction,
  type FolderFacts,
  type Repo,
  type SetupAnswers,
  type SetupDone,
} from "@/lib/api";

/** One git command in the session log. The log lives in memory only. */
export type LogEntry = {
  id: number;
  repo: string;
  command: string;
  /** "skipped": an earlier step of the same Action failed, so this one never ran. */
  state: "running" | "ok" | "failed" | "skipped";
  output: string;
  explanation: string | null;
};

/** What a Repo is running: which Action, and its commands once known. */
export type Running = {
  kind: Action | FileAction["kind"] | BranchAction["kind"] | HistoryAction["kind"] | PrAction["kind"] | RemoteAction["kind"] | "setup";
  commands: string[];
};

/** Where an Action is started from, so that panel's island can show it running. */
export type ActionPanelId = "actions" | "changes" | "branches" | "history" | "pr" | "remote" | "setup";

const ACTION_INFO: Record<Running["kind"], { name: string; panel: ActionPanelId }> = {
  fetch: { name: "Fetch", panel: "actions" },
  pull: { name: "Pull", panel: "actions" },
  push: { name: "Push", panel: "actions" },
  stage: { name: "Stage", panel: "changes" },
  unstage: { name: "Unstage", panel: "changes" },
  commit: { name: "Commit", panel: "changes" },
  finish: { name: "Commit", panel: "changes" },
  abort: { name: "Abort", panel: "changes" },
  skip: { name: "Skip", panel: "changes" },
  create: { name: "Create branch", panel: "branches" },
  switch: { name: "Switch branch", panel: "branches" },
  delete: { name: "Delete branch", panel: "branches" },
  log: { name: "Show log", panel: "history" },
  stash: { name: "Stash", panel: "history" },
  stashPop: { name: "Stash pop", panel: "history" },
  startTaskBranch: { name: "Start Task Branch", panel: "pr" },
  openPr: { name: "Open PR", panel: "pr" },
  backToMain: { name: "Back to main", panel: "pr" },
  retarget: { name: "Change GitHub owner", panel: "remote" },
  setup: { name: "Setup", panel: "setup" },
};

/** An Action's name, as the user knows it. */
export function actionName(kind: Running["kind"]): string {
  return ACTION_INFO[kind].name;
}

/** The panel an Action is started from. */
export function actionPanel(kind: Running["kind"]): ActionPanelId {
  return ACTION_INFO[kind].panel;
}

/** How far a Fetch all has got: Repos whose fetch has ended, of those it queued. */
export type FetchAllProgress = { done: number; total: number };

/** How many Repos "Fetch all" fetches at once. */
const FETCH_ALL_LIMIT = 4;

/**
 * Runs Actions and keeps the session log. Each Repo runs one Action at a time;
 * different Repos run in parallel. `onDone` is told when a Repo's Action ends,
 * so its Repo Status can be re-read.
 */
export function useActions(onDone: (path: string) => void) {
  /** Each Action's Command Preview, from the back end; null until loaded. */
  const [commands, setCommands] = useState<Record<Action, string> | null>(null);
  const [busy, setBusy] = useState<Record<string, Running>>({});
  const [log, setLog] = useState<LogEntry[]>([]);
  const [fetchAllProgress, setFetchAllProgress] = useState<FetchAllProgress | null>(null);
  /** Mirrors whether a Fetch all is running, synchronously, so batches never overlap. */
  const fetchAllRunning = useRef(false);
  /** Mirrors `busy` synchronously, so two quick clicks can't both start. */
  const running = useRef(new Set<string>());
  const [loadError, setLoadError] = useState<string | null>(null);
  const nextId = useRef(0);

  useEffect(() => {
    actionCommands().then(setCommands, (e) => setLoadError(errorMessage(e)));
  }, []);

  /** The exact command an Action runs. Actions stay disabled until these load, so it is never a guess. */
  const commandFor = useCallback((action: Action) => commands?.[action] ?? "", [commands]);

  /**
   * Runs one Action on `repo`: `steps` gives its exact command lines, `exec`
   * runs it and resolves with a run per step that ran. Logs each step.
   * Resolves true when every step succeeded; false if any failed, or if the
   * Repo was busy and nothing ran.
   */
  const execute = useCallback(
    async (
      repo: Repo,
      kind: Running["kind"],
      steps: () => Promise<string[]>,
      exec: () => Promise<ActionRun[]>,
    ): Promise<boolean> => {
      if (!commands || running.current.has(repo.path)) return false;
      running.current.add(repo.path);
      setBusy((b) => ({ ...b, [repo.path]: { kind, commands: [] } }));
      const update = (id: number, change: Partial<LogEntry>) =>
        setLog((entries) => entries.map((e) => (e.id === id ? { ...e, ...change } : e)));
      let ids: number[] = [];
      try {
        const lines = await steps();
        setBusy((b) => ({ ...b, [repo.path]: { kind, commands: lines } }));
        ids = lines.map(() => nextId.current++);
        setLog((entries) => [
          ...entries,
          ...lines.map((command, i) => ({
            id: ids[i],
            repo: repo.name,
            command,
            state: "running" as const,
            output: "",
            explanation: null,
          })),
        ]);
        const runs = await exec();
        ids.forEach((id, i) => {
          const run = runs[i];
          update(
            id,
            run
              ? { command: run.command, state: run.ok ? "ok" : "failed", output: run.output, explanation: run.explanation }
              : { state: "skipped" },
          );
        });
        return runs.length === ids.length && runs.every((r) => r.ok);
      } catch (e) {
        const [first, ...rest] = ids;
        if (first === undefined) {
          const id = nextId.current++;
          setLog((entries) => [
            ...entries,
            { id, repo: repo.name, command: kind, state: "failed", output: errorMessage(e), explanation: null },
          ]);
        } else {
          update(first, { state: "failed", output: errorMessage(e) });
          for (const id of rest) update(id, { state: "skipped" });
        }
        return false;
      } finally {
        running.current.delete(repo.path);
        setBusy(({ [repo.path]: _, ...others }) => others);
        onDone(repo.path);
      }
    },
    [commands, onDone],
  );

  /** Runs Fetch, Pull or Push. */
  const run = useCallback(
    (repo: Repo, action: Action, userTriggered: boolean) =>
      execute(
        repo,
        action,
        async () => [commands?.[action] ?? ""],
        async () => [await runAction(repo.path, action, userTriggered)],
      ),
    [commands, execute],
  );

  /** Stages, unstages or commits some of a Repo's changed files. */
  const runFile = useCallback(
    (repo: Repo, action: FileAction) =>
      execute(
        repo,
        action.kind,
        () => fileActionCommands(action),
        () => runFileAction(repo.path, action),
      ),
    [execute],
  );

  /** Creates, switches to or deletes one of a Repo's local branches. */
  const runBranch = useCallback(
    (repo: Repo, action: BranchAction) =>
      execute(
        repo,
        action.kind,
        () => branchActionCommands(action),
        () => runBranchAction(repo.path, action),
      ),
    [execute],
  );

  /**
   * Logs, stashes or pops the stash of a Repo. Resolves with whether every
   * step succeeded and the runs themselves, whose output a Log is read from;
   * no runs if nothing ran.
   */
  const runHistory = useCallback(
    async (repo: Repo, action: HistoryAction) => {
      let runs: ActionRun[] = [];
      const ok = await execute(
        repo,
        action.kind,
        () => historyActionCommands(action),
        async () => (runs = await runHistoryAction(repo.path, action)),
      );
      return { ok, runs };
    },
    [execute],
  );

  /**
   * Starts a Task Branch, opens a PR or goes back to the Main Branch. Resolves
   * like `runHistory`; the PR link is read from the runs' output.
   */
  const runPr = useCallback(
    async (repo: Repo, action: PrAction) => {
      let runs: ActionRun[] = [];
      const ok = await execute(
        repo,
        action.kind,
        () => prActionCommands(repo.path, action),
        async () => (runs = await runPrAction(repo.path, action)),
      );
      return { ok, runs };
    },
    [execute],
  );

  /**
   * Transfers a Repo to another GitHub owner and points origin at it, or
   * points origin where GitHub says the repository moved. Resolves like `runHistory`.
   */
  const runRemote = useCallback(
    async (repo: Repo, action: RemoteAction) => {
      let runs: ActionRun[] = [];
      const ok = await execute(
        repo,
        action.kind,
        () => remoteActionCommands(repo.path, action),
        async () => (runs = await runRemoteAction(repo.path, action)),
      );
      return { ok, runs };
    },
    [execute],
  );

  /**
   * Runs the Setup plan in `folder`, logged under `label`. Resolves with what
   * it did; null if nothing ran (the folder was busy, or the plan was refused).
   */
  const runSetup = useCallback(
    async (folder: string, label: string, facts: FolderFacts, answers: SetupAnswers) => {
      let done: SetupDone | null = null;
      await execute(
        { path: folder, name: label },
        "setup",
        async () => (await setupPlan(facts, answers)).flatMap((step) => step.commands),
        async () => {
          done = await runSetupPlan(folder, facts, answers);
          return done.runs;
        },
      );
      return done as SetupDone | null;
    },
    [execute],
  );

  /** Adds commands that already ran outside any Action (the Setup checks) to the log, under `label`. */
  const record = useCallback((label: string, runs: ActionRun[]) => {
    const added = runs.map((run) => ({
      id: nextId.current++,
      repo: label,
      command: run.command,
      state: run.ok ? ("ok" as const) : ("failed" as const),
      output: run.output,
      explanation: run.explanation,
    }));
    setLog((entries) => [...entries, ...added]);
  }, []);

  /**
   * Fetches every given Repo not already busy, a few at a time. Leaves Last
   * Used alone. Ignored while a previous Fetch all is still running.
   */
  const fetchAll = useCallback(
    async (repos: Repo[]) => {
      if (fetchAllRunning.current) return;
      fetchAllRunning.current = true;
      const queue = repos.filter((r) => !running.current.has(r.path));
      setFetchAllProgress({ done: 0, total: queue.length });
      const worker = async () => {
        for (let repo = queue.shift(); repo; repo = queue.shift()) {
          await run(repo, "fetch", false);
          setFetchAllProgress((p) => p && { ...p, done: p.done + 1 });
        }
      };
      try {
        await Promise.all(Array.from({ length: FETCH_ALL_LIMIT }, worker));
      } finally {
        fetchAllRunning.current = false;
        setFetchAllProgress(null);
      }
    },
    [run],
  );

  return {
    ready: commands !== null,
    loadError,
    commandFor,
    busy,
    log,
    run,
    runFile,
    runBranch,
    runHistory,
    runPr,
    runRemote,
    runSetup,
    record,
    fetchAll,
    fetchingAll: fetchAllProgress !== null,
    fetchAllProgress,
  };
}
