import * as React from "react";
import { Slot } from "@radix-ui/react-slot";

import { cn } from "@/lib/utils";

/**
 * A rounded card sitting on the window's canvas, one per section of the
 * window. Renders a <section> (a region when given an aria-label), or with
 * `asChild` its one child, such as an <aside>.
 */
function Island({ className, asChild = false, ...props }: React.ComponentProps<"section"> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : "section";
  return (
    <Comp
      data-slot="island"
      className={cn("rounded-island bg-card p-3 text-card-foreground", className)}
      {...props}
    />
  );
}

type PanelHeaderProps = {
  /** The island's title, in sentence case. */
  title: React.ReactNode;
  /** The heading level; h2 for a panel, h1 for a whole view. */
  as?: "h1" | "h2";
  /** The panel's buttons, right-aligned on the title's line. */
  children?: React.ReactNode;
  className?: string;
};

/** An island's title line: a semibold title with the panel's buttons to its right. */
function PanelHeader({ title, as: Heading = "h2", children, className }: PanelHeaderProps) {
  return (
    <div data-slot="panel-header" className={cn("flex min-h-8 items-center gap-2", className)}>
      <Heading className="mr-auto truncate text-sm font-semibold text-foreground">{title}</Heading>
      {children}
    </div>
  );
}

export { Island, PanelHeader };
