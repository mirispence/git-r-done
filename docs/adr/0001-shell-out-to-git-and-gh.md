# Run the git and gh programs instead of using a git library

Every Action runs the installed `git` and `gh` programs as child processes, rather than going through libgit2 or gitoxide. That way the Command Preview is exactly what runs, the user's own credentials, hooks and config apply unchanged, and the user can copy any command and run it by hand. This is the same approach as the earlier Python `git_init_tool.py`. Commands run without a console window and with `GIT_TERMINAL_PROMPT=0` and `GH_PROMPT_DISABLED=1`, so a command that needs an answer fails instead of hanging.

## Consequences

- `git` and `gh` must be on PATH, and `gh` must be authenticated.
- Repo Status costs one process spawn per Repo, so it is refreshed in the background.
