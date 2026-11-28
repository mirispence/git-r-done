// Typed wrappers for the Rust commands in src-tauri/src/commands.rs.
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

export type Repo = {
  /** The Repo's root folder. */
  path: string;
  /** The root folder's name. */
  name: string;
};

/** How a command error reaches the UI. */
export type UiError = { kind: string; message: string };

export function listRepos(): Promise<Repo[]> {
  return invoke<Repo[]>("list_repos");
}

export function addRepo(path: string): Promise<Repo> {
  return invoke<Repo>("add_repo", { path });
}

/** Opens the folder picker; null when cancelled. */
export async function pickFolder(title: string): Promise<string | null> {
  const picked = await open({ directory: true, multiple: false, title });
  return typeof picked === "string" ? picked : null;
}

/** The message to show for anything a command threw. */
export function errorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null && "message" in error) return String(error.message);
  return String(error);
}
