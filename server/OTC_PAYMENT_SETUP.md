# MR99 over-the-counter cash payments

## Payment flow

1. In tenant Billing, open an unpaid invoice and choose **Over-the-Counter → Generate Payment Reference**. Reopening the invoice returns its existing active reference. The QR encodes only the reference, and the reference screen supports copy and cancellation.
2. In administrator **Payments → Over-the-Counter Payments**, search by tenant, stall or reference. For a keyboard-input scanner, focus the reference input, scan the QR, then press Enter if the scanner does not send it.
3. Check the tenant, stall, and invoice. Select **Prepare Cash Payment** before accepting any money. The system checks any saved PayMongo session, expires it where supported, verifies the result, and reserves the invoice for five minutes. An active or unverifiable online transaction blocks cash collection.
4. Enter the cash the tenant hands over. The cashier sees the current amount payable, cash received, and **Change / Sukli**. Confirm only after receiving enough to cover the balance and giving the displayed change. If the balance has changed, prepare again and review the new amount and change with the tenant. If the request times out, select **Refresh Status** and check the invoice before taking any further payment.
5. Open the digital receipt from the administrator OTC section or from tenant **Billing → Receipts**. The reference screen checks every 30 seconds in the foreground and also refreshes when the app becomes active. A completed request offers **View Receipt**. The web and Windows apps use the existing print action.

An OTC request starts in `awaiting_cash_payment` while its invoice remains unpaid or overdue. Cancelling the request leaves the invoice open. A verified online settlement cancels any still-active OTC request. Confirmed cash settles the existing invoice as `paid` with method `cash_office` and completes the OTC request in the same transaction. The reference serves as the digital receipt number for these payments. Historical walk-in receipts keep their existing numbers. Invoices linked to an OTC audit record are retained. A tenant deletion that would remove one of those invoices returns a conflict and leaves the lease's stall assignment intact.

An awaiting request by itself does not stop PayMongo checkout or late-fee calculation. A current cash reservation temporarily prevents new online checkout and tenant cancellation. Cash uses the latest locked invoice amount. Repeating settlement after a lost response returns the same receipt. Only paid invoices contribute to reports, the ledger, and the mobile total.

The OTC row records the invoice, reference, initial and confirmed amounts, previous invoice status, administrator and confirmation time. The existing notification service creates one **Cash Payment Confirmed** notification. If the notification write fails, the cash settlement and receipt still commit.

