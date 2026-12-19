# 🗄️ Database Backup Scripts (Cloudflare R2)

Backup database ke **Cloudflare R2** (bucket privat `notasepatu-db-backup`) dalam dua jadwal:
- **Hourly** — setiap jam (menit ke-0), prefix `hourly/<app>/`
- **Daily** — setiap hari jam 03:00, prefix `daily/<app>/`

Satu bucket dipakai bersama untuk 3 aplikasi, dipisah lewat prefix:

```
hourly/notasepatu/2026-12-19_1400-notasepatu_new.sql.xz
hourly/notagadget/2026-12-19_1400-notagadget.sql.xz
hourly/telaga/2026-12-19_1400-telagamadiredo.sql.xz
daily/notasepatu/...
```

## Alur kerja

1. `mysqldump` database ke file `.sql`
2. **Validasi**: file tidak kosong, ada footer `-- Dump completed`, ada `CREATE TABLE`
3. XZ (-6, multi-thread) + validasi `xz -t`
4. **Upload ke R2** lewat `push-to-r2.js` → key `<tier>/<app>/<YYYY-MM-DD_HHmm>-<file>`
   + verifikasi `headObject` (ukuran harus sama)
5. Setelah upload **berhasil**, file backup lama di lokal dihapus dan diganti file terbaru
   (jika upload gagal, backup lama tetap dipertahankan)

**Retensi** diurus Object Lifecycle Rule bucket (bukan oleh script):
- prefix `hourly/` → hapus setelah **2 hari**
- prefix `daily/` → hapus setelah **14 hari**

## 📋 Setup

### 1. `.env.backup`

```bash
cd /home/notaapps/server-notasepatu/backup-scripts
cp .env.backup.sample .env.backup
chmod 600 .env.backup
nano .env.backup   # isi DB_PASSWORD + R2_ACCESS_KEY_ID + R2_SECRET_ACCESS_KEY
```

Variabel wajib: `BACKUP_APP_NAME`, `DB_*`, `BACKUP_BASE_DIR`, `R2_ENDPOINT`, `R2_BUCKET`,
`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`.

### 2. Test manual

```bash
bash hourly-backup.sh
bash daily-backup.sh

# uji upload tanpa menyentuh DB (dengan file dummy)
node push-to-r2.js /tmp/dummy.sql.xz hourly notasepatu
node push-to-r2.js /tmp/dummy.sql.xz hourly notasepatu --dry-run
```

### 3. Cron (user `notaapps`)

```cron
0 * * * * /home/notaapps/server-notasepatu/backup-scripts/hourly-backup.sh >> ~/logs/db-backup-hourly.log 2>&1
0 3 * * * /home/notaapps/server-notasepatu/backup-scripts/daily-backup.sh >> ~/logs/db-backup-daily.log 2>&1
```

> **Penting:** script harus executable (`chmod +x *.sh`). Cron tidak me-load nvm — kalau
> butuh node v22, set `NODE_BIN=/home/notaapps/.nvm/versions/node/v22.19.0/bin/node`
> di `.env.backup`.

## 🔒 Keamanan

- Bucket **privat**: Custom Domain & Public Development URL **jangan** diaktifkan.
- Dump berisi data pelanggan (password, telepon, alamat) — jangan pernah upload ke repo publik/GitHub.
- `.env.backup` tidak di-commit (lihat `.gitignore`).

## 🆘 Troubleshooting

| Gejala | Penyebab | Solusi |
|---|---|---|
| `Permission denied` | script belum executable | `chmod +x *.sh` |
| `xx belum diisi di .env.backup` | variabel belum ada | lengkapi `.env.backup` |
| `aws-sdk tidak ditemukan` | dependency belum ada | `npm i aws-sdk` di root project |
| `node tidak ditemukan di PATH` | cron PATH minim | set `NODE_BIN` di `.env.backup` |
| Upload gagal | kredensial R2 salah | cek `R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY` |
