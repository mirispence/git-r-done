// Queries for the Repo List as the user sees it.
import { screen, within } from "@testing-library/react";

function nameOf(row: HTMLElement) {
  return row.querySelector("[data-slot=repo-name]")?.textContent;
}

/** The Repo names shown in the Repo List, in order. */
export async function listedNames() {
  const list = await screen.findByRole("list", { name: "Repo List" });
  return within(list).queryAllByRole("listitem").map(nameOf);
}

/** The Repo List row for the Repo called `name`. */
export async function row(name: string) {
  const list = await screen.findByRole("list", { name: "Repo List" });
  return within(list).getAllByRole("listitem").find((li) => nameOf(li) === name)!;
}
