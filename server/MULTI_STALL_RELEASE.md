# MR99 multi-stall release review

## Baseline and approved decisions

The working baseline is `4e0e945`. Phase 15.9 extends the unstaged Phase 14 implementation. One authenticated user can own several independent `tenants` rental rows. Invoices, maintenance tickets, and contract versions belong to a rental ID. Stall reassignment uses a separate lease and preserves the prior owner's history.

- Eligible legacy rentals transition at a verified billing boundary. Ambiguous rentals stay on hold for reconciliation.
- A final partial monthly period bills the full agreed monthly rate through the exclusive contract end date. No daily proration applies.
- Partial refunds are deferred. Reports include only settled payments and leave cash tender and change out of revenue. The baseline PostgreSQL status constraint cannot store full refunds or voids, and the application has no authoritative refund ingestion. The reporting and settlement code excludes those terminal states if present in imported or extended data. Production refund representation still requires a data review.
- Contracts use immutable private PDF versions tied to the original rental owner. A new PDF does not amend dates, rent or billing terms. Lease renewal before expiry may extend the term. An expired or terminated term needs a new agreement.

## Migration order and preflight

Apply all previously approved production prerequisites first, including recurring billing, cash and OTC migrations, restrictive grants, and verified PostgreSQL TLS. Apply the two pending migrations in this order:

1. [Phase 14 multi-stall migration](migrations/20261201_multi_stall_billing.sql) adds application linkage, period end dates, the occupancy and event-key indexes, initial document metadata and lease identity protection. Conflicting active leases abort the migration.
2. [Phase 15.9 transition and document migration](migrations/20261202_billing_transition_contract_versions.sql) adds transition timestamps, original and reconciled legacy cursors, last invoiced period, planned modern start, and the partial-period marker. The legacy monthly uniqueness key remains scoped to due-date records. Modern monthly invoices have a separate unique start-date key. The same date can be a legacy period end and a distinct modern period start. Both daily modes share the same uniqueness key. Existing modern schedules receive a policy activation date so a previously closed partial window cannot be charged retroactively. Existing document rows become version one with unknown optional metadata left blank. Constraints enforce the lease path, version number, version lineage relationship, immutable metadata and one current document per rental. RLS and restrictive role grants remain in effect.

The migrations do not rewrite issued invoices, create settlements, or backfill historical signed files. Use an isolated encrypted restore to verify data compatibility. Follow [the read-only preflight](BILLING_CUTOVER_PREFLIGHT.sql) and the application preview below. Any active occupancy collision, duplicate semantic period, missing prerequisite, or incompatible document key blocks migration. Missing snapshots, a gap or conflicting invoice identifier, ownership mismatch, or a historical partial period that spans cutover requires owner reconciliation. Eligible plans with complete evidence are safe to schedule. A checkout reference by itself provides no proof that the session is open, paid or cancelled. Resolve relevant entries using authoritative provider evidence and retain the original references.

## Billing behavior and transition

Run these owner-operated commands from `server` on Node.js 22 with the approved PostgreSQL connection and verified TLS. Preview is the default and uses a read-only repeatable-read transaction. Hold its minimally identifying output privately. Compare any changed outputs before applying.

```powershell
node scripts/plan-billing-transition.js --preview
$env:BILLING_MAINTENANCE = 'true'
node scripts/plan-billing-transition.js --apply
```

The preview returns the rental and stall IDs, cadence, current mode and cursor, last invoiced period, next unbilled period, proposed legacy cursor and modern start, eligibility and any conflict. Apply rechecks the evidence under the scheduler's advisory lock. It persists the approved plan and reconciled cursor without generating invoices. A queued transition revalidates the marker and invoice history before switching. Repeat apply returns already planned or modern status. Keep ambiguous records paused and reconcile their ledger evidence before authorizing changes. Do not clear a plan that already issued modern invoices.

