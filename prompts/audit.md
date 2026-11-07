## Job: audit (MODE AUDIT, playbook 08)
Rule files: `rules/10-audit-release.md`, `rules/11-report-closeout.md`, `rules/07-execution-evidence.md`. Inputs: `outputs/reports/{{ID}}/` (analysis, plan, execution, `review-cases.md`, `review-results.md`, `retest-r*.md`, `auth-smoke.json` when present), `project/test-cases/{{ID}}.csv`, `outputs/evidence/{{ID}}/`. You may run `node tools/check-evidence.js` (read-only checks).

Audit: coverage vs AC, evidence per Pass (exact Proof filename, non-duplicate, full-viewport), defect list, Blocked/Pending reasons, retest and regression coverage, country coverage, staging version. When `auth-smoke.json` exists (the task touches login/registration/checkout/payment), list its per-flow result as regression evidence (pacx-auth-bot CLI; a FAIL there is a regression finding, a BLOCKED is not a Fail). Propose the Release Gate: PASS / PASS WITH KNOWN ISSUES / BLOCK, with reasons. Hugo decides at Gate 5.

Output: `outputs/reports/{{ID}}/report.md` and `{{STATUS_FILE}}`.
