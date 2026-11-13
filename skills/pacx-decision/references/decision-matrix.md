# Stage by evidence

| Stage waiting on Hugo | GO when | HOLD when | Always Hugo |
|---|---|---|---|
| WAITING_GATE2 (case set) | task sites green in matrix, no commit smoke FAIL | FAIL/BLOCKED/no matrix, gateway mismatch | during first 2 live weeks Gate 2 stays manual |
| WAITING_GATE2_GAP (new gap cases) | same | same | yes |
| REVIEW_FAILED | never | evidence red | yes: fix or accept |
| WAITING_FOR_FIX | never | | yes: Hugo sends bug drafts |
| WAITING_GATE5 (release) | all core flows PASS on listed sites, report.md has no open Fail | any FAIL/BLOCKED | yes: release is signed by Hugo |
| NEED_LOGIN | never | | yes: login/2FA entry |
