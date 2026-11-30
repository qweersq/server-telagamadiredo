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
        const [result] = await queryInterface.sequelize.query(`
            UPDATE orders o
            JOIN payments p ON p.id = o.payment_id
            SET o.order_code = p.code
            WHERE o.order_code IS NULL
              AND p.code IS NOT NULL
              AND p.code <> ''
        `);

        console.log(`✅ orders.order_code diisi dari payments.code (${result.affectedRows || 0} baris)`);
    },

    down: async () => {
        // Tidak di-rollback: order_code hanya salinan, bukan sumber kebenaran.
    }
};
