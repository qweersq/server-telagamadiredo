const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

/**
 * Pengaturan pesanan online per tenant.
 *
 * `tenant_id` UNIQUE = satu tenant hanya punya satu outlet penerima pesanan
 * online. Baris ini yang menentukan cabang mana yang dipakai saat customer
 * scan QR self order, mengalahkan `branch_id` pada token QR.
 */
const OnlineOrderSetting = sequelize.define('online_order_settings', {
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
    branch_id: {
        type: DataTypes.INTEGER,
        allowNull: false,
        references: { model: 'branches', key: 'id' },
        onUpdate: 'CASCADE',
        onDelete: 'CASCADE',
        comment: 'Outlet yang menerima pesanan online',
    },
    is_active: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: true,
        comment: 'Kalau false, pesanan online kembali memakai cabang dari token QR',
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
}, {
    tableName: 'online_order_settings',
    timestamps: true,
    indexes: [
        { fields: ['tenant_id'], unique: true, name: 'uniq_online_order_settings_tenant' },
        { fields: ['branch_id'], name: 'idx_online_order_settings_branch' },
    ],
});

OnlineOrderSetting.associate = (models) => {
    OnlineOrderSetting.belongsTo(models.Tenant, { foreignKey: 'tenant_id', as: 'tenant' });
    OnlineOrderSetting.belongsTo(models.Branch, { foreignKey: 'branch_id', as: 'branch' });
};

module.exports = OnlineOrderSetting;
