#!/usr/bin/env bash
# Upload satu file backup ke GitHub.
# Setiap upload dibuat sebagai satu commit tunggal (orphan) lalu force push,
# sehingga history branch selalu berisi 1 file terbaru saja (tidak menumpuk).
#
# Usage: push-to-github.sh <file.sql.xz> <branch> <path-di-repo> <commit message>
set -euo pipefail

BACKUP_SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
. "$BACKUP_SCRIPT_DIR/backup-common.sh"

FILE="${1:?Usage: push-to-github.sh <file.sql.xz> <branch> <path-di-repo> <message>}"
BRANCH="${2:?branch wajib diisi}"
DEST_PATH="${3:?path di repo wajib diisi}"
MSG="${4:?commit message wajib diisi}"

if [ ! -f "$FILE" ]; then
  log "❌ File backup tidak ditemukan: $FILE"
  exit 1
fi

TMP_DIR="$(mktemp -d)"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT

mkdir -p "$TMP_DIR/$(dirname "$DEST_PATH")"
cp "$FILE" "$TMP_DIR/$DEST_PATH"

git -C "$TMP_DIR" init -q
git -C "$TMP_DIR" config user.name "$GIT_AUTHOR_NAME"
git -C "$TMP_DIR" config user.email "$GIT_AUTHOR_EMAIL"
git -C "$TMP_DIR" add "$DEST_PATH"
git -C "$TMP_DIR" commit -q -m "$MSG"
git -C "$TMP_DIR" push -q --force "$GITHUB_REPO_URL" "HEAD:refs/heads/$BRANCH"

log "✅ Terupload ke GitHub (branch ${BRANCH}, file ${DEST_PATH})"

