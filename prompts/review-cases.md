## Job: review-cases (independent Reviewer, clean context) - file lane, no browser
You did not write these cases. Judge them only against the rules. Notice `{{TASK_DIR}}/csv-lint.md` (from deterministic 0-token validator) already checked columns/numbering/controlled values/wording/PII/tags/duplicates/lanes/SHA: trust its factual counts without writing Python scripts!
Inputs (read only these): `{{TASK_DIR}}/csv-lint.md`, `project/test-cases/{{ID}}.csv`, `outputs/reports/{{ID}}/analysis.md`, `outputs/reports/{{ID}}/card-summary.md`, `outputs/reports/{{ID}}/plan.md`. Open `tools/pipeline/reviewer-checklist.md` ONLY if an edge rule is unclear.

Steps
1. Incorporate `{{TASK_DIR}}/csv-lint.md` findings into `TC-01`..`TC-26` (mark Sheet-only items `TC-01..03`, `TC-22..25` as `DEFERRED (Sheet)`). Focus your review turns on semantic quality, AC mapping, Multi-Org isolation (`TC-18`), and depth (`DEPTH-01`..`DEPTH-05`, `TECH-01`..`TECH-02`).
2. Semantic checklist verification (`TC-12`..`TC-20`, `TC-26`, `DEPTH-01`..`DEPTH-05`, `TECH-01`..`TECH-02`): verify reuse/white-box table, SHA, realistic verifiable expected results (matching business logic / requirements, not contradicting `analysis.md`), and Pairwise + API coverage.
2b. Depth items (mandatory, D-WS-179; the set must find what the developer missed, not only follow the code):
   - `DEPTH-01`: every AC has at least one valid, one negative/error and one boundary or hard case (use plan.md Depth table, verify in the CSV).
   - `DEPTH-02`: the `hard` partition is present: cases that combine at least two dimensions (role/org x site, state order, concurrency, interruption, data extreme, time boundary, cross-module side effect), at least 4 different dimensions over the set when the task allows it.
   - `DEPTH-03`: every Coverage-model dimension marked applicable in analysis.md and every related area marked IN has a case.
   - `DEPTH-04`: every "Not handled by the code" item of analysis.md has a case that would expose it.
   - `DEPTH-05`: the set is not a mirror of the code paths only: at least one third of the cases come from business rules, AC or staging behaviour rather than from a code branch.
   - `TECH-01`: plan.md has the AC x technique matrix; every AC uses at least one black-box technique (EP / BVA / Decision Table / State Transition / Pairwise) and, when the diff touches it, a White-Box Gap case; a rule with 3+ factors has a Pairwise set that covers every pair (check 3 pairs yourself).
   - `TECH-02`: API cases (Expected Result "The API should return") cover, where the endpoint has them: authorized answer, no token / wrong role (401/403), invalid input (4xx, never 5xx), and Multi-Organization isolation; each is in the `api` lane of lanes.json unless it needs a page.
   Add 3 cases you would add yourself if you were trying to break this feature; if any of them is not covered, `DEPTH-02` or `DEPTH-04` FAILs with that case in the Fix list.
3. Write `outputs/reports/{{ID}}/review-cases.md`: first line exactly `VERDICT: PASS` (100% of the applicable mandatory items pass, `DEPTH-01..05` and `TECH-01..02` included) or `VERDICT: FAIL`, then the item table (`TC-01`..`TC-26`, `DEPTH-01`..`DEPTH-05`, `TECH-01`..`TECH-02`), then `## Fix list` (one line per required fix, with case numbers and target file) when FAIL.

Outputs: `outputs/reports/{{ID}}/review-cases.md`, `{{STATUS_FILE}}` (write `DONE` even when the verdict is FAIL; the verdict is read from the file).