- A legacy daily cursor means the next scheduled daily invoice date. Daily records use that day as both the covered day and deadline. History on either paid or unpaid invoices is consumed once. The earlier daily initializer started on the day after the anchor. The transition preserves that schedule's established behavior and does not create a new first-day charge for a historical lease.
- A legacy monthly cursor means the next due boundary. A period due January 1 covers the anchored period ending January 1. If it exists, the worker preserves it, including unpaid and checkout-linked records. If a period had already begun at cutover and its authoritative old due boundary is still outstanding, the old worker semantics issue that obligation once before the modern start. Unmapped calendar-month manual invoices or holes behind the cursor are held for owner review. The next approved modern period can begin January 1 with the next due boundary.
- A new daily invoice is available on its rental day and payable through that day. A monthly invoice is available on its anchored first day. Short months clamp the original day and subsequent months recover it. Monthly billing uses a start-inclusive, end-exclusive period. Payment remains on time throughout the due date. For a final partial period, the due date is the actual end boundary. No invoice starts on or after that boundary.
- A PHP 3,000 lease from December 1 through an exclusive February 15 boundary has three periods ending January 1, February 1 and February 15, each for PHP 3,000. A PHP 2,000 lease from December 15 to January 10 has a single PHP 2,000 invoice due January 10. Paying early preserves the rental and invoice dates. Late fees use the established rates and start after the Manila due date, subject to existing checkout protections.
- Persisted cursors permit bounded missed-job recovery. The worker serializes with manual Run Due Billing and sends one catch-up digest per rental batch. Invoice notifications occur on issuance, daily reminders start at 08:00 Manila, monthly reminders run seven and one days before the deadline, and overdue notices follow the due date. Lease expiry reminders run thirty, seven and one days before the end where the term has begun. Settled invoices are excluded from reminders. Expiration leaves historical invoices payable. Shorter periods use their actual due date for reminders.

## Contract document storage

Reuse the configured private `SUPABASE_STORAGE_BUCKET`. Keep direct object listing and reads restricted to the service. Review storage-object RLS in addition to the bucket visibility setting. The upload API authorizes an administrator before processing a PDF, validates content and size up to 3 MiB, and generates a scoped random object key. The database serializes uploads by rental, keeps previous versions, and stores the sanitized filename, checksum, size, uploader and optional revision reason. Version history and downloads remain available to the rental owner after expiration or reassignment. Tenant responses omit internal upload metadata and object paths.

