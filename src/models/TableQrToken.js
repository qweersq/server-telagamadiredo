const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

/**
 * QR meja untuk self order customer.
 * `token` inilah yang tertulis di QR fisik dan dipakai di URL `/cafe-hasil-boemi/<token>`.
 */
const TableQrToken = sequelize.define('table_qr_tokens', {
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
    },
    token: {
        type: DataTypes.STRING(64),
        allowNull: false,
        unique: true,
    },
    label: {
        type: DataTypes.STRING(100),
        allowNull: true,
    },
    table_number: {
        type: DataTypes.STRING(20),
        allowNull: true,
    },
    is_active: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: true,
    },
    last_scanned_at: {
        type: DataTypes.DATE,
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
    tableName: 'table_qr_tokens',
    indexes: [
        { fields: ['tenant_id', 'branch_id'], name: 'idx_table_qr_tokens_tenant_branch' },
        { fields: ['branch_id', 'is_active'], name: 'idx_table_qr_tokens_branch_active' },
    ],
});

TableQrToken.associate = (models) => {
    TableQrToken.belongsTo(models.Branch, { foreignKey: 'branch_id', as: 'branch' });
    TableQrToken.belongsTo(models.Tenant, { foreignKey: 'tenant_id', as: 'tenant' });
    TableQrToken.hasMany(models.Order, { foreignKey: 'table_qr_token_id', as: 'orders' });
};

module.exports = TableQrToken;
