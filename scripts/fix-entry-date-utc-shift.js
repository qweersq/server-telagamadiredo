/**
 * Backfill `entry_date` yang tergeser 1 hari akibat bug UTC.
 *
 * Bug lama: klien/server memakai tanggal UTC (`new Date().toISOString()` atau
 * `moment().format('YYYY-MM-DD')` di server UTC). Untuk order yang dibuat pada
 * jam 00:00–06:59 WIB, tanggal UTC masih tanggal kemarin → order tercatat di
 * hari yang salah dan muncul di filter tanggal sebelumnya.
 *
 * Script ini HANYA menyentuh baris yang jelas-jelas korban bug:
 *   entry_date = DATE(createdAt)              -> tersimpan memakai tanggal UTC
 *   DATE(createdAt + 7 jam) <> entry_date     -> tanggal WIB sebenarnya berbeda
 *
 * Order yang di-backdate manual oleh kasir (entry_date sengaja beda jauh) tidak
 * ikut diubah karena tanggal UTC-nya tidak sama dengan entry_date.
 *
 * Pemakaian:
 *   node scripts/fix-entry-date-utc-shift.js              # dry run (default)
 *   node scripts/fix-entry-date-utc-shift.js --apply      # eksekusi
 *   node scripts/fix-entry-date-utc-shift.js --tenant 1   # batasi satu tenant
 */
require('dotenv').config();

const { sequelize } = require('../src/models');

const APPLY = process.argv.includes('--apply');
const tenantArgIndex = process.argv.indexOf('--tenant');
const tenantId = tenantArgIndex > -1 ? Number(process.argv[tenantArgIndex + 1]) : null;

const CORRECT_DATE = 'DATE(createdAt + INTERVAL 7 HOUR)';
const tenantFilter = tenantId ? 'AND tenant_id = :tenantId' : '';
const replacements = tenantId ? { tenantId } : undefined;

async function main() {
    const [rows] = await sequelize.query(
        `SELECT id, branch_id, tenant_id, entry_date, createdAt,
                ${CORRECT_DATE} AS entry_date_benar
         FROM orders
         WHERE deletedAt IS NULL
           AND entry_date = DATE(createdAt)
           AND ${CORRECT_DATE} <> entry_date
           ${tenantFilter}
         ORDER BY createdAt ASC`,
        { replacements }
    );

    console.log(`Order yang perlu diperbaiki: ${rows.length}`);
    rows.slice(0, 20).forEach((row) => {
        console.log(
            `  #${row.id} cabang ${row.branch_id} | createdAt ${row.createdAt} ` +
            `| ${row.entry_date} -> ${row.entry_date_benar}`
        );
    });
    if (rows.length > 20) console.log(`  ... dan ${rows.length - 20} baris lainnya`);

    if (!rows.length) {
        console.log('Tidak ada yang perlu diperbaiki.');
        return;
    }

    if (!APPLY) {
        console.log('\nDRY RUN — tidak ada perubahan. Jalankan dengan --apply untuk mengeksekusi.');
        return;
    }

    const transaction = await sequelize.transaction();
    try {
        const [ordersResult] = await sequelize.query(
            `UPDATE orders
             SET entry_date = ${CORRECT_DATE}
             WHERE deletedAt IS NULL
               AND entry_date = DATE(createdAt)
               AND ${CORRECT_DATE} <> entry_date
               ${tenantFilter}`,
            { replacements, transaction }
        );

        // `tag_date` = dasar penomoran antrian harian, harus ikut entry_date order.
        const [tagResult] = await sequelize.query(
            `UPDATE order_details od
             JOIN orders o ON o.id = od.order_id
             SET od.tag_date = o.entry_date
             WHERE od.deletedAt IS NULL
               AND o.deletedAt IS NULL
               AND od.tag_date IS NOT NULL
               AND od.tag_date <> o.entry_date
               ${tenantId ? 'AND o.tenant_id = :tenantId' : ''}`,
            { replacements, transaction }
        );

        // `payments.date` disalin dari entry_date saat order dibuat.
        const [paymentResult] = await sequelize.query(
            `UPDATE payments p
             JOIN orders o ON o.payment_id = p.id
             SET p.date = o.entry_date
             WHERE o.deletedAt IS NULL
               AND p.deletedAt IS NULL
               AND p.date IS NOT NULL
               AND p.date <> o.entry_date
               ${tenantId ? 'AND o.tenant_id = :tenantId' : ''}`,
            { replacements, transaction }
        );

        await transaction.commit();
        console.log(`\nSelesai: ${ordersResult.affectedRows} order, ` +
            `${tagResult.affectedRows} order_detail, ${paymentResult.affectedRows} payment.`);
    } catch (error) {
        await transaction.rollback();
        throw error;
    }
}

main()
    .catch((error) => {
        console.error('Gagal:', error.message);
        process.exitCode = 1;
    })
    .finally(() => sequelize.close());
