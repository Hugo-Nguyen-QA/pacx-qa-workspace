## Job: cases-merge (MODE TESTCASE, playbook 03 steps 2, 4, 5, 5b)
Rule files: `rules/06-test-cases.md`, style guide. Inputs: `project/test-cases/_parts/{{ID}}-<key>.csv` for keys: {{PART_KEYS}}, plus `outputs/reports/{{ID}}/analysis.md`.

Steps
1. Merge, dedup (`TC-12`: classify REUSE/UPDATE/MERGE/NEW against existing `project/test-cases/*.csv`; never change existing cases of other tasks), drop weak or duplicate cases (`TC-16`). Never drop a case of the `hard` partition as "weak": merge it or keep it. Then check the Coverage model of `analysis.md` (D-WS-179): every applicable dimension and every related area marked IN has at least one case, and every AC has at least one valid, one negative/error and one boundary or hard case; add the missing cases yourself (same rules, technique in Note).
2. Order per CLAUDE.md section 16 and `TC-11`/`TC-14`: `Backend Function` cases first, then Frontend cases; within each group order preconditions & valid first, then special/edge, then error/unexpected, and related smoke last (at most ~1/3 of the set, `TC-17`). Every case carries the full navigation path. Renumber `1..N` (`TC-05`).
3. Verify every row against `tools/pipeline/reviewer-checklist.md` section 2:
   - `TC-04` / `TC-06`: Exactly 12 columns; controlled values only (`Severity`: `Critical|High|Medium|Low` set on every `Pending` or `Fail` row, blank ONLY when `Result Test = Pass`; `Result Test`: `Pass|Fail|Pending|Blocked`; `Status`: `Closed|Open|In Progress|Ready for Retest`).
   - `TC-07`: Every `Test Description` starts with `"Validate "`; every `Expected Result` starts with `"The system should "` or `"The API should return "`.
   - `TC-08`: Every `Test Scenario` is a 1-2 sentence narrative (actor first, full navigation path) with NO `"Precondition:"`, `"Steps:"`, `"Verify:"` labels and NO numbered lists (`1.`, `2.`).
   - `TC-09` / `TC-10`: No real PII; no internal tags (`[NEEDS VERIFICATION]`, `EXEC:`, `MISMATCH`) inside CSV cells.
   - `TC-18`: Multi-Organization corporate isolation + Individual regression cases included when touching Orders, Invoices, Subscriptions/Payment history, or Credit.
4. Write `project/test-cases/{{ID}}.csv` and `outputs/reports/{{ID}}/plan.md` (`TC-26`): counts and table of REUSE/UPDATE/MERGE/NEW (`TC-12`), technique per case (`TC-15`: EP, BVA, Decision Table, State Transition, White-Box Gap), AC & white-box coverage mapping (`TC-13`), Adjacent-area IN/OUT summary (`TC-17`), assumptions to list at Gate 2, and any `POTENTIAL EXISTING TEST CASE ISSUE` (report only), and a **Depth table** (D-WS-179): AC -> valid / negative / boundary / hard case numbers, and Coverage-model dimension -> case numbers (or `n/a` with reason).
5. Lanes (pipeline-rules 0b, hybrid): in `outputs/reports/{{ID}}/plan.md` add `Lane: Storefront` or `Lane: Admin` per case. Storefront = only Storefront pages (no Admin Portal, no Sheet, no Drive, no e-mail inbox, no card entry). Then write `{{TASK_DIR}}\lanes.json` exactly: `{"storefront":[1,2,5],"admin":[3,4]}` (every case number in exactly one list; unsure = admin).

Outputs: `project/test-cases/{{ID}}.csv`, `outputs/reports/{{ID}}/plan.md`, `{{TASK_DIR}}\lanes.json`, `{{STATUS_FILE}}`.
