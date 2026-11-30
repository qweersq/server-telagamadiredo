/**
 * Tripay CLOSED PAYMENT (QRIS) untuk self-order customer.
 * Terpisah dari `tripayService.js` yang khusus billing SaaS.
 */
const crypto = require('crypto');
const axios = require('axios');

const TRIPAY_METHOD = 'QRIS';

const baseUrl = () => (process.env.TRIPAY_BASE_URL || 'https://tripay.co.id/api-sandbox').replace(/\/+$/, '');
const apiKey = () => process.env.TRIPAY_API_KEY || '';
const privateKey = () => process.env.TRIPAY_PRIVATE_KEY || '';
const merchantCode = () => process.env.TRIPAY_MERCHANT_CODE || '';

/**
 * Kode channel QRIS yang aktif di merchant.
 * Sandbox Tripay kadang hanya mengaktifkan `QRIS2`, jadi kode channel diambil
 * dari `GET /merchant/payment-channel` (di-cache) alih-alih hardcode `QRIS`.
 */
const METHOD_CACHE_TTL_MS = 10 * 60 * 1000;
let methodCache = { code: null, at: 0 };

const resolveMethodCode = async () => {
    const override = process.env.TRIPAY_ORDER_METHOD;
    if (override) return override;

    if (methodCache.code && Date.now() - methodCache.at < METHOD_CACHE_TTL_MS) {
        return methodCache.code;
    }

    try {
        const response = await axios.get(`${baseUrl()}/merchant/payment-channel`, {
            headers: { Authorization: `Bearer ${apiKey()}` },
            timeout: 15000,
        });
        const channels = Array.isArray(response.data?.data) ? response.data.data : [];
        const active = channels.filter((channel) => channel.active && /qris/i.test(`${channel.code} ${channel.name} ${channel.group || ''}`));
        // Prioritaskan kode persis `QRIS` kalau merchant mengaktifkannya
        const picked = active.find((channel) => channel.code === TRIPAY_METHOD) || active[0];
        if (picked?.code) {
            methodCache = { code: picked.code, at: Date.now() };
            return picked.code;
        }
    } catch (error) {
        console.warn(`⚠️  Gagal membaca channel Tripay: ${error.message}`);
    }

    return TRIPAY_METHOD;
};

/**
 * Sandbox/production credentials boleh kosong saat development.
 * Selama tidak dikonfigurasi, transaksi memakai QRIS dummy supaya flow FE tetap bisa diuji.
 */
const isConfigured = () => {
    if (process.env.TRIPAY_ORDER_DUMMY === 'true') return false;
    return Boolean(apiKey() && privateKey() && merchantCode());
};

const callbackUrl = () => {
    if (process.env.TRIPAY_ORDER_CALLBACK_URL) return process.env.TRIPAY_ORDER_CALLBACK_URL;
    const base = process.env.TRIPAY_CALLBACK_URL || '';
    // https://xxx.ngrok-free.dev/tripay/callback → https://xxx.ngrok-free.dev/public-order/tripay/callback
    if (base.includes('/tripay/callback')) return base.replace('/tripay/callback', '/public-order/tripay/callback');
    if (base) return base;
    return `http://localhost:${process.env.APP_PORT || 3003}/public-order/tripay/callback`;
};

const returnUrl = () => process.env.PUBLIC_ORDER_RETURN_URL || '';

const signature = (merchantRef, amount) =>
    crypto.createHmac('sha256', privateKey()).update(`${merchantCode()}${merchantRef}${amount}`).digest('hex');

/** QRIS dummy (bukan QR asli) — hanya untuk mode development tanpa kredensial Tripay. */
const buildDummyQris = ({ merchantRef, amount, expiresAt }) => ({
    success: true,
    dummy: true,
    reference: `DUMMY-${merchantRef}`,
    merchant_ref: merchantRef,
    payment_name: 'QRIS (DUMMY)',
    amount,
    fee_customer: 0,
    fee_merchant: 0,
    total_fee: 0,
    amount_received: amount,
    pay_code: null,
    pay_url: null,
    checkout_url: null,
    qr_url: null,
    qr_string: `DUMMY-QRIS|${merchantRef}|${amount}`,
    expired_time: expiresAt,
    status: 'UNPAID',
});

class TripayOrderService {
    static isConfigured = isConfigured;

    static callbackUrl = callbackUrl;

