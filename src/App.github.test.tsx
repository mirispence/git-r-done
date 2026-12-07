import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

import App from "./App";
import type { RemoteInfo, SetupChecks } from "./lib/api";
import { row } from "./test/repoList";
import { backend, callArgs, calls, fakeGithubCheck, open } from "./test/tauri";

const ALPHA = { path: "E:\\code\\alpha", name: "alpha" };
const OWNERS = { login: "someone", orgs: ["my-org", "other-org"], error: null };
const FOLDER = "E:\\code\\My App";

const ON_PERSONAL: RemoteInfo = {
  origin: "https://github.com/someone/alpha.git",
  repo: { owner: "someone", name: "alpha" },
  movedTo: null,
  error: null,
};

describe("Setup defaults in Settings", () => {
  it("offers the signed-in account and its organizations, and saves each change", async () => {
    backend({ owners: OWNERS });
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Settings" }));
    const group = await screen.findByRole("group", { name: "New GitHub repositories" });
    const owner = within(group).getByRole("combobox", { name: "Default owner" });
    await vi.waitFor(() => expect(within(owner).getAllByRole("option")).toHaveLength(3));
    expect(within(owner).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Your account (someone)",
      "my-org",
      "other-org",
    ]);

    await userEvent.selectOptions(owner, "my-org");
    await userEvent.click(within(group).getByRole("checkbox", { name: "Private by default" }));

    expect(callArgs("set_setup_defaults")).toEqual([
      { defaults: { owner: "my-org", private: true } },
      { defaults: { owner: "my-org", private: false } },
    ]);
    expect(owner).toHaveValue("my-org");
  });
});

describe("Setup owner", () => {
  const FACTS = {
    isRepo: true,
    hasCommits: true,
    branch: "main",
    dirty: false,
    origin: null,
    hasGitignore: true,
    envIgnored: true,
    projectTypes: [],
    largeFiles: [],
  };
  const found: SetupChecks = {
    folder: FOLDER,
    name: "My-App",
    owner: "my-org",
    login: "someone",
    private: false,
    checks: [{ level: "ok", text: "git and gh are on PATH" }],
    facts: FACTS,
    github: fakeGithubCheck("my-org", "My-App"),
    runs: [],
  };

  async function setUp() {
    backend({ setup: { [FOLDER]: found }, owners: OWNERS });
    open.mockResolvedValue(FOLDER);
    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Set Up Folder…" }));
    return screen.findByRole("region", { name: "Setup" });
  }

  it("starts from the defaults the checks suggest", async () => {
    const panel = await setUp();
    const owner = await within(panel).findByRole("combobox", { name: "Owner" });
    expect(owner).toHaveValue("my-org");
    expect(within(panel).getByRole("checkbox", { name: "Private" })).not.toBeChecked();

    await userEvent.click(within(panel).getByRole("button", { name: /Review plan/ }));
    const plan = await within(panel).findByRole("region", { name: "Setup plan" });
    expect(within(plan).getByText("$ gh repo create --public --source=. --remote=origin --push -- my-org/My-App")).toBeInTheDocument();
  });

  it("checks GitHub again under another owner, and creates the repository there", async () => {
    const panel = await setUp();
    const owner = await within(panel).findByRole("combobox", { name: "Owner" });
    await vi.waitFor(() => expect(within(owner).getAllByRole("option")).toHaveLength(3));

    await userEvent.selectOptions(owner, "someone");
    await vi.waitFor(() => expect(calls("setup_github_check")).toBe(1));
    expect(callArgs("setup_github_check")).toEqual([{ path: FOLDER, owner: "someone", name: "My-App" }]);
    await userEvent.click(await within(panel).findByRole("button", { name: /Review plan/ }));
    await vi.waitFor(() => expect(within(panel).getByRole("region", { name: "Setup plan" })).toBeInTheDocument());

    expect(callArgs("setup_plan")[0]).toMatchObject({ answers: { owner: "someone", name: "My-App", private: false } });
  });
});

