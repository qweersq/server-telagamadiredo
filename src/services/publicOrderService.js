/**
 * Self-order publik (scan QR meja) — tanpa login.
 *
 * Alur:
 * 1. `createPublicOrder` menyimpan keranjang sebagai DRAFT di `online_payments`.
 *    Order sungguhan belum dibuat, jadi keranjang yang tidak dibayar tidak pernah
 *    masuk laporan / dapur / antrian kasir.
 * 2. QRIS  → customer bayar di Tripay → callback `releaseOnlineOrder` membuat
 *    order + payment + transaksi keuangan, lalu broadcast SSE ke dapur.
 *    CASHIER → kasir menagih dari panel "Pesanan Online" (lihat `payOnlineOrderAtCashier`).
 * 3. Draft kedaluwarsa ditandai `expired` oleh `expireStaleDrafts` (cron).
 */
const crypto = require('crypto');
const moment = require('moment');
require('moment-timezone');
const { Op } = require('sequelize');

const { sequelize, TableQrToken, Branch, Treatment, ProductCategory, Customer, Order, OrderDetail, OnlinePayment, Payment, FinanceAccount, TreatmentStock } = require('../models');
const TripayOrderService = require('./tripayOrderService');
const StockService = require('./stockService');
const OrderService = require('./orderService');
const PaymentDetailRepository = require('../repositories/paymentDetailRepository');
const PaymentLogRepository = require('../repositories/paymentLogRepository');
const FinanceTransactionRepository = require('../repositories/financeTransactionRepository');
const FinanceAccountRepository = require('../repositories/financeAccountRepository');
const ShiftRepository = require('../repositories/shiftRepository');
const OnlineOrderSettingService = require('./onlineOrderSettingService');
const TagSequenceRepository = require('../repositories/tagSequenceRepository');

const SERVICE_FEE_PERCENT = 0.7; // biaya layanan QRIS (% dari subtotal), dibebankan ke customer
// Tripay memotong fee merchant = persen di atas + biaya tetap per transaksi.
// Nominal tetap ini harus ikut ditagihkan, kalau tidak cafe yang menanggungnya.
const SERVICE_FEE_FIXED = Number(process.env.SERVICE_FEE_FIXED ?? 750) || 0;
const QRIS_TTL_MINUTES = 15;
const CASHIER_TTL_MINUTES = 10;
const MAX_QTY_PER_ITEM = 50;
const MAX_ITEMS = 50;
const NOTE_MAX_LENGTH = 120;
const QRIS_PAYMENT_METHOD_ID = 2;
const CASH_PAYMENT_METHOD_ID = 1;

const PAID_STATUS = 'paid';

/**
 * Jendela perhitungan produk terlaris di halaman self-order.
 * `0` = sepanjang waktu.
 */
const BEST_SELLER_DAYS = Number(process.env.PUBLIC_BEST_SELLER_DAYS ?? 30) || 0;

/**
 * Throttle rekonsiliasi Tripay per `merchant_ref`, supaya polling status dari FE
 * tidak membanjiri API Tripay (polling FE tiap 3 detik).
 */
const TRIPAY_SYNC_MIN_INTERVAL_MS = 4000;
const tripaySyncAt = new Map();

const toNumber = (value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
};

const nowSql = () => moment().format('YYYY-MM-DD HH:mm:ss');
// Tanggal bisnis (basis `orders.entry_date`) — WAJIB WIB, bukan UTC.
// Server berjalan di UTC: `moment().format('YYYY-MM-DD')` untuk order jam
// 00:00–06:59 WIB menghasilkan tanggal kemarin.
const businessDate = () => moment().tz('Asia/Jakarta').format('YYYY-MM-DD');

// Folder hasil upload foto lokasi antar (`POST /public-order/upload-location`).
const LOCATION_PHOTO_PREFIX = 'public/images/locations/';
const sanitizeLocationPhoto = (value) => {
    const raw = String(value || '').trim();
    if (!raw) return null;
    // Hanya terima path hasil upload kita sendiri, bukan URL/path dari luar.
    if (!raw.startsWith(LOCATION_PHOTO_PREFIX) || raw.includes('..')) return null;
    return raw.slice(0, 255);
};

const buildOrderCode = () => {
    const prefix = process.env.FORMAT_CODE || 'NOTA';
    const random = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
    const hash = crypto.randomBytes(2).toString('hex').toUpperCase();
    return `${prefix}${moment().format('YYMMDD')}${random}${hash}`.toUpperCase();
};

/** Kode order & merchant_ref Tripay harus unik di orders maupun drafts. */
const allocateOrderCode = async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
        const code = buildOrderCode();
        const [existingOrder, existingDraft] = await Promise.all([
            Order.unscoped().findOne({ where: { order_code: code }, attributes: ['id'] }),
            OnlinePayment.findOne({ where: { order_code: code }, attributes: ['id'] }),
        ]);
        if (!existingOrder && !existingDraft) return code;
    }
    throw new Error('Gagal membuat kode pesanan, silakan coba lagi');
};

const merchantRefFor = (orderCode) => `ORD-${orderCode}`;

/**
 * Self order memakai nomor WhatsApp yang sama antar pesanan, sedangkan tabel
 * `customers` punya unique (tenant_id, phone). Tanpa pemakaian ulang, callback
 * kedua gagal dengan "Validation error" (duplicate entry 1062).
 */
const resolveOnlineOrderCustomer = async (draft, branch, transaction) => {
    const name = draft.customer_name || 'Pelanggan QR';
    const phone = draft.customer_phone ? String(draft.customer_phone).trim() : null;

    if (phone) {
        const existing = await Customer.unscoped().findOne({
            where: { tenant_id: draft.tenant_id, phone },
            transaction,
        });
        if (existing) {
            if (existing.deletedAt) await existing.restore({ transaction });
            await existing.update({ name, branch_id: branch.id }, { transaction });
            return existing;
        }
    }

    return Customer.create({
        name,
        phone,
        email: null,
        tenant_id: draft.tenant_id,
        branch_id: branch.id,
    }, { transaction });
};

/**
 * Item untuk Tripay: baris dengan menu sama tapi catatan beda digabung,
 * supaya `sku` tetap unik dan total tetap sama dengan subtotal.
 */
