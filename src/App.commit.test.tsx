import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

import App from "./App";
import type { ChangedFile, UnfinishedMerge } from "./lib/api";
import { row } from "./test/repoList";
import { act } from "@testing-library/react";
import { backend, callArgs, focusWindow } from "./test/tauri";

const ALPHA = { path: "E:\\code\\alpha", name: "alpha" };

const changed = (path: string, change: ChangedFile["change"], staged = false): ChangedFile => ({
  path,
  origPath: null,
  change,
  staged,
  unstaged: !staged,
});

const FILES = [
  changed("src/edited.ts", "modified"),
  changed("src/new.ts", "added", true),
  changed("old.txt", "deleted"),
  changed("notes.md", "untracked"),
];

async function openAlpha(files = FILES) {
  backend({ repos: [ALPHA], changes: { [ALPHA.path]: files } });
  render(<App />);
  await userEvent.click(within(await row("alpha")).getByRole("button"));
  return screen.findByRole("list", { name: "Changed files" });
}

/** The Changed files row for `path`. */
function fileRow(list: HTMLElement, path: string) {
  return within(list).getAllByRole("listitem").find((li) => li.textContent?.includes(path))!;
}

const preview = () => screen.getByRole("contentinfo", { name: "Command Preview" });

async function openCommitDialog() {
  await openAlpha();
  await userEvent.click(await screen.findByRole("button", { name: "Commit…" }));
  return screen.getByRole("dialog", { name: "Commit" });
}

describe("Changed files", () => {
  it("lists the selected Repo's modified, added, deleted and untracked files", async () => {
    const list = await openAlpha();

    await vi.waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(4));
    expect(fileRow(list, "src/edited.ts")).toHaveTextContent(/modified/i);
    expect(fileRow(list, "src/new.ts")).toHaveTextContent(/added/i);
    expect(fileRow(list, "old.txt")).toHaveTextContent(/deleted/i);
    expect(fileRow(list, "notes.md")).toHaveTextContent(/untracked/i);
  });

  it("stages an unstaged file", async () => {
    const list = await openAlpha();
    await vi.waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(4));

    await userEvent.click(within(fileRow(list, "notes.md")).getByRole("button", { name: "Stage notes.md" }));

    expect(callArgs("run_file_action")).toEqual([
      { path: ALPHA.path, action: { kind: "stage", paths: ["notes.md"] } },
    ]);
    await vi.waitFor(() =>
      expect(within(fileRow(list, "notes.md")).getByRole("button", { name: "Unstage notes.md" })).toBeInTheDocument(),
    );
  });

  it("unstages a staged file, both sides of a rename", async () => {
    const renamed = { ...changed("moved.ts", "renamed", true), origPath: "was.ts" };
    const list = await openAlpha([renamed]);

    await userEvent.click(await within(list).findByRole("button", { name: "Unstage moved.ts" }));

    expect(callArgs("run_file_action")).toEqual([
      { path: ALPHA.path, action: { kind: "unstage", paths: ["moved.ts", "was.ts"] } },
    ]);
  });

  it("stages further edits to a staged rename by its new path only", async () => {
    const renamed = { ...changed("moved.ts", "renamed", true), origPath: "was.ts", unstaged: true };
    const list = await openAlpha([renamed]);

    await userEvent.click(await within(list).findByRole("button", { name: "Stage moved.ts" }));

    expect(callArgs("run_file_action")).toEqual([{ path: ALPHA.path, action: { kind: "stage", paths: ["moved.ts"] } }]);
  });

  it("unstages a copy without touching its source", async () => {
    const copy = { ...changed("copy.ts", "copied", true), origPath: "source.ts" };
    const list = await openAlpha([copy, changed("source.ts", "modified", true)]);

    await userEvent.click(await within(list).findByRole("button", { name: "Unstage copy.ts" }));

    expect(callArgs("run_file_action")).toEqual([{ path: ALPHA.path, action: { kind: "unstage", paths: ["copy.ts"] } }]);
  });

  it("shows the stage command in the Command Preview", async () => {
    const list = await openAlpha();

    await userEvent.hover(await within(list).findByRole("button", { name: "Stage old.txt" }));

    await vi.waitFor(() => expect(preview()).toHaveTextContent("$ git add -A -- old.txt"));
  });

  it("logs the command a file Action ran", async () => {
    const list = await openAlpha();

    await userEvent.click(await within(list).findByRole("button", { name: "Stage old.txt" }));
    await userEvent.click(screen.getByRole("button", { name: /^log/i }));

    await vi.waitFor(() =>
      expect(screen.getByRole("log", { name: "Action log" })).toHaveTextContent("$ git add -A -- old.txt"),
    );
  });
});

