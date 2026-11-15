## Job: failure tab {{ROUND_LABEL}} (MODE TESTCASE) - uses the shared browser slot
Rule files: `rules/12-workspace-links.md` (Drive/Sheet access, chips), `rules/06-test-cases.md`, style guide section 4. Links: `config/links.md`. Bot rule: `_autonomy.md` "Failure tab" (Hugo, 2026-11-15).
Only through Claude in Chrome (never the Drive connector). If the Sheet or Chrome is not accessible: `BLOCKED: Sheet not accessible`.
Inputs: `{{TASK_DIR}}\fails.json` (failed cases: {{FAIL_CASES}}), `project/test-cases/{{ID}}.csv`, `outputs/reports/{{ID}}/execution.md`, Sheet tab `#{{ID}}` (source of truth for the rows).

Steps
1. Open the PACX TEST CASE Sheet. Note the row count of tab `#{{ID}}` (to prove later that it was not touched).
2. If a tab named exactly `{{TAB_NAME}}` exists, reuse it (this job is idempotent: same rows, never a second copy). Otherwise duplicate tab `#{{ID}}` (the copy keeps the exact template: header block, column widths, banding, dropdowns, data validation) and rename the copy `{{TAB_NAME}}`.
3. Move `{{TAB_NAME}}` to the END of the tab list. Never rename, move, reorder or edit any other tab, and never edit tab `#{{ID}}`.
4. Header block of `{{TAB_NAME}}` (same cells as tab `#307` style, `TC-03`):
   - Row 5: the feature title of `#{{ID}}` followed by ` - Lỗi {{ROUND_LABEL}}`.
   - Rows 6-8: Review by and Approved by as in `#{{ID}}`, today's date in `DD-Month` format ({{TODAY_DM}}), summary counts Pass `0`, Fail = number of failed cases, N/A `0`.
   - Row 11: the 12-column header unchanged (`No. | Process Name | Test Description | Test Scenario | Expected Result | Severity | Result Test | Actual Result | Browser/Device | Status | Proof | Note`).
5. Rows from 12 down: remove every case row, then write only the failed cases {{FAIL_CASES}}, each copied from tab `#{{ID}}` with every column as it is there:
   - `No.` keeps the original case number, so each row links back to `#{{ID}}`.
   - `Result Test` is `Fail`; `Actual Result`, `Proof` (Drive evidence link chip) and `Status` come from `#{{ID}}`.
   - `Note` starts with `Lỗi {{ROUND_LABEL}} - `, then the original note.
   - Keep the `#307` formatting (`TC-22`..`TC-25`: banding, dropdown badges, wrapped text, no clipped rows).
6. Read the tab back (`get_page_text` / range):
   - its rows are exactly the failed cases;
   - it is the last tab;
   - tab `#{{ID}}` still has the row count noted in step 1.
7. Write `outputs/reports/{{ID}}/sheet-fail-{{ROUND_LABEL}}.md`: tab name, tab URL (with `gid`), case numbers written, readback result.

Do not send anything to the dev team, Trello, Discord or email: sending bugs stays with Hugo.

Outputs: Sheet tab `{{TAB_NAME}}`, `outputs/reports/{{ID}}/sheet-fail-{{ROUND_LABEL}}.md`, `{{STATUS_FILE}}`.
