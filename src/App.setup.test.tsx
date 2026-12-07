import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

import App from "./App";
import { sanitizeRepoName, type SetupChecks } from "./lib/api";
import { listedNames, row } from "./test/repoList";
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
    login: "someone",
    private: true,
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

/** The Command Preview's lines. */
function previewed() {
  return Array.from(screen.getByRole("contentinfo", { name: "Command Preview" }).querySelectorAll("p")).map(
    (p) => p.textContent,
  );
}

/** Answers nothing more, and opens the plan for confirmation. */
async function reviewPlan(panel: HTMLElement) {
  const review = await within(panel).findByRole("button", { name: "Review plan…" });
  await vi.waitFor(() => expect(review).toBeEnabled());
  await userEvent.click(review);
  return within(panel).findByRole("region", { name: "Setup plan" });
}

const REPO_FACTS = { ...FACTS, isRepo: true, hasCommits: true, branch: "main", hasGitignore: true, envIgnored: true };

describe("Setup plan and run", () => {
  it("shows the numbered plan and its commands before anything runs", async () => {
    const panel = await setUp();
    await userEvent.click(await within(panel).findByRole("checkbox", { name: "Private" }));

    const plan = await reviewPlan(panel);

    expect(within(plan).getAllByRole("listitem").map((li) => li.firstChild?.textContent)).toEqual([
      "Initialise git on branch main",
      "Create .gitignore",
      "Check again for files over 100 MB, then stage everything and commit",
      "Create the public GitHub repository someone/My-App, set it as origin and push",
    ]);
    expect(previewed()).toEqual([
      "$ git init -b main",
      "# write a new .gitignore: generic entries, .env and OS/editor files",
      "$ git ls-files -z -co --exclude-standard",
      "$ git add -A",
      "$ git commit -m 'Initial commit'",
      "$ gh repo create --public --source=. --remote=origin --push -- someone/My-App",
    ]);
    expect(calls("run_setup")).toBe(0);
    expect(within(panel).getByRole("textbox", { name: "Repository name" })).toBeDisabled();
  });

  it("runs the confirmed plan, logs each command and adds the Repo to the list", async () => {
    const panel = await setUp(checks(), { setupRun: { url: "https://github.com/someone/My-App" } });
    const message = await within(panel).findByRole("textbox", { name: "Commit Message" });
    await userEvent.clear(message);
    await userEvent.type(message, "First");
    const plan = await reviewPlan(panel);

    await userEvent.click(within(plan).getByRole("button", { name: "Run Setup" }));

    expect(await within(plan).findByText("Setup is done.")).toBeInTheDocument();
    expect(within(plan).getByRole("link", { name: "https://github.com/someone/My-App" })).toBeInTheDocument();
    expect(within(plan).getByText("My App is now on the Repo List.")).toBeInTheDocument();
    await vi.waitFor(async () => expect(await listedNames()).toEqual(["My App"]));
    expect(callArgs("run_setup")).toEqual([
      {
        path: FOLDER,
        facts: FACTS,
        answers: { owner: "someone", name: "My-App", private: true, appendEnv: false, commitMessage: "First", link: null, push: false },
      },
    ]);
    await userEvent.click(screen.getByRole("button", { name: /^Log/ }));
    const log = await screen.findByRole("log", { name: "Action log" });
    expect(within(log).getByText("$ git commit -m 'First'")).toBeInTheDocument();
  });

  it("stops at a failed step, saying nothing was undone", async () => {
    const panel = await setUp(checks(), { setupRun: { failAt: 1 } });
    const plan = await reviewPlan(panel);

    await userEvent.click(within(plan).getByRole("button", { name: "Run Setup" }));

    expect(await within(plan).findByRole("alert")).toHaveTextContent("The folder was left as it is, with nothing undone");
    expect(within(plan).queryByText("Setup is done.")).not.toBeInTheDocument();
    expect(await listedNames()).toEqual([]);
    const log = await screen.findByRole("log", { name: "Action log" });
    await vi.waitFor(() => expect(within(log).getAllByText("skipped")).toHaveLength(4));
  });

  it("goes back to the questions from the plan", async () => {
    const panel = await setUp();
    const plan = await reviewPlan(panel);

    await userEvent.click(within(plan).getByRole("button", { name: "Back" }));

    expect(within(panel).queryByRole("region", { name: "Setup plan" })).not.toBeInTheDocument();
    expect(within(panel).getByRole("textbox", { name: "Repository name" })).toBeEnabled();
    expect(previewed()).toEqual([]);
  });

  it("asks whether to add .env to the .gitignore and to commit the pending changes", async () => {
    const panel = await setUp(checks({ facts: { ...REPO_FACTS, envIgnored: false } }));
    expect(await within(panel).findByRole("checkbox", { name: "Add .env to .gitignore" })).toBeChecked();
    expect(within(panel).getByRole("textbox", { name: "Commit Message" })).toHaveValue("Commit pending changes");

    await userEvent.click(within(panel).getByRole("checkbox", { name: "Add .env to .gitignore" }));

    expect(within(panel).queryByRole("checkbox", { name: "Commit the pending changes" })).not.toBeInTheDocument();
    const plan = await reviewPlan(panel);
    expect(within(plan).getAllByRole("listitem")).toHaveLength(1);
  });

  it("leaves pending changes uncommitted when asked to", async () => {
    const panel = await setUp(checks({ facts: { ...REPO_FACTS, dirty: true } }));
    await userEvent.click(await within(panel).findByRole("checkbox", { name: "Commit the pending changes" }));

    expect(within(panel).queryByRole("textbox", { name: "Commit Message" })).not.toBeInTheDocument();
    await reviewPlan(panel);
    expect(callArgs("setup_plan")[0]).toMatchObject({ answers: { commitMessage: null } });
  });

  it("links a repository that already exists, or waits for another name", async () => {
    const panel = await setUp(checks({ github: fakeGithubCheck("someone", "My-App", ["someone/My-App"]) }), {
      githubRepos: ["someone/My-App"],
    });
    const review = await within(panel).findByRole("button", { name: "Review plan…" });
    expect(review).toBeDisabled();
    expect(within(panel).getByText("That repository already exists: link it, or type another name.")).toBeInTheDocument();

    await userEvent.click(within(panel).getByRole("radio", { name: "Link https://github.com/someone/My-App as origin" }));
    expect(within(panel).getByRole("checkbox", { name: "Push main to origin after linking" })).toBeChecked();
    const plan = await reviewPlan(panel);

    expect(previewed().slice(-2)).toEqual([
      "$ git remote add origin https://github.com/someone/My-App.git",
      "$ git push -u origin main",
    ]);
    expect(within(plan).getByRole("button", { name: "Run Setup" })).toBeInTheDocument();
  });

  it("only offers to push when origin is already set", async () => {
    const panel = await setUp(
      checks({ facts: { ...REPO_FACTS, origin: "https://github.com/someone/x.git", branch: "work" }, github: null }),
    );
    await userEvent.click(await within(panel).findByRole("checkbox", { name: "Push work to origin" }));
    expect(within(panel).queryByRole("checkbox", { name: "Private" })).not.toBeInTheDocument();

    const plan = await reviewPlan(panel);

    expect(within(plan).getByText(/Nothing needs doing/)).toBeInTheDocument();
  });

  it("offers Setup when Add Repo is given a folder that isn't a Repo", async () => {
    backend({ repos: [], notRepos: [FOLDER], setup: { [FOLDER]: checks() } });
    open.mockResolvedValue(FOLDER);
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Add Repo…" }));
    const offer = await screen.findByRole("alert");
    expect(offer).toHaveTextContent("not the root folder of a git repository");

    await userEvent.click(within(offer).getByRole("button", { name: "Set it up…" }));

    expect(await screen.findByRole("region", { name: "Setup" })).toBeInTheDocument();
    expect(callArgs("setup_checks")).toEqual([{ path: FOLDER }]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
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
