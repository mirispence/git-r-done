import { useCallback, useEffect, useRef, useState } from "react";

import { getTheme, setTheme as saveTheme, type Theme } from "@/lib/api";

const DARK_QUERY = "(prefers-color-scheme: dark)";

/** The operating system's light/dark setting, as the webview reports it; null where it can't (tests). */
function systemQuery(): MediaQueryList | null {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(DARK_QUERY) : null;
}

/** Whether `theme` shows dark right now: Dark always, System when the operating system is dark. */
export function isDark(theme: Theme): boolean {
  return theme === "dark" || (theme === "system" && !!systemQuery()?.matches);
}

/** Shows `theme`, by setting or clearing the `dark` class on <html> that index.css keys dark mode on. */
export function applyTheme(theme: Theme) {
  document.documentElement.classList.toggle("dark", isDark(theme));
}

/**
 * The colour theme: starts as System, switches to the saved one once read,
 * and follows the operating system while System. Picking one shows it at
 * once and saves it.
 */
export function useTheme(onError: (e: unknown) => void) {
  const [theme, setThemeState] = useState<Theme>("system");
  /** Whether the user has picked a theme, so the saved one arriving late doesn't undo it. */
  const picked = useRef(false);

  useEffect(() => {
    let live = true;
    getTheme().then(
      (saved) => live && !picked.current && saved && setThemeState(saved),
      (e) => live && onError(e),
    );
    return () => {
      live = false;
    };
    // Reads the saved theme once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    applyTheme(theme);
    if (theme !== "system") return;
    const query = systemQuery();
    const follow = () => applyTheme("system");
    query?.addEventListener("change", follow);
    return () => query?.removeEventListener("change", follow);
  }, [theme]);

  const pick = useCallback(
    (next: Theme) => {
      picked.current = true;
      setThemeState(next);
      saveTheme(next).catch(onError);
    },
    [onError],
  );

  return [theme, pick] as const;
}
