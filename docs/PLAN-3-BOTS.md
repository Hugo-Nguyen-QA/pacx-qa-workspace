# Kế hoạch cải tiến 3 bot PACX (2026-11-10)

Phạm vi: `S:\pacx-qa-workspace` (bot chính), `S:\trello-claude-bot`, `S:\pacx-auth-bot`.
`S:\JOB\PACX\PACX` chỉ đọc: không sửa file nào trong đó, không fetch/pull vào repo source của PACX.

## 0. Hiện trạng sau khi đọc code

| Bot | Đang làm được | Điểm yếu tìm thấy |
|---|---|---|
| pacx-qa-workspace | Engine pipeline theo playbook 02-08/06, job song song, slot dùng chung, gate, retest, doc, close; dashboard 3D 10 role | Dashboard gom theo 10 role cố định: 2 task chạy cùng lúc bị dồn vào 1 bàn ("x2"), không thấy từng sub agent. Không có tiến độ theo từng task. Bước pipeline đang sáng là 1 giá trị toàn cục (sai khi chạy song song). Transcript `logs/<ID>/<job>.claude.jsonl` có sẵn nhưng không dùng để hiện "đang làm gì". Không thấy kết quả smoke của 2 bot kia. |
| trello-claude-bot | Webhook + poller, gate checklist, Sheet -> UAT / In Progress, debounce, Discord | Mô tả card chỉ dùng để regex ID + site. Không theo dõi commit. Không có dashboard, chỉ có `/diag`. Gọi `claude /qa-run` trực tiếp trong cửa sổ mới, không đi qua bot chính nên dashboard không thấy. Không có unit test. |
| pacx-auth-bot | CLI verified flows (login, register, purchase, cart), vault TOTP, extension, daemon | `data/test-cards.json` có số thẻ không khớp tài liệu chính thức (chi tiết mục 3.1). Không có cơ chế kiểm tra thẻ test khi Stripe/Xendit đổi tài liệu. Chỉ smoke login Individual; không có login Corporate. Không biết trước site nào dùng gateway nào. Không có báo cáo ma trận 4 site. |

Lệch quy tắc cần anh quyết định (không tự sửa):
1. `trello-claude-bot` tự kéo card `Done Development -> Internal QA`. `CLAUDE.md` mục 4 (D-WS-142) ghi Gate 1 là anh tự kéo, không card nào tự qua.
2. Scheduler trong daemon auth-bot chạy `all` mỗi 30 phút, 24/7: mỗi lượt tạo 8 tài khoản và 4 đơn hàng trên staging.
3. Source PACX không có tích hợp Xendit (chỉ 1 comment trong `cart-summary.tsx`; backend chỉ có `checkout.stripe.strategy.ts`). Site nào dùng Xendit phải xác nhận bằng lần chạy thật.

## 1. pacx-qa-workspace (bot chính)

### Giai đoạn 1.1 - Dữ liệu sống cho từng sub agent
- `lib/activity.mjs`: đọc đuôi transcript của job đang chạy (chỉ đọc ~64 KB cuối), trả về: hành động gần nhất bằng lời (đọc file nào, lệnh gì, thao tác trình duyệt nào), số lượt, số tool call, 5 hành động gần nhất.
- `buildState` thêm `agents[]`: mỗi job RUNNING/QUEUED là 1 sub agent riêng (task, vai trò, model, slot, PID, thời gian, hoạt động sống, còn sống hay mồ côi).

### Giai đoạn 1.2 - Tiến độ theo từng task
- `lib/progress.mjs`: mỗi task có dãy stage chuẩn (plan, analyze, cases, review-cases, sheet, Gate 2, execute, review-results, bugs+audit, state, Gate 5) + vòng retest/gap; mỗi stage: done / running / waiting / blocked / pending, số job xong/tổng, thời lượng.
- % hoàn thành theo trọng số thời gian timeout của từng loại job; ETA từ thời lượng thực tế đã ghi.
- Bỏ `activePipelineStep` toàn cục, thay bằng `stepTasks`: mỗi bước liệt kê các task đang đứng ở đó.

### Giai đoạn 1.3 - Giao diện văn phòng
- "Tầng văn phòng": mỗi task đang mở là 1 phòng; trong phòng mỗi sub agent là 1 bàn (avatar theo vai trò, màn hình hiện hành động sống, đồng hồ, model, slot). Sub agent chờ slot ngồi ghế chờ. Task chờ anh duyệt có bàn "Hugo" kèm lệnh cần gõ.
- Thanh tiến độ 11 chặng cho từng phòng + % + ETA.
- Phòng "Bot đồng hành": auth-bot (ma trận smoke 4 site, tình trạng thẻ test) và trello-bot (commit mới nhất, kết quả smoke theo commit, card đang theo dõi).
- Giữ nguyên văn phòng 3D; ribbon 10 bước hiện chip task ở từng bước.

