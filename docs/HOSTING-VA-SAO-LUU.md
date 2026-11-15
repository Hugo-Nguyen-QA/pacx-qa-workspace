# Hosting miễn phí, lưu trữ và sao lưu

Chi tiết, bảng so sánh và nguồn: tài liệu [Mở rộng bot QA: tài khoản cấu hình dự án và hosting miễn phí](https://claude.ai/artifact/PggUJsbeGFmjiTtmTS5saB). Số liệu kiểm tra ngày 14/11/2026; hạn mức miễn phí thay đổi thường xuyên, nên kiểm tra lại trước khi đổi phương án.

Lưu trữ dữ liệu online thì làm được ngay. Đưa cả 3 bot lên hosting thì làm được về kỹ thuật, nhưng vướng 3 điều:
1. **VPN:** staging chỉ vào được qua VPN công ty. Bot chạy trên cloud phải mang VPN công ty theo, việc này cần công ty cho phép.
2. **RAM:** bot điều phối gọi Claude Code, cần ít nhất 4 GB RAM. Nền tảng miễn phí duy nhất đủ là Oracle Cloud A1 (12 GB RAM). Oracle cần thẻ, máy rảnh 7 ngày có thể bị thu hồi, và hay báo hết tài nguyên khi tạo máy.
3. **Vault:** mật khẩu và khóa 2FA sẽ phải nằm trên máy cloud đó.

Render, Koyeb hay Google Cloud e2-micro chỉ có 0,5 đến 1 GB RAM và hay ngủ khi rảnh, nên chỉ chạy nổi trello-claude-bot.

| Hướng | Cần gì | Kết quả |
|---|---|---|
| 1. Lưu trữ online, bot vẫn ở máy (**đang làm**) | Tạo repo riêng tư `pacx-bot-data` | Dữ liệu an toàn trên GitHub |
| 2. Đưa trello-claude-bot lên Render (Singapore) | Tài khoản Render miễn phí | Webhook vẫn nhận được khi máy tắt; Render ngủ sau 15 phút, mất khoảng 1 phút để thức |
| 3. Đưa cả 3 bot lên Oracle Cloud A1 | Thẻ, và công ty cho phép đưa VPN lên cloud | Chạy 24/7, không cần máy anh bật |

Hugo quyết ngày 15/11/2026:
- Chọn **phương án A**: giữ cả 3 bot trên máy hiện tại.
- Chưa mở dashboard ra internet. Hugo sẽ hỏi công ty trước, hỏi luôn việc đưa dữ liệu thẻ Trello và báo cáo vào repo GitHub cá nhân.
- Chưa cần tên miền.
- **Có** sao lưu hằng đêm lên repo GitHub riêng tư `pacx-bot-data`.

Nếu sau này công ty cho mở ra ngoài: dùng Cloudflare Tunnel cùng một lớp đăng nhập ở cửa vào (Cloudflare Access hoặc `PACX_DASH_TOKEN`). Không dùng Quick Tunnel lâu dài: địa chỉ đổi mỗi lần khởi động lại, và nó không chạy được luồng cập nhật trực tiếp (SSE).

## Sao lưu hằng đêm (`lib/backup.mjs`)

```cmd
node bot.mjs backup     :: sao lưu ngay
```
- `bot watch`, tức là start-all, tự chạy sao lưu mỗi ngày một lần sau 22:00 giờ VN. Cấu hình nằm ở `config/bot.json` → `backup` (`enabled`, `dir`, `remote`, `hour`).
- Bot chép dữ liệu vào `S:\pacx-bot-data` (một repo git), commit, rồi push lên `https://github.com/Hugo-Nguyen-QA/pacx-bot-data`. Nếu push lỗi thì commit vẫn nằm ở máy, và log ghi rõ lý do.
- **Có sao lưu:**
  - từ qa-workspace: `config/projects.json`, `decisions.json`, `state/`, `gates/`, `logs/config-changes.log` và 2000 dòng cuối của `logs/bot.log`;
  - các file JSON trong `pacx-auth-bot/reports`;
  - các file JSON trong `trello-claude-bot/data`.
- **Không bao giờ sao lưu:**
  - `pacx-auth-bot/data` (tài khoản, mật khẩu, khóa 2FA);
  - `config/admin.local.json`;
  - `discord-members-cache.json`;
  - `source-mirror.git`;
  - ảnh và thư mục bằng chứng.
- Token trong link mà báo cáo trích lại (ví dụ link xác minh email) được thay bằng `[redacted]`. File nào vẫn còn dấu hiệu bí mật (mật khẩu, JWT, `otpauth://`, khóa Stripe hoặc GitHub) thì bị bỏ qua và ghi vào `MANIFEST.json`.
- **Việc còn lại:** Hugo tạo repo **Private** trống tên `pacx-bot-data` tại https://github.com/new (không tạo README), rồi chạy `node bot.mjs backup` để đẩy lần đầu. Máy này chưa cài `gh`, nên bot không tự tạo repo được.
