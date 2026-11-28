import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, vi } from "vitest";

import App from "./App";

const invoke = vi.fn();
const open = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: (...args: unknown[]) => open(...args) }));

type Repo = { path: string; name: string };

/** A fake back end holding a Repo List; `add_repo` rejects paths in `notRepos`. */
function backend(repos: Repo[], notRepos: string[] = []) {
  invoke.mockImplementation(async (command: string, args?: { path: string }) => {
    if (command === "list_repos") return [...repos];
    if (command === "add_repo") {
      const path = args!.path;
      if (notRepos.includes(path)) {
        throw { kind: "notARepoRoot", message: `${path} is not the root folder of a git repository` };
      }
      const repo = { path, name: path.split("\\").pop()! };
      if (!repos.some((r) => r.path === path)) repos.push(repo);
      return repo;
    }
    throw new Error(`unexpected command ${command}`);
  });
}

/** The names shown in the Repo List. */
async function listedNames() {
  const list = await screen.findByRole("list", { name: "Repo List" });
  return within(list).queryAllByRole("button").map((b) => b.textContent);
}

beforeEach(() => {
  invoke.mockReset();
  open.mockReset();
});

describe("Repo List", () => {
  it("shows the saved Repos at startup", async () => {
    backend([{ path: "E:\\code\\alpha", name: "alpha" }]);
    render(<App />);
    await vi.waitFor(async () => expect(await listedNames()).toEqual(["alpha"]));
  });

  it("adds a picked repo folder to the list", async () => {
    backend([]);
    open.mockResolvedValue("E:\\code\\beta");
    render(<App />);

    await userEvent.click(await screen.findByRole("button", { name: /add repo/i }));

    await vi.waitFor(async () => expect(await listedNames()).toEqual(["beta"]));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ directory: true }));
  });

  it("explains why a folder that is not a repo root was not added", async () => {
    backend([], ["E:\\code\\plain"]);
    open.mockResolvedValue("E:\\code\\plain");
    render(<App />);

    await userEvent.click(await screen.findByRole("button", { name: /add repo/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/not the root folder of a git repository/);
    expect(await listedNames()).toEqual([]);
  });

  it("does nothing when the folder picker is cancelled", async () => {
    backend([]);
    open.mockResolvedValue(null);
    render(<App />);

    await userEvent.click(await screen.findByRole("button", { name: /add repo/i }));

    expect(invoke).not.toHaveBeenCalledWith("add_repo", expect.anything());
  });

  it("lists a Repo added twice only once", async () => {
    backend([{ path: "E:\\code\\alpha", name: "alpha" }]);
    open.mockResolvedValue("E:\\code\\alpha");
    render(<App />);
    await vi.waitFor(async () => expect(await listedNames()).toEqual(["alpha"]));

    await userEvent.click(screen.getByRole("button", { name: /add repo/i }));

    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("add_repo", { path: "E:\\code\\alpha" }));
    await vi.waitFor(async () => expect(screen.getByRole("main")).toHaveTextContent("E:\\code\\alpha"));
    expect(await listedNames()).toEqual(["alpha"]);
  });
});
