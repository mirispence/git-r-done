import { render, screen } from "@testing-library/react";
import { vi } from "vitest";

import App from "./App";
import { listedNames } from "./test/repoList";
import { backend, launchAgain } from "./test/tauri";

describe("Command-line launch", () => {
  it("selects the Repo it was started with", async () => {
    backend({ repos: [{ path: "E:\\code\\alpha", name: "alpha" }, { path: "E:\\code\\beta", name: "beta" }], launch: "E:\\code\\beta" });
    render(<App />);

    await vi.waitFor(() => expect(screen.getByRole("main")).toHaveTextContent("E:\\code\\beta"));
  });

  it("adds the Repo it was started with when it isn't on the list", async () => {
    backend({ repos: [{ path: "E:\\code\\alpha", name: "alpha" }], launch: "E:\\code\\gamma" });
    render(<App />);

    await vi.waitFor(async () => expect(await listedNames()).toContain("gamma"));
    await vi.waitFor(() => expect(screen.getByRole("main")).toHaveTextContent("E:\\code\\gamma"));
  });

  it("explains when the folder it was started with is not a Repo", async () => {
    backend({ repos: [], notRepos: ["E:\\code\\plain"], launch: "E:\\code\\plain" });
    render(<App />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /started with E:\\code\\plain, which it can't open: .*not the root folder of a git repository/,
    );
    expect(await listedNames()).toEqual([]);
  });

  it("selects the Repo a second launch hands over", async () => {
    backend({ repos: [{ path: "E:\\code\\alpha", name: "alpha" }] });
    render(<App />);
    await vi.waitFor(async () => expect(await listedNames()).toEqual(["alpha"]));

    launchAgain("E:\\code\\delta");

    await vi.waitFor(() => expect(screen.getByRole("main")).toHaveTextContent("E:\\code\\delta"));
    expect(await listedNames()).toContain("delta");
  });
});
