[CmdletBinding()]
param(
    [int]$BackendPort = 8080,
    [int]$FrontendPort = 5173,
    [switch]$Install,
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot

$shell = (Get-Process -Id $PID -ErrorAction Stop).Path
if (-not $shell) {
    throw "Could not resolve the current PowerShell executable."
}

function Start-DevWindow {
    param(
        [string]$ScriptPath,
        [string[]]$ScriptArgs
    )

    $arguments = @(
        "-NoLogo",
        "-NoExit",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        ('"' + $ScriptPath + '"')
    ) + $ScriptArgs

    return Start-Process -FilePath $shell `
        -ArgumentList $arguments `
        -WorkingDirectory $repoRoot `
        -WindowStyle Normal `
        -PassThru
}

function Wait-Http {
    param(
        [string]$Url,
        [int]$TimeoutSeconds = 30
    )

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        try {
            $response = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 2
            if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 500) {
                return $true
            }
        }
        catch {
        }
        Start-Sleep -Milliseconds 500
    }
    return $false
}

$backendScript = Join-Path $PSScriptRoot "dev-backend.ps1"
$frontendScript = Join-Path $PSScriptRoot "dev-frontend.ps1"

Write-Host "Starting DriveVision backend on port $BackendPort..."
$backend = Start-DevWindow -ScriptPath $backendScript -ScriptArgs @("-Port", [string]$BackendPort)

if (Wait-Http -Url "http://localhost:$BackendPort/api/health" -TimeoutSeconds 30) {
    Write-Host "Backend is ready."
}
else {
    Write-Warning "Backend did not become ready in 30 seconds. Check its PowerShell window."
}

$frontendArgs = @("-Port", [string]$FrontendPort, "-BackendPort", [string]$BackendPort)
if ($Install) {
    $frontendArgs += "-Install"
}

Write-Host "Starting DriveVision frontend on port $FrontendPort..."
$frontend = Start-DevWindow -ScriptPath $frontendScript -ScriptArgs $frontendArgs

if (Wait-Http -Url "http://localhost:$FrontendPort" -TimeoutSeconds 20) {
    Write-Host "Frontend is ready."
}
else {
    Write-Warning "Frontend did not become ready in 20 seconds. Check its PowerShell window."
}

if (-not $NoBrowser) {
    Start-Process "http://localhost:$FrontendPort"
}

Write-Host ""
Write-Host "Frontend: http://localhost:$FrontendPort"
Write-Host "Backend:  http://localhost:$BackendPort"
Write-Host "PIDs:     backend=$($backend.Id) frontend=$($frontend.Id)"
Write-Host "Close the two PowerShell windows to stop the servers."
