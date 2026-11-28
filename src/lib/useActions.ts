import { useCallback, useEffect, useRef, useState } from "react";

import { actionCommands, errorMessage, runAction, type Action, type Repo } from "@/lib/api";

/** One Action in the session log. The log lives in memory only. */
export type LogEntry = {
  id: number;
  repo: string;
  command: string;
  state: "running" | "ok" | "failed";
  output: string;
  explanation: string | null;
};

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
  const [busy, setBusy] = useState<Record<string, Action>>({});
  const [log, setLog] = useState<LogEntry[]>([]);
  const [fetchingAll, setFetchingAll] = useState(false);
  /** Mirrors `fetchingAll` synchronously, so batches never overlap. */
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

  const run = useCallback(
    async (repo: Repo, action: Action, userTriggered: boolean) => {
      if (!commands || running.current.has(repo.path)) return;
      running.current.add(repo.path);
      setBusy((b) => ({ ...b, [repo.path]: action }));
      const id = nextId.current++;
      const update = (change: Partial<LogEntry>) =>
        setLog((entries) => entries.map((e) => (e.id === id ? { ...e, ...change } : e)));
      setLog((entries) => [
        ...entries,
        { id, repo: repo.name, command: commands[action], state: "running", output: "", explanation: null },
      ]);
      try {
        const result = await runAction(repo.path, action, userTriggered);
        update({
          command: result.command,
          state: result.ok ? "ok" : "failed",
          output: result.output,
          explanation: result.explanation,
        });
      } catch (e) {
        update({ state: "failed", output: errorMessage(e) });
      } finally {
        running.current.delete(repo.path);
        setBusy(({ [repo.path]: _, ...rest }) => rest);
        onDone(repo.path);
      }
    },
    [commands, onDone],
  );

  /**
   * Fetches every given Repo not already busy, a few at a time. Leaves Last
   * Used alone. Ignored while a previous Fetch all is still running.
   */
  const fetchAll = useCallback(
    async (repos: Repo[]) => {
      if (fetchAllRunning.current) return;
      fetchAllRunning.current = true;
      setFetchingAll(true);
      const queue = repos.filter((r) => !running.current.has(r.path));
      const worker = async () => {
        for (let repo = queue.shift(); repo; repo = queue.shift()) await run(repo, "fetch", false);
      };
      try {
        await Promise.all(Array.from({ length: FETCH_ALL_LIMIT }, worker));
      } finally {
        fetchAllRunning.current = false;
        setFetchingAll(false);
      }
    },
    [run],
  );

  return { ready: commands !== null, loadError, commandFor, busy, log, run, fetchAll, fetchingAll };
}
