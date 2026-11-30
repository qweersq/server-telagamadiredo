const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

/**
 * Percobaan pembayaran online (Tripay QRIS) untuk order self order.
 * Satu order bisa punya banyak baris di sini (retry / ganti metode);
 * yang menentukan lunas tetap `merchant_ref`.
 */
const OnlinePayment = sequelize.define('online_payments', {
    id: {
        type: DataTypes.INTEGER,
        primaryKey: true,
        autoIncrement: true,
    },
    tenant_id: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: { model: 'tenants', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
    },
    // Kosong selama masih draft (belum lunas). Order baru dibuat saat pembayaran masuk.
    order_id: {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: { model: 'orders', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
    },
    branch_id: {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: { model: 'branches', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
    },
    table_qr_token_id: {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: { model: 'table_qr_tokens', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
    },
    order_code: {
        type: DataTypes.STRING(32),
        allowNull: true,
    },
    customer_name: {
        type: DataTypes.STRING(100),
        allowNull: true,
    },
    customer_phone: {
        type: DataTypes.STRING(30),
        allowNull: true,
    },
    customer_note: {
        type: DataTypes.STRING(255),
        allowNull: true,
    },
    serve_mode: {
        type: DataTypes.ENUM('dine-in', 'takeaway'),
        allowNull: true,
    },
    landmark: {
        type: DataTypes.STRING(60),
        allowNull: true,
    },
    packaging: {
        type: DataTypes.ENUM('makan-di-tempat', 'dibungkus'),
        allowNull: true,
    },
    table_number: {
        type: DataTypes.STRING(20),
        allowNull: true,
    },
    cart_json: {
        type: DataTypes.TEXT('long'),
        allowNull: true,
    },
    payment_id: {
        type: DataTypes.INTEGER,
        allowNull: true,
        references: { model: 'payments', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
    },
    merchant_ref: {
        type: DataTypes.STRING(64),
        allowNull: false,
        unique: true,
    },
    provider: {
        type: DataTypes.STRING(20),
        allowNull: false,
        defaultValue: 'tripay',
    },
    // 'QRIS' (Tripay) atau 'CASHIER' (bayar di kasir)
    method: {
        type: DataTypes.STRING(20),
        allowNull: false,
        defaultValue: 'QRIS',
    },
    subtotal: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false,
        defaultValue: 0,
    },
    fee_customer: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false,
        defaultValue: 0,
    },
    amount: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: false,
    },
    fee_merchant: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: true,
    },
    status: {
        type: DataTypes.ENUM('pending', 'paid', 'expired', 'failed', 'refunded', 'cancelled'),
        allowNull: false,
        defaultValue: 'pending',
    },
    pay_reference: {
        type: DataTypes.STRING(64),
        allowNull: true,
    },
    pay_code: {
        type: DataTypes.STRING(64),
        allowNull: true,
    },
    qris_url: {
        type: DataTypes.STRING(255),
        allowNull: true,
    },
    checkout_url: {
        type: DataTypes.STRING(255),
        allowNull: true,
    },
    expires_at: {
        type: DataTypes.DATE,
        allowNull: true,
    },
    paid_at: {
        type: DataTypes.DATE,
        allowNull: true,
    },
    paid_amount: {
        type: DataTypes.DECIMAL(12, 2),
        allowNull: true,
    },
    raw_response: {
        type: DataTypes.TEXT('long'),
        allowNull: true,
    },
    createdAt: {
        allowNull: false,
        type: DataTypes.DATE,
        defaultValue: sequelize.literal('CURRENT_TIMESTAMP'),
    },
    updatedAt: {
        allowNull: false,
        type: DataTypes.DATE,
        defaultValue: sequelize.literal('CURRENT_TIMESTAMP'),
    },
    deletedAt: {
        type: DataTypes.DATE,
        allowNull: true,
    },
}, {
    paranoid: true,
    timestamps: true,
    tableName: 'online_payments',
    indexes: [
        { fields: ['order_id'], name: 'idx_online_payments_order' },
        { fields: ['tenant_id', 'status'], name: 'idx_online_payments_tenant_status' },
        { fields: ['status', 'expires_at'], name: 'idx_online_payments_status_expires' },
    ],
});

OnlinePayment.associate = (models) => {
    OnlinePayment.belongsTo(models.Order, { foreignKey: 'order_id', as: 'order' });
    OnlinePayment.belongsTo(models.Payment, { foreignKey: 'payment_id', as: 'payment' });
    OnlinePayment.belongsTo(models.Tenant, { foreignKey: 'tenant_id', as: 'tenant' });
    OnlinePayment.belongsTo(models.Branch, { foreignKey: 'branch_id', as: 'branch' });
    OnlinePayment.belongsTo(models.TableQrToken, { foreignKey: 'table_qr_token_id', as: 'table_qr_token' });
};

module.exports = OnlinePayment;
