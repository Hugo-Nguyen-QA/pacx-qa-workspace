## Job: draft cases, partition `{{PART_KEY}}` (MODE TESTCASE, playbook 03 steps 2-5)
Rule files: `rules/06-test-cases.md`, `project/knowledge/test-case-style-guide.md`. Input: `outputs/reports/{{ID}}/analysis.md` and its `parts/`. Look at one recent sample `project/test-cases/347.csv` for the layout.
Your partition: {{PART_TITLE}}

Draft ONLY your partition, in the exact 12 columns:
`No. | Process Name | Test Description | Test Scenario | Expected Result | Severity | Result Test | Actual Result | Browser/Device | Status | Proof | Note`
New cases: Result Test `Pending`, Actual Result `-`, Status `Open`, Proof `-`, Severity blank. Description = WHAT, Scenario = HOW (precondition, role, full navigation path, input, action, verification), Expected objectively verifiable from the user's view on staging web. Put the technique (EP, BVA, Decision Table, State Transition, white-box gap) at the start of Note. Backend Function cases first inside your partition. No real PII. Number from 1; the merge job renumbers. Run the rules/06 per-case self-check on every case. Optimize for risk-based coverage, not count.

Output: `project/test-cases/_parts/{{ID}}-{{PART_KEY}}.csv` (UTF-8, header row included, quote fields containing commas/newlines) and `{{STATUS_FILE}}`.