const tripayOrderItems = (lines) => {
    const grouped = new Map();
    lines.forEach((line) => {
        const existing = grouped.get(line.treatment_id);
        if (existing) {
            existing.quantity += toNumber(line.quantity);
            return;
        }
        grouped.set(line.treatment_id, {
            sku: line.treatment_id,
            name: line.name,
            price: line.price,
            quantity: toNumber(line.quantity),
        });
    });
    return [...grouped.values()];
};

/** Ambil `qr_string` dari respons Tripay yang tersimpan (untuk deteksi QRIS dummy). */
const qrisStringFrom = (rawResponse) => {
    if (!rawResponse) return null;
    try {
        const parsed = typeof rawResponse === 'string' ? JSON.parse(rawResponse) : rawResponse;
        return parsed?.qr_string || null;
    } catch {
        return null;
    }
};

/** Kategori yang boleh dijual di cabang ini (loket vs cafe). */
const resolveCategoryModes = (branch) => {
    const mode = branch?.order_mode || 'cafe';
    if (mode === 'mixed' || mode === 'both') return null;
    return [mode, null];
};

/**
 * Filter kategori yang boleh tampil di cabang ini (loket vs cafe).
 * `order_mode` NULL berarti "Semua outlet", jadi harus tetap ikut —
 * `Op.in` tidak pernah cocok dengan NULL di SQL, makanya pakai `Op.or`.
 */
const categoryWhereFor = (branch) => {
    const where = { tenant_id: branch.tenant_id, is_active: true };
    const modes = resolveCategoryModes(branch);
    if (!modes) return where;

    where[Op.or] = [
        { order_mode: { [Op.in]: modes.filter(Boolean) } },
        { order_mode: null },
    ];
    return where;
};

class PublicOrderService {
    /**
     * Token default untuk QR yang dipakai bersama (satu QR untuk semua meja).
     * Dipakai kalau customer membuka `/cafe-hasil-boemi` tanpa token.
     */
    static async resolveDefaultTableToken() {
        const preferred = String(process.env.PUBLIC_ORDER_DEFAULT_TOKEN || '').trim();
        const where = { is_active: true };
        if (preferred) where.token = preferred;

        const tableToken = await TableQrToken.findOne({
            where,
            include: [{ model: Branch, as: 'branch', required: true }],
            order: [['id', 'ASC']],
        });

        if (!tableToken) throw new Error('QR self order belum disiapkan');

        await tableToken.update({ last_scanned_at: nowSql() }).catch(() => {});

        return tableToken;
    }

    /**
     * Validasi token QR → baris token + cabang.
     *
     * Semua QR memakai satu halaman yang sama (`/cafe-hasil-boemi`), jadi token
     * kosong / token lama yang sudah tidak aktif otomatis memakai token default.
     */
    static async resolveTableToken(token) {
        const value = String(token || '').trim();

        if (value) {
            const tableToken = await TableQrToken.findOne({
                where: { token: value, is_active: true },
                include: [{ model: Branch, as: 'branch', required: true }],
            });

            if (tableToken) {
                await tableToken.update({ last_scanned_at: nowSql() }).catch(() => {});
                return this.applyOnlineOrderBranch(tableToken);
            }
        }

        return this.applyOnlineOrderBranch(await this.resolveDefaultTableToken());
    }

    /**
     * Satu tenant hanya punya satu outlet penerima pesanan online. Kalau tenant
     * sudah mengatur outlet di halaman owner, cabang token QR ditimpa setting
     * tersebut supaya semua QR yang tercetak mengarah ke outlet yang sama.
     */
    static async applyOnlineOrderBranch(tableToken) {
        if (!tableToken || !tableToken.tenant_id) return tableToken;

        const branchId = await OnlineOrderSettingService.getActiveBranchId(tableToken.tenant_id);
        if (!branchId || branchId === tableToken.branch_id) return tableToken;

        const branch = await Branch.findOne({
            where: { id: branchId, tenant_id: tableToken.tenant_id, status: 'active' },
        });
        if (!branch) return tableToken;

        tableToken.setDataValue('branch', branch);
        tableToken.setDataValue('branch_id', branch.id);
        return tableToken;
    }

    /** Menu + kategori + info meja untuk halaman pesan customer. */
    static async getPublicMenu(token) {
        const tableToken = await this.resolveTableToken(token);
        const branch = tableToken.branch;

        const categories = await ProductCategory.findAll({
            where: categoryWhereFor(branch),
            attributes: ['id', 'name', 'type_service', 'sort_order'],
            order: [['sort_order', 'ASC'], ['id', 'ASC']],
        });

        const categoryIds = categories.map((category) => category.id);
        const treatments = categoryIds.length
            ? await Treatment.findAll({
                where: {
                    tenant_id: branch.tenant_id,
                    is_active: true,
                    category_id: { [Op.in]: categoryIds },
                },
                attributes: [
                    'id', 'name', 'price', 'description', 'type_item', 'type_service',
                    'category_id', 'requires_tracking', 'unit',
                ],
                order: [['name', 'ASC']],
            })
            : [];

        const stockByTreatment = await this.getStockMap(treatments, branch.id);
        const soldByTreatment = await this.getSoldMap(treatments, branch);

        const menu = treatments.map((treatment) => {
            const stockInfo = stockByTreatment.get(Number(treatment.id));
            const sold = soldByTreatment.get(Number(treatment.id)) || { sold_qty: 0, sold_qty_all: 0 };
            return {
                treatment_id: treatment.id,
                name: treatment.name,
                price: toNumber(treatment.price),
                description: treatment.description || null,
                type_item: treatment.type_item || null,
                type_service: treatment.type_service || null,
                category_id: treatment.category_id,
                unit: treatment.unit || null,
                is_tracked: Boolean(stockInfo),
                stock: stockInfo ? stockInfo.stock : null,
                is_sold_out: stockInfo ? stockInfo.stock <= 0 : false,
                // Dipakai FE untuk urutkan tab per kategori dari yang paling laris
                sold_qty: sold.sold_qty,
                sold_qty_all: sold.sold_qty_all,
            };
        });

        return {
            table: {
                token: tableToken.token,
                label: tableToken.label,
                table_number: tableToken.table_number,
            },
            branch: {
                id: branch.id,
                name: branch.name,
                order_mode: branch.order_mode,
            },
            service_fee_percent: SERVICE_FEE_PERCENT,
            service_fee_fixed: SERVICE_FEE_FIXED,
            qris_ttl_minutes: QRIS_TTL_MINUTES,
            cashier_ttl_minutes: CASHIER_TTL_MINUTES,
            categories: categories.map((category) => ({
                id: category.id,
                name: category.name,
                type_service: category.type_service,
                sort_order: Number(category.sort_order) || 0,
            })),
            menu,
            // Bundling belum tersedia (menunggu tabel `bundles`).
            bundles: [],
        };
    }

