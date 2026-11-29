import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

import App from "./App";
import type { RepoStatus } from "./lib/api";
import { row } from "./test/repoList";
import { backend, callArgs } from "./test/tauri";

const ALPHA = { path: "E:\\code\\alpha", name: "alpha" };

const DIRTY_MAIN: RepoStatus = { head: { kind: "branch", name: "main" }, dirty: true, upstream: null };

const preview = () => screen.getByRole("contentinfo", { name: "Command Preview" });

async function openAlpha({ dirty = false, branches = ["main", "done", "topic"] } = {}) {
  backend({ repos: [ALPHA], branches: { [ALPHA.path]: branches }, statuses: dirty ? { [ALPHA.path]: DIRTY_MAIN } : {} });
  render(<App />);
  await userEvent.click(within(await row("alpha")).getByRole("button"));
  const panel = await screen.findByRole("region", { name: "Branches" });
  await vi.waitFor(() => expect(within(panel).getByRole("combobox", { name: "Branch" })).toBeEnabled());
  return panel;
}

describe("Branch Actions", () => {
  it("offers the Repo's other local branches to switch to or delete", async () => {
    const panel = await openAlpha();

    const options = within(within(panel).getByRole("combobox", { name: "Branch" })).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["done", "topic"]);
    expect(panel).toHaveTextContent("On branch main");
  });

  it("creates a branch, showing its command in the Command Preview", async () => {
    const panel = await openAlpha();
    await userEvent.type(within(panel).getByRole("textbox", { name: "New branch name" }), "7-branches");

    await userEvent.hover(within(panel).getByRole("button", { name: "Create" }));
    await vi.waitFor(() => expect(preview()).toHaveTextContent("$ git switch -c 7-branches"));
    await userEvent.click(within(panel).getByRole("button", { name: "Create" }));

    expect(callArgs("run_branch_action")).toEqual([
      { path: ALPHA.path, action: { kind: "create", name: "7-branches" } },
    ]);
    await vi.waitFor(() => expect(within(panel).getByRole("textbox", { name: "New branch name" })).toHaveValue(""));
  });

  it("switches straight away when there are no uncommitted changes", async () => {
    const panel = await openAlpha();
    await userEvent.selectOptions(within(panel).getByRole("combobox", { name: "Branch" }), "topic");

    await userEvent.hover(within(panel).getByRole("button", { name: "Switch" }));
    await vi.waitFor(() => expect(preview()).toHaveTextContent("$ git switch topic"));
    await userEvent.click(within(panel).getByRole("button", { name: "Switch" }));

    expect(callArgs("run_branch_action")).toEqual([
      { path: ALPHA.path, action: { kind: "switch", name: "topic", stash: false } },
    ]);
  });

  it("asks what to do with uncommitted changes, and can stash them first", async () => {
    const panel = await openAlpha({ dirty: true });

    await userEvent.click(within(panel).getByRole("button", { name: "Switch" }));
    const ask = screen.getByRole("alertdialog", { name: "Uncommitted changes" });
    expect(callArgs("run_branch_action")).toEqual([]);

    await userEvent.hover(within(ask).getByRole("button", { name: "Stash and switch" }));
    await vi.waitFor(() =>
      expect(preview()).toHaveTextContent("$ git stash push --include-untracked$ git switch done"),
    );
    await userEvent.click(within(ask).getByRole("button", { name: "Stash and switch" }));

    expect(callArgs("run_branch_action")).toEqual([
      { path: ALPHA.path, action: { kind: "switch", name: "done", stash: true } },
    ]);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("can switch anyway, or cancel, with uncommitted changes", async () => {
    const panel = await openAlpha({ dirty: true });

    await userEvent.click(within(panel).getByRole("button", { name: "Switch" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    await userEvent.click(within(panel).getByRole("button", { name: "Switch" }));
    await userEvent.click(screen.getByRole("button", { name: "Switch anyway" }));

    expect(callArgs("run_branch_action")).toEqual([
      { path: ALPHA.path, action: { kind: "switch", name: "done", stash: false } },
    ]);
  });

  it("deletes only after a y/n confirmation, never forcing", async () => {
    const panel = await openAlpha();

    await userEvent.click(within(panel).getByRole("button", { name: "Delete…" }));
    screen.getByRole("alertdialog", { name: "Confirm Delete" });
    await vi.waitFor(() => expect(preview()).toHaveTextContent("$ git branch -d done"));
    await userEvent.keyboard("n");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(callArgs("run_branch_action")).toEqual([]);

    await userEvent.click(within(panel).getByRole("button", { name: "Delete…" }));
    await userEvent.keyboard("y");

    expect(callArgs("run_branch_action")).toEqual([{ path: ALPHA.path, action: { kind: "delete", name: "done" } }]);
    await vi.waitFor(() =>
      expect(
        within(within(panel).getByRole("combobox", { name: "Branch" })).getAllByRole("option").map((o) => o.textContent),
      ).toEqual(["topic"]),
    );
  });

  it("drops a pending Push confirmation when a Branch Action changes the branch", async () => {
    const panel = await openAlpha();

    await userEvent.click(screen.getByRole("button", { name: "Push" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Switch" }));
    expect(screen.queryByRole("alertdialog", { name: "Confirm Push" })).not.toBeInTheDocument();
    await userEvent.keyboard("y");

    expect(callArgs("run_action")).toEqual([]);
  });

  it("keeps the delete and Push confirmations from both taking the same y", async () => {
    const panel = await openAlpha();

    await userEvent.click(within(panel).getByRole("button", { name: "Delete…" }));
    await userEvent.click(screen.getByRole("button", { name: "Push" }));
    expect(screen.queryByRole("alertdialog", { name: "Confirm Delete" })).not.toBeInTheDocument();
    await userEvent.keyboard("y");

    expect(callArgs("run_branch_action")).toEqual([]);
    expect(callArgs("run_action")).toHaveLength(1);
  });
});
