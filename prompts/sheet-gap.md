## Job: write retest gap cases, round {{ROUND}} (MODE TESTCASE) - uses the shared browser slot
Rule files: `rules/06-test-cases.md`, `rules/12-workspace-links.md`, style guide. Source: `{{TASK_DIR}}\gap-r{{ROUND}}.csv`.

Steps
1. Append the gap cases as new rows at the end of tab `#{{ID}}` (next free numbers; never renumber or edit existing rows), tab #307 style, Result Test `Pending`, Note `Retest round {{ROUND}} gap case - waiting for Gate 2`. Update header counts.
2. Append the same rows to `project/test-cases/{{ID}}.csv` with their final numbers.
3. Read the tab back and compare with the gap CSV. Do not run them.

Outputs: Sheet tab `#{{ID}}`, `project/test-cases/{{ID}}.csv`, `{{STATUS_FILE}}`.
