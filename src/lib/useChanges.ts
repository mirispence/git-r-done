import { useEffect, useRef, useState } from "react";

import { errorMessage, fileActionCommands, repoChanges, type ChangedFile, type FileAction } from "@/lib/api";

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
 * The changed files of the Repo at `path` (null for none), re-read whenever
 * `version` changes. Pass the Repo's Repo Status entry as `version`, so the
 * files are re-read every time its status is.
 */
export function useChanges(path: string | null, version: unknown) {
  const [state, setState] = useState<{ path: string; files: ChangedFile[] | null; error: string | null } | null>(null);
  const latest = useRef(0);

  useEffect(() => {
    if (!path) return;
    const ticket = ++latest.current;
    const settle = (files: ChangedFile[] | null, error: string | null) => {
      if (ticket === latest.current) setState({ path, files, error });
    };
    repoChanges(path).then(
      (files) => settle(files, null),
      (e) => settle(null, errorMessage(e)),
    );
  }, [path, version]);

  // Another Repo's files are never shown, even for the moment before a re-read lands.
  const current = state && state.path === path ? state : null;
  return { files: current?.files ?? null, error: current?.error ?? null };
}

/** The exact command lines of `action`, from the back end; null until known or when it can't run. */
export function useFileActionCommands(action: FileAction | null): string[] | null {
  const key = action ? JSON.stringify(action) : null;
  const [loaded, setLoaded] = useState<{ key: string; lines: string[] | null } | null>(null);

  useEffect(() => {
    if (!key) return;
    let live = true;
    fileActionCommands(JSON.parse(key) as FileAction).then(
      (lines) => live && setLoaded({ key, lines }),
      () => live && setLoaded({ key, lines: null }),
    );
    return () => {
      live = false;
    };
  }, [key]);

  return loaded && loaded.key === key ? loaded.lines : null;
}
