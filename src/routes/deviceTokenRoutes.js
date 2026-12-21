const express = require('express');
const router = express.Router();
const DeviceTokenController = require('../controllers/deviceTokenController');
const AuthMiddleware = require('../middlewares/authMiddleware');

router.use(AuthMiddleware.authenticateUser);

router.post('/', DeviceTokenController.register);
router.delete('/', DeviceTokenController.unregister);

module.exports = router;
