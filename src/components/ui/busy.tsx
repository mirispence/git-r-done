import { Loader2 } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * A spinning icon for something under way. With reduced motion asked for it
 * stays still, so it still shows without moving. Decorative: what is running
 * is said by the label next to it.
 */
function Spinner({ className }: { className?: string }) {
  return (
    <Loader2 data-slot="spinner" aria-hidden="true" className={cn("animate-spin motion-reduce:animate-none", className)} />
  );
}

/** `children` (an icon), or a Spinner in its place while `running`. */
function RunningIcon({ running, children }: { running: boolean; children: React.ReactNode }) {
  return running ? <Spinner /> : <>{children}</>;
}

/**
 * A thin bar along the top edge of an island, sliding while an Action started
 * there runs; solid and still with reduced motion asked for.
 */
function ProgressBar({ className }: { className?: string }) {
  return (
    <div
      role="progressbar"
      aria-label="Action running"
      data-slot="progress-bar"
      className={cn("pointer-events-none absolute inset-x-3 top-0 h-0.5 overflow-hidden rounded-full bg-brand/20", className)}
    >
      <div className="h-full w-2/5 rounded-full bg-brand animate-indeterminate motion-reduce:w-full motion-reduce:animate-none" />
    </div>
  );
}

export { ProgressBar, RunningIcon, Spinner };
