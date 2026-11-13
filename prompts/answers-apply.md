## Job: answers-apply (MODE TESTCASE) - apply Hugo's answers, then mark what must be tested again
Hugo answered open questions of task #{{ID}} at review time. Answered questions (JSON): {{ANSWERS_JSON}}
Rule files: `rules/06-test-cases.md`, `project/knowledge/test-case-style-guide.md`. Inputs: `project/test-cases/{{ID}}.csv`, the Sheet tab `#{{ID}}`, `outputs/reports/{{ID}}/analysis.md`, `outputs/reports/{{ID}}/plan.md`.

Steps
1. For every answer decide the effect, and write it down: (a) an existing case was built on a wrong assumption -> fix its Test Scenario / Expected Result, set `Result Test = Pending`, `Status = Ready for Retest`; (b) the answer reveals behaviour no case covers -> add new case(s) at the end, `Result Test = Pending`, `Status = Open`, Note starts with the technique and contains `Retest round {{ROUND}} gap case`; (c) the assumption was right -> no change, say so.
2. Think beyond the literal answer: list the hard and related cases the answer implies (other roles, other sites, other states, interrupted flows, side effects in other modules) and add them as in (b) when not covered yet.
3. Apply the same changes to `project/test-cases/{{ID}}.csv` and to the Sheet tab `#{{ID}}` (same row layout, keep chips and borders as rules/12 says). Never delete a case; never change Pass rows of other questions.
4. Write `outputs/reports/{{ID}}/answers-r{{ROUND}}.md` (one row per answer: question, answer, effect a/b/c, cases changed or added) and `{{TASK_DIR}}/answers-r{{ROUND}}.json` exactly: `{"retest":[3,7],"newCases":[18,19]}`.

Outputs: the CSV, the Sheet tab, `outputs/reports/{{ID}}/answers-r{{ROUND}}.md`, `{{TASK_DIR}}/answers-r{{ROUND}}.json`, `{{STATUS_FILE}}`.
