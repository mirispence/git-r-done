import { useEffect, useId, useState } from "react";
import { GitBranchPlus, Trash2, ArrowRightLeft } from "lucide-react";

import { RunningIcon, Spinner } from "@/components/ui/busy";
import { Button } from "@/components/ui/button";
import { Island, PanelHeader } from "@/components/ui/island";
import type { BranchAction } from "@/lib/api";
import type { Running } from "@/lib/useActions";
import { shortcutProps, withShortcut } from "@/lib/shortcuts";
import { isEditable } from "@/lib/utils";

/** A Branch Action waiting on the user: a switch with uncommitted changes, or a delete to confirm. */
export type BranchPrompt = { kind: "switch"; name: string } | { kind: "delete"; name: string };

type Props = {
  repoName: string;
  /** The checked-out branch; null for a detached HEAD or while unknown. */
  head: string | null;
  /** The Repo's local branches; null until read. */
  branches: string[] | null;
  error: string | null;
  /** Whether the Repo has uncommitted changes, so a switch asks what to do with them. */
  dirty: boolean;
  /** Whether the Repo is running an Action; Branch Actions wait meanwhile. */
  /** The Action the Repo is running, if any; Branch Actions wait meanwhile. */
  running: Running["kind"] | undefined;
  disabled: boolean;
  prompt: BranchPrompt | null;
  onPrompt: (prompt: BranchPrompt | null) => void;
  /** The Branch Action under the pointer or focus, for the Command Preview; null when none. */
  onPreview: (action: BranchAction | null) => void;
  /** Runs a Branch Action; resolves true when it succeeded. */
  onRun: (action: BranchAction) => Promise<boolean>;
};

/**
 * A Repo's Branch Actions: create a branch, switch to or delete another local
 * one. A switch with uncommitted changes offers to stash them, switch anyway
 * or cancel; a delete asks y/n and never forces.
 */
