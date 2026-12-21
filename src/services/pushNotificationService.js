const fs = require('fs');
const path = require('path');
const { Op } = require('sequelize');
const { initializeApp, cert, getApps, getApp } = require('firebase-admin/app');
const { getMessaging } = require('firebase-admin/messaging');
const { DeviceToken, User, Branch } = require('../models');

/**
 * Push notification (Firebase Cloud Messaging) untuk aplikasi mobile Telaga Madiredo.
 *
 * Kredensial service account dibaca dari environment:
 *   - FIREBASE_SERVICE_ACCOUNT_PATH : path file JSON service account
 *   - FIREBASE_SERVICE_ACCOUNT      : isi JSON (string) atau base64 dari file JSON
 *
 * Kalau kredensial belum di-set, service tetap jalan tetapi pengiriman
 * notifikasi dilewati (tidak membuat request lain gagal).
 */
const ANDROID_CHANNEL_ID = process.env.FCM_ANDROID_CHANNEL_ID || 'telaga_order_loud';

// Token yang sudah pernah gagal permanen (dinonaktifkan supaya tidak dikirim ulang).
const INVALID_TOKEN_CODES = new Set([
    'messaging/registration-token-not-registered',
    'messaging/invalid-registration-token',
    'messaging/invalid-argument',
]);

class PushNotificationService {
    static _messaging = null;
    static _initTried = false;

    static _loadServiceAccount() {
        const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
        if (raw && raw.trim()) {
            const value = raw.trim();
            try {
                return JSON.parse(value);
            } catch (_) {
                try {
                    return JSON.parse(Buffer.from(value, 'base64').toString('utf8'));
                } catch (_) {
                    throw new Error('FIREBASE_SERVICE_ACCOUNT tidak bisa di-parse (bukan JSON/base64 valid)');
                }
            }
        }

        const filePath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
        if (filePath && filePath.trim()) {
            const resolved = path.isAbsolute(filePath)
                ? filePath
                : path.resolve(process.cwd(), filePath.trim());
            if (!fs.existsSync(resolved)) {
                throw new Error(`File service account Firebase tidak ditemukan: ${resolved}`);
            }
            return JSON.parse(fs.readFileSync(resolved, 'utf8'));
        }

        return null;
    }

    /** Inisialisasi firebase-admin sekali saja (lazy). Null kalau tidak dikonfigurasi. */
    static getMessaging() {
        if (PushNotificationService._messaging) return PushNotificationService._messaging;
        if (PushNotificationService._initTried) return null;

        PushNotificationService._initTried = true;

        try {
            let app;
            if (getApps().length > 0) {
                app = getApp();
            } else {
                const credential = PushNotificationService._loadServiceAccount();
                if (!credential) {
                    console.warn('⚠️  Firebase belum dikonfigurasi (FIREBASE_SERVICE_ACCOUNT_PATH kosong) — push notification dilewati');
                    return null;
                }

                app = initializeApp({ credential: cert(credential) });
                console.log('✅ Firebase Admin SDK siap (project: ' + (credential.project_id || '-') + ')');
            }

            PushNotificationService._messaging = getMessaging(app);
            return PushNotificationService._messaging;
        } catch (error) {
            console.error('❌ Gagal inisialisasi Firebase Admin SDK:', error.message);
            return null;
        }
    }

    static _buildMessage(token, { title, body, data = {} }) {
        const stringData = {};
        Object.entries(data || {}).forEach(([key, value]) => {
            if (value !== undefined && value !== null) {
                stringData[key] = String(value);
            }
        });

        return {
            token,
            notification: {
                title: title || 'Telaga Madiredo',
                body: body || '',
            },
            data: stringData,
            android: {
                priority: 'high',
                notification: {
                    channelId: ANDROID_CHANNEL_ID,
                    sound: 'pesananmasuk',
                },
            },
            apns: {
                payload: {
                    aps: {
                        sound: 'default',
                        badge: 1,
                    },
                },
            },
        };
    }

    /**
     * Kirim ke daftar token mentah.
     * @returns {{ success: number, failure: number }}
     */
    static async sendToTokens(tokens, payload) {
        const list = [...new Set((tokens || []).filter(Boolean))];
        if (list.length === 0) return { success: 0, failure: 0 };

        const messaging = PushNotificationService.getMessaging();
        if (!messaging) return { success: 0, failure: 0 };

        let success = 0;
        let failure = 0;

        for (const token of list) {
            try {
                await messaging.send(PushNotificationService._buildMessage(token, payload));
                success += 1;
            } catch (error) {
                failure += 1;
                const code = error?.errorInfo?.code || error?.code;

                if (INVALID_TOKEN_CODES.has(code)) {
                    await DeviceToken.update(
                        { is_active: false },
                        { where: { token } }
                    ).catch(() => {});
                    console.warn(`⚠️  Token FCM nonaktif (${code})`);
                } else {
                    console.error('❌ Gagal kirim notifikasi:', code || error.message);
                }
            }
        }

        return { success, failure };
    }

