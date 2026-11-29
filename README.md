<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/img/logo-dark.png">
    <img src="docs/img/logo.png" alt="git-r-done" width="480">
  </picture>
</p>

A Windows desktop app (Tauri 2 + React) for running everyday git and GitHub commands across many local repositories.

See [`GLOSSARY.md`](GLOSSARY.md) for vocabulary and [`docs/adr/`](docs/adr/) for key decisions.

## Install

```powershell
pwsh scripts/install.ps1
```

This builds a portable `git-r-done.exe` and copies it to `%USERPROFILE%\.cargo\bin`. Then, from any terminal:

```powershell
git-r-done .        # open with this Repo selected, adding it if needed
git-r-done E:\code\my-repo
```

If git-r-done is already open, its window comes forward and selects the Repo instead of a second copy starting.

## Development

```sh
npm install
npm run tauri dev
```
