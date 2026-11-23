## Job: fast consolidated analysis (MODE LEAD - single-pass)
You are replacing `plan` + `analyze-workers` + `analyze-merge` in ONE fast, high-precision pass.
Inputs: `outputs/reports/{{ID}}/card.md`, `{{TASK_DIR}}/git-context.txt`, and `{{TASK_DIR}}/context-pack.md` (already extracted at 0 tokens). Read `project/knowledge/task-index.md` row for `#{{ID}}` and `config/staging-matrix.md` briefly if needed.

Steps
1. Check `card.md` and `git-context.txt` (SHA, commit count, changed files). Verify the primary changed backend/frontend files in `project/source/pi-ecom-system` directly (read-only) along with callers, validations, permissions, and error paths. Do NOT do broad full-repo searches outside `context-pack.md` unless a caller path is clearly missing.
2. Write `outputs/reports/{{ID}}/card-summary.md`: Trello list & checklist status, exact 7+ hex SHA + commit count (`TC-20`), concise AC list, Multi-Org Corporate vs Individual scope (`TC-18`), site list (`{{SITE}}`), unknowns resolved directly from code/docs.
3. Write `{{TASK_DIR}}/plan.json` (valid JSON, 1-2 cohesive modules):
```json
{"task":"{{ID}}","site":"{{SITE}}","summary":"<2 sentences>","touchesAuthPayment":false,"modules":[{"key":"core-flow","title":"...","paths":["..."],"focus":"..."}]}
```
Set `touchesAuthPayment` true only if login, 2FA, registration, cart, checkout, payment, Stripe, or Xendit is touched.
4. Write `outputs/reports/{{ID}}/analysis.md`:
   - Summary + source commit SHA & commit count (`TC-20`)
   - QA Readiness (`READY` / `READY WITH RISK` / `NEEDS CLARIFICATION` / `NOT READY`; if `NOT READY`, write `BLOCKED: NOT READY - <why>` to `{{STATUS_FILE}}`)
   - AC traceability table (AC -> code/line -> staging implication), validations, permissions, error branches, mismatches (`M1..`), risks
   - Adjacent-area map (`IN`/`OUT` with short reason) & Coverage model (`roles/org`, `sites`, `state order`, `boundaries`, `negative`, `not handled by code` + >=5 concise hard-case ideas).
   - Self-decide minor behavior questions directly in `analysis.md` using source + `docs/` + QA standards instead of leaving open questions unless product scope is genuinely ambiguous.

Outputs: `outputs/reports/{{ID}}/card-summary.md`, `{{TASK_DIR}}/plan.json`, `outputs/reports/{{ID}}/analysis.md`, `{{STATUS_FILE}}`.
