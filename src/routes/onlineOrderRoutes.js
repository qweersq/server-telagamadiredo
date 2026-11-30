const express = require('express');
const router = express.Router();

const PublicOrderController = require('../controllers/publicOrderController');
const { AuthMiddleware } = require('../middlewares');

router.use(AuthMiddleware.authenticateUser);

// Panel kasir "Pesanan Online": draft yang belum dibayar
router.get('/', AuthMiddleware.allow([1, 2, 3, 4]), PublicOrderController.listForCashier);

// Kasir menandai lunas (tunai) → order masuk ke dapur
router.post('/:ref/pay', AuthMiddleware.allow([1, 2, 3, 4]), PublicOrderController.payAtCashier);

// Batalkan draft pesanan online
router.post('/:ref/cancel', AuthMiddleware.allow([1, 2, 3, 4]), PublicOrderController.cancel);

module.exports = router;