The **Check for PayMongo Reconciliation** action shows up to 100 recent verified provider payments detected after a cash settlement. Use the provider payment ID to review the transaction in PayMongo and follow the office’s reconciliation procedure. A conflict leaves the cash receipt and rental totals intact. If a bank reports a debit with no paid PayMongo record, use the bank reference with PayMongo support. The app can only display independently verified provider payments. The [PayMongo Checkout Session documentation](https://docs.paymongo.com/docs/payment-channels-key-concepts) describes expiry and in-progress transactions.

## API routes

The API uses the existing `/api/v1` prefix and access token. Tenant endpoints require invoice ownership. Administrator endpoints use the existing administrator role.

| Method and path | Purpose |
| --- | --- |
| `POST /payments/:id/otc-request` | Generate or reuse the tenant’s active reference |
| `GET /payments/:id/otc-request` | Read the tenant’s latest request and authoritative invoice status |
| `POST /payments/:id/otc-request/cancel` | Cancel the active request named by `reference` in the JSON body |
| `GET /payments/otc-requests` | List requests using `search`, `status`, `from`, `to` and `page` |
| `GET /payments/otc-requests/:reference` | Read current invoice details and audit information |
| `POST /payments/otc-requests/:reference/prepare-cash` | Verify or expire the online session and open the cash collection window |
| `POST /payments/otc-requests/:reference/confirm` | Confirm using `expected_amount_cents` and the actual `amount_received` in PHP |
| `GET /payments/otc-provider-conflicts` | Review late provider payments flagged for reconciliation |
| `POST /payments/:id/office-payment` | Record walk-in cash using `receipt_number`, `expected_amount_cents`, and the actual `amount_received` in PHP |

Date filters use Manila calendar dates. Both cash flows validate the payable amount against the locked invoice and calculate change in integer centavos. For backwards compatibility, an older walk-in client that omits `expected_amount_cents` can record exact cash only. The QR contains a lookup value, so the API still requires authentication and authorization.

## Read-only database preflight

Run this against the intended database before applying [20261128_otc_payment_requests.sql](migrations/20261128_otc_payment_requests.sql). The first query must return no rows, and the second should show a valid unique cash receipt index. The prerequisite [20261002_daily_cash.sql](migrations/20261002_daily_cash.sql) provides the cash receipt index and billing columns. Review missing prerequisites separately.

```sql
BEGIN READ ONLY;
WITH required(table_name, column_name) AS (
    VALUES ('payments','id'), ('payments','tenant_id'), ('payments','stall_id'),
           ('payments','status'), ('payments','amount'), ('payments','late_fee'),
           ('payments','billing_type'), ('payments','billing_period'), ('payments','due_date'),
           ('payments','received_by'), ('payments','reference_number'), ('payments','payment_method'),
           ('payments','payment_date'), ('payments','paymongo_checkout_id'),
           ('payments','paymongo_payment_id'), ('payments','updated_at'),
           ('users','id'), ('users','name'), ('tenants','id'), ('tenants','user_id'),
           ('tenants','name'), ('stalls','id'), ('stalls','stall_number')
)
SELECT r.* FROM required r
WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns verified
    WHERE verified.table_schema='public'
      AND verified.table_name=r.table_name AND verified.column_name=r.column_name
);

SELECT i.indisvalid, i.indisunique, pg_get_indexdef(i.indexrelid) AS index_definition
FROM pg_index i
WHERE i.indexrelid=to_regclass('public.payments_office_receipt_unique');

SELECT to_regclass('public.otc_payment_requests') AS existing_requests,
       to_regclass('public.otc_provider_conflicts') AS existing_conflicts,
       to_regprocedure('gen_random_uuid()') AS uuid_generator;
ROLLBACK;
```

## Read-only post-migration verification

```sql
BEGIN READ ONLY;
SELECT c.relname, c.relrowsecurity,
       has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE') AS anon_access,
       has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE') AS authenticated_access
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relname IN ('otc_payment_requests','otc_provider_conflicts');

SELECT indexname,indexdef FROM pg_indexes
WHERE schemaname='public' AND tablename IN ('otc_payment_requests','otc_provider_conflicts')
ORDER BY tablename,indexname;

SELECT tgname,tgenabled,pg_get_triggerdef(oid) AS trigger_definition
FROM pg_trigger WHERE tgrelid='public.payments'::regclass AND tgname='close_otc_request_on_settlement';

SELECT count(*) AS inconsistent_completed_requests
FROM public.otc_payment_requests r JOIN public.payments p ON p.id=r.payment_id
WHERE r.status='completed' AND (
    p.status IS DISTINCT FROM 'paid' OR p.payment_method IS DISTINCT FROM 'cash_office'
    OR r.confirmed_at IS NULL OR r.confirmed_amount_cents IS NULL
);
ROLLBACK;
```

Expect both tables to have RLS enabled and no `anon` or `authenticated` access. The active-reference unique index and the enabled settlement trigger must be present. The last query should return zero. The Express server’s existing database role must be able to access the new tables. Verify as that same role in staging before enabling the updated frontend. If it is a restricted role, grant only the required table privileges and add policies scoped to that backend role.

## Cash change migration

Apply [20261129_cash_tender_and_change.sql](migrations/20261129_cash_tender_and_change.sql) after the original OTC migration and before deploying the updated backend. Run the full file once in the existing Supabase SQL Editor or use the following from the repository root with `psql` configured for the reviewed database.

```powershell
psql -X -v ON_ERROR_STOP=1 -f .\server\migrations\20261129_cash_tender_and_change.sql
```

The migration adds `cash_received_cents` and `change_given_cents` to `payments` for both OTC and walk-in cash. It leaves both fields empty on historical rows because historical receipts do not establish how much cash changed hands. The database constraint enforces that tender minus change equals rental plus late fees. OTC `confirmed_amount_cents`, revenue, and tenant totals continue using the settled invoice amount.

After applying the migration, confirm the constraint is validated and both columns are present.

```sql
BEGIN READ ONLY;
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema='public' AND table_name='payments'
  AND column_name IN ('cash_received_cents', 'change_given_cents');

SELECT conname, convalidated
FROM pg_constraint
WHERE conrelid='public.payments'::regclass AND conname='payments_cash_tender_and_change_check';
ROLLBACK;
```

Expect two nullable `bigint` columns and one validated constraint. In an authorized test environment, verify that tendering ₱500.00 for ₱103.00 shows ₱397.00 in change, and increases invoice collections by ₱103.00. If you roll back the service or clients, retain the columns and recorded cash details.

## Release order

1. Rehearse the flow in an isolated staging database and simulated payment environment. Run preflight, review a backup or restore point, apply the migration, then run the post-migration checks. In the Supabase SQL Editor, run the full migration file as one script. The equivalent PowerShell command uses an authorized `psql` session and runs from the repository root.

   ```powershell
   psql -X -v ON_ERROR_STOP=1 -f .\server\migrations\20261128_otc_payment_requests.sql
   ```

2. Apply and verify the pending migrations in order on the intended production database **before** releasing the API. Release the reviewed server source to the existing Render service at `https://stall-leasing-server.onrender.com` through your configured source release process. Use the `server` root, build command `npm ci`, and start command `npm start`. In Render, select the reviewed revision for Manual Deploy. Check service logs and the authenticated OTC list before releasing the clients.
3. Publish the web frontend to the existing Netlify site `https://mr99commercial.netlify.app`. Preserve the existing Vite API URL and public Supabase settings. Run these commands from the repository root if your Netlify CLI is already linked to the MR99 site.

   ```powershell
   Set-Location .\webapp
   npm.cmd ci
   npm.cmd run build
   netlify.cmd deploy --prod --dir .\dist
   Set-Location ..
   ```

4. Build the Android preview APK from the repository root after the API is available. Preserve `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_SUPABASE_URL`, and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in the existing EAS `preview` environment. The app uses the `leasehub` scheme and package `com.leasehub.tenant`.

   ```powershell
   Set-Location .\mobileapp
   npm.cmd ci
   eas.cmd build --platform android --profile preview
   Set-Location ..
   ```

5. Close the Windows app before rebuilding its installer. The shared web frontend is compiled by the desktop build script.

   ```powershell
   Set-Location .\webapp
   npm.cmd ci
   Set-Location ..\desktopapp
   npm.cmd ci
   $env:ELECTRON_BUILDER_BINARIES_MIRROR='https://registry.npmmirror.com/-/binary/electron-builder-binaries/'
   $env:CSC_IDENTITY_AUTO_DISCOVERY='false'
   npm.cmd run build:win
   Set-Location ..
   ```

   The installer is written under `desktopapp/dist`. If Electron binary download needs the workspace’s configured mirror, follow [desktopapp/README.md](../desktopapp/README.md).

For rollback, withdraw the affected client release first and restore the previous server version if needed. Retain the additive migration and its audit records. Treat any active references as unresolved until the office checks the invoice and any saved provider session.

## Expo Go preview

Point the Expo session at an authorized test backend with the updated API and migration. From the repository root, set the API URL for this PowerShell session and start Metro.

```powershell
Set-Location .\mobileapp
$env:EXPO_PUBLIC_API_URL='https://your-authorized-test-backend.example/api/v1'
npx.cmd expo start --clear
```

Open the project in a compatible version of Expo Go and use a test tenant. Test the `leasehub://` Return to Merchant callback with the installed preview APK.

## Manual acceptance checklist

- Open the same invoice twice in the Android app and verify the same reference appears. Test copy, QR lookup at the office, manual entry, cancellation, and retry after loss of connectivity.
- Check a pending reference against the invoice, outstanding amount, receipts, and reports. Verify that it remains outstanding and produces no collected revenue. Verify a cancelled reference cannot be confirmed.
- Check search by tenant and stall, created-date filter, status, and pagination on the web and installed Windows app. In the payment confirmation dialog, enter a short amount and then change the invoice’s late fee before retrying.
- In both cash dialogs, try zero change, a decimal amount, insufficient cash, and an excess tender. Check that both receipts show the actual tender, change, and settled total.
- While an online checkout is active in a test environment, verify reconciliation before taking simulated cash. Check the blocked path for an unresolved provider payment and verify the payment still appears only once after a repeated or simultaneous confirmation.
- Complete a simulated cash payment. Check the mobile foreground refresh and notification, Billing receipt, Total Amount Paid, outstanding balance, the web and desktop receipt, Print and Save as PDF, and the cash and online report filters.
- Run the PayMongo test-mode QR Ph and Return to Merchant flow on the installed Android preview APK, and verify the online receipt still lands on the correct invoice. Test a historical walk-in receipt in the ledger.

## Repeat local verification

Run the normal Node suites in `server`, `mobileapp`, and `desktopapp` with `node --test --test-isolation=none test/*.test.js` for server and desktop and `node --test --test-isolation=none test/*.cjs` for mobile.

The OTC PostgreSQL test is opt-in. Start a separate loopback-only disposable PostgreSQL cluster with bootstrap role `mr99_otc_fixture` and put its port in `MR99_OTC_FIXTURE_PORT`. The test creates its own randomly named database. For the optional browser test, compile the webapp with `VITE_API_URL=https://mr99-fixture.invalid/api/v1`. Set `MR99_OTC_WEB_DIST` to that output, `MR99_OTC_PLAYWRIGHT` to a local `playwright-core` installation, and `MR99_OTC_CHROME` to the Chrome binary. Then run `node --test --test-isolation=none test/otcPayment.test.js` from `server`. The browser fixture intercepts requests and uses test invoices and a mocked provider.

For the optional Electron integration test, use a renderer compiled with the desktop build settings, set `MR99_OTC_RENDERER_DIST` to that renderer directory, and set `MR99_OTC_ELECTRON` to the local Electron runtime executable. The test copies the desktop app sources and renderer into a temporary profile, sends API requests to the fixture on loopback, and checks native receipt PDF generation.
