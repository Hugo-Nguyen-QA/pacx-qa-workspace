## Job: review-cases (independent Reviewer, clean context) - file lane, no browser
You did not write these cases. Judge them only against the rules. Checklist: `tools/pipeline/reviewer-checklist.md` section 2 (test cases; mandatory items). Rule files: `rules/06-test-cases.md`, `project/knowledge/test-case-style-guide.md`.
Inputs (read only these): `project/test-cases/{{ID}}.csv`, `outputs/reports/{{ID}}/analysis.md`, `outputs/reports/{{ID}}/card-summary.md`, `outputs/reports/{{ID}}/cases-notes.md`.

Steps
1. Go through every mandatory item of checklist section 2 (skip items that need the Sheet or Drive: mark them `DEFERRED (Sheet)`). Per item: PASS / FAIL with the case numbers and one line of reason.
2. Also check: every AC is covered (traceability), technique named per case, order (preconditions/valid -> special -> error -> related at most about 1/3), Expected Result from the user's view, no duplicates, controlled values only, full navigation path.
3. Write `outputs/reports/{{ID}}/review-cases.md`: first line exactly `VERDICT: PASS` (100% of the mandatory items that apply) or `VERDICT: FAIL`, then the item table, then `## Fix list` (one line per required fix, with case numbers) when FAIL.

Outputs: `outputs/reports/{{ID}}/review-cases.md`, `{{STATUS_FILE}}` (write `DONE` even when the verdict is FAIL; the verdict is read from the file).
