[CmdletBinding()]
param(
    [int]$Port = 8080,
    [string]$DataDir
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot

if (-not $DataDir) {
    $DataDir = Join-Path $repoRoot "data"
}
$DataDir = [System.IO.Path]::GetFullPath($DataDir)

if (-not (Get-Command go -ErrorAction SilentlyContinue)) {
    throw "Go was not found in PATH. Install Go 1.27 or newer first."
}

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
$env:DATA_DIR = $DataDir
$env:ADDR = "127.0.0.1:$Port"

Write-Host "DriveVision backend"
Write-Host "  URL:      http://localhost:$Port"
Write-Host "  DATA_DIR: $DataDir"
Write-Host "  Stop:     Ctrl+C"
Write-Host ""

Push-Location $repoRoot
try {
    & go run ./cmd/drivevision serve
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }
}
finally {
    Pop-Location
}
