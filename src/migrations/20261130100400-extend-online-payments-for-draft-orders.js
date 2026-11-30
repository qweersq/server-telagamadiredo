'use strict';

/**
 * `online_payments` dipakai sebagai "draft order" pesanan publik (QR meja).
 * Order sungguhan (`orders`) baru dibuat saat pembayaran lunas / dibayar kasir,
 * supaya keranjang yang tidak dibayar tidak pernah masuk laporan & dapur.
 */
module.exports = {
    async up(queryInterface, Sequelize) {
        const table = 'online_payments';
        const columns = await queryInterface.describeTable(table);

        const addColumn = async (name, definition) => {
            if (columns[name]) {
                console.log(`⚠️  ${table}.${name} sudah ada, dilewati`);
                return;
            }
            await queryInterface.addColumn(table, name, definition);
            console.log(`✅ ${table}.${name} ditambahkan`);
        };

        await addColumn('order_code', { type: Sequelize.STRING(32), allowNull: true });
        await addColumn('customer_name', { type: Sequelize.STRING(100), allowNull: true });
        await addColumn('customer_phone', { type: Sequelize.STRING(30), allowNull: true });
        await addColumn('customer_note', { type: Sequelize.STRING(255), allowNull: true });
        await addColumn('serve_mode', { type: Sequelize.ENUM('dine-in', 'takeaway'), allowNull: true });
        await addColumn('landmark', { type: Sequelize.STRING(60), allowNull: true });
        await addColumn('table_number', { type: Sequelize.STRING(20), allowNull: true });
        await addColumn('branch_id', { type: Sequelize.INTEGER, allowNull: true });
        await addColumn('table_qr_token_id', { type: Sequelize.INTEGER, allowNull: true });
        await addColumn('cart_json', { type: Sequelize.TEXT('long'), allowNull: true });

        // Draft belum punya order → order_id harus boleh kosong
        await queryInterface.changeColumn(table, 'order_id', {
            type: Sequelize.INTEGER,
            allowNull: true,
        });
        console.log('✅ online_payments.order_id dibuat nullable');

        await queryInterface.addIndex(table, ['status', 'expires_at'], {
            name: 'idx_online_payments_status_expires',
        }).catch(() => console.log('⚠️  idx_online_payments_status_expires sudah ada'));
        await queryInterface.addIndex(table, ['order_code'], {
            name: 'idx_online_payments_order_code',
        }).catch(() => console.log('⚠️  idx_online_payments_order_code sudah ada'));
        await queryInterface.addIndex(table, ['branch_id', 'status'], {
            name: 'idx_online_payments_branch_status',
        }).catch(() => console.log('⚠️  idx_online_payments_branch_status sudah ada'));
    },

    async down(queryInterface) {
        const table = 'online_payments';
        const columns = await queryInterface.describeTable(table);

        for (const indexName of [
            'idx_online_payments_status_expires',
            'idx_online_payments_order_code',
            'idx_online_payments_branch_status',
        ]) {
            await queryInterface.removeIndex(table, indexName).catch(() => {});
        }

        for (const column of [
            'cart_json', 'table_qr_token_id', 'branch_id', 'table_number', 'landmark',
            'serve_mode', 'customer_note', 'customer_phone', 'customer_name', 'order_code',
        ]) {
            if (columns[column]) {
                await queryInterface.removeColumn(table, column).catch(() => {});
            }
        }

        await queryInterface.changeColumn(table, 'order_id', {
            type: require('sequelize').DataTypes.INTEGER,
            allowNull: false,
        }).catch(() => {});
    },
};