### Giai đoạn 1.4 - Điều khiển từ dashboard
- `POST /api/action` (chỉ 127.0.0.1, bắt buộc header riêng + kiểm Origin để trang web khác không gọi được): chạy task (`run`), `approve` gate, `stop`. Mỗi lệnh mở đúng `bot.mjs` như gõ tay, ghi log.
- Nút: "Chạy task" (nhập nhiều ID + site), "Duyệt", "Dừng".

### Giai đoạn 1.5 - Kiểm chứng
- Self-test 7 kịch bản cũ phải qua; thêm test cho activity/progress; chụp màn hình dashboard với dữ liệu giả.

## 2. trello-claude-bot

### Giai đoạn 2.1 - Đọc mô tả card
- `src/card-brief.js`: tách mô tả thành brief có cấu trúc: site, AC/checklist, link (PR, branch, Figma, Sheet), branch `PACX-<ID>`, tài khoản test được nhắc, cờ auth/payment. Lưu `data/card-briefs.json`, hiện trên dashboard.

### Giai đoạn 2.2 - Theo dõi commit + smoke
- `src/commit-watch.js`: dùng bản mirror riêng của bot (`data/source-mirror.git`, clone bare từ cùng remote, không đụng `S:\JOB\PACX\PACX`). Mỗi N phút `git fetch`; SHA `staging` đổi -> lấy danh sách commit, file đổi, ID card từ tên branch/message.
- Mỗi commit mới -> chạy smoke qua CLI auth-bot cho cả 4 site. Mặc định `login,cart` (không tạo tài khoản/đơn hàng); bộ đầy đủ bật bằng `COMMIT_SMOKE_FLOWS`.
- Kết quả lưu `data/commit-smoke.json` (50 lượt gần nhất). Mặc định không comment Trello/Discord (`COMMIT_SMOKE_NOTIFY=false`).

### Giai đoạn 2.3 - Dashboard + API
- `GET /dashboard`, `GET /api/report`: poller, card theo cột, brief, hàng chờ UAT/debounce, lịch sử smoke theo commit.

### Giai đoạn 2.4 - Nối với bot chính
- `QA_RUNNER=bot`: gọi `node S:\pacx-qa-workspace\bot.mjs run <ID> --site <S>` thay cho cửa sổ `claude /qa-run`. Mặc định giữ hành vi cũ.

### Giai đoạn 2.5 - Test
- `node --test`: parser mô tả, commit watcher với repo git tạm.

## 3. pacx-auth-bot

### Giai đoạn 3.1 - Thẻ test đúng tài liệu
Đối chiếu ngày 2026-11-10 với docs.stripe.com/testing và docs.xendit.co/docs/cards-simulate-card-scenarios:
- Stripe sai: `insufficientFunds` 4000000000000991 (đúng: 4000000000009995); JCB 3528000000000000 (đúng: 3566002020360505).
- Xendit: cả 10 thẻ trong file không có trong tài liệu Xendit. Thẻ đúng: Visa 4000000000002503 (challenge), 4000000000001000 (frictionless); Mastercard 5200000000002151 (challenge), 5200000000001005 (frictionless). Lỗi được giả lập bằng số tiền, không bằng số thẻ.
- OTP 3DS của Xendit không ghi trong tài liệu: giữ giá trị hiện có nhưng gắn cờ chưa xác minh.
- Mỗi thẻ thêm `source`, `verifiedAt`.

### Giai đoạn 3.2 - Thu thập cập nhật Stripe/Xendit
- `cli gateway-intel [--apply]`: tải 2 trang tài liệu, rút số thẻ, so với `data/test-cards.json`, ghi `reports/gateway-intel.json` (thẻ không còn trong tài liệu, thẻ mới, ngày cập nhật trang). Không tự ghi đè nếu không có `--apply`.
- Daemon chạy 1 lần/ngày.

### Giai đoạn 3.3 - Tài khoản + gateway theo site
- `cli accounts-check`: với từng site kiểm vault có secret 2FA cho Individual, Corporate, Admin; báo thiếu gì.
- `data/site-gateways.json`: gateway thực tế gặp ở mỗi site, tự cập nhật sau mỗi lần purchase.

### Giai đoạn 3.4 - Ma trận smoke 4 site
- Flow mới `login-corporate`.
- `cli matrix [--site all]`: login Individual, login Corporate, login Admin, register Individual, register Corporate, purchase; ghi `reports/latest-matrix.json`.
- Purchase chọn thẻ theo gateway gặp thật; OTP lấy từ file thẻ.

### Giai đoạn 3.5 - Kiểm chứng
- `npm run build`; test offline cho bộ rút thẻ và accounts-check. Chạy thật trên staging cần VPN.

## 4. Thứ tự làm
1.1 -> 1.2 -> 1.3 -> 3.1 -> 3.2 -> 3.3 -> 3.4 -> 2.1 -> 2.2 -> 2.3 -> 2.4 -> 1.4 -> test toàn bộ.
