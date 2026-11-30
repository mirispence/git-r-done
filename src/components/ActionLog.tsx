import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import { Spinner } from "@/components/ui/busy";
import { Island } from "@/components/ui/island";
import type { LogEntry } from "@/lib/useActions";
import { cn } from "@/lib/utils";

/** The collapsible, session-only log of Action output. Opens itself when an Action fails. */
export function ActionLog({ entries }: { entries: LogEntry[] }) {
  const [open, setOpen] = useState(false);
  const failures = entries.filter((e) => e.state === "failed").length;
  const running = entries.some((e) => e.state === "running");
  const seenFailures = useRef(0);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (failures > seenFailures.current) setOpen(true);
    seenFailures.current = failures;
  }, [failures]);

  useEffect(() => {
    if (open) end.current?.scrollIntoView?.({ block: "nearest" });
  }, [open, entries]);

  return (
    <Island className="shrink-0 p-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1 text-sm font-semibold text-foreground hover:bg-accent"
      >
        {open ? (
          <ChevronDown className="size-4 text-muted-foreground" />
        ) : (
          <ChevronRight className="size-4 text-muted-foreground" />
        )}
        Log{entries.length > 0 && ` (${entries.length})`}
        {running && (
          <span data-slot="log-running" className="ml-auto flex items-center gap-1 text-xs font-normal text-muted-foreground">
            <Spinner className="size-3.5" />
            running
          </span>
        )}
      </button>
      {open && (
        <div role="log" aria-label="Action log" className="max-h-56 divide-y divide-border/60 overflow-y-auto px-2 pb-1.5 font-mono text-xs">
          {entries.length === 0 && <p className="text-muted-foreground">No Actions run yet.</p>}
          {entries.map((entry) => (
            <div key={entry.id} className="py-1.5">
              <p className="flex gap-2">
                <span className="text-muted-foreground">{entry.repo}</span>
                <span className="text-foreground">{entry.command.startsWith("#") ? entry.command : `$ ${entry.command}`}</span>
                <span
                  className={cn(
                    "ml-auto",
                    entry.state === "failed" && "text-status-error",
                    (entry.state === "running" || entry.state === "skipped") && "text-muted-foreground",
                  )}
                >
                  {entry.state === "running" ? "running…" : entry.state === "ok" ? "done" : entry.state}
                </span>
              </p>
              {entry.explanation && <p className="py-1 font-sans text-status-error">{entry.explanation}</p>}
              {entry.output && <pre className="whitespace-pre-wrap text-muted-foreground">{entry.output}</pre>}
            </div>
          ))}
          <div ref={end} />
        </div>
      )}
    </Island>
  );
}
