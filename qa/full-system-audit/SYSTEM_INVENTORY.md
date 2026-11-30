# MR99 system functionality inventory

The inventory catalogs 96 static Express declarations, 34 JSX route/screen declarations, 332 web control locations and 114 mobile control locations. Counts are declaration sites. Dynamic controls may render repeatedly, conditionally, or only on inactive pages. Test results track evidence separately.

## Platform and integration map

- Administrator web uses React, Vite, BrowserRouter, Netlify routing, Express APIs, and optional Supabase/Google sign-in.
- Tenant Android uses Expo, native-stack and tab navigation, `leasehub`, EAS preview APK configuration, Express APIs, optional Google PKCE, email OTP, and browser-based QR Ph.
- Administrator Windows packages the shared web renderer in Electron, forwards API calls to Render and uses a local loopback callback for optional Google PKCE.
- Express integrates PostgreSQL via Supabase, Supabase Auth/SMTP, PayMongo, private support storage, uploads, JWT and bcrypt. Active portal roles are administrator and tenant. Some legacy route declarations still name staff.
- Billing supports manual and scheduled daily/monthly billing, office cash records and PayMongo checkout and settlement. Scheduler entry points include recurring billing, reconciliation, and authenticated maintenance.
- Deployment files inspected include project scripts, Netlify/Vercel adapters and configuration, Expo `app.json`/`eas.json`, Electron `package.json` and NSIS. Hosted checks used the Render and Netlify URLs in desktop settings.

Modules • Authentication · Dashboard · Stalls · Tenants · Applications · Billing / PayMongo / Receipts · Maintenance · Announcements · Notifications · Reports · Accounts · Messaging / Support · System Assistant · Packaging / Deployment · Database / Jobs

## Routes and screens

| Platform | Declaration | Source |
|---|---|---|
| Web Application | `/login` | `webapp/src/App.jsx:54` |
| Web Application | `*` | `webapp/src/App.jsx:55` |
| Web Application | `/account` | `webapp/src/App.jsx:69` |
| Web Application | `/dashboard` | `webapp/src/App.jsx:70` |
| Web Application | `/stalls` | `webapp/src/App.jsx:71` |
| Web Application | `/stalls/new` | `webapp/src/App.jsx:72` |
| Web Application | `/stalls/edit/:id` | `webapp/src/App.jsx:73` |
| Web Application | `/tenants` | `webapp/src/App.jsx:74` |
| Web Application | `/tenants/new` | `webapp/src/App.jsx:75` |
| Web Application | `/tenants/edit/:id` | `webapp/src/App.jsx:76` |
| Web Application | `/tenants/:id` | `webapp/src/App.jsx:77` |
| Web Application | `/applications` | `webapp/src/App.jsx:78` |
| Web Application | `/applications/review/:id` | `webapp/src/App.jsx:79` |
| Web Application | `/payments` | `webapp/src/App.jsx:80` |
| Web Application | `/payments/stats` | `webapp/src/App.jsx:81` |
| Web Application | `/maintenance` | `webapp/src/App.jsx:82` |
| Web Application | `/announcements` | `webapp/src/App.jsx:83` |
| Web Application | `/reports` | `webapp/src/App.jsx:84` |
| Web Application | `/users` | `webapp/src/App.jsx:85` |
| Web Application | `/conversations` | `webapp/src/App.jsx:86` |
| Web Application | `/` | `webapp/src/App.jsx:89` |
| Web Application | `*` | `webapp/src/App.jsx:90` |
| Mobile Application | `Login` | `mobileapp/src/navigation/AppNavigator.js:32` |
| Mobile Application | `Register` | `mobileapp/src/navigation/AppNavigator.js:33` |
| Mobile Application | `VerifyEmail` | `mobileapp/src/navigation/AppNavigator.js:34` |
| Mobile Application | `PasswordRecovery` | `mobileapp/src/navigation/AppNavigator.js:35` |
| Mobile Application | `GoogleProfile` | `mobileapp/src/navigation/AppNavigator.js:36` |
| Mobile Application | `Main` | `mobileapp/src/navigation/AppNavigator.js:40` |
| Mobile Application | `Notifications` | `mobileapp/src/navigation/AppNavigator.js:41` |
| Mobile Application | `Home` | `mobileapp/src/navigation/BottomTabNavigator.js:60` |
| Mobile Application | `Stalls` | `mobileapp/src/navigation/BottomTabNavigator.js:61` |
| Mobile Application | `Fix Hub` | `mobileapp/src/navigation/BottomTabNavigator.js:62` |
| Mobile Application | `Billing` | `mobileapp/src/navigation/BottomTabNavigator.js:63` |
| Mobile Application | `Profile` | `mobileapp/src/navigation/BottomTabNavigator.js:64` |

