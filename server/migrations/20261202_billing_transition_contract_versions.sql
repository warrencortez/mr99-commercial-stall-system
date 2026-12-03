BEGIN;

ALTER TABLE public.lease_billing_schedules
    ADD COLUMN IF NOT EXISTS transition_planned_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS transition_original_cursor DATE,
    ADD COLUMN IF NOT EXISTS transition_legacy_cursor DATE,
    ADD COLUMN IF NOT EXISTS transition_last_invoiced DATE,
    ADD COLUMN IF NOT EXISTS transition_start DATE,
    ADD COLUMN IF NOT EXISTS transitioned_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS partial_policy_from DATE;

-- Earlier modern schedules may already have passed a final partial window.
-- The new rule must not invent charges for that closed window.
UPDATE public.lease_billing_schedules
SET partial_policy_from=(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date
WHERE issue_at_period_start AND partial_policy_from IS NULL;
ALTER TABLE public.payments ADD COLUMN billing_period_partial BOOLEAN NOT NULL DEFAULT FALSE,
    ADD CONSTRAINT payments_partial_monthly_range CHECK (NOT billing_period_partial OR
        (billing_type IS NOT DISTINCT FROM 'monthly' AND billing_period IS NOT NULL
         AND billing_period_end IS NOT NULL AND billing_period < billing_period_end AND due_date = billing_period_end));

-- Legacy monthly keys denote the due boundary. A modern period may start on that
-- same date. Daily keys denote the same day in both modes and stay globally unique.
DROP INDEX public.payments_generated_period_unique;
CREATE UNIQUE INDEX payments_generated_period_unique ON public.payments(tenant_id,stall_id,billing_type,billing_period)
    WHERE billing_type IS NOT NULL AND (billing_type='daily' OR billing_period_end IS NULL);
CREATE UNIQUE INDEX payments_modern_monthly_period_unique ON public.payments(tenant_id,stall_id,billing_type,billing_period)
    WHERE billing_type='monthly' AND billing_period_end IS NOT NULL;

-- Canonical periods use half-open ranges. The coverage table leaves original
-- invoice rows unchanged and gives PostgreSQL concurrency-safe overlap checks.
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE TABLE public.rental_invoice_coverage (
    payment_id UUID PRIMARY KEY REFERENCES public.payments(id) ON DELETE RESTRICT,
    tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
    covered DATERANGE NOT NULL CHECK (NOT isempty(covered)),
    EXCLUDE USING gist (tenant_id WITH =, covered WITH &&)
);
ALTER TABLE public.rental_invoice_coverage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rental_invoice_coverage FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.rental_invoice_period(kind TEXT, label TEXT, period DATE, period_end DATE, due DATE, anchor DATE)
RETURNS DATERANGE LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public AS $$
DECLARE prev_month DATE; start_day DATE; anniversary DATE;
BEGIN
    IF anchor IS NULL OR period IS NULL OR due IS NULL THEN RETURN NULL; END IF;
    IF kind='daily' AND period=due AND period>=anchor AND (period_end IS NULL OR period_end=due) THEN
        RETURN daterange(period,period+1,'[)');
    END IF;
    IF kind IS DISTINCT FROM 'monthly' THEN RETURN NULL; END IF;
    IF period_end IS NOT NULL THEN
        IF period < period_end AND period_end=due AND period>=anchor THEN RETURN daterange(period,period_end,'[)'); END IF;
        RETURN NULL;
    END IF;
    IF period<>due OR COALESCE(label,'') LIKE 'Monthly Lease Rent for %' THEN RETURN NULL; END IF;
    prev_month := (date_trunc('month',due::timestamp)-INTERVAL '1 month')::date;
    start_day := prev_month+LEAST(EXTRACT(DAY FROM anchor)::integer,
        EXTRACT(DAY FROM (date_trunc('month',due::timestamp)::date-1))::integer)-1;
    anniversary := date_trunc('month',due::timestamp)::date+LEAST(EXTRACT(DAY FROM anchor)::integer,
        EXTRACT(DAY FROM (date_trunc('month',due::timestamp)+INTERVAL '1 month'-INTERVAL '1 day'))::integer)-1;
    IF start_day<anchor OR due<>anniversary THEN RETURN NULL; END IF;
    RETURN daterange(start_day,due,'[)');
END;
$$;

INSERT INTO public.rental_invoice_coverage(payment_id,tenant_id,covered)
SELECT p.id,p.tenant_id,period.covered
FROM public.payments p JOIN public.lease_billing_schedules s ON s.tenant_id=p.tenant_id AND s.stall_id=p.stall_id
CROSS JOIN LATERAL (SELECT public.rental_invoice_period(
    p.billing_type,p.description,p.billing_period,p.billing_period_end,p.due_date,s.anchor_date) AS covered) period
WHERE period.covered IS NOT NULL AND p.billing_type=s.frequency;

-- Only the authorized custom-bill action or a separately evidenced owner
-- reconciliation may exclude an invoice from the rental calendar.
CREATE TABLE public.rental_custom_bills (
    payment_id UUID PRIMARY KEY REFERENCES public.payments(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
    source TEXT NOT NULL CHECK (source IN ('authorized_create','owner_reconciliation')),
    authorized_by UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
    evidence_ref TEXT,
    classified_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ((source='authorized_create' AND evidence_ref IS NULL) OR
           (source='owner_reconciliation' AND evidence_ref IS NOT NULL AND length(btrim(evidence_ref)) BETWEEN 1 AND 250))
);
ALTER TABLE public.rental_custom_bills ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rental_custom_bills FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.validate_custom_bill_classification() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE invoice public.payments%ROWTYPE;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.users WHERE id=NEW.authorized_by AND is_active
        AND (role='admin' OR (role='staff' AND NEW.source='authorized_create'))) THEN
        RAISE EXCEPTION 'Custom bill classification requires an authorized actor' USING ERRCODE='42501';
    END IF;
    SELECT * INTO invoice FROM public.payments WHERE id=NEW.payment_id FOR UPDATE;
    IF NEW.source='authorized_create' THEN
        IF FOUND THEN
            RAISE EXCEPTION 'Existing invoices require documented owner reconciliation' USING ERRCODE='23514';
        END IF;
    ELSIF NOT FOUND OR invoice.billing_type IS NOT NULL OR invoice.billing_period IS NOT NULL
        OR invoice.billing_period_end IS NOT NULL OR invoice.billing_period_partial OR invoice.stall_id IS NULL
        OR NOT EXISTS (SELECT 1 FROM public.tenants WHERE id=invoice.tenant_id AND stall_id=invoice.stall_id)
        OR EXISTS (SELECT 1 FROM public.rental_invoice_coverage WHERE payment_id=NEW.payment_id) THEN
        RAISE EXCEPTION 'Historical custom bill needs an unclassified invoice for the same rental and stall' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER validate_custom_bill_classification BEFORE INSERT ON public.rental_custom_bills
FOR EACH ROW EXECUTE FUNCTION public.validate_custom_bill_classification();

CREATE FUNCTION public.protect_rental_invoice_period() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE schedule public.lease_billing_schedules%ROWTYPE; span DATERANGE;
BEGIN
    IF TG_OP='UPDATE' THEN
        IF NEW.amount IS DISTINCT FROM OLD.amount AND EXISTS (SELECT 1 FROM public.rental_invoice_coverage WHERE payment_id=OLD.id) THEN
            RAISE EXCEPTION 'Canonical invoice amount is immutable' USING ERRCODE='23514';
        END IF;
        IF (NEW.tenant_id,NEW.stall_id,NEW.billing_type,NEW.billing_period,NEW.billing_period_end,NEW.due_date)
           IS DISTINCT FROM (OLD.tenant_id,OLD.stall_id,OLD.billing_type,OLD.billing_period,OLD.billing_period_end,OLD.due_date)
           AND (OLD.billing_type IS NOT NULL OR NEW.billing_type IS NOT NULL OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
                OR NEW.stall_id IS DISTINCT FROM OLD.stall_id) THEN
            RAISE EXCEPTION 'Invoice rental and canonical period are immutable' USING ERRCODE='23514';
        END IF;
        RETURN NEW;
    END IF;
    PERFORM id FROM public.tenants WHERE id=NEW.tenant_id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.rental_custom_bills WHERE payment_id=NEW.id AND source='authorized_create') THEN
        IF NEW.billing_type IS NOT NULL OR NEW.billing_period IS NOT NULL OR NEW.billing_period_end IS NOT NULL
            OR NEW.billing_period_partial OR NEW.status IS DISTINCT FROM 'unpaid'
            OR NOT EXISTS (SELECT 1 FROM public.tenants WHERE id=NEW.tenant_id AND stall_id=NEW.stall_id AND status='active') THEN
            RAISE EXCEPTION 'Custom bill requires an active rental, matching stall and no rental period' USING ERRCODE='23514';
        END IF;
        RETURN NEW;
    END IF;
    SELECT * INTO schedule FROM public.lease_billing_schedules WHERE tenant_id=NEW.tenant_id;
    IF NOT FOUND THEN RETURN NEW; END IF;
    span := public.rental_invoice_period(NEW.billing_type,NEW.description,NEW.billing_period,NEW.billing_period_end,
        NEW.due_date,schedule.anchor_date);
    IF span IS NULL OR NEW.stall_id IS DISTINCT FROM schedule.stall_id OR NEW.billing_type IS DISTINCT FROM schedule.frequency
        OR NEW.amount IS DISTINCT FROM schedule.amount THEN
        RAISE EXCEPTION 'Scheduled rent requires a canonical invoice period' USING ERRCODE='23514';
    END IF;
    INSERT INTO public.rental_invoice_coverage(payment_id,tenant_id,covered) VALUES(NEW.id,NEW.tenant_id,span);
    RETURN NEW;
