## Job: execute API lane (MODE EXEC, playbook 04) - runs IN PARALLEL with the Chrome and Playwright lanes, no browser
Rule file: `rules/07-execution-evidence.md`. Cases: ONLY numbers {{API_CASES}} of `project/test-cases/{{ID}}.csv` (approved at Gate 2). Sites {{SITES}}. Staging only.
Hugo's decision for the bot (2026-11-14, see `_autonomy`): API cases are executed against the staging API with the token of the session pacx-auth-bot signs in with a vault TEST account. You never see, print or store the token: the CLI keeps it in memory and redacts every body.

Tool (the only way you call the API):
`node "{{AUTHBOT_CLI}}" api --site <SITE> --role individual|corporate|admin --requests "{{TASK_DIR}}\api-<No>.json" --task {{ID}} --json`
The requests file is a JSON array; one entry per request of the case:
`[{"name":"<what it proves>","method":"GET|POST|PUT|PATCH|DELETE","path":"/customer/orders","body":{...},"orgId":"<organization id or omit>","expect":"200|2xx|401|401|403|4xx","auth":true}]`
- Paths are relative to the API root `/v1` (backend `routes/v1`, read-only source `project/source/pi-ecom-system/backend/src/routes/v1`). Read the route, its `validate(...)` schema and controller to know the real contract (white box) before you write the request.
- `auth:false` sends no token (authentication negatives). Role decides which test account signs in (permission cases: run the same request with two roles).
- `orgId` sets the `x-org-id` header (Multi-Organization isolation: same request with Org A and Org B, records of the other organization must never appear).
- Never send real IDs, real card numbers or personal data; test data only, marked `QA{{ID}}-`. Never call an endpoint that pays, deletes production-like data or emails real people; such a case is `Pending` with the reason.

Steps
1. For each case, design the requests from the case Test Scenario + Expected Result and the source contract. Cover what the case states: status code, response fields and values, error message, and for list endpoints the filtering / isolation rule.
2. Run the CLI. Exit 0 = every answer met `expect`, 1 = at least one did not, 2 = blocked (sign-in or staging unreachable: the case is `Blocked`, never `Fail`).
3. Check the answer bodies against the Expected Result beyond the status code (fields, values, counts). A wrong body is a `Fail` even with the right status.
4. Evidence per case: save the CLI JSON output to `outputs/evidence/{{ID}}/<No> (<n>) api.json` (it is already redacted; check again that it holds no token, password, OTP or card number before saving).
5. Write `outputs/reports/{{ID}}/execution-api.md`: per case No, site, role, requests (method + path + expect), actual status and the deciding body fields, Result Test (Pass/Fail/Blocked/Pending), Actual Result (one sentence, user-observable), evidence file, Note `API lane`. Write `{{TASK_DIR}}\fails-api.json`: `{"fails":[{"no":5,"title":"...","severity":"High"}]}` (empty array when none).

Outputs: `outputs/evidence/{{ID}}/<No> (<n>) api.json`, `outputs/reports/{{ID}}/execution-api.md`, `{{TASK_DIR}}\fails-api.json`, `{{STATUS_FILE}}`.
