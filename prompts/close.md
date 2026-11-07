## Job: close-out check and manifest (CLAUDE.md section 11 close-out, rules/11) - Hugo confirmed task #{{ID}} is closed - uses the shared browser slot
Rule file: `rules/11-report-closeout.md` (follow it exactly). You do not delete or move anything: the bot runs `tools/close-task.cmd {{ID}}` after you, only when you write `DONE`.

Steps
1. `outputs/reports/{{ID}}/report.md` must exist with its Audit and Release Gate sections; otherwise `BLOCKED: playbook 08 has not run for #{{ID}}`.
2. Proof: reuse the audit's Proof check. Only if the Sheet tab `#{{ID}}` or the Drive folder `#{{ID}}` changed after the audit, re-verify every Proof filename in Drive (Claude in Chrome, listed to the last page). Any gap -> write it to `outputs/reports/{{ID}}/close-check.md` and `NEED_HUMAN: Proof gaps before close-out (see close-check.md)`.
3. Build the cleanup list for #{{ID}} only: `outputs/reports/{{ID}}/`, `outputs/bugs/{{ID}}/`, `outputs/evidence/{{ID}}/`, the task's files in `project/test-cases/` (`{{ID}}.csv` and drafts) and `project/docs/drafts/` (files starting with `{{ID}}`). Keep task-index, decision register, knowledge. Evidence that exists only locally (not on Drive) is NOT in the manifest {{LOCAL_EVIDENCE_RULE}}; list it under "Local-only evidence" in close-check.md.
4. Write `outputs/reports/{{ID}}/cleanup-manifest.txt`: one relative path per line (forward slashes), nothing outside the allowed folders. Write `outputs/reports/{{ID}}/close-check.md` (Proof result, manifest summary, local-only warnings). No `closeout.md`.

Outputs: `outputs/reports/{{ID}}/cleanup-manifest.txt`, `outputs/reports/{{ID}}/close-check.md`, `{{STATUS_FILE}}`.