    /** Daftar token aktif milik user-user tertentu. */
    static async getTokensForUsers(userIds) {
        const ids = [...new Set((userIds || []).map(Number).filter(Boolean))];
        if (ids.length === 0) return [];

        const rows = await DeviceToken.findAll({
            attributes: ['id', 'token'],
            where: { user_id: { [Op.in]: ids }, is_active: true },
        });
        return rows.map((row) => row.token);
    }

    /**
     * Susun ringkasan item: "2x Cwie Mie, 1x Kopi Susu +1 lainnya".
     * Tiap baris order_details = 1 item, jadi qty dihitung dari duplikat nama.
     */
    static _summarizeItems(items) {
        const counts = new Map();
        items.forEach((item) => {
            const name = item?.name || 'Item';
            counts.set(name, (counts.get(name) || 0) + 1);
        });

        const parts = [...counts.entries()].map(([name, qty]) => `${qty}x ${name}`);
        if (parts.length <= 3) return parts.join(', ');
        return `${parts.slice(0, 3).join(', ')} +${parts.length - 3} lainnya`;
    }

    /**
     * Notifikasi pesanan baru ke cabang produksi (dapur).
     *
     * Aturan sama dengan Beranda Dapur web:
     *  - hanya cabang yang menjadi `production_branch_id` item yang dapat notif
     *  - pengirim order sendiri tidak dapat notif
     *
     * @param {object} event payload dari orderService.publishOrderCreatedEvent
     */
    static async notifyOrderCreated(event) {
        try {
            if (!event || !event.tenantId) return { success: 0, failure: 0 };

            const tenantId = Number(event.tenantId);
            const items = Array.isArray(event.items) ? event.items : [];
            if (items.length === 0) return { success: 0, failure: 0 };

            // Kelompokkan item per dapur produksi.
            const grouped = new Map();
            items.forEach((item) => {
                const branchId = Number(item.production_branch_id) || Number(event.sellingBranchId);
                if (!branchId) return;
                if (!grouped.has(branchId)) grouped.set(branchId, []);
                grouped.get(branchId).push(item);
            });

            if (grouped.size === 0) return { success: 0, failure: 0 };

            const branchIds = [...grouped.keys()];
            const branches = await Branch.findAll({
                attributes: ['id', 'name'],
                where: { id: { [Op.in]: branchIds } },
            });
            const branchNameById = new Map(branches.map((b) => [Number(b.id), b.name]));

            // User aktif per cabang (selain pembuat order).
            const users = await User.findAll({
                attributes: ['id', 'branch_id'],
                where: {
                    tenant_id: tenantId,
                    branch_id: { [Op.in]: branchIds },
                    status: 'active',
                    ...(event.createdBy ? { id: { [Op.ne]: Number(event.createdBy) } } : {}),
                },
            });

            const userIdsByBranch = new Map();
            users.forEach((user) => {
                const branchId = Number(user.branch_id);
                if (!userIdsByBranch.has(branchId)) userIdsByBranch.set(branchId, []);
                userIdsByBranch.get(branchId).push(user.id);
            });

            let success = 0;
            let failure = 0;

            for (const [branchId, branchItems] of grouped.entries()) {
                const userIds = userIdsByBranch.get(branchId) || [];
                if (userIds.length === 0) continue;

                const tokens = await PushNotificationService.getTokensForUsers(userIds);
                if (tokens.length === 0) continue;

                const summary = PushNotificationService._summarizeItems(branchItems);
                const productionBranchName = branchNameById.get(branchId) || 'Dapur';
                const isFromOtherOutlet = Number(event.sellingBranchId)
                    && Number(event.sellingBranchId) !== branchId;
                const prefix = isFromOtherOutlet
                    ? `Titipan ${event.sellingBranchName || 'Outlet lain'}`
                    : null;
                const tablePart = event.tableNumber ? `Meja ${event.tableNumber}` : null;
                const bodyParts = [
                    prefix,
                    tablePart,
                    summary,
                ].filter(Boolean);

                const result = await PushNotificationService.sendToTokens(tokens, {
                    title: `Pesanan Baru • ${productionBranchName}`,
                    body: bodyParts.join(' • '),
                    data: {
                        type: 'order_created',
                        order_id: event.orderId,
                        order_code: event.orderCode,
                        production_branch_id: branchId,
                        selling_branch_id: event.sellingBranchId,
                    },
                });

                success += result.success;
                failure += result.failure;
            }

            return { success, failure };
        } catch (error) {
            console.error('❌ PushNotificationService.notifyOrderCreated:', error.message);
            return { success: 0, failure: 0 };
        }
    }
}

module.exports = PushNotificationService;
