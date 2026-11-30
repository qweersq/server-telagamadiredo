'use strict';

/**
 * Kasir bisa membatalkan draft pesanan online sebelum dibayar.
 * Status `cancelled` dipisah dari `failed` (gagal bayar dari gateway).
 */
module.exports = {
    async up(queryInterface, Sequelize) {
        await queryInterface.changeColumn('online_payments', 'status', {
            type: Sequelize.ENUM('pending', 'paid', 'expired', 'failed', 'refunded', 'cancelled'),
            allowNull: false,
            defaultValue: 'pending',
        });
        console.log('✅ online_payments.status + cancelled');
    },

    async down(queryInterface, Sequelize) {
        await queryInterface.sequelize.query(
            "UPDATE online_payments SET status = 'failed' WHERE status = 'cancelled'"
        );
        await queryInterface.changeColumn('online_payments', 'status', {
            type: Sequelize.ENUM('pending', 'paid', 'expired', 'failed', 'refunded'),
            allowNull: false,
            defaultValue: 'pending',
        });
    },
};
