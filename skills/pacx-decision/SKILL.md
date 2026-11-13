---
name: pacx-decision
description: Decide on Hugo's behalf for PACX QA (Gate 2 case sets, review fails, retest, release proposal) from live evidence of the 4 staging sites (SG, MY, TH, PH): auth-bot smoke/regression matrix, per-site payment gateway, commit smoke, card brief. Use when a task waits on Hugo or when asked "should we approve / retest / release".
---

# PACX decision skill

Proposes the decision Hugo would make. Never executes a gate that CLAUDE.md of the PACX workspace keeps for Hugo.

## Order of evidence (stop at the first HOLD)
1. `S:\pacx-auth-bot\reports\latest-matrix.json`: any FAIL on the task's sites = HOLD. All BLOCKED (no VPN) = HOLD, never "assume pass".
2. `S:\pacx-auth-bot\data\site-gateways.json`: gateway differs from `expected` = HOLD (a finding, not noise).
3. `S:\pacx-auth-bot\reports\gateway-intel.json`: DRIFT of Stripe/Xendit test cards = ASK (card data must be refreshed before payment cases are trusted).
4. `S:\trello-claude-bot\data\commit-smoke.json`: newest `staging` commit smoke FAIL = HOLD; it also names the card IDs touched.
5. `S:\trello-claude-bot\data\card-briefs.json`: `touchesAuthPayment` true needs PASS for `login-storefront` and `purchase` on each listed site.

Code of this logic: `lib/decide.mjs` (tests: `node --test test/decide.test.mjs`). The dashboard shows it in the "Chờ anh xử lý" table.

## Verdicts
- GO: evidence complete and green. Still only a proposal when `binding` is true.
- HOLD: evidence is red or missing. State which file and which cell.
- ASK: green but a human-only step remains (login/2FA entry, bug sending, Review FAIL x2, partial BLOCKED).

## Hard limits (from PACX CLAUDE.md, never override)
- Gate 1: Hugo drags the card to Internal QA. No card passes automatically (D-WS-142).
- Gate 5 and bug sending: Hugo only. Claude drafts, Hugo sends.
- Never type or request passwords, 2FA codes, real cards, government IDs. Purchases only with official test cards after test mode is confirmed.
- Staging only. Never production beyond the morning health check.
- `S:\JOB\PACX\PACX` is read-only for these bots.

## Business flow behind the checks
See `references/business-flow.md` (per site gateway, Corporate switch, what each flow proves) and `references/decision-matrix.md` (stage by evidence table).
