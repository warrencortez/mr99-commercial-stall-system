async function notifyOnce(db, user, key, title, message, link) {
    await db.query(`INSERT INTO notifications (user_id,event_key,title,message,type,link)
        VALUES ($1,$2,$3,$4,'rent_due',$5) ON CONFLICT(event_key) DO NOTHING`, [user, key, title, message, link]);
}

async function notifyBillingEvents(db, day, morningReached) {
    // When a run is missed, only today's reminders and newly overdue bills are sent.
    // A separate notification summarizes any invoices recovered since the last run.
    await db.query(`WITH reminders AS (
        SELECT p.id, p.due_date, t.user_id, s.stall_number,
            CASE
                WHEN p.due_date = $1::date - 1 THEN 'overdue'
                WHEN p.due_date = $1::date AND p.billing_type = 'daily' AND $2::boolean THEN 'daily'
                WHEN p.due_date = $1::date + 7 AND p.billing_type = 'monthly' THEN 'monthly-week'
                WHEN p.due_date = $1::date + 1 AND p.billing_type = 'monthly' THEN 'monthly-final'
            END AS event
        FROM payments p JOIN tenants t ON t.id = p.tenant_id JOIN stalls s ON s.id = p.stall_id
        WHERE t.user_id IS NOT NULL AND p.status IN ('unpaid','overdue')
            AND p.billing_type IN ('daily','monthly')
            AND p.due_date IN ($1::date - 1, $1::date, $1::date + 1, $1::date + 7)
            AND p.created_at < (($1::date + 1)::timestamp AT TIME ZONE 'Asia/Manila')
        FOR UPDATE OF p SKIP LOCKED
    )
    INSERT INTO notifications (user_id,event_key,title,message,type,link)
    SELECT user_id, 'invoice:' || id || ':' || event,
        CASE WHEN event='overdue' THEN 'Rent payment overdue' ELSE 'Rent payment reminder' END,
        'Stall ' || stall_number || ': rent due ' || due_date || '.', 'rent_due', '/payments?payment_id=' || id
    FROM reminders WHERE event IS NOT NULL ON CONFLICT(event_key) DO NOTHING`, [day, morningReached]);

    await db.query(`INSERT INTO notifications (user_id,event_key,title,message,type,link)
        SELECT t.user_id,'lease:' || t.id || ':' || t.contract_end || ':' || (t.contract_end-$1::date),
            'Lease expiration reminder','Stall ' || s.stall_number || ': lease ends ' || t.contract_end || '.',
            'rent_due','/payments?rental_id=' || t.id
        FROM tenants t JOIN stalls s ON s.id=t.stall_id
        WHERE t.status='active' AND t.user_id IS NOT NULL AND t.contract_start <= $1::date
            AND t.contract_end IN ($1::date+30,$1::date+7,$1::date+1)
        ON CONFLICT(event_key) DO NOTHING`, [day]);
}

module.exports = { notifyBillingEvents, notifyOnce };
