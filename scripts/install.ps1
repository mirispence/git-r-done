# Builds a release git-r-done.exe and copies it onto PATH, so `git-r-done .`
# works from any terminal. Run from anywhere: pwsh scripts/install.ps1
$ErrorActionPreference = 'Stop'

$repo = Split-Path -Parent $PSScriptRoot
$dest = Join-Path $env:USERPROFILE '.cargo\bin'
$exe = Join-Path $repo 'src-tauri\target\release\git-r-done.exe'

Push-Location $repo
try {
    if (-not (Test-Path 'node_modules')) {
        npm install
        if ($LASTEXITCODE -ne 0) { throw 'npm install failed.' }
    }
    # A portable exe only: no installer bundle.
    npx tauri build --no-bundle
    if ($LASTEXITCODE -ne 0) { throw 'The release build failed.' }
}
finally {
    Pop-Location
}

if (Get-Process -Name 'git-r-done' -ErrorAction SilentlyContinue) {
    throw 'git-r-done is running. Close it and run this script again, so its exe can be replaced.'
}

New-Item -ItemType Directory -Force $dest | Out-Null
Copy-Item $exe $dest -Force
Write-Host "Installed $(Join-Path $dest 'git-r-done.exe')"

$onPath = ($env:PATH -split ';') | Where-Object { $_.TrimEnd('\') -ieq $dest }
if (-not $onPath) {
    Write-Warning "$dest is not on PATH. Add it to run git-r-done from any terminal."
}
