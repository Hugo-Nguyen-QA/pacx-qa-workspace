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
- Gate 1, 2, gap, 5: Hugo changed D-WS-142 / D-WS-83/88 on 2026-11-13 to allow auto-approve when green (section "Tự duyệt gate"). Until mode is "live" these remain Hugo's.
- Bug sending: Hugo only. Claude drafts, Hugo sends.
- Never type or request passwords, 2FA codes, real cards, government IDs. Purchases only with official test cards after test mode is confirmed.
- Staging only. Never production beyond the morning health check.
- `S:\JOB\PACX\PACX` is read-only for these bots.

## Business flow behind the checks
See `references/business-flow.md` (per site gateway, Corporate switch, what each flow proves) and `references/decision-matrix.md` (stage by evidence table).

## Tự duyệt gate (Hugo quyết định 2026-11-13, đang CHẠY THỬ)
Gate 1, Gate 2, gap, Gate 5 được tự duyệt khi xanh; tuần đầu chỉ ghi "lẽ ra đã duyệt", không duyệt thật.
Điều kiện (thiếu một = không duyệt), code `lib/auto-gate.mjs`, cấu hình `config/bot.json` `autoGate`:
- Mọi gate: đề xuất GO và ma trận smoke mới hơn `maxMatrixAgeHours` (mặc định 6 giờ).
- Gate 2 / gap: `review-cases.md` bắt đầu bằng `VERDICT: PASS` (Reviewer độc lập thật, không tính "accepted").
- Gate 5: `review-results.md` PASS, `report.md` đề xuất Release Gate đúng `PASS` (không phải PASS WITH KNOWN ISSUES/BLOCK), `auth-smoke.json` không FAIL, không còn bug draft trong `outputs/bugs/<ID>`.
- Gate 1 (trello-claude-bot `gate1Shadow`): card có ID task PACX, smoke commit staging mới nhất PASS và mới hơn 6 giờ. Ghi `data/gate1-shadow.json`.
Sau tuần chạy thử: so số "lẽ ra duyệt" với số anh thật sự duyệt (dashboard, dòng "Tự duyệt gate"), rồi mới đổi `mode` sang `live`.
