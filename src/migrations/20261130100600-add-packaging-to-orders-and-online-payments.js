'use strict';

/**
 * Kolom `packaging` untuk pilihan PENYAJIAN (dibungkus / makan di tempat).
 *
 * Beda dengan `serve_mode` yang menyimpan CARA AMBIL pesanan:
 *   serve_mode = 'dine-in'  → diantar ke patokan (landmark)
 *   serve_mode = 'takeaway' → diambil sendiri di cafe
 *
 *   packaging  = 'makan-di-tempat' → disajikan di piring/meja, tanpa bungkus
 *   packaging  = 'dibungkus'       → dikemas untuk dibawa
 *
 * NULL hanya untuk order lama (sebelum fitur ini) supaya struk tetap tercetak.
 */
const PACKAGING_ENUM = ['makan-di-tempat', 'dibungkus'];

const addPackaging = async (queryInterface, Sequelize, table, comment) => {
    const columns = await queryInterface.describeTable(table);
    if (columns.packaging) return;

    await queryInterface.addColumn(table, 'packaging', {
        type: Sequelize.ENUM(...PACKAGING_ENUM),
        allowNull: true,
        comment
    });
    console.log(`✅ ${table}.packaging ditambahkan`);
};

module.exports = {
    up: async (queryInterface, Sequelize) => {
        await addPackaging(
            queryInterface,
            Sequelize,
            'orders',
            'Penyajian: makan-di-tempat = tanpa bungkus, dibungkus = dikemas untuk dibawa'
        );
        await addPackaging(
            queryInterface,
            Sequelize,
            'online_payments',
            'Penyajian yang dipilih customer saat self order (draft sebelum jadi order)'
        );
    },

    down: async (queryInterface) => {
        for (const table of ['online_payments', 'orders']) {
            const columns = await queryInterface.describeTable(table);
            if (columns.packaging) await queryInterface.removeColumn(table, 'packaging');
        }
    }
};
