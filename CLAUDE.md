# git-r-done

A Windows desktop app (Tauri 2 + React) for running everyday git and GitHub commands across many local repositories. See `GLOSSARY.md` for vocabulary and `docs/adr/` for key decisions.

## Agent skills

### Issue tracker

Issues are tracked in GitHub Issues for mirispence/git-r-done, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The default five labels are used: needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
