---
name: pacx-decision
description: Decide on Hugo's behalf for PACX QA (Gate 2 case sets, review fails, retest, release proposal) from live evidence of the 4 staging sites (SG, MY, TH, PH): auth-bot smoke/regression matrix, per-site payment gateway, commit smoke, card brief. Use when a task waits on Hugo or when asked "should we approve / retest / release".
---

# PACX decision skill

Proposes the decision Hugo would make. Never executes a gate that CLAUDE.md of the PACX workspace keeps for Hugo.

## Order of evidence (stop at the first HOLD)
1. `S:\pacx-auth-bot\reports\latest-matrix.json`: any FAIL on the task's sites = HOLD. All BLOCKED (no VPN) = HOLD, never "assume pass". A FAIL whose result has `verified:false` (new core flow, selectors not yet confirmed on staging) = ASK, not HOLD. `latest-impact.json` (commit / PR test of the changed modules): a verified FAIL on the task's sites = HOLD.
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
- Gate 1, 2, gap: automatic when green (D-WS-179, section "Tự chạy toàn bộ" below). Gate 5 stays Hugo's review.
- Bug sending: Hugo only. Claude drafts, Hugo sends.
- Never type or request passwords, 2FA codes, real cards, government IDs. Purchases only with official test cards after test mode is confirmed.
- Staging only. Never production beyond the morning health check.
- `S:\JOB\PACX\PACX` is read-only for these bots.

## Business flow behind the checks
See `references/business-flow.md` (per site gateway, Corporate switch, what each flow proves) and `references/decision-matrix.md` (stage by evidence table).

## Tự chạy toàn bộ (D-WS-179, Hugo 2026-11-13; thay chế độ chạy thử của D-WS-178)
Hugo chỉ review sau khi test case chạy xong. Bot tự làm phần còn lại:
- Quy tắc riêng của bot nằm ở `prompts/_autonomy.md` (ghép vào mọi job sau `_common`). PACX `CLAUDE.md` giữ nguyên theo yêu cầu của Hugo; phiên có người theo dõi (`/qa-run`) vẫn theo `CLAUDE.md`.
- Gate 1: trello-claude-bot `GATE1_AUTO=live` kéo card Done Development sang Internal QA khi checklist đủ, card có ID task, staging trả lời, smoke commit mới nhất không FAIL trong 6 giờ (`gate1Check`).
- Gate 2 / gap: `bot.mjs` gọi `autoApproveGate` (`lib/auto-gate.mjs`, `config/bot.json` `autoGate.mode=live`): đề xuất GO, smoke (ma trận hoặc smoke nhanh) mới hơn 6 giờ, Reviewer `VERDICT: PASS` gồm cả DEPTH-01..05. Bằng chứng cũ thì chạy smoke nhanh rồi xét lại.
- Gate 5: KHÔNG tự duyệt, đây là bước Hugo review (report.md, Sheet, bug draft, câu hỏi).
- Không đủ điều kiện: task đứng ở gate, vào danh sách "Chờ anh xử lý"; các task khác chạy tiếp; BLOCKED do VPN tự chạy lại khi staging có lại.
- Kích hoạt: card vào Internal QA (`QA_RUNNER=bot`), commit staging có card ID (`bot.mjs auto`), `bot watch` theo lịch giờ làm việc.
- Đăng nhập: extension/CLI pacx-auth-bot với tài khoản test trong vault, mọi lượt chạy; không giấy tờ thật, không thẻ thật.
- Câu hỏi: sub agent không hỏi giữa chừng, ghi `outputs/reports/<ID>/questions/<job>.md` (câu hỏi | giả định | case). Hugo trả lời trên dashboard, bấm "Áp dụng ... và test lại" = `bot answers <ID>`: sửa/thêm case rồi retest đúng các case đó.
- Độ sâu: phân vùng `hard` + Coverage model trong analysis.md + Depth table trong plan.md; Reviewer FAIL nếu thiếu DEPTH-01..05, nên bộ case nông không tự qua Gate 2.

