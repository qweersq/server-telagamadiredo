#!/usr/bin/env bash
# Konfigurasi & helper bersama untuk script backup Telagamadiredo.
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
: "${GITHUB_REPO_URL:?GITHUB_REPO_URL belum diisi di .env.backup}"

GITHUB_HOURLY_BRANCH="${GITHUB_HOURLY_BRANCH:-hourly}"
GITHUB_DAILY_BRANCH="${GITHUB_DAILY_BRANCH:-main}"
GIT_AUTHOR_NAME="${GIT_AUTHOR_NAME:-Telagamadiredo Backup}"
GIT_AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-backup@telagamadiredo.id}"

# Jangan pernah menunggu input interaktif (penting saat dijalankan dari cron)
export GIT_TERMINAL_PROMPT=0
export GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new}"

log() {
  printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}
