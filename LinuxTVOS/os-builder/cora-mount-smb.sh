#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# CoraOS Standalone Linux TVOS Kernel CIFS SMB Mount Helper
# Reads username (line 1) & password (line 2) from stdin so credentials never appear in argv/ps.
# ==============================================================================

if [[ "${1:-}" == "--unmount" ]]; then
  TARGET="${2:-}"
  if [[ ! "$TARGET" =~ ^/mnt/coraos-smb/[a-zA-Z0-9._-]+$ ]] || [[ "$TARGET" == *".."* ]]; then
    echo "非法的 SMB 卸载路径: $TARGET" >&2
    exit 1
  fi
  if mountpoint -q "$TARGET" 2>/dev/null; then
    umount "$TARGET" 2>/dev/null || umount -l "$TARGET"
  fi
  rmdir "$TARGET" 2>/dev/null || true
  exit 0
fi

HOST="${1:-}"
SHARE="${2:-}"

if [[ -z "$HOST" || -z "$SHARE" ]]; then
  echo "用法: cora-mount-smb.sh <host> <share>" >&2
  exit 1
fi

if [[ ! "$HOST" =~ ^[a-zA-Z0-9._:-]+$ ]]; then
  echo "无效的 SMB 主机名: $HOST" >&2
  exit 1
fi

if [[ "$SHARE" == *".."* || "$SHARE" == *"/"* || "$SHARE" == *"\\"* ]]; then
  echo "无效的 SMB 共享名: $SHARE" >&2
  exit 1
fi

IFS= read -r SMB_USER || SMB_USER=""
IFS= read -r SMB_PASS || SMB_PASS=""

SAFE_NAME="$(printf '%s_%s' "$HOST" "$SHARE" | tr -c 'a-zA-Z0-9._-' '_')"
MNT_DIR="/mnt/coraos-smb/${SAFE_NAME}"
mkdir -p "$MNT_DIR"

if mountpoint -q "$MNT_DIR" 2>/dev/null; then
  echo "$MNT_DIR"
  exit 0
fi

TVOS_UID="$(id -u tvos 2>/dev/null || echo 1000)"
TVOS_GID="$(id -g tvos 2>/dev/null || echo 1000)"
BASE_OPTS="iocharset=utf8,uid=${TVOS_UID},gid=${TVOS_GID},file_mode=0644,dir_mode=0755,nofail"

CRED_FILE=""
cleanup() {
  if [[ -n "$CRED_FILE" && -f "$CRED_FILE" ]]; then
    rm -f "$CRED_FILE"
  fi
}
trap cleanup EXIT

if [[ -n "$SMB_USER" ]]; then
  CRED_FILE="/run/coraos-cifs-$$.cred"
  (
    umask 077
    printf 'username=%s\npassword=%s\n' "$SMB_USER" "$SMB_PASS" > "$CRED_FILE"
  )
  AUTH_OPT="credentials=${CRED_FILE}"
else
  AUTH_OPT="guest"
fi

if ! mount -t cifs "//${HOST}/${SHARE}" "$MNT_DIR" -o "${AUTH_OPT},vers=3.0,${BASE_OPTS}" 2>/dev/null; then
  mount -t cifs "//${HOST}/${SHARE}" "$MNT_DIR" -o "${AUTH_OPT},vers=2.1,${BASE_OPTS}"
fi

echo "$MNT_DIR"
