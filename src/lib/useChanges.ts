import { useEffect, useRef, useState } from "react";

import { errorMessage, fileActionCommands, repoChanges, type ChangedFile, type Changes, type FileAction } from "@/lib/api";

/** The old path of a renamed file, which goes with it; a copy's source stays its own file. */
export function renamedFrom(file: ChangedFile): string | null {
  return file.change === "renamed" ? file.origPath : null;
}

/** Every path a file Action must name for these files: a rename's old path too. */
export function pathsOf(files: ChangedFile[]): string[] {
  return files.flatMap((f) => {
    const from = renamedFrom(f);
    return from ? [f.path, from] : [f.path];
  });
}

/**
 * The changed files and Unfinished Merge of the Repo at `path` (null for
 * none); files are null until read. Re-read whenever
 * `version` changes. Pass the Repo's Repo Status entry as `version`, so the
 * files are re-read every time its status is.
 */
export function useChanges(path: string | null, version: unknown) {
  const [state, setState] = useState<{ path: string; changes: Changes | null; error: string | null } | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    if (!path) return;
    const ticket = ++latest.current;
    const settle = (changes: Changes | null, error: string | null) => {
      if (ticket === latest.current) setState({ path, changes, error });
    };
    repoChanges(path).then(
      (changes) => settle(changes, null),
      (e) => settle(null, errorMessage(e)),
    );
  }, [path, version]);

  // Another Repo's files are never shown, even for the moment before a re-read lands.
  const current = state && state.path === path ? state : null;
  return {
    files: current?.changes?.files ?? null,
    unfinished: current?.changes?.unfinished ?? null,
    error: current?.error ?? null,
  };
}

/** The exact command lines of `action`, from the back end; null until known or when it can't run. */
export function useFileActionCommands(action: FileAction | null): string[] | null {
  return useCommandLines(action, fileActionCommands);
}

/**
 * The exact command lines of `action` as `load` reads them from the back end;
 * null until known or when it can't run. `load` must be a stable function.
 */
export function useCommandLines<T>(action: T | null, load: (action: T) => Promise<string[]>): string[] | null {
  const key = action ? JSON.stringify(action) : null;
  const [loaded, setLoaded] = useState<{ key: string; lines: string[] | null } | null>(null);

  useEffect(() => {
    if (!key) return;
    let live = true;
    load(JSON.parse(key) as T).then(
      (lines) => live && setLoaded({ key, lines }),
      () => live && setLoaded({ key, lines: null }),
    );
    return () => {
      live = false;
    };
  }, [key, load]);

  return loaded && loaded.key === key ? loaded.lines : null;
}