    /** Stok per treatment di cabang penjual (null kalau tidak di-track). */
    static async getStockMap(treatments, branchId, transaction = null) {
        const map = new Map();
        const tracked = (treatments || []).filter(
            (treatment) => treatment.requires_tracking === 1 || treatment.requires_tracking === true
        );
        if (!tracked.length || !branchId) return map;

        const rows = await TreatmentStock.findAll({
            where: { branch_id: branchId, treatment_id: { [Op.in]: tracked.map((item) => item.id) } },
            attributes: ['treatment_id', 'stock', 'is_active'],
            transaction,
        });

        rows.forEach((row) => {
            if (row.is_active === false || row.is_active === 0) return;
            map.set(Number(row.treatment_id), { stock: toNumber(row.stock) });
        });

        return map;
    }

    /**
     * Jumlah porsi terjual per barang, dipakai untuk urutan "paling laris".
     *
     * Satu baris `order_details` = satu porsi (tidak ada kolom quantity), jadi
     * COUNT(*) sudah mewakili jumlah terjual. Hanya order yang payment-nya
     * `paid` yang dihitung. `sold_qty` = outlet ini, `sold_qty_all` = seluruh
     * tenant (dipakai FE sebagai cadangan saat outlet baru belum punya penjualan).
     */
    static async getSoldMap(treatments, branch) {
        const map = new Map();
        const ids = (treatments || []).map((treatment) => Number(treatment.id)).filter(Boolean);
        if (!ids.length || !branch?.id) return map;

        const fromDate = BEST_SELLER_DAYS > 0
            ? moment().tz('Asia/Jakarta').subtract(BEST_SELLER_DAYS, 'days').format('YYYY-MM-DD')
            : null;

        const [rows] = await sequelize.query(
            `SELECT od.treatment_id,
                    SUM(CASE WHEN o.branch_id = :branchId THEN 1 ELSE 0 END) AS sold_qty,
                    COUNT(*) AS sold_qty_all
             FROM order_details od
             JOIN orders o ON o.id = od.order_id
             JOIN payments p ON p.id = o.payment_id
             WHERE o.tenant_id = :tenantId
               AND o.deletedAt IS NULL
               AND od.deletedAt IS NULL
               AND p.deletedAt IS NULL
               AND p.status = :paidStatus
               AND od.treatment_id IN (:ids)
               AND (:fromDate IS NULL OR o.entry_date >= :fromDate)
             GROUP BY od.treatment_id`,
            {
                replacements: {
                    tenantId: branch.tenant_id,
                    branchId: branch.id,
                    paidStatus: PAID_STATUS,
                    ids,
                    fromDate,
                },
            }
        );

        rows.forEach((row) => {
            map.set(Number(row.treatment_id), {
                sold_qty: toNumber(row.sold_qty),
                sold_qty_all: toNumber(row.sold_qty_all),
            });
        });

        return map;
    }

    /**
     * Susun baris keranjang dari payload customer. Harga & cabang produksi
     * selalu diambil dari database, bukan dari body request.
     */
    static async buildCartLines({ items, branch, transaction = null }) {
        const rawItems = Array.isArray(items) ? items : [];
        if (!rawItems.length) throw new Error('Keranjang masih kosong');
        if (rawItems.length > MAX_ITEMS) throw new Error('Item pesanan terlalu banyak');

        const normalized = rawItems.map((item) => {
            const treatmentId = Number(item?.treatment_id ?? item?.id);
            const quantity = Math.min(MAX_QTY_PER_ITEM, Math.max(1, parseInt(item?.quantity ?? item?.qty ?? 1, 10) || 1));
            if (!treatmentId) throw new Error('Item pesanan tidak valid');
            // catatan per item (mis. "pedas level 3") ikut ke dapur
            const note = String(item?.note ?? '').trim().slice(0, NOTE_MAX_LENGTH) || null;
            // penyajian per item: 'dine-in' (makan di tempat) | 'takeaway' (dibungkus)
            const serveMode = item?.serve_mode === 'takeaway' || item?.serve_mode === 'dine-in'
                ? item.serve_mode
                : null;
            return { treatment_id: treatmentId, quantity, note, serve_mode: serveMode };
        });

        const treatmentIds = [...new Set(normalized.map((item) => item.treatment_id))];

        const treatments = await Treatment.findAll({
            where: { id: { [Op.in]: treatmentIds }, tenant_id: branch.tenant_id, is_active: true },
            include: [{
                model: ProductCategory,
                as: 'category',
                required: false,
                attributes: ['id', 'name', 'order_mode'],
            }],
            attributes: ['id', 'name', 'price', 'type_service', 'production_mode', 'production_branch_id', 'requires_tracking', 'category_id'],
            transaction,
        });

        const treatmentById = new Map(treatments.map((treatment) => [Number(treatment.id), treatment]));
        const allowedCategoryIds = new Set(
            (await ProductCategory.findAll({
                where: categoryWhereFor(branch),
                attributes: ['id'],
                transaction,
            })).map((category) => Number(category.id))
        );

        const stockMap = await this.getStockMap(treatments, branch.id);
        const qtyByTreatment = new Map();

        const lines = normalized.map((item) => {
            const treatment = treatmentById.get(item.treatment_id);
            if (!treatment) throw new Error('Ada menu yang sudah tidak tersedia');
            if (!allowedCategoryIds.has(Number(treatment.category_id))) {
                throw new Error(`Menu ${treatment.name} tidak dijual di cabang ini`);
            }

            const stockInfo = stockMap.get(Number(treatment.id));
            if (stockInfo) {
                const requested = (qtyByTreatment.get(item.treatment_id) || 0) + item.quantity;
                qtyByTreatment.set(item.treatment_id, requested);
                if (requested > stockInfo.stock) {
                    throw new Error(`Stok ${treatment.name} tinggal ${stockInfo.stock}`);
                }
            }

            return {
                treatment_id: Number(treatment.id),
                name: treatment.name,
                price: toNumber(treatment.price),
                quantity: item.quantity,
                note: item.note,
                serve_mode: item.serve_mode,
                type_service: treatment.type_service || null,
                production_branch_id: OrderService.resolveProductionBranchId(treatment, branch, branch.id),
            };
        });

        return lines;
    }

