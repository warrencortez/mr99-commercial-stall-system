const { pool } = require('../config/database');

async function readState(client, lock = '') {
    try {
        const { rows } = await client.query('SELECT state FROM support_conversation_store WHERE id=1' + lock);
        if (rows[0]) return rows[0].state;
    } catch (error) {
        if (error.code !== '42P01') throw error;
    }
    throw Object.assign(new Error('Support chat storage is not initialized. Please contact MR99 support.'), {
        status: 503, code: 'SUPPORT_STORAGE_NOT_INITIALIZED'
    });
}

class PostgresSupportStore {
    async snapshot() {
        return structuredClone(await readState(pool));
    }
    async mutate(fn) {
        return pool.withTransaction(async client => {
            const draft = await readState(client, ' FOR UPDATE');
            const value = await fn(draft);
            await client.query('UPDATE support_conversation_store SET state=$1 WHERE id=1', [JSON.stringify(draft)]);
            return structuredClone(value);
        });
    }
}
module.exports = { PostgresSupportStore };
