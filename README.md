# PACX QA Bot

Runs the PACX QA process of `S:\JOB\PACX\PACX` for one or many Trello task IDs, with parallel sub agents and parallel sessions. Every AI job is one headless CLI process with a fresh context (Claude or Gemini, chosen in the AI module). Login, 2FA and test cards go through **pacx-auth-bot** (`S:\pacx-auth-bot`). Zero npm dependencies (Node + Claude CLI; Gemini CLI optional).

The bot does not replace the rulebook: every job runs with cwd = the PACX folder, reads `CLAUDE.md`, `CONTEXT.md` and the rule file of its playbook. It never writes PACX source, git, Trello or Discord. Proposed rule changes for PACX are in `docs/pacx-rule-proposals.md` (Hugo applies them).

## One-time setup (Hugo)
1. **Extension in PACX-QA:** in the Chrome profile `PACX-QA` open `chrome://extensions`, turn on Developer mode, "Load unpacked" -> `S:\pacx-auth-bot\chrome-extension`. In the profile `Job` (Default) remove the extension.
2. **Vault PIN:** set the user environment variable `PACX_VAULT_PIN` (Windows: Settings > System > About > Advanced system settings > Environment Variables), then restart the auth-bot daemon (`S:\pacx-auth-bot\start-bot.bat`). Optional: enter the PIN once in the extension popup ("Lưu PIN") so 2FA keeps working when the daemon is off.
3. **Gemini (optional):** run `gemini` once in a terminal and sign in with Google; then `bot ai test`.
4. **Production accounts (optional):** add them in the fa-job vault with `PROD` in the issuer (e.g. `PacX - PROD ST SG`); the extension refuses any other account on production.
5. `bot doctor` must show no MISSING line.

## Quick start
```
cd S:\pacx-qa-workspace
bot doctor                          # PACX files, CLIs, auth-bot build, prompts, who runs each job
bot run 350                         # one task (card must be in Internal QA: Gate 1 is checked)
bot run 350 351 352 --site SG       # several tasks in one session (shared limits)
bot launch 350 351                  # one console window = one parallel session per task
bot auto                            # scan once: resume unfinished tasks, retest cases "Ready for Retest"
watch.cmd                           # auto every 30 min, Mon-Fri 08:00-18:00 (Asia/Saigon)
dashboard.cmd                       # live dashboard http://127.0.0.1:3900 (also served by watch.cmd)
bot status                          # tasks, state, retest round, slots, PACX LOCK, cost
bot doc 350 "4.3 Domain renewal"    # playbook 07 on the section Hugo assigns (task at Gate 5, all Pass)
bot close 350                       # close-out after Hugo confirms: Proof check, manifest, tools/close-task.cmd, CLOSED
bot approve 350 gate2               # after Hugo reviewed Sheet tab #350
bot approve 350 gap                 # after Hugo reviewed new gap cases from a retest
bot approve 350 review              # accept a failed independent review and continue
bot stop 350 | bot reset 350 cases  # kill running jobs | redo jobs whose key starts with "cases"
```
Self-test with fake CLIs (no tokens, PACX untouched): `test\selftest.cmd`.

