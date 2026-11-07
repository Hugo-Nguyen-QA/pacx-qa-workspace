## Job: sheet (MODE TESTCASE, playbook 03 step 3) - uses the shared browser slot
Rule files: `rules/12-workspace-links.md` (Drive/Sheet access, chips), `rules/06-test-cases.md`, style guide section 4. Links: `config/links.md`.
Only through Claude in Chrome (never the Drive connector). If the Sheet or Chrome is not accessible: `BLOCKED: Sheet not accessible`, keep the CSV as NON-CANONICAL.

Steps
1. Open the PACX TEST CASE Sheet, find or create tab `#{{ID}}` as the template convention allows (never alter template structure or other tabs).
2. Write the 12-column header block and all cases from `project/test-cases/{{ID}}.csv` in tab #307 style. Update header counts.
3. Read the tab back (get_page_text / range) and compare row count and a sample of cells with the CSV.
4. Do not execute any case. State stays TEST_CASE_READY.

Outputs: Sheet tab `#{{ID}}`, `outputs/reports/{{ID}}/sheet-written.md` (tab URL, row count, readback result), `{{STATUS_FILE}}`.
