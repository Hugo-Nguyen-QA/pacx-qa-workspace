## Job: scan (MODE LEAD, read-only) - find unfinished tasks and cases Ready for Retest
Rule files: `rules/04-operations-access.md` (Trello read), `rules/12-workspace-links.md` (Sheet). Links: `config/links.md`. Read only; write nothing except the output file.
Known bot tasks (from the bot state): {{KNOWN_TASKS}}

Steps
1. Read `project/knowledge/task-index.md`. Candidate tasks: rows in state INTERNAL_QA, ANALYZING, TEST_CASE_READY, TESTING, WAITING_FOR_FIX, RETEST, plus the known bot tasks above that are not finished.
2. Open the PACX-BMS board read-only in Claude in Chrome (never write, never the Trello MCP) and note which candidate cards are in the `Internal QA` list. A card that is not in `Internal QA` is skipped (Gate 1 belongs to Hugo).
3. For each candidate in WAITING_FOR_FIX or RETEST (or a known bot task in WAITING_FOR_FIX): open its Sheet tab `#<ID>` (Claude in Chrome, read by range or exported CSV) and list the case numbers whose Status is `Ready for Retest`.
4. Write `{{SCAN_FILE}}` exactly:
```json
{"generatedAt":"<ISO time>","resume":[{"id":"350","reason":"TESTING, card in Internal QA"}],"retest":[{"id":"341","cases":[3,7],"reason":"Ready for Retest: 3, 7"}],"skip":[{"id":"299","reason":"card in Done Development"}]}
```
   `resume`: unfinished tasks (not WAITING_FOR_FIX) whose card is in Internal QA. `retest`: WAITING_FOR_FIX/RETEST tasks with at least one `Ready for Retest` case and the card in Internal QA. Everything else goes to `skip` with the reason. Never guess a status: unreadable Sheet or board -> `skip` with the reason.

Outputs: `{{SCAN_FILE}}`, `{{STATUS_FILE}}`.
