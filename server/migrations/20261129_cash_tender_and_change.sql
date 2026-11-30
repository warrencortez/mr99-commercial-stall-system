BEGIN;

ALTER TABLE public.payments
    ADD COLUMN cash_received_cents BIGINT,
    ADD COLUMN change_given_cents BIGINT,
    ADD CONSTRAINT payments_cash_tender_and_change_check CHECK (
        (cash_received_cents IS NULL AND change_given_cents IS NULL)
        OR (
            cash_received_cents IS NOT NULL AND change_given_cents IS NOT NULL
            AND status = 'paid' AND payment_method IS NOT DISTINCT FROM 'cash_office'
            AND cash_received_cents BETWEEN 1 AND 99999999999999
            AND change_given_cents BETWEEN 0 AND cash_received_cents - 1
            AND cash_received_cents - change_given_cents = round((amount + coalesce(late_fee, 0)) * 100)
        )
    );

COMMIT;
