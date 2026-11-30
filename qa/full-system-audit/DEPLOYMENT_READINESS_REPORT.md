# MR99 deployment readiness

**NOT READY FOR DEPLOYMENT.** The current registration source requires an unapplied schema change in the configured database. The available Android artifact does not represent the current recovery-enabled app. Live OTP, Google and PayMongo test-provider paths and installed client workflows remain unverified. The memory-backed maintenance update also fails the demo fixture readback.

## Release gates

| Gate | Status | Evidence and next action |
|---|---|---|
| Web production artifact and routing | Passed scoped checks | Vite built the frontend and Chrome exercised routed screens. Public Netlify `/login` returned 200. ESLint still exits 1. |
| Backend reachability | Passed scoped checks | Public Render health returned 200 and unauthenticated `/auth/me` returned 401. This does not establish the deployed commit or every route. |
| Database migration alignment | Failed | Add the missing `registration_verifications.verified_at` through approved migration rollout before releasing current source. Validate registration with a disposable address. |
| Android release artifact | Failed | Current Hermes export works; saved APK lacks the recovery marker. Approve a new APK build after environment and backend review. |
| Desktop archive and process startup | Passed scoped checks | NSIS embeds the same x64 ASAR as the unpacked package. The packaged executable loaded the login with an isolated profile. Install, uninstall, updates and production admin login remain blocked. |
| Provider and callback release tests | Blocked | Supply a dedicated Google test account, test SMTP inbox, approved isolated PayMongo test setup, and an Android device. |
| Memory-backed demo maintenance | Failed | Status write returns success but readback stays pending. Use a verified PostgreSQL fixture for a maintenance demo, or approve a fix and retest demo mode. |

Local Android and desktop API settings target Render, and the Android and local backend Supabase settings match. The local web project has no `.env`; authenticated browser checks used fixture build settings. Netlify's account-level settings were unavailable for inspection. Configuration alignment (local `evidence/runtime-alignment.json`)

## Prioritized sequence

1. Approve and apply the additive registration completion migration. Identify the live Render revision and confirm its expected schema before running a sacrificial OTP signup.
2. Approve an Android preview APK rebuild from current source. Verify production API/EAS public settings in that build, then validate recovery, Google, QR Ph return and receipts on a test device.
3. Confirm the desktop installer lifecycle on Windows 10/11 and test its provider allowlist. Use authorized demo accounts and existing test installations. Signed distribution is a separate release decision.
4. Repair or avoid the broken demo-mode maintenance write, then exercise a full tenant-to-admin-and-back fixture with notifications.
5. Triage existing web lint findings and extend endpoint, control, accessibility, financial calculation and load coverage as outlined in the manual checklist.

**Capstone option** Demonstrate the browser in its fixture environment, fixture billing and approval evidence, and packaged Windows login. Avoid presenting untested live OTP, mobile return or installer lifecycle as verified.

[Defect register](BUG_REPORT.md) · [Manual checklist](MANUAL_TESTING_CHECKLIST.md) · Artifact evidence (local `evidence/artifacts.json`) · Build log summary (local `evidence/build-validation.txt`)
