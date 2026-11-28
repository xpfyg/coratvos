#!/bin/zsh
set -e

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"

if [[ -f "$ROOT_DIR/.env" ]]; then
  set -a
  source "$ROOT_DIR/.env"
  set +a
fi

chmod +x "$ROOT_DIR/scripts/setup-deps.sh" 2>/dev/null || true

if [[ "$1" == "--setup-deps" ]]; then
  bash "$ROOT_DIR/scripts/setup-deps.sh"
  exit 0
fi

if [[ "$1" != "--build-only" && "${CORA_SKIP_AUTO_DEPS:-0}" != "1" && -f "$ROOT_DIR/scripts/setup-deps.sh" ]]; then
  bash "$ROOT_DIR/scripts/setup-deps.sh" || true
fi

echo "⚡ [1/3] 正在构建 CoraOS 大屏前端 (TVWebUI)..."
cd "$ROOT_DIR/TVWebUI"
if [[ ! -d node_modules ]]; then
  npm install
fi
npm run build

echo "🔧 [2/3] 正在构建 CoraOS 跨平台底座 (CrossHost · Electron + mpv)..."
cd "$ROOT_DIR/CrossHost"
if [[ ! -d node_modules ]]; then
  npm install || ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" npm install
fi
npm run build
chmod +x "$ROOT_DIR/cora" 2>/dev/null || true

if [[ "$1" == "--build-only" ]]; then
  echo "✅ CoraOS 构建完成：$ROOT_DIR/CrossHost/dist/main.js"
  exit 0
fi

export CORA_ROOT="$ROOT_DIR"

if [[ "$1" == "--dev" ]]; then
  echo "🔥 [3/3] 启动 Vite HMR + Electron 开发模式..."
  cd "$ROOT_DIR/TVWebUI"
  npm run dev -- --port 5173 &
  VITE_PID=$!
  trap "kill $VITE_PID >/dev/null 2>&1 || true" EXIT
  sleep 1.5
  export CORA_VITE_URL="http://localhost:5173/tv/"
  cd "$ROOT_DIR/CrossHost"
  ./node_modules/.bin/electron dist/main.js
elif [[ "$1" == "--tvos" ]]; then
  echo "📺 [3/3] 启动 CoraOS 全屏独占 TVOS 模式..."
  cd "$ROOT_DIR/CrossHost"
  exec ./node_modules/.bin/electron dist/main.js --tvos
else
  echo "🚀 [3/3] 启动 CoraOS AI 原生客厅桌面..."
  cd "$ROOT_DIR/CrossHost"
  exec ./node_modules/.bin/electron dist/main.js
fi
