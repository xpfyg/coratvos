$ErrorActionPreference = "Continue"

Write-Host "📦 正在检查 CoraOS 跨平台系统依赖 (Windows)..."

function Has-Exe($name, $extraPaths) {
  if (Get-Command $name -ErrorAction SilentlyContinue) { return $true }
  foreach ($p in $extraPaths) {
    if (Test-Path $p) { return $true }
  }
  return $false
}

$needMpv = -not (Has-Exe "mpv.exe" @(
  "C:\Program Files\mpv\mpv.exe",
  (Join-Path $env:USERPROFILE "scoop\shims\mpv.exe"),
  (Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links\mpv.exe")
))
$needFfmpeg = -not (Has-Exe "ffmpeg.exe" @(
  "C:\Program Files\ffmpeg\bin\ffmpeg.exe",
  (Join-Path $env:USERPROFILE "scoop\shims\ffmpeg.exe"),
  (Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links\ffmpeg.exe")
))

if (-not $needMpv -and -not $needFfmpeg) {
  Write-Host "✅ Windows 所需组件 (mpv / ffmpeg) 均已就绪。"
  exit 0
}

if (Get-Command winget -ErrorAction SilentlyContinue) {
  if ($needMpv) {
    Write-Host "⬇️ 正在通过 winget 安装 mpv..."
    winget install --id shinchiro.mpv -e --silent --accept-package-agreements --accept-source-agreements
  }
  if ($needFfmpeg) {
    Write-Host "⬇️ 正在通过 winget 安装 ffmpeg..."
    winget install --id Gyan.FFmpeg -e --silent --accept-package-agreements --accept-source-agreements
  }
} elseif (Get-Command scoop -ErrorAction SilentlyContinue) {
  if ($needMpv) { scoop install mpv }
  if ($needFfmpeg) { scoop install ffmpeg }
} else {
  Write-Host "⚠️ 未检测到 winget 或 scoop，可在 CoraOS 「系统设置 → 通用与账户」中查看依赖或手动安装 mpv 与 ffmpeg。"
}