    /**
     * Hitung biaya layanan QRIS yang dibebankan ke customer.
     *
     * Tripay memotong `fee_merchant` sebesar PERSEN% dari **total bayar** + biaya
     * tetap. Karena itu fee customer harus ikut menutup persen dari fee itu
     * sendiri, supaya cafe tetap menerima minimal sebesar subtotal.
     */
    static calcServiceFee(subtotal) {
        const percentOf = (value) => Math.ceil((value * SERVICE_FEE_PERCENT) / 100);
        let fee = percentOf(subtotal) + SERVICE_FEE_FIXED;
        for (let i = 0; i < 5; i += 1) {
            const gatewayFee = percentOf(subtotal + fee) + SERVICE_FEE_FIXED;
            if (gatewayFee <= fee) break;
            fee = gatewayFee;
        }
        return fee;
    }

    /**
     * `withServiceFee` false untuk pembayaran tunai di kasir — biaya layanan QRIS
     * hanya relevan kalau customer bayar lewat QRIS.
     */
    static summarize(lines, { withServiceFee = true } = {}) {
        const subtotal = lines.reduce((total, line) => total + line.price * line.quantity, 0);
        const quantity = lines.reduce((total, line) => total + line.quantity, 0);
        const feeCustomer = withServiceFee ? this.calcServiceFee(subtotal) : 0;
        return { subtotal, quantity, feeCustomer, amount: subtotal + feeCustomer };
    }

    /**
     * Buat draft pesanan. Belum menyentuh tabel `orders`.
     * `method`: 'QRIS' (default) atau 'CASHIER'.
     */
    static async createPublicOrder(payload = {}) {
        const { token, customer = {}, items, serve_mode, landmark, landmark_photo: landmarkPhoto, packaging, note, method } = payload;

        const tableToken = await this.resolveTableToken(token);
        const branch = tableToken.branch;

        const customerName = String(customer.name || '').trim();
        if (!customerName) throw new Error('Nama pemesan wajib diisi');
        const customerPhone = String(customer.phone || '').trim() || null;

        const serveMode = serve_mode === 'takeaway' ? 'takeaway' : 'dine-in';
        const landmarkValue = serveMode === 'dine-in' ? (String(landmark || '').trim() || null) : null;
        if (serveMode === 'dine-in' && !landmarkValue) throw new Error('Patokan / lokasi antar wajib dipilih');
        // Foto lokasi antar opsional, hanya masuk akal untuk pesanan diantar.
        const landmarkPhotoValue = serveMode === 'dine-in' ? sanitizeLocationPhoto(landmarkPhoto) : null;

        // Penyajian per item (bungkus / makan di tempat). Disimpan apa adanya di
        // `cart_json`, lalu dipetakan ke `order_details.serve_mode` saat order dibuat.
        const packagingValue = packaging === 'dibungkus' ? 'dibungkus' : 'makan-di-tempat';

        const payMethod = String(method || 'QRIS').toUpperCase() === 'CASHIER' ? 'CASHIER' : 'QRIS';

        const lines = await this.buildCartLines({ items, branch });
        const { subtotal, quantity, feeCustomer, amount } = this.summarize(lines, {
            withServiceFee: payMethod === 'QRIS',
        });

        const orderCode = await allocateOrderCode();
        const merchantRef = merchantRefFor(orderCode);
        const ttlMinutes = payMethod === 'QRIS' ? QRIS_TTL_MINUTES : CASHIER_TTL_MINUTES;
        const expiresAt = moment().add(ttlMinutes, 'minutes').toDate();

        const draft = await OnlinePayment.create({
            tenant_id: branch.tenant_id,
            branch_id: branch.id,
            table_qr_token_id: tableToken.id,
            order_code: orderCode,
            merchant_ref: merchantRef,
            provider: 'tripay',
            method: payMethod,
            status: 'pending',
            subtotal,
            fee_customer: feeCustomer,
            amount,
            expires_at: expiresAt,
            customer_name: customerName,
            customer_phone: customerPhone,
            customer_note: note ? String(note).slice(0, 255) : null,
            serve_mode: serveMode,
            landmark: landmarkValue,
            landmark_photo: landmarkPhotoValue,
            table_number: tableToken.table_number || null,
            // `packaging` belum punya kolom sendiri; disimpan bersama keranjang.
            // Nilai: 'dibungkus' | 'makan-di-tempat'.
            cart_json: JSON.stringify({ lines, quantity, packaging: packagingValue }),
        });

        // Beri tahu kasir (SSE) supaya badge "Pesanan Online" langsung ter-update.
        try {
            const OrderEventBus = require('../realtime/orderEventBus');
            OrderEventBus.publishOnlineOrderCreated({
                merchantRef,
                orderCode,
                method: payMethod,
                tenantId: branch.tenant_id,
                branchId: branch.id,
                amount,
                customerName,
                serveMode,
                landmark: landmarkValue,
                landmarkPhoto: landmarkPhotoValue,
                createdAt: new Date().toISOString(),
            });
        } catch (error) {
            console.error('⚠️  publishOnlineOrderCreated gagal:', error.message);
        }

        if (payMethod === 'QRIS') {
            try {
                const qris = await TripayOrderService.createQrisTransaction({
                    merchantRef,
                    amount,
                    customerName,
                    customerPhone,
                    orderItems: [
                        ...tripayOrderItems(lines),
                        // Tripay mewajibkan total order_items == amount,
                        // jadi biaya layanan customer ikut dikirim sebagai item.
                        ...(feeCustomer > 0
                            ? [{ sku: 'SERVICE-FEE', name: 'Biaya Layanan', price: feeCustomer, quantity: 1 }]
                            : []),
                    ],
                    expiresAt: Math.floor(expiresAt.getTime() / 1000),
                });

                await draft.update({
                    pay_reference: qris.reference || null,
                    pay_code: qris.pay_code || null,
                    qris_url: qris.qr_url || null,
                    checkout_url: qris.checkout_url || null,
                    fee_merchant: toNumber(qris.fee_merchant),
                    expires_at: qris.expired_time ? moment.unix(qris.expired_time).toDate() : expiresAt,
                    raw_response: JSON.stringify(qris),
                });
            } catch (error) {
                // Tripay gagal → draft ditandai failed supaya tidak menggantung di panel kasir.
                await draft.update({ status: 'failed', raw_response: JSON.stringify({ error: error.message }) }).catch(() => {});
                throw new Error(error.message);
            }
        }

        return this.buildCustomerPayload(draft, { branch, tableToken, lines });
    }

