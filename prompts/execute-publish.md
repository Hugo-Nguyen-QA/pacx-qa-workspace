## Job: publish the Storefront lane results (MODE EXEC, pipeline-rules 0b, Chrome lane) - uses the shared browser slot
Rule files: `rules/07-execution-evidence.md`, `rules/12-workspace-links.md` ("Drive access"). Inputs: `outputs/reports/{{ID}}/execution-playwright.md`, `{{TASK_DIR}}\fails-sf.json`, the captures in `outputs/evidence/{{ID}}/` of cases {{SF_CASES}}, and (when present) `outputs/reports/{{ID}}/execution.md` + `{{TASK_DIR}}\fails.json` of the Chrome lane.

Steps
1. For each Storefront case: upload its capture to Drive folder `#{{ID}}` through Claude in Chrome (file-input trick), create the Proof chip, then fill the Sheet row of tab `#{{ID}}`: Result Test, Actual Result, Severity (blank when `Pass`, set when `Fail`/`Pending` per `TC-06`), Browser/Device (`Playwright Chromium (Desktop)`), Status (`Closed` when `Pass`, `Open` when `Fail`), Proof, Note `Playwright lane`. No Drive chip = not Pass (keep `Pending` with the reason).
2. Refresh the header counts (`K7/K8/K9`) of the tab. Mirror the rows to `project/test-cases/{{ID}}.csv`. Save the complete Drive folder `#{{ID}}` file listing to `outputs/evidence/{{ID}}/drive-listing.txt` (`EV-12`).
3. Append a "Storefront lane" section to `outputs/reports/{{ID}}/execution.md` (create it from the execution template if the Chrome lane had no Admin cases, including `EV-01` pre-run check and `EV-20` test data restoration status).
4. Write `{{TASK_DIR}}\fails.json` = Chrome-lane fails + Storefront fails (same shape, no duplicates). Blocked is never Fail.

Outputs: Sheet tab `#{{ID}}`, Drive `#{{ID}}`, `outputs/reports/{{ID}}/execution.md`, `project/test-cases/{{ID}}.csv`, `{{TASK_DIR}}\fails.json`, `{{STATUS_FILE}}`.
