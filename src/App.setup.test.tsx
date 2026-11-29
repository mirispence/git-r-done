import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

import App from "./App";
import { sanitizeRepoName, type SetupChecks } from "./lib/api";
import { row } from "./test/repoList";
import { backend, callArgs, calls, fakeGithubCheck, open } from "./test/tauri";

const FOLDER = "E:\\code\\My App";
const ALPHA = { path: "E:\\code\\alpha", name: "alpha" };

const FACTS = {
  isRepo: false,
  hasCommits: false,
  branch: null,
  dirty: false,
  origin: null,
  hasGitignore: false,
  envIgnored: false,
  projectTypes: [],
  largeFiles: [],
};

function checks(change: Partial<SetupChecks> = {}): SetupChecks {
  return {
    folder: FOLDER,
    name: "My-App",
    owner: "someone",
    checks: [
      { level: "ok", text: "git and gh are on PATH" },
      { level: "info", text: "Not a git repository yet; Setup will initialise it on branch main" },
      { level: "warn", text: "Files over 100 MB that GitHub will reject:\n  video.mp4 (120 MB)" },
    ],
    facts: FACTS,
    github: fakeGithubCheck("someone", "My-App"),
    runs: [
      { command: "git --version", ok: true, output: "git version 2.50.0", explanation: null },
      { command: "gh --version", ok: true, output: "gh version 2.90.0", explanation: null },
    ],
    ...change,
  };
}

/** Opens the Setup checks of FOLDER, whose checks are `found`. */
async function setUp(found: SetupChecks | null = checks(), extra: Parameters<typeof backend>[0] = {}) {
  backend({ setup: found ? { [FOLDER]: found } : {}, ...extra });
  open.mockResolvedValue(FOLDER);
  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name: "Set Up Folder…" }));
  return screen.findByRole("region", { name: "Setup" });
}

function levels(list: HTMLElement) {
  return within(list)
    .getAllByRole("listitem")
    .map((li) => [li.dataset.level, li.textContent]);
}

