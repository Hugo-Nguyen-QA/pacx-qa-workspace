## Job: plan (MODE LEAD) - Gate 1 check, then split the task into independent analysis modules
Rule file: `rules/05-analysis.md`. Also read `project/knowledge/task-index.md` row for #{{ID}}, `config/staging-matrix.md`, `config/links.md`.

Steps
0. Gate 1 (D-WS-142): open the PACX-BMS board read-only in Claude in Chrome (board URL in `config/links.md`; never write to Trello, never the Trello MCP). Find card #{{ID}} and the list it is in. If it is NOT in the `Internal QA` list write `BLOCKED: Gate 1 - card #{{ID}} is in "<list name>", not Internal QA (Hugo drags it)` and stop. If the board cannot be read write `BLOCKED: Trello not readable (<reason>)` and stop. Never assume Gate 1 passed.
1. Read card #{{ID}} (open the card URL, wait 3 s, read description AND checklist with `find`/`read_page`; `get_page_text` alone misses checklist items) and save title, URL, list, description, checklist to `outputs/reports/{{ID}}/card.md`.
2. Find the changed source for the feature (grep + Read in `project/source/pi-ecom-system`, read-only; only `git -C project/source/pi-ecom-system log/diff/show` style read commands).
3. Split the feature into 2 to 6 independent modules/flows (for example: backend endpoint, portal screen, storefront screen, permissions, emails/notifications, data/migration). Each module must be readable by one agent without the others.
4. Write `{{TASK_DIR}}\plan.json` exactly in this shape:
```json
{"task":"{{ID}}","site":"{{SITE}}","summary":"<2 sentences>","touchesAuthPayment":false,"modules":[{"key":"short-kebab-key","title":"...","paths":["relative/source/path"],"focus":"what to trace: flow chain, validations, permissions, callers"}]}
```
   `key` is lowercase letters, digits and hyphens only. At most 6 modules. `touchesAuthPayment` is true when the change or the AC touches login, 2FA, registration, cart, checkout, payment, Stripe or Xendit (then the auth/payment smoke of pacx-auth-bot is added to regression).
5. Also write `outputs/reports/{{ID}}/card-summary.md`: Trello list (Gate 1 evidence), scope, AC as written (quote), sites, unknowns.

Outputs: `outputs/reports/{{ID}}/card.md`, `{{TASK_DIR}}\plan.json`, `outputs/reports/{{ID}}/card-summary.md`, `{{STATUS_FILE}}`.
