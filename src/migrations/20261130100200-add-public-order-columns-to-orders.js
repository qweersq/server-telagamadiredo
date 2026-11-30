'use strict';

/**
 * Kolom pendukung self order QR di tabel `orders`.
 *
 * Inti perubahannya: order bisa dibuat dalam keadaan DITAHAN dulu
 * (`hold_status = 'awaiting_payment'`) supaya pesanan yang belum dibayar
 * tidak masuk antrean dapur, tidak muncul di laporan omzet, dan tidak
 * membunyikan notifikasi kasir.
 *
 *   hold_status = 'awaiting_payment' → hanya ada di meja, belum masuk sistem
 *   hold_status = 'released'         → order normal (semua data lama ikut ini)
 *   hold_status = 'expired'          → tidak dibayar sampai hold_expires_at
 *
 * Default 'released' dipilih supaya semua query lama (laporan, kasir, dapur)
 * tetap benar tanpa diubah. Query publik nanti yang menambah filter.
 *
 * `order_code` dinaikkan dari `payments.code` karena order hold belum punya
 * baris pembayaran, padahal customer butuh kode untuk melacak pesanannya.
 */
module.exports = {
    up: async (queryInterface, Sequelize) => {
        const columns = await queryInterface.describeTable('orders');

        if (!columns.order_source) {
            await queryInterface.addColumn('orders', 'order_source', {
                type: Sequelize.ENUM('kasir', 'self_order', 'quick_order'),
                allowNull: false,
                defaultValue: 'kasir',
                comment: 'Asal order: kasir (input petugas), self_order (scan QR meja), quick_order (link cepat)'
            });
            console.log('✅ Column orders.order_source added');
        }

        if (!columns.hold_status) {
            await queryInterface.addColumn('orders', 'hold_status', {
                type: Sequelize.ENUM('released', 'awaiting_payment', 'expired'),
                allowNull: false,
                defaultValue: 'released',
                comment: 'awaiting_payment = belum dibayar, jangan tampil di dapur/laporan'
            });
            console.log('✅ Column orders.hold_status added');
        }

        if (!columns.hold_expires_at) {
            await queryInterface.addColumn('orders', 'hold_expires_at', {
                type: Sequelize.DATE,
                allowNull: true,
                comment: 'Batas waktu pembayaran order hold. Lewat ini di-expire oleh cron'
            });
            console.log('✅ Column orders.hold_expires_at added');
        }

        if (!columns.order_code) {
            await queryInterface.addColumn('orders', 'order_code', {
                type: Sequelize.STRING(32),
                allowNull: true,
                unique: true,
                comment: 'Kode pesanan yang dilihat customer. Sumbernya payments.code untuk order kasir'
            });
            console.log('✅ Column orders.order_code added');
        }

        if (!columns.serve_mode) {
            await queryInterface.addColumn('orders', 'serve_mode', {
                type: Sequelize.ENUM('dine-in', 'takeaway'),
                allowNull: true,
                comment: 'Pilihan penyajian di level order untuk self order (dine-in = diantar, takeaway = ambil di cafe)'
            });
            console.log('✅ Column orders.serve_mode added');
        }

        if (!columns.landmark) {
            await queryInterface.addColumn('orders', 'landmark', {
                type: Sequelize.STRING(60),
                allowNull: true,
                comment: 'Patokan antar, mis. "Kolam Anak Seluncuran". Jangan simpan di table_number (max 20 char)'
            });
            console.log('✅ Column orders.landmark added');
        }

        if (!columns.table_qr_token_id) {
            await queryInterface.addColumn('orders', 'table_qr_token_id', {
                type: Sequelize.INTEGER,
                allowNull: true,
                references: { model: 'table_qr_tokens', key: 'id' },
                onUpdate: 'CASCADE',
                onDelete: 'SET NULL',
                comment: 'QR meja yang dipakai saat self order'
            });
            console.log('✅ Column orders.table_qr_token_id added');
        }

        await queryInterface.addIndex('orders', ['hold_status', 'hold_expires_at'], {
            name: 'idx_orders_hold_status_expires'
        }).catch(() => { });
        await queryInterface.addIndex('orders', ['tenant_id', 'order_source'], {
            name: 'idx_orders_tenant_source'
        }).catch(() => { });
        await queryInterface.addIndex('orders', ['table_qr_token_id'], {
            name: 'idx_orders_table_qr_token'
        }).catch(() => { });
    },

    down: async (queryInterface) => {
        const columns = await queryInterface.describeTable('orders');

        await queryInterface.removeIndex('orders', 'idx_orders_hold_status_expires').catch(() => { });
        await queryInterface.removeIndex('orders', 'idx_orders_tenant_source').catch(() => { });
        await queryInterface.removeIndex('orders', 'idx_orders_table_qr_token').catch(() => { });

        for (const column of [
            'table_qr_token_id',
            'landmark',
            'serve_mode',
            'order_code',
            'hold_expires_at',
            'hold_status',
            'order_source'
        ]) {
            if (columns[column]) {
                await queryInterface.removeColumn('orders', column);
                console.log(`✅ Column orders.${column} removed`);
            }
        }
    }
};
