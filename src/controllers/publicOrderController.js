const PublicOrderService = require('../services/publicOrderService');
const TripayOrderService = require('../services/tripayOrderService');
const ResponseHelper = require('../helpers/responseHelper');

/**
 * Endpoint publik (tanpa login) untuk self-order lewat scan QR meja.
 */
class PublicOrderController {
    /** GET /public-order/menu/:token */
    static async getMenu(req, res) {
        try {
            const data = await PublicOrderService.getPublicMenu(req.params.token);
            return res.status(200).send(ResponseHelper.successResponse(data));
        } catch (error) {
            return res.status(400).send(ResponseHelper.errorResponse(error.message, 400));
        }
    }

    /** POST /public-order/orders */
    static async createOrder(req, res) {
        try {
            const data = await PublicOrderService.createPublicOrder(req.body || {});
            return res.status(201).send(ResponseHelper.successResponse(data, 'Pesanan dibuat'));
        } catch (error) {
            return res.status(400).send(ResponseHelper.errorResponse(error.message, 400));
        }
    }

    /** GET /public-order/orders/:ref */
    static async getStatus(req, res) {
        try {
            const data = await PublicOrderService.getPublicOrderStatus(req.params.ref);
            return res.status(200).send(ResponseHelper.successResponse(data));
        } catch (error) {
            return res.status(404).send(ResponseHelper.errorResponse(error.message, 404));
        }
    }

    /** POST /public-order/orders/:ref/cashier */
    static async switchToCashier(req, res) {
        try {
            const data = await PublicOrderService.switchToCashier(req.params.ref);
            return res.status(200).send(ResponseHelper.successResponse(data, 'Silakan bayar di kasir'));
        } catch (error) {
            return res.status(400).send(ResponseHelper.errorResponse(error.message, 400));
        }
    }

    /**
     * POST /public-order/tripay/callback
     * Dipanggil Tripay. Signature: HMAC-SHA256(JSON body, private key).
     */
    static async tripayCallback(req, res) {
        try {
            const signature = req.headers['x-callback-signature'];
            const event = req.headers['x-callback-event'];

            if (!TripayOrderService.verifyCallbackSignature(req.rawBody || req.body, signature)) {
                console.error('❌ Callback self order: signature tidak valid');
                return res.status(400).json({ success: false, message: 'Invalid signature' });
            }

            const { merchant_ref: merchantRef, status, amount_received: amountReceived } = req.body || {};
            if (!merchantRef) {
                return res.status(400).json({ success: false, message: 'merchant_ref tidak ada' });
            }

            console.log(`🔔 Callback self order: ${merchantRef} → ${status} (${event || '-'})`);

            if (status === 'PAID') {
                const result = await PublicOrderService.releaseOnlineOrder({
                    merchantRef,
                    paidAmount: amountReceived != null ? Number(amountReceived) : null,
                    rawPayload: req.body,
                });
                console.log(`✅ Order self order dirilis: ${result.order_code || merchantRef}`);
                return res.json({ success: true });
            }

            if (status === 'EXPIRED' || status === 'FAILED' || status === 'REFUND') {
                await PublicOrderService.expireOnlineOrder({ merchantRef, providerStatus: status, rawPayload: req.body });
                return res.json({ success: true });
            }

            return res.json({ success: true });
        } catch (error) {
            console.error('❌ Callback self order gagal:', error.message);
            // 500 → Tripay akan mencoba callback ulang (proses rilis order idempoten).
            return res.status(500).json({ success: false, message: error.message });
        }
    }

    /**
     * POST /public-order/orders/:ref/sync
     * Cek langsung ke Tripay (tanpa menunggu callback). Dipakai tombol
     * "Cek status pembayaran" di halaman QRIS.
     */
    static async syncPayment(req, res) {
        try {
            const data = await PublicOrderService.syncTripayPayment(req.params.ref, { force: true });
            return res.status(200).send(ResponseHelper.successResponse(data));
        } catch (error) {
            return res.status(400).send(ResponseHelper.errorResponse(error.message, 400));
        }
    }

    /** POST /public-order/cron/expire */
    static async expireDrafts(req, res) {
        try {
            const data = await PublicOrderService.expireStaleDrafts();
            return res.status(200).send(ResponseHelper.successResponse(data));
        } catch (error) {
            return res.status(500).send(ResponseHelper.errorResponse(error.message));
        }
    }

    /**
     * POST /public-order/orders/:ref/dev-pay
     * Simulasi lunas — HANYA tersedia saat Tripay belum dikonfigurasi (QRIS dummy).
     * Dipakai untuk menguji alur tanpa kredensial gateway.
     */
    static async devPay(req, res) {
        try {
            if (TripayOrderService.isConfigured()) {
                return res.status(403).send(ResponseHelper.errorResponse('Tidak tersedia', 403));
            }

            const data = await PublicOrderService.releaseOnlineOrder({
                merchantRef: req.params.ref,
                rawPayload: { source: 'dev-pay' },
            });
            return res.status(200).send(ResponseHelper.successResponse(data, 'Pembayaran disimulasikan'));
        } catch (error) {
            return res.status(400).send(ResponseHelper.errorResponse(error.message, 400));
        }
    }

    // ===== Panel kasir (butuh login) =====
    /** GET /online-orders */
    static async listForCashier(req, res) {
        try {
            const tenantId = req.user?.tenant_id ?? req.query.tenant_id;
            const branchId = req.query.branch_id ? Number(req.query.branch_id) : null;
            const data = await PublicOrderService.listPendingDrafts({ tenantId, branchId });
            return res.status(200).send(ResponseHelper.successResponse(data));
        } catch (error) {
            return res.status(400).send(ResponseHelper.errorResponse(error.message, 400));
        }
    }

    /** POST /online-orders/:ref/pay */
    static async payAtCashier(req, res) {
        try {
            const { account_id: accountId, paid_amount: paidAmount, shift_id: shiftId } = req.body || {};
            const data = await PublicOrderService.payOnlineOrderAtCashier({
                merchantRef: req.params.ref,
                cashierName: req.user?.name || req.user?.username || null,
                accountId: accountId ? Number(accountId) : null,
                paidAmount: paidAmount != null ? Number(paidAmount) : null,
                shiftId: shiftId ? Number(shiftId) : null,
            });
            return res.status(200).send(ResponseHelper.successResponse(data, 'Pesanan dibayar & dikirim ke dapur'));
        } catch (error) {
            return res.status(400).send(ResponseHelper.errorResponse(error.message, 400));
        }
    }

    /** POST /online-orders/:ref/cancel */
    static async cancel(req, res) {
        try {
            const data = await PublicOrderService.cancelDraft({ merchantRef: req.params.ref });
            return res.status(200).send(ResponseHelper.successResponse(data, 'Pesanan online dibatalkan'));
        } catch (error) {
            return res.status(400).send(ResponseHelper.errorResponse(error.message, 400));
        }
    }
}

module.exports = PublicOrderController;
