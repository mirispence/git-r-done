import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

import App from "./App";
import type { ChangedFile, RepoStatus } from "./lib/api";
import { row } from "./test/repoList";
import { backend, callArgs, invoke, type FakePr } from "./test/tauri";

const ALPHA = { path: "E:\\code\\alpha", name: "alpha" };

const ON_TASK: RepoStatus = { head: { kind: "branch", name: "9-pr-flow" }, dirty: false, upstream: null };
const DIRTY_TASK: RepoStatus = { ...ON_TASK, dirty: true };
const PR_URL = "https://github.com/someone/alpha/pull/12";
const FILE: ChangedFile = { path: "a.txt", origPath: null, change: "modified", staged: false, unstaged: true };

const preview = () => screen.getByRole("contentinfo", { name: "Command Preview" });

async function openAlpha({ status, pr = {}, changes = [] as ChangedFile[] }: { status?: RepoStatus; pr?: FakePr; changes?: ChangedFile[] } = {}) {
  backend({
    repos: [ALPHA],
    statuses: status ? { [ALPHA.path]: status } : {},
    pr: { [ALPHA.path]: { mainBranch: "main", latestCommit: "Add the PR flow", url: PR_URL, ...pr } },
    changes: { [ALPHA.path]: changes },
  });
  render(<App />);
  await userEvent.click(within(await row("alpha")).getByRole("button"));
  const panel = await screen.findByRole("region", { name: "Pull Requests" });
  await vi.waitFor(() => expect(within(panel).getByRole("button", { name: /Back to main/ })).toBeEnabled());
  return panel;
}

