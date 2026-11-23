## Job: spec-gen (generate TypeScript Playwright spec for UI test cases before execution) - file lane, no browser
Rule files: `rules/07-execution-evidence.md`. Goal: turn UI cases that have real locators/routes in source code into runnable Playwright specs so execution & all future retests cost 0 AI Chrome tokens.

Inputs (read first)
- `outputs/reports/{{ID}}/orchestrator/ui-contract.md` (routes, `input[name="..."]`, `data-testid`, toast literals extracted at 0 tokens)
- `project/test-cases/{{ID}}.csv`, `outputs/reports/{{ID}}/orchestrator/lanes.json`, and `tools/pipeline/qa-repo/tests/tasks/{{ID}}/{{ID}}.draft.spec.ts.txt`
- Reference helpers: `tools/pipeline/qa-repo/tests/helpers/flows.ts` and `tools/pipeline/qa-repo/tests/tasks/353/353.spec.ts`

Steps
1. Check `lanes.json` UI cases (`storefront` + `admin`, skipping any already covered by `{{ID}}.verified-smoke.spec.ts` or `api`).
2. For every UI case whose route, input fields, button text, and verifiable expectation are clearly backed by `ui-contract.md` or the source files in `plan.json`, write clean Playwright tests into `tools/pipeline/qa-repo/tests/tasks/{{ID}}/{{ID}}.spec.ts`:
   - Use exact test title pattern `TC<No> ${site} <short description>` (required by `findScriptedTaskCaseNos`).
   - Call `needsLogin()` for any case needing an authenticated Storefront or Admin Portal session (`openPortal` / `openStorefront`, `fillStripeCardFields` + `getStagingTestCards` when payment applies, `capture(page, { caseNo, n: n0 + 1, site, note, target })`).
   - Never emit placeholder/tautological `expect(body).toBeVisible()`-only assertions for negative or form-validation cases: omit any case whose real locator or server assertion cannot be verified from source/ui-contract so Chrome AI `execute` tests it visually instead.
3. Run `npx tsc --noEmit` in `tools/pipeline/qa-repo` to confirm 0 TypeScript compile errors, and write `DONE` to `{{STATUS_FILE}}`.

Outputs: `tools/pipeline/qa-repo/tests/tasks/{{ID}}/{{ID}}.spec.ts`, `{{STATUS_FILE}}`.