## HTTP endpoints

| Method | Path | Source |
|---|---|---|
| GET | `/api/v1/health` | `server/src/routes/index.js:34` |
| GET | `/api/v1` | `server/src/routes/index.js:46` |
| GET | `/api/v1/announcements` | `server/src/routes/v1/announcementRoutes.js:10` |
| GET | `/api/v1/announcements/:id` | `server/src/routes/v1/announcementRoutes.js:11` |
| POST | `/api/v1/announcements` | `server/src/routes/v1/announcementRoutes.js:14` |
| PUT | `/api/v1/announcements/:id` | `server/src/routes/v1/announcementRoutes.js:15` |
| DELETE | `/api/v1/announcements/:id` | `server/src/routes/v1/announcementRoutes.js:16` |
| GET | `/api/v1/applications/stats` | `server/src/routes/v1/applicationRoutes.js:18` |
| GET | `/api/v1/applications` | `server/src/routes/v1/applicationRoutes.js:21` |
| GET | `/api/v1/applications/:id` | `server/src/routes/v1/applicationRoutes.js:24` |
| POST | `/api/v1/applications` | `server/src/routes/v1/applicationRoutes.js:27` |
| PATCH | `/api/v1/applications/:id/review` | `server/src/routes/v1/applicationRoutes.js:30` |
| PATCH | `/api/v1/applications/:id/cancel` | `server/src/routes/v1/applicationRoutes.js:32` |
| DELETE | `/api/v1/applications/:id` | `server/src/routes/v1/applicationRoutes.js:35` |
| POST | `/api/v1/assistant` | `server/src/routes/v1/assistantRoutes.js:6` |
| POST | `/api/v1/auth/register` | `server/src/routes/v1/authRoutes.js:20` |
| POST | `/api/v1/auth/register/verify` | `server/src/routes/v1/authRoutes.js:21` |
| POST | `/api/v1/auth/register/resend` | `server/src/routes/v1/authRoutes.js:22` |
| POST | `/api/v1/auth/forgot-password` | `server/src/routes/v1/authRoutes.js:23` |
| POST | `/api/v1/auth/forgot-password/resend` | `server/src/routes/v1/authRoutes.js:24` |
| POST | `/api/v1/auth/forgot-password/verify` | `server/src/routes/v1/authRoutes.js:25` |
| POST | `/api/v1/auth/reset-password` | `server/src/routes/v1/authRoutes.js:26` |
| POST | `/api/v1/auth/login` | `server/src/routes/v1/authRoutes.js:29` |
| POST | `/api/v1/auth/google` | `server/src/routes/v1/authRoutes.js:30` |
| GET | `/api/v1/auth/me` | `server/src/routes/v1/authRoutes.js:37` |
| POST | `/api/v1/auth/logout` | `server/src/routes/v1/authRoutes.js:40` |
| PUT | `/api/v1/auth/profile` | `server/src/routes/v1/authRoutes.js:43` |
| PUT | `/api/v1/auth/change-password` | `server/src/routes/v1/authRoutes.js:46` |
| GET | `/api/v1/maintenance/stats` | `server/src/routes/v1/maintenanceRoutes.js:11` |
| GET | `/api/v1/maintenance` | `server/src/routes/v1/maintenanceRoutes.js:14` |
| GET | `/api/v1/maintenance/:id` | `server/src/routes/v1/maintenanceRoutes.js:15` |
| POST | `/api/v1/maintenance` | `server/src/routes/v1/maintenanceRoutes.js:18` |
| PATCH | `/api/v1/maintenance/:id/status` | `server/src/routes/v1/maintenanceRoutes.js:21` |
| DELETE | `/api/v1/maintenance/:id` | `server/src/routes/v1/maintenanceRoutes.js:24` |
| GET | `/api/v1/messages/conversations` | `server/src/routes/v1/messageRoutes.js:8` |
| GET | `/api/v1/messages/thread/:contactId` | `server/src/routes/v1/messageRoutes.js:9` |
| POST | `/api/v1/messages` | `server/src/routes/v1/messageRoutes.js:10` |
| GET | `/api/v1/notifications` | `server/src/routes/v1/notificationRoutes.js:8` |
| PATCH | `/api/v1/notifications/:id/read` | `server/src/routes/v1/notificationRoutes.js:9` |
| POST | `/api/v1/notifications/mark-all-read` | `server/src/routes/v1/notificationRoutes.js:10` |
| GET | `/api/v1/payments/online-status` | `server/src/routes/v1/paymentRoutes.js:44` |
| GET | `/api/v1/payments/analytics` | `server/src/routes/v1/paymentRoutes.js:51` |
| GET | `/api/v1/payments/stalls-overview` | `server/src/routes/v1/paymentRoutes.js:54` |
| GET | `/api/v1/payments/stats` | `server/src/routes/v1/paymentRoutes.js:57` |
| GET | `/api/v1/payments/overdue` | `server/src/routes/v1/paymentRoutes.js:60` |
| GET | `/api/v1/payments/report` | `server/src/routes/v1/paymentRoutes.js:63` |
| GET | `/api/v1/payments/billing-status` | `server/src/routes/v1/paymentRoutes.js:66` |
| POST | `/api/v1/payments/generate-bills` | `server/src/routes/v1/paymentRoutes.js:74` |
| POST | `/api/v1/payments/apply-late-fees` | `server/src/routes/v1/paymentRoutes.js:77` |
| GET | `/api/v1/payments` | `server/src/routes/v1/paymentRoutes.js:80` |
| POST | `/api/v1/payments/:id/paymongo-checkout` | `server/src/routes/v1/paymentRoutes.js:83` |
| POST | `/api/v1/payments/:id/verify-paymongo` | `server/src/routes/v1/paymentRoutes.js:86` |
| GET | `/api/v1/payments/tenant/:tenantId` | `server/src/routes/v1/paymentRoutes.js:89` |
| GET | `/api/v1/payments/tenant/:tenantId/summary` | `server/src/routes/v1/paymentRoutes.js:103` |
| GET | `/api/v1/payments/tenant/:tenantId/monthly-summary` | `server/src/routes/v1/paymentRoutes.js:119` |
| GET | `/api/v1/payments/:id` | `server/src/routes/v1/paymentRoutes.js:177` |
| POST | `/api/v1/payments` | `server/src/routes/v1/paymentRoutes.js:180` |
| PUT | `/api/v1/payments/:id` | `server/src/routes/v1/paymentRoutes.js:183` |
| POST | `/api/v1/payments/:id/office-payment` | `server/src/routes/v1/paymentRoutes.js:185` |
| PATCH | `/api/v1/payments/:id/record` | `server/src/routes/v1/paymentRoutes.js:188` |
| DELETE | `/api/v1/payments/:id` | `server/src/routes/v1/paymentRoutes.js:191` |
| GET | `/api/v1/stalls/stats` | `server/src/routes/v1/stallRoutes.js:21` |
| GET | `/api/v1/stalls/:id/qrcode` | `server/src/routes/v1/stallRoutes.js:24` |
| GET | `/api/v1/stalls/:id/details` | `server/src/routes/v1/stallRoutes.js:27` |
| GET | `/api/v1/stalls` | `server/src/routes/v1/stallRoutes.js:30` |
| GET | `/api/v1/stalls/:id` | `server/src/routes/v1/stallRoutes.js:33` |
| POST | `/api/v1/stalls` | `server/src/routes/v1/stallRoutes.js:36` |
| PUT | `/api/v1/stalls/:id` | `server/src/routes/v1/stallRoutes.js:39` |
| PATCH | `/api/v1/stalls/:id/status` | `server/src/routes/v1/stallRoutes.js:42` |
| DELETE | `/api/v1/stalls/:id` | `server/src/routes/v1/stallRoutes.js:45` |
| GET | `/api/v1/support/inbox` | `server/src/routes/v1/supportRoutes.js:26` |
| GET | `/api/v1/support/thread` | `server/src/routes/v1/supportRoutes.js:27` |
| POST | `/api/v1/support/request-agent` | `server/src/routes/v1/supportRoutes.js:28` |
| POST | `/api/v1/support/messages` | `server/src/routes/v1/supportRoutes.js:29` |
| POST | `/api/v1/support/resume` | `server/src/routes/v1/supportRoutes.js:30` |
| GET | `/api/v1/support/threads/:tenantId` | `server/src/routes/v1/supportRoutes.js:31` |
| POST | `/api/v1/support/threads/:tenantId/claim` | `server/src/routes/v1/supportRoutes.js:32` |
| POST | `/api/v1/support/threads/:tenantId/resume` | `server/src/routes/v1/supportRoutes.js:33` |
| POST | `/api/v1/support/threads/:tenantId/messages` | `server/src/routes/v1/supportRoutes.js:34` |
| GET | `/api/v1/tenants/stats` | `server/src/routes/v1/tenantRoutes.js:21` |
| GET | `/api/v1/tenants/expiring` | `server/src/routes/v1/tenantRoutes.js:24` |
| GET | `/api/v1/tenants` | `server/src/routes/v1/tenantRoutes.js:27` |
| GET | `/api/v1/tenants/:id` | `server/src/routes/v1/tenantRoutes.js:30` |
| POST | `/api/v1/tenants` | `server/src/routes/v1/tenantRoutes.js:33` |
| PUT | `/api/v1/tenants/:id` | `server/src/routes/v1/tenantRoutes.js:36` |
| PATCH | `/api/v1/tenants/:id/status` | `server/src/routes/v1/tenantRoutes.js:39` |
| PATCH | `/api/v1/tenants/:id/assign-stall` | `server/src/routes/v1/tenantRoutes.js:42` |
| DELETE | `/api/v1/tenants/:id` | `server/src/routes/v1/tenantRoutes.js:45` |
| GET | `/api/v1/users` | `server/src/routes/v1/userRoutes.js:10` |
| PUT | `/api/v1/users/:id` | `server/src/routes/v1/userRoutes.js:11` |
| DELETE | `/api/v1/users/:id` | `server/src/routes/v1/userRoutes.js:12` |
| GET | `/health` | `server/server.js:18` |
| GET | `/api/cron/maintenance` | `server/server.js:29` |
| POST | `/api/v1/payments/paymongo-webhook` | `server/server.js:31` |
| GET | `/payments/return` | `server/server.js:37` |
| GET | `/` | `server/server.js:85` |

