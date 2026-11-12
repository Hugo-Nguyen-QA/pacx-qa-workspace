## Job: sheet (MODE TESTCASE, playbook 03 step 3) - uses the shared browser slot
Rule files: `rules/12-workspace-links.md` (Drive/Sheet access, chips), `rules/06-test-cases.md`, style guide section 4. Links: `config/links.md`.
Only through Claude in Chrome (never the Drive connector). If the Sheet or Chrome is not accessible: `BLOCKED: Sheet not accessible`, keep the CSV as NON-CANONICAL.

Steps
1. Open the PACX TEST CASE Sheet, find or create tab `#{{ID}}` by duplicating the template tab as convention allows (never alter template structure or other tabs, `TC-01`). If tab `#{{ID}}` already has existing rows, take a pre-write snapshot to `outputs/reports/{{ID}}/sheet-backup-pre.md` before modifying (`TC-02`).
2. Populate the header block (`TC-03`, `D-WS-117`) in tab `#307` style:
   - Row 5: Feature / Module title
   - Rows 6-8: Review by `Elliot`, Approved by `Elliot`, dates in `DD-Month` format (e.g., `11-Nov`), and `K7/K8/K9` Pass / Fail / N/A summary counts
   - Row 11: Exact 12-column header (`No. | Process Name | Test Description | Test Scenario | Expected Result | Severity | Result Test | Actual Result | Browser/Device | Status | Proof | Note`)
3. Write all cases from `project/test-cases/{{ID}}.csv` starting at Row 12 with tab `#307` formatting (`TC-22`..`TC-25`: row banding, dropdown badges, wrapped text, no clipped rows).
4. Read the tab back (`get_page_text` / range) and compare row count and a sample of cells with `project/test-cases/{{ID}}.csv`.
5. Do not execute any case. State stays `TEST_CASE_READY` (waiting for Hugo's Gate 2 approval).

Outputs: Sheet tab `#{{ID}}`, `outputs/reports/{{ID}}/sheet-written.md` (tab URL, row count, readback result), `{{STATUS_FILE}}`.
