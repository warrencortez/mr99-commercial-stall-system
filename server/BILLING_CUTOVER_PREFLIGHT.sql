-- Owner-controlled production preflight. Read-only. Stop after prerequisites if
-- any required relation or role is missing. Keep report output private.
BEGIN TRANSACTION READ ONLY;

SELECT 'blocks migration' AS classification, prerequisite
FROM (VALUES ('public.tenants'), ('public.stalls'), ('public.payments'), ('public.maintenance_requests'),
    ('public.notifications'), ('public.applications'), ('public.lease_billing_schedules'),
    ('public.otc_provider_conflicts'), ('public.payments_generated_period_unique')) AS required(prerequisite)
WHERE to_regclass(prerequisite) IS NULL;

SELECT 'blocks migration' AS classification, 'btree_gist required for the invoice overlap constraint' AS prerequisite
WHERE NOT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name='btree_gist')
   OR (NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname='btree_gist')
       AND NOT has_database_privilege(current_user,current_database(),'CREATE'));

SELECT 'blocks migration' AS classification, expected AS missing_role
FROM (VALUES ('anon'), ('authenticated')) AS roles(expected)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=expected);

SELECT 'blocks migration' AS classification, stall_id, count(*) AS active_rentals
FROM public.tenants
WHERE status='active' AND stall_id IS NOT NULL
GROUP BY stall_id HAVING count(*) > 1;

SELECT 'owner reconciliation' AS classification, t.id AS rental_id,
    CASE WHEN t.contract_start IS NULL OR t.contract_end < t.contract_start OR (s.frequency='monthly' AND t.contract_end=t.contract_start) THEN 'invalid_or_empty_term'
         WHEN t.user_id IS NULL THEN 'missing_rental_owner'
         WHEN s.frequency IS NULL OR s.frequency NOT IN ('daily','monthly') THEN 'invalid_or_missing_frequency'
         WHEN t.stall_id IS NULL THEN 'missing_rental_stall'
         WHEN s.tenant_id IS NULL THEN 'missing_schedule'
         WHEN s.stall_id IS DISTINCT FROM t.stall_id THEN 'stall_mismatch'
         WHEN s.anchor_date IS DISTINCT FROM t.contract_start THEN 'anchor_mismatch'
         WHEN s.amount IS NULL OR s.amount <= 0 THEN 'missing_rate_snapshot'
         WHEN s.next_billing_date < s.anchor_date THEN 'cursor_before_anchor' END AS issue
FROM public.tenants t LEFT JOIN public.lease_billing_schedules s ON s.tenant_id=t.id
WHERE t.status='active' AND (t.user_id IS NULL OR t.contract_start IS NULL OR t.contract_end < t.contract_start OR
    (s.frequency='monthly' AND t.contract_end=t.contract_start) OR t.stall_id IS NULL OR
    s.frequency IS NULL OR s.frequency NOT IN ('daily','monthly') OR
    s.tenant_id IS NULL OR s.stall_id IS DISTINCT FROM t.stall_id OR s.anchor_date IS DISTINCT FROM t.contract_start OR
    s.amount IS NULL OR s.amount <= 0 OR s.next_billing_date < s.anchor_date);

SELECT 'blocks migration' AS classification, tenant_id AS rental_id, stall_id, billing_type, billing_period,
    (billing_type='monthly' AND (to_jsonb(p)->>'billing_period_end') IS NOT NULL) AS modern_monthly,
    count(*) AS duplicate_periods
FROM public.payments p
WHERE billing_type IS NOT NULL AND billing_period IS NOT NULL
GROUP BY tenant_id,stall_id,billing_type,billing_period,
    (billing_type='monthly' AND (to_jsonb(p)->>'billing_period_end') IS NOT NULL)
HAVING count(*) > 1;

SELECT 'owner reconciliation' AS classification, p.id AS invoice_id, p.tenant_id AS rental_id, p.status
FROM public.payments p LEFT JOIN public.tenants t ON t.id=p.tenant_id
WHERE t.id IS NULL OR (p.stall_id IS NOT NULL AND p.stall_id IS DISTINCT FROM t.stall_id);

SELECT 'owner reconciliation' AS classification, m.id AS ticket_id, m.tenant_id AS rental_id
FROM public.maintenance_requests m LEFT JOIN public.tenants t ON t.id=m.tenant_id
WHERE m.tenant_id IS NOT NULL AND (t.id IS NULL OR
    (m.stall_id IS NOT NULL AND m.stall_id IS DISTINCT FROM t.stall_id));

-- A stored checkout reference alone conveys no authoritative provider status.
-- Do not export checkout IDs. Match these invoice IDs in the authorized provider review.
SELECT 'provider verification required' AS classification, id AS invoice_id, tenant_id AS rental_id, status, due_date
FROM public.payments
WHERE paymongo_checkout_id IS NOT NULL AND status IN ('unpaid','overdue','pending_verification');