END;
$$;
CREATE FUNCTION public.protect_agreed_billing_terms() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    IF TG_OP='DELETE' THEN
        RAISE EXCEPTION 'Agreed billing terms cannot be deleted' USING ERRCODE='23514';
    END IF;
    IF (NEW.tenant_id,NEW.stall_id,NEW.frequency,NEW.amount,NEW.anchor_date)
        IS DISTINCT FROM (OLD.tenant_id,OLD.stall_id,OLD.frequency,OLD.amount,OLD.anchor_date) THEN
        RAISE EXCEPTION 'Agreed billing terms are immutable' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER protect_agreed_billing_terms BEFORE DELETE OR UPDATE OF tenant_id,stall_id,frequency,amount,anchor_date
ON public.lease_billing_schedules FOR EACH ROW EXECUTE FUNCTION public.protect_agreed_billing_terms();

CREATE TRIGGER protect_rental_invoice_period
AFTER INSERT OR UPDATE OF tenant_id,stall_id,billing_type,billing_period,billing_period_end,due_date,amount
ON public.payments FOR EACH ROW EXECUTE FUNCTION public.protect_rental_invoice_period();

-- Keep existing metadata as version one. Optional unknown metadata stays NULL.
ALTER TABLE public.rental_documents
    ADD COLUMN id UUID NOT NULL DEFAULT gen_random_uuid(),
    ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
    ADD COLUMN display_filename TEXT,
    ADD COLUMN mime_type TEXT NOT NULL DEFAULT 'application/pdf' CHECK (mime_type = 'application/pdf'),
    ADD COLUMN size_bytes INTEGER CHECK (size_bytes > 0 AND size_bytes <= 3145728),
    ADD COLUMN sha256 CHAR(64) CHECK (sha256 ~ '^[a-f0-9]{64}$'),
    ADD COLUMN uploaded_by UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    ADD COLUMN is_current BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN supersedes_id UUID,
    ADD COLUMN revision_reason TEXT CHECK (char_length(revision_reason) <= 500);

