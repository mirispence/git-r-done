import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

import App from "./App";
import type { RepoStatus } from "./lib/api";
import { row } from "./test/repoList";
import { backend, callArgs, type HistoryResult } from "./test/tauri";

const ALPHA = { path: "E:\\code\\alpha", name: "alpha" };
const BETA = { path: "E:\\code\\beta", name: "beta" };

const DIRTY_MAIN: RepoStatus = { head: { kind: "branch", name: "main" }, dirty: true, upstream: null };

const LOG_OUTPUT = "abc1234\tMiri\t2 hours ago\tAdd history\ndef5678\tSam\t3 days ago\tFirst commit";

const preview = () => screen.getByRole("contentinfo", { name: "Command Preview" });

async function openAlpha({ dirty = false, history = {} as Partial<Record<string, HistoryResult>> } = {}) {
  backend({
    repos: [ALPHA, BETA],
    statuses: dirty ? { [ALPHA.path]: DIRTY_MAIN } : {},
    history: { [ALPHA.path]: history },
  });
  render(<App />);
  await userEvent.click(within(await row("alpha")).getByRole("button"));
  const panel = await screen.findByRole("region", { name: "History" });
  await vi.waitFor(() => expect(within(panel).getByRole("button", { name: "Show log" })).toBeEnabled());
  return panel;
}

describe("History Actions", () => {
  it("lists the last commits from a Log, showing its command in the Command Preview", async () => {
    const panel = await openAlpha({ history: { log: { ok: true, output: LOG_OUTPUT, explanation: null } } });

    await userEvent.hover(within(panel).getByRole("button", { name: "Show log" }));
    await vi.waitFor(() =>
      expect(preview()).toHaveTextContent("$ git log --max-count=20 '--format=%h%x09%an%x09%ar%x09%s'"),
    );
    await userEvent.click(within(panel).getByRole("button", { name: "Show log" }));

    expect(callArgs("run_history_action")).toEqual([{ path: ALPHA.path, action: { kind: "log", count: 20 } }]);
    const commits = await within(panel).findAllByRole("listitem");
    expect(commits.map((c) => c.textContent)).toEqual([
      "abc1234Add historyMiri2 hours ago",
      "def5678First commitSam3 days ago",
    ]);
  });

  it("never shows one Repo's commits for another", async () => {
    const panel = await openAlpha({ history: { log: { ok: true, output: LOG_OUTPUT, explanation: null } } });
    await userEvent.click(within(panel).getByRole("button", { name: "Show log" }));
    await within(panel).findByRole("list", { name: "Commits" });

    await userEvent.click(within(await row("beta")).getByRole("button"));

    const beta = await screen.findByRole("region", { name: "History" });
    expect(within(beta).queryByRole("list", { name: "Commits" })).not.toBeInTheDocument();
  });

  it("stashes uncommitted changes, and offers nothing to stash on a clean Repo", async () => {
    const panel = await openAlpha({ dirty: true });

    await userEvent.hover(within(panel).getByRole("button", { name: "Stash" }));
    await vi.waitFor(() => expect(preview()).toHaveTextContent("$ git stash push --include-untracked"));
    await userEvent.click(within(panel).getByRole("button", { name: "Stash" }));

    expect(callArgs("run_history_action")).toEqual([{ path: ALPHA.path, action: { kind: "stash" } }]);
  });

  it("disables Stash when there are no uncommitted changes", async () => {
    const panel = await openAlpha();

    expect(within(panel).getByRole("button", { name: "Stash" })).toBeDisabled();
  });

  it("pops the stash, showing its command in the Command Preview", async () => {
    const panel = await openAlpha();

    await userEvent.hover(within(panel).getByRole("button", { name: "Stash pop" }));
    await vi.waitFor(() => expect(preview()).toHaveTextContent("$ git stash pop"));
    await userEvent.click(within(panel).getByRole("button", { name: "Stash pop" }));

    expect(callArgs("run_history_action")).toEqual([{ path: ALPHA.path, action: { kind: "stashPop" } }]);
    expect(within(panel).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("reports a conflicting stash pop clearly, and shows the conflicted files", async () => {
    const explanation = "The stash conflicts with your changes in file.txt. The stash was kept, not dropped.";
    const panel = await openAlpha({
      history: {
        stashPop: {
          ok: false,
          output: "CONFLICT (content): Merge conflict in file.txt",
          explanation,
          changes: [{ path: "file.txt", origPath: null, change: "conflicted", staged: false, unstaged: true }],
        },
      },
    });

    await userEvent.click(within(panel).getByRole("button", { name: "Stash pop" }));

    expect(await within(panel).findByRole("alert")).toHaveTextContent(explanation);
    expect(screen.getByRole("log", { name: "Action log" })).toHaveTextContent(explanation);
    const changes = await screen.findByRole("list", { name: "Changed files" });
    expect(changes).toHaveTextContent("file.txt");
    expect(changes).toHaveTextContent("conflicted");
  });
});
