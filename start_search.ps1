param(
    [int]$Port = 8765
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Python = Join-Path $env:USERPROFILE ".cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe"

if (-not (Test-Path $Python)) {
    $Python = "python"
}

Push-Location $Root
try {
    & $Python .\build_search_index.py
    $Url = "http://127.0.0.1:$Port/search/"
    Start-Process $Url
    Write-Host "myKBase search is running: $Url"
    Write-Host "Press Ctrl+C to stop the local server."
    & $Python -m http.server $Port --bind 127.0.0.1
}
finally {
    Pop-Location
}