    /** Payload yang dipakai FE untuk halaman QRIS / hasil. */
    static buildCustomerPayload(draft, { branch, tableToken, lines } = {}) {
        const cart = draft.cart_json ? JSON.parse(draft.cart_json) : { lines: [], quantity: 0 };
        const cartLines = lines || cart.lines || [];

        // Bayar di kasir = tunai, tanpa biaya layanan QRIS.
        const isCashier = draft.method === 'CASHIER';
        const subtotal = toNumber(draft.subtotal);
        const feeCustomer = isCashier ? 0 : toNumber(draft.fee_customer);

        return {
            merchant_ref: draft.merchant_ref,
            order_code: draft.order_code,
            status: draft.status,
            method: draft.method,
            subtotal,
            fee_customer: feeCustomer,
            amount: isCashier ? subtotal : toNumber(draft.amount),
            expires_at: draft.expires_at,
            serve_mode: draft.serve_mode,
            landmark: draft.landmark,
            landmark_photo: draft.landmark_photo,
            // 'makan-di-tempat' | 'dibungkus'
            packaging: cart.packaging || 'makan-di-tempat',
            customer_name: draft.customer_name,
            customer_phone: draft.customer_phone,
            customer_note: draft.customer_note,
            order_id: draft.order_id || null,
            paid_at: draft.paid_at || null,
            qris: draft.method === 'QRIS'
                ? {
                    provider_reference: draft.pay_reference,
                    pay_code: draft.pay_code,
                    qr_url: draft.qris_url,
                    qr_string: qrisStringFrom(draft.raw_response),
                    checkout_url: draft.checkout_url,
                    // true = QRIS tiruan (Tripay belum dikonfigurasi) → boleh disimulasikan
                    is_dummy: Boolean(qrisStringFrom(draft.raw_response)?.startsWith('DUMMY-QRIS') || String(draft.pay_reference || '').startsWith('DUMMY-')),
                }
                : null,
            table: tableToken
                ? { token: tableToken.token, label: tableToken.label, table_number: tableToken.table_number }
                : { table_number: draft.table_number },
            branch: branch
                ? { id: branch.id, name: branch.name }
                : { id: draft.branch_id },
            items: cartLines.map((line) => ({
                treatment_id: line.treatment_id,
                name: line.name,
                price: line.price,
                quantity: line.quantity,
                note: line.note || null,
                serve_mode: line.serve_mode || null,
                total: line.price * line.quantity,
            })),
        };
    }

    /**
     * Progres dapur mengikuti status item di layar dapur
     * (`order_details.status`: antrian → on_progress → done).
     * Semua item `done` = pesanan selesai disajikan.
     */
    static async buildKitchenProgress(orderId) {
        const stages = ['queued', 'processing', 'ready', 'completed'];
        if (!orderId) return { stage: 'queued', index: 0, total: 0, done: 0 };

        const details = await OrderDetail.findAll({
            where: { order_id: orderId },
            attributes: ['status'],
        });

        const total = details.length;
        const done = details.filter((detail) => detail.status === 'done').length;
        const started = details.filter(
            (detail) => detail.status === 'on_progress' || detail.status === 'done'
        ).length;

        let stage = 'queued';
        if (total > 0 && done === total) stage = 'completed';
        else if (done > 0) stage = 'ready';
        else if (started > 0) stage = 'processing';

        return { stage, index: stages.indexOf(stage), total, done };
    }

    /** Tambahkan progres dapur ke payload customer. */
    static async withKitchenProgress(payload) {
        if (!payload?.order_id) return payload;
        return { ...payload, progress: await this.buildKitchenProgress(payload.order_id) };
    }

    /** Status draft untuk polling FE (sekaligus expire kalau sudah lewat). */
    static async getPublicOrderStatus(merchantRef) {
        const draft = await this.findDraft(merchantRef);
        const expired = await this.expireDraftIfNeeded(draft);
        // Kalau callback Tripay tidak sampai (ngrok mati / simulator lokal),
        // status diambil langsung dari Tripay agar order tetap bisa dirilis.
        const payload = await this.syncTripayPayment(expired.merchant_ref, { draft: expired });
        return this.withKitchenProgress(payload);
    }

    /**
     * Rekonsiliasi status pembayaran QRIS ke Tripay.
     * - PAID            → rilis order (idempoten, sama seperti callback)
     * - EXPIRED/FAILED  → tutup draft
     * - selain itu      → kembalikan payload apa adanya
     * Aman dipanggil berkali-kali: di-throttle per merchant_ref.
     */
    static async syncTripayPayment(merchantRef, { draft = null, force = false } = {}) {
        const current = draft || (await this.findDraft(merchantRef));

        if (current.status !== 'pending') return this.buildCustomerPayload(current);
        if (current.method !== 'QRIS' || !current.pay_reference) return this.buildCustomerPayload(current);
        if (!TripayOrderService.isConfigured()) return this.buildCustomerPayload(current);

        const key = current.merchant_ref;
        const last = tripaySyncAt.get(key) || 0;
        if (!force && Date.now() - last < TRIPAY_SYNC_MIN_INTERVAL_MS) {
            return this.buildCustomerPayload(current);
        }
        tripaySyncAt.set(key, Date.now());

        let detail = null;
        try {
            detail = await TripayOrderService.getTransactionDetail({
                reference: current.pay_reference,
                merchantRef: current.merchant_ref,
            });
        } catch (error) {
            console.warn(`⚠️  Sinkronisasi Tripay gagal (${key}): ${error.message}`);
            return this.buildCustomerPayload(current);
        }

        if (!detail) return this.buildCustomerPayload(current);

        if (detail.status === 'PAID') {
            await this.releaseOnlineOrder({
                merchantRef: key,
                paidAmount: detail.amount_received || null,
                rawPayload: detail.raw,
            });
            tripaySyncAt.delete(key);
            return this.buildCustomerPayload(await this.findDraft(key));
        }

        if (detail.status === 'EXPIRED' || detail.status === 'FAILED') {
            await this.expireOnlineOrder({
                merchantRef: key,
                providerStatus: detail.status,
                rawPayload: detail.raw,
            });
            tripaySyncAt.delete(key);
            return this.buildCustomerPayload(await this.findDraft(key));
        }

        return this.buildCustomerPayload(current);
    }

