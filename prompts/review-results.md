## Job: review-results (independent Reviewer, clean context) - file lane, no browser
You did not run these cases. Checklist: `tools/pipeline/reviewer-checklist.md` section 3 (`EV-01`..`EV-27`; mandatory items). Rule file: `rules/07-execution-evidence.md`.
Inputs: `outputs/reports/{{ID}}/execution.md`, `project/test-cases/{{ID}}.csv`, `outputs/evidence/{{ID}}/` (file list), `{{TASK_DIR}}\fails.json`, `outputs/evidence/{{ID}}/drive-listing.txt` if present. Run `node tools/check-evidence.js {{ID}} --cases project/test-cases/{{ID}}.csv --drive outputs/evidence/{{ID}}/drive-listing.txt` (read-only) to verify captures, dimensions, duplicates, and Drive listing.

Steps
1. Per mandatory item of `tools/pipeline/reviewer-checklist.md` section 3 (`EV-01`..`EV-27`): PASS / FAIL / `DEFERRED (Drive)` with case numbers and reason.
   - `EV-01`: Pre-run environment & staging version check recorded in `execution.md`.
   - `EV-02`..`EV-12`: Every Pass/Fail case has a valid non-duplicate full-viewport PNG (`>= 800x450`, > 10 KB, red box + callout `D-341-05`) named `<No> (<n>).png` (or `<No> (<n>) retest.png`), listed in `Proof` and present on Drive (`drive-listing.txt`). A Pass without a capture or without a Proof name is FAIL.
   - `EV-14`..`EV-18` & `TC-06`: Controlled values valid; `Severity` is blank on `Pass` rows and set (`Critical|High|Medium|Low`) on `Fail` or `Pending` rows; `Browser/Device` filled for executed rows; a `Fail` case without a detailed bug-worthy `Actual Result` is FAIL; `Blocked` counted as `Fail` is FAIL.
   - `EV-20`: Test data hygiene (`QA{{ID}}-` marker + `"no data changed"` or `"restored + verified after reload"` in `execution.md`).
2. Cross-check counts (`EV-18`): Pass/Fail/Blocked/Pending in `execution.md` = `project/test-cases/{{ID}}.csv` = `fails.json`.
3. Write `outputs/reports/{{ID}}/review-results.md`: first line exactly `VERDICT: PASS` (100% of applicable mandatory items pass) or `VERDICT: FAIL`, then the item table (`EV-01`..`EV-27`), then `## Fix list` when FAIL.

Outputs: `outputs/reports/{{ID}}/review-results.md`, `{{STATUS_FILE}}` (`DONE` also when the verdict is FAIL).
