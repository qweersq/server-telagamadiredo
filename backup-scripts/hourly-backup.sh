#!/usr/bin/env bash
# Backup per jam:
#   1. dump database + validasi
#   2. kompres xz (rasio tinggi) + validasi
#   3. upload ke GitHub (force push, 1 commit / 1 file)
#   4. setelah upload berhasil -> hapus backup lama di lokal (tidak menumpuk)
set -euo pipefail

BACKUP_SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
. "$BACKUP_SCRIPT_DIR/backup-common.sh"

command -v xz >/dev/null 2>&1 || { log "❌ xz tidak terinstall (apt install xz-utils)"; exit 1; }

WORK_DIR="$BACKUP_BASE_DIR/hourly"
BRANCH="$GITHUB_HOURLY_BRANCH"
DEST_PATH="hourly/${DB_NAME}.sql.xz"
LOCAL_FILE="$WORK_DIR/${DB_NAME}.sql.xz"

mkdir -p "$WORK_DIR"

# Cegah dua proses backup berjalan bersamaan
exec 9>"$WORK_DIR/.backup.lock"
if ! flock -n 9; then
  log "Backup hourly sebelumnya masih berjalan, dilewati."
  exit 0
fi

TMP_DIR="$(mktemp -d)"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT

DUMP="$TMP_DIR/${DB_NAME}.sql"
ARC="$TMP_DIR/${DB_NAME}.sql.xz"

bash "$BACKUP_SCRIPT_DIR/backup-db.sh" "$DUMP"
xz -6 -T0 -q -c "$DUMP" > "$ARC"
rm -f "$DUMP"

if ! xz -t "$ARC"; then
  log "❌ File xz rusak, upload dibatalkan."
  exit 1
fi

log "Ukuran arsip: $(du -h "$ARC" | cut -f1)"

if ! bash "$BACKUP_SCRIPT_DIR/push-to-github.sh" \
      "$ARC" "$BRANCH" "$DEST_PATH" \
      "backup hourly: $(date '+%Y-%m-%d %H:%M')"; then
  log "❌ Upload hourly ke GitHub gagal. Backup lama dipertahankan."
  exit 1
fi

# Upload sukses -> ganti file lokal lama dengan yang baru
find "$WORK_DIR" -maxdepth 1 -type f \( -name '*.sql.gz' -o -name '*.sql.zst' -o -name '*.sql.xz' \) -delete
cp "$ARC" "$LOCAL_FILE"

log "✅ Backup hourly selesai. File lokal: $LOCAL_FILE"