describe("PR flow", () => {
  it("starts a Task Branch off the pulled Main Branch, previewing every step", async () => {
    const panel = await openAlpha();

    await userEvent.type(within(panel).getByRole("spinbutton", { name: "Issue number" }), "9");
    await userEvent.type(within(panel).getByRole("textbox", { name: "Short name" }), "PR flow");
    await userEvent.hover(within(panel).getByRole("button", { name: "Start Task Branch" }));
    await vi.waitFor(() =>
      expect(preview()).toHaveTextContent("$ git switch main$ git pull --ff-only$ git switch -c 9-pr-flow"),
    );
    await userEvent.click(within(panel).getByRole("button", { name: "Start Task Branch" }));

    expect(callArgs("run_pr_action")).toEqual([
      { path: ALPHA.path, action: { kind: "startTaskBranch", issue: 9, name: "PR flow" } },
    ]);
    await vi.waitFor(() => expect(within(panel).getByRole("textbox", { name: "Short name" })).toHaveValue(""));
  });

  it("starts a Task Branch with no issue number", async () => {
    const panel = await openAlpha();

    await userEvent.type(within(panel).getByRole("textbox", { name: "Short name" }), "tidy up");
    await userEvent.click(within(panel).getByRole("button", { name: "Start Task Branch" }));

    expect(callArgs("run_pr_action")).toEqual([
      { path: ALPHA.path, action: { kind: "startTaskBranch", issue: null, name: "tidy up" } },
    ]);
  });

  it("opens a PR titled with the latest Commit Message, both editable first, and shows its link", async () => {
    const panel = await openAlpha({ status: ON_TASK });

    await userEvent.click(within(panel).getByRole("button", { name: "Open PR…" }));
    const title = await within(panel).findByRole("textbox", { name: "PR title" });
    const body = within(panel).getByRole("textbox", { name: "PR body" });
    await vi.waitFor(() => expect(title).toHaveValue("Add the PR flow"));
    expect(body).toHaveValue("");
    await userEvent.clear(title);
    await userEvent.type(title, "PR flow");
    await userEvent.type(body, "Closes #9");
    await userEvent.hover(within(panel).getByRole("button", { name: "Push & Open PR" }));
    await vi.waitFor(() =>
      expect(preview()).toHaveTextContent(
        "$ git push --set-upstream origin HEAD$ gh pr create --base main --title 'PR flow' --body 'Closes #9'",
      ),
    );
    await userEvent.click(within(panel).getByRole("button", { name: "Push & Open PR" }));

    expect(callArgs("run_pr_action")).toEqual([
      { path: ALPHA.path, action: { kind: "openPr", title: "PR flow", body: "Closes #9" } },
    ]);
    expect(await within(panel).findByRole("link", { name: PR_URL })).toHaveAttribute("href", PR_URL);
    expect(within(panel).queryByRole("textbox", { name: "PR title" })).not.toBeInTheDocument();
  });

  it("never clears another Repo's PR draft when a PR finishes late", async () => {
    const BETA = { path: "E:\\code\\beta", name: "beta" };
    backend({
      repos: [ALPHA, BETA],
      statuses: { [ALPHA.path]: ON_TASK, [BETA.path]: ON_TASK },
      pr: { [ALPHA.path]: { url: PR_URL, latestCommit: "alpha work" }, [BETA.path]: { latestCommit: "beta work" } },
    });
    // Alpha's PR is held open until released.
    const fake = invoke.getMockImplementation()!;
    let release = () => {};
    invoke.mockImplementation(async (command: string, args?: { path: string }) => {
      if (command === "run_pr_action" && args?.path === ALPHA.path) await new Promise<void>((r) => (release = r));
      return fake(command, args);
    });
    render(<App />);
    await userEvent.click(within(await row("alpha")).getByRole("button"));
    let panel = await screen.findByRole("region", { name: "Pull Requests" });
    await vi.waitFor(() => expect(within(panel).getByRole("button", { name: "Open PR…" })).toBeEnabled());
    await userEvent.click(within(panel).getByRole("button", { name: "Open PR…" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Push & Open PR" }));

    await userEvent.click(within(await row("beta")).getByRole("button"));
    panel = await screen.findByRole("region", { name: "Pull Requests" });
    await vi.waitFor(() => expect(within(panel).getByRole("button", { name: "Open PR…" })).toBeEnabled());
    await userEvent.click(within(panel).getByRole("button", { name: "Open PR…" }));
    release();

    await vi.waitFor(() => expect(callArgs("run_pr_action")).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(within(panel).getByRole("textbox", { name: "PR title" })).toHaveValue("beta work");
  });

  it("asks before taking uncommitted changes to the Main Branch, and runs nothing on cancel", async () => {
    const panel = await openAlpha({ status: DIRTY_TASK });

    await userEvent.click(within(panel).getByRole("button", { name: "Back to main and pull" }));
    const ask = within(panel).getByRole("alertdialog", { name: "Uncommitted changes" });
    await userEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(callArgs("run_pr_action")).toEqual([]);

    await userEvent.type(within(panel).getByRole("textbox", { name: "Short name" }), "next");
    await userEvent.click(within(panel).getByRole("button", { name: "Start Task Branch" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Take them along" }));
    expect(callArgs("run_pr_action")).toEqual([
      { path: ALPHA.path, action: { kind: "startTaskBranch", issue: null, name: "next" } },
    ]);
  });

  it("won't open a PR from the Main Branch", async () => {
    const panel = await openAlpha();

    expect(within(panel).getByRole("button", { name: "Open PR…" })).toBeDisabled();
  });

  it("commits from the Commit dialog, then offers the PR titled with that Commit Message", async () => {
    const panel = await openAlpha({ status: DIRTY_TASK, changes: [FILE] });

    await userEvent.click(await screen.findByRole("button", { name: "Commit…" }));
    const dialog = await screen.findByRole("dialog", { name: "Commit" });
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Commit Message" }), "Fix the log{Enter}More detail");
    await userEvent.click(within(dialog).getByRole("button", { name: "Commit, Push & Open PR…" }));

    expect(callArgs("run_file_action")).toHaveLength(1);
    await vi.waitFor(() => expect(screen.queryByRole("dialog", { name: "Commit" })).not.toBeInTheDocument());
    expect(within(panel).getByRole("textbox", { name: "PR title" })).toHaveValue("Fix the log");
    expect(callArgs("run_pr_action")).toEqual([]);
  });

  it("goes back to the Main Branch and pulls", async () => {
    const panel = await openAlpha({ status: ON_TASK });

    await userEvent.hover(within(panel).getByRole("button", { name: "Back to main and pull" }));
    await vi.waitFor(() => expect(preview()).toHaveTextContent("$ git switch main$ git pull --ff-only"));
    await userEvent.click(within(panel).getByRole("button", { name: "Back to main and pull" }));

    expect(callArgs("run_pr_action")).toEqual([{ path: ALPHA.path, action: { kind: "backToMain" } }]);
  });

  it("explains that a Repo with no Main Branch can't use the PR flow", async () => {
    backend({ repos: [ALPHA], pr: { [ALPHA.path]: { mainBranch: null, latestCommit: null } } });
    render(<App />);
    await userEvent.click(within(await row("alpha")).getByRole("button"));
    const panel = await screen.findByRole("region", { name: "Pull Requests" });

    expect(await within(panel).findByText(/no Main Branch/)).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Start Task Branch" })).toBeDisabled();
  });
});
