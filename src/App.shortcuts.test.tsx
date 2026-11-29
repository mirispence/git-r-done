import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

import App from "./App";
import { row } from "./test/repoList";
import { backend, callArgs, calls } from "./test/tauri";

const ALPHA = { path: "E:\\code\\alpha", name: "alpha" };
const CHANGE = { path: "a.txt", origPath: null, change: "modified" as const, staged: false, unstaged: true };

async function openAlpha() {
  backend({ repos: [ALPHA], changes: { [ALPHA.path]: [CHANGE] }, branches: { [ALPHA.path]: ["main", "next"] } });
  render(<App />);
  await userEvent.click(within(await row("alpha")).getByRole("button"));
  // Actions are enabled once their commands have loaded.
  await vi.waitFor(() => expect(screen.getByRole("button", { name: "Pull" })).toBeEnabled());
}

const ranActions = () => callArgs("run_action").map((args) => (args as { action: string }).action);

describe("Pin on top", () => {
  it("starts unpinned, and pinning is saved", async () => {
    const state = backend({ repos: [ALPHA] });
    render(<App />);
    const pin = await screen.findByRole("button", { name: "Pin on top" });
    await vi.waitFor(() => expect(pin).toBeEnabled());
    expect(pin).toHaveAttribute("aria-pressed", "false");

    await userEvent.click(pin);

    await vi.waitFor(() => expect(pin).toHaveAttribute("aria-pressed", "true"));
    expect(callArgs("set_pinned")).toEqual([{ pinned: true }]);
    expect(state.pinned).toBe(true);
  });

  it("shows the window as pinned when it was left pinned, and unpins it", async () => {
    const state = backend({ repos: [ALPHA], pinned: true });
    render(<App />);
    const pin = await screen.findByRole("button", { name: "Pin on top" });
    await vi.waitFor(() => expect(pin).toHaveAttribute("aria-pressed", "true"));

    await userEvent.click(pin);

    await vi.waitFor(() => expect(pin).toHaveAttribute("aria-pressed", "false"));
    expect(state.pinned).toBe(false);
  });
});

describe("Keyboard shortcuts", () => {
  it("pulls with Ctrl+P and fetches with Ctrl+Shift+F", async () => {
    await openAlpha();

    await userEvent.keyboard("{Control>}p{/Control}");
    await vi.waitFor(() => expect(ranActions()).toEqual(["pull"]));
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Pull" })).toBeEnabled());

    await userEvent.keyboard("{Control>}{Shift>}F{/Shift}{/Control}");
    await vi.waitFor(() => expect(ranActions()).toEqual(["pull", "fetch"]));
  });

  it("asks before pushing with Ctrl+Shift+P, as the button does", async () => {
    await openAlpha();

    await userEvent.keyboard("{Control>}{Shift>}P{/Shift}{/Control}");

    expect(await screen.findByRole("alertdialog", { name: "Confirm Push" })).toBeInTheDocument();
    expect(ranActions()).toEqual([]);
    await userEvent.keyboard("y");
    await vi.waitFor(() => expect(ranActions()).toEqual(["push"]));
  });

  it("opens the Commit dialog with Ctrl+K", async () => {
    await openAlpha();
    await screen.findByRole("list", { name: "Changed files" });

    await userEvent.keyboard("{Control>}k{/Control}");

    expect(await screen.findByRole("dialog", { name: "Commit" })).toBeInTheDocument();
  });

  it("refreshes with F5", async () => {
    await openAlpha();
    const before = calls("list_repos");

    await userEvent.keyboard("{F5}");

    await vi.waitFor(() => expect(calls("list_repos")).toBe(before + 1));
  });

  it("focuses the Repo filter with Ctrl+F and the branch picker with Ctrl+B", async () => {
    await openAlpha();

    await userEvent.keyboard("{Control>}f{/Control}");
    expect(screen.getByRole("searchbox", { name: "Filter Repos" })).toHaveFocus();

    await userEvent.click(screen.getByRole("main"));
    await userEvent.keyboard("{Control>}b{/Control}");
    expect(screen.getByRole("combobox", { name: "Branch" })).toHaveFocus();
  });

  it("doesn't fire while typing in a text field", async () => {
    await openAlpha();
    const name = screen.getByRole("textbox", { name: "New branch name" });
    await userEvent.click(name);

    await userEvent.keyboard("{Control>}p{/Control}{Control>}k{/Control}");

    expect(ranActions()).toEqual([]);
    expect(screen.queryByRole("dialog", { name: "Commit" })).not.toBeInTheDocument();
    expect(name).toHaveFocus();
  });

  it("does nothing while the button is unavailable", async () => {
    await openAlpha();
    await userEvent.click(screen.getByRole("button", { name: "Push" }));
    await screen.findByRole("alertdialog", { name: "Confirm Push" });

    // Pull is disabled while the Push question is open.
    await userEvent.keyboard("{Control>}p{/Control}");

    expect(ranActions()).toEqual([]);
  });

  it("does nothing behind the Commit dialog", async () => {
    await openAlpha();
    await userEvent.click(await screen.findByRole("button", { name: "Commit…" }));
    await screen.findByRole("dialog", { name: "Commit" });
    await userEvent.click(screen.getByRole("dialog", { name: "Commit" }));

    await userEvent.keyboard("{Control>}p{/Control}");

    expect(ranActions()).toEqual([]);
  });

  it("are shown on the buttons and listed in Settings", async () => {
    await openAlpha();
    expect(screen.getByRole("button", { name: "Pull" })).toHaveAttribute("title", "Pull (Ctrl+P)");
    expect(screen.getByRole("button", { name: "Pull" })).toHaveAttribute("aria-keyshortcuts", "Control+P");

    await userEvent.click(screen.getByRole("button", { name: "Settings" }));

    const push = screen.getByText("Push (asks first)");
    expect(push.previousElementSibling).toHaveTextContent("Ctrl+Shift+P");
  });
});
