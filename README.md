# 🤖 PACX QA Bot (`S:\pacx-qa-workspace`)

Hệ thống điều phối và thực thi tự động quy trình kiểm thử **PACX QA** (dựa trên kho quy tắc `S:\JOB\PACX\PACX`) cho một hoặc nhiều thẻ Trello cùng lúc thông qua các **Sub-Agent song song** và **Phiên làm việc (Session) song song**.

- Mỗi tác vụ AI (AI job) là một tiến trình CLI độc lập có ngữ cảnh mới hoàn toàn (**Claude CLI** hoặc **Gemini CLI**, được điều phối qua module AI).
- Toàn bộ thao tác Đăng nhập, lấy mã **2FA TOTP** và điền **Thẻ thanh toán Test** được xử lý tự động qua [**pacx-auth-bot**](file:///s:/pacx-auth-bot/README.md) (`S:\pacx-auth-bot`).
- **Không phụ thuộc thư viện ngoài (Zero npm dependencies)**: Chỉ cần Node.js + Claude CLI (Gemini CLI là tùy chọn).
- **Tuân thủ tuyệt đối Rulebook**: Mọi job đều chạy với thư mục làm việc (`cwd`) tại `S:\JOB\PACX\PACX`, đọc `CLAUDE.md`, `CONTEXT.md` và các file quy tắc của từng Playbook. Bot **không bao giờ** tự ý sửa mã nguồn PACX, không ghi lên Git, Trello hay Discord. Các cổng kiểm duyệt của Hugo (**Gate 1, Gate 2, Gate 5**) luôn được giữ nguyên.

---

## 🔗 Kiến Trúc Liên Kết 3 Bot & Chiến Lược Triển Khai (Deployment)

### 1. Sơ đồ liên kết gọi nhau làm việc đồng thời
Cả 3 bot được kết nối chặt chẽ theo mô hình điều phối phân tầng:

```mermaid
flowchart TD
    subgraph Trello_Cloud["🌐 Cloud / Trello"]
        TrelloBoard["Trello Board (Cards)"]
        GitStaging["Git Remote (staging branch)"]
    end

    subgraph Hugo_PC["💻 Máy Local Workstation (S:\\)"]
        subgraph Bot2["2. trello-claude-bot (:3000)"]
            TrelloPoller["Poller & Webhook Receiver"]
            CommitWatcher["Commit Watcher (data/source-mirror.git)"]
            UatRegression["UAT Regression Detector"]
        end

        subgraph Bot1["1. pacx-qa-workspace (:3900) - Core Orchestrator"]
            TaskPipeline["Multi-Agent Pipeline Engine"]
            LiveDash["3D Live Dashboard (Three.js)"]
            SlotSemaphores["Slots & Session Control"]
        end

        subgraph Bot3["3. pacx-auth-bot (:3888)"]
            AuthEngine["Playwright Chrome Engine"]
            Vault2FA["2FA TOTP Vault Manager"]
            PaymentHelper["Stripe & Xendit Test Payments"]
        end

        subgraph PacxDir["📁 S:\\JOB\\PACX\\PACX (Chỉ đọc & Local)"]
            TaskIndex["project/knowledge/task-index.md"]
            LockFile["outputs/reports/_workspace/LOCK"]
            MasterRules["CLAUDE.md & Playbooks 00-14"]
            PacxSource["project/source/pi-ecom-system"]
        end
    end

    TrelloBoard -->|Webhook / Poll| TrelloPoller
    GitStaging -->|Git Fetch| CommitWatcher

    TrelloPoller -->|QA_RUNNER=bot: Gọi bot.mjs run ID| TaskPipeline
    CommitWatcher -->|Gọi CLI: smoke --site all| AuthEngine
    UatRegression -->|Kéo thẻ In Progress & Báo Discord| TrelloBoard

    TaskPipeline -->|Preflight login / persistent profile| AuthEngine
    TaskPipeline -->|Đọc rules, khóa LOCK, lưu reports| PacxDir
    AuthEngine -->|Mở browser test staging qua VPN| PacxSource
    LiveDash -.->|Ingest telemetry & status| Bot2
    LiveDash -.->|Ingest telemetry & matrix| Bot3
```

### 2. Phân tích: Cái nào NÊN deploy hosting, cái nào BẮT BUỘC chạy Local?

| Thành phần | Vị trí | Khuyến nghị Deploy | Lý do kỹ thuật bất khả kháng |
|---|---|---|---|
| **`S:\JOB\PACX\PACX`** | Local (`S:\`) | ❌ **TUYỆT ĐỐI KHÔNG DEPLOY** | Chứa mã nguồn nội bộ, tài liệu, file `LOCK`, task index và bằng chứng test. **Môi trường staging yêu cầu VPN nội bộ máy anh (`D-WS-86`)**, Cloud không thể truy cập. |
| **`pacx-qa-workspace`** | Local (:3900) | ❌ **KHÔNG NÊN DEPLOY (CHẠY LOCAL)** | Đọc/ghi trực tiếp vào file hệ thống `S:\JOB\PACX\PACX`, spawn tiến trình AI con (`claude`, `gemini`), quản lý semaphores local (`state/slots/`), và phục vụ Dashboard 3D local. |
| **`pacx-auth-bot`** | Local (:3888) | ❌ **KHÔNG NÊN DEPLOY (CHẠY LOCAL)** | Mở trình duyệt Chromium thật qua Playwright kèm Chrome Extension v1.4.0, quét QR code và **kết nối Staging qua VPN công ty của máy anh**. Hosting cloud như Render/Railway/Vercel không có VPN nội bộ sẽ bị chặn IP/Timeout 100%! |
| **`trello-claude-bot`** | Local (:3000) / Cloud | ⚠️ **HYBRID / KHUYÊN DÙNG CHẠY LOCAL** | • **Nếu chạy Local (Khuyên dùng)**: Kết hợp Cloudflare Tunnel hoặc chạy chế độ Poller tự quét Trello mỗi 10–60s. Ưu điểm: gọi trực tiếp `pacx-qa-workspace` và `pacx-auth-bot` với độ trễ 0ms, không lo firewall.<br>• **Nếu deploy Cloud (Render/Railway)**: Chỉ dùng làm Webhook Gateway, khi có task cần chạy phải gửi request về máy local qua tunnel. |
| **`Cloud Vault 2FA`** | [2fa-cloud-vault.vercel.app](https://2fa-cloud-vault.vercel.app/) | ✅ **ĐÃ DEPLOY CLOUD (Vercel)** | Ứng dụng web xem và đồng bộ 2FA OTP qua Firebase giữa điện thoại và máy tính, an toàn và độc lập với staging. |

#### Hosting và lưu trữ miễn phí: nghiên cứu và quyết định (2026-11-15)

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

#### Sao lưu hằng đêm (`lib/backup.mjs`)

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

### 3. Khởi động đồng thời cả 3 Bot trong 1 Terminal (`start-all-bots.cmd`)
Chỉ cần chạy duy nhất 1 file script [`start-all-bots.cmd`](file:///S:/pacx-qa-workspace/start-all-bots.cmd) (gọi [`lib/start-all.mjs`](file:///S:/pacx-qa-workspace/lib/start-all.mjs)):
```powershell
cd S:\pacx-qa-workspace
.\start-all-bots.cmd
```
Script chạy **cả 3 bot chung trong 1 terminal duy nhất** với log phân màu (`[AUTH :3888]`, `[TRELLO :3000]`, `[QA-BOT :3900]`), tự động dọn port cũ, tự mở trình duyệt tới `http://127.0.0.1:3900` & `http://127.0.0.1:3000/dashboard`, và nhấn `Ctrl+C` để tắt đồng thời cả 3.

---

## 🛠️ Thiết Lập Lần Đầu (Chỉ làm 1 lần cho Hugo)

1. **Cài đặt Chrome Extension trên profile `PACX-QA`**:
   - Mở Chrome với profile **`PACX-QA`** -> truy cập `chrome://extensions`.
   - Bật **Developer mode** -> nhấn **Load unpacked** -> chọn thư mục `S:\pacx-auth-bot\chrome-extension`.
   - *(Lưu ý: Gỡ bỏ extension này khỏi profile `Job` / Default để tránh xung đột).*
2. **Thiết lập mã PIN Két sắt (`PACX_VAULT_PIN`)**:
   - Thêm biến môi trường người dùng (User Environment Variable) tên là `PACX_VAULT_PIN` trong Windows (*Settings > System > About > Advanced system settings > Environment Variables*).
   - Khởi động lại Daemon xác thực bằng cách chạy [`S:\pacx-auth-bot\start-bot.bat`](file:///s:/pacx-auth-bot/start-bot.bat).
   - *(Tùy chọn)* Nhập mã PIN một lần vào popup của Chrome Extension (**"Lưu PIN"**) để tính năng tự điền 2FA vẫn hoạt động ngay cả khi Daemon đang tắt.
3. **Đăng nhập Gemini CLI (Tùy chọn)**:
   - Mở terminal chạy lệnh `gemini` một lần để đăng nhập tài khoản Google, sau đó kiểm tra bằng lệnh:
     ```powershell
     .\bot.cmd ai test
     ```
4. **Tài khoản Production (Tùy chọn)**:
   - Nếu cần đăng nhập trên môi trường Production, thêm tài khoản vào Vault với từ khóa `PROD` trong tên nhà phát hành (`issuer`), ví dụ: `PacX - PROD ST SG`. Extension sẽ từ chối mọi tài khoản khác trên môi trường Production để đảm bảo an toàn.
5. **Kiểm tra sức khỏe hệ thống (`bot doctor`)**:
   - Chạy lệnh kiểm tra tổng thể và đảm bảo không có dòng nào báo `MISSING`:
     ```powershell
     .\bot.cmd doctor
     ```

---

## 🚀 Cách Chạy & Sử Dụng Nhanh (Quick Start)

Mở terminal tại thư mục `S:\pacx-qa-workspace`:

```powershell
cd S:\pacx-qa-workspace

# 1. Kiểm tra cấu hình, CLI, bản build auth-bot, prompts và phân quyền AI
.\bot.cmd doctor

# 2. Chạy quy trình QA cho 1 hoặc nhiều task Trello (thẻ phải đang ở cột Internal QA - Gate 1)
.\bot.cmd run 350                         # Chạy 1 task
.\bot.cmd run 350 351 352 --site SG       # Chạy nhiều task trong cùng 1 phiên (dùng chung giới hạn slot)
.\bot.cmd launch 350 351                  # Mở mỗi task trên 1 cửa sổ Console riêng biệt (chạy song song)

# 3. Chế độ Tự động quét & Giám sát định kỳ (Auto / Watch)
.\bot.cmd auto                            # Quét 1 lần: tiếp tục các task dang dở & chạy Retest các case "Ready for Retest"
.\watch.cmd                               # Tự động quét mỗi 30 phút (Thứ 2 - Thứ 6, 08:00 - 18:00 giờ Việt Nam) kèm Dashboard

# 4. Bảng điều khiển trực quan (Live Dashboard 3D) & Kiểm tra trạng thái
.\dashboard.cmd                           # Mở Live Dashboard tại http://127.0.0.1:3900 (watch.cmd cũng tự mở trang này)
.\bot.cmd status                          # Xem bảng trạng thái các task, vòng retest, các slot đang chạy, PACX LOCK, chi phí
.\bot.cmd quality 350                     # Báo cáo chất lượng task: PASS/FAIL, kỹ thuật test theo case, case API, làn chạy, ma trận AC x kỹ thuật, thiếu sót

# 5. Phê duyệt các cổng kiểm soát (Gates) của Hugo
.\bot.cmd approve 350 gate2               # Phê duyệt Gate 2 sau khi Hugo đã duyệt bộ test case trên Google Sheet tab #350
.\bot.cmd approve 350 gap                 # Phê duyệt các test case bổ sung (gap cases) phát sinh trong vòng Retest
.\bot.cmd approve 350 review              # Chấp nhận kết quả để đi tiếp khi bước Independent Review báo FAIL 2 lần

# 6. Cập nhật tài liệu (Playbook 07) & Đóng / Xóa task (Close-out chuẩn, Đóng ngang hoặc Xóa file khỏi máy)
.\bot.cmd doc 350 "4.3 Domain renewal"    # Chạy Playbook 07 cho mục tài liệu được giao (khi task ở Gate 5 và 100% Pass)
.\bot.cmd close 350                       # Đóng task chuẩn sau khi xong Playbook 08: kiểm tra Proof, tạo manifest, dọn file vào _to_delete/
.\bot.cmd abort 350 "Huỷ giữa chừng"      # ĐÓNG NGANG TASK bất kỳ lúc nào (hoặc: .\bot.cmd close 350 --force): tắt ngay mọi sub-agent và đánh dấu CLOSED
.\bot.cmd delete 350                      # XÓA FILE TASK KHỎI MÁY (hoặc nút 🗑️ Xóa file trên Dashboard): xóa state/350.json, logs/350, gates/350.* và ẩn khỏi danh sách

# 7. Chỉnh Model AI & Profile hoạt động (CLI hoặc trực tiếp trên thanh công cụ Dashboard 3D)
.\bot.cmd ai show                         # Xem model AI đang gán cho từng loại sub-agent
.\bot.cmd ai profile hybrid               # Chuyển Profile AI (claude | hybrid | gemini-max | cheap)
.\bot.cmd ai set plan claude:opus         # Chỉnh model AI cho từng job (hoặc all)
.\bot.cmd ai unset                        # Khôi phục mặc định theo Profile

# 8. Tạm dừng hoặc chạy lại một phần công việc
.\bot.cmd stop 350                        # Tạm dừng các sub-agent đang chạy của task #350 (task vẫn giữ trạng thái mở để chạy tiếp sau)
.\bot.cmd reset 350 cases                 # Xóa trạng thái và chạy lại các job có tên bắt đầu bằng "cases" của task #350
.\bot.cmd retest 350                      # Kích hoạt vòng Retest thủ công cho task #350 (có thể chỉ định số case: 1,2,5)
```

> **Kiểm thử hệ thống nội bộ (Self-test không tốn token, không chạm vào thư mục PACX thật):**
> ```powershell
> .\test\selftest.cmd
> powershell -File .\test\dashboard-test.ps1
> ```

---

## 🔄 Quy Trình Xử Lý Cho Từng Task (Pipeline)

Mỗi task đi qua chuỗi các giai đoạn (Stages) tuần tự; bên trong mỗi giai đoạn, các tác vụ con (Workers) được chia nhỏ và chạy song song:

| Giai đoạn (Stage) | Các Job thực thi (Chạy song song trong cùng stage) | AI Mặc định | Đầu ra (Output) |
| :--- | :--- | :--- | :--- |
| **`plan`** | Kiểm tra Gate 1 (thẻ phải ở cột *Internal QA*, chỉ đọc), đọc nội dung thẻ Trello, tách thành 2–6 module. | `claude:opus` (Browser) | `card.md`, `plan.json`, `card-summary.md` |
| **`analyze`** | Mỗi worker phân tích 1 module (2–6 workers) -> tổng hợp (`analyze-merge`). | `claude:opus` | `analysis.md` |
| **`cases`** | 5 nhánh thiết kế test case song song (`valid`, `special`, `hard`, `related`, `api`); kỹ thuật EP, BVA, Decision Table, State Transition, Pairwise, Error Guessing, White-Box Gap, API; plan.md có ma trận AC x kỹ thuật -> gộp lại (`cases-merge`). | `claude:opus` | `project/test-cases/<ID>.csv` |
| **`review-cases`** | **Independent Reviewer** kiểm tra độc lập (theo `reviewer-checklist.md` mục 2); nếu FAIL -> tự sửa 1 vòng -> duyệt lại; nếu FAIL lần 2 -> dừng ở `REVIEW_FAILED`. | `claude:sonnet` | `review-cases.md` |
| **`sheet`** | Ghi bộ test case lên Google Sheet vào tab `#<ID>`. | `claude:sonnet` (Browser) | Tab `#<ID>` trên Sheet |
| **⏸️ `GATE 2`** | **Chờ Hugo duyệt bộ Test Case trên Google Sheet.** | *(Hugo)* | Chạy: `bot approve <ID> gate2` |
| **`execute`** | Kiểm tra kết nối Staging (nếu quên bật VPN -> báo `BLOCKED`). Chạy song song 2 làn (Hybrid Lanes) nếu có case Storefront trong `lanes.json`:<br>• **Làn Playwright (`execute-sf`)**: Dùng profile đã đăng nhập bởi `pacx-auth-bot`.<br>• **Làn Chrome (`execute`)**: Chạy các case Admin.<br>• **Làn API (`execute-api`, từ 2026-11-14)**: case trong `lanes.json` mục `api` chạy qua `pacx-auth-bot cli api` bằng token của phiên tài khoản test (không trình duyệt, song song với 2 làn kia).<br>• **Smoke gate**: login-storefront của site FAIL (task không phải về auth/payment) -> task BLOCKED và tự chạy lại khi site xanh, không ghi FAIL giả.<br>Sau đó `execute-publish` tải bằng chứng lên Drive và cập nhật Sheet. | `claude:sonnet` (Browser + Playwright) | `execution.md`, `execution-playwright.md`, bằng chứng (evidence), `fails.json` |
| **`review-results` (+ `auth-smoke`)** | Reviewer độc lập kiểm tra kết quả (mục 3); nếu `plan.touchesAuthPayment = true`, tự động chạy thêm CLI smoke của `pacx-auth-bot` (`login`, `registration`, `purchase`). | `claude:sonnet` + CLI | `review-results.md`, `auth-smoke.json` |
| **`bugs` + `audit`** | Tạo báo cáo lỗi cho từng case Fail (song song) + tổng hợp báo cáo kiểm toán (Audit). | `claude:sonnet` | `outputs/bugs/<ID>/`, `report.md` |
| **`state`** | Giữ khóa `PACX LOCK` và cập nhật các file trạng thái dùng chung của dự án PACX. | `claude:sonnet` | `task-index`, `activity-log`, `briefing`, `handoff` |
| **⏸️ `WAITING_FOR_FIX` / `GATE 5`** | **Hugo gửi bug cho Dev hoặc ra quyết định Release.** | *(Hugo)* | - |

---

## 🔁 Các Luồng Chuyên Biệt (Retest, Documentation, Close-out)

### 1. Tự động Kiểm thử lại — Retest (Playbook 06)
- Khi chạy `bot auto` hoặc `watch.cmd`, nếu phát hiện task đang ở trạng thái `WAITING_FOR_FIX` và trên Google Sheet có các test case được chuyển trạng thái sang **`Ready for Retest`**, Bot sẽ tự động kích hoạt **Vòng Retest N**:
  `retest-plan` (phân tích bản vá, chọn case chạy lại + case lân cận + hồi quy, phát hiện gap cases) ➔ `retest-execute` ➔ `review-results` (+ `auth-smoke`) ➔ `bugs` + `audit` ➔ `state`.
- Nếu phát hiện **test case bổ sung mới (Gap Cases)**, Bot sẽ ghi các case đó vào tab trên Sheet và tạm dừng ở trạng thái `WAITING_GATE2_GAP` cho tới khi Hugo duyệt bằng lệnh:
  ```powershell
  .\bot.cmd approve <ID> gap
  ```
  Sau khi duyệt, Bot sẽ chỉ thực thi đúng các gap cases mới đó.

### 2. Cập nhật Tài liệu Chính thức — Documentation (Playbook 07)
- Khi Hugo giao phạm vi cập nhật tài liệu bằng lệnh:
  ```powershell
  .\bot.cmd doc <ID> "<Tên mục tài liệu>"
  ```
- **Điều kiện an toàn**: Bot sẽ từ chối thực thi nếu task chưa tới `Gate 5` hoặc vẫn còn bất kỳ case nào bị `Fail`.
- Job này (luôn dùng `claude:opus`) sẽ kiểm tra lại toàn bộ các case đều đã `Pass`, chỉnh sửa trực tiếp trên Google Doc chính thức, đồng thời xuất bản ghi thay đổi tại `project/docs/drafts/<ID>-doc-change-record.md` và `doc-report.md` để Hugo rà soát.

### 3. Đóng Task & Dọn dẹp — Close-out (Rules 11)
- Chỉ chạy sau khi Hugo xác nhận task đã hoàn tất và đóng hoàn toàn:
  ```powershell
  .\bot.cmd close <ID>
  ```
- Yêu cầu phải có sẵn `report.md` (chứa phần Audit + Release Gate).
- Agent kiểm tra lại toàn bộ bằng chứng (Proof), lập danh sách `cleanup-manifest.txt` + `close-check.md`, chạy thử `tools\close-task.cmd <ID> -WhatIf` rồi chạy thật `tools\close-task.cmd <ID>` (chỉ di chuyển các file tạm vào thư mục `_to_delete/<ID>/`, **tuyệt đối không xóa vĩnh viễn**).
- Cuối cùng, job `state` cập nhật dòng trạng thái của task trong `task-index` thành `CLOSED` dưới khóa `PACX LOCK`. Hugo tự kiểm tra và xóa `_to_delete/<ID>/` khi cần.

---

## 🖥️ Bảng Điều Khiển Hợp Nhất: Dynamic 3D AI Office & 2D Operations (`dashboard.cmd`)

> **Không tách thành 2 dashboard rời rạc và cách khởi chạy hoàn toàn KHÔNG thay đổi!**
> Vẫn dùng đúng một lệnh duy nhất `.\dashboard.cmd` (hoặc `.\watch.cmd` / `.\bot.cmd dashboard [--port 3900] [--no-open]`) tại địa chỉ **`http://127.0.0.1:3900`**.

Trang Dashboard tại `http://127.0.0.1:3900` được thiết kế với **bố cục Full-Screen 3D (`100% W × 100vh H`) ở màn hình chính phía trên** và **Khu điều hành 6 Tab ở phía dưới (`#opsDock`)**:

1. **Màn hình chính Full-Screen (`100% W × 100vh H`) — Không gian 3D Văn phòng AI Động (`lib/web/office3d.js`)**:
   - **Hiển thị tràn màn hình (`100vw × 100vh`)**: Bao gồm thanh Header siêu gọn, dải 8 chỉ số KPI trực tiếp, và khung 3D Isometric chiếm trọn phần còn lại của màn hình đầu tiên. Hỗ trợ nút **`📐 Ẩn/Hiện Sidebar`** để mở rộng cảnh 3D tràn 100% chiều ngang.
   - **Project-Aware (Nhận thức toàn dự án)**: Tự động khám phá mọi Agent, Sub-Agent, Prompt (`prompts/*.md` kèm phân tích ngữ nghĩa nội dung), cấu hình AI (`config/ai.json`), sổ cái `task-index.md` của `S:\JOB\PACX\PACX` (chế độ chỉ đọc), cùng 3 bot đồng hành: **`pacx-auth-bot`** (`:3888`, két 2FA TOTP, cấu hình cổng thanh toán `site-gateways.json`), **`trello-claude-bot`** (`:3000`, poller thẻ Trello & commit smoke) và **`dev-watch-bot`** (quét CVE/EOL).
   - **Real-Time (Đồng bộ tức thời `<200ms`)**: Kết hợp `fs.watch` theo dõi trực tiếp các thư mục trạng thái/log/cấu hình trên đĩa với luồng đẩy **Server-Sent Events (`/api/events/stream`)** và chu kỳ poll dự phòng 3 giây.
   - **Self-Organizing (Tự động tổ chức không gian 3D)**:
     - Tự động tạo phòng, bàn làm việc và đường cong chuyển giao nhiệm vụ 3D theo dữ liệu thực tế (không giới hạn hay cố định 10 vai trò). Sub-agent tạm thời tự xuất hiện khi được sinh ra và tự thu hồi bàn vào mục lưu trữ (`Archived History`) khi hoàn tất.
     - Các phòng đang có tác vụ chạy tự động di chuyển vào **vành đai trong (`INNER_ACTIVE`)** sát trung tâm chỉ huy; các phòng rảnh lùi ra **vành đai ngoài (`OUTER_STANDBY`)**.
     - Hỗ trợ chuyển đổi tức thì 3 chế độ cấu trúc trên thanh công cụ 3D: **`🧬 Swarm (Auto)`** (theo cụm Task & cường độ hoạt động), **`🌳 Hierarchy`** (theo cây phân cấp `Parent → Child`), và **`🗂️ Project Ecosystem`** (gom theo từng kho mã nguồn dự án).
   - **11 Trạng thái thực thi thực tế**: `WORKING`, `PROCESSING`, `DELEGATING`, `WAITING`, `COMPLETED`, `FAILED`, `BLOCKED`, `PAUSED`, `DISCONNECTED`, `IDLE`, `UNKNOWN` (hỗ trợ click vào nhân vật 3D hoặc đường nối 3D để xem chi tiết và điều hướng `Parent ↔ Child ↔ Workflow`).
   - **Tách biệt tuyệt đối `🟢 LIVE MODE` và `🟠 DEMO MODE`**: Mặc định luôn chạy ở `LIVE MODE` (100% dữ liệu thực); khi bấm nút chuyển sang `DEMO MODE`, hệ thống chạy dữ liệu mô phỏng cô lập hoàn toàn, không bao giờ trộn lẫn với dữ liệu thật.
2. **Khu Điều Hành 6 Tab Phía Dưới (`#opsDock` — kèm huy hiệu đếm số lượng trực tiếp)**:
   - **Tab 1 — `🏢 Tầng 2D & Chờ Duyệt`**: Bảng `Chờ anh xử lý` (kèm lệnh copy 1-click) và `Tầng Văn Phòng 2D Theo Task` (`lib/web/office.js`) với thanh công cụ khởi chạy task mới (`Chạy task`), nút phê duyệt nhanh (`Duyệt Gate 2`, `Duyệt gap`, `Chấp nhận review`) và nút `Dừng`.
   - **Tab 2 — `⚡ Sub-Agents & Slot`**: Danh sách `Sub agent đang làm việc`, trạng thái các `Slot dùng chung` (`session`, `browser`, `playwright`, `writer`) và `Các lượt chạy bot` (PID).
   - **Tab 3 — `⏱️ Dòng Thời Gian Sự Kiện (SSE)`**: Nhật ký sự kiện chuẩn hóa theo thời gian thực với bộ lọc đa chiều (`Project`, `Workflow`, `Agent`, `Status` và ô tìm kiếm).
   - **Tab 4 — `🤖 Bot Đồng Hành (Auth & Trello)`**: Báo cáo smoke ma trận 4 site × 4 luồng, Gateway Intel Stripe/Xendit, Commit Smoke và Card Briefs.
   - **Tab 5 — `📋 Tất Cả Task & Nhật Ký Log`**: Bảng tiến độ chi tiết của toàn bộ task trong `runs/` và luồng log thực thi gần nhất.
   - **Tab 6 — `🔌 Độ Phủ Telemetry & Adapter`**: Bảng kiểm toán trạng thái kết nối của từng adapter dữ liệu trong hệ sinh thái.

### Các API Endpoint của Dashboard (`http://127.0.0.1:3900`):
- `GET /api/state`: Toàn bộ trạng thái thực thi (tương thích ngược 100% với bản cũ + bổ sung `agentRegistry`, `workflows`, `officeLayout`, `events`, `telemetryAudit`).
- `GET /api/discovery`: Dữ liệu khám phá kiến trúc dự án, danh bạ Agent, đồ thị Workflow và bố cục 3D.
- `GET /api/events`: Danh sách sự kiện chuẩn hóa (hỗ trợ lọc qua query params `projectId`, `workflowId`, `agentId`, `taskId`, `status`, `limit`).
- `GET /api/events/stream`: Luồng đẩy thời gian thực Server-Sent Events (`state_snapshot` & `telemetry`).
- `POST /api/action`: Thực thi lệnh `run`, `approve`, `stop` từ giao diện web (có bảo vệ chống CSRF/DNS rebinding).
- `GET /api/admin/me`, `POST /api/admin/login|logout|password`, `GET|POST /api/admin/registry`: tài khoản quản trị và cấu hình dự án (mục Cấu hình, xem dưới).

### Thêm dự án và bot (mục Cấu hình, chỉ tài khoản quản trị) (2026-11-15)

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

---

## 🧠 Cấu Hình & Điều Phối Đa Mô Hình AI (`lib/ai.mjs`, `config/ai.json`)

Hệ thống hỗ trợ kết hợp linh hoạt giữa **Claude** và **Gemini**:
- **Nhà cung cấp (Providers)**:
  - `claude`: Có quyền ghi file và điều khiển trình duyệt qua tiện ích *Claude in Chrome*.
  - `gemini`: Chạy ở chế độ chỉ đọc (`--approval-mode plan`); Bot thu nhận phản hồi của Gemini và lưu thành file đầu ra duy nhất của job đó.
- **Các Hồ sơ AI (Profiles) dựng sẵn**:
  - `claude` *(Mặc định)*: Phân tầng Opus / Sonnet theo đúng quy chuẩn trong `CLAUDE.md` mục 16.
  - `hybrid`: Dùng **Gemini** để phân tích module, thiết kế các nhánh test case, viết bug, làm audit và thực hiện Independent Review; dùng **Claude** để tổng hợp (merge) và thực thi trên trình duyệt.
  - `gemini-max`: Ưu tiên tối đa Gemini cho mọi tác vụ được phép.
  - `cheap`: Cấu hình tiết kiệm chi phí nhất.
- **Chuỗi dự phòng tự động (Fallback Chains)**:
  - Ví dụ `["gemini:pro", "claude:opus"]`: Nếu Gemini chưa cài, hết hạn mức, gặp lỗi hoặc quá thời gian (timeout), hệ thống tự động chuyển sang model kế tiếp trong chuỗi. *(Các trạng thái nghiệp vụ như `BLOCKED`, `NEED_LOGIN`, `NEED_HUMAN` sẽ dừng ngay mà không chuyển chuỗi).*
- **Quy tắc an toàn cố định**: Mọi job thao tác trình duyệt (`browser`) hoặc ghi nhiều file luôn bắt buộc chạy bằng **Claude**.

### Các lệnh quản lý AI:
```powershell
.\bot.cmd ai show                                           # Xem bảng phân bổ AI hiện tại cho từng loại job
.\bot.cmd ai profiles                                       # Xem danh sách các profile AI có sẵn
.\bot.cmd ai profile hybrid                                 # Chuyển toàn cục sang profile "hybrid"
.\bot.cmd ai set reviewCases gemini:pro,claude:sonnet       # Tùy chỉnh chuỗi AI cho 1 loại job (lưu vào config/ai.local.json)
.\bot.cmd ai unset reviewCases                              # Khôi phục mặc định cho loại job đó (bỏ tên job để xóa toàn bộ tùy chỉnh)
.\bot.cmd ai test                                           # Kiểm tra kết nối thực tế tới Claude CLI và Gemini CLI

# Chạy 1 lần với cấu hình AI ghi đè trực tiếp trên dòng lệnh:
.\bot.cmd run 350 --profile hybrid --ai audit=claude:sonnet
```

---

## 🔐 Tích Hợp Với `pacx-auth-bot` (`S:\pacx-auth-bot`)

1. **Qua Chrome Extension (Profile `PACX-QA`)**:
   - Tự động đăng nhập và đăng ký trên môi trường Staging theo lệnh điều khiển (`PACX_CMD_SF_LOGIN`, `PACX_CMD_ADMIN_LOGIN`, `PACX_CMD_REGISTER_INDIV`, `PACX_CMD_REGISTER_CORP`).
   - Tự động lấy và điền mã 2FA TOTP.
   - Tự động điền thẻ thanh toán Test khi trang Stripe/Xendit được mở từ Staging và đang ở chế độ Test (**không bao giờ tự bấm nút Pay**).
   - Ghi nhận trạng thái rõ ràng trên DOM của trang: `data-pacx-env`, `data-pacx-payment-gate`, `data-pacx-card-filled`.
   - Trên môi trường **Production**: Chỉ cho phép đăng nhập + điền 2FA với các tài khoản có gắn nhãn `PROD`; khóa hoàn toàn tính năng đăng ký và điền thẻ test.
2. **Qua CLI Smoke Test**:
   - Khi task có liên quan tới luồng xác thực hoặc thanh toán (`plan.touchesAuthPayment = true`), Bot tự động gọi:
     ```powershell
     node S:\pacx-auth-bot\dist\cli.js smoke --site SG --task 350 --json
     ```
   - Kết quả trả về mã thoát `0` (PASS), `1` (FAIL), hoặc `2` (BLOCKED) dựa trên các tín hiệu xác thực thực tế.

---

## 🛡️ Cơ Chế Chạy Song Song & Đảm Bảo An Toàn

- **Điều phối bằng File Semaphores (`state/slots/`)**: Được chia sẻ chung giữa mọi tiến trình và cửa sổ console:
  - `maxParallelSessions` (mặc định `4` phiên chạy đồng thời).
  - `browserSlots` (mặc định `1` cửa sổ Chrome: các job dùng trình duyệt sẽ xếp hàng chạy tuần tự từng job một để không tranh chấp tab).
  - `playwrightSlots` (làn Playwright chạy song song độc lập với làn Chrome).
  - `writer` (chỉ 1 tiến trình được ghi trạng thái chung tại một thời điểm).
  - Tự động thu hồi khóa bị treo (stale locks) nếu tiến trình giữ khóa đã tắt.
- **Bảo vệ file dùng chung của PACX**: Các file tổng hợp (`task-index`, `activity-log`, `briefing`, `handoff`) chỉ được phép cập nhật ở bước `state` dưới sự bảo vệ của `PACX LOCK`.
- **Cô lập môi trường thực thi**: Mọi tiến trình Claude con đều áp dụng danh sách chặn `.claude/settings.json` + `config/session-settings.json`, chạy với cờ `--permission-mode dontAsk`, và tự động xóa toàn bộ biến môi trường nhạy cảm (`DISCORD_WEBHOOK_URL`, `TRELLO_KEY`, `TRELLO_TOKEN`, `GH_TOKEN`) trước khi khởi chạy. Tối đa 6 workers cho mỗi task.

---

## 📂 Cấu Trúc Thư Mục Dự Án

```text
S:\pacx-qa-workspace\
├── config/
│   ├── bot.json                    # Cấu hình đường dẫn PACX, giới hạn slot song song, timeout, lịch watch
│   ├── ai.json                     # Định nghĩa các AI profiles (claude, hybrid, gemini-max, cheap)
│   ├── ai.local.json               # Cấu hình AI tùy chỉnh cục bộ của người dùng (tự sinh khi dùng bot ai)
│   └── session-settings.json       # Quy tắc bảo mật bổ sung cho các phiên chạy Claude CLI
├── docs/
│   ├── PROJECT-DISCOVERY-REPORT.md # Báo cáo kiểm toán & khám phá kiến trúc toàn hệ sinh thái dự án
│   ├── PLAN-3-BOTS.md              # Kiến trúc phối hợp giữa 3 bot (pacx-qa-workspace, pacx-auth-bot, trello-claude-bot)
│   └── pacx-rule-proposals.md      # Các đề xuất cải tiến quy tắc cho kho PACX (để Hugo xem xét áp dụng)
├── lib/
│   ├── adapters.mjs                # Adapter đọc telemetry đa dự án (Orchestrator, PACX, Auth-Bot, Trello-Bot, Dev-Watch)
│   ├── state-engine.mjs            # Agent Registry động, suy luận ngữ nghĩa Prompt & máy trạng thái 11-state
│   ├── workflow-engine.mjs         # Tái tạo đồ thị Workflow & bộ sinh bố cục 3D tự tổ chức (Swarm / Hierarchy / Ecosystem)
│   ├── events.mjs                  # Chuẩn hóa 14 loại sự kiện, khử trùng lặp & phát luồng SSE thời gian thực
│   ├── activity.mjs                # Trích xuất hành động trực tiếp từ bản ghi .claude.jsonl / .gemini.jsonl
│   ├── progress.mjs                # Tính toán phần trăm tiến độ và ước lượng ETA cho từng giai đoạn
│   ├── ai.mjs                      # Bộ điều phối đa mô hình AI (Claude / Gemini + Fallback chains)
│   ├── dashboard.mjs               # Máy chủ HTTP hợp nhất Live Dashboard 3D + 2D + fs.watch SSE (http://127.0.0.1:3900)
│   └── web/
│       ├── office3d.js             # Engine Three.js Isometric 3D AI Office động (Project-Aware, Real-Time, Self-Organizing)
│       ├── office.js               # Giao diện Tầng văn phòng 2D theo từng Task & nút điều khiển nhanh
│       └── office.css              # Bảng kiểu dáng giao diện sáng/tối và hiệu ứng 11 trạng thái Agent
├── prompts/                        # Các khuôn mẫu Prompt cho từng giai đoạn (_common.md, _auth.md, plan.md, ...)
├── test/                           # Bộ kịch bản kiểm thử nội bộ (selftest.cmd, dashboard-test.ps1)
├── state/                          # Lưu trữ trạng thái từng task (<ID>.json) và khóa slot (state/slots/)
├── gates/                          # Lưu trữ các cờ phê duyệt Gate của Hugo (<ID>.gate2, <ID>.gap, ...)
├── logs/                           # Nhật ký hoạt động tổng (bot.log) và bản ghi chi tiết từng job (<ID>/<job>.jsonl)
├── bot.mjs                         # Nhân điều phối chính (Core Engine & CLI)
├── bot.cmd                         # Wrapper gọi nhanh lệnh bot trên Windows
├── watch.cmd                       # Script chạy vòng lặp giám sát tự động mỗi 30 phút (T2-T6, 08:00-18:00)
└── dashboard.cmd                   # Script mở nhanh bảng điều khiển hợp nhất Live Dashboard (3D + 2D)
```