describe("Commit dialog", () => {
  it("shows every changed file ticked", async () => {
    const dialog = await openCommitDialog();

    const boxes = within(dialog).getAllByRole("checkbox");
    expect(boxes.map((b) => b.getAttribute("aria-label"))).toEqual(FILES.map((f) => f.path));
    for (const box of boxes) expect(box).toBeChecked();
  });

  it("keeps Commit disabled while the Commit Message is empty", async () => {
    const dialog = await openCommitDialog();
    const commit = within(dialog).getByRole("button", { name: "Commit" });
    const commitAndPush = within(dialog).getByRole("button", { name: "Commit & Push" });

    expect(commit).toBeDisabled();
    expect(commitAndPush).toBeDisabled();
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Commit Message" }), "   ");
    expect(commit).toBeDisabled();

    await userEvent.type(within(dialog).getByRole("textbox", { name: "Commit Message" }), "Fix it");
    expect(commit).toBeEnabled();
    expect(commitAndPush).toBeEnabled();
  });

  it("commits only the ticked files with the Commit Message", async () => {
    const dialog = await openCommitDialog();

    await userEvent.click(within(dialog).getByRole("checkbox", { name: "notes.md" }));
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Commit Message" }), "Fix it");
    await userEvent.click(within(dialog).getByRole("button", { name: "Commit" }));

    expect(callArgs("run_file_action")).toEqual([
      {
        path: ALPHA.path,
        action: { kind: "commit", paths: ["src/edited.ts", "src/new.ts", "old.txt"], untracked: [], message: "Fix it" },
      },
    ]);
    await vi.waitFor(() => expect(screen.queryByRole("dialog", { name: "Commit" })).not.toBeInTheDocument());
    const list = screen.getByRole("list", { name: "Changed files" });
    await vi.waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(1));
  });

  it("adds a ticked untracked file before committing it", async () => {
    const dialog = await openCommitDialog();

    await userEvent.type(within(dialog).getByRole("textbox", { name: "Commit Message" }), "Fix it");
    await userEvent.click(within(dialog).getByRole("button", { name: "Commit" }));

    expect(callArgs("run_file_action")).toEqual([
      {
        path: ALPHA.path,
        action: { kind: "commit", paths: FILES.map((f) => f.path), untracked: ["notes.md"], message: "Fix it" },
      },
    ]);
  });

  it("starts a conflicted file unticked", async () => {
    await openAlpha([changed("clash.ts", "conflicted"), changed("fine.ts", "modified")]);
    await userEvent.click(await screen.findByRole("button", { name: "Commit…" }));
    const dialog = screen.getByRole("dialog", { name: "Commit" });

    expect(within(dialog).getByRole("checkbox", { name: "clash.ts" })).not.toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: "fine.ts" })).toBeChecked();
  });

  it("shows the commit's commands in the Command Preview as the message is typed", async () => {
    const dialog = await openCommitDialog();

    await userEvent.type(within(dialog).getByRole("textbox", { name: "Commit Message" }), "Fix it");

    const paths = FILES.map((f) => f.path).join(" ");
    await vi.waitFor(() => expect(preview()).toHaveTextContent(`$ git commit -m "Fix it" -- ${paths}`));
    expect(preview()).toHaveTextContent("$ git add -- notes.md");
  });

  it("previews the push too when pointing at Commit & Push", async () => {
    const dialog = await openCommitDialog();
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Commit Message" }), "Fix it");

    await userEvent.hover(within(dialog).getByRole("button", { name: "Commit & Push" }));

    await vi.waitFor(() => expect(preview()).toHaveTextContent("$ git push"));
    expect(preview()).toHaveTextContent('$ git commit -m "Fix it"');
  });

  it("Commit & Push commits, then asks before pushing", async () => {
    const dialog = await openCommitDialog();
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Commit Message" }), "Fix it");

    await userEvent.click(within(dialog).getByRole("button", { name: "Commit & Push" }));

    const confirm = await screen.findByRole("alertdialog", { name: "Confirm Push" });
    expect(callArgs("run_file_action")).toHaveLength(1);
    expect(callArgs("run_action")).toEqual([]);

    await userEvent.click(within(confirm).getByRole("button", { name: /yes/i }));

    await vi.waitFor(() =>
      expect(callArgs("run_action")).toEqual([{ path: ALPHA.path, action: "push", userTriggered: true }]),
    );
  });

  it("cancels an unanswered Push confirmation, so typing y in the message never pushes", async () => {
    await openAlpha();
    await userEvent.click(await screen.findByRole("button", { name: "Push" }));
    expect(screen.getByRole("alertdialog", { name: "Confirm Push" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Commit…" }));
    const dialog = screen.getByRole("dialog", { name: "Commit" });
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Commit Message" }), "yes");

    expect(screen.queryByRole("alertdialog", { name: "Confirm Push" })).not.toBeInTheDocument();
    expect(callArgs("run_action")).toEqual([]);
    expect(within(dialog).getByRole("textbox", { name: "Commit Message" })).toHaveValue("yes");
  });

  it("never takes y typed into the Repo filter as answering a Push confirmation", async () => {
    await openAlpha();
    await userEvent.click(await screen.findByRole("button", { name: "Push" }));

    const filter = screen.getByRole("searchbox", { name: "Filter Repos" });
    await userEvent.type(filter, "y");
    await userEvent.keyboard("{Escape}");

    expect(filter).toHaveValue("y");
    expect(callArgs("run_action")).toEqual([]);
    expect(screen.getByRole("alertdialog", { name: "Confirm Push" })).toBeInTheDocument();
  });

  it("won't commit a rename while a new file at its old path is left out", async () => {
    const renamed = { ...changed("b.txt", "renamed", true), origPath: "a.txt" };
    await openAlpha([renamed, changed("a.txt", "untracked")]);
    await userEvent.click(await screen.findByRole("button", { name: "Commit…" }));
    const dialog = screen.getByRole("dialog", { name: "Commit" });
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Commit Message" }), "Move");

    await userEvent.click(within(dialog).getByRole("checkbox", { name: "a.txt" }));

    expect(within(dialog).getByRole("button", { name: "Commit" })).toBeDisabled();
    expect(dialog).toHaveTextContent(/b\.txt was renamed from a\.txt/);

    await userEvent.click(within(dialog).getByRole("checkbox", { name: "a.txt" }));
    expect(within(dialog).getByRole("button", { name: "Commit" })).toBeEnabled();
  });

  it("takes the Repo view behind it out of reach while open", async () => {
    await openCommitDialog();
    expect(screen.getByRole("main")).toHaveAttribute("inert");

    await userEvent.click(within(screen.getByRole("dialog", { name: "Commit" })).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("main")).not.toHaveAttribute("inert");
  });

  it("leaves Settings usable when opened over the dialog", async () => {
    await openCommitDialog();

    await userEvent.click(screen.getByRole("button", { name: "Settings" }));

    expect(screen.queryByRole("dialog", { name: "Commit" })).not.toBeInTheDocument();
    expect(screen.getByRole("main")).not.toHaveAttribute("inert");
  });

  it("closes on Cancel without committing", async () => {
    const dialog = await openCommitDialog();

    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog", { name: "Commit" })).not.toBeInTheDocument();
    expect(callArgs("run_file_action")).toEqual([]);
  });
});

describe("Commit dialog during an Unfinished Merge", () => {
  const MERGE_FILES = [changed("src/edited.ts", "modified", true), changed("notes.md", "untracked")];

  async function openFinishDialog(files = MERGE_FILES, kind: UnfinishedMerge["kind"] = "merge", queued = false) {
    backend({
      repos: [ALPHA],
      changes: { [ALPHA.path]: files },
      unfinished: { [ALPHA.path]: { kind, commit: "c0ffee", message: "Merge branch 'side'", queued } },
    });
    render(<App />);
    await userEvent.click(within(await row("alpha")).getByRole("button"));
    await userEvent.click(await screen.findByRole("button", { name: "Commit…" }));
    return screen.getByRole("dialog", { name: "Commit" });
  }

  it("says which kind is in progress", async () => {
    const dialog = await openFinishDialog(MERGE_FILES, "cherryPick");

    expect(dialog).toHaveTextContent(/a cherry-pick is in progress/i);
  });

  it("includes every changed file, none can be left out", async () => {
    const dialog = await openFinishDialog();

    for (const box of within(dialog).getAllByRole("checkbox")) {
      expect(box).toBeChecked();
      expect(box).toBeDisabled();
    }
  });

  it("starts with git's prepared Commit Message, which can be edited", async () => {
    const dialog = await openFinishDialog();
    const message = within(dialog).getByRole("textbox", { name: "Commit Message" });

    expect(message).toHaveValue("Merge branch 'side'");
    await userEvent.type(message, " into main");
    expect(message).toHaveValue("Merge branch 'side' into main");
  });

  it("won't commit while a file is still conflicted, saying why", async () => {
    const dialog = await openFinishDialog([changed("clash.ts", "conflicted"), ...MERGE_FILES]);

    expect(within(dialog).getByRole("button", { name: "Commit" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Commit & Push" })).toBeDisabled();
    expect(dialog).toHaveTextContent(/clash\.ts is still conflicted/i);
  });

  it("finishes the merge, staging what isn't staged yet, then asks before pushing", async () => {
    const dialog = await openFinishDialog();

    await userEvent.click(within(dialog).getByRole("button", { name: "Commit & Push" }));

    expect(callArgs("run_file_action")).toEqual([
      {
        path: ALPHA.path,
        action: { kind: "finish", merge: "merge", stage: ["notes.md"], message: "Merge branch 'side'", queued: false },
      },
    ]);
    const confirm = await screen.findByRole("alertdialog", { name: "Confirm Push" });
    expect(screen.queryByRole("dialog", { name: "Commit" })).not.toBeInTheDocument();
    expect(callArgs("run_action")).toEqual([]);
    await userEvent.click(within(confirm).getByRole("button", { name: /yes/i }));
    await vi.waitFor(() => expect(callArgs("run_action")).toHaveLength(1));
  });

  it("shows each command of finishing in the Command Preview and the log", async () => {
    const dialog = await openFinishDialog();

    await vi.waitFor(() => expect(preview()).toHaveTextContent("$ git add -A -- notes.md"));
    expect(preview()).toHaveTextContent(`$ git commit -m "Merge branch 'side'"`);

    await userEvent.click(within(dialog).getByRole("button", { name: "Commit" }));
    await userEvent.click(screen.getByRole("button", { name: /^log/i }));
    const log = screen.getByRole("log", { name: "Action log" });
    await vi.waitFor(() => expect(log).toHaveTextContent(`$ git commit -m "Merge branch 'side'"`));
    expect(log).toHaveTextContent("$ git add -A -- notes.md");
  });

  it("carries on with the commits queued after this one, saying so", async () => {
    const dialog = await openFinishDialog(MERGE_FILES, "cherryPick", true);

    expect(dialog).toHaveTextContent(/then carries on with the commits queued after it/i);
    await vi.waitFor(() => expect(preview()).toHaveTextContent("$ git cherry-pick --continue"));

    await userEvent.click(within(dialog).getByRole("button", { name: /^abort cherry-pick/i }));
    expect(dialog).toHaveTextContent(/every queued commit/i);
  });

  it("starts afresh with git's next prepared message when a queued commit is under way", async () => {
    const files = [changed("clash.ts", "conflicted")];
    const state = backend({
      repos: [ALPHA],
      changes: { [ALPHA.path]: files },
      unfinished: { [ALPHA.path]: { kind: "cherryPick", commit: "aaa111", message: "First pick", queued: true } },
    });
    render(<App />);
    await userEvent.click(within(await row("alpha")).getByRole("button"));
    await userEvent.click(await screen.findByRole("button", { name: "Commit…" }));
    const message = () =>
      within(screen.getByRole("dialog", { name: "Commit" })).getByRole("textbox", { name: "Commit Message" });
    expect(message()).toHaveValue("First pick");

    // Finishing the first pick went through, and carrying on stopped at the next one.
    state.changes[ALPHA.path] = [changed("other.ts", "conflicted")];
    state.unfinished[ALPHA.path] = { kind: "cherryPick", commit: "bbb222", message: "Second pick", queued: false };
    act(() => focusWindow());

    await vi.waitFor(() => expect(message()).toHaveValue("Second pick"));
  });

  it("offers no Skip during a merge", async () => {
    const dialog = await openFinishDialog();

    expect(within(dialog).queryByRole("button", { name: /skip/i })).not.toBeInTheDocument();
  });

  it("skips the commit under way only once confirmed, saying queued commits carry on", async () => {
    const dialog = await openFinishDialog(MERGE_FILES, "cherryPick", true);

    const skip = within(dialog).getByRole("button", { name: "Skip this commit…" });
    await userEvent.hover(skip);
    await vi.waitFor(() => expect(preview()).toHaveTextContent("$ git cherry-pick --skip"));
    await userEvent.click(skip);
    const confirm = within(dialog).getByRole("alertdialog", { name: "Confirm Skip" });
    expect(confirm).toHaveTextContent(/won't be applied/i);
    expect(confirm).toHaveTextContent(/the commits queued after it carry on/i);
    expect(callArgs("run_file_action")).toEqual([]);

    await userEvent.click(within(confirm).getByRole("button", { name: "No" }));
    expect(within(dialog).queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(callArgs("run_file_action")).toEqual([]);

    await userEvent.click(within(dialog).getByRole("button", { name: "Skip this commit…" }));
    await userEvent.click(within(dialog).getByRole("button", { name: /yes, skip/i }));

    expect(callArgs("run_file_action")).toEqual([{ path: ALPHA.path, action: { kind: "skip", merge: "cherryPick" } }]);
    await vi.waitFor(() => expect(screen.queryByRole("dialog", { name: "Commit" })).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: /^log/i }));
    expect(screen.getByRole("log", { name: "Action log" })).toHaveTextContent("$ git cherry-pick --skip");
  });

  it("says skipping a lone commit ends the revert", async () => {
    const dialog = await openFinishDialog(MERGE_FILES, "revert");

    await userEvent.click(within(dialog).getByRole("button", { name: "Skip this commit…" }));

    expect(within(dialog).getByRole("alertdialog", { name: "Confirm Skip" })).toHaveTextContent(/ends the revert/i);
  });

  it("points to Skip when nothing is left to commit, rather than letting Commit fail", async () => {
    const dialog = await openFinishDialog([], "cherryPick", true);

    expect(dialog).toHaveTextContent(/nothing is left to commit/i);
    expect(dialog).toHaveTextContent(/skip this commit to carry on with the commits queued after it/i);
    expect(within(dialog).getByRole("button", { name: "Commit" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Commit & Push" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Skip this commit…" })).toBeEnabled();
  });

  it("still finishes a merge with nothing left to commit, as git records the merge", async () => {
    const dialog = await openFinishDialog([]);

    expect(dialog).not.toHaveTextContent(/nothing is left to commit/i);
    expect(within(dialog).getByRole("button", { name: "Commit" })).toBeEnabled();
  });

  it("starts afresh with the next queued commit when skipping stops at its conflict", async () => {
    backend({
      repos: [ALPHA],
      changes: { [ALPHA.path]: [] },
      unfinished: { [ALPHA.path]: { kind: "cherryPick", commit: "aaa111", message: "First pick", queued: true } },
      skipStopsAt: {
        [ALPHA.path]: {
          unfinished: { kind: "cherryPick", commit: "bbb222", message: "Second pick", queued: false },
          files: [changed("other.ts", "conflicted")],
        },
      },
    });
    render(<App />);
    await userEvent.click(within(await row("alpha")).getByRole("button"));
    await userEvent.click(await screen.findByRole("button", { name: "Commit…" }));
    const dialog = () => screen.getByRole("dialog", { name: "Commit" });

    await userEvent.click(within(dialog()).getByRole("button", { name: "Skip this commit…" }));
    await userEvent.click(within(dialog()).getByRole("button", { name: /yes, skip/i }));

    await vi.waitFor(() =>
      expect(within(dialog()).getByRole("textbox", { name: "Commit Message" })).toHaveValue("Second pick"),
    );
    expect(dialog()).toHaveTextContent(/other\.ts is still conflicted/i);
  });

  it("aborts only once confirmed", async () => {
    const dialog = await openFinishDialog(MERGE_FILES, "revert");

    const abort = within(dialog).getByRole("button", { name: "Abort revert…" });
    await userEvent.hover(abort);
    await vi.waitFor(() => expect(preview()).toHaveTextContent("$ git revert --abort"));
    await userEvent.click(abort);
    expect(callArgs("run_file_action")).toEqual([]);

    await userEvent.click(within(dialog).getByRole("button", { name: /yes, abort/i }));

    expect(callArgs("run_file_action")).toEqual([{ path: ALPHA.path, action: { kind: "abort", merge: "revert" } }]);
    await vi.waitFor(() => expect(screen.queryByRole("dialog", { name: "Commit" })).not.toBeInTheDocument());
  });
});
