import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";

import App from "./App";
import { backend, callArgs } from "./test/tauri";

/** Stands in for the operating system's dark setting, which jsdom doesn't report; returns a way to flip it. */
function systemDark(dark: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    get matches() {
      return dark;
    },
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  };
  vi.stubGlobal("matchMedia", (q: string) => {
    expect(q).toBe("(prefers-color-scheme: dark)");
    return query;
  });
  return (next: boolean) => {
    dark = next;
    listeners.forEach((l) => l());
  };
}

const isDark = () => document.documentElement.classList.contains("dark");

async function openSettings() {
  await userEvent.click(await screen.findByRole("button", { name: "Settings" }));
  return within(await screen.findByRole("radiogroup", { name: "Theme" }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.classList.remove("dark");
});

describe("Theme", () => {
  it("follows the operating system by default, including when it changes", async () => {
    const setSystemDark = systemDark(true);
    backend();
    render(<App />);

    await vi.waitFor(() => expect(isDark()).toBe(true));
    setSystemDark(false);
    expect(isDark()).toBe(false);
    setSystemDark(true);
    expect(isDark()).toBe(true);
    expect((await openSettings()).getByRole("radio", { name: "System" })).toHaveAttribute("aria-checked", "true");
  });

  it("shows the saved theme over the operating system's", async () => {
    systemDark(false);
    backend({ theme: "dark" });
    render(<App />);

    await vi.waitFor(() => expect(isDark()).toBe(true));
    expect((await openSettings()).getByRole("radio", { name: "Dark" })).toHaveAttribute("aria-checked", "true");
  });

  it("applies a picked theme at once and saves it, and stops following the operating system", async () => {
    const setSystemDark = systemDark(true);
    const state = backend();
    render(<App />);
    const themes = await openSettings();
    await vi.waitFor(() => expect(isDark()).toBe(true));

    await userEvent.click(themes.getByRole("radio", { name: "Light" }));

    expect(isDark()).toBe(false);
    expect(themes.getByRole("radio", { name: "Light" })).toHaveAttribute("aria-checked", "true");
    expect(callArgs("set_theme")).toEqual([{ theme: "light" }]);
    expect(state.theme).toBe("light");
    setSystemDark(true);
    expect(isDark()).toBe(false);

    await userEvent.click(themes.getByRole("radio", { name: "Dark" }));
    expect(isDark()).toBe(true);
    expect(state.theme).toBe("dark");
  });
});