    /** Ubah draft QRIS yang belum dibayar menjadi bayar di kasir. */
    static async switchToCashier(merchantRef) {
        const draft = await this.findDraft(merchantRef);
        if (draft.status === 'paid') throw new Error('Pesanan sudah dibayar');
        if (draft.status !== 'pending') throw new Error('Pesanan sudah kedaluwarsa, silakan pesan ulang');

        await draft.update({
            method: 'CASHIER',
            expires_at: moment().add(CASHIER_TTL_MINUTES, 'minutes').toDate(),
        });

        return this.buildCustomerPayload(draft);
    }

    static async findDraft(merchantRef) {
        const ref = String(merchantRef || '').trim();
        if (!ref) throw new Error('Referensi pesanan tidak valid');

        const draft = await OnlinePayment.findOne({
            where: { merchant_ref: ref },
            include: [
                { model: Branch, as: 'branch', required: false },
                { model: TableQrToken, as: 'table_qr_token', required: false },
            ],
        });

        if (!draft) throw new Error('Pesanan tidak ditemukan');
        return draft;
    }

    static async expireDraftIfNeeded(draft) {
        if (!draft || draft.status !== 'pending') return draft;
        if (!draft.expires_at) return draft;
        if (moment(draft.expires_at).isAfter(moment())) return draft;

        await draft.update({ status: 'expired' });
        return draft;
    }

    /**
     * Dipanggil dari callback Tripay (QRIS) atau panel kasir (tunai) saat lunas.
     * Idempoten: kalau draft sudah `paid`, tidak membuat order kedua.
     */
    static async releaseOnlineOrder({
        merchantRef,
        paidAmount = null,
        rawPayload = null,
        method = null,
        accountId = null,
        shiftId = null,
    }) {
        const draft = await this.findDraft(merchantRef);
        if (draft.status === 'paid' && draft.order_id) {
            return { alreadyPaid: true, order_id: draft.order_id, order_code: draft.order_code };
        }

        const branch = draft.branch || (draft.branch_id ? await Branch.findByPk(draft.branch_id) : null);
        if (!branch) throw new Error('Cabang pesanan tidak ditemukan');

        const cart = draft.cart_json ? JSON.parse(draft.cart_json) : { lines: [], quantity: 0 };
        const lines = Array.isArray(cart.lines) ? cart.lines : [];
        if (!lines.length) throw new Error('Keranjang pesanan kosong');

        // Penyajian per item: 'dine-in' = makan di tempat, 'takeaway' = dibungkus.
        // Item tanpa pilihan (draft lama) ikut penyajian draft, lalu cara ambil.
        const fallbackMode = cart.packaging === 'dibungkus'
            ? 'takeaway'
            : cart.packaging === 'makan-di-tempat'
                ? 'dine-in'
                : (draft.serve_mode || 'dine-in');
        const modeForLine = (line) => (
            line?.serve_mode === 'takeaway' || line?.serve_mode === 'dine-in'
                ? line.serve_mode
                : fallbackMode
        );
        const distinctModes = [...new Set(lines.map(modeForLine))];
        // 'mixed' = dalam satu pesanan ada yang dine-in dan ada yang dibungkus
        const orderType = distinctModes.length > 1 ? 'mixed' : distinctModes[0];

        const incomeMethod = String(method || (draft.method === 'CASHIER' ? 'cash' : 'qris')).toLowerCase();

        const subtotal = toNumber(draft.subtotal);
        // Tunai di kasir tidak kena biaya layanan QRIS — paksa 0 walau draft lama
        // masih menyimpan nominal fee dari versi sebelumnya.
        const isCashPayment = incomeMethod === 'cash';
        const feeCustomer = isCashPayment ? 0 : toNumber(draft.fee_customer);
        const amount = isCashPayment ? subtotal : toNumber(draft.amount);
        const entryDate = businessDate();

        // Semua uang masuk self-order harus ikut shift yang sedang aktif supaya
        // muncul di Ringkasan Shift (kasir & QRIS).
        const activeShiftId = shiftId || await this.resolveActiveShiftId({
            tenantId: draft.tenant_id,
            branchId: branch.id,
        });

        let result;
        try {
            result = await sequelize.transaction(async (transaction) => {
                const locked = await OnlinePayment.findOne({
                    where: { id: draft.id },
                    transaction,
                    lock: transaction.LOCK.UPDATE,
                });
                if (locked.status === 'paid' && locked.order_id) {
                    return { order: null, payment: null, alreadyPaid: true };
                }

                const customer = await resolveOnlineOrderCustomer(draft, branch, transaction);

                const order = await Order.create({
                    customer_id: customer.id,
                    branch_id: branch.id,
                    tenant_id: draft.tenant_id,
                    entry_date: entryDate,
                    quantity: toNumber(cart.quantity) || lines.reduce((total, line) => total + toNumber(line.quantity), 0),
                    order_type: orderType,
                    serve_mode: draft.serve_mode || 'dine-in',
                    table_number: draft.table_number || null,
                    customer_note: draft.customer_note || null,
                    landmark: draft.landmark || null,
                    landmark_photo: draft.landmark_photo || null,
                    order_source: 'self_order',
                    hold_status: 'released',
                    shift_id: activeShiftId,
                    order_code: draft.order_code,
                    table_qr_token_id: draft.table_qr_token_id || null,
                }, { transaction });

                const unitRows = [];
                lines.forEach((line) => {
                    const quantity = Math.max(1, toNumber(line.quantity));
                    const lineMode = modeForLine(line);
                    for (let index = 0; index < quantity; index += 1) {
                        unitRows.push({
                            order_id: order.id,
                            treatment_id: line.treatment_id,
                            price: toNumber(line.price),
                            base_price: toNumber(line.price),
                            final_price: toNumber(line.price),
                            status: 'antrian',
                            serve_mode: lineMode,
                            production_branch_id: line.production_branch_id || branch.id,
                            description: line.note ? String(line.note).slice(0, 255) : null,
                        });
                    }
                });

                const tagNumbers = await TagSequenceRepository.allocateBatch(
                    draft.tenant_id,
                    branch.id,
                    entryDate,
                    unitRows.length,
                    transaction
                );
                unitRows.forEach((row, index) => {
                    row.tag_number = tagNumbers?.[index] ?? null;
                    row.tag_date = tagNumbers ? entryDate : null;
                });

                const orderDetails = await OrderDetail.bulkCreate(unitRows, { transaction });

                await StockService.deductForOrder(unitRows, {
                    tenantId: draft.tenant_id,
                    branchId: branch.id,
                    userId: null,
                    orderId: order.id,
                }, transaction);

                const payment = await Payment.create({
                    code: draft.order_code,
                    status: 'paid',
                    method: incomeMethod,
                    subtotal,
                    total_price: subtotal,
                    final_price: amount,
                    paid_amount: amount,
                    remaining_amount: 0,
                    total_discount: 0,
                    total_process_time_cost: 0,
                    total_service: toNumber(cart.quantity) || unitRows.length,
                    additional_cost: feeCustomer,
                    money: amount,
                    change: 0,
                    date: entryDate,
                    tenant_id: draft.tenant_id,
                    notes: `${incomeMethod === 'cash' ? 'Bayar kasir' : 'Self order QRIS'} ${draft.table_number ? `meja ${draft.table_number}` : ''}`.trim(),
                }, { transaction });

                await order.update({ payment_id: payment.id }, { transaction });

                const receivedMoney = isCashPayment
                    ? (paidAmount != null ? toNumber(paidAmount) : amount)
                    : amount;

                await this.recordIncome({
                    tenantId: draft.tenant_id,
                    branchId: branch.id,
                    amount,
                    paymentCode: draft.order_code,
                    paymentId: payment.id,
                    method: incomeMethod,
                    accountId,
                    shiftId: activeShiftId,
                    moneyReceived: receivedMoney,
                    changeAmount: Math.max(0, receivedMoney - amount),
                    transaction,
                });

                await locked.update({
                    status: 'paid',
                    order_id: order.id,
                    payment_id: payment.id,
                    paid_at: moment().toDate(),
                    paid_amount: paidAmount != null ? toNumber(paidAmount) : amount,
                    raw_response: rawPayload ? JSON.stringify(rawPayload) : locked.raw_response,
                }, { transaction });

                return { order, payment, orderDetails, alreadyPaid: false, customer };
            });
        } catch (error) {
            // "Validation error" dari Sequelize tidak menyebut kolomnya, jadi
            // detail duplicate/constraint disimpan agar bisa direkonsiliasi.
            const detail = error.errors?.map((item) => item.path || item.message).filter(Boolean).join(', ')
                || error.parent?.sqlMessage
                || error.parent?.detail
                || '';
            // Simpan jejak supaya admin bisa rekonsiliasi manual bila order gagal dibuat.
            await OnlinePayment.update(
                { raw_response: JSON.stringify({ release_error: error.message, detail, raw: rawPayload }) },
                { where: { id: draft.id } }
            ).catch(() => {});
            throw new Error(`Gagal membuat order dari pembayaran online: ${error.message}${detail ? ` (${detail})` : ''}`);
        }

        if (result.alreadyPaid || !result.order) {
            return { alreadyPaid: true, order_id: draft.order_id, order_code: draft.order_code };
        }

        // Broadcast ke dapur / kasir (SSE). Kegagalan notifikasi tidak membatalkan order.
        try {
            const treatments = await Treatment.findAll({
                where: { id: [...new Set(lines.map((line) => line.treatment_id))] },
                attributes: ['id', 'name', 'type_service', 'production_mode', 'production_branch_id'],
            });
            await OrderService.publishOrderCreatedEvent({
                order: result.order,
                payment: result.payment,
                branch,
                routing: new Map(lines.map((line) => [String(line.treatment_id), line.production_branch_id])),
                detailTreatments: treatments,
                orderProductDetails: lines.flatMap((line) => Array(Math.max(1, toNumber(line.quantity)))
                    .fill(null)
                    .map(() => ({ treatment_id: line.treatment_id }))),
            });
        } catch (error) {
            console.error('⚠️  publishOrderCreatedEvent (self order) gagal:', error.message);
        }

        return {
            alreadyPaid: false,
            order_id: result.order.id,
            order_code: result.order.code || draft.order_code,
            payment_id: result.payment.id,
            amount,
        };
    }

