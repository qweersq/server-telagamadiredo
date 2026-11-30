const OnlineOrderSettingService = require('../services/onlineOrderSettingService');
const ResponseHelper = require('../helpers/responseHelper');

class OnlineOrderSettingController {
    /** GET /online-order-settings */
    static async get(req, res) {
        try {
            const data = await OnlineOrderSettingService.get({ tenantId: req.user.tenant_id });
            return res.status(200).send(ResponseHelper.successResponse(data));
        } catch (error) {
            return res.status(400).send(ResponseHelper.errorResponse(error.message, 400));
        }
    }

    /** PUT /online-order-settings */
    static async save(req, res) {
        try {
            const { branch_id: branchId, is_active: isActive } = req.body || {};
            const data = await OnlineOrderSettingService.save({
                tenantId: req.user.tenant_id,
                branchId,
                isActive: isActive !== false,
            });
            return res.status(200).send(ResponseHelper.successResponse(data, 'Outlet pesanan online disimpan'));
        } catch (error) {
            return res.status(400).send(ResponseHelper.errorResponse(error.message, 400));
        }
    }
}

module.exports = OnlineOrderSettingController;
