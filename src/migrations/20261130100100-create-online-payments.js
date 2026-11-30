'use strict';

/**
 * Pembayaran online (Tripay QRIS) untuk self order lewat QR meja.
 *
 * Dipisah dari `payments` karena siklus hidupnya beda:
 * - `payments` = transaksi kasir yang sudah final (dipakai laporan omzet).
 * - `online_payments` = percobaan bayar di payment gateway. Bisa gagal /
 *   kedaluwarsa berkali-kali untuk satu order tanpa mengotori laporan.
 *
 * Setelah gateway mengonfirmasi lunas, order dirilis ke dapur dan barulah
 * dibuat baris `payments` (id-nya disimpan di `payment_id`).
 *
 * `merchant_ref` adalah kunci idempotensi callback: satu ref hanya boleh
 * menghasilkan satu baris lunas.
 */
module.exports = {
    up: async (queryInterface, Sequelize) => {
        const tables = await queryInterface.showAllTables();

        if (tables.includes('online_payments')) {
            return;
        }

        await queryInterface.createTable('online_payments', {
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
                onDelete: 'CASCADE'
            },
            order_id: {
                type: Sequelize.INTEGER,
                allowNull: false,
                references: { model: 'orders', key: 'id' },
                onUpdate: 'CASCADE',
                onDelete: 'CASCADE',
                comment: 'Order berstatus hold yang menunggu pembayaran ini'
            },
            payment_id: {
                type: Sequelize.INTEGER,
                allowNull: true,
                references: { model: 'payments', key: 'id' },
                onUpdate: 'CASCADE',
                onDelete: 'SET NULL',
                comment: 'Baris payments yang dibuat setelah lunas. NULL = belum dirilis'
            },
            merchant_ref: {
                type: Sequelize.STRING(64),
                allowNull: false,
                unique: true,
                comment: 'Ref unik dari kita, dipakai sebagai kunci idempotensi callback'
            },
            provider: {
                type: Sequelize.STRING(20),
                allowNull: false,
                defaultValue: 'tripay',
                comment: 'tripay | lain-lain'
            },
            method: {
                type: Sequelize.STRING(20),
                allowNull: false,
                defaultValue: 'QRIS'
            },
            subtotal: {
                type: Sequelize.DECIMAL(12, 2),
                allowNull: false,
                defaultValue: 0,
                comment: 'Harga menu sebelum biaya layanan'
            },
            fee_customer: {
                type: Sequelize.DECIMAL(12, 2),
                allowNull: false,
                defaultValue: 0,
                comment: 'Biaya layanan QRIS yang dibebankan ke customer (0,7% dibulatkan ke atas)'
            },
            amount: {
                type: Sequelize.DECIMAL(12, 2),
                allowNull: false,
                comment: 'Nominal yang harus dibayar customer = subtotal + fee_customer'
            },
            fee_merchant: {
                type: Sequelize.DECIMAL(12, 2),
                allowNull: true,
                comment: 'Fee gateway yang ditanggung merchant, dari callback'
            },
            status: {
                type: Sequelize.ENUM('pending', 'paid', 'expired', 'failed', 'refunded'),
                allowNull: false,
                defaultValue: 'pending'
            },
            pay_reference: {
                type: Sequelize.STRING(64),
                allowNull: true,
                comment: 'Reference dari Tripay'
            },
            pay_code: {
                type: Sequelize.STRING(64),
                allowNull: true,
                comment: 'Kode bayar / nomor referensi yang ditampilkan ke customer'
            },
            qris_url: {
                type: Sequelize.STRING(255),
                allowNull: true,
                comment: 'URL gambar QRIS dari gateway'
            },
            checkout_url: {
                type: Sequelize.STRING(255),
                allowNull: true,
                comment: 'Halaman pembayaran gateway (fallback bila QR tidak bisa dirender)'
            },
            expires_at: {
                type: Sequelize.DATE,
                allowNull: true,
                comment: 'Batas bayar dari gateway. Lewat ini order di-expire oleh cron'
            },
            paid_at: {
                type: Sequelize.DATE,
                allowNull: true
            },
            paid_amount: {
                type: Sequelize.DECIMAL(12, 2),
                allowNull: true,
                comment: 'Nominal yang benar-benar diterima gateway'
            },
            raw_response: {
                type: Sequelize.TEXT('long'),
                allowNull: true,
                comment: 'Payload mentah gateway (JSON) untuk audit'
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

        await queryInterface.addIndex('online_payments', ['order_id'], {
            name: 'idx_online_payments_order'
        });
        await queryInterface.addIndex('online_payments', ['tenant_id', 'status'], {
            name: 'idx_online_payments_tenant_status'
        });
        await queryInterface.addIndex('online_payments', ['status', 'expires_at'], {
            name: 'idx_online_payments_status_expires'
        });

        console.log('✅ Table online_payments created');
    },

    down: async (queryInterface) => {
        await queryInterface.dropTable('online_payments').catch(() => { });
        console.log('⚠️  online_payments dropped');
    }
};
