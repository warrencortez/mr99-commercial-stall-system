# MR99 cross-platform integration report

The same local API contracts are used by the web app, Electron proxy and Android code. Fixture checks below show shared records as seen by different API roles; they do not establish data propagation among three installed clients.

| ID | Workflow | Executed evidence | End-to-end status |
|---|---|---|---|
| CROSS-A | Tenant registration and administrator visibility | Temporary PostgreSQL signup, verification, challenge completion and replay fixture; configured database missing completion field | BLOCKED |
| CROSS-B | Tenant application, Web review, Desktop refresh | Tenant API submission, administrator approval, stall occupancy and tenant lease assertions on one fixture | BLOCKED |
| CROSS-C | Assigned stall, billing, shared invoice | Daily/monthly billing, lease boundaries, duplicate checks and fixture billing reads | BLOCKED |
| CROSS-D | Payment settlement, shared payment, Android receipt | Mock provider verifies exact records independently; mobile test opens correct receipt after deep link | BLOCKED |
| CROSS-E | Tenant maintenance, admin update, tenant refresh | Submission and admin read passed; the demo status update returned 200 but tenant readback stayed pending. The PostgreSQL model comparison passed. | BLOCKED |
| CROSS-F | Web announcement to Android and Desktop | In-memory administrator API published and tenant API retrieved the same item | BLOCKED |
| CROSS-G | Tenant message to live admin and back | Support claims, privacy and messaging regression tests; browser inbox renders | BLOCKED |
| CROSS-H | Password recovery, fresh login and session revocation | PostgreSQL fixture verified single-use reset, password hash update and separate session-version assertions | BLOCKED |
| CROSS-I | Web and Desktop observe shared edits | Web fixture navigation plus real packaged desktop login via the same API architecture; no installed multi-client fixture write/read sequence | BLOCKED |

`QA-API-ANNOUNCE`, `QA-CROSS-LEASE`, and `QA-CROSS-MAINT` report their isolated cross-role API outcomes separately. The `CROSS-*` cases require the actual client chain. A readback may require refresh; this audit did not establish universal real-time synchronization.

Browser and fixture evidence (local `evidence/browser.json`) · Automated regressions (local `evidence/automated.json`) · [Manual test plan](MANUAL_TESTING_CHECKLIST.md)
