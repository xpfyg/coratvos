param(
  [switch]$BuildOnly,
  [switch]$Dev,
  [switch]$Tvos,
  [switch]$SetupDeps
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$SetupScript = Join-Path $RootDir "scripts\setup-deps.ps1"

if ($SetupDeps) {
  if (Test-Path $SetupScript) { & $SetupScript }
  exit 0
}

if (-not $BuildOnly -and $env:CORA_SKIP_AUTO_DEPS -ne "1" -and (Test-Path $SetupScript)) {
  try { & $SetupScript } catch { Write-Warning "自动依赖检查跳过：$($_.Exception.Message)" }
}

Write-Host "⚡ [1/3] 构建 CoraOS 大屏前端 (TVWebUI)..."
Push-Location (Join-Path $RootDir "TVWebUI")
if (-not (Test-Path "node_modules")) { npm install }
npm run build
Pop-Location

Write-Host "🔧 [2/3] 构建 CoraOS 跨平台底座 (CrossHost)..."
Push-Location (Join-Path $RootDir "CrossHost")
if (-not (Test-Path "node_modules")) { npm install }
npm run build
Pop-Location

if ($BuildOnly) {
  Write-Host "✅ CoraOS 构建完成！"
  exit 0
}

$env:CORA_ROOT = $RootDir
Push-Location (Join-Path $RootDir "CrossHost")
$ElectronBin = ".\node_modules\.bin\electron.cmd"
if ($Tvos) {
  & $ElectronBin dist/main.js --tvos
} elseif ($Dev) {
  $viteJob = Start-Process -FilePath "npm.cmd" -ArgumentList "run dev -- --port 5173" -WorkingDirectory (Join-Path $RootDir "TVWebUI") -PassThru
  Start-Sleep -Seconds 2
  $env:CORA_VITE_URL = "http://localhost:5173/tv/"
  try {
    & $ElectronBin dist/main.js
  } finally {
    if ($viteJob -and -not $viteJob.HasExited) { Stop-Process -Id $viteJob.Id -Force }
  }
} else {
  & $ElectronBin dist/main.js
}
Pop-Location
