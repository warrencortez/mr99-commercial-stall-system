const { billingPaused } = require('../src/services/billingMaintenance');
const { planTransitions } = require('../src/services/billingTransition');
const { todayManila } = require('../src/services/billingCalendar');

async function main() {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length && !['--preview', '--apply'].includes(args[0]))) {
        throw new Error('Usage: node scripts/plan-billing-transition.js [--preview|--apply]');
    }
    const apply = args[0] === '--apply';
    if (apply && (!billingPaused() || process.env.BILLING_MAINTENANCE !== 'true')) {
        throw new Error('Applying requires BILLING_MAINTENANCE=true and an approved maintenance window.');
    }
    const { pool, testConnection } = require('../src/config/database');
    try {
        if (process.env.DEMO_MODE === 'true' || !await testConnection()) throw new Error('A verified PostgreSQL connection is required.');
        const today = todayManila();
        const planned = await planTransitions({ apply, today });
        console.log(JSON.stringify({ mode: apply ? 'apply' : 'preview', effective_manila_date: today, rentals: planned }, null, 2));
    } finally {
        await pool.end();
    }
}

main().catch(error => { console.error(error.status ? error.message : 'Transition command failed. ' + (error.code || error.message)); process.exitCode = 1; });