export function BranchPanel(props: Props) {
  const { repoName, head, branches, error, dirty, running, disabled, prompt, onPrompt, onPreview, onRun } = props;
  const others = (branches ?? []).filter((b) => b !== head);
  const [picked, setPicked] = useState<string | null>(null);
  const target = picked !== null && others.includes(picked) ? picked : (others[0] ?? null);
  const [newName, setNewName] = useState("");
  const name = newName.trim();
  const pickId = useId();
  const busy = !!running;
  const off = disabled || busy || prompt !== null;

  /** Handlers reporting `action` to the Command Preview while under the pointer or focus. */
  const preview = (action: BranchAction | null) => ({
    onMouseEnter: () => onPreview(action),
    onMouseLeave: () => onPreview(null),
    onFocus: () => onPreview(action),
    onBlur: () => onPreview(null),
  });

  /** Runs `action`; the clicked button goes away or is disabled now, so it won't report leaving. */
  function start(action: BranchAction) {
    onPreview(null);
    onPrompt(null);
    return onRun(action);
  }

  function onSwitch() {
    if (!target) return;
    if (dirty) {
      onPreview(null);
      onPrompt({ kind: "switch", name: target });
    } else {
      start({ kind: "switch", name: target, stash: false });
    }
  }

  async function onCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!name || off) return;
    if (await start({ kind: "create", name })) setNewName("");
  }

  /** Answers the delete confirmation; a yes is held until any running Action ends. */
  function answerDelete(yes: boolean) {
    if (prompt?.kind !== "delete" || (yes && busy)) return;
    if (yes) start({ kind: "delete", name: prompt.name });
    else onPrompt(null);
  }

  useEffect(() => {
    if (!prompt) return;
    const onKey = (e: KeyboardEvent) => {
      // Text typed into a field (the Repo filter, say) is never an answer.
      if (isEditable(e.target)) return;
      const key = e.key.toLowerCase();
      if (key === "escape") {
        e.preventDefault();
        onPreview(null);
        onPrompt(null);
      } else if (prompt.kind === "delete" && (key === "y" || key === "n")) {
        e.preventDefault();
        answerDelete(key === "y");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const switchTo = (stash: boolean): BranchAction | null => (target ? { kind: "switch", name: target, stash } : null);

  return (
    <Island aria-label="Branches" running={running === "create" || running === "switch" || running === "delete"} className="flex w-full flex-col gap-2 text-sm text-foreground">
      <PanelHeader title="Branches" />
      <p className="text-xs text-muted-foreground">
        {head ? (
          <>
            On branch <strong className="font-mono text-foreground">{head}</strong>
          </>
        ) : (
          "Not on a branch (detached HEAD)."
        )}
      </p>
      {error && <p className="text-xs text-status-error">Couldn't read the branches: {error}</p>}
      <div className="flex items-center gap-2">
        <label htmlFor={pickId} className="sr-only">
          Branch
        </label>
        <select
          id={pickId}
          value={target ?? ""}
          disabled={off || others.length === 0}
          onChange={(e) => setPicked(e.target.value)}
          title={withShortcut("Branch to switch to", "switchBranch")}
          {...shortcutProps("switchBranch")}
          className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 font-mono text-xs"
        >
          {others.length === 0 && <option value="">{branches ? "No other local branches" : "Reading…"}</option>}
          {others.map((b) => (
            <option key={b} value={b}>
              {b}
            </option>
          ))}
        </select>
        <Button
          variant="outline"
          size="sm"
          disabled={off || !target}
          onClick={onSwitch}
          {...preview(switchTo(false))}
        >
          <RunningIcon running={running === "switch"}>
            <ArrowRightLeft />
          </RunningIcon>
          Switch
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={off || !target}
          onClick={() => {
            if (!target) return;
            onPreview(null);
            onPrompt({ kind: "delete", name: target });
          }}
          {...preview(target ? { kind: "delete", name: target } : null)}
        >
          <RunningIcon running={running === "delete"}>
            <Trash2 />
          </RunningIcon>
          Delete…
        </Button>
      </div>
      <form className="flex items-center gap-2" onSubmit={onCreate}>
        <input
          aria-label="New branch name"
          placeholder="New branch name"
          value={newName}
          disabled={disabled}
          onChange={(e) => setNewName(e.target.value)}
          className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 font-mono text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        />
        <Button type="submit" variant="outline" size="sm" disabled={off || !name} {...preview(name ? { kind: "create", name } : null)}>
          <RunningIcon running={running === "create"}>
            <GitBranchPlus />
          </RunningIcon>
          Create
        </Button>
      </form>
      {prompt?.kind === "switch" && (
        <div
          role="alertdialog"
          aria-label="Uncommitted changes"
          className="flex flex-wrap items-center gap-2 rounded-lg bg-muted px-3 py-2"
        >
          <span className="mr-auto">
            <strong>{repoName}</strong> has uncommitted changes. Switch to{" "}
            <strong className="font-mono">{prompt.name}</strong>?
          </span>
          <Button
            size="sm"
            autoFocus
            disabled={busy}
            onClick={() => start({ kind: "switch", name: prompt.name, stash: true })}
            {...preview({ kind: "switch", name: prompt.name, stash: true })}
          >
            {running === "switch" && <Spinner />}
            Stash and switch
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => start({ kind: "switch", name: prompt.name, stash: false })}
            {...preview({ kind: "switch", name: prompt.name, stash: false })}
          >
            Switch anyway
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              onPreview(null);
              onPrompt(null);
            }}
          >
            Cancel
          </Button>
        </div>
      )}
      {prompt?.kind === "delete" && (
        <div
          role="alertdialog"
          aria-label="Confirm Delete"
          className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2"
        >
          <span className="mr-auto">
            Delete branch <strong className="font-mono">{prompt.name}</strong>? Only a merged branch is deleted.
          </span>
          <Button size="sm" autoFocus disabled={busy} onClick={() => answerDelete(true)}>
            {running === "delete" && <Spinner />}
            Yes (y)
          </Button>
          <Button size="sm" variant="outline" onClick={() => answerDelete(false)}>
            No (n)
          </Button>
        </div>
      )}
    </Island>
  );
}
