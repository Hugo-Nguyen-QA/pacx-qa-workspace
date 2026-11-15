## Job: retest execute, round {{ROUND}} (MODE EXEC, playbook 06) - uses the shared browser slot
Rule files: `rules/07-execution-evidence.md`, `rules/08-bugs-retest.md`, `rules/12-workspace-links.md`. Plan: `{{TASK_DIR}}\retest-r{{ROUND}}.json` and `outputs/reports/{{ID}}/retest-plan-r{{ROUND}}.md`. Only the cases listed in `rerun`, `neighbours` and `regression` (gap cases wait for Gate 2).
API-lane cases (listed under `api` in `{{TASK_DIR}}\lanes.json`) are retested with `node "{{AUTHBOT_CLI}}" api --site <SITE> --role <role> --requests <file> --task {{ID}} --json` exactly as in prompt `execute-api` (evidence `<No> (<n>) retest api.json`), not in the browser.

Steps
1. Verify that the fix commits are on staging (rules/07 "Before running"); a fix commit confirmed absent -> `BLOCKED: fix <sha> not deployed`.
2. Run the listed cases on tab `#{{ID}}` in order of the plan. Evidence per case named `<No> (<n>) retest.png`, uploaded to Drive `#{{ID}}` with a Proof chip; update Result Test, Actual Result, Status (a fixed case: Pass + Status per rules/08), Note `Retest round {{ROUND}}`. Delegate auth, password change/memory, Mailinator OTP, or multi-device logout checks to `node "{{AUTHBOT_CLI}}" <flow> --site {{SITE}} --json` whenever Claude hits Chrome or credential limits.
3. Write `outputs/reports/{{ID}}/retest-r{{ROUND}}.md` (per case before -> after, versions, data changes) and overwrite `{{TASK_DIR}}\fails.json` with the cases that are Fail NOW (the same shape as playbook 04; empty array when none).

Outputs: Sheet tab, Drive evidence, `outputs/evidence/{{ID}}/`, `outputs/reports/{{ID}}/retest-r{{ROUND}}.md`, `{{TASK_DIR}}\fails.json`, `{{STATUS_FILE}}`.
