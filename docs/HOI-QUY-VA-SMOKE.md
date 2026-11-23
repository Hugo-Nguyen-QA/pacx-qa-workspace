# Hướng dẫn chạy Hồi quy đầy đủ & Smoke test (PACX 4 sites)

Tài liệu chuẩn hóa cách chạy 2 bộ kiểm thử E2E không tốn AI token (**0 token**) qua [`pacx-auth-bot`](../../pacx-auth-bot/src/cli.ts) cho dự án **`S:\JOB\PACX\PACX`** trên cả 4 môi trường Staging (**SG, MY, TH, PH**).

---

## 0. Điều kiện tiên quyết trước khi chạy

1. **Bật VPN công ty** (`*.sg.net` chỉ truy cập được qua VPN nội bộ).
2. **Đang bật đồng thời các bot** (chạy [`start-all-bots.cmd`](../start-all-bots.cmd) hoặc tối thiểu đã `npm run build` tại `S:\work-space\pacx-auth-bot`).
3. **Kiểm tra tài khoản & 2FA** (offline, ~1 giây):
   ```powershell
   cd S:\work-space\pacx-auth-bot
   node dist/cli.js accounts-check --json
   ```
   - Mục `"missing"` phải là `[]`. Nếu thiếu secret 2FA của role nào, chạy lại đăng ký cho site đó (ví dụ `node dist/cli.js register-individual --site MY`) hoặc kiểm tra [`data/test-accounts.json`](../../pacx-auth-bot/data/test-accounts.json).
   - **Lưu ý tài khoản `qa-auth-*` đang dùng ổn định**: vào Dashboard (`http://127.0.0.1:3900`) → tab **Dọn dẹp (`#cleanup`)** → bấm **Xem trước** → tích **Giữ lại dùng** để không bị xóa nhầm khi dọn tài khoản test cũ.

---

## 1. Hồi quy đầy đủ (Ma trận `4 site x 16 luồng = 64 ô`)

### Phạm vi kiểm thử (`CORE_SUITE` trong `registry.ts`)
Gồm 16 luồng cho mỗi site (`SG`, `MY`, `TH`, `PH`):
- **Auth & Đăng ký**: `login-storefront`, `login-corporate`, `login-portal`, `register-individual`, `register-corporate`, `login-google`
- **Thanh toán & Giỏ hàng**: `purchase` (Stripe / Xendit), `purchase-decline`, `purchase-3ds`, `cart`
- **Catalog & Tên miền**: `domain-search`, `catalog`
- **Organization & Portal**: `org-switch` (yêu cầu tài khoản Corporate có ≥ 2 Organization), `portal-nav` (7 trang Admin Portal), `data-import`
- **API**: `api-core` (13 checks: public APIs, auth 401, endpoints sau đăng nhập)

### Cách chạy
- **Cách 1 — Qua Dashboard (`:3900`)**:
  - Mở `http://127.0.0.1:3900` → tab **Smoke & Hồi quy (`#smoke`)** → bấm **Hồi quy toàn bộ core**.
  - Tiến trình chạy nền ~4–7 phút (`regression --site all --parallel`), tự cập nhật bảng **Hồi quy đầy đủ (ma trận site x luồng)** khi hoàn tất.
- **Cách 2 — Qua CLI (thấy log trực tiếp, khuyên dùng khi debug)**:
  ```powershell
  cd S:\work-space\pacx-auth-bot
  npm run build
  node dist/cli.js regression --site all --parallel
  ```
  - Hoặc chạy qua script npm: `npm run qa:regression` (tuần tự) hoặc chỉ định riêng 1 site (ví dụ `node dist/cli.js regression --site TH`).
  - **Exit code**: `0` = PASS hết; `1` = có ô FAIL; `2` = không có FAIL nhưng có ô BLOCKED (ví dụ chưa bật VPN).
  - **File kết quả**: ghi ra [`reports/latest-matrix.json`](../../pacx-auth-bot/reports/latest-matrix.json) và ảnh chụp bằng chứng trong `S:\work-space\pacx-auth-bot\reports\cli\matrix\`.

### Mốc kiểm chứng gần nhất (23/11/2026 17:08)
- **Kết quả**: `39 PASS · 9 FAIL · 5 BLOCKED · 11 SKIPPED` (`unverifiedFail: 0`):
  - **SG**: `14 PASS · 0 FAIL · 2 BLOCKED` (`login-google`, `org-switch`).
  - **MY**: `12 PASS · 0 FAIL · 1 BLOCKED · 3 SKIPPED` (Corporate đang tắt trên MY).
  - **PH**: `10 PASS · 0 FAIL · 1 BLOCKED · 5 SKIPPED` (Corporate tắt + 2 luồng Stripe-only bỏ qua trên Xendit).
  - **TH**: `3 PASS · 9 FAIL · 1 BLOCKED · 3 SKIPPED` (9 FAIL đều do server Staging `https://th-pacx.sg.net/` đang trả `HTTP 503`; Portal TH `3/3 PASS`).

---

## 2. Smoke Test nhanh (`4 site x 4 luồng = 16 ô`, ~1.5 phút)

### Phạm vi kiểm thử (`SMOKE_SUITE` trong `registry.ts`)
Chỉ chạy 4 luồng cốt lõi, **không tạo tài khoản mới và không tạo đơn hàng**:
1. `login-storefront` (Individual)
2. `login-corporate` (Corporate — tự `SKIPPED` ở site tắt Corporate)
3. `login-portal` (Admin Portal)
4. `cart` (Giỏ hàng)

### Cách chạy
- **Cách 1 — Qua Dashboard (`:3900`)**:
  - Tab **Smoke & Hồi quy (`#smoke`)** → bấm **Smoke nhanh (4 site)**.
- **Cách 2 — Qua CLI**:
  ```powershell
  cd S:\work-space\pacx-auth-bot
  node dist/cli.js smoke --site all --parallel
  ```
  - Hoặc `npm run qa:smoke` (chạy thẳng TS qua `tsx`), hoặc chạy 1 site cụ thể: `node dist/cli.js smoke --site SG`.
  - **File kết quả**: ghi ra [`reports/latest-smoke.json`](../../pacx-auth-bot/reports/latest-smoke.json) (không ghi đè ma trận hồi quy đầy đủ `latest-matrix.json`) và ảnh chụp trong `reports/cli/adhoc/`.

### Mốc kiểm chứng gần nhất (23/11/2026 17:15)
- **Kết quả**: `11 PASS · 2 FAIL · 0 BLOCKED · 3 SKIPPED`:
  - **SG**: `4/4 PASS` (`login-storefront`, `login-corporate`, `login-portal`, `cart`).
  - **MY**: `3/3 active PASS` (`login-corporate` SKIPPED do tắt Corporate).
  - **PH**: `3/3 active PASS` (`login-corporate` SKIPPED do tắt Corporate).
  - **TH**: `login-portal` PASS, `login-corporate` SKIPPED, `login-storefront` & `cart` FAIL do `https://th-pacx.sg.net/` vẫn đang trả `HTTP 503`.
