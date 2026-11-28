import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

import App from "./App";
import { listedNames, row } from "./test/repoList";
import { backend, calls, focusWindow, invoke, open } from "./test/tauri";

const ROOT = "E:\\code";
const ALPHA = { path: "E:\\code\\alpha", name: "alpha" };
const BETA = { path: "E:\\code\\beta", name: "beta" };

async function openSettings() {
  await userEvent.click(screen.getByRole("button", { name: "Settings" }));
  return screen.findByRole("region", { name: "Settings" });
}

describe("Scan Roots", () => {
  it("adds a Scan Root and lists the Repos found under it", async () => {
    backend({ found: { [ROOT]: [ALPHA, BETA] } });
    open.mockResolvedValue(ROOT);
    render(<App />);

    await userEvent.click(await screen.findByRole("button", { name: /add scan root/i }));

    await vi.waitFor(async () => expect(await listedNames()).toEqual(["alpha", "beta"]));
    expect(invoke).toHaveBeenCalledWith("add_scan_root", { path: ROOT });
  });

  it("rescans the Scan Roots at startup", async () => {
    backend({ scanRoots: [ROOT], found: { [ROOT]: [ALPHA] } });
    render(<App />);

    await vi.waitFor(async () => expect(await listedNames()).toEqual(["alpha"]));
  });

  it("finds newly cloned Repos from the Rescan button", async () => {
    const state = backend({ scanRoots: [ROOT], found: { [ROOT]: [ALPHA] } });
    render(<App />);
    await vi.waitFor(async () => expect(await listedNames()).toEqual(["alpha"]));

    state.found[ROOT].push(BETA);
    await userEvent.click(screen.getByRole("button", { name: "Rescan" }));

    await vi.waitFor(async () => expect(await listedNames()).toEqual(["alpha", "beta"]));
  });

  it("shows what a scan found even when a refresh overtook it", async () => {
    const state = backend({ scanRoots: [ROOT], found: { [ROOT]: [ALPHA] } });
    render(<App />);
    await vi.waitFor(async () => expect(await listedNames()).toEqual(["alpha"]));
    const real = invoke.getMockImplementation()!;
    let finishScan!: () => void;
    const scanWalking = new Promise<void>((resolve) => (finishScan = resolve));
    invoke.mockImplementation(async (command: string, args?: unknown) => {
      if (command === "rescan") await scanWalking;
      return real(command, args);
    });

    state.found[ROOT].push(BETA);
    await userEvent.click(screen.getByRole("button", { name: "Rescan" }));
    focusWindow(); // reads the list before the scan has saved beta
    await vi.waitFor(() => expect(calls("list_repos")).toBe(2));
    finishScan();

    await vi.waitFor(async () => expect(await listedNames()).toEqual(["alpha", "beta"]));
  });
});

describe("Missing Repos", () => {
  it("marks a Missing Repo without holding up the others", async () => {
    backend({ repos: [{ ...ALPHA, missing: true }, BETA] });
    render(<App />);

    await vi.waitFor(async () => expect(within(await row("alpha")).getByText("Missing")).toBeInTheDocument());
    expect(await row("beta")).toHaveTextContent("main");
  });

  it("clears the Missing mark when the folder is back and the window regains focus", async () => {
    const state = backend({ repos: [{ ...ALPHA, missing: true }] });
    render(<App />);
    await vi.waitFor(async () => expect(within(await row("alpha")).getByText("Missing")).toBeInTheDocument());

    state.repos[0].missing = false;
    focusWindow();

    await vi.waitFor(async () => expect(await row("alpha")).toHaveTextContent("main"));
    expect(within(await row("alpha")).queryByText("Missing")).not.toBeInTheDocument();
  });

  it("removes a Missing Repo from the list", async () => {
    backend({ repos: [{ ...ALPHA, missing: true }] });
    render(<App />);
    await userEvent.click(within(await row("alpha")).getByRole("button"));

    await userEvent.click(screen.getByRole("button", { name: /remove from list/i }));

    await vi.waitFor(async () => expect(await listedNames()).toEqual([]));
  });
});

describe("Excluded Repos", () => {
  it("keeps a removed Repo under a Scan Root out of rescans and lists it in Settings", async () => {
    backend({ scanRoots: [ROOT], found: { [ROOT]: [ALPHA, BETA] } });
    render(<App />);
    await vi.waitFor(async () => expect(await listedNames()).toEqual(["alpha", "beta"]));

    await userEvent.click(within(await row("beta")).getByRole("button"));
    await userEvent.click(screen.getByRole("button", { name: /remove from list/i }));
    await userEvent.click(screen.getByRole("button", { name: "Rescan" }));

    await vi.waitFor(async () => expect(await listedNames()).toEqual(["alpha"]));
    const excluded = within(await openSettings()).getByRole("list", { name: "Excluded Repos" });
    expect(excluded).toHaveTextContent(BETA.path);
  });

  it("brings a Repo back when it is un-excluded in Settings", async () => {
    backend({ repos: [ALPHA], scanRoots: [ROOT], excluded: [BETA.path], found: { [ROOT]: [ALPHA, BETA] } });
    render(<App />);
    await vi.waitFor(async () => expect(await listedNames()).toEqual(["alpha"]));

    const settings = await openSettings();
    await userEvent.click(await within(settings).findByRole("button", { name: `Un-exclude ${BETA.path}` }));

    await vi.waitFor(async () => expect(await listedNames()).toEqual(["alpha", "beta"]));
    expect(within(settings).getByRole("list", { name: "Excluded Repos" })).not.toHaveTextContent(BETA.path);
  });

  it("keeps a Scan Root's Repos when the Scan Root is removed in Settings", async () => {
    backend({ scanRoots: [ROOT], found: { [ROOT]: [ALPHA] } });
    render(<App />);
    await vi.waitFor(async () => expect(await listedNames()).toEqual(["alpha"]));

    const settings = await openSettings();
    await userEvent.click(await within(settings).findByRole("button", { name: `Remove Scan Root ${ROOT}` }));

    await vi.waitFor(() =>
      expect(within(settings).getByRole("list", { name: "Scan Roots" })).not.toHaveTextContent(ROOT),
    );
    expect(await listedNames()).toEqual(["alpha"]);
  });
});
