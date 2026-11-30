# MR99 measured performance

These are observed timings from one run. Public HTTP observations measure time to response headers; local browser assertions include automation polling and, where applicable, screenshot capture. They are not service objectives, throughput measurements, representative user percentiles, or cold-start guarantees.

## Public requests

| Observation | HTTP | Milliseconds |
|---|---:|---:|
| Netlify login route | 200 | 820 |
| Render liveness | 200 | 280 |
| Render API health and administrator CORS | 200 | 100 |
| Render rejects unauthenticated profile request | 401 | 101 |
| Payment return fallback page | 200 | 103 |

## Browser, desktop and isolated API

| Observation | Milliseconds |
|---|---:|
| Stall statistics match independent listing counts | 6 |
| Admin publishes an announcement visible to a tenant API client | 6 |
| Tenant application approval creates a tenant lease and occupies the shared stall | 27 |
| Unauthenticated dashboard redirects to login | 311 |
| Production login logo and favicon resolve, and empty fields reject submission | 206 |
| Invalid credentials keep the browser on login without a session | 199 |
| Valid fixture credentials open the dashboard | 214 |
| Admin page renders /dashboard | 148 |
| Admin page renders /stalls | 156 |
| Admin page renders /stalls/new | 153 |
| Admin page renders /tenants | 157 |
| Admin page renders /applications | 141 |
| Admin page renders /payments | 140 |
| Admin page renders /payments/stats | 141 |
| Admin page renders /maintenance | 153 |
| Admin page renders /announcements | 155 |
| Admin page renders /reports | 142 |
| Admin page renders /users | 140 |
| Admin page renders /conversations | 139 |
| Admin page renders /account | 141 |
| Admin header and sidebar drawer fit at 768px | 612 |
| Admin header and sidebar drawer fit at 375px | 648 |
| Reload restores the stored administrator session | 143 |
| Logout returns to login and clears the token | 28 |
| Valid tenant credentials never open the administrator portal | 206 |
| No uncaught exceptions during the scripted browser visit | 0 |
| Unpacked desktop start to branded login | 4614 |
| 79 sequential localhost auth-gate requests, median / P95 / max | 1 / 3 / 40 |

## Read-only database

| Aggregate query | Milliseconds |
|---|---:|
| duplicateEmailGroups | 37 |
| duplicatePhoneGroups | 39 |
| paymentsMissingTenant | 36 |
| occupiedWithoutActiveTenant | 36 |
| activeTenantsInAvailableStall | 36 |
| negativeInvoiceValues | 37 |

No production load test was performed. Mobile startup and interaction timing, memory usage, installed desktop resource usage, download throughput, and concurrency under sustained traffic remain unmeasured. The isolated suites exercise some retry, error, and concurrent transaction paths without a system load profile.

Raw timings (local `evidence/public-observations.json`) · Browser samples (local `evidence/browser.json`) · Local API samples (local `evidence/isolated-api-gates.json`) · Desktop startup (local `evidence/desktop-launch.json`)