    /**
     * Buat transaksi QRIS closed payment.
     * `amount` = nilai yang harus dibayar customer (subtotal + fee customer).
     */
    static async createQrisTransaction({
        merchantRef,
        amount,
        customerName,
        customerPhone = null,
        customerEmail = null,
        orderItems = [],
        expiresAt = null,
    }) {
        const payloadAmount = Math.round(Number(amount) || 0);
        if (!merchantRef) throw new Error('merchant_ref wajib diisi');
        if (payloadAmount <= 0) throw new Error('Nominal pembayaran tidak valid');

        if (!isConfigured()) {
            const expires = expiresAt || Math.floor(Date.now() / 1000) + 15 * 60;
            return buildDummyQris({ merchantRef, amount: payloadAmount, expiresAt: expires });
        }

        const methodCode = await resolveMethodCode();

        const body = {
            method: methodCode,
            merchant_ref: merchantRef,
            amount: payloadAmount,
            customer_name: customerName || 'Customer Telaga',
            customer_phone: customerPhone || process.env.PUBLIC_ORDER_FALLBACK_PHONE || '081234567890',
            // Tripay closed payment mewajibkan email; customer kita tidak diminta email.
            customer_email: customerEmail
                || process.env.PUBLIC_ORDER_FALLBACK_EMAIL
                || 'order@telagamadiredo.com',
            order_items: (orderItems || []).map((item) => ({
                sku: String(item.sku || item.treatment_id || 'ITEM'),
                name: String(item.name || 'Item').substring(0, 64),
                price: Math.round(Number(item.price) || 0),
                quantity: Math.max(1, parseInt(item.quantity, 10) || 1),
            })),
            callback_url: callbackUrl(),
            expired_time: expiresAt || Math.floor(Date.now() / 1000) + 15 * 60,
            signature: signature(merchantRef, payloadAmount),
        };
        if (returnUrl()) body.return_url = returnUrl();

        try {
            const response = await axios.post(`${baseUrl()}/transaction/create`, body, {
                headers: {
                    Authorization: `Bearer ${apiKey()}`,
                    'Content-Type': 'application/json',
                },
                timeout: 20000,
            });

            const data = response.data?.data;
            if (!response.data?.success || !data) {
                throw new Error(response.data?.message || 'Gagal membuat transaksi Tripay');
            }

            return {
                success: true,
                dummy: false,
                reference: data.reference || null,
                merchant_ref: data.merchant_ref || merchantRef,
                payment_name: data.payment_name || 'QRIS',
                amount: Number(data.amount) || payloadAmount,
                fee_customer: Number(data.fee_customer) || 0,
                fee_merchant: Number(data.fee_merchant) || 0,
                total_fee: Number(data.total_fee) || 0,
                amount_received: Number(data.amount_received) || payloadAmount,
                pay_code: data.pay_code || null,
                pay_url: data.pay_url || null,
                checkout_url: data.checkout_url || null,
                qr_url: data.qr_url || null,
                qr_string: data.qr_string || null,
                expired_time: data.expired_time || body.expired_time,
                status: data.status || 'UNPAID',
            };
        } catch (error) {
            const message = error.response?.data?.message || error.message;
            throw new Error(`Tripay: ${message}`);
        }
    }

    /**
     * Ambil detail transaksi dari Tripay (`GET /transaction/detail`).
     * Dipakai untuk rekonsiliasi saat callback tidak sampai (mis. development tanpa ngrok)
     * atau saat customer menekan "Cek status pembayaran".
     */
    static async getTransactionDetail({ reference = null, merchantRef = null } = {}) {
        if (!isConfigured()) return null;

        const params = {};
        if (reference) params.reference = reference;
        else if (merchantRef) params.merchant_ref = merchantRef;
        else throw new Error('reference atau merchant_ref wajib diisi');

        try {
            const response = await axios.get(`${baseUrl()}/transaction/detail`, {
                params,
                headers: { Authorization: `Bearer ${apiKey()}` },
                timeout: 15000,
            });

            const data = response.data?.data;
            if (!response.data?.success || !data) return null;

            return {
                reference: data.reference || reference || null,
                merchant_ref: data.merchant_ref || merchantRef || null,
                status: String(data.status || 'UNPAID').toUpperCase(),
                amount: Number(data.amount) || 0,
                amount_received: Number(data.amount_received) || 0,
                paid_at: data.paid_at || null,
                raw: data,
            };
        } catch (error) {
            const message = error.response?.data?.message || error.message;
            throw new Error(`Tripay: ${message}`);
        }
    }

    /**
     * Verifikasi callback Tripay: HMAC-SHA256(raw body, private key) pada header x-callback-signature.
     */
    static verifyCallbackSignature(rawBody, headerSignature) {
        const key = privateKey();
        if (!key) return false;
        if (!headerSignature) return false;

        const expected = crypto
            .createHmac('sha256', key)
            .update(typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody))
            .digest('hex');

        const a = Buffer.from(String(expected));
        const b = Buffer.from(String(headerSignature));
        if (a.length !== b.length) return false;
        return crypto.timingSafeEqual(a, b);
    }
}

module.exports = TripayOrderService;
