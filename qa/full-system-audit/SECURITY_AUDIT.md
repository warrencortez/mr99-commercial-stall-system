# MR99 security audit

This was a defensive verification of existing controls and ordinary authorization behavior in isolated fixtures, plus a bounded read-only deployment check. It does not establish exploit resistance for every endpoint.

| Control | Observed evidence | Residual validation |
|---|---|---|
| Administrator/tenant boundaries | Existing role and ownership assertions, browser rejection of a tenant login, isolated unauthenticated route checks | Trace all authorized resource combinations and all mutation-side rules |
| Sessions and passwords | BCrypt verification and password-change tests, old/new token behavioral assertions, expired and consumed grant checks | Live post-reset session propagation and device logout |
| Google and OTP | Mocked provider identity and linking assertions, temporary PostgreSQL transaction tests, Electron callback validation | Real consent, provider configuration and mail-template behavior |
| Payments | Application verifies independently of redirect hints; existing tests exercise mismatch, duplicate cash, webhook signature and invoice ownership checks | Actual test-mode provider and isolated webhook delivery |
| PostgreSQL exposure | All 15 observed public tables had RLS enabled. Catalog showed no SELECT grant for the anon or authenticated database roles on those tables | Review complete policy and permission design, including procedures, storage objects and other deployed projects |
| Packaged secrets | Compared four configured, non-trivial server secret literals against sampled web JavaScript, Android bundle and desktop ASAR. No sampled value matched; no server directory or `.env` in the ASAR | A complete dependency/SBOM audit and credential scanning beyond the sampled content were not performed |
| Electron | Tests verified application-origin and loopback validation, credential/header filtering, and redirect rejection. Headless packaged render reported no renderer `window.require` | Native lifecycle, broader IPC integration, actual Google browser and PDF save dialogs |
| Production HTTPS and CORS | Render liveness and API health returned 200, Netlify admin origin was reflected as configured, and an unauthenticated profile request returned 401 | Alternate roles/origins, provider callbacks and HTTP header behavior on other routes |

**Confirmed vulnerabilities** None established in the executed scope. The observed missing migration is a release integrity and availability defect. Comprehensive SQL injection, XSS, file-upload and account-enumeration assurance remains unverified. No exploit development or offensive workflows were used.

[Defects](BUG_REPORT.md) · Suite results (local `evidence/automated.json`) · Isolated authorization evidence (local `evidence/isolated-api-gates.json`) · Read-only evidence (local `evidence/public-observations.json`) · Artifact scan (local `evidence/artifacts.json`)
