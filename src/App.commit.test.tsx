import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

import App from "./App";
import type { ChangedFile } from "./lib/api";
import { row } from "./test/repoList";
import { backend, callArgs } from "./test/tauri";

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
