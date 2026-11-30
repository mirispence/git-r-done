import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

import App from "./App";
import { row } from "./test/repoList";
import { backend, invoke } from "./test/tauri";

const ALPHA = { path: "E:\\code\\alpha", name: "alpha" };
const BETA = { path: "E:\\code\\beta", name: "beta" };
const GAMMA = { path: "E:\\code\\gamma", name: "gamma" };

type Held = { path: string; action: string; finish: (ok?: boolean) => void };

/**
 * Holds every `run_action` call until the test finishes it, so the app can be
 * seen mid-Action. Returns the calls held so far, oldest first.
 */
function holdActions(): Held[] {
  const held: Held[] = [];
  const fake = invoke.getMockImplementation()!;
  invoke.mockImplementation((cmd: string, args?: Record<string, unknown>) => {
    if (cmd !== "run_action") return fake(cmd, args);
    return new Promise((resolve) => {
      held.push({
        path: args!.path as string,
        action: args!.action as string,
        finish: (ok = true) => resolve({ command: `git ${args!.action}`, ok, output: "", explanation: null }),
      });
    });
  });
  return held;
}

const spinnerIn = (el: HTMLElement) => el.querySelector("[data-slot=spinner]");

async function openRepo(name: string) {
  await userEvent.click(within(await row(name)).getByRole("button"));
  await vi.waitFor(() => expect(screen.getByRole("button", { name: "Pull" })).toBeEnabled());
}

describe("Progress while an Action runs", () => {
  it("spins the running button's icon and marks the Actions island, until the Action ends", async () => {
    backend({ repos: [ALPHA] });
    const held = holdActions();
    render(<App />);
    await openRepo("alpha");
    const fetch = screen.getByRole("button", { name: "Fetch" });
    expect(spinnerIn(fetch)).toBeNull();

    await userEvent.click(fetch);

    const running = await screen.findByRole("button", { name: "Fetching…" });
    expect(spinnerIn(running)).not.toBeNull();
    expect(spinnerIn(screen.getByRole("button", { name: "Pull" }))).toBeNull();
    const bars = screen.getAllByRole("progressbar", { name: "Action running" });
    expect(bars).toHaveLength(1);
    expect(bars[0].parentElement).toContainElement(screen.getByRole("group", { name: "Actions" }));

    held[0].finish();

    const done = await screen.findByRole("button", { name: "Fetch" });
    expect(spinnerIn(done)).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("marks a running Repo's row in the Repo List, even when it isn't selected", async () => {
    backend({ repos: [ALPHA, BETA] });
    const held = holdActions();
    render(<App />);
    await openRepo("alpha");
    await userEvent.click(screen.getByRole("button", { name: "Pull" }));
    await screen.findByRole("button", { name: "Pulling…" });

    await openRepo("beta");

    expect(within(await row("alpha")).getByRole("img", { name: "Running Pull" })).toBeInTheDocument();
    expect(within(await row("beta")).queryByRole("img", { name: /^Running/ })).toBeNull();
    // The bar is for the selected Repo's Action only.
    expect(screen.queryByRole("progressbar")).toBeNull();

    held[0].finish();

    await vi.waitFor(async () =>
      expect(within(await row("alpha")).queryByRole("img", { name: /^Running/ })).toBeNull(),
    );
  });

  it("counts Fetch all's progress, a failed fetch included, and clears it when the batch ends", async () => {
    backend({ repos: [ALPHA, BETA, GAMMA] });
    const held = holdActions();
    render(<App />);
    const fetchAll = await screen.findByRole("button", { name: "Fetch all" });
    await vi.waitFor(() => expect(fetchAll).toBeEnabled());

    await userEvent.click(fetchAll);

    expect(await screen.findByRole("status")).toHaveTextContent("Fetching 0 / 3");
    expect(spinnerIn(fetchAll)).not.toBeNull();
    await vi.waitFor(() => expect(held).toHaveLength(3));
    for (const name of ["alpha", "beta", "gamma"]) {
      expect(within(await row(name)).getByRole("img", { name: "Running Fetch" })).toBeInTheDocument();
    }

    held[0].finish(false);
    await vi.waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Fetching 1 / 3"));
    held[1].finish();
    await vi.waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Fetching 2 / 3"));
    held[2].finish();

    await vi.waitFor(() => expect(screen.queryByText(/^Fetching \d/)).toBeNull());
    expect(spinnerIn(fetchAll)).toBeNull();
  });

  it("leaves a Repo already running something out of Fetch all's count", async () => {
    backend({ repos: [ALPHA, BETA] });
    const held = holdActions();
    render(<App />);
    await openRepo("alpha");
    await userEvent.click(screen.getByRole("button", { name: "Pull" }));
    await screen.findByRole("button", { name: "Pulling…" });

    await userEvent.click(screen.getByRole("button", { name: "Fetch all" }));

    expect(await screen.findByText("Fetching 0 / 1")).toBeInTheDocument();
    held.forEach((h) => h.finish());
  });

  it("shows a running marker in the Log header while an Action runs", async () => {
    backend({ repos: [ALPHA] });
    const held = holdActions();
    render(<App />);
    await openRepo("alpha");
    const logHeader = () => screen.getByRole("button", { name: /^Log/ });
    expect(logHeader()).not.toHaveTextContent("running");

    await userEvent.click(screen.getByRole("button", { name: "Fetch" }));

    await vi.waitFor(() => expect(logHeader()).toHaveTextContent("running"));
    expect(spinnerIn(logHeader())).not.toBeNull();

    held[0].finish();

    await vi.waitFor(() => expect(logHeader()).not.toHaveTextContent("running"));
  });
});
