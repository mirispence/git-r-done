import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

import App from "./App";
import { listedNames } from "./test/repoList";
import { backend, invoke, open } from "./test/tauri";

describe("Repo List", () => {
  it("shows the saved Repos at startup", async () => {
    backend({ repos: [{ path: "E:\\code\\alpha", name: "alpha" }] });
    render(<App />);
    await vi.waitFor(async () => expect(await listedNames()).toEqual(["alpha"]));
  });

  it("adds a picked repo folder to the list", async () => {
    backend({ repos: [] });
    open.mockResolvedValue("E:\\code\\beta");
    render(<App />);

    await userEvent.click(await screen.findByRole("button", { name: /add repo/i }));

    await vi.waitFor(async () => expect(await listedNames()).toEqual(["beta"]));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ directory: true }));
  });

  it("explains why a folder that is not a repo root was not added", async () => {
    backend({ repos: [], notRepos: ["E:\\code\\plain"] });
    open.mockResolvedValue("E:\\code\\plain");
    render(<App />);

    await userEvent.click(await screen.findByRole("button", { name: /add repo/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/not the root folder of a git repository/);
    expect(await listedNames()).toEqual([]);
  });

  it("does nothing when the folder picker is cancelled", async () => {
    backend({ repos: [] });
    open.mockResolvedValue(null);
    render(<App />);

    await userEvent.click(await screen.findByRole("button", { name: /add repo/i }));

    expect(invoke).not.toHaveBeenCalledWith("add_repo", expect.anything());
  });

  it("lists a Repo added twice only once", async () => {
    backend({ repos: [{ path: "E:\\code\\alpha", name: "alpha" }] });
    open.mockResolvedValue("E:\\code\\alpha");
    render(<App />);
    await vi.waitFor(async () => expect(await listedNames()).toEqual(["alpha"]));

    await userEvent.click(screen.getByRole("button", { name: /add repo/i }));

    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("add_repo", { path: "E:\\code\\alpha" }));
    await vi.waitFor(async () => expect(screen.getByRole("main")).toHaveTextContent("E:\\code\\alpha"));
    expect(await listedNames()).toEqual(["alpha"]);
  });
});
