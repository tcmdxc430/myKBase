$ErrorActionPreference = "Stop"

$python = Join-Path $env:USERPROFILE ".cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe"
if (-not (Test-Path -LiteralPath $python)) {
    throw "未找到可用的 Python：$python"
}

& $python (Join-Path $PSScriptRoot "archive_conversations.py") @args
exit $LASTEXITCODE
