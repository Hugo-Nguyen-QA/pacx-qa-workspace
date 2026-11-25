## Job: execute (MODE EXEC, playbook 04) - uses the shared browser slot
Rule files: `rules/07-execution-evidence.md`, `rules/12-workspace-links.md`, `rules/08-bugs-retest.md` (Fail handling). Hugo approved the case set at Gate 2 (the independent review is in `outputs/reports/{{ID}}/review-cases.md`). Login, 2FA and test cards go through the pacx-auth-bot extension (section below).

Steps
1. Pre-run environment & staging commit check (`EV-01`, rules/07): verify the staging site is reachable and check the deployed version/commit against `outputs/reports/{{ID}}/analysis.md` (record `Pre-run check: VERIFIED` or `STAGING VERSION UNVERIFIED (<reason>)` in `outputs/reports/{{ID}}/execution.md`). Staging only, except the production limits below.
2. Run every approved case of tab `#{{ID}}` in order. Apply the rules/07 Pending/Blocked auto-resolution (convert, QA marker data, SG behavior, UI-level permission) - no questions. Log in through the extension when a case needs it. Whenever Claude hits its hard limits (2FA/QR enroll, password change/remembering, Mailinator verification lookup, multi-device session invalidation, or auth failure recovery), invoke `node "{{AUTHBOT_CLI}}" <command> --site {{SITE}} --json` (per `_auth.md`) instead of leaving the case Pending/Blocked.
3. For each case (`EV-02`..`EV-17`):
   - Take one full-viewport screenshot (`>= 800x450`, PNG > 10 KB) with red border box + callout (`D-341-05`) using Claude in Chrome `computer` (`action: "screenshot"`, **`save_to_disk: true`** so it returns the saved file path on disk), copy it immediately with `node tools/save-evidence.js {{ID}} "<temp_image_path>" "<No> (<n>).png"` (single command, no `&&`/`mkdir`/`cp`), and stamp it with `node tools/check-evidence.js {{ID}} --stamp "outputs/evidence/{{ID}}/<No> (<n>).png" --case <No> --url <URL>`.
   - When instructed by `## Lane split` that `execute-publish` owns Drive/Sheet, skip Drive uploads, `drive-listing.txt`, and Sheet edits in this job; instead save the local PNG captures, write `outputs/reports/{{ID}}/execution-admin.md` with table `| No | Result | Actual Result | Evidence | Note |`, and write `{{TASK_DIR}}\fails-admin.json`.
   - Otherwise, upload the screenshot to Drive folder `#{{ID}}` via Claude in Chrome and insert the Google Drive smart chip in the `Proof` column (`EV-11`..`EV-12`), update the Sheet row + mirror to `project/test-cases/{{ID}}.csv`:
     - If `Pass`: `Result Test = Pass`, `Severity = ` (blank per `TC-06`), `Actual Result` concrete observation (`EV-15`), `Browser/Device = Chrome (Desktop)`, `Status = Closed`, `Proof = <No> (<n>).png` chip.
     - If `Fail`: `Result Test = Fail`, `Severity` set (`Critical|High|Medium|Low`), `Actual Result` detailed bug-worthy observation (`EV-16`), `Browser/Device = Chrome (Desktop)`, `Status = Open`, `Proof = <No> (<n>).png` chip.
     - `Blocked` is NEVER marked `Fail` (`EV-17`).
4. When updating Drive/Sheet directly (not handled by `execute-publish`), save the Drive folder `#{{ID}}` file listing (scrolled to the last page) to `outputs/evidence/{{ID}}/drive-listing.txt` (`EV-12`), and run `node tools/check-evidence.js {{ID}} --cases project/test-cases/{{ID}}.csv --drive outputs/evidence/{{ID}}/drive-listing.txt` to self-verify before finishing.
5. Test data hygiene (`EV-20`): create/modify test data only with marker `QA{{ID}}-`, restore afterward, and record either `"no data changed"` or `"restored + verified after reload"` in `outputs/reports/{{ID}}/execution.md`.
6. Write `outputs/reports/{{ID}}/execution.md` (pre-run check status, per-case result, versions, assumptions, data changes/restoration, accounts/orders created with the `QA{{ID}}-` marker) and `{{TASK_DIR}}\fails.json`:
```json
{"task":"{{ID}}","fails":[{"no":12,"title":"...","severity":"High"}]}
```
   (empty `fails` array when none). Blocked is never Fail.

Outputs: Sheet tab, Drive evidence, `outputs/evidence/{{ID}}/`, `outputs/reports/{{ID}}/execution.md`, `{{TASK_DIR}}\fails.json`, `{{STATUS_FILE}}`.
