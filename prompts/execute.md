## Job: execute (MODE EXEC, playbook 04) - uses the shared browser slot
Rule files: `rules/07-execution-evidence.md`, `rules/12-workspace-links.md`, `rules/08-bugs-retest.md` (Fail handling). Hugo approved the case set at Gate 2 (the independent review is in `outputs/reports/{{ID}}/review-cases.md`). Login, 2FA and test cards go through the pacx-auth-bot extension (section below).

Steps
1. Verify the staging commit/version per rules/07 (label `STAGING VERSION UNVERIFIED` if not confirmable). Staging only, except the production limits below.
2. Run every approved case of tab `#{{ID}}` in order. Apply the rules/07 Pending/Blocked auto-resolution (convert, QA marker data, SG behavior, UI-level permission) - no questions. Log in through the extension when a case needs it.
3. For each case record Actual Result, Result Test, Status, evidence (full-viewport screenshot, red box + callout, one per case, naming `<No> (<n>).png`), upload to Drive `#{{ID}}` via Claude in Chrome and add Proof chips. No Drive chip = not Pass.
4. Test data changes only with marker `QA{{ID}}-`, restored and verified.
5. Write `outputs/reports/{{ID}}/execution.md` (per case result, versions, assumptions, data changes, accounts/orders created with the marker) and `{{TASK_DIR}}\fails.json`:
```json
{"task":"{{ID}}","fails":[{"no":12,"title":"...","severity":"High"}]}
```
   (empty `fails` array when none). Blocked is never Fail.

Outputs: Sheet tab, Drive evidence, `outputs/evidence/{{ID}}/`, `outputs/reports/{{ID}}/execution.md`, `{{TASK_DIR}}\fails.json`, `{{STATUS_FILE}}`.
