## Job: sheet (MODE TESTCASE, playbook 03 step 3) - uses the shared browser slot
Rule files: `rules/12-workspace-links.md` (Drive/Sheet access, chips), `rules/06-test-cases.md`, style guide section 4. Links: `config/links.md`.
Only through Claude in Chrome (never the Drive connector). If the Sheet or Chrome is not accessible: `BLOCKED: Sheet not accessible`, keep the CSV as NON-CANONICAL.

Steps
1. Open the PACX TEST CASE Sheet, find or create tab `#{{ID}}` by duplicating the template tab as convention allows (never alter template structure or other tabs, `TC-01`). If tab `#{{ID}}` already has existing rows, take a pre-write snapshot to `outputs/reports/{{ID}}/sheet-backup-pre.md` before modifying (`TC-02`).
2. Populate the header block (`TC-03`, `D-WS-117`) in exact tab `#307` layout:
   - Row 2: `A2` = `[PACX] <Feature / Module title>`, `D2` = `#{{ID}}`, `E2` = Developer name (from card/task-index or `-`)
   - Rows 5–6 (`B5:E6` horizontally): `Create | Execute | Review | Approved` names (`Hugo, Hugo, Elliot, Elliot`) on Row 5 and dates (`DD-Month`, e.g., `25-Nov`) on Row 6; `K7/K8/K9` Pass / Fail / N/A summary counts (`0, 0, 0`)
   - Row 10 (`A10:L10`): Exact 12-column header (`No. | Process Name | Test Description | Test Scenario | Expected Result | Severity | Result Test | Actual Result | Browser/Device | Status | Proof | Note`) — do NOT duplicate it on Row 11!
3. Write all cases from `project/test-cases/{{ID}}.csv` starting at Row 11 (`A11`) with tab `#307` formatting (`TC-22`..`TC-25`: row banding, dropdown badges, wrapped text, no clipped rows).
4. Read the tab back (`get_page_text` / range) and compare row count and a sample of cells with `project/test-cases/{{ID}}.csv`.
5. Do not execute any case. State stays `TEST_CASE_READY` (waiting for Hugo's Gate 2 approval).

Outputs: Sheet tab `#{{ID}}`, `outputs/reports/{{ID}}/sheet-written.md` (tab URL, row count, readback result), `{{STATUS_FILE}}`.
