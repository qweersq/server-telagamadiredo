# 🗄️ Database Backup Scripts (Telagamadiredo)

Backup database Telagamadiredo ke GitHub dalam dua jadwal:
- **Hourly** — setiap jam (menit ke-30), branch `hourly`
- **Daily** — setiap hari jam 00:00, branch `main`

## Alur kerja (satu sumber logika)

1. `mysqldump` database ke file `.sql`
2. **Validasi**: file tidak kosong, ada footer `-- Dump completed`, ada `CREATE TABLE`
3. XZ (-6, multi-thread) + validasi `xz -t`
4. **Upload ke GitHub**: dibuat sebagai 1 commit orphan lalu `git push --force` ke branch tujuan
   → history branch selalu hanya berisi 1 commit / 1 file terbaru (tidak menumpuk di GitHub)
5. Setelah upload **berhasil**, file backup lama di lokal dihapus dan diganti file terbaru
   (jika upload gagal, backup lama tetap dipertahankan)

## 📋 Setup

### 1. SSH key untuk GitHub (user `notasepatu`)

```bash
ssh -T git@github.com   # harus: Hi <username>! You've successfully authenticated
```

### 2. Konfigurasi `.env.backup`

```bash
cd ~/apps/server-telagamadiredo/backup-scripts
cp .env.backup.sample .env.backup
chmod 600 .env.backup
nano .env.backup    # isi DB_PASSWORD, BACKUP_BASE_DIR, GITHUB_REPO_URL
```

### 3. Test manual

```bash
cd ~/apps/server-telagamadiredo/backup-scripts
bash hourly-backup.sh
bash daily-backup.sh
```

### 4. Setup cron (jalankan sebagai user `notasepatu`)

```bash
crontab -e
```

Tambahkan:

```cron
# Backup database telagamadiredo hourly — menit ke-30 setiap jam
30 * * * * cd /home/notasepatu/apps/server-telagamadiredo && bash backup-scripts/hourly-backup.sh >> /home/notasepatu/logs/backup-telaga-hourly.log 2>&1

# Backup database telagamadiredo daily — jam 00:00
0 0 * * * cd /home/notasepatu/apps/server-telagamadiredo && bash backup-scripts/daily-backup.sh >> /home/notasepatu/logs/backup-telaga-daily.log 2>&1
```

> **Catatan menit ke-30:** dipilih supaya tidak bertabrakan dengan backup NotaSepatu
> (hourly menit ke-15, berjalan ~5–6 menit karena DB ~500 MB). DB Telagamadiredo kecil
> (±1 detik), jadi tidak berat.
>
> **Catatan timezone:** cron memakai timezone server. Di VM ini timezone sudah `Asia/Jakarta`,
> jadi `0 0 * * *` = 00:00 WIB.

## 📂 File

```
backup-scripts/
├── .env.backup          # Kredensial (JANGAN commit, ada di .gitignore)
├── .env.backup.sample   # contoh konfigurasi
├── backup-common.sh     # load env + helper log
├── backup-db.sh         # dump + validasi
├── push-to-github.sh    # upload 1 file (force push, history 1 commit)
├── hourly-backup.sh     # orkestrasi backup per jam
└── daily-backup.sh      # orkestrasi backup harian
```

Lokal (di VM):

```
/home/notasepatu/backups/telagamadiredo/
├── hourly/telagamadiredo.sql.xz   # hanya file terbaru
└── daily/telagamadiredo.sql.xz    # hanya file terbaru
```

GitHub: `git@github.com:qweersq/backup-db-telagamadiredo.git`
- branch `hourly` → `hourly/telagamadiredo.sql.xz`
- branch `main` → `daily/telagamadiredo.sql.xz`

## ♻️ Restore dari GitHub

```bash
git clone --branch main --depth 1 git@github.com:qweersq/backup-db-telagamadiredo.git restore
cd restore
xz -d -c daily/telagamadiredo.sql.xz | mysql -u notasepatu -p telagamadiredo
```

Untuk backup hourly, ganti `--branch main` menjadi `--branch hourly` dan ambil
`hourly/telagamadiredo.sql.xz`.

## 🔧 Troubleshooting

- **Upload gagal** → cek `ssh -T git@github.com` dan log
  (`tail -f ~/logs/backup-telaga-hourly.log`). Backup lama tetap aman di lokal.
- **Dump tidak lengkap** → script berhenti sebelum upload; cek pesan error di log.
- **Dua backup bersamaan** → dilindungi `flock`, run berikutnya otomatis dilewati.
- **mysqldump error 1577 / 1558** → jangan pakai `--events` / `--routines` (script ini tidak memakainya).

## 🚨 Catatan

1. **Repo backup WAJIB private** (dump berisi data pelanggan).
2. **JANGAN commit `.env.backup`**.
3. Test restore minimal 1x per bulan.