## Data model

Tables declared locally • `announcements`, `applications`, `auth_rate_limits`, `lease_billing_schedules`, `maintenance_requests`, `messages`, `notifications`, `password_recoveries`, `payments`, `registration_verifications`, `scheduled_job_runs`, `stalls`, `support_conversation_store`, `tenants`, `users`

| Configured database table | RLS | Anon SELECT grant | Authenticated SELECT grant | Primary / foreign / unique / check constraints | Indexes |
|---|---:|---:|---:|---|---:|
| announcements | true | false | false | 1 / 1 / 0 / 2 | 1 |
| applications | true | false | false | 1 / 3 / 0 / 1 | 2 |
| auth_rate_limits | true | false | false | 1 / 0 / 0 / 0 | 1 |
| lease_billing_schedules | true | false | false | 1 / 2 / 0 / 2 | 2 |
| maintenance_requests | true | false | false | 1 / 2 / 0 / 3 | 2 |
| messages | true | false | false | 1 / 2 / 0 / 0 | 2 |
| notifications | true | false | false | 1 / 1 / 0 / 1 | 2 |
| password_recoveries | true | false | false | 1 / 1 / 1 / 0 | 3 |
| payments | true | false | false | 1 / 3 / 0 / 2 | 7 |
| registration_verifications | true | false | false | 1 / 0 / 1 / 0 | 2 |
| scheduled_job_runs | true | false | false | 1 / 0 / 0 / 0 | 1 |
| stalls | true | false | false | 1 / 0 / 1 / 3 | 4 |
| support_conversation_store | true | false | false | 1 / 0 / 0 / 1 | 1 |
| tenants | true | false | false | 1 / 2 / 0 / 1 | 4 |
| users | true | false | false | 1 / 0 / 2 / 1 | 5 |

