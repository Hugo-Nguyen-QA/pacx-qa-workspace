# Xử lý sự cố

| Dấu hiệu | Nguyên nhân thường gặp | Cách xử lý |
|---|---|---|
| Hàng loạt BLOCKED "staging không truy cập được" | Chưa bật VPN công ty | Bật VPN; lượt chạy kế tiếp tự chạy lại. Không phải lỗi sản phẩm |
| Cảnh báo "pacx-auth-bot offline" | Cửa sổ start-all bị đóng, máy vừa ngủ dậy, bot lỗi khi khởi động | Mở `logs\start-all.log`; chạy lại `start-all-bots.cmd` |
| Dashboard hiện giao diện cũ | Tab mở từ trước khi server cập nhật | Ctrl+F5 (từ 2026-11-15 trang tự tải lại khi server có bản mới) |
| Quên mật khẩu quản trị | | Trên máy chạy bot: `node bot.mjs admin reset`. Mọi phiên web cũ bị đăng xuất |
| "Sai mật khẩu quá 5 lần" | Khóa 15 phút theo địa chỉ | Chờ 15 phút, hoặc khởi động lại dashboard |
| Lưu cấu hình báo lỗi trùng cổng hay trùng mã | Hai bot cùng cổng, hai dự án cùng mã | Sửa ô báo đỏ; bấm Lưu sẽ mở thẳng tới ô lỗi |
| Bot mới không chạy | start-all chưa chạy lại; thiếu thư mục hoặc lệnh chạy; lệnh chạy bị từ chối | Chạy lại start-all; lệnh chạy phải là file script trong thư mục bot (vd `src/server.js`) |
| Sao lưu báo "push lỗi: repository not found" | Repo `pacx-bot-data` chưa được tạo | Tạo repo Private trống trên GitHub rồi chạy `node bot.mjs backup` |
| Sao lưu bỏ qua một file "có thể chứa bí mật" | File có khóa giống mật khẩu hoặc token | Xem `S:\pacx-bot-data\MANIFEST.json`; đó là chủ đích, không sửa tay |
| Commit chỉ được chạy smoke | File đổi không có trong `regression-map.md` | Dashboard → Smoke / Hồi quy → bảng "File chưa có trong regression-map"; bổ sung map |
| Gate không tự duyệt | Auto-gate đang tắt, hoặc thiếu bằng chứng xanh | `node bot.mjs autogate status`; xem lý do trong mục "Chờ anh xử lý" |
| Webhook GitHub bị từ chối (401) | Gọi từ ngoài máy mà chưa đặt `GITHUB_WEBHOOK_SECRET` | Đặt secret trong `.env` của trello-claude-bot và trong cài đặt webhook trên GitHub |
