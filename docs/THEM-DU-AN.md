# Thêm dự án và bot

Danh sách dự án và bot nằm trong một file: `config/projects.json` (module `lib/projects.mjs`). Thêm một dự án hoặc một bot là thêm một mục, không sửa code:
- `start-all-bots.cmd` khởi động mọi bot có `start` và `dir` (bot mới được khởi động ở lần chạy sau).
- Dashboard kiểm tra `http://127.0.0.1:<port><health>` mỗi vài giây: trả 2xx là online. Nếu JSON có `activity`, `message` hoặc `status`, dòng đó hiện thành "Đang làm" (`status: running` là đang làm, `error` là lỗi).
- Văn phòng 3D xếp bot theo dự án: mỗi dự án một dãy, tên sơn trên sàn ở đầu dãy, mỗi bot một khu (hình: bàn làm việc, két sắt, bảng Trello, tủ máy chủ). Site của dự án chính là các cột trạng thái.
- 4 bot có sẵn (pacx-qa-workspace, pacx-auth-bot, trello-claude-bot, dev-watch-bot) giữ bộ đọc dữ liệu riêng (`adapter`); bot thêm mới dùng bộ đọc chung (`generic`).

Tài khoản quản trị (chỉ một tài khoản; ai mở dashboard cũng xem được, nhưng chỉ tài khoản này sửa được cấu hình):
```cmd
node bot.mjs admin create hugo   :: tạo tài khoản, in mật khẩu ngẫu nhiên MỘT lần
node bot.mjs admin reset         :: quên mật khẩu: đặt mật khẩu ngẫu nhiên mới
node bot.mjs admin show          :: xem tài khoản, dự án, bot và lỗi cấu hình
```
Đăng nhập tại `http://127.0.0.1:3900/#config`, đổi mật khẩu ngay trong mục đó.

Cách dùng mục Cấu hình (giao diện 2026-11-15):
- Mỗi dự án là một thẻ, liệt kê các bot của nó kèm chấm trạng thái: online, đang làm, offline, chưa lưu.
- Bấm vào thẻ dự án hoặc một bot để mở khung sửa bên phải. Khung sửa có các nhóm Cơ bản, Kết nối, Khởi động cùng start-all và mục Nâng cao.
- Nút "Kiểm tra kết nối" gọi thử `http://127.0.0.1:<cổng><health>` ngay khi chưa lưu.
- Lỗi hiện ngay dưới từng ô: trùng mã, trùng cổng, sai định dạng. Còn lỗi thì không lưu được; bấm Lưu sẽ mở thẳng ô bị lỗi.
- Với dự án hoặc bot mới, mã tự sinh từ tên, ví dụ "Shop Demo Việt" thành `shop-demo-viet`.
- Phím tắt: **Ctrl+S** để lưu, **Esc** để đóng khung sửa. Mọi thay đổi chỉ được ghi khi bấm "Lưu cấu hình".

An toàn:
- File `config/admin.local.json` chỉ chứa mã băm scrypt, không chứa mật khẩu, và không đưa lên git.
- Phiên đăng nhập 12 giờ, cookie HttpOnly SameSite=Strict, mất khi khởi động lại dashboard.
- Sai mật khẩu 5 lần thì địa chỉ đó bị khóa 15 phút.
- Mọi lần lưu được kiểm tra (trùng mã, trùng cổng, dự án chưa khai báo, tên npm script). Không tắt được bot điều phối (dashboard). Bản cũ được giữ trong `config/projects.history/` (30 bản gần nhất). Mỗi lần đăng nhập hoặc lưu ghi vào `logs/config-changes.log`.
- Trình duyệt không bao giờ nhận lệnh chạy hay thư mục của bot (`publicRegistry`).

Ví dụ một bot thêm mới trong `config/projects.json`:
```json
{ "id": "shop-x-bot", "project": "shop-x", "name": "shop-x-bot", "label": "Đơn hàng", "port": 3100, "health": "/health",
  "dir": "S:\\shop-x-bot", "start": ["src/server.js"], "buildScript": "build", "buildCheck": "dist/server.js",
  "props": "desk", "color": "#14b8a6", "enabled": true, "freePort": false }
```
`freePort: true` cho phép start-all tắt tiến trình đang giữ cổng đó trước khi chạy bot. Chỉ bật khi chắc cổng là của bot này.


## Quy trình QA cho một dự án khác (`--project`)

Một dự án khác ngoài PACX chạy được toàn bộ quy trình QA khi có repo tài liệu QA cùng cấu trúc với repo PACX: `project/knowledge/task-index.md`, `outputs/reports`, các playbook và rule. Cách làm:

1. Mục Cấu hình → dự án đó → nhóm "Quy trình QA": nhập **Thư mục QA của dự án** (vd `S:\JOB\ShopX`) và **Site mặc định**.
2. Chạy như với PACX, thêm `--project <mã>`, ví dụ `node bot.mjs run 12 --project shop-x` hoặc `node bot.mjs status --project shop-x`.
3. Task, gate và log của dự án đó nằm riêng trong `projects/<mã>/` (không lên git), nên số task không đụng PACX.

Giới hạn hiện tại:
- pacx-auth-bot (đăng nhập, 2FA, thẻ test, các luồng Playwright) chỉ biết các site PACX. Dự án khác cần bot đăng nhập riêng, khai báo trong mục Bot.
- `bot watch` tự chạy theo lịch chỉ cho dự án chính; dự án khác chạy bằng lệnh có `--project`.
- Dashboard hiện task của dự án chính; dự án khác xem bằng `node bot.mjs status --project <mã>`.