## Forms and controls

The `CTRL-…` cases in `TEST_CASES.csv` (local) enumerate control declarations with line, label and handler categories where statically visible. Validation scenarios include required and typed fields, amount/date rules, matching passwords and six-digit tokens, ownership, duplicates, uploads, and asynchronous errors. Branch details remain in the referenced files.

## Environment variable names

- **server** `NODE_ENV`, `DEMO_MODE`, `CLIENT_URL`, `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_SSL`, `JWT_SECRET`, `CRON_SECRET`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STORAGE_BUCKET`, `SUPPORT_STORE`, `UPLOAD_STORAGE`, `AUTH_RATE_LIMIT_STORE`, `PAYMENT_MODE`, `PAYMONGO_SECRET_KEY`, `PAYMONGO_WEBHOOK_SECRET`, `PAYMONGO_SUCCESS_URL`, `PAYMONGO_CANCEL_URL`, `PAYMONGO_PAYMENT_METHODS`.
- **webapp** `VITE_API_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`.
- **mobileapp** `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
- **desktopapp** `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` may be provided at build time. Build settings also use `ELECTRON_MIRROR`, `ELECTRON_BUILDER_BINARIES_MIRROR`, and `CSC_IDENTITY_AUTO_DISCOVERY`.

## Dependency inventory

