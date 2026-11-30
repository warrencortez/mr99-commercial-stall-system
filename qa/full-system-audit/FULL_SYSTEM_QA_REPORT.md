# MR99 full-system QA report

**Audit date** November 25, 2026, Asia/Manila. **Decision** NOT READY FOR DEPLOYMENT.

The configured database lacks a field needed by the current tenant registration service, and the available Android APK predates the password-recovery screen. The web app, local test suites, and the packaged Windows login passed the checks described below. Live OTP delivery, a real PayMongo test settlement, and installed Android behavior remain unverified. For a capstone, the verified browser fixture and packaged Windows login can support a scoped demonstration alongside an explicit explanation of the incomplete flows.

## Scope and evidence

Generated reports, screenshots, and test matrices stay local. The QA scripts can regenerate them when needed.

- [System inventory](SYSTEM_INVENTORY.md) covers static routes, screens, controls, database tables and constraints, packages, integration and environment names. Each independently identified scenario has an ID in `TEST_CASES.csv` (local). Actual outcomes and evidence are in `TEST_RESULTS.csv` (local). The [summary](SUMMARY.md) reports platform and module totals without assigning one case to multiple platforms.
- Web testing rendered the production-compiled frontend in Chrome using an isolated Express fixture. It exercised valid and invalid sign-in scenarios, role restrictions, logout and reload, admin pages, logo and favicon, and responsive drawer checks. State-changing fixture API requests were confined to disposable memory data. Route rendering does not validate every control or every data value. Browser evidence (local `evidence/browser.json`)
- Server and mobile suites ran in separate processes. Opt-in PostgreSQL tests used temporary tables and rolled back. Public Render and Netlify checks used bounded GET requests; the configured database was queried in a read-only transaction. No provider charges, live email sends, production record changes, or background jobs were triggered. Automated evidence (local `evidence/automated.json`) · Public and read-only database checks (local `evidence/public-observations.json`)
- The Android profile generated an exported singleTask `leasehub` activity and an APK preview profile. The current-source Hermes export built successfully. The saved APK has a readable manifest, dex and bundle, but lacks the recovery screen marker present in the new export. Android hardware and emulator testing were unavailable. Expo configuration (local `evidence/expo-config.json`) · Artifact evidence (local `evidence/artifacts.json`)
- The existing NSIS installer contains the exact investigated x64 application archive, and the packaged sources and renderer match their workspace copies. Headless automation started the unpacked packaged executable, loaded its branded login, and confirmed a protected API request returned 401. This does not exercise the installer, shortcuts, removal, or administrator workflows inside an installed client. Desktop launch (local `evidence/desktop-launch.json`) · Packaged login screenshot (local `evidence/desktop-packaged-login.png`)

## Module outcomes

| Area | Verified evidence | Remaining coverage |
|---|---|---|
| Authentication and onboarding | Browser fixture login/rejection, password and Google linkage assertions, temporary PostgreSQL registration and recovery transactions, expiry and replay assertions | Live Gmail OTP, deployed registration completion, real OAuth and signed APK |
| Dashboard and stalls | All primary admin views render; fixture counts agree with the stall list; lease approval updates stall occupancy | Remaining control states, production tenant totals, complete invalid and duplicate matrix |
| Tenant and applications | Owner isolation, approval/cancellation, assignment and rollback assertions; browser list routes | Actual three-client approval and refresh, details and exhaustive CRUD |
| Billing and payments | Daily/monthly schedules, exact cash amount, duplicate prevention, mocked provider verification and settlement, signed webhook checks, mobile receipt-selection assertions | Real QR Ph test checkout, Android automatic return and refreshed totals, production financial reconciliation |
| Maintenance and announcements | Fixture ticket submission and admin read passed. Demo-mode status completion failed readback; temporary PostgreSQL model update passed. An announcement appeared for a tenant API reader. | Device notifications, attachments and each management control |
| Messaging and assistant | Existing support and assistant suites cover private conversations, agent claims and database-backed response scopes; admin inbox renders | Live delivery and true multi-client agent/mobile flow |
| Reports, accounts and navigation | Browser pages and desktop login load, normal and guarded navigation evidence | Physical printing, real exported totals, installed desktop account and reporting tests |

## ISO/IEC 25010:2023 product-quality evaluation

This is an evidence mapping to the published nine-characteristic model. It does not constitute formal certification. [ISO/IEC 25010:2023](https://www.iso.org/standard/78176.html)

| Characteristic | Evidence | Assessment |
|---|---|---|
| Functional suitability | Automated auth, billing and support; browser and fixture checks | Partial; registration migration and device/payment verification gate release |
| Performance efficiency | Timed public GETs, browser scenarios and packaged login | Baseline samples only; no load or memory budget validated |
| Compatibility | Web build and responsive Chrome, Android Hermes export, x64 package launch | Partial; installed Windows and Android matrices not run |
| Interaction capability | Browser login, drawer and fixture navigation; OTP UI unit assertions | Partial; keyboard, screen reader, large text and real-device accessibility pending |
| Reliability | Rollback, retry, timeout/error and idempotence assertions | Partial; live worker schedules and prolonged outage recovery pending |
| Security | Auth gates, role isolation, JWT versions, OTP replay, webhook assertions, selected secret checks | Defensive evidence is positive in the verified scope; no broader security signoff |
| Maintainability | Four reusable test commands and reproducible QA scripts; failing web lint | Improvement needed before treating lint as a release gate |
| Flexibility | Shared web source compiles independently into the desktop renderer and web output | Packaging works on this host; installation and upgrade checks pending |
| Safety | Mocked and fixture financial checks and unchanged production data during audit | Financial operations require isolated real-provider verification before rollout |

## Report index

[Summary and counts](SUMMARY.md) · [Defects](BUG_REPORT.md) · [Security](SECURITY_AUDIT.md) · [Performance](PERFORMANCE_REPORT.md) · [Cross-platform integration](CROSS_PLATFORM_INTEGRATION_REPORT.md) · [Deployment readiness](DEPLOYMENT_READINESS_REPORT.md) · [Manual test checklist](MANUAL_TESTING_CHECKLIST.md) · Evidence folder (local `evidence/`)
