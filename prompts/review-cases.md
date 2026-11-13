## Job: review-cases (independent Reviewer, clean context) - file lane, no browser
You did not write these cases. Judge them only against the rules. Checklist: `tools/pipeline/reviewer-checklist.md` section 2 (`TC-01`..`TC-26`; mandatory items). Rule files: `rules/06-test-cases.md`, `project/knowledge/test-case-style-guide.md`.
Inputs (read only these): `project/test-cases/{{ID}}.csv`, `outputs/reports/{{ID}}/analysis.md`, `outputs/reports/{{ID}}/card-summary.md`, `outputs/reports/{{ID}}/plan.md`.

Steps
1. Go through every mandatory item of `tools/pipeline/reviewer-checklist.md` section 2 (`TC-01`..`TC-26`; mark Sheet-only items `TC-01..03`, `TC-22..25` as `DEFERRED (Sheet)` since the Sheet tab is written after this review). Per item: PASS / FAIL / `DEFERRED (Sheet)` with the case numbers and one line of reason.
2. Specifically verify: `TC-04` (12 columns), `TC-05` (sequential `1..N`), `TC-06` (controlled values; `Severity` set on `Pending`/`Fail` rows and blank on `Pass`), `TC-07` (`"Validate ..."` and `"The system should ..."` / `"The API should return ..."`), `TC-08` (1-2 sentence narrative scenario without `Precondition:/Steps:/Verify:` labels or numbered lists), `TC-09` (no real PII), `TC-10` (no internal tags in cells), `TC-11` (`Backend Function` cases first), `TC-12`..`TC-17` (existing-case reuse, white-box coverage, category order, named techniques, no duplicates, adjacent scope <= 1/3), `TC-18` (Multi-Org corporate + Individual regression if applicable), `TC-20` (7+ hex source commit SHA in `analysis.md`), `TC-26` (`outputs/reports/{{ID}}/plan.md` complete).
2b. Depth items (mandatory, D-WS-179; the set must find what the developer missed, not only follow the code):
   - `DEPTH-01`: every AC has at least one valid, one negative/error and one boundary or hard case (use plan.md Depth table, verify in the CSV).
   - `DEPTH-02`: the `hard` partition is present: cases that combine at least two dimensions (role/org x site, state order, concurrency, interruption, data extreme, time boundary, cross-module side effect), at least 4 different dimensions over the set when the task allows it.
   - `DEPTH-03`: every Coverage-model dimension marked applicable in analysis.md and every related area marked IN has a case.
   - `DEPTH-04`: every "Not handled by the code" item of analysis.md has a case that would expose it.
   - `DEPTH-05`: the set is not a mirror of the code paths only: at least one third of the cases come from business rules, AC or staging behaviour rather than from a code branch.
   Add 3 cases you would add yourself if you were trying to break this feature; if any of them is not covered, `DEPTH-02` or `DEPTH-04` FAILs with that case in the Fix list.
3. Write `outputs/reports/{{ID}}/review-cases.md`: first line exactly `VERDICT: PASS` (100% of the applicable mandatory items pass, `DEPTH-01..05` included) or `VERDICT: FAIL`, then the item table (`TC-01`..`TC-26`, `DEPTH-01`..`DEPTH-05`), then `## Fix list` (one line per required fix, with case numbers and target file) when FAIL.

Outputs: `outputs/reports/{{ID}}/review-cases.md`, `{{STATUS_FILE}}` (write `DONE` even when the verdict is FAIL; the verdict is read from the file).