## Pipeline per task
| Stage | Jobs (parallel inside a stage) | Default AI | Output |
|---|---|---|---|
| plan | Gate 1 check (card in Internal QA, read-only), card read, module split | claude:opus, browser | `card.md`, `plan.json`, `card-summary.md` |
| analyze | 1 per module (2-6) -> merge | opus | `analysis.md` |
| cases | valid, special, related, api -> merge | opus | `project/test-cases/<ID>.csv` |
| review-cases | independent Reviewer (`reviewer-checklist.md` section 2); FAIL -> one fix round -> re-review; 2nd FAIL = REVIEW_FAILED | sonnet | `review-cases.md` |
| sheet | write tab `#<ID>` | sonnet, browser | Sheet |
| GATE 2 | Hugo | - | `bot approve <ID> gate2` |
| execute | preflight (no VPN -> BLOCKED); hybrid lanes when `lanes.json` has Storefront cases: Playwright lane (`execute-sf`, profile signed in by pacx-auth-bot) **in parallel with** the Chrome lane (Admin cases), then `execute-publish` puts the Storefront captures on Drive and the Sheet; login/2FA/cards via the extension | sonnet, browser + playwright | `execution.md`, `execution-playwright.md`, evidence, `fails.json` |
| review-results (+ auth-smoke) | Reviewer section 3; when `plan.touchesAuthPayment`: pacx-auth-bot CLI smoke (login, registration, purchase) | sonnet + CLI | `review-results.md`, `auth-smoke.json` |
| bugs + audit | 1 per Fail + audit | sonnet | `outputs/bugs/<ID>/`, `report.md` |
| state | under the PACX LOCK | sonnet | task-index, activity-log, briefing, handoff |
| WAITING_FOR_FIX / GATE 5 | Hugo sends bugs / decides release | - | - |

**Retest (playbook 06), automatic:** `auto`/`watch` sees a WAITING_FOR_FIX task with cases `Ready for Retest` on the Sheet -> round N: `retest-plan` (fix diff, rerun + neighbours + regression, gap cases) -> `retest-execute` -> review-results (+ auth-smoke) -> bugs + audit -> state. New gap cases are written to the tab and stop at WAITING_GATE2_GAP until `bot approve <ID> gap`; then only those run.

**Documentation (playbook 07):** `bot doc <ID> "<section>"` = Hugo's assignment of that scope. Refused unless the task is at Gate 5 with no Fail; the job (always claude:opus) re-checks that every case is Pass, edits the official Doc directly, writes `project/docs/drafts/<ID>-doc-change-record.md` and `doc-report.md` ("please review the Doc and reply"). The task state does not change.

**Close-out (rules/11):** `bot close <ID>` only after Hugo confirms the task is closed. Needs `report.md` with Audit + Release Gate; an agent re-checks Proof when needed and writes `cleanup-manifest.txt` + `close-check.md` (local-only evidence listed, not moved unless `--include-local-evidence`); the bot runs `tools\close-task.cmd <ID> -WhatIf`, then `tools\close-task.cmd <ID>` (moves to `_to_delete/<ID>/`, never deletes); the state job sets the task-index row to CLOSED under the LOCK. Hugo deletes `_to_delete/<ID>/` himself.

## Live dashboard (`lib/dashboard.mjs`)
`dashboard.cmd` (or `bot dashboard [--port 3900] [--no-open]`; `watch.cmd` serves it too) opens http://127.0.0.1:3900 (local only, refresh every 3 s):
- **3D Virtual QA Office (10 Roles):** interactive Three.js 3D command center with articulated 3D human figures and workstations for **QA Lead (Hugo)**, **Planner & Scanner**, **Code Analyst**, **Test Designer**, **Independent Reviewer**, **Test Executor**, **Bug & Auditor**, **State & Doc Scribe**, plus companion bots **PACX Auth & Payment Bot** (`S:\pacx-auth-bot` `:3888` + Vault/CLI/Extension) and **Trello-Claude Bot** (`S:\trello-claude-bot` `:3000` + card/debounce state). Characters type at glowing dual monitors when `WORKING`, raise a hand when `QUEUED`, and relax when `IDLE`; includes camera presets, click-to-inspect role details, and a **Demo Mode** toggle.
- **Sub agents working now:** one row per sub agent - task, role, what it is doing (plain words), job key, AI/model, slot (session / browser / playwright), PID, running time, alive or dead (orphan), or waiting for a slot.
- **Shared slots:** which task/job holds each session, Chrome and Playwright slot and the writer; bot sessions holding tasks; watch status.
- **Waiting for Hugo:** gates and decisions with the exact command.
- **All tasks:** state, job progress bar, retest round, AI profile, cost; click a task to see every job with status, AI and duration.
- **Latest log lines.**

