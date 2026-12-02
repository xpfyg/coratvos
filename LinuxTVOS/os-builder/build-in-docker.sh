#!/usr/bin/env bash
set -euo pipefail

# Build CoraOS standalone x86_64 TVOS OS image inside a Linux/amd64 Docker container.
# Usage:
#   bash LinuxTVOS/os-builder/build-in-docker.sh --deb ./CoraOS-linux-amd64.deb --version v3.0.0 --with-iso
# Optional CN mirror acceleration:
#   CORA_APT_MIRROR=https://mirrors.tuna.tsinghua.edu.cn/debian bash LinuxTVOS/os-builder/build-in-docker.sh ...

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
IMAGE_TAG="coraos-tvos-builder:bookworm"

if ! command -v docker >/dev/null 2>&1; then
  echo "未检测到 Docker，请在 Linux 主机直接运行 sudo bash LinuxTVOS/os-builder/build-tvos-image.sh 或使用 GitHub Actions (build-tvos-os.yml)。" >&2
  exit 1
fi

echo "==> 构建或复用镜像构建容器 ($IMAGE_TAG · linux/amd64)..."
docker build --platform linux/amd64 -t "$IMAGE_TAG" -f "$SCRIPT_DIR/Dockerfile" "$SCRIPT_DIR"

echo "==> 在容器中执行 CoraOS TVOS 镜像打包..."
docker run --rm --privileged \
  --platform linux/amd64 \
  -e CORA_APT_MIRROR="${CORA_APT_MIRROR:-http://deb.debian.org/debian}" \
  -e CORA_SECURITY_MIRROR="${CORA_SECURITY_MIRROR:-http://security.debian.org/debian-security}" \
  -v "$REPO_ROOT:/workspace" \
  -w /workspace \
  "$IMAGE_TAG" \
  LinuxTVOS/os-builder/build-tvos-image.sh "$@"
