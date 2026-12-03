-- Synthetic regression fixture. Use only with a disposable test database.
\set ON_ERROR_STOP on
\if :{?commit_classification}
\else
\set commit_classification false
\endif

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
DO $fixture_guard$
BEGIN
    IF current_database() !~ '^multi_stall_[0-9a-f]{32}$'
       OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet THEN
        RAISE EXCEPTION 'Historical classification fixture requires a disposable loopback database.';
    END IF;
END;
$fixture_guard$;

SELECT set_config('mr99.owner_approver', :'owner_approver_uuid', true) IS NOT NULL AS approver_supplied,
       set_config('mr99.owner_evidence', :'evidence_ref', true) IS NOT NULL AS evidence_supplied;

DO $reconcile$
DECLARE
    custom_invoice public.payments%ROWTYPE;
    daily_invoice public.payments%ROWTYPE;
    approver UUID := current_setting('mr99.owner_approver')::uuid;
    evidence TEXT := btrim(current_setting('mr99.owner_evidence'));
    rental UUID;
BEGIN
    PERFORM pg_advisory_xact_lock(739105);
    SELECT p.tenant_id INTO STRICT rental FROM public.payments p
    WHERE p.id BETWEEN 'a111c001-0000-0000-0000-000000000000'::uuid AND 'a111c001-ffff-ffff-ffff-ffffffffffff'::uuid;
    PERFORM 1 FROM public.tenants WHERE id=rental FOR UPDATE;
    SELECT * INTO STRICT custom_invoice FROM public.payments p
    WHERE p.id BETWEEN 'a111c001-0000-0000-0000-000000000000'::uuid AND 'a111c001-ffff-ffff-ffff-ffffffffffff'::uuid FOR UPDATE;
    SELECT * INTO STRICT daily_invoice FROM public.payments p
    WHERE p.id BETWEEN 'a111d001-0000-0000-0000-000000000000'::uuid AND 'a111d001-ffff-ffff-ffff-ffffffffffff'::uuid FOR UPDATE;
    IF length(evidence) NOT BETWEEN 1 AND 250
       OR NOT EXISTS (SELECT 1 FROM public.users WHERE id=approver AND role='admin' AND is_active)
       OR custom_invoice.tenant_id IS DISTINCT FROM rental
       OR custom_invoice.amount IS DISTINCT FROM 17.50 OR custom_invoice.due_date IS DISTINCT FROM DATE '2026-10-22'
       OR custom_invoice.status IS DISTINCT FROM 'unpaid' OR custom_invoice.paymongo_checkout_id IS NULL
       OR custom_invoice.billing_type IS NOT NULL OR custom_invoice.billing_period IS NOT NULL
       OR custom_invoice.billing_period_end IS NOT NULL OR custom_invoice.billing_period_partial
       OR daily_invoice.tenant_id IS DISTINCT FROM rental OR custom_invoice.stall_id IS NULL
       OR daily_invoice.stall_id IS DISTINCT FROM custom_invoice.stall_id
       OR daily_invoice.amount IS DISTINCT FROM 125.00 OR daily_invoice.due_date IS DISTINCT FROM custom_invoice.due_date
       OR daily_invoice.billing_type IS DISTINCT FROM 'daily' OR daily_invoice.billing_period IS DISTINCT FROM custom_invoice.due_date
       OR NOT EXISTS (SELECT 1 FROM public.tenants t JOIN public.stalls s ON s.id=t.stall_id
            JOIN public.lease_billing_schedules b ON b.tenant_id=t.id AND b.stall_id=t.stall_id
            WHERE t.id=rental AND t.stall_id=custom_invoice.stall_id AND t.status='active'
              AND s.stall_number='HISTORICAL-FIXTURE' AND b.frequency='daily')
       OR EXISTS (SELECT 1 FROM public.rental_invoice_coverage WHERE payment_id=custom_invoice.id)
       OR NOT EXISTS (SELECT 1 FROM public.rental_invoice_coverage WHERE payment_id=daily_invoice.id)
    THEN
        RAISE EXCEPTION 'Reviewed invoice facts, rental, approver or coverage differ. Stop for owner review.';
    END IF;

    IF EXISTS (SELECT 1 FROM public.rental_custom_bills WHERE payment_id=custom_invoice.id) THEN
        IF NOT EXISTS (SELECT 1 FROM public.rental_custom_bills WHERE payment_id=custom_invoice.id
            AND source='owner_reconciliation' AND authorized_by=approver AND evidence_ref=evidence) THEN
            RAISE EXCEPTION 'A different classification already exists. Stop for owner review.';
        END IF;
    ELSE
        INSERT INTO public.rental_custom_bills(payment_id,source,authorized_by,evidence_ref)
        VALUES(custom_invoice.id,'owner_reconciliation',approver,evidence);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.id=custom_invoice.id AND to_jsonb(p)=to_jsonb(custom_invoice))
       OR NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.id=daily_invoice.id AND to_jsonb(p)=to_jsonb(daily_invoice)) THEN
        RAISE EXCEPTION 'An invoice changed during verification. Roll back and investigate.';
    END IF;
END;
$reconcile$;

SELECT left(p.id::text,8) AS invoice, p.amount, p.status, p.due_date, c.source,
       p.paymongo_checkout_id IS NOT NULL AS checkout_reference_present
FROM public.rental_custom_bills c JOIN public.payments p ON p.id=c.payment_id
WHERE p.id BETWEEN 'a111c001-0000-0000-0000-000000000000'::uuid AND 'a111c001-ffff-ffff-ffff-ffffffffffff'::uuid;

\if :commit_classification
COMMIT;
\else
ROLLBACK;
\endif