    /**
     * Shift aktif cabang (kalau ada). Dipakai supaya uang masuk self-order
     * ikut terhitung di Ringkasan Shift.
     */
    static async resolveActiveShiftId({ tenantId, branchId }) {
        if (!branchId) return null;
        try {
            const shift = await ShiftRepository.getActive(branchId, tenantId);
            return shift ? shift.id : null;
        } catch (error) {
            console.warn('⚠️  resolveActiveShiftId gagal:', error.message);
            return null;
        }
    }

    /** Catat uang masuk (QRIS / tunai kasir) ke akun keuangan + payment detail. */
    static async recordIncome({ tenantId, branchId, amount, paymentCode, paymentId, method = 'qris', accountId = null, shiftId = null, moneyReceived = null, changeAmount = null, transaction }) {
        const isCash = String(method).toLowerCase() === 'cash';
        const paymentMethodId = isCash ? CASH_PAYMENT_METHOD_ID : QRIS_PAYMENT_METHOD_ID;
        const account = await this.findIncomeAccount({ tenantId, branchId, paymentMethodId, isCash, accountId, transaction });

        if (!account) {
            console.warn(`⚠️  Akun keuangan ${isCash ? 'tunai' : 'QRIS'} tidak ditemukan, transaksi keuangan dilewati`);
            return null;
        }

        const financeTransaction = await FinanceTransactionRepository.create(
            account.id,
            1,
            amount,
            amount,
            `Uang Masuk: ${account.name} dari ${paymentCode}`,
            nowSql(),
            tenantId,
            branchId,
            transaction
        );

        const paymentDetail = await PaymentDetailRepository.create({
            payment_id: paymentId,
            transaction_id: financeTransaction.id,
            method: isCash ? 'cash' : 'qris',
            amount,
            fee: 0,
            interest: 0,
            final_amount: amount,
            finance_account_id: account.id,
            finance_category_id: 1,
            payment_method_id: paymentMethodId,
            shift_id: shiftId,
            money_received: moneyReceived,
            change_amount: changeAmount,
            date: nowSql(),
        }, transaction);

        await PaymentLogRepository.create({
            payment_detail_id: paymentDetail.id,
            changed_by: null,
            action: 'create',
            description: `Pembayaran ${isCash ? 'kasir' : 'online'} ${paymentCode} diterima`,
        }, transaction);

        const balance = toNumber(account.balance) + amount;
        await FinanceAccountRepository.updateBalance(account.id, balance, tenantId, transaction);

        return { financeTransaction, paymentDetail };
    }

