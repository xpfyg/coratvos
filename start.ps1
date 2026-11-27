param(
  [switch]$BuildOnly,
  [switch]$Dev,
  [switch]$Tvos
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path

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
