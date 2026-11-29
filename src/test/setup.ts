import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

import * as tauri from "./tauri";

vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => tauri.invoke(...args) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: (...args: unknown[]) => tauri.open(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: (...args: unknown[]) => tauri.listen(...(args as [string, () => void])) }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onFocusChanged: tauri.onFocusChanged }),
}));

beforeEach(() => {
  tauri.resetTauri();
});

afterEach(() => {
  cleanup();
});
