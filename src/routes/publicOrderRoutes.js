const express = require('express');
const path = require('path');
const router = express.Router();
const PublicOrderController = require('../controllers/publicOrderController');
const ResponseHelper = require('../helpers/responseHelper');
const { PhotoUploaderMiddleware } = require('../middlewares');

/**
 * Rate limiter sederhana per IP (in-memory) — cukup untuk endpoint publik
 * yang dipanggil dari HP customer lewat scan QR.
 */
const buckets = new Map();
const rateLimit = ({ windowMs = 60 * 1000, max = 60 } = {}) => (req, res, next) => {
    const key = `${req.ip}:${req.path}`;
    const now = Date.now();
    const bucket = buckets.get(key);

    if (!bucket || now > bucket.resetAt) {
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return next();
    }

    bucket.count += 1;
    if (bucket.count > max) {
        return res.status(429).json({
            success: false,
            statusCode: 429,
            error: { message: 'Terlalu banyak permintaan, coba lagi sebentar' },
        });
    }

    return next();
};

// Bersihkan bucket lama supaya Map tidak tumbuh terus.
setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets.entries()) {
        if (now > bucket.resetAt) buckets.delete(key);
    }
}, 10 * 60 * 1000).unref();

/**
 * @route   GET /public-order/menu
 * @desc    Menu untuk QR bersama (tanpa token meja)
 * @access  Public
 */
router.get('/menu', rateLimit({ max: 120 }), PublicOrderController.getMenu);

/**
 * @route   GET /public-order/menu/:token
 * @desc    Menu + info meja untuk customer yang scan QR
 * @access  Public
 */
router.get('/menu/:token', rateLimit({ max: 120 }), PublicOrderController.getMenu);

/**
 * @route   POST /public-order/upload-location
 * @desc    Upload foto lokasi antar dari customer (tanpa login)
 * @access  Public
 */
const locationUpload = PhotoUploaderMiddleware.configureUpload({
    pathFolder: path.join('./public/images', 'locations'),
});

router.post('/upload-location', rateLimit({ max: 20 }), (req, res) => {
    locationUpload.single('photo')(req, res, (error) => {
        if (error) {
            const message = error.code === 'LIMIT_FILE_SIZE'
                ? 'Ukuran foto maksimal 10MB'
                : error.message || 'Upload foto gagal';
            return res.status(400).json(ResponseHelper.errorResponse(message, 400));
        }

        if (!req.file) {
            return res.status(400).json(ResponseHelper.errorResponse('Foto belum dipilih', 400));
        }

        // Path relatif dari root server, mis. public/images/locations/Desember-2026/xxx.jpg
        const relativePath = req.file.path.replace(/\\/g, '/').replace(/^\.\//, '');
        return res.status(201).json(ResponseHelper.successResponse({ url_photo: relativePath }));
    });
});

/**
 * @route   POST /public-order/orders
 * @desc    Buat draft pesanan (QRIS atau bayar di kasir)
 * @access  Public
 */
router.post('/orders', rateLimit({ max: 20 }), PublicOrderController.createOrder);

/**
 * @route   GET /public-order/orders/:ref
 * @desc    Status pesanan (polling pembayaran)
 * @access  Public
 */
router.get('/orders/:ref', rateLimit({ max: 300 }), PublicOrderController.getStatus);

/**
 * @route   POST /public-order/orders/:ref/cashier
 * @desc    Ubah metode jadi bayar di kasir
 * @access  Public
 */
router.post('/orders/:ref/cashier', rateLimit({ max: 20 }), PublicOrderController.switchToCashier);

/**
 * @route   POST /public-order/orders/:ref/sync
 * @desc    Cek status pembayaran langsung ke Tripay (tanpa menunggu callback)
 * @access  Public
 */
router.post('/orders/:ref/sync', rateLimit({ max: 60 }), PublicOrderController.syncPayment);

/**
 * @route   POST /public-order/orders/:ref/dev-pay
 * @desc    Simulasi pembayaran lunas (hanya saat QRIS dummy / Tripay belum diset)
 * @access  Public (development only)
 */
router.post('/orders/:ref/dev-pay', rateLimit({ max: 20 }), PublicOrderController.devPay);

/**
 * @route   POST /public-order/tripay/callback
 * @desc    Callback pembayaran QRIS dari Tripay (tanpa auth, diverifikasi signature)
 * @access  Public
 */
router.post('/tripay/callback', PublicOrderController.tripayCallback);

/**
 * @route   POST /public-order/cron/expire
 * @desc    Tandai draft kedaluwarsa (dipanggil cron internal)
 * @access  Public (internal cron only)
 */
router.post('/cron/expire', PublicOrderController.expireDrafts);

module.exports = router;
