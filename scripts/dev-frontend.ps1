[CmdletBinding()]
param(
    [int]$Port = 5173,
    [int]$BackendPort = 8080,
    [switch]$Install
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$webDir = Join-Path $repoRoot "web"

$npmCommand = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npmCommand) {
    $npmCommand = Get-Command npm -ErrorAction SilentlyContinue
}
if (-not $npmCommand) {
    throw "npm was not found in PATH. Install Node.js 24 or newer first."
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw "Node.js was not found in PATH. Install Node.js 24 or newer first."
}

Push-Location $webDir
try {
    $nodeModules = Join-Path $webDir "node_modules"
    if ($Install -or -not (Test-Path -LiteralPath $nodeModules)) {
        Write-Host "Installing frontend dependencies..."
        & $npmCommand.Source ci
        if ($LASTEXITCODE -ne 0) {
            exit $LASTEXITCODE
        }
    }

    $env:VITE_API_TARGET = "http://127.0.0.1:$BackendPort"

    Write-Host "DriveVision frontend"
    Write-Host "  URL:  http://localhost:$Port"
    Write-Host "  API:  http://127.0.0.1:$BackendPort (Vite proxy)"
    Write-Host "  Stop: Ctrl+C"
    Write-Host ""

    & $npmCommand.Source run dev -- --port $Port
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }
}
finally {
    Pop-Location
}
