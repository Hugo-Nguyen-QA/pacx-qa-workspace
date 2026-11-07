# Proposed PACX rule changes (for Hugo to apply)

Nothing here has been written into `S:\JOB\PACX\PACX`. Each block names the target file and gives the exact text. Apply only the blocks you accept (CLAUDE.md section 16 "Process changes"). Dates are Asia/Saigon. Replace `D-WS-xxx` with the next free numbers in `config/human-decisions.md`.

## 1. `config/human-decisions.md` - new decision rows (append)

| ID | Date | Decision | Changes |
|---|---|---|---|
| D-WS-xxx | 2026-11-07 | PACX QA Bot (`S:\pacx-qa-workspace`) is a Claude Code executor that runs playbooks 02-08 and 06 for one or many tasks in parallel sub agents (claude or gemini per job, gemini read-only). It checks Gate 1 itself (card must be in Internal QA), never skips Gate 2 or Gate 5, writes shared workspace files only in its `state` job under the LOCK (`HELD \| Claude \| ... \| bot ...`). `bot watch` scans every 30 min Mon-Fri 08:00-18:00 for unfinished tasks and cases "Ready for Retest" and skips a round while another session holds the LOCK. | CLAUDE.md section 4, section 16 rows "Roles and lock", "Automation", "Subagents" |
| D-WS-xxx | 2026-11-07 | Login, 2FA and card entry on staging are done by the pacx-auth-bot extension (profile PACX-QA) or the pacx-auth-bot CLI, never typed by Claude; Claude never reads or prints the values. Exceptions to section 16 "Login and secrets": staging test accounts and their TOTP from the fa-job vault; Hugo still logs in to GitHub and Google. | CLAUDE.md section 16 "Login and secrets" |
| D-WS-xxx | 2026-11-07 | Purchases on staging need no per-task approval: always allowed when Stripe/Xendit is confirmed in test mode, with the official test cards only (extension first, Claude may type the public test card numbers as fallback); test mode not confirmed -> Pending. Real cards and real NRIC/ACRA never. Registration BRN: random value in the accepted format (1-50 letters, digits, hyphens). | CLAUDE.md section 16 "Purchases"; rules/07 "Test purchases" |
| D-WS-xxx | 2026-11-07 | Production: besides the health check and crawl (D-WS-37, D-WS-74), UI scan, login only with accounts Hugo tagged production in the vault (issuer contains PROD), add to cart and remove it again (cart verified empty). Never checkout, card, Pay, registration, other forms or data changes. | CLAUDE.md section 1 (production bullet), section 16 "Production health check" |

## 2. `CLAUDE.md` section 1 - production bullet (replace the sentence that starts "Touch **production** in any way")

> - Touch **production** in any way except: the scheduled health check and GET crawl (D-WS-37, D-WS-74), and (D-WS-xxx) UI scan, login with accounts Hugo tagged production in the vault, add to cart then remove it again. No checkout, card, Pay, registration, other forms, data changes or real customer data.

## 3. `CLAUDE.md` section 16 - replace these rows

| Topic | Rule | Detail |
|---|---|---|
| Login and secrets | Claude never types, reads or asks for passwords, 2FA codes, card numbers or government IDs. On staging the pacx-auth-bot extension (profile PACX-QA, `PACX_CMD_*` commands) or its CLI fills login, 2FA and test cards; Hugo logs in himself only to GitHub, Google and anything the extension cannot do. Credentials pasted in chat are not used. | section 7, D-WS-85, D-WS-xxx |
| Purchases | Staging purchases are always allowed (no per-task approval) when the gateway is confirmed in test mode and only with official test cards; otherwise Pending. Real cards and real NRIC/ACRA never. | section 7, D-WS-105, D-WS-xxx |
| Automation | Morning run as before (D-WS-42). The PACX QA Bot (`S:\pacx-qa-workspace`, `bot run/auto/watch`) chains the playbooks between gates for many tasks in parallel and retests cases "Ready for Retest" by itself. Gates never skipped. | section 4, D-WS-31, D-WS-42, D-WS-xxx |

## 4. `rules/04-operations-access.md` - add under "Roles and write lock"

> **PACX QA Bot (D-WS-xxx).** `S:\pacx-qa-workspace\bot.mjs` is a Claude Code executor. Its sub agents write only their own task files; the `state` job alone writes task-index, activity log, briefing and handoff, while the bot holds the LOCK as `HELD | Claude | <time> | bot state-merge #<ID>`. A human session that sees a bot LOCK treats it like any other HELD lock. `bot status` shows what the bot is running; `bot stop <ID>` halts a task.

## 5. `.claude/commands/qa-bot.md` - new command (Hugo creates the file; remote tools cannot write `.claude/`)

```markdown
---
description: Run the PACX QA Bot (S:\pacx-qa-workspace) - status, run, auto, approve
---
Arguments: $ARGUMENTS (for example `status`, `run 350`, `auto`, `approve 350 gate2`).
Run in a shell: `node S:\pacx-qa-workspace\bot.mjs $ARGUMENTS` and report the summary to Hugo in Vietnamese.
Never pass `approve` unless Hugo typed it himself in this message.
```
