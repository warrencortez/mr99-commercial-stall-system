# MR99 QA summary

**NOT READY FOR DEPLOYMENT**

| Platform | Total | Pass | Fail | Blocked | Not tested | N/A | Pass rate | Execution coverage |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Web Application | 382 | 25 | 1 | 2 | 354 | 0 | 96.2% | 6.8% |
| Mobile Application | 158 | 30 | 1 | 127 | 0 | 0 | 96.8% | 19.6% |
| Desktop Application | 7 | 5 | 0 | 2 | 0 | 0 | 100.0% | 71.4% |
| Backend API | 147 | 50 | 0 | 0 | 97 | 0 | 100.0% | 34.0% |
| Database | 14 | 12 | 1 | 0 | 1 | 0 | 92.3% | 92.9% |
| Authentication | 15 | 9 | 0 | 5 | 0 | 1 | 100.0% | 64.3% |
| Payment Integration | 20 | 18 | 0 | 2 | 0 | 0 | 100.0% | 90.0% |
| Security | 89 | 87 | 0 | 0 | 2 | 0 | 100.0% | 97.8% |
| Cross-Platform Integration | 13 | 3 | 1 | 9 | 0 | 0 | 75.0% | 30.8% |
| Total | 845 | 239 | 4 | 147 | 454 | 1 | 98.4% | 28.8% |

Pass rate is PASS ÷ (PASS + FAIL). Execution coverage is (PASS + FAIL) ÷ (total − N/A), so blocked and untested cases remain in the denominator. Each case has one primary platform. Declaration-level tests cover a broader contract than focused assertions or scripted page loads.

## Module coverage

| Module | Total | Pass | Fail | Blocked | Not tested | N/A | Coverage |
|---|---:|---:|---:|---:|---:|---:|---:|
| Accounts | 32 | 12 | 0 | 0 | 20 | 0 | 37.5% |
| Announcements | 31 | 8 | 0 | 1 | 22 | 0 | 25.8% |
| Applications | 33 | 11 | 0 | 1 | 21 | 0 | 33.3% |
| Authentication | 107 | 25 | 1 | 33 | 47 | 1 | 24.5% |
| Billing / PayMongo / Receipts | 132 | 47 | 0 | 15 | 70 | 0 | 35.6% |
| Dashboard | 27 | 3 | 0 | 10 | 14 | 0 | 11.1% |
| Database / Jobs | 136 | 48 | 0 | 18 | 70 | 0 | 35.3% |
| Maintenance | 69 | 11 | 1 | 17 | 40 | 0 | 17.4% |
| Messaging / Support | 60 | 24 | 0 | 6 | 30 | 0 | 40.0% |
| Notifications | 12 | 3 | 0 | 6 | 3 | 0 | 25.0% |
| Packaging / Deployment | 22 | 10 | 2 | 10 | 0 | 0 | 54.5% |
| Reports | 11 | 2 | 0 | 1 | 8 | 0 | 18.2% |
| Security | 2 | 0 | 0 | 0 | 2 | 0 | 0.0% |
| Stalls | 97 | 15 | 0 | 21 | 61 | 0 | 15.5% |
| System Assistant | 15 | 4 | 0 | 8 | 3 | 0 | 26.7% |
| Tenants | 59 | 16 | 0 | 0 | 43 | 0 | 27.1% |

See the [full report](FULL_SYSTEM_QA_REPORT.md), [defects](BUG_REPORT.md), and [deployment decision](DEPLOYMENT_READINESS_REPORT.md).
