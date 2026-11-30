const express = require('express');
const router = express.Router();

const OnlineOrderSettingController = require('../controllers/onlineOrderSettingController');
const { AuthMiddleware } = require('../middlewares');

router.use(AuthMiddleware.authenticateUser);

// Pengaturan outlet penerima pesanan online (satu outlet per tenant)
router.get('/', AuthMiddleware.allow([1, 2, 4]), OnlineOrderSettingController.get);
router.put('/', AuthMiddleware.allow([1, 2, 4]), OnlineOrderSettingController.save);

module.exports = router;
