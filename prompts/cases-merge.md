## Job: cases-merge (MODE TESTCASE, playbook 03 steps 2, 4, 5, 5b)
Rule files: `rules/06-test-cases.md`, style guide. Inputs: `project/test-cases/_parts/{{ID}}-<key>.csv` for keys: {{PART_KEYS}}, plus `outputs/reports/{{ID}}/analysis.md`.

Steps
1. Merge, dedup (REUSE/UPDATE/MERGE/NEW against existing `project/test-cases/*.csv`; never change existing cases of other tasks), drop weak cases.
2. Order per CLAUDE.md section 16: preconditions and valid first, then special, then error/unexpected, related smoke last (about 1/3 of set at most). Every case carries the full navigation path. Renumber 1..N.
3. Verify the CSV: exactly 12 columns, controlled values only (Severity Critical|High|Medium|Low, Result Test Pass|Fail|Pending|Blocked, Status Closed|Open|In Progress|Ready for Retest), no empty Expected.
4. Write `project/test-cases/{{ID}}.csv` and `outputs/reports/{{ID}}/plan.md`: counts of REUSE/UPDATE/MERGE/NEW, technique per case, coverage gaps, assumptions to list at Gate 2, any `POTENTIAL EXISTING TEST CASE ISSUE` (report only).

5. Lanes (pipeline-rules 0b, hybrid): in `plan.md` add `Lane: Storefront` or `Lane: Admin` per case. Storefront = only Storefront pages (no Admin Portal, no Sheet, no Drive, no e-mail inbox, no card entry). Then write `{{TASK_DIR}}\lanes.json` exactly: `{"storefront":[1,2,5],"admin":[3,4]}` (every case number in exactly one list; unsure = admin).

Outputs: `project/test-cases/{{ID}}.csv`, `outputs/reports/{{ID}}/plan.md`, `{{TASK_DIR}}\lanes.json`, `{{STATUS_FILE}}`.