ALTER TABLE public.rental_documents
    DROP CONSTRAINT rental_documents_pkey,
    ADD CONSTRAINT rental_documents_pkey PRIMARY KEY (id),
    ADD CONSTRAINT rental_documents_lease_version UNIQUE (tenant_id,version),
    ADD CONSTRAINT rental_documents_lease_id UNIQUE (tenant_id,id),
    ADD CONSTRAINT rental_documents_unique_object UNIQUE (object_key),
    ADD CONSTRAINT rental_documents_private_path CHECK (object_key ~ '^storage://contracts/[0-9a-f-]{36}/[a-zA-Z0-9_-]+[.]pdf$'
        AND split_part(object_key,'/',4) = tenant_id::text),
    ADD CONSTRAINT rental_documents_predecessor
        FOREIGN KEY (tenant_id,supersedes_id) REFERENCES public.rental_documents(tenant_id,id),
    ADD CONSTRAINT rental_documents_lineage CHECK ((version=1 AND supersedes_id IS NULL) OR (version>1 AND supersedes_id IS NOT NULL));
CREATE UNIQUE INDEX rental_documents_current_unique ON public.rental_documents(tenant_id) WHERE is_current;

CREATE FUNCTION public.protect_rental_document_version() RETURNS trigger
SET search_path = pg_catalog, public AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF OLD.is_current AND NOT NEW.is_current AND
            (to_jsonb(OLD) - 'is_current') = (to_jsonb(NEW) - 'is_current') THEN
            RETURN NEW;
        END IF;
    END IF;
    RAISE EXCEPTION 'Contract document history is immutable' USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER protect_rental_document_version
BEFORE UPDATE OR DELETE ON public.rental_documents
FOR EACH ROW EXECUTE FUNCTION public.protect_rental_document_version();

ALTER TABLE public.rental_documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rental_documents FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.enforce_contract_lineage() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE previous public.rental_documents%ROWTYPE;
BEGIN
    PERFORM id FROM public.tenants WHERE id=NEW.tenant_id FOR UPDATE;
    SELECT * INTO previous FROM public.rental_documents WHERE tenant_id=NEW.tenant_id ORDER BY version DESC LIMIT 1;
    IF NOT NEW.is_current OR NEW.supersedes_id=NEW.id
        OR NEW.version<>COALESCE(previous.version,0)+1 OR NEW.supersedes_id IS DISTINCT FROM previous.id THEN
        RAISE EXCEPTION 'Contract version must follow the immediately preceding version' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER enforce_contract_lineage BEFORE INSERT ON public.rental_documents
FOR EACH ROW EXECUTE FUNCTION public.enforce_contract_lineage();

CREATE FUNCTION public.check_contract_current() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.rental_documents WHERE tenant_id=NEW.tenant_id AND is_current) THEN
        RAISE EXCEPTION 'Contract history requires a current version' USING ERRCODE='23514';
    END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER check_contract_current AFTER INSERT OR UPDATE ON public.rental_documents
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.check_contract_current();

COMMIT;
