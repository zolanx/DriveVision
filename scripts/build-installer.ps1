param(
  [string]$Channel = "internal-preview",
  [string]$OutputDir = "",
  [switch]$SkipFrontend
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if (-not $OutputDir) { $OutputDir = Join-Path $root "dist\windows" }
$OutputDir = [System.IO.Path]::GetFullPath($OutputDir)
$version = (Get-Content -LiteralPath (Join-Path $root "internal\version\VERSION") -Raw).Trim()
$stage = Join-Path $OutputDir "stage"
$module = "github.com/zolanx/drivevision/internal/version"
$ldBase = "-s -w -X $module.BuildChannel=$Channel"

New-Item -ItemType Directory -Force -Path $stage | Out-Null

if (-not $SkipFrontend) {
  Push-Location (Join-Path $root "web")
  try {
    if (-not (Test-Path -LiteralPath "node_modules")) {
      npm ci
      if ($LASTEXITCODE -ne 0) { throw "npm ci failed" }
    }
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "npm run build failed" }
  } finally {
    Pop-Location
  }
}

Push-Location $root
try {
  go build -trimpath -ldflags "-H=windowsgui $ldBase" -o (Join-Path $stage "DriveVision.exe") ./cmd/drivevision-desktop
  if ($LASTEXITCODE -ne 0) { throw "go build DriveVision.exe failed" }
  go build -trimpath -ldflags $ldBase -o (Join-Path $stage "drivevision-cli.exe") ./cmd/drivevision
  if ($LASTEXITCODE -ne 0) { throw "go build drivevision-cli.exe failed" }
} finally {
  Pop-Location
}

$makensis = @(
  (Get-Command makensis -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue),
  "${env:ProgramFiles(x86)}\NSIS\makensis.exe",
  "$env:ProgramFiles\NSIS\makensis.exe"
) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
if (-not $makensis) {
  throw "未找到 makensis。请先安装 NSIS 3.x：winget install --id NSIS.NSIS -e"
}

$suffix = if ($Channel -eq "") { "" } elseif ($Channel -eq "internal-preview") { "-internal" } else { "-$Channel" }
$outFile = Join-Path $OutputDir "DriveVision-$version$suffix-setup.exe"
& $makensis /V2 "/DAPP_VERSION=$version" "/DCHANNEL=$Channel" "/DSOURCE_DIR=$stage" "/DOUT_FILE=$outFile" (Join-Path $root "installer\windows\DriveVision.nsi")
if ($LASTEXITCODE -ne 0) { throw "makensis failed with exit code $LASTEXITCODE" }
if (-not (Test-Path -LiteralPath $outFile)) { throw "installer was not produced: $outFile" }

$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $outFile).Hash
$label = if ($Channel -eq "internal-preview") { "内部预览（未签名）" } elseif ($Channel -eq "") { "正式版" } else { $Channel }
$notesName = if ($Channel -eq "internal-preview") { "DriveVision-$version-internal-preview-notes.md" } else { "DriveVision-$version-release-notes.md" }
$notes = @"
# 盘影 DriveVision $version $label

- 构建渠道：$Channel
- 版本：$version
- 安装包：$(Split-Path -Leaf $outFile)（$((Get-Item -LiteralPath $outFile).Length) 字节）
- SHA-256：$hash
- 签名状态：$(if ($Channel -eq "internal-preview") { "未签名，仅用于内部测试，不要公开分发" } else { "见发布流程签名记录" })
- 安装位置：%LOCALAPPDATA%\Programs\DriveVision（按用户安装，无需管理员权限）
- 数据目录：%LOCALAPPDATA%\DriveVision（卸载默认保留，勾选“同时删除应用数据”才移除）
- WebView2：缺失时安装器联网安装 Evergreen Runtime；失败时给出下载地址
- 随包组件：DriveVision.exe、drivevision-cli.exe（支持 import）、卸载程序
"@
Set-Content -LiteralPath (Join-Path $OutputDir $notesName) -Value $notes -Encoding UTF8

Write-Host "installer: $outFile"
Write-Host "sha256:    $hash"
Write-Host "notes:     $(Join-Path $OutputDir $notesName)"
