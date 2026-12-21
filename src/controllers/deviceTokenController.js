const DeviceToken = require('../models/DeviceToken');
const ResponseHelper = require('../helpers/responseHelper');

class DeviceTokenController {
  /**
   * POST /device-tokens
   * Body: { token, platform }
   * Upsert token FCM milik user yang sedang login.
   */
  static async register(req, res) {
    try {
      const userId = req.user && req.user.id;
      const token = (req.body?.token || '').trim();
      const platform = (req.body?.platform || 'android').toLowerCase();

      if (!userId) {
        return res.status(401).send(ResponseHelper.errorResponse('Unauthorized', 401));
      }
      if (!token) {
        return res.status(400).send(ResponseHelper.errorResponse('Token wajib diisi', 400));
      }

      const [record, created] = await DeviceToken.findOrCreate({
        where: { token },
        defaults: {
          user_id: userId,
          token,
          platform,
          is_active: true,
          last_used_at: new Date(),
        },
      });

      if (!created) {
        await record.update({
          user_id: userId,
          platform,
          is_active: true,
          last_used_at: new Date(),
        });
      }

      return res.status(201).send(ResponseHelper.successResponse({
        id: record.id,
        user_id: record.user_id,
        platform: record.platform,
        is_active: record.is_active,
      }));
    } catch (error) {
      console.error('❌ DeviceTokenController.register - Error:', error);
      return res.status(500).send(ResponseHelper.errorResponse(error.message, 500));
    }
  }

  /**
   * DELETE /device-tokens
   * Body: { token }
   * Hapus token saat user logout.
   */
  static async unregister(req, res) {
    try {
      const userId = req.user && req.user.id;
      const token = (req.body?.token || req.query?.token || '').trim();

      if (!userId) {
        return res.status(401).send(ResponseHelper.errorResponse('Unauthorized', 401));
      }
      if (!token) {
        return res.status(400).send(ResponseHelper.errorResponse('Token wajib diisi', 400));
      }

      await DeviceToken.destroy({ where: { token, user_id: userId } });

      return res.status(200).send(ResponseHelper.successResponse({ deleted: true }));
    } catch (error) {
      console.error('❌ DeviceTokenController.unregister - Error:', error);
      return res.status(500).send(ResponseHelper.errorResponse(error.message, 500));
    }
  }
}

module.exports = DeviceTokenController;
