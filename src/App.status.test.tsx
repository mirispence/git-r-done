import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

import App from "./App";
import { row } from "./test/repoList";
import { backend, calls, focusWindow, open } from "./test/tauri";

const ALPHA = { path: "E:\\code\\alpha", name: "alpha" };
const BETA = { path: "E:\\code\\beta", name: "beta" };

describe("Repo Status", () => {
  it("shows the branch, an uncommitted-changes dot and ahead/behind counts", async () => {
    backend({
      repos: [ALPHA],
      statuses: { [ALPHA.path]: { head: { kind: "branch", name: "main" }, dirty: true, upstream: { ahead: 2, behind: 1 } } },
    });
    render(<App />);

    await vi.waitFor(async () => expect(await row("alpha")).toHaveTextContent("main"));
    const alpha = await row("alpha");
    expect(within(alpha).getByLabelText("Uncommitted changes")).toBeInTheDocument();
    expect(within(alpha).getByLabelText("2 ahead")).toHaveTextContent("↑2");
    expect(within(alpha).getByLabelText("1 behind")).toHaveTextContent("↓1");
  });

  it("shows no dot or counts for a clean Repo without an upstream", async () => {
    backend({ repos: [ALPHA] });
    render(<App />);

    await vi.waitFor(async () => expect(await row("alpha")).toHaveTextContent("main"));
    const alpha = await row("alpha");
    expect(within(alpha).queryByLabelText("Uncommitted changes")).not.toBeInTheDocument();
    expect(alpha).not.toHaveTextContent(/↑|↓/);
  });

  it("shows zero counts for a Repo in sync with its upstream", async () => {
    backend({
      repos: [ALPHA],
      statuses: { [ALPHA.path]: { head: { kind: "branch", name: "main" }, dirty: false, upstream: { ahead: 0, behind: 0 } } },
    });
    render(<App />);

    await vi.waitFor(async () => expect(await row("alpha")).toHaveTextContent("main"));
    const alpha = await row("alpha");
    expect(within(alpha).getByLabelText("0 ahead")).toHaveTextContent("↑0");
    expect(within(alpha).getByLabelText("0 behind")).toHaveTextContent("↓0");
  });

  it("marks a detached HEAD with its commit", async () => {
    backend({
      repos: [ALPHA],
      statuses: { [ALPHA.path]: { head: { kind: "detached", commit: "1234567" }, dirty: false, upstream: null } },
    });
    render(<App />);

    await vi.waitFor(async () => expect(await row("alpha")).toHaveTextContent(/detached.*1234567/i));
  });

  it("shows an error on a Repo whose status fails, without breaking the others", async () => {
    backend({
      repos: [ALPHA, BETA],
      statuses: { [ALPHA.path]: { error: "fatal: not a git repository" } },
    });
    render(<App />);

    await vi.waitFor(async () => expect(await row("beta")).toHaveTextContent("main"));
    const alpha = await row("alpha");
    expect(within(alpha).getByText(/status failed/i)).toHaveAttribute("title", "fatal: not a git repository");
  });

  it("re-reads status from the Refresh button", async () => {
    backend({ repos: [ALPHA] });
    render(<App />);
    await vi.waitFor(() => expect(calls("repo_status")).toBe(1));

    await userEvent.click(screen.getByRole("button", { name: /refresh/i }));

    await vi.waitFor(() => expect(calls("repo_status")).toBe(2));
  });

  it("re-reads status when the window regains focus", async () => {
    backend({ repos: [ALPHA] });
    render(<App />);
    await vi.waitFor(() => expect(calls("repo_status")).toBe(1));

    focusWindow();

    await vi.waitFor(() => expect(calls("repo_status")).toBe(2));
  });

  it("reads the status of a newly added Repo", async () => {
    backend({ repos: [] });
    open.mockResolvedValue(BETA.path);
    render(<App />);

    await userEvent.click(await screen.findByRole("button", { name: /add repo/i }));

    await vi.waitFor(async () => expect(await row("beta")).toHaveTextContent("main"));
  });
});
