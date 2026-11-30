const PublicOrderService = require('../services/publicOrderService');

const INTERVAL_MS = 60 * 1000;

/**
 * Draft pesanan online (QR meja) yang lewat masa bayar harus ditutup,
 * supaya daftar "Pesanan Online" di kasir tidak menumpuk.
 */
function startPublicOrderExpiryJob() {
    const run = async () => {
        try {
            const result = await PublicOrderService.expireStaleDrafts();
            if (result.expired > 0) {
                console.log(`⌛ ${result.expired} draft pesanan online kedaluwarsa`);
            }
        } catch (error) {
            console.error('❌ Gagal expire draft pesanan online:', error.message);
        }
    };

    run();
    const timer = setInterval(run, INTERVAL_MS);
    if (typeof timer.unref === 'function') timer.unref();

    return timer;
}

module.exports = { startPublicOrderExpiryJob };
