## Job: analyze-merge (MODE LEAD, playbook 02 finish)
Rule file: `rules/05-analysis.md`. Inputs: `outputs/reports/{{ID}}/card-summary.md`, `outputs/reports/{{ID}}/parts/analyze-<key>.md` for keys: {{MODULE_KEYS}}.

Steps
1. Read every part. Verify at least the 3 most important claims against the source yourself (agent results are drafts). Fix or flag wrong ones. Record the exact 7+ hex source commit SHA (`git -C project/source/pi-ecom-system rev-parse --short HEAD`) and commit count under test (`TC-20`).
2. Search existing cases: `project/test-cases/*.csv` and `project/knowledge/task-index.md` for same feature/module/API; classify REUSE / UPDATE / MERGE / NEW candidates. Read `project/knowledge/regression-map.md` and map regression groups (including `TC-18` Multi-Organization Corporate isolation vs Individual account regression when touching Orders, Invoices, Subscriptions/Payment history, or Credit).
3. Build the Adjacent-area map (grep + staging-matrix; IN/OUT with reason) per CLAUDE.md section 16 "Case order and API", and build the White-box coverage & gap table (`TC-13`: code path/validation/permission/error branch -> covered or gap + required test accounts/roles/data).
4. Write `outputs/reports/{{ID}}/analysis.md`: summary, source commit SHA + commit count (`TC-20`), AC traceability table (AC -> code -> staging check), flow chains, White-box coverage/gap table & required accounts/data (`TC-13`), requirement-vs-implementation mismatch table (`TC-20`), risks, QA Readiness (READY / READY WITH RISK / NEEDS CLARIFICATION / NOT READY), Adjacent-area map (`TC-17`), existing-case classification (`TC-12`), regression groups, assumptions.

Outputs: `outputs/reports/{{ID}}/analysis.md`, `{{STATUS_FILE}}`. If readiness is NOT READY write `BLOCKED: NOT READY - <why>` instead of DONE.
