# Tauri 2 desktop app with a React front end, Windows first

The tool is a Tauri 2 desktop window with a Rust back end and a React + TypeScript + Tailwind + shadcn front end, the same stack as `code-orchestrate`, so patterns and components can be reused. A terminal UI (ratatui) was considered and rejected because the user wanted a GUI window. Windows is the only target for now. Each OS keeps its own Repo List, so a later Linux build doesn't need to share paths across OSes.
