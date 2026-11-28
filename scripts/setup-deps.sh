#!/usr/bin/env bash
set -e

echo "📦 正在检查 CoraOS 跨平台系统依赖 (macOS / Linux)..."

OS="$(uname -s)"

if [[ "$OS" == "Darwin" ]]; then
  BREW_BIN="$(command -v brew || true)"
  if [[ -z "$BREW_BIN" && -x /opt/homebrew/bin/brew ]]; then
    BREW_BIN="/opt/homebrew/bin/brew"
  elif [[ -z "$BREW_BIN" && -x /usr/local/bin/brew ]]; then
    BREW_BIN="/usr/local/bin/brew"
  fi

  if [[ -z "$BREW_BIN" ]]; then
    echo "⚠️ 未检测到 Homebrew，跳过系统库自动安装（如需 4K 杜比直通与蓝牙控制请先安装 brew: https://brew.sh）。"
    exit 0
  fi

  MISSING=()
  command -v mpv >/dev/null 2>&1 || [[ -x /opt/homebrew/bin/mpv ]] || [[ -x /usr/local/bin/mpv ]] || MISSING+=("mpv")
  command -v ffmpeg >/dev/null 2>&1 || [[ -x /opt/homebrew/bin/ffmpeg ]] || [[ -x /usr/local/bin/ffmpeg ]] || MISSING+=("ffmpeg")
  command -v blueutil >/dev/null 2>&1 || [[ -x /opt/homebrew/bin/blueutil ]] || [[ -x /usr/local/bin/blueutil ]] || MISSING+=("blueutil")
  command -v SwitchAudioSource >/dev/null 2>&1 || [[ -x /opt/homebrew/bin/SwitchAudioSource ]] || [[ -x /usr/local/bin/SwitchAudioSource ]] || MISSING+=("switchaudio-osx")

  if [[ ${#MISSING[@]} -gt 0 ]]; then
    echo "⬇️ 正在通过 Homebrew 安装缺失组件：${MISSING[*]} ..."
    HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 "$BREW_BIN" install "${MISSING[@]}" || true
  else
    echo "✅ macOS 所需组件 (mpv / ffmpeg / blueutil / switchaudio-osx) 均已就绪。"
  fi
  exit 0
fi

if [[ "$OS" == "Linux" ]]; then
  SUDO=""
  if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
    if sudo -n true >/dev/null 2>&1; then
      SUDO="sudo -n"
    else
      echo "⚠️ 非 root 且未开启免密 sudo，跳过自动安装系统包；可稍后在「系统设置」或手动运行包管理器安装 mpv ffmpeg bluez。"
      exit 0
    fi
  fi

  if command -v apt-get >/dev/null 2>&1; then
    MISSING=()
    command -v mpv >/dev/null 2>&1 || MISSING+=("mpv")
    command -v ffmpeg >/dev/null 2>&1 || MISSING+=("ffmpeg")
    command -v bluetoothctl >/dev/null 2>&1 || MISSING+=("bluez")
    command -v pactl >/dev/null 2>&1 || MISSING+=("pulseaudio-utils")
    if [[ ${#MISSING[@]} -gt 0 ]]; then
      echo "⬇️ 正在通过 apt 安装缺失组件：${MISSING[*]} ..."
      DEBIAN_FRONTEND=noninteractive $SUDO apt-get update -qq || true
      DEBIAN_FRONTEND=noninteractive $SUDO apt-get install -y "${MISSING[@]}" || true
    fi
  elif command -v pacman >/dev/null 2>&1; then
    MISSING=()
    command -v mpv >/dev/null 2>&1 || MISSING+=("mpv")
    command -v ffmpeg >/dev/null 2>&1 || MISSING+=("ffmpeg")
    command -v bluetoothctl >/dev/null 2>&1 || MISSING+=("bluez-utils")
    if [[ ${#MISSING[@]} -gt 0 ]]; then
      echo "⬇️ 正在通过 pacman 安装缺失组件：${MISSING[*]} ..."
      $SUDO pacman -S --noconfirm --needed "${MISSING[@]}" || true
    fi
  elif command -v dnf >/dev/null 2>&1; then
    MISSING=()
    command -v mpv >/dev/null 2>&1 || MISSING+=("mpv")
    command -v ffmpeg >/dev/null 2>&1 || MISSING+=("ffmpeg")
    command -v bluetoothctl >/dev/null 2>&1 || MISSING+=("bluez")
    if [[ ${#MISSING[@]} -gt 0 ]]; then
      echo "⬇️ 正在通过 dnf 安装缺失组件：${MISSING[*]} ..."
      $SUDO dnf install -y "${MISSING[@]}" || true
    fi
  fi
  echo "✅ Linux 依赖检查完成。"
fi