    /**
     * Pilih akun keuangan penerima uang:
     * - kasir boleh memilih akun tertentu (`accountId`)
     * - QRIS → akun QRIS cabang/global
     * - tunai → akun kas cabang (fallback akun mana pun yang aktif)
     */
    static async findIncomeAccount({ tenantId, branchId, paymentMethodId, isCash, accountId = null, transaction = null }) {
        if (accountId) {
            const explicit = await FinanceAccountRepository.getById(accountId, tenantId, branchId, transaction);
            if (explicit) return explicit;
        }

        const methodMatch = isCash
            ? {
                [Op.or]: [
                    { payment_method_id: CASH_PAYMENT_METHOD_ID },
                    { name: { [Op.like]: '%Tunai%' } },
                    { name: { [Op.like]: '%Kas%' } },
                ],
            }
            : {
                [Op.or]: [
                    { payment_method_id: QRIS_PAYMENT_METHOD_ID },
                    { name: { [Op.like]: '%QRIS%' } },
                ],
            };

        const account = await FinanceAccount.findOne({
            where: {
                tenant_id: tenantId,
                [Op.or]: [
                    { branch_id: branchId },
                    { is_global: true },
                    { branch_id: null },
                ],
                [Op.and]: [methodMatch],
            },
            order: [['is_global', 'ASC'], ['id', 'ASC']],
            transaction,
        });

        return account || null;
    }

    /** Callback Tripay EXPIRED / FAILED / REFUND → draft ditutup tanpa membuat order. */
    static async expireOnlineOrder({ merchantRef, providerStatus = 'EXPIRED', rawPayload = null }) {
        const draft = await this.findDraft(merchantRef);
        if (draft.status === 'paid') return { skipped: true, status: 'paid' };

        await draft.update({
            status: 'expired',
            raw_response: rawPayload ? JSON.stringify(rawPayload) : draft.raw_response,
        });

        return { status: 'expired', provider_status: providerStatus };
    }

    /** Tandai draft pending yang lewat masa berlaku → expired. */
    static async expireStaleDrafts() {
        const [affected] = await OnlinePayment.update(
            { status: 'expired' },
            {
                where: {
                    status: 'pending',
                    expires_at: { [Op.lt]: moment().toDate() },
                },
            }
        );

        return { expired: affected || 0 };
    }

    /**
     * Kasir menandai draft (QRIS gagal / bayar di kasir) sudah dibayar tunai.
     * Order dibuat lewat jalur yang sama seperti QRIS, hanya beda akun keuangan.
     */
    static async payOnlineOrderAtCashier({ merchantRef, cashierName = null, accountId = null, paidAmount = null, shiftId = null }) {
        const draft = await this.findDraft(merchantRef);
        if (draft.status === 'paid') throw new Error('Pesanan sudah dibayar');
        if (draft.status !== 'pending') throw new Error('Pesanan sudah kedaluwarsa');

        return this.releaseOnlineOrder({
            merchantRef: draft.merchant_ref,
            paidAmount: paidAmount != null ? paidAmount : toNumber(draft.amount),
            method: 'cash',
            accountId,
            shiftId,
            rawPayload: { source: 'cashier', cashier: cashierName, account_id: accountId },
        });
    }

    /** Daftar draft pending untuk panel kasir "Pesanan Online". */
    static async listPendingDrafts({ tenantId, branchId = null }) {
        // Bersihkan draft yang sudah lewat TTL supaya panel tidak menampilkan pesanan basi.
        await this.expireStaleDrafts().catch(() => null);

        const where = { tenant_id: tenantId, status: 'pending' };
        if (branchId) where.branch_id = branchId;

        const rows = await OnlinePayment.findAll({
            where,
            include: [{ model: Branch, as: 'branch', required: false }],
            order: [['createdAt', 'ASC']],
        });

        return rows.map((draft) => {
            const cart = draft.cart_json ? JSON.parse(draft.cart_json) : { lines: [] };
            const isCashier = draft.method === 'CASHIER';
            const subtotal = toNumber(draft.subtotal);
            return {
                merchant_ref: draft.merchant_ref,
                order_code: draft.order_code,
                method: draft.method,
                status: draft.status,
                customer_name: draft.customer_name,
                customer_phone: draft.customer_phone,
                customer_note: draft.customer_note,
                serve_mode: draft.serve_mode,
                landmark: draft.landmark,
                landmark_photo: draft.landmark_photo,
                packaging: cart.packaging || 'makan-di-tempat',
                table_number: draft.table_number,
                branch_id: draft.branch_id,
                branch_name: draft.branch?.name || null,
                subtotal,
                fee_customer: isCashier ? 0 : toNumber(draft.fee_customer),
                amount: isCashier ? subtotal : toNumber(draft.amount),
                expires_at: draft.expires_at,
                created_at: draft.createdAt,
                lines: (cart.lines || []).map((line) => {
                    const price = toNumber(line.price);
                    const quantity = toNumber(line.quantity) || 1;
                    return {
                        treatment_id: line.treatment_id,
                        name: line.name,
                        price,
                        quantity,
                        note: line.note || null,
                        serve_mode: line.serve_mode || null,
                        // cart_json tidak menyimpan subtotal, jadi hitung ulang dari price × qty.
                        subtotal: toNumber(line.subtotal) || price * quantity,
                    };
                }),
            };
        });
    }

    /** Batalkan draft dari panel kasir. */
    static async cancelDraft({ merchantRef }) {
        const draft = await this.findDraft(merchantRef);
        if (draft.status === 'paid') throw new Error('Pesanan sudah dibayar, tidak bisa dibatalkan');

        await draft.update({ status: 'cancelled' });
        return { merchant_ref: draft.merchant_ref, status: 'cancelled' };
    }
}

PublicOrderService.SERVICE_FEE_PERCENT = SERVICE_FEE_PERCENT;
PublicOrderService.SERVICE_FEE_FIXED = SERVICE_FEE_FIXED;
PublicOrderService.QRIS_TTL_MINUTES = QRIS_TTL_MINUTES;
PublicOrderService.CASHIER_TTL_MINUTES = CASHIER_TTL_MINUTES;

module.exports = PublicOrderService;
