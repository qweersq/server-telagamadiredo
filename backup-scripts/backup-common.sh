#!/usr/bin/env bash
# Konfigurasi & helper bersama untuk script backup database (upload ke Cloudflare R2).
set -euo pipefail

BACKUP_SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKUP_ENV_FILE="${BACKUP_ENV_FILE:-$BACKUP_SCRIPT_DIR/.env.backup}"

if [ ! -f "$BACKUP_ENV_FILE" ]; then
  echo "Config tidak ditemukan: $BACKUP_ENV_FILE (copy dari .env.backup.sample)" >&2
  exit 1
fi

# Baca .env.backup baris per baris (tidak di-source) supaya nilai yang
# mengandung spasi tanpa tanda kutip tetap aman.
while IFS= read -r __line || [ -n "$__line" ]; do
  __line="${__line%$'\r'}"
  # buang spasi di awal baris
  __line="${__line#"${__line%%[![:space:]]*}"}"
  case "$__line" in
    '' | '#'*) continue ;;
  esac
  __line="${__line#export }"
  case "$__line" in
    *=*) ;;
    *)
      echo "Baris tidak valid di $BACKUP_ENV_FILE: $__line" >&2
      exit 1
      ;;
  esac
  __key="${__line%%=*}"
  __val="${__line#*=}"
  __key="${__key// /}"
  __key="${__key//$'\t'/}"
  case "$__val" in
    \"*\") __val="${__val#\"}"; __val="${__val%\"}" ;;
    \'*\') __val="${__val#\'}"; __val="${__val%\'}" ;;
  esac
  export "$__key=$__val"
done < "$BACKUP_ENV_FILE"
unset __line __key __val

: "${DB_HOST:?DB_HOST belum diisi di .env.backup}"
: "${DB_PORT:?DB_PORT belum diisi di .env.backup}"
: "${DB_NAME:?DB_NAME belum diisi di .env.backup}"
: "${DB_USER:?DB_USER belum diisi di .env.backup}"
: "${DB_PASSWORD:?DB_PASSWORD belum diisi di .env.backup}"
: "${BACKUP_BASE_DIR:?BACKUP_BASE_DIR belum diisi di .env.backup}"
: "${BACKUP_APP_NAME:?BACKUP_APP_NAME belum diisi di .env.backup (notasepatu|notagadget|telaga)}"
: "${R2_ENDPOINT:?R2_ENDPOINT belum diisi di .env.backup}"
: "${R2_BUCKET:?R2_BUCKET belum diisi di .env.backup}"
: "${R2_ACCESS_KEY_ID:?R2_ACCESS_KEY_ID belum diisi di .env.backup}"
: "${R2_SECRET_ACCESS_KEY:?R2_SECRET_ACCESS_KEY belum diisi di .env.backup}"

# Node dipakai untuk upload ke R2 (push-to-r2.js)
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
if [ -z "$NODE_BIN" ]; then
  echo "❌ node tidak ditemukan di PATH. Set NODE_BIN=/path/ke/node di .env.backup" >&2
  exit 1
fi

log() {
  printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}
