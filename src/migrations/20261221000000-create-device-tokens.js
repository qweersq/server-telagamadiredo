'use strict';

/**
 * Tabel token FCM untuk aplikasi mobile Telaga Madiredo.
 * Satu baris per perangkat; token akan di-upsert berdasarkan nilai token.
 */
module.exports = {
    up: async (queryInterface, Sequelize) => {
        const tables = await queryInterface.showAllTables();
        if (tables.includes('device_tokens')) return;

        await queryInterface.createTable('device_tokens', {
            id: {
                type: Sequelize.INTEGER,
                primaryKey: true,
                autoIncrement: true,
                allowNull: false,
            },
            user_id: {
                type: Sequelize.INTEGER,
                allowNull: false,
            },
            token: {
                type: Sequelize.STRING(255),
                allowNull: false,
                unique: true,
            },
            platform: {
                type: Sequelize.STRING(20),
                allowNull: false,
                defaultValue: 'android',
            },
            is_active: {
                type: Sequelize.BOOLEAN,
                allowNull: false,
                defaultValue: true,
            },
            last_used_at: {
                type: Sequelize.DATE,
                allowNull: true,
            },
            created_at: {
                type: Sequelize.DATE,
                allowNull: false,
                defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
            },
            updated_at: {
                type: Sequelize.DATE,
                allowNull: false,
                defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
            },
        });

        await queryInterface.addIndex('device_tokens', ['user_id'], {
            name: 'device_tokens_user_id_idx',
        });
        console.log('✅ Table device_tokens created');
    },

    down: async (queryInterface) => {
        await queryInterface.dropTable('device_tokens');
    }
};