describe("Setup checks", () => {
  it("picks a folder and shows each check with its level", async () => {
    const panel = await setUp();

    const list = await within(panel).findByRole("list", { name: "Setup checks" });
    expect(levels(list)).toEqual([
      ["ok", "git and gh are on PATH"],
      ["info", "Not a git repository yet; Setup will initialise it on branch main"],
      ["warn", "Files over 100 MB that GitHub will reject:\n  video.mp4 (120 MB)"],
    ]);
    expect(within(list).getAllByRole("img").map((i) => i.getAttribute("aria-label"))).toEqual(["OK", "Info", "Warning"]);
    expect(within(panel).getByText(FOLDER)).toBeInTheDocument();
    expect(callArgs("setup_checks")).toEqual([{ path: FOLDER }]);
    expect(within(panel).queryByText(/can't run/)).not.toBeInTheDocument();
  });

  it("does nothing when the folder picker is cancelled", async () => {
    backend();
    open.mockResolvedValue(null);
    render(<App />);

    await userEvent.click(await screen.findByRole("button", { name: "Set Up Folder…" }));

    expect(screen.queryByRole("region", { name: "Setup" })).not.toBeInTheDocument();
    expect(calls("setup_checks")).toBe(0);
  });

  it("shows whether the suggested repository name is free on GitHub", async () => {
    const panel = await setUp();

    expect(await within(panel).findByRole("textbox", { name: "Repository name" })).toHaveValue("My-App");
    const github = within(panel).getByRole("list", { name: "GitHub check" });
    expect(levels(github)).toEqual([["ok", "someone/My-App doesn't exist on GitHub yet; Setup will create it"]]);
  });

  it("marks blocking errors as preventing Setup from running", async () => {
    const panel = await setUp(
      checks({
        checks: [
          { level: "ok", text: "git and gh are on PATH" },
          { level: "error", text: "The folder is inside another repository (E:\\code). Choose a different folder." },
        ],
        facts: null,
        github: null,
      }),
    );

    expect(await within(panel).findByText("Setup can't run until the blocking problems below are fixed.")).toBeInTheDocument();
    const blocking = within(panel).getAllByRole("listitem").filter((li) => li.dataset.level === "error");
    expect(blocking).toHaveLength(1);
    expect(blocking[0]).toHaveTextContent("Blocking");
    expect(within(blocking[0]).getByRole("img", { name: "Error" })).toBeInTheDocument();
    expect(within(panel).queryByRole("textbox", { name: "Repository name" })).not.toBeInTheDocument();
  });

  it("re-checks GitHub once the edited name has paused, sanitizing it as typed", async () => {
    const panel = await setUp(checks(), { githubRepos: ["someone/taken-name"] });
    const input = await within(panel).findByRole("textbox", { name: "Repository name" });

    await userEvent.clear(input);
    await userEvent.type(input, "taken name!");

    expect(input).toHaveValue("taken-name");
    const github = within(panel).getByRole("list", { name: "GitHub check" });
    expect(github).toHaveTextContent("Checking GitHub for someone/taken-name…");
    await vi.waitFor(() =>
      expect(levels(github)).toEqual([
        ["warn", "someone/taken-name already exists on GitHub (https://github.com/someone/taken-name)"],
      ]),
    );
    expect(callArgs("setup_github_check")).toEqual([{ path: FOLDER, owner: "someone", name: "taken-name" }]);
  });

  it("blocks Setup while the repository name is empty", async () => {
    const panel = await setUp();
    const input = await within(panel).findByRole("textbox", { name: "Repository name" });

    await userEvent.clear(input);

    await vi.waitFor(() =>
      expect(within(panel).getByText("Setup can't run until the blocking problems below are fixed.")).toBeInTheDocument(),
    );
    expect(within(panel).getByRole("list", { name: "GitHub check" })).toHaveTextContent("Blocking");
  });

  it("asks nothing of GitHub when origin is already set", async () => {
    const panel = await setUp(
      checks({ facts: { ...FACTS, isRepo: true, origin: "https://github.com/someone/x.git" }, github: null }),
    );

    await within(panel).findByRole("list", { name: "Setup checks" });
    expect(within(panel).queryByRole("textbox", { name: "Repository name" })).not.toBeInTheDocument();
    expect(calls("setup_github_check")).toBe(0);
  });

  it("puts every command the checks ran in the log", async () => {
    const panel = await setUp();
    const input = await within(panel).findByRole("textbox", { name: "Repository name" });
    await userEvent.type(input, "2");
    await vi.waitFor(() => expect(calls("setup_github_check")).toBe(1));

    await userEvent.click(screen.getByRole("button", { name: /^Log/ }));

    const log = await screen.findByRole("log", { name: "Action log" });
    await vi.waitFor(() =>
      expect(
        Array.from(log.querySelectorAll("p.flex > span:nth-child(2)")).map((s) => s.textContent),
      ).toEqual([
        "$ git --version",
        "$ gh --version",
        "$ gh repo view someone/My-App --json url --jq .url",
        "$ gh repo view someone/My-App2 --json url --jq .url",
      ]),
    );
    expect(within(log).getAllByText("My App")).toHaveLength(4);
  });

  it("runs the checks again on Check again, keeping an edited name", async () => {
    const panel = await setUp();
    const input = await within(panel).findByRole("textbox", { name: "Repository name" });
    await userEvent.type(input, "-x");

    await userEvent.click(within(panel).getByRole("button", { name: "Check again" }));

    await vi.waitFor(() => expect(calls("setup_checks")).toBe(2));
    expect(await within(panel).findByRole("textbox", { name: "Repository name" })).toHaveValue("My-App-x");
  });

  it("explains a folder that can't be checked", async () => {
    const panel = await setUp(null);

    expect(await within(panel).findByRole("alert")).toHaveTextContent(`${FOLDER} is not a folder`);
  });

  it("closes when a Repo is selected", async () => {
    await setUp(checks(), { repos: [ALPHA] });

    await userEvent.click(within(await row("alpha")).getByRole("button"));

    expect(screen.queryByRole("region", { name: "Setup" })).not.toBeInTheDocument();
    expect(screen.getByText(ALPHA.path)).toBeInTheDocument();
  });
});

describe("sanitizeRepoName", () => {
  it("turns whitespace into - and drops anything GitHub won't take", () => {
    expect(sanitizeRepoName("My Project")).toBe("My-Project");
    expect(sanitizeRepoName("café_v2.0 (old)")).toBe("caf_v2.0-old");
    expect(sanitizeRepoName("a\tb")).toBe("a-b");
    expect(sanitizeRepoName("!!!")).toBe("");
  });
});
