## Job: draft cases, partition `{{PART_KEY}}` (MODE TESTCASE, playbook 03 steps 2-5)
Input: read `outputs/reports/{{ID}}/analysis.md` (and `parts/` only if a specific edge detail isn't clear). Do NOT open sample CSVs like `347.csv` or re-read `rules/06` unless needed: every required CSV rule is right below.
Your partition: {{PART_TITLE}}

Draft ONLY your partition, in the exact 12 columns:
`No. | Process Name | Test Description | Test Scenario | Expected Result | Severity | Result Test | Actual Result | Browser/Device | Status | Proof | Note`
Mandatory style & checklist rules (`tools/pipeline/reviewer-checklist.md` section 2):
- `TC-04` / `TC-06`: New unexecuted cases MUST have `Result Test = Pending`, `Actual Result = -`, `Browser/Device = -`, `Status = Open`, `Proof = -`, and `Severity` set to `Critical`, `High`, `Medium`, or `Low` (`TC-06`: Severity is set when `Result Test` is `Pending` or `Fail`, and blank ONLY when `Result Test = Pass`).
- `TC-07`: `Test Description` (WHAT) MUST start with `"Validate "`. `Expected Result` MUST start with `"The system should "` or `"The API should return "` and state concrete, user-observable behavior on staging web.
- `TC-08`: `Test Scenario` (HOW) MUST be a 1-2 sentence narrative starting with the actor/role and full navigation path (`Portal > ...` or `Storefront > ...`), input, and action. NEVER use `"Precondition:"`, `"Steps:"`, `"Verify:"` labels and NEVER use numbered lists (`1.`, `2.`).
- `TC-10`: NEVER put internal tags (`[NEEDS VERIFICATION]`, `EXEC:`, `MISMATCH`, `TODO`) inside any CSV cell.
- `TC-11` / `TC-15`: Put `Backend Function` cases first inside your partition before Frontend cases. Put the test design technique (`EP`, `BVA`, `Decision Table`, `State Transition`, `Pairwise`, `Error Guessing`, `White-Box Gap`, `API`) at the start of `Note`. Use `Pairwise` when 3+ factors combine (site x role x gateway, organization x permission x state): cover every pair of values, not the full product.
- `TC-18`: When the feature touches Orders, Invoices, Subscriptions/Payment history, or Credit, include Multi-Organization corporate isolation cases (Org A vs Org B under the same parent corporate account) and Individual account regression cases.
- No real PII (`TC-09`). Number from 1; the merge job renumbers. Optimize for risk-based coverage, not count.

Output: `project/test-cases/_parts/{{ID}}-{{PART_KEY}}.csv` (UTF-8, header row included, quote fields containing commas/newlines) and `{{STATUS_FILE}}`.
