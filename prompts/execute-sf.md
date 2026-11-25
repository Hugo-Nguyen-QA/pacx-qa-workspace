## Job: execute Storefront lane (MODE EXEC, playbook 04, pipeline-rules 0b Playwright lane) - runs IN PARALLEL with the Chrome lane
Rule file: `rules/07-execution-evidence.md`. Cases: ONLY numbers {{SF_CASES}} of `project/test-cases/{{ID}}.csv` (Hugo approved the set at Gate 2). Site {{SITE}}, Storefront URL in `config/staging-matrix.md`. Staging only.
You do NOT touch the Sheet, Drive, Admin Portal or Chrome: the Chrome lane publishes your results afterwards. Never `state-load`, `state-save`, cookies, storage or `run-code`.

Browser: playwright-cli session `pacx-{{SITE}}` on the persistent profile `{{PW_PROFILE}}` (pacx-auth-bot already signed the test account in there):
`playwright-cli -s=pacx-{{SITE}} open <storefront URL> --profile "{{PW_PROFILE}}"`, then `snapshot`, `find`, `click`, `fill`, `select`, `press`, `eval`, `screenshot --filename=...`, and `close` at the end.

Steps
0. Read files with `Read`/`Glob`/`Grep` ONLY (no `Bash` for `ls`, `cat`, `head`, `python`). Run `playwright-cli`, `node "{{AUTHBOT_CLI}}"`, and `node tools/check-evidence.js` directly as standalone `Bash` commands (no `cd`, `&&`, or `;` chaining).
1. Open the Storefront. If a case needs the signed-in state and you see the login button instead: `playwright-cli -s=pacx-{{SITE}} close`, run `node "{{AUTHBOT_CLI}}" signin --site {{SITE}} --profile "{{PW_PROFILE}}" --json` once, reopen. Still not signed in -> that case is `Pending` ("login wall in Playwright lane"). Never type a password or 2FA code yourself, except deliberately wrong values in a negative case.
2. When a Storefront case involves Mailinator verification, registration, change-password persistence, or multi-device logout isolation that cannot be safely performed inside one `playwright-cli` profile, delegate that action to `node "{{AUTHBOT_CLI}}" <change-password|verify-multi-device-logout|register-individual|register-corporate|mailinator-code|set-password> --site {{SITE}} --json` and verify the UI afterwards.
3. Run each listed case in order. One full-viewport screenshot per case to `outputs/evidence/{{ID}}/<No> (<n>).png`, then `node tools/check-evidence.js {{ID}} --stamp "outputs/evidence/{{ID}}/<No> (<n>).png" --case <No> --url <URL>`.
4. Card entry is not done in this lane: a case that needs payment is `Pending` ("payment case moved to the Chrome lane").
5. Write `outputs/reports/{{ID}}/execution-playwright.md`: per case No, Result Test (Pass/Fail/Blocked/Pending), Actual Result, URL, evidence file name, Note. Write `{{TASK_DIR}}\fails-sf.json`: `{"fails":[{"no":5,"title":"...","severity":"High"}]}` (empty array when none).

Outputs: `outputs/evidence/{{ID}}/` (Storefront cases), `outputs/reports/{{ID}}/execution-playwright.md`, `{{TASK_DIR}}\fails-sf.json`, `{{STATUS_FILE}}`.
