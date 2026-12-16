#!/usr/bin/env bash
# Dump database MySQL/MariaDB ke file .sql lalu validasi hasilnya.
# Usage: backup-db.sh <output.sql>
set -euo pipefail

BACKUP_SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
. "$BACKUP_SCRIPT_DIR/backup-common.sh"

OUT="${1:?Usage: backup-db.sh <output.sql>}"
mkdir -p "$(dirname "$OUT")"

log "Dump database ${DB_NAME} -> ${OUT}"

MYSQL_PWD="$DB_PASSWORD" mysqldump \
  -h"$DB_HOST" -P"$DB_PORT" -u"$DB_USER" \
  --single-transaction --quick --triggers \
  --default-character-set=utf8mb4 \
  "$DB_NAME" > "$OUT"

if [ ! -s "$OUT" ]; then
  log "❌ Dump kosong: $OUT"
  exit 1
fi

# mysqldump hanya menulis footer ini kalau dump selesai lengkap
if ! tail -n 5 "$OUT" | grep -q '^-- Dump completed'; then
  log "❌ Dump tidak lengkap (footer '-- Dump completed' tidak ada): $OUT"
  exit 1
fi

if ! grep -q '^CREATE TABLE' "$OUT"; then
  log "❌ Dump tidak berisi tabel: $OUT"
  exit 1
fi

log "✅ Dump selesai & valid ($(du -h "$OUT" | cut -f1))"

