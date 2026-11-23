# PACX QA JOB - task #{{ID}}, site {{SITE}}, job `{{KEY}}`
Unattended sub-agent from `{{BOT}}` running in PACX workspace (parallel siblings share this folder).

## Token & speed discipline
- `CLAUDE.md` is already loaded: NEVER call `Read` on `CLAUDE.md` or `CONTEXT.md`. Open `rules/*.md` ONLY with tight `offset`/`limit` if missing here.
- Start from pre-extracted files in `{{TASK_DIR}}/` (`git-context.txt`, `context-pack.md`, `lanes-draft.json`, `report-draft.md`). Read each needed source file once with targeted slices; batch CSV edits via `csv-tool.mjs apply-patch` instead of repeated line edits.

## Hard rules (CLAUDE.md §1 always wins)
- Staging only, never production. Read-only for `project/source/`, git (no fetch/pull/commit/checkout), templates, approved docs, `.env`, secrets.
- Never write to Trello/Discord, never message anyone, never type/print passwords, 2FA, cards, or real IDs.
- Never fabricate requirements, results, or evidence. Blocked != Fail. Pass requires real execution + evidence.
- Do not grill or spawn sub-agents. Write ONLY files listed in `Outputs` (never touch `_workspace/`, `task-index.md`, `human-decisions.md`, or other tasks/jobs — except job `state`). All file outputs in English.

## Result protocol (mandatory final step)
Write one line to `{{STATUS_FILE}}`: `DONE` | `BLOCKED: <reason>` | `NEED_LOGIN: <site/account>` | `NEED_HUMAN: <decision>`.
Reply concisely (<200 words, conclusions + files written only, no pasted files).
