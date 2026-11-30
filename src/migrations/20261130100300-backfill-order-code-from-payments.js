'use strict';

/**
 * Isi `orders.order_code` untuk data lama dari `payments.code`.
 *
 * Order baru (self order) mengisi order_code sendiri. Order kasir lama hanya
 * punya kode di `payments`, padahal layar customer & panel "Pesanan Online"
 * butuh satu kolom yang selalu ada.
 */
module.exports = {
    up: async (queryInterface) => {
        // `orders.order_code` punya unique index, sedangkan satu `payments.code`
        // bisa dipakai lebih dari satu order (split bill / payment_id dobel).
        // UPDATE massal akan gagal ER_DUP_ENTRY ("Validation error"), jadi
        // dikerjakan baris per baris dengan pengecekan kode yang sudah terpakai.
        const [rows] = await queryInterface.sequelize.query(`
            SELECT o.id, p.code
            FROM orders o
            JOIN payments p ON p.id = o.payment_id
            WHERE o.order_code IS NULL
              AND p.code IS NOT NULL
              AND p.code <> ''
            ORDER BY o.id ASC
        `);

        const [used] = await queryInterface.sequelize.query(
            'SELECT order_code FROM orders WHERE order_code IS NOT NULL'
        );
        const taken = new Set(used.map((row) => row.order_code));

        let updated = 0;
        let skipped = 0;

        for (const row of rows) {
            if (taken.has(row.code)) {
                skipped += 1;
                continue;
            }

            await queryInterface.sequelize.query(
                'UPDATE orders SET order_code = ? WHERE id = ?',
                { replacements: [row.code, row.id] }
            );

            taken.add(row.code);
            updated += 1;
        }

        console.log(`✅ orders.order_code diisi dari payments.code (${updated} baris)`);
        if (skipped > 0) {
            console.log(`⚠️  ${skipped} order dilewati karena kodenya sudah dipakai order lain`);
        }
    },

    down: async () => {
        // Tidak di-rollback: order_code hanya salinan, bukan sumber kebenaran.
    }
};
