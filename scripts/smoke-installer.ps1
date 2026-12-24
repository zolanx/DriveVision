param(
  [Parameter(Mandatory = $true)][string]$Installer,
  [string]$ExpectedChannel = "internal-preview"
)

$ErrorActionPreference = "Stop"
$installerPath = (Resolve-Path -LiteralPath $Installer).Path
$version = (Get-Content -LiteralPath (Join-Path $PSScriptRoot "..\internal\version\VERSION") -Raw).Trim()
$smokeRoot = Join-Path $env:TEMP ("dv-smoke-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
$lad = Join-Path $smokeRoot "LocalAppData"
$oldLad = $env:LOCALAPPDATA
New-Item -ItemType Directory -Force -Path $lad | Out-Null

$inst = Join-Path $lad "Programs\DriveVision"
$dataDir = Join-Path $lad "DriveVision"
$desktopLnk = Join-Path ([Environment]::GetFolderPath("Desktop")) "盘影.lnk"
$startLnk = Join-Path ([Environment]::GetFolderPath("Programs")) "盘影.lnk"
$uninstallKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\DriveVision"
$appProc = $null

function Assert([bool]$Condition, [string]$Message) {
  if (-not $Condition) { throw "SMOKE FAIL: $Message" }
  Write-Host "PASS: $Message"
}

function Invoke-Installer([string[]]$ExtraArgs = @()) {
  $argv = @("/S") + $ExtraArgs
  $p = Start-Process -FilePath $installerPath -ArgumentList $argv -Wait -PassThru
  Assert ($p.ExitCode -eq 0) "installer exit code 0"
}

function Invoke-Uninstall([string[]]$ExtraArgs = @()) {
  $uninstaller = Join-Path $inst "Uninstall.exe"
  Assert (Test-Path -LiteralPath $uninstaller) "uninstaller present"
  $argv = @("/S") + $ExtraArgs
  $p = Start-Process -FilePath $uninstaller -ArgumentList $argv -Wait -PassThru
  Assert ($p.ExitCode -eq 0) "uninstaller exit code 0 ($($ExtraArgs -join ' '))"
  Start-Sleep -Milliseconds 800
}

try {
  $env:LOCALAPPDATA = $lad

  Invoke-Installer
  Assert (Test-Path -LiteralPath (Join-Path $inst "DriveVision.exe")) "DriveVision.exe installed"
  Assert (Test-Path -LiteralPath (Join-Path $inst "drivevision-cli.exe")) "drivevision-cli.exe installed"
  Assert (Test-Path -LiteralPath $desktopLnk) "desktop shortcut created"
  Assert (Test-Path -LiteralPath $startLnk) "start menu shortcut created"
  $reg = Get-ItemProperty -LiteralPath $uninstallKey
  Assert ($reg.DisplayVersion -eq $version) "uninstall entry version is $version"
  Assert ($reg.InstallLocation -eq $inst) "uninstall entry install location is isolated"
  if ($ExpectedChannel -eq "internal-preview") {
    Assert ($reg.DisplayName -like "*$version*") "uninstall entry name carries version"
    Assert ((Get-AuthenticodeSignature -LiteralPath $installerPath).Status -eq "NotSigned") "internal preview installer is unsigned"
  }

  $cli = Join-Path $inst "drivevision-cli.exe"
  Assert ((& $cli version | Out-String).Trim() -eq $version) "cli reports $version"

  $appProc = Start-Process -FilePath (Join-Path $inst "DriveVision.exe") -PassThru `
    -RedirectStandardOutput (Join-Path $smokeRoot "app-stdout.log") `
    -RedirectStandardError (Join-Path $smokeRoot "app-stderr.log")
  $health = $null
  for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 800
    try {
      $health = Invoke-RestMethod -Uri "http://127.0.0.1:18480/api/health" -TimeoutSec 2
      break
    } catch {}
  }
  Assert ($null -ne $health) "desktop health endpoint reachable"
  Assert ($health.version -eq $version) "health version is $version"
  Assert ($health.desktop -eq $true) "health reports desktop mode"
  if ($ExpectedChannel) {
    Assert ($health.buildChannel -eq $ExpectedChannel) "health build channel is $ExpectedChannel"
  }
  Assert (Test-Path -LiteralPath (Join-Path $dataDir "drivevision.db")) "database created in isolated data dir"
  Assert (Test-Path -LiteralPath (Join-Path $dataDir "secret.key")) "secret key created in isolated data dir"

  if (-not $appProc.HasExited) { Stop-Process -Id $appProc.Id -Force }
  $appProc = $null
  Start-Sleep -Milliseconds 800

  $importTarget = Join-Path $smokeRoot "import-target.db"
  & $cli import --from (Join-Path $dataDir "drivevision.db") --to $importTarget --force | Out-Null
  Assert ($LASTEXITCODE -eq 0) "cli import from desktop database succeeds"

  Invoke-Uninstall
  Assert (-not (Test-Path -LiteralPath $inst)) "install dir removed by uninstall"
  Assert (-not (Test-Path -LiteralPath $desktopLnk)) "desktop shortcut removed by uninstall"
  Assert (-not (Test-Path -LiteralPath $startLnk)) "start menu shortcut removed by uninstall"
  Assert (-not (Test-Path -LiteralPath $uninstallKey)) "uninstall registry key removed"
  Assert (Test-Path -LiteralPath (Join-Path $dataDir "drivevision.db")) "data kept by default uninstall"

  Invoke-Installer
  Invoke-Uninstall -ExtraArgs @("/DELETEAPPDATA")
  Assert (-not (Test-Path -LiteralPath $inst)) "install dir removed by data-deleting uninstall"
  Assert (-not (Test-Path -LiteralPath $dataDir)) "data dir removed when delete is requested"
  Write-Host "SMOKE OK"
} finally {
  if ($appProc -and -not $appProc.HasExited) { Stop-Process -Id $appProc.Id -Force -ErrorAction SilentlyContinue }
  $env:LOCALAPPDATA = $oldLad
  if (Test-Path -LiteralPath (Join-Path $inst "Uninstall.exe")) {
    Start-Process -FilePath (Join-Path $inst "Uninstall.exe") -ArgumentList "/S" -Wait | Out-Null
  }
  $tempRoot = [System.IO.Path]::GetFullPath($env:TEMP).TrimEnd("\")
  $resolved = [System.IO.Path]::GetFullPath($smokeRoot)
  if ($resolved.StartsWith($tempRoot + "\") -and (Split-Path $resolved -Leaf) -like "dv-smoke-*" -and (Test-Path -LiteralPath $resolved)) {
    [System.IO.Directory]::Delete($resolved, $true)
  }
}
