## Job: review-results (independent Reviewer, clean context) - file lane, no browser
You did not run these cases. Checklist: `tools/pipeline/reviewer-checklist.md` section 3 (results and evidence; mandatory items). Rule file: `rules/07-execution-evidence.md`.
Inputs: `outputs/reports/{{ID}}/execution.md`, `project/test-cases/{{ID}}.csv`, `outputs/evidence/{{ID}}/` (file list), `{{TASK_DIR}}\fails.json`, `outputs/evidence/{{ID}}/drive-listing.txt` if present. You may run `node tools/check-evidence.js {{ID}} --cases project/test-cases/{{ID}}.csv --drive outputs/evidence/{{ID}}/drive-listing.txt` (read-only).

Steps
1. Per mandatory item of checklist section 3: PASS / FAIL / `DEFERRED (Drive)` with case numbers and reason. A Pass without a capture or without a Proof name is FAIL. A Fail case without a bug-worthy Actual Result is FAIL. Blocked counted as Fail is FAIL.
2. Cross-check counts: Pass/Fail/Blocked/Pending in execution.md = CSV = fails.json.
3. Write `outputs/reports/{{ID}}/review-results.md`: first line exactly `VERDICT: PASS` or `VERDICT: FAIL`, then the item table, then `## Fix list` when FAIL.

Outputs: `outputs/reports/{{ID}}/review-results.md`, `{{STATUS_FILE}}` (`DONE` also when the verdict is FAIL).