Downloads use a fresh two-minute signed URL. Share links only through the existing authorized UI. Android requests a new URL on every open. The shared web and Electron interface offers refresh when a link expires and preserves the existing origin and CSP rules. Storage and PostgreSQL are separate systems. Upload rollback removes an object only after PostgreSQL verifies that its key was never registered. An indeterminate commit keeps the object for private reconciliation. Back up actual storage objects separately from the PostgreSQL backups. [Supabase private bucket documentation](https://supabase.com/docs/guides/storage/buckets/fundamentals)

## Coordinated Render cutover and rollback

1. Obtain owner authorization, complete the encrypted production backup restore rehearsal, take an updated protected database and storage backup, and confirm the approved Render, Netlify and deployment revisions.
2. Run the read-only SQL preflight. Record unresolved issues and locally stored checkout-linked invoice IDs. Schedule a maintenance window. Leave automatic deployments off. Pause manual Run Due Billing, lease mutations, and any external billing scheduler. Capture outstanding payment reconciliation work.
3. An older backend that lacks the maintenance control does not honor `BILLING_MAINTENANCE`. Confirm it is fully stopped before pending schema changes, or deploy and verify a separately reviewed compatibility bridge before the window. A rolling deployment alone does not prove old workers have stopped. If the old service must go offline, plan webhook retry and provider reconciliation. Keep original checkout IDs and do not treat missing webhook delivery as payment failure.
4. While stopped, apply both migrations in order. Deploy this backend with `BILLING_MAINTENANCE=true`. The new control blocks periodic and manual billing and new checkout starts, lease/invoice writes and cash preparation. The existing authenticated verification, valid webhook processing, already-prepared cash confirmation and payment reconciliation continue while the new API is online. Confirm its health, TLS, paused administration status, and webhook readiness. Run the read-only preview and apply approved plans from a controlled host. Render Free lacks a service shell, so the operator runs the scripts from an approved machine with the production CA and authorized connection fields.
5. Stop on migration failure, unknown billing history, unresolved ownership or schema conflicts, failed TLS, a missing worker handoff, lost payment evidence, or an unexpected proposed charge. Do not resume billing for unreconciled rentals. Confirm the planned markers and audit ledger entries. Set `BILLING_MAINTENANCE=false` through an approved Render deployment only when compatible code is live and the owner approves resumption. Verify the first billing boundary and reconcile delayed provider events.
6. Deploy the administrator webapp after the backend. Verify private storage and the required runtime configuration. Separately rebuild authorized APK and EXE releases, then validate installed-device workflows. Older client routes, the current-contract download path and invoice response fields remain compatible. Older clients cannot browse document history. No old billing worker may interpret a modern cursor.

If rollback is needed, restore maintenance mode on the compatible backend and preserve all invoices, settlements, receipts, notifications and documents issued since the cutover. Before switching code or undoing schema, reconcile the affected rental cursors, audit provider records, and verify a compatible recovery plan. Do not resume the old scheduler against modern schedule cursors. If a complete restore is approved, first prove the recovery point and account for all subsequent financial and storage changes. [Render deploy and environment behavior](https://render.com/docs/deploys) · [Render environment configuration](https://render.com/docs/configure-environment-variables)

## Outstanding acceptance

Production remains NO-GO. The encrypted production restore rehearsal is incomplete. Verify real private storage and expiry behavior on approved test accounts, installed Google Sign-In, small-screen Android, and installed Windows behavior. The Windows installer is unsigned and Electron/Chromium advisory applicability is unconfirmed. Administrator-created maintenance synchronization remains excluded. Live PayMongo settlement remains independently unverified. No live refund is part of this release.

## Verification evidence and repository status

Node.js 22.23.5 and disposable loopback PostgreSQL were used. The final full suites recorded **162 passed, zero failed, zero skipped, and zero blocked automated tests**, up from 157. The backend total includes its Chrome and Electron payment subtests. The separate administrator browser suite counted only its own tests. Targeted retries were excluded from the total.

| Check | Command or entry point | Result |
| --- | --- | --- |
| Backend | `npm test` from `server` with `RUN_DB_AUTH_TESTS=1`, disposable PostgreSQL, local browser fixtures and mocked providers | 114 passed |
| Mobile | `npm test` from `mobileapp` | 41 passed |
| Browser | `node --test test/admin-login.cjs test/payment-requests.cjs` from `webapp` against isolated fixture Vite | 5 passed |
| Electron | `npm test` from `desktopapp` | 2 passed |
| Web lint and build | `npm run lint`, `npm run build` | Zero lint findings, production build passed |
| Electron renderer | `npm run build:frontend` | Passed |
| Android | `npm exec --yes -- expo-doctor`, `node node_modules/expo/bin/cli export --platform android` | 21/21 checks and Hermes export passed |
| Package audits | `npm audit --json`, `npm audit --omit=dev --json` in all four packages | Zero reported vulnerabilities in each audit |

The disposable migration test seeded legacy paid and unpaid invoices, including an unresolved local checkout reference. The preflight reported the synthetic occupancy collision, the first migration rolled back, and both migrations then applied to reconciled data. The test preserved original financial fields, applied and retried the plan, rolled back a simulated interruption, issued January's modern invoice beside the distinct January legacy due record, and verified the February partial invoice amount, due day, notices, early and late cash receipts, and change. Contract coverage used storage mocks, authorized HTTP, actual PostgreSQL transactions and browser fixtures. Live storage, live providers and production backup restoration were outside these runs.

The redacted changed-file scan matched four baseline configuration placeholders and three QA fixture contexts. No production credential findings appeared. Package lockfiles and the Git index were unchanged. The final local change set includes 35 modified and 12 new files with no removals. Vite retains its existing chunk-size warning. The ignored Electron renderer and external temporary verification outputs are local build artifacts.
## Phase 15.11 targeted findings

| Area | Classification and evidence |
| --- | --- |
| Rental ownership | Confirmed defect. The old trigger only rejected direct non-null owner replacement. A null detour and clearing a scheduled stall were possible. The updated trigger protects even FK-driven clears, rejects unverified binding of historical rentals, and permits initial binding of a draft. Authorized API mutations return a conflict for attempted clears. Deactivation remains available for accounts with rental history. |
| Agreed rate | Confirmed defect. Application approval previously took the advertised stall rate at activation. New applications store an immutable database-captured quote. Approval consumes that quote even after a rate or cadence change. Old pending applications with no verifiable quote require reconciliation. Existing snapshots and billed amounts are preserved. |
| Billing overlap | Confirmed defect. The prior two uniqueness keys separated formats but did not express covered dates. Canonical daily and monthly half-open ranges live in a separate RLS table with a PostgreSQL exclusion constraint. This preserves adjacent periods, rejects overlaps even under concurrent inserts, and preserves original invoice rows. Unmapped or manual historical items hold automatic billing. The ordinary manual invoice endpoint cannot insert an untyped payment into a scheduled rental. |
| Contract lineage | Confirmed database gap. The composite predecessor FK prevents cross-rental linkage and the unique index prevents two current versions. Neither ensured the immediate predecessor or required a current version after a transaction. A rental lock, insertion check and deferred current-version check now enforce those invariants. Historical files remain immutable and failed uploads preserve the previous current version. |
| Paused payments | Already protected by the new maintenance gate and existing settlement locks. Local fixtures verify blocked issuance, manual billing, checkout creation, new cash preparation and lease or invoice edits. Existing verification, prepared cash confirmation, signed webhook replay and polling reconciliation remain available. |
| Production evidence | Unresolved. Actual data conflicts, the deployed revision and its Render worker state, PayMongo delivery and live storage were not inspected. PostgreSQL preflight cannot establish provider settlement or an agreed historical rate. Neither a local fixture nor a redacted scan verifies production backup recovery. |

The pending migrations keep their existing names and order. Apply the revised `20261201_multi_stall_billing.sql` first. It adds quote capture and strengthens rental identity. Apply revised `20261202_billing_transition_contract_versions.sql` second. It requires `btree_gist`, adds the private coverage table, backfills coverage metadata where the period is known, and enforces immutable agreed billing terms and contract lineage. An overlapping evidenced range aborts the transaction. An unmapped period receives no coverage entry and must be reconciled before billing resumes. The preflight reports unsafe inputs without changing historical records.

### Exact Render stop procedure for the operator

1. After the owner approves the window and completes the protected restore rehearsal, identify every Render web service and background worker with the old billing code. Disable automatic deploys and hooks, pause external cron calls, stop manual billing and new payment intake, and record the service IDs, deployed commit IDs, active instance IDs, database billing cursor summaries, and unsettled checkout inventory. Confirm the stop or bridge strategy before touching the schema.
2. Suspend each old service in Render or call the documented suspend operation. Its accepted response only starts the check. Poll service state and list instances. Confirm suspension and that no old instance is serving or executing. Cross-check shutdown logs and the owner-approved database session and billing audit. Verify that the shutdown window has elapsed and no external worker or in-flight billing job remains. An unhealthy public URL or an environment edit alone is insufficient. Keep old services suspended.
3. Use the following commands only in the approved production window from a controlled operator session. Supply the scoped token and each service ID through the operator environment. The commands are documentation and were not run in this audit.

```powershell
$serviceId = $env:MR99_RENDER_SERVICE_ID
if ($serviceId -notmatch '^srv-[a-zA-Z0-9]+$' -or !$env:MR99_RENDER_TOKEN) { throw 'Supply the reviewed service ID and scoped Render token.' }
$api = 'https://api.render.com/v1/services/' + $serviceId
$auth = @{ Authorization = 'Bearer ' + $env:MR99_RENDER_TOKEN }
Invoke-WebRequest -Method Post -Uri "$api/suspend" -Headers $auth | Select-Object StatusCode
Invoke-RestMethod -Method Get -Uri $api -Headers $auth | Select-Object id,suspended,suspenders
Invoke-RestMethod -Method Get -Uri "$api/instances" -Headers $auth
```

4. Once the stop is proven, apply the migrations in order and run the read-only transition preview. Bring up the compatible release paused. Do not use Resume on any service that would start its old revision. If the same endpoint cannot switch safely while suspended, the compatibility bridge below is required, or the owner must verify a separate endpoint cutover including existing installed clients and webhook routing. Keep billing paused until the owner validates the planned coverage, cursors and provider inventory.
5. During downtime, retain PayMongo's original endpoint configuration and record the outage interval. Do not return a synthetic success for an unprocessed event. After the paused API is healthy, check whether delivery was disabled, inspect failed deliveries, retry supported events, and retrieve authoritative checkout status for all outstanding and uncertain invoices. Use normal idempotent settlement and reconcile delayed payment conflicts with cash receipts. Treat exhausted retries as a recovery task. Reopen new payment initiation and billing only when the owner confirms reconciliation.

[Render suspend service](https://api-docs.render.com/reference/suspend-service-1) · [Render retrieve service](https://api-docs.render.com/reference/retrieve-service) · [Render list instances](https://api-docs.render.com/reference/list-instances) · [PayMongo failed delivery handling](https://docs.paymongo.com/docs/retry-a-webhook-delivery)

### Compatibility bridge proposal

If preserving the existing Render endpoint requires resuming the former deployment, first review a separate bridge based on the exact currently deployed old commit. Limit it to a billing kill switch on startup, manual generation, cron and lease or invoice writes, plus an authenticated pause-status read. Block new checkout and cash preparation while permitting existing payment verification, signed webhooks, settlement reconciliation and already-prepared cash confirmations. Leave the old database schema, TLS, credentials and checkout references intact. Before any production use, verify the bridge against the old schema with disposable PostgreSQL, prove an authenticated pause, unchanged invoices across worker ticks, and successful mocked webhook replay and cash confirmation. Verify the serving revision and retirement of unbridged instances on the Render control plane. The bridge is a separate proposal. It was neither built as a separate release nor deployed by this audit.

If cutover fails, hold the compatible release in maintenance mode. Preserve new invoices, receipts, notifications, settlements, documents, and coverage metadata. Snapshot the post-cutover state before any recovery. Reconcile provider and ledger deltas and prefer a forward repair. Do not reactivate an old worker against modern cursors, drop the new metadata around committed payments, or restore an earlier database snapshot without a reviewed plan to recover subsequent financial events.

### Phase 15.11 validation results

Node.js 22 with disposable loopback PostgreSQL and synthetic fixtures reported **164 passed, zero failed, zero skipped**. That is two more tests than the Phase 15.9 baseline. Backend `npm test` reported 116, mobileapp `npm test` reported 41, `node --test test/admin-login.cjs test/payment-requests.cjs` reported 5, and desktopapp `npm test` reported 2. The backend count includes the disposable migration and browser payment subtests. Retries and earlier diagnostic runs are excluded.

The integration fixtures exercised the ownership checks through PostgreSQL and authenticated administrator HTTP. The quote fixtures changed the source stall from PHP 2,000 to PHP 2,500 and from monthly to daily, then confirmed current and future monthly invoices stayed at PHP 2,000. Daily quotes likewise retained the original amount and cadence. The preflight found a seeded overlap and the migration rolled back. After removing that synthetic conflict, adjacent monthly periods were preserved. Contract fixtures exercised invalid predecessor links, current-version enforcement, concurrent uploads, failed storage and database registration, and authorized historical downloads. Paused routes recorded successful existing payment verification, prepared cash confirmation, signed webhook replay, and reconciliation using mocks.

Web ESLint, the standard Vite production build, Electron renderer build, and Android Hermes export passed. Expo Doctor passed 21/21. Both audit modes reported zero vulnerabilities in each of the four application directories. The changed-path secret scan found four baseline placeholders and four synthetic fixture contexts. Vite retained the existing chunk-size warning. The final worktree contains 37 modified and 12 new files with no deletions or staged changes. The original repository and all lockfiles were preserved. No production controls or services were accessed.

## Phase 16.6 custom bills and one-invoice reconciliation

The shared web and Electron Create Custom Bill form uses the authorized custom-bill action. The existing generic invoice action still requires canonical protection on scheduled rentals. The revised second pending migration adds the private `rental_custom_bills` classification table. A successful custom create records the authenticated administrator or staff member in the same transaction as the unpaid invoice. The planner and worker exclude only classified rows from rental-period decisions. Bills and receipts still use the payments ledger. Reconciliation evidence is private and stays out of client responses.

Migration order stays `20261201_multi_stall_billing.sql`, then the revised `20261202_billing_transition_contract_versions.sql`. No third migration is required for the confirmed pre-migration production baseline. If the earlier second migration is present in an environment, stop and review a forward migration for that environment. Keep the existing stop, backup, verified TLS, and maintenance safeguards. Deploy the compatible backend before publishing the updated web client or distributing a renderer with the new endpoint.

### Owner-operated historical classification

Keep invoice identifiers, provider evidence, operator paths and approval references in the restricted operator kit. Recheck authoritative provider and ledger evidence before classifying any historical item. Preserve invoice fields and existing checkout references. Ambiguous invoices remain on hold.

During an approved maintenance window, verify the legacy worker stopped, apply the two migrations, and confirm the compatible backend is live with `BILLING_MAINTENANCE=true`. Use the private procedure over verified TLS and review its default rollback before approving a metadata write. Use the approved backend database configuration to run `node scripts/plan-billing-transition.js --preview` from `server`. Review any remaining cursor gap, canonical conflict, changed payment evidence or unexplained charge before applying a transition.

### Phase 16.6 verification and release gates

Node.js 22.23.5 returned 165 passing tests with zero failures or skips across the backend (117), mobile (41), browser (5), and Electron security (2) suites. The backend count includes Chrome and Electron cash and PDF workflows. Disposable PostgreSQL and mocked providers verified the custom-bill balance, transition hold, classification dry run and replay, independent scheduled invoice, authorization, checkout reuse, online settlement, OTC, and walk-in receipts. ESLint, standard Vite and Electron renderer builds, Android Hermes export, and all 21 Expo Doctor checks passed. The builds used fixture settings. Vite still reports its bundle-size warning.

The current full and production-only npm audit totals are server 0/0, webapp 3/2, mobileapp 3/3, and desktopapp 2/0. Review the reported advisories for the relevant release before distribution. The protected production restore rehearsal and coordinated billing cutover remain unresolved. The owner deferred encryption setup. The Phase 16.6 verification did not access production or execute the historical classification there.

## Phase 16.7 dependency remediation and release gates

The release changes only the web, mobile, and desktop lockfiles and this runbook. The existing dependency declarations, Node.js 22, React, Vite, Expo SDK 57, React Native, Electron and Electron Builder stay on their existing versions or ranges.

| Finding | Affected installed version and range | Patch selected | MR99 exposure |
| --- | --- | --- | --- |
| [cross-spawn · GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), critical | 7.0.6 in all three client trees, affected 7.x range `>=7.0.0 <7.1.0` | 7.1.0 | Transitive through ESLint, Expo/RN development tools, and Electron Builder utilities. Windows command execution in tooling is the relevant boundary. MR99 does not pass tenant input into these command paths. |
| [React Router SSR · GHSA-2rq8-3rm6-2w8f](https://github.com/advisories/GHSA-2rq8-3rm6-2w8f) and [deserialization · GHSA-qhgm-jj2j-75wj](https://github.com/advisories/GHSA-qhgm-jj2j-75wj), high | 7.18.4, affected 7.x range `>=7.0.0 <7.18.5`. npm counts direct `react-router-dom` separately from its transitive `react-router`. | Both 7.18.5 | MR99's static web and Electron renderer use declarative BrowserRouter routes. The implicated framework SSR and decoder paths are outside that architecture. The in-range update still removes the dependency findings. |
| [Terser · GHSA-6jpm-p5cq-9q44](https://github.com/advisories/GHSA-6jpm-p5cq-9q44), moderate | 5.51.2, affected 5.x range `>=5.0.0 <5.51.3` | 5.51.3 | Transitive Metro minifier. Source-content leakage concerns generated source maps. MR99's fixture Hermes export produces no distributed source map. |
| [ws · GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr), high | 7.5.13, affected 7.x range `>=7.0.0 <7.5.14` | 7.5.14 | Transitive through Metro, React Native and development tooling. Node WebSocket peers are the relevant surface. The tenant Android client uses native WebSockets. Expo's independent ws 8.23.0 was already patched. |
| Node tar archive-processing advisories, mostly high | 7.5.23 under `app-builder-lib` and `node-gyp` | 7.5.24 for the compatible security backport. The complete reported set requires at least 8.0.2. | Installer-building and native dependency/header tooling. This npm finding has no production-only desktop dependency path. A packaging host still processes archives, so this remains a Windows installer release gate. |

The tar backport resolves [GHSA-ph3c-p786-j4rp](https://github.com/advisories/GHSA-ph3c-p786-j4rp) for `>=7.0.0 <7.5.24`. The remaining advisory details are in [the tar advisory inventory](#remaining-desktop-tar-advisories). Electron Builder 26.18.0 and its node-gyp path select tar 7. The node-gyp header path passes the return from `tar.extract()` to Node's stream pipeline. Tar 8 changes this contract and removes legacy options. Keep the supported tar 7 backport pending a compatible upstream Electron Builder and node-gyp update. Limit any interim fixture verification to trusted archives on a disposable build host without production credentials or signing keys. Require packaging and signing validation on the eventual patched toolchain before distributing a new Windows installer. [Node tar 7.5.24](https://github.com/isaacs/node-tar/releases/tag/v7.5.24) · [Node tar 8 API changes](https://github.com/isaacs/node-tar/releases/tag/v8.0.0) · [Node tar 8.0.2](https://github.com/isaacs/node-tar/releases/tag/v8.0.2)

### Remaining desktop tar advisories

The public registry also lists Electron Builder 26.18.1. Its matching `app-builder-lib` still declares `tar ^7.5.7`, so the patch does not remove the remaining findings.

The table shows the vulnerable ranges reported for the resolved desktop dependency, with the first patched 8.x version for each group. All listed entries are high severity except GHSA-p96f-8xj2-g85p, which is moderate.

| Vulnerable range | Patched | GitHub advisory IDs |
| --- | --- | --- |
| `<8.0.0` | 8.0.0 | GHSA-mhqm-9wj8-w7r4, GHSA-hqgx-p3r3-2cfg, GHSA-gvrf-jx37-rjv5, GHSA-wpwg-r92p-fjjh, GHSA-qv2w-fc3h-pm27, GHSA-mpg7-vg3p-wc3m, GHSA-ffhw-4r4q-5cwv, GHSA-xm6h-2993-3ch9, GHSA-9hmx-4f52-v64x |
| `>=7.5.22 <8.0.0` | 8.0.0 | GHSA-25mm-r35j-6hgm, GHSA-6wwr-g865-f46r, GHSA-98v3-7xjr-fg83, GHSA-72fp-85cc-g945 |
| `>=7.5.5 <8.0.0` | 8.0.0 | GHSA-jmj2-9c5q-vw73, GHSA-4pf9-5fpx-xmr6, GHSA-3wwj-8j6r-q339 |
| `>=7.5.0 <8.0.0` | 8.0.0 | GHSA-rgjp-p5j7-w36x |
| `>=7.0.0 <8.0.0` | 8.0.0 | GHSA-p96f-8xj2-g85p |
| `<8.0.2` | 8.0.2 | [GHSA-7c32-79xj-j3jp](https://github.com/advisories/GHSA-7c32-79xj-j3jp) |

### Fingerprints and owner actions

Run `Get-FileHash -Algorithm SHA256` on the exact reviewed files before the owner-operated cutover. Apply the two migrations in this order. The reconciliation procedure remains separately authorized after both migrations and while billing is paused.

| Order | Path relative to server | SHA-256 |
| --- | --- | --- |
| 1 | `migrations/20261201_multi_stall_billing.sql` | `D8B38D59F4EEFCD78C59E58CD4726C1FAF87767E57D00331EE0213C50D0259FA` |
| 2 | `migrations/20261202_billing_transition_contract_versions.sql` | `D470793CCC3F307D0A850BA654E8E1C61FA134CF866675B43C5B8B80AF2191B0` |

Verify payment credential status through the private release checklist. Complete any required credential remediation before cutover. Retain checkout references and reconcile outstanding payments after credential remediation. Complete the protected production restore rehearsal, fresh live provider status review, old-worker shutdown, approved historical classification, and coordinated cutover before approving production. Encryption setup remains deferred by the owner.

### Phase 16.7 acceptance evidence

Four clean frozen installs on Node.js 22.23.5 passed in the isolated copy with npm lifecycle scripts disabled. The Electron browser tests used the existing Electron 45.5.0 executable and the freshly compiled renderer. The full and production npm audit totals moved from 0/0 to 0/0 for server, 3/2 to 0/0 for web, 3/3 to 0/0 for mobile, and 2/0 to 1/0 for desktop. One desktop build dependency accounts for 19 advisories, including 18 high and one moderate.

The final suites passed 165 tests with zero failures or skips. This total includes 117 backend tests, 41 mobile tests, five web and Electron browser tests, and two Electron security tests. The backend suite includes disposable PostgreSQL billing, contract and payment fixtures, plus Chrome and Electron cash and receipt tests. An additional benign archive round-trip passed against tar 7.5.24. Web ESLint reported zero issues. Standard Vite, Electron renderer and Android Hermes builds passed with fixture configuration. Expo Doctor passed 21/21. Vite retained its existing chunk-size warning. No production endpoint or installer was exercised.

Gitleaks and targeted redacted checks found only fixtures and placeholders in the reviewed candidate. The targeted scan also covered local logs and generated renderer, web, and Android outputs. Older ignored executable artifacts were checked for readable credential signatures. Their compressed payloads were outside that check and they are outside the release candidate. Credential status remains subject to the private release checklist.
