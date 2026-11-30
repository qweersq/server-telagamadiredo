'use strict';

/**
 * Contoh QR meja untuk uji coba self order.
 *
 * Satu QR dipakai untuk semua meja: `/cafe-hasil-boemi` (tanpa token).
 * `cafe-hasil-boemi` juga jadi token default di backend, jadi QR yang sudah
 * tercetak tidak perlu diganti walau meja berpindah.
 *
 * Seeder ini idempoten: token yang sudah ada dilewati.
 */
const TOKENS = [
    { branch_id: 77, token: 'cafe-hasil-boemi', label: 'Cafe Hasil Boemi', table_number: null },
    { branch_id: 78, token: 'cafe-2', label: 'Cafe 2', table_number: null },
    { branch_id: 79, token: 'cafe-3', label: 'Cafe 3', table_number: null },
];

module.exports = {
    up: async (queryInterface, Sequelize) => {
        for (const item of TOKENS) {
            const [existing] = await queryInterface.sequelize.query(
                'SELECT id FROM table_qr_tokens WHERE token = ? LIMIT 1',
                { replacements: [item.token] }
            );

            if (existing.length > 0) {
                console.log(`ℹ️  Token ${item.token} sudah ada, dilewati`);
                continue;
            }

            const [branch] = await queryInterface.sequelize.query(
                'SELECT id, tenant_id FROM branches WHERE id = ? LIMIT 1',
                { replacements: [item.branch_id] }
            );

            if (branch.length === 0) {
                console.log(`ℹ️  Branch ${item.branch_id} tidak ada, token ${item.token} dilewati`);
                continue;
            }

            await queryInterface.bulkInsert('table_qr_tokens', [{
                tenant_id: branch[0].tenant_id || 1,
                branch_id: item.branch_id,
                token: item.token,
                label: item.label,
                table_number: item.table_number,
                is_active: true,
                last_scanned_at: null,
                createdAt: new Date(),
                updatedAt: new Date(),
                deletedAt: null,
            }]);

            console.log(`✅ Token ${item.token} dibuat (branch ${item.branch_id})`);
        }
    },

    down: async (queryInterface) => {
        await queryInterface.bulkDelete('table_qr_tokens', {
            token: TOKENS.map((item) => item.token)
        });
        console.log('⚠️  Token demo QR meja dihapus');
    }
};
