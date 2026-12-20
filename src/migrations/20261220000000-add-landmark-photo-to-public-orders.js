'use strict';

/**
 * Foto lokasi antar untuk self order QR.
 *
 * Customer bisa (opsional) kirim foto posisi/patokan antar dari HP supaya
 * kurir/kasir lebih gampang menemukan lokasinya. Disimpan di draft
 * (`online_payments`) lalu disalin ke `orders` saat pesanan dirilis.
 */
module.exports = {
    up: async (queryInterface, Sequelize) => {
        for (const table of ['orders', 'online_payments']) {
            const columns = await queryInterface.describeTable(table);
            if (columns.landmark_photo) continue;

            await queryInterface.addColumn(table, 'landmark_photo', {
                type: Sequelize.STRING(255),
                allowNull: true,
                comment: 'Path foto lokasi antar dari customer (opsional), mis. public/images/locations/Desember-2026/...'
            });
            console.log(`✅ Column ${table}.landmark_photo added`);
        }
    },

    down: async (queryInterface) => {
        for (const table of ['orders', 'online_payments']) {
            const columns = await queryInterface.describeTable(table);
            if (columns.landmark_photo) {
                await queryInterface.removeColumn(table, 'landmark_photo');
                console.log(`✅ Column ${table}.landmark_photo removed`);
            }
        }
    }
};