SELECT 'owner reconciliation' AS classification, payment_id AS invoice_id, count(*) AS provider_conflicts
FROM public.otc_provider_conflicts GROUP BY payment_id;

SELECT conname, pg_get_constraintdef(oid) AS payment_status_capability
FROM pg_constraint WHERE conrelid='public.payments'::regclass AND contype='c'
    AND pg_get_constraintdef(oid) ILIKE '%status%';

-- Before migration, untyped invoices on scheduled rentals require explicit review.
-- After migration, the planner only exempts invoices with private classification evidence.
SELECT 'owner reconciliation' AS classification, p.id AS invoice_id, p.tenant_id AS rental_id, p.status,
    'Missing rental period; verify provenance before classifying' AS issue
FROM public.payments p JOIN public.lease_billing_schedules s ON s.tenant_id=p.tenant_id
WHERE to_regclass('public.rental_custom_bills') IS NULL AND (p.billing_type IS NULL OR p.billing_period IS NULL);

-- Compare evidenced ranges only. Ambiguous records remain held by the planner.
WITH source AS (
    SELECT p.id,p.tenant_id,p.billing_type,p.billing_period,p.due_date,p.description,
        (to_jsonb(p)->>'billing_period_end')::date AS period_end,s.anchor_date,
        (date_trunc('month',p.due_date::timestamp)-INTERVAL '1 month')::date AS previous_month,
        date_trunc('month',p.due_date::timestamp)::date AS due_month
    FROM public.payments p JOIN public.lease_billing_schedules s ON s.tenant_id=p.tenant_id AND s.stall_id=p.stall_id
), normalized AS (
    SELECT id,tenant_id,CASE
        WHEN billing_type='daily' AND billing_period=due_date AND billing_period>=anchor_date
             AND (period_end IS NULL OR period_end=due_date) THEN daterange(billing_period,billing_period+1,'[)')
        WHEN billing_type='monthly' AND period_end=due_date AND billing_period>=anchor_date
             AND billing_period<period_end THEN daterange(billing_period,period_end,'[)')
        WHEN billing_type='monthly' AND period_end IS NULL AND billing_period=due_date AND
             COALESCE(description,'') NOT LIKE 'Monthly Lease Rent for %'
             AND due_date=due_month+LEAST(EXTRACT(DAY FROM anchor_date)::integer,
                 EXTRACT(DAY FROM (due_month+INTERVAL '1 month'-INTERVAL '1 day'))::integer)-1
             AND previous_month+LEAST(EXTRACT(DAY FROM anchor_date)::integer,EXTRACT(DAY FROM (due_month-1))::integer)-1>=anchor_date
        THEN daterange(previous_month+LEAST(EXTRACT(DAY FROM anchor_date)::integer,
             EXTRACT(DAY FROM (due_month-1))::integer)-1,due_date,'[)')
    END AS covered
    FROM source
)
SELECT 'blocks migration' AS classification,a.tenant_id AS rental_id,a.id AS invoice_a,b.id AS invoice_b
FROM normalized a JOIN normalized b ON a.tenant_id=b.tenant_id AND a.id<b.id AND a.covered && b.covered;

SELECT 'owner reconciliation' AS classification,a.id AS application_id
FROM public.applications a WHERE a.status='pending' AND
    ((to_jsonb(a)->>'quoted_amount') IS NULL OR (to_jsonb(a)->>'quoted_frequency') NOT IN ('daily','monthly'));

-- Optional at the original baseline. Validate rows in the next query only if the table exists.
SELECT CASE WHEN to_regclass('public.rental_documents') IS NULL THEN 'expected before Phase 14 migration'
            ELSE 'review existing document metadata and permissions' END AS document_state;

ROLLBACK;

-- After Phase 14 adds rental_documents and before applying Phase 15.9, run separately.
-- BEGIN TRANSACTION READ ONLY;
-- SELECT 'blocks migration' AS classification, count(*) AS bad_keys
-- FROM public.rental_documents WHERE object_key !~ '^storage://contracts/[0-9a-f-]{36}/[a-zA-Z0-9_-]+[.]pdf$'
--    OR split_part(object_key,'/',4) <> tenant_id::text;
-- SELECT 'blocks migration' AS classification, count(*) AS reused_storage_keys
-- FROM (SELECT object_key FROM public.rental_documents GROUP BY object_key HAVING count(*) > 1) duplicates;
-- SELECT relrowsecurity, has_table_privilege('anon',oid,'SELECT') AS anon_select,
--    has_table_privilege('authenticated',oid,'SELECT') AS authenticated_select
-- FROM pg_class WHERE oid=to_regclass('public.rental_documents');
-- ROLLBACK;

-- After both migrations use the application planner to audit canonical calendar
-- periods, cursor gaps, activation dates and ambiguity. A zero-row SQL result
-- alone does not authorize billing transition or prove payment settlement.
