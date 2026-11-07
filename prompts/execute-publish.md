## Job: publish the Storefront lane results (MODE EXEC, pipeline-rules 0b, Chrome lane) - uses the shared browser slot
Rule files: `rules/07-execution-evidence.md`, `rules/12-workspace-links.md` ("Drive access"). Inputs: `outputs/reports/{{ID}}/execution-playwright.md`, `{{TASK_DIR}}\fails-sf.json`, the captures in `outputs/evidence/{{ID}}/` of cases {{SF_CASES}}, and (when present) `outputs/reports/{{ID}}/execution.md` + `{{TASK_DIR}}\fails.json` of the Chrome lane.

Steps
1. For each Storefront case: upload its capture to Drive folder `#{{ID}}` through Claude in Chrome (file-input trick), create the Proof chip, then fill the Sheet row of tab `#{{ID}}`: Result Test, Actual Result, Browser/Device, Status, Proof, Note `Playwright lane`. No Drive chip = not Pass (keep `Pending` with the reason).
2. Refresh the header counts of the tab. Mirror the rows to `project/test-cases/{{ID}}.csv`.
3. Append a "Storefront lane" section to `outputs/reports/{{ID}}/execution.md` (create it from the execution template if the Chrome lane had no Admin cases).
4. Write `{{TASK_DIR}}\fails.json` = Chrome-lane fails + Storefront fails (same shape, no duplicates). Blocked is never Fail.

Outputs: Sheet tab `#{{ID}}`, Drive `#{{ID}}`, `outputs/reports/{{ID}}/execution.md`, `project/test-cases/{{ID}}.csv`, `{{TASK_DIR}}\fails.json`, `{{STATUS_FILE}}`.
