'use strict';

/**
 * Token QR per meja untuk self order customer.
 *
 * Alur: customer scan QR di meja → URL `/cafe-hasil-boemi/<token>` → FE minta
 * `GET /public/menu/<token>` → backend mencari baris ini untuk tahu
 * meja dan cabang mana yang harus dipakai.
 *
 * Kenapa token terpisah, bukan langsung nomor meja:
 * - Nomor meja bisa diduplikasi antar cabang (meja "05" ada di Cafe 1 & Cafe 2).
 * - Token bisa dicabut (`is_active = false`) kalau QR-nya hilang / dicetak ulang.
 *
 * QR fisik cukup berisi token acak, bukan id baris, supaya tidak bisa ditebak.
 */
module.exports = {
    up: async (queryInterface, Sequelize) => {
        const tables = await queryInterface.showAllTables();

        if (tables.includes('table_qr_tokens')) {
            return;
        }

        await queryInterface.createTable('table_qr_tokens', {
            id: {
                type: Sequelize.INTEGER,
                primaryKey: true,
                autoIncrement: true,
                allowNull: false
            },
            tenant_id: {
                type: Sequelize.INTEGER,
                allowNull: false,
                references: { model: 'tenants', key: 'id' },
                onUpdate: 'CASCADE',
                onDelete: 'CASCADE',
                comment: 'ID tenant pemilik meja'
            },
            branch_id: {
                type: Sequelize.INTEGER,
                allowNull: false,
                references: { model: 'branches', key: 'id' },
                onUpdate: 'CASCADE',
                onDelete: 'CASCADE',
                comment: 'Outlet tempat meja ini berada'
            },
            token: {
                type: Sequelize.STRING(64),
                allowNull: false,
                unique: true,
                comment: 'Token acak yang tertulis di QR fisik, dipakai di URL /cafe-hasil-boemi/<token>'
            },
            label: {
                type: Sequelize.STRING(100),
                allowNull: true,
                comment: 'Nama meja untuk tampilan, mis. "Meja 05 — Cafe Atas Lantai 1"'
            },
            table_number: {
                type: Sequelize.STRING(20),
                allowNull: true,
                comment: 'Nomor meja yang disalin ke orders.table_number saat order dibuat'
            },
            is_active: {
                type: Sequelize.BOOLEAN,
                allowNull: false,
                defaultValue: true,
                comment: 'false = QR dicabut, scan akan ditolak'
            },
            last_scanned_at: {
                type: Sequelize.DATE,
                allowNull: true,
                comment: 'Scan terakhir, untuk memantau QR yang tidak terpakai'
            },
            createdAt: {
                type: Sequelize.DATE,
                allowNull: false,
                defaultValue: Sequelize.literal('CURRENT_TIMESTAMP')
            },
            updatedAt: {
                type: Sequelize.DATE,
                allowNull: false,
                defaultValue: Sequelize.literal('CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP')
            },
            deletedAt: {
                type: Sequelize.DATE,
                allowNull: true
            }
        }, {
            charset: 'utf8mb4',
            collate: 'utf8mb4_unicode_ci'
        });

        await queryInterface.addIndex('table_qr_tokens', ['tenant_id', 'branch_id'], {
            name: 'idx_table_qr_tokens_tenant_branch'
        });
        await queryInterface.addIndex('table_qr_tokens', ['branch_id', 'is_active'], {
            name: 'idx_table_qr_tokens_branch_active'
        });

        console.log('✅ Table table_qr_tokens created');
    },

    down: async (queryInterface) => {
        await queryInterface.dropTable('table_qr_tokens').catch(() => { });
        console.log('⚠️  table_qr_tokens dropped');
    }
};
