# MR99 manual testing checklist

Use isolated or approved disposable test records. Mark each `CTRL-*`, `NAV-*`, `END-*`, `GAP-*` and `CROSS-*` case in the CSV by its ID and attach sanitized evidence. Record expected outcome, actual outcome, build/version, actor role and timing. Capture screenshots with fixture data only.

## Environment and accounts

- [ ] Prepare a disposable Windows 10 or 11 x64 test profile, an Android phone or emulator, an isolated database or fixture environment, a test administrator, tenant and inactive account, a provider-safe email inbox, and an approved PayMongo test setup.
- [ ] Record the Render revision, matching migration state, expected EAS preview settings, Supabase email template type, callback allowlists and isolated payment mode. Keep real credentials outside evidence.
- [ ] Apply the registration completion fix only after approval. Verify the expected database catalog before provider OTP testing. Build the current Android preview only with authorization.

## Web and backend

- [ ] Verify valid and invalid admin credentials, required fields, visibility controls, tenant denial, Google consent/linking, protected routes, session restoration, token expiry, sign out and password change.
- [ ] Compare dashboard counts, financial totals and dates against fixture records; exercise refresh, loading, empty and error states and each chart.
- [ ] Exercise stall and tenant CRUD with fixtures, details, QR generation/print, search, classification, pagination, occupancy, lease and duplicate constraints, and safe fixture-only deletion.
- [ ] Run application submit, review/approve, reject and cancel; verify stall state, tenant creation and recipient notifications. Repeat after late or duplicate action.
- [ ] Verify maintenance photo permissions/limits and status updates, history, notifications, announcements including target audience, unread/reset, support conversation privacy and live-agent updates.
- [ ] Verify cash and simulated PayMongo amounts, overdue/late fees, daily/monthly generation, receipts, duplicate attempts, report date filters, exports or printing, and empty data.
- [ ] Run applicable `END-*` cases for valid payloads, missing fields, missing resource, ordinary unauthorized and wrong-role requests, expired sessions, duplicate/retry and controlled backend outages. Use rollback fixtures for writes.
- [ ] At 320, 375, 768 and 1440 px check the drawer, overflow, keyboard order, focus styles, accessible names, meaningful error copy, images, account controls and modal dismissal.

## Android installed client

- [ ] Install the latest authorized APK and note its version and hash. Check MR99 logo, safe area, keyboard and scroll in small and large screen settings.
- [ ] Register with a fresh approved test inbox. Verify six digits, in-app validation, wrong and expired OTP, resend cooldown and app background/foreground behavior. Verify sign-in before and after completion.
- [ ] Test Google linked, first-time, phone-only linking and canceled consent. Test invalid session, restart, logout, and name/email/mobile validation.
- [ ] Run recovery end to end. Verify invalid email, generic unknown-account response, incorrect/expired code, repeated attempts, resend, mismatch, new password, previous password rejection and revocation of another test session.
- [ ] Browse/apply to stalls, inspect application states and notifications; submit maintenance with a test image and verify admin update. Check announcements, reminders, read status, sound, badge counts and navigation.
- [ ] Use only test-mode QR Ph. Test successful, pending, canceled and failed checkout. Complete Return to Merchant with the app foregrounded, backgrounded and cold; verify receipt identity, paid invoice/history and total changes from confirmed server data. Confirm repeated callback handling.

## Installed Windows client and cross-platform workflows

- [ ] In a disposable profile or VM, verify unsigned installer behavior, installation wizard, icon, desktop and Start Menu shortcuts, launch, resizing, minimize/restore/maximize, upgrade, restart, native PDF/print and uninstall. Respect Windows execution protections.
- [ ] Use an authorized desktop administrator and confirm Google system-browser loopback, roles and sessions. Verify authenticated data, download opening, connectivity recovery and standard navigation without Vite or a local backend.
- [ ] Complete `CROSS-A` through `CROSS-I` using actual clients, checking stored state and how clients refresh or update. Compare invoice totals and ownership independently.
- [ ] Measure isolated slow-network, concurrency, memory and resource scenarios. Report sample sizes, environment and percentiles; do not load-test production.