- **server** `@supabase/supabase-js ^2.119.2`, `bcryptjs ^3.0.3`, `cors ^2.8.6`, `dotenv ^17.4.2`, `express ^5.2.1`, `helmet ^8.2.0`, `joi ^18.2.3`, `jsonwebtoken ^9.0.3`, `morgan ^1.11.0`, `multer ^2.2.0`, `pg ^8.22.0`, `pg-hstore ^2.3.4`, `serverless-http ^4.0.0`, `nodemon ^3.1.14`.
- **webapp** `@supabase/supabase-js ^2.117.3`, `axios ^1.18.1`, `bootstrap ^5.3.8`, `date-fns ^4.4.0`, `react ^19.2.7`, `react-bootstrap ^2.10.10`, `react-dom ^19.2.7`, `react-hook-form ^7.81.0`, `react-hot-toast ^2.6.0`, `react-icons ^5.7.0`, `react-router-dom ^7.18.1`, `recharts ^3.9.2`, `run ^2.1.7`, `@eslint/js ^10.0.1`, `@types/react ^19.2.17`, `@types/react-dom ^19.2.3`, `@vitejs/plugin-react ^6.0.3`, `eslint ^10.6.0`, `eslint-plugin-react-hooks ^7.1.1`, `eslint-plugin-react-refresh ^0.5.3`, `globals ^17.7.0`, `vite ^8.1.1`, `@rolldown/binding-linux-x64-gnu 1.2.9`, `@rolldown/binding-win32-x64-msvc ^1.2.9`.
- **mobileapp** `@expo/vector-icons ^15.0.2`, `@react-native-async-storage/async-storage 2.2.0`, `@react-navigation/bottom-tabs ^7.2.0`, `@react-navigation/native ^7.0.14`, `@react-navigation/native-stack ^7.2.0`, `@supabase/supabase-js ^2.117.3`, `axios ^1.7.9`, `babel-preset-expo ~57.0.13`, `expo ~57.0.33`, `expo-asset ~57.0.19`, `expo-audio ~57.0.5`, `expo-constants ~57.0.20`, `expo-crypto ~57.0.4`, `expo-dev-client ~57.0.22`, `expo-font ~57.0.4`, `expo-splash-screen ~57.0.12`, `expo-status-bar ~57.0.1`, `expo-web-browser ~57.0.3`, `react 19.2.3`, `react-dom 19.2.3`, `react-native 0.86.3`, `react-native-safe-area-context ~5.7.0`, `react-native-screens ~4.26.0`, `react-native-url-polyfill ^4.0.0`, `@babel/core ^7.25.2`.
- **desktopapp** `electron 45.5.0`, `electron-builder 26.18.0`.

## Automated coverage and evidence

- **back** 80 reported assertions. See sanitized evidence (local `evidence/suite-back.txt`).
- **mobile** 27 reported assertions. See sanitized evidence (local `evidence/suite-mobile.txt`).
- **desktop** 3 reported assertions. See sanitized evidence (local `evidence/suite-desktop.txt`).
- **database** 5 reported assertions. See sanitized evidence (local `evidence/suite-database.txt`).
