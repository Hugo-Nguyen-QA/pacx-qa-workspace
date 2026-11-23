# Vận hành hằng ngày

Cách chạy, theo dõi và điều khiển 3 bot (pacx-qa-workspace :3900, pacx-auth-bot :3888, trello-claude-bot :3000). Cập nhật 2026-11-15.

## Bật và tắt

| Việc | Cách làm |
|---|---|
| Chạy cả 3 bot | `S:\pacx-qa-workspace\start-all-bots.cmd` (Ctrl+C để tắt) |
| Tự chạy khi đăng nhập Windows | Đã cài: lối tắt "PACX bots" trong thư mục Startup. Cửa sổ thu nhỏ, chờ mạng 20 giây rồi chạy, log ở `logs\start-all.log` |
| Xem / gỡ tự chạy | `powershell -ExecutionPolicy Bypass -File tools\autostart.ps1 status` (hoặc `remove`, `install`) |
| Dashboard chính | http://127.0.0.1:3900 (trang tự tải lại khi server có bản mới, trừ khi đang có thay đổi chưa lưu ở mục Cấu hình) |

start-all tự khởi động lại bot nào bị dừng (sau 2 giây). Bot thêm ở mục Cấu hình được khởi động ở lần chạy start-all sau.

## Cảnh báo

Dashboard tự báo, không gửi ra ngoài máy (`lib/alerts.mjs`):
- bot offline quá 10 phút;
- smoke, hồi quy, test theo thay đổi hoặc test của commit có FAIL đã kiểm chứng (FAIL của luồng mới chưa kiểm chứng không báo).

Mỗi cảnh báo hiện một lần thành thông báo Windows, và nằm trên đầu mục Tổng quan khi còn hiệu lực. Cùng một cảnh báo chỉ báo lại sau 6 giờ. Đổi ngưỡng trong `config/bot.json` → `alerts` (`offlineMinutes`, `repeatHours`, `windowsNotification`, `enabled`).

## Tự duyệt gate (auto-gate)

Theo D-WS-179, Gate 2 và gap tự duyệt khi mọi bằng chứng xanh. Gate 5 luôn là bước Hugo review.

| Việc | Cách làm |
|---|---|
| Tắt khẩn cấp | Dashboard → Cấu hình → công tắc "Tự duyệt gate", hoặc `node bot.mjs autogate off` |
| Bật lại | Công tắc trên web, hoặc `node bot.mjs autogate on` |
| Xem trạng thái | `node bot.mjs autogate status` |

Tắt là ghi file `state/AUTO_GATE_OFF`: mọi gate chờ Hugo cho tới khi bật lại.

## Thiếu VPN

Staging chỉ vào được qua VPN công ty. pacx-auth-bot kiểm tra trước khi mở trình duyệt:
- không site nào trả lời: mọi ô BLOCKED với lý do "staging không truy cập được (thiếu VPN công ty?)", kết thúc sau vài giây;
- chỉ một số site trả lời: chạy các site đó, site còn lại BLOCKED.

Bộ lập lịch 24/7 của pacx-auth-bot bỏ qua lượt chạy khi không có VPN. Có VPN lại thì lượt kế tiếp chạy bình thường, và luồng mới nào PASS lần đầu được tự nâng thành "đã kiểm chứng".

## Sao lưu và hosting

Xem [HOSTING-VA-SAO-LUU.md](HOSTING-VA-SAO-LUU.md). Hướng dẫn chạy Hồi quy 4 site & Smoke nhanh: xem [HOI-QUY-VA-SMOKE.md](HOI-QUY-VA-SMOKE.md).

## Chất lượng code

| Repo | Test | Lint | Độ phủ |
|---|---|---|---|
| pacx-qa-workspace | `npm test` | `npm run lint` | `npm run coverage` |
| pacx-auth-bot | `npx tsx test-registry.ts` | `npm run lint` | `npm run coverage` |
| trello-claude-bot | `npm test` | `npm run lint` | `npm run coverage` |

CI (GitHub Actions) của cả 3 repo chạy lint và test ở mỗi push hoặc pull request.

## Tab lỗi trong Sheet test case

Từ 2026-11-15, khi một lượt chạy có case Fail, job `sheet-fail` thêm một tab vào **cuối** Sheet TEST CASE (qua Claude in Chrome, như job ghi test case):
- tên tab: `#<ID> - Lỗi R0` (lượt đầu), `R1`, `R2`... (retest), `G1`... (gap case);
- nhân bản từ tab `#<ID>`, nên giữ đúng template (header dòng 1-11, 12 cột, định dạng, dropdown);
- chỉ chứa các case Fail, giữ nguyên số case gốc, `Note` mở đầu bằng `Lỗi R..`; tổng ở đầu tab là Pass 0, Fail = số case lỗi;
- chạy lại thì cập nhật đúng tab đó, không tạo thêm bản sao; không đổi thứ tự hay sửa tab nào khác, không sửa tab `#<ID>`;
- trello-claude-bot bỏ qua tab `- Lỗi` khi tìm tab test case của card.

Không vào được Sheet thì job ghi BLOCKED, còn bước nháp bug và audit vẫn chạy tiếp. Gửi bug cho dev vẫn là việc của Hugo.
Không cần cấp quyền Google Sheets connector: quy tắc PACX (`rules/12`) cho ghi Sheet chỉ qua Chrome.
