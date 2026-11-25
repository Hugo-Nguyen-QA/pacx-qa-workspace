## Job: retest execute, round {{ROUND}} (MODE EXEC, playbook 06) - uses the shared browser slot
Rule files: `rules/07-execution-evidence.md`, `rules/08-bugs-retest.md`, `rules/12-workspace-links.md`. Plan: `{{TASK_DIR}}\retest-r{{ROUND}}.json` and `outputs/reports/{{ID}}/retest-plan-r{{ROUND}}.md`. Only the cases listed in `rerun`, `neighbours` and `regression` (gap cases wait for Gate 2).
API-lane cases (listed under `api` in `{{TASK_DIR}}\lanes.json`) are retested with `node "{{AUTHBOT_CLI}}" api --site <SITE> --role <role> --requests <file> --task {{ID}} --json` exactly as in prompt `execute-api` (evidence `<No> (<n>) retest api.json`), not in the browser.

Steps
1. Verify that the fix commits are on staging (rules/07 "Before running"); a fix commit confirmed absent -> `BLOCKED: fix <sha> not deployed`.
2. Run the listed cases on tab `#{{ID}}` in order of the plan. Save evidence per case named `<No> (<n>) retest.png` (or `<No> (<n>).png` when instructed for gap rounds) via Claude in Chrome `computer` (`action: "screenshot"`, **`save_to_disk: true`**) -> `node tools/save-evidence.js {{ID}} "<temp_image_path>" "<No> (<n>) retest.png"` -> `node tools/check-evidence.js {{ID}} --stamp ...`.
   - When instructed that `retest-publish` / `gap-publish` owns Drive/Sheet: skip Drive uploads and Sheet edits in Chrome; instead save local PNGs, write the requested admin execution markdown table (`| No | Result | Actual Result | Evidence | Note |`) and `{{TASK_DIR}}\fails-admin.json`.
   - Otherwise: upload to Drive `#{{ID}}` with a Proof chip and update Result Test, Actual Result, Status, Note `Retest round {{ROUND}}`. Delegate auth, password change/memory, Mailinator OTP, or multi-device logout checks to `node "{{AUTHBOT_CLI}}" <flow> --site {{SITE}} --json` whenever Claude hits Chrome or credential limits.
3. Write `outputs/reports/{{ID}}/retest-r{{ROUND}}.md` (when not delegated to publish) and `fails.json` / `fails-admin.json` with the cases that are Fail NOW (empty array when none).

Outputs: Sheet tab, Drive evidence, `outputs/evidence/{{ID}}/`, `outputs/reports/{{ID}}/retest-r{{ROUND}}.md`, `{{TASK_DIR}}\fails.json`, `{{STATUS_FILE}}`.