describe("GitHub panel", () => {
  async function openAlpha(remote: RemoteInfo) {
    backend({ repos: [ALPHA], owners: OWNERS, remotes: { [ALPHA.path]: remote } });
    render(<App />);
    await userEvent.click(within(await row("alpha")).getByRole("button"));
    const panel = await screen.findByRole("region", { name: "GitHub" });
    await within(panel).findByText("someone/alpha");
    return panel;
  }

  it("points origin where GitHub says the repository moved", async () => {
    const panel = await openAlpha({ ...ON_PERSONAL, movedTo: { owner: "my-org", name: "alpha" } });
    const alert = within(panel).getByRole("alert");
    expect(alert).toHaveTextContent("GitHub says this repository is now my-org/alpha.");

    await userEvent.click(within(alert).getByRole("button", { name: "Point origin there" }));

    expect(callArgs("run_remote_action")).toEqual([
      { path: ALPHA.path, action: { kind: "retarget", to: "my-org/alpha", transfer: false } },
    ]);
    expect(await within(panel).findByText("my-org/alpha")).toBeInTheDocument();
    expect(within(panel).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("transfers the repository to another owner and points origin there, previewing both steps", async () => {
    const panel = await openAlpha(ON_PERSONAL);
    await vi.waitFor(() => expect(within(panel).getByRole("button", { name: "Change owner…" })).toBeEnabled());
    await userEvent.click(within(panel).getByRole("button", { name: "Change owner…" }));

    const owner = within(panel).getByRole("combobox", { name: "New owner" });
    expect(within(owner).getAllByRole("option").map((o) => o.textContent)).toEqual(["my-org", "other-org"]);
    await userEvent.selectOptions(owner, "other-org");
    expect(
      await within(panel).findByText("$ gh api --method POST repos/someone/alpha/transfer -f new_owner=other-org"),
    ).toBeInTheDocument();
    expect(within(panel).getByText("$ git remote set-url origin https://github.com/other-org/alpha.git")).toBeInTheDocument();

    await userEvent.click(within(panel).getByRole("button", { name: "Transfer and point origin" }));

    expect(callArgs("run_remote_action")).toEqual([
      { path: ALPHA.path, action: { kind: "retarget", to: "other-org/alpha", transfer: true } },
    ]);
    expect(await within(panel).findByText("other-org/alpha")).toBeInTheDocument();
    expect(within(panel).queryByRole("group", { name: "Change owner" })).not.toBeInTheDocument();
  });

  it("only points origin when the transfer is left out", async () => {
    const panel = await openAlpha(ON_PERSONAL);
    await vi.waitFor(() => expect(within(panel).getByRole("button", { name: "Change owner…" })).toBeEnabled());
    await userEvent.click(within(panel).getByRole("button", { name: "Change owner…" }));
    await userEvent.click(within(panel).getByRole("checkbox", { name: "Transfer it on GitHub too" }));
    await within(panel).findByText("$ git remote set-url origin https://github.com/my-org/alpha.git");

    await userEvent.click(within(panel).getByRole("button", { name: "Point origin" }));

    expect(callArgs("run_remote_action")).toEqual([
      { path: ALPHA.path, action: { kind: "retarget", to: "my-org/alpha", transfer: false } },
    ]);
  });

  it("asks GitHub again on Refresh, so a move finished elsewhere is offered", async () => {
    const state = backend({ repos: [ALPHA], owners: OWNERS, remotes: { [ALPHA.path]: ON_PERSONAL } });
    render(<App />);
    await userEvent.click(within(await row("alpha")).getByRole("button"));
    const panel = await screen.findByRole("region", { name: "GitHub" });
    await within(panel).findByText("someone/alpha");
    expect(within(panel).queryByRole("alert")).not.toBeInTheDocument();

    state.remotes[ALPHA.path] = { ...ON_PERSONAL, movedTo: { owner: "my-org", name: "alpha" } };
    await userEvent.click(screen.getByRole("button", { name: /refresh/i }));

    expect(await within(panel).findByRole("alert")).toHaveTextContent("GitHub says this repository is now my-org/alpha.");
  });

  it("says when there is no origin", async () => {
    backend({ repos: [ALPHA], owners: OWNERS });
    render(<App />);
    await userEvent.click(within(await row("alpha")).getByRole("button"));
    const panel = await screen.findByRole("region", { name: "GitHub" });
    expect(await within(panel).findByText("No remote named origin.")).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "Change owner…" })).not.toBeInTheDocument();
  });
});
