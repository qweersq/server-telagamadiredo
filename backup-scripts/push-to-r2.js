#!/usr/bin/env node
/**
 * Upload satu file backup database ke Cloudflare R2.
 *
 * Usage:
 *   node push-to-r2.js <file> <tier> <app> [--dry-run]
 *
 *     file  : file backup (.sql.xz) yang akan diupload
 *     tier  : hourly | daily
 *     app   : slug aplikasi (notasepatu | notagadget | telaga)
 *
 * Key tujuan di bucket:
 *   <tier>/<app>/<YYYY-MM-DD_HHmm>-<nama-file>
 *   contoh: hourly/notasepatu/2026-12-19_1400-notasepatu_new.sql.xz
 *
 * Retensi diurus oleh Object Lifecycle Rule bucket:
 *   hourly/ -> hapus setelah 2 hari
 *   daily/  -> hapus setelah 14 hari
 *
 * Env (diparse dari .env.backup oleh backup-common.sh):
 *   R2_ENDPOINT          (wajib)
 *   R2_BUCKET            (wajib)
 *   R2_ACCESS_KEY_ID     (wajib)
 *   R2_SECRET_ACCESS_KEY (wajib)
 *
 * Exit code: 0 sukses, 1 gagal.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const VALID_TIERS = ['hourly', 'daily'];

function log(msg) {
  const now = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const ts =
    `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ` +
    `${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}`;
  console.log(`[${ts}] ${msg}`);
}

function fail(msg) {
  console.error(`❌ ${msg}`);
  process.exit(1);
}

function stamp() {
  const now = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}_${p(now.getHours())}${p(now.getMinutes())}`;
}

/** Cari aws-sdk: utamakan dari node_modules repo, fallback beberapa lokasi umum. */
function loadAws() {
  const candidates = [
    'aws-sdk',
    path.join(__dirname, '..', 'node_modules', 'aws-sdk'),
    process.env.AWS_SDK_PATH || '',
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      return require(c);
    } catch (_) {
      /* coba berikutnya */
    }
  }
  fail('aws-sdk tidak ditemukan. Jalankan `npm i aws-sdk` di root project.');
}

function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const positional = args.filter((a) => !a.startsWith('--'));

  const [file, tier, app] = positional;

  if (!file || !tier || !app) {
    fail('Usage: node push-to-r2.js <file> <hourly|daily> <app> [--dry-run]');
  }
  if (!VALID_TIERS.includes(tier)) {
    fail(`tier tidak valid: "${tier}" (pilih: ${VALID_TIERS.join(' | ')})`);
  }
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(app)) {
    fail(`app tidak valid: "${app}" (pakai huruf/angka/underscore)`);
  }
  if (!fs.existsSync(file)) {
    fail(`File backup tidak ditemukan: ${file}`);
  }

  const size = fs.statSync(file).size;
  if (size === 0) {
    fail(`File backup kosong: ${file}`);
  }

  const key = `${tier}/${app}/${stamp()}-${path.basename(file)}`;

  if (dryRun) {
    log(`[dry-run] ${file} (${(size / 1024 / 1024).toFixed(2)} MB) -> s3://${process.env.R2_BUCKET || '<bucket>'}/${key}`);
    return;
  }

  const endpoint = process.env.R2_ENDPOINT;
  const bucket = process.env.R2_BUCKET;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;

  if (!endpoint) fail('R2_ENDPOINT belum diisi di .env.backup');
  if (!bucket) fail('R2_BUCKET belum diisi di .env.backup');
  if (!accessKeyId) fail('R2_ACCESS_KEY_ID belum diisi di .env.backup');
  if (!secretAccessKey) fail('R2_SECRET_ACCESS_KEY belum diisi di .env.backup');

  const AWS = loadAws();
  const s3 = new AWS.S3({
    accessKeyId,
    secretAccessKey,
    endpoint,
    region: 'auto',
    signatureVersion: 'v4',
    s3ForcePathStyle: true,
  });

  log(`Upload ${(size / 1024 / 1024).toFixed(2)} MB -> s3://${bucket}/${key}`);

  const body = fs.createReadStream(file);

  s3.upload(
    {
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: 'application/x-xz',
      Metadata: { app, tier, size: String(size) },
    },
    { partSize: 8 * 1024 * 1024, queueSize: 3 },
    (err) => {
      if (err) {
        fail(`Upload ke R2 gagal: ${err.code || ''} ${err.message}`);
      }

      // Verifikasi objek benar-benar ada dan ukurannya sama
      s3.headObject({ Bucket: bucket, Key: key }, (headErr, head) => {
        if (headErr) {
          fail(`Verifikasi headObject gagal: ${headErr.code || ''} ${headErr.message}`);
        }
        if (Number(head.ContentLength) !== size) {
          fail(`Ukuran tidak cocok: lokal ${size} vs R2 ${head.ContentLength}`);
        }
        log(`✅ Terupload ke R2: ${bucket}/${key} (${(size / 1024 / 1024).toFixed(2)} MB)`);
      });
    }
  );
}

main();
