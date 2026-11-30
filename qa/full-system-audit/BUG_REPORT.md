# MR99 defect and blocker register

## MR99-QA-001 · High · P0 · Tenant registration schema is behind source

- **Affected** Configured Supabase database, registration completion endpoint and callbacks that rely on the completion field.
- **Reproduce** Inspect the `public.registration_verifications` column catalog in a read-only database session. Compare it with the additive migration and the completion update in the current service.
- **Expected** `verified_at` exists before running the registration code that writes it.
- **Observed** The table exists, but that column is absent; `users.auth_version` and `password_recoveries` are present. No real registration was attempted against production. A release of the current service against this schema can fail at completion even after the provider has accepted the OTP.
- **Cause** The configured database does not reflect the registration completion migration. The live backend revision was not established.
- **Repair** Obtain deployment approval, apply `server/migrations/20261125_registration_completion.sql`, verify the column, and run a fresh dedicated registration through Supabase and Render. Release blocker for tenant onboarding.
- **Evidence** Column metadata (local `evidence/public-observations.json`), [migration](../../server/migrations/20261125_registration_completion.sql), [registration service](../../server/src/services/registrationVerification.js).

## MR99-QA-002 · High · P1 · Available APK predates the current tenant app

- **Affected** The workspace Android preview APK used for demonstrations.
- **Reproduce** Inspect the existing APK’s `assets/index.android.bundle` and compare it to the current-source Hermes export using the `Reset Your Password` UI marker.
- **Expected** The distributed preview contains the current recovery screen.
- **Observed** The APK contains its Android manifest, dex, and bundle. The recovery marker is absent from that bundle and present in the current export. The audited APK also has no installed-device verification.
- **Cause** The saved APK was produced before the recovery work. Current-source JavaScript compilation passed.
- **Repair** Following approval, build a new preview APK with the current EAS configuration. Install it on a test phone and execute the OTP, QR Ph, callback and receipt cases. Blocks demonstrations relying on this artifact for current recovery.
- **Evidence** APK and package inspection (local `evidence/artifacts.json`), current export (local `evidence/build-validation.txt`).

## MR99-QA-003 · Medium · P2 · Repository web lint is failing

- **Affected** Static CI/maintainability gate for the administrator web app.
- **Reproduce** From `webapp`, run `npm.cmd run lint`.
- **Expected** Zero lint errors and exit 0.
- **Observed** Exit 1 with 194 errors and 26 warnings. The production build and scoped Chrome tests completed.
- **Cause** Existing repository lint findings span multiple files, including unused declarations and React Hook rules.
- **Repair** Triage existing ESLint findings and fix them in reviewable batches after approval. Repeat the browser suite after each functional refactor. This blocks a clean lint gate, with no demonstrated login or build failure in this run.
- **Evidence** Sanitized ESLint results (local `evidence/web-lint.json`).

## MR99-QA-004 · High in demo mode · P1 · Maintenance completion acknowledges a write that does not persist

- **Affected** Express maintenance workflow in `DEMO_MODE`. This blocks a memory-backed maintenance demonstration.
- **Reproduce** In an isolated fixture, approve a tenant’s application, submit a maintenance ticket as that tenant, and mark it completed as an administrator. Read the ticket immediately as the tenant.
- **Expected** The update acknowledgement and subsequent tenant read both report `completed`.
- **Observed** The administrator received HTTP 200 and the tenant still read `pending`. The failure remains in the final fixture result. This is not a production finding.
- **Cause** The in-memory adapter implements maintenance insert and read, but lacks handling for the model’s status update SQL. The API acknowledges success without confirming that the update returned a row.
- **Repair** After approval, implement the fixture adapter’s update behavior and return an error when the model reports no updated row. Retest the HTTP flow and notification behavior against both storage implementations.
- **Evidence** Browser fixture (local `evidence/browser.json`), [database adapter](../../server/src/config/database.js), [maintenance controller](../../server/src/controllers/maintenanceController.js), temporary PostgreSQL comparison (local `evidence/maintenance-postgres.json`).

## Verification blockers

- **MR99-QA-B01** No Android device or emulator available for installed APK, keyboard, callback, QR Ph or receipt validation.
- **MR99-QA-B02** Live Google, OTP and PayMongo test delivery require separate authorized test accounts and provider configurations. No actual user was contacted.
- **MR99-QA-B03** The unpacked packaged Windows executable launched, but the installer wizard, shortcuts, removal, and physical printing require a disposable Windows profile or VM.

The first expanded browser run lacked a required tenant phone, so application and dependent maintenance setup failed. The first run is retained separately. The corrected fixture passed approval and still reproduced the maintenance readback failure. Initial fixture evidence (local `evidence/browser-incomplete-fixture.json`)

No application logic or production configuration was changed during this audit.
