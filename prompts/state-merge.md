## Job: state (shared-file writer; the orchestrator already holds the PACX LOCK for you)
Rule file: `rules/15-knowledge-upkeep.md`. This is the ONLY job allowed to touch shared files. Do not touch LOCK (the engine sets it FREE afterwards).

Steps
1. Read `outputs/reports/{{ID}}/report.md`, `execution.md`, `{{TASK_DIR}}\fails.json`, the status files in `{{TASK_DIR}}`.
2. Update the row of #{{ID}} in `project/knowledge/task-index.md` (new row if none): state (`WAITING_FOR_FIX` if any Fail, else `RELEASE_GATE`), Pass/Fail/Pending/Blocked counts, open bugs, today's date, report path. Edit that row only.
3. Append one line to `outputs/reports/_workspace/activity-log.md` (append-only), refresh `outputs/reports/_workspace/briefing.md` for this task, update `outputs/reports/_workspace/handoff.md` with the short state.
4. Lessons learned to Layer B files only if something new and non-obvious happened (`project/knowledge/qa-automation/lessons-learned.md`, dated).
5. Run `node tools/check-workspace.js` and report its result.

Outputs: only the files above and `{{STATUS_FILE}}`.