## AI module (`lib/ai.mjs`, `config/ai.json`)
- **Providers:** `claude` (can write, drives Claude in Chrome) and `gemini` (read-only, `--approval-mode plan`; the bot saves its reply as the job's single output file).
- **Profiles:** `claude` (default, CLAUDE.md section 16 tiering), `hybrid` (Gemini drafts module analyses, case partitions, bugs, audit and does the independent reviews; Claude merges and does browser work), `gemini-max`, `cheap`.
- **Fallback chains:** e.g. `["gemini:pro", "claude:opus"]`: Gemini missing, not allowed, erroring or timing out -> next agent. `BLOCKED` / `NEED_LOGIN` / `NEED_HUMAN` do not fall through.
- **Fixed safety rules:** browser jobs and multi-file jobs always run on Claude; Gemini only for `geminiAllowedKinds`.
```
bot ai show | bot ai profiles | bot ai profile hybrid
bot ai set reviewCases gemini:pro,claude:sonnet      # saved in config/ai.local.json
bot ai unset [kind] | bot ai test
bot run 350 --profile hybrid --ai audit=claude:sonnet  # one-off
```

## pacx-auth-bot integration
- **Extension (profile PACX-QA):** staging login/registration on command (`PACX_CMD_SF_LOGIN`, `PACX_CMD_ADMIN_LOGIN`, `PACX_CMD_REGISTER_INDIV/CORP`), 2FA automatic, test cards only on a Stripe/Xendit page opened from staging and in test mode, never clicks Pay. Status on the top page: `data-pacx-env`, `data-pacx-payment-gate`, `data-pacx-card-filled`. Production: login + 2FA only with PROD-tagged accounts; no registration, no cards. Job instructions: `prompts/_auth.md`.
- **CLI:** `node S:\pacx-auth-bot\dist\cli.js smoke --site SG --task 350 --json` (exit 0 PASS / 1 FAIL / 2 BLOCKED). PASS only on real signals (refreshToken cookie, /dashboard, "Thank you for your order!", ...).

## Parallel sessions and safety
- File semaphores in `state/slots/` shared by every bot process: `maxParallelSessions` (4), `browserSlots` (1 Chrome window: browser jobs one at a time), one `writer`; stale locks recovered; one task lock per task.
- Shared PACX files only in the `state` job, under the PACX LOCK; `auto` skips a round when another session holds the LOCK.
- Claude jobs: PACX `.claude/settings.json` deny list + `config/session-settings.json`, `--permission-mode dontAsk`; Discord/Trello/GitHub tokens removed from the environment. Max 6 workers per task.

## Files
`bot.mjs` engine and CLI · `lib/ai.mjs` AI module · `config/` (`bot.json` limits/timeouts/auth-bot/watch, `ai.json`, `ai.local.json`, `session-settings.json`) · `prompts/` job prompts (`_common.md` hard rules, `_auth.md` extension usage) · `docs/pacx-rule-proposals.md` · `state/`, `gates/`, `logs/`, `.generated/` runtime · `test/` self-test.

## Known limits
- Not verified on real staging yet (needs the company VPN): run `node S:\pacx-auth-bot\dist\cli.js smoke --site SG --json` first, then one real task.
- The PACX source has no Xendit integration (only a comment in `cart-summary.tsx`); the CLI reports the gateway it actually meets. Whether PH staging uses Xendit is [NEEDS VERIFICATION].
- Stripe Elements test-mode detection inside the card iframe (`keyMode=test` / `pk_test_` in the frame URL) is [NEEDS VERIFICATION] on staging; if it fails, the case stays Pending (safe).
- Playwright lane: reusing the profile signed in by pacx-auth-bot (bundled Chromium) from `playwright-cli --profile` is [NEEDS VERIFICATION] on the first real run; a login wall makes the case Pending (safe), never a typed credential. Retest rounds use the Chrome lane only.
- Self-tests: `test\selftest.cmd` (7 scenarios), `powershell -File test\dashboard-test.ps1` (live dashboard).
