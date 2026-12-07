import { useEffect, useState } from "react";
import { ArrowRightLeft, Link2 } from "lucide-react";

import { RunningIcon } from "@/components/ui/busy";
import { Button } from "@/components/ui/button";
import { Island, PanelHeader } from "@/components/ui/island";
import {
  errorMessage,
  remoteActionCommands,
  remoteInfo,
  type ActionRun,
  type RemoteAction,
  type RemoteInfo,
  type RepoSlug,
} from "@/lib/api";
import type { Running } from "@/lib/useActions";
import { ownerChoices, useGithubOwners } from "@/lib/useGithubOwners";

type Props = {
  path: string;
  /** Re-read origin and ask GitHub again whenever this changes: pass the Repo's Repo Status entry, so Refresh and window focus check for a move. */
  version: unknown;
  /** The Action the Repo is running, if any; Remote Actions wait meanwhile. */
  running: Running["kind"] | undefined;
  disabled: boolean;
  /** Runs a Remote Action; resolves with whether it succeeded and a run per step that ran. */
  onRun: (action: RemoteAction) => Promise<{ ok: boolean; runs: ActionRun[] }>;
};

const full = (slug: RepoSlug) => `${slug.owner}/${slug.name}`;

/**
 * Where a Repo's origin points on GitHub. Offers to point origin where
 * GitHub says the repository moved, and to move it to another owner:
 * transferring it on GitHub too, or only pointing origin there. Give it a
 * `key` per Repo, so one Repo's answer never shows for another.
 */
export function RemotePanel({ path, version, running, disabled, onRun }: Props) {
  const [info, setInfo] = useState<RemoteInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Bumped after a Remote Action, to read origin again. */
  const [round, setRound] = useState(0);
  /** The owner picked in the Change owner form; null while it is closed. */
  const [newOwner, setNewOwner] = useState<string | null>(null);
  const [transfer, setTransfer] = useState(true);
  const [preview, setPreview] = useState<string[] | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const owners = useGithubOwners();
  const busy = !!running;
  const off = disabled || busy;

  useEffect(() => {
    let live = true;
    remoteInfo(path).then(
      (found) => {
        if (!live) return;
        setInfo(found);
        setError(null);
      },
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [path, round, version]);

  const repo = info?.repo ?? null;
  const change: RemoteAction | null = repo && newOwner ? { kind: "retarget", to: `${newOwner}/${repo.name}`, transfer } : null;
  const changeKey = change && `${change.to}|${change.transfer}`;

  useEffect(() => {
    if (!change) return;
    let live = true;
    setPreview(null);
    setPreviewError(null);
    remoteActionCommands(path, change).then(
      (lines) => live && setPreview(lines),
      (e) => live && setPreviewError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
    // The action is rebuilt each render; its key says when it really changed. The commands name
    // origin too, so a changed origin (seen on Refresh) rebuilds them before they can run.

  }, [path, changeKey, info?.origin]);

  async function start(action: RemoteAction) {
    const { ok } = await onRun(action);
    if (ok) setNewOwner(null);
    setRound((r) => r + 1);
  }

  const choices = repo ? ownerChoices(owners).filter((o) => o.toLowerCase() !== repo.owner.toLowerCase()) : [];

  return (
    <Island aria-label="GitHub" running={running === "retarget"} className="flex w-full flex-col gap-2 text-sm text-foreground">
      <PanelHeader title="GitHub">
        {repo && newOwner === null && (
          <Button variant="outline" size="sm" disabled={off || choices.length === 0} onClick={() => setNewOwner(choices[0])}>
            <ArrowRightLeft />
            Change owner…
          </Button>
        )}
      </PanelHeader>
      {error && <p className="text-xs text-status-error">Couldn't read origin: {error}</p>}
      {!info && !error && <p className="text-xs text-muted-foreground">Checking GitHub…</p>}
      {info && !info.origin && <p className="text-xs text-muted-foreground">No remote named origin.</p>}
      {info?.origin && !repo && (
        <p className="text-xs text-muted-foreground">
          origin isn't on GitHub: <span className="font-mono">{info.origin}</span>
        </p>
      )}
      {repo && (
        <p className="text-xs text-muted-foreground">
          origin: <span className="font-mono text-foreground">{full(repo)}</span>
        </p>
      )}
      {info?.error && <p className="text-xs text-muted-foreground">Couldn't ask GitHub about it: {info.error}</p>}
      {info?.movedTo && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg bg-level-warn/10 px-2 py-1.5">
          <span className="mr-auto">
            GitHub says this repository is now <span className="font-mono">{full(info.movedTo)}</span>.
          </span>
          <Button
            size="sm"
            disabled={off}
            onClick={() => start({ kind: "retarget", to: full(info.movedTo!), transfer: false })}
          >
            <RunningIcon running={running === "retarget"}>
              <Link2 />
            </RunningIcon>
            Point origin there
          </Button>
        </div>
      )}
      {repo && newOwner !== null && (
        <fieldset disabled={busy} className="flex flex-col gap-2 rounded-lg border border-border px-3 py-2">
          <legend className="px-1 font-medium">Change owner</legend>
          <label className="flex items-center gap-2">
            New owner
            <select
              value={newOwner}
              onChange={(e) => setNewOwner(e.target.value)}
              className="rounded-md border border-input bg-background px-2 py-1 font-mono text-sm"
            >
              {choices.map((o) => (
                <option key={o} value={o}>
                  {o === owners?.login ? `${o} (you)` : o}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={transfer} onChange={(e) => setTransfer(e.target.checked)} />
            Transfer it on GitHub too
          </label>
          <p className="text-xs text-muted-foreground">
            {transfer
              ? `Moves ${full(repo)} to ${newOwner} on GitHub (you need admin rights on it, and permission to create repositories in ${newOwner}), then points origin there once GitHub shows it at the new owner. GitHub redirects the old address.`
              : "Only points origin at the new owner: use this when the repository was already moved on GitHub."}
          </p>
          {previewError && <p className="text-xs text-status-error">{previewError}</p>}
          {preview?.map((line, i) => (
            <p key={i} className="font-mono text-xs break-all text-muted-foreground">
              $ {line}
            </p>
          ))}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setNewOwner(null)}>
              Cancel
            </Button>
            <Button size="sm" disabled={off || !preview || !change} onClick={() => change && start(change)}>
              <RunningIcon running={running === "retarget"}>
                <ArrowRightLeft />
              </RunningIcon>
              {transfer ? "Transfer and point origin" : "Point origin"}
            </Button>
          </div>
        </fieldset>
      )}
    </Island>
  );
}
