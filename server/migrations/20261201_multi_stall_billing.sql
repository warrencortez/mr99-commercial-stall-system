BEGIN;

-- Existing schedules and invoices keep their established period keys and due dates.
ALTER TABLE public.lease_billing_schedules
    ADD COLUMN IF NOT EXISTS issue_at_period_start BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.lease_billing_schedules ALTER COLUMN issue_at_period_start SET DEFAULT TRUE;
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS billing_period_end DATE;
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS application_id UUID REFERENCES public.applications(id);
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS event_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS notifications_event_key_unique ON public.notifications(event_key);
CREATE UNIQUE INDEX IF NOT EXISTS tenants_application_unique ON public.tenants(application_id) WHERE application_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS tenants_user_id_idx ON public.tenants(user_id);
-- If existing occupancy conflicts, PostgreSQL rolls this entire migration back.
CREATE UNIQUE INDEX IF NOT EXISTS tenants_active_stall_unique ON public.tenants(stall_id)
    WHERE status = 'active' AND stall_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.rental_documents (
    tenant_id UUID PRIMARY KEY REFERENCES public.tenants(id) ON DELETE RESTRICT,
    object_key TEXT NOT NULL CHECK (object_key LIKE 'storage://contracts/%'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.rental_documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rental_documents FROM PUBLIC, anon, authenticated;

ALTER TABLE public.applications ADD COLUMN IF NOT EXISTS quoted_frequency VARCHAR(10),
    ADD COLUMN IF NOT EXISTS quoted_amount NUMERIC(12,2);

CREATE OR REPLACE FUNCTION public.capture_application_quote() RETURNS trigger
SET search_path = pg_catalog, public AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (NEW.quoted_frequency,NEW.quoted_amount) IS DISTINCT FROM (OLD.quoted_frequency,OLD.quoted_amount)
            OR (OLD.quoted_amount IS NOT NULL AND NEW.stall_id IS DISTINCT FROM OLD.stall_id) THEN
            RAISE EXCEPTION 'Application quote and stall are immutable' USING ERRCODE='23514';
        END IF;
        RETURN NEW;
    END IF;
    SELECT rent_type, CASE WHEN rent_type='daily' THEN daily_rent ELSE monthly_rent END
    INTO NEW.quoted_frequency,NEW.quoted_amount FROM public.stalls WHERE id=NEW.stall_id FOR SHARE;
    IF NEW.stall_id IS NOT NULL AND (NEW.quoted_amount IS NULL OR NEW.quoted_amount <= 0
        OR NEW.quoted_frequency NOT IN ('daily','monthly')) THEN
        RAISE EXCEPTION 'A positive application quote is required' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS capture_application_quote ON public.applications;
CREATE TRIGGER capture_application_quote BEFORE INSERT OR UPDATE OF quoted_frequency,quoted_amount,stall_id
ON public.applications FOR EACH ROW EXECUTE FUNCTION public.capture_application_quote();

CREATE OR REPLACE FUNCTION public.initialize_lease_billing() RETURNS trigger
SET search_path = pg_catalog, public AS $$
DECLARE rate NUMERIC(12,2); cadence VARCHAR(10);
BEGIN
    IF NEW.status <> 'active' OR NEW.stall_id IS NULL OR NEW.contract_start IS NULL OR
        EXISTS (SELECT 1 FROM public.lease_billing_schedules WHERE tenant_id=NEW.id) THEN
        RETURN NEW;
    END IF;
    IF NEW.application_id IS NOT NULL THEN
        SELECT quoted_frequency,quoted_amount INTO cadence,rate FROM public.applications
        WHERE id=NEW.application_id AND stall_id=NEW.stall_id AND user_id IS NOT DISTINCT FROM NEW.user_id;
        IF rate IS NULL OR rate <= 0 OR cadence IS NULL THEN
            RAISE EXCEPTION 'Agreed application quote cannot be verified' USING ERRCODE='23514';
        END IF;
    ELSIF TG_OP = 'UPDATE' AND OLD.status='active' THEN
        -- An active historical rental without a schedule has no verified rate.
        RETURN NEW;
    ELSE
        SELECT rent_type,CASE WHEN rent_type='daily' THEN daily_rent ELSE monthly_rent END INTO cadence,rate
        FROM public.stalls WHERE id=NEW.stall_id FOR SHARE;
    END IF;
    IF NEW.contract_end IS NOT NULL AND (NEW.contract_end < NEW.contract_start OR
        (cadence='monthly' AND NEW.contract_end=NEW.contract_start)) THEN
        RAISE EXCEPTION 'Invalid rental period' USING ERRCODE='23514';
    END IF;
    INSERT INTO public.lease_billing_schedules
        (tenant_id,stall_id,frequency,amount,anchor_date,next_billing_date,activated_on,issue_at_period_start)
    VALUES(NEW.id,NEW.stall_id,cadence,rate,NEW.contract_start,NEW.contract_start,
        (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date,TRUE);
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION public.preserve_rental_identity() RETURNS trigger
SET search_path = pg_catalog, public AS $$
DECLARE has_history BOOLEAN; cadence TEXT;
BEGIN
    SELECT EXISTS (SELECT 1 FROM public.payments WHERE tenant_id=OLD.id)
        OR EXISTS (SELECT 1 FROM public.maintenance_requests WHERE tenant_id=OLD.id)
        OR EXISTS (SELECT 1 FROM public.rental_documents WHERE tenant_id=OLD.id)
        OR EXISTS (SELECT 1 FROM public.lease_billing_schedules WHERE tenant_id=OLD.id) INTO has_history;
    IF TG_OP = 'DELETE' THEN
        IF has_history THEN
            RAISE EXCEPTION 'A rental with history cannot be deleted' USING ERRCODE='23514';
        END IF;
        RETURN OLD;
    END IF;
    IF (OLD.user_id IS NOT NULL AND NEW.user_id IS DISTINCT FROM OLD.user_id)
        OR (OLD.user_id IS NULL AND NEW.user_id IS NOT NULL AND has_history
            AND NOT EXISTS (SELECT 1 FROM public.applications WHERE id=OLD.application_id AND user_id=NEW.user_id))
        OR ((has_history OR OLD.application_id IS NOT NULL) AND
           (NEW.stall_id IS DISTINCT FROM OLD.stall_id OR NEW.contract_start IS DISTINCT FROM OLD.contract_start))
        OR NEW.application_id IS DISTINCT FROM OLD.application_id THEN
        RAISE EXCEPTION 'Use a separate rental agreement to change the owner, stall or billing anchor' USING ERRCODE='23514';
    END IF;
    IF (NEW.contract_start,NEW.contract_end) IS DISTINCT FROM (OLD.contract_start,OLD.contract_end)
       AND NEW.contract_start IS NOT NULL AND NEW.contract_end IS NOT NULL THEN
        SELECT COALESCE(s.frequency, l.rent_type) INTO cadence
        FROM public.stalls l LEFT JOIN public.lease_billing_schedules s ON s.tenant_id=NEW.id WHERE l.id=NEW.stall_id;
        IF NEW.contract_end<NEW.contract_start OR (cadence='monthly' AND NEW.contract_end=NEW.contract_start) THEN
            RAISE EXCEPTION 'Invalid rental period' USING ERRCODE='23514';
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS preserve_rental_identity ON public.tenants;
CREATE TRIGGER preserve_rental_identity BEFORE DELETE OR UPDATE OF user_id,stall_id,contract_start,contract_end,application_id
ON public.tenants FOR EACH ROW EXECUTE FUNCTION public.preserve_rental_identity();

COMMIT;
