<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/img/logo-dark.png">
    <img src="docs/img/logo.png" alt="git-r-done" width="480">
  </picture>
</p>

A Windows desktop app (Tauri 2 + React) for running everyday git and GitHub commands across many local repositories.

See [`GLOSSARY.md`](GLOSSARY.md) for vocabulary and [`docs/adr/`](docs/adr/) for key decisions.

## Install

Download `git-r-done_<version>_x64-setup.exe` from the latest [release](https://github.com/mirispence/git-r-done/releases) and run it. It installs for your user only (no admin prompt) into `%LOCALAPPDATA%\git-r-done`, adds a Start menu shortcut, and can be removed from Settings → Apps → Installed apps.

The installer isn't code-signed yet, so Windows SmartScreen may warn about it. Click **More info**, then **Run anyway**.

### Run it from a terminal

The installer doesn't change your PATH. To run `git-r-done` from any terminal, add its folder to your user PATH once:

```powershell
$dir = "$env:LOCALAPPDATA\git-r-done"
$path = [Environment]::GetEnvironmentVariable('Path', 'User')
if (($path -split ';') -notcontains $dir) {
    [Environment]::SetEnvironmentVariable('Path', "$path;$dir", 'User')
}
```

Open a new terminal, then:

```powershell
git-r-done .        # open with this Repo selected, adding it if needed
git-r-done E:\code\my-repo
```

If git-r-done is already open, its window comes forward and selects the Repo instead of a second copy starting.

### Dev install from source

To run your own build instead (needs Node and Rust):

```powershell
pwsh scripts/install.ps1
```

This builds a portable `git-r-done.exe` and copies it to `%USERPROFILE%\.cargo\bin`. If you also have the installed copy on PATH, whichever folder comes first wins.

### Build the installer locally

To build the same installer the Release workflow makes, from whatever branch is checked out (needs Node and Rust):

```powershell
npm install
npm run tauri build
```

The installer is written to `src-tauri\target\release\bundle\nsis\git-r-done_<version>_x64-setup.exe`. Run it as described under [Install](#install).

## Development

```sh
npm install
npm run tauri dev
```

## Releasing

`package.json` holds the version; `tauri.conf.json` reads it from there.

1. `npm run bump -- 0.2.0` sets the version in `package.json`, `package-lock.json`, `src-tauri/Cargo.toml` and `src-tauri/Cargo.lock`.
2. Commit the change, then tag and push it: `git tag v0.2.0` and `git push origin v0.2.0`.
3. The Release workflow checks the tag matches the version, runs the tests, builds the installer and attaches it to a draft GitHub Release.
4. Review the draft on GitHub and publish it.
