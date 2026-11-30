BEGIN;

CREATE TABLE IF NOT EXISTS public.otc_payment_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_id UUID NOT NULL REFERENCES public.payments(id) ON DELETE RESTRICT,
    reference TEXT NOT NULL UNIQUE CHECK (reference ~ '^OTC-[0-9]{8}-[A-F0-9]{8}$'),
    status TEXT NOT NULL DEFAULT 'awaiting_cash_payment' CHECK (status IN ('awaiting_cash_payment','completed','cancelled')),
    displayed_amount_cents BIGINT NOT NULL CHECK (displayed_amount_cents > 0),
    confirmed_amount_cents BIGINT,
    previous_invoice_status TEXT,
    confirmed_by UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    cash_hold_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    cancelled_at TIMESTAMPTZ,
    confirmed_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS otc_active_payment_unique ON public.otc_payment_requests(payment_id) WHERE status='awaiting_cash_payment';
CREATE INDEX IF NOT EXISTS otc_requests_payment_history ON public.otc_payment_requests(payment_id,created_at DESC);
CREATE INDEX IF NOT EXISTS otc_requests_status_created ON public.otc_payment_requests(status,created_at DESC);

CREATE TABLE IF NOT EXISTS public.otc_provider_conflicts (
    provider_payment_id TEXT PRIMARY KEY,
    payment_id UUID NOT NULL REFERENCES public.payments(id) ON DELETE RESTRICT,
    checkout_id TEXT NOT NULL,
    provider_amount_cents BIGINT NOT NULL CHECK (provider_amount_cents > 0),
    currency TEXT NOT NULL CHECK (currency='PHP'),
    detected_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS otc_provider_conflicts_invoice ON public.otc_provider_conflicts(payment_id, detected_at DESC);
ALTER TABLE public.otc_payment_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.otc_provider_conflicts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.otc_payment_requests, public.otc_provider_conflicts FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.close_otc_request_on_settlement() RETURNS TRIGGER
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
    UPDATE public.otc_payment_requests SET
        status=CASE WHEN NEW.payment_method='cash_office' THEN 'completed' ELSE 'cancelled' END,
        confirmed_at=CASE WHEN NEW.payment_method='cash_office' THEN clock_timestamp() END,
        confirmed_by=CASE WHEN NEW.payment_method='cash_office' THEN NEW.received_by END,
        confirmed_amount_cents=CASE WHEN NEW.payment_method='cash_office' THEN round((NEW.amount+coalesce(NEW.late_fee,0))*100)::bigint END,
        previous_invoice_status=OLD.status,
        cancelled_at=CASE WHEN NEW.payment_method IS DISTINCT FROM 'cash_office' THEN clock_timestamp() END,
        cash_hold_until=NULL
    WHERE payment_id=NEW.id AND status='awaiting_cash_payment';
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS close_otc_request_on_settlement ON public.payments;
CREATE TRIGGER close_otc_request_on_settlement AFTER UPDATE OF status ON public.payments
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM 'paid' AND NEW.status='paid')
EXECUTE FUNCTION public.close_otc_request_on_settlement();

COMMIT;
