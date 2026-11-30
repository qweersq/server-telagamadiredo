const { OnlineOrderSetting, Branch } = require('../models');

/**
 * Pengaturan outlet pesanan online (satu outlet per tenant).
 */
class OnlineOrderSettingService {
    /** Ambil setting aktif + daftar outlet tenant. */
    static async get({ tenantId }) {
        const [setting, branches] = await Promise.all([
            OnlineOrderSetting.findOne({
                where: { tenant_id: tenantId },
                include: [{ model: Branch, as: 'branch', required: false }],
            }),
            Branch.findAll({
                where: { tenant_id: tenantId, status: 'active' },
                attributes: ['id', 'name', 'status'],
                order: [['name', 'ASC']],
            }),
        ]);

        return {
            branch_id: setting ? setting.branch_id : null,
            is_active: setting ? Boolean(setting.is_active) : false,
            branch: setting?.branch ? { id: setting.branch.id, name: setting.branch.name } : null,
            branches: branches.map((branch) => ({ id: branch.id, name: branch.name })),
        };
    }

    /** Simpan outlet penerima pesanan online (upsert, satu baris per tenant). */
    static async save({ tenantId, branchId, isActive = true }) {
        const id = Number(branchId);
        if (!id) throw new Error('Outlet wajib dipilih');

        const branch = await Branch.findOne({
            where: { id, tenant_id: tenantId },
            attributes: ['id', 'name', 'status'],
        });
        if (!branch) throw new Error('Outlet tidak ditemukan di tenant ini');
        if (branch.status !== 'active') throw new Error('Outlet sedang tidak aktif');

        const [setting] = await OnlineOrderSetting.findOrCreate({
            where: { tenant_id: tenantId },
            defaults: { tenant_id: tenantId, branch_id: id, is_active: Boolean(isActive) },
        });

        if (setting.branch_id !== id || Boolean(setting.is_active) !== Boolean(isActive)) {
            await setting.update({ branch_id: id, is_active: Boolean(isActive) });
        }

        return this.get({ tenantId });
    }

    /** `branch_id` outlet aktif, atau null kalau belum diatur / dimatikan. */
    static async getActiveBranchId(tenantId) {
        if (!tenantId) return null;
        const setting = await OnlineOrderSetting.findOne({
            where: { tenant_id: tenantId, is_active: true },
            attributes: ['branch_id'],
        });
        return setting ? setting.branch_id : null;
    }
}

module.exports = OnlineOrderSettingService;
