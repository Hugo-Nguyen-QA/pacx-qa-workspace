/*
 * PACX unified dashboard shell (:3900). One page, sections in a left nav (hash routes).
 * Data: /api/state (SSE state_snapshot on /api/events/stream, polling only as a fallback) and /api/hub
 * (live data of pacx-auth-bot :3888 and trello-claude-bot :3000, fetched by the :3900 server; the browser never calls
 * the other ports except through the /api/auth/* proxy for live 2FA codes). Actions: window.pacxAct (office.js).
 * The 3D office lives in office3d.js (ES module) and reads window.PacxUI + the 'pacx:state' event.
 */
(function () {
  'use strict';
  var REFRESH = Math.max(2, Number(window.PACX_REFRESH_SEC) || 3);
  var SITES = ['SG', 'MY', 'TH', 'PH'];
  var SITE_NAME = { SG: 'Singapore', MY: 'Malaysia', TH: 'Thailand', PH: 'Philippines' };
  // labels from pacx-auth-bot src/qa-engine/registry.ts FLOW_META (core suite order)
  var FLOW_META = [
    ['login-storefront', 'Đăng nhập Individual'], ['login-corporate', 'Đăng nhập Corporate'], ['login-portal', 'Đăng nhập Admin Portal'],
    ['register-individual', 'Đăng ký Individual'], ['register-corporate', 'Đăng ký Corporate'], ['purchase', 'Mua hàng (cổng của site)'],
    ['purchase-decline', 'Thẻ bị từ chối'], ['purchase-3ds', 'Stripe 3DS'], ['cart', 'Giỏ hàng'], ['domain-search', 'Tìm tên miền'],
    ['catalog', 'Danh mục và giá'], ['org-switch', 'Cách ly Multi-Organization'], ['portal-nav', 'Các trang chính Portal'],
    ['data-import', 'Import dữ liệu Organizations'], ['api-core', 'API test (dương, âm, quyền, validation)'],
  ];
  var FLOW_LABEL = {}; FLOW_META.forEach(function (f) { FLOW_LABEL[f[0]] = f[1]; });
  var FLOW_ORDER = {}; FLOW_META.forEach(function (f, i) { FLOW_ORDER[f[0]] = i; });

  /* ---------- helpers (backed by window.PacxShared) ---------- */
  var _SH = window.PacxShared || {};
  var $ = function (id) { return document.getElementById(id); };
  var esc = _SH.esc || function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var attr = function (o) { return esc(JSON.stringify(o)); };
  var TZ = (_SH.getTz && _SH.getTz()) || (window.PacxDayNight && window.PacxDayNight.location && window.PacxDayNight.location.tz) || 'Asia/Ho_Chi_Minh';
  var fmt = _SH.fmtDateTime || function (iso, opt?) {
    if (!iso) return '-';
    var d = new Date(iso); if (isNaN(d.getTime())) return String(iso);
    try { return d.toLocaleString('vi-VN', Object.assign({ timeZone: TZ, hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }, opt || {})); } catch (_) { return d.toLocaleString('vi-VN'); }
  };
  var fold = _SH.fold || function (title, body, o?) { return '<details class="px-fold"' + (o && o.open ? ' open' : '') + '><summary class="px-fold-sum"><b>' + esc(title) + '</b></summary><div class="px-fold-body">' + body + '</div></details>'; };
  var ago = function (iso) {
    if (!iso) return '-';
    var s = (Date.now() - Date.parse(iso)) / 1000; if (isNaN(s)) return '-';
    if (s < 0) return 'sắp tới';
    if (s < 60) return 'vừa xong';
    if (s < 3600) return Math.floor(s / 60) + ' phút trước';
    if (s < 86400) return Math.floor(s / 3600) + ' giờ trước';
    return Math.floor(s / 86400) + ' ngày trước';
  };
  var dur = function (s) { if (s == null || isNaN(s)) return '-'; s = Math.max(0, Math.round(s)); return s < 60 ? s + ' giây' : s < 3600 ? Math.floor(s / 60) + ' phút' : Math.floor(s / 3600) + ' giờ ' + Math.floor(s % 3600 / 60) + ' phút'; };
  function statusClass(st) {
    var s = String(st || '').toUpperCase();
    if (/^(PASS|DONE|COMPLETED|CLOSED|OK|ONLINE|GO|SUCCESS|PASSED|MERGED)/.test(s)) return 'is-pass';
    if (/(FAIL|ERROR|DISCONNECTED|HOLD|CRASH)/.test(s)) return 'is-fail';
    if (/BLOCKED|STOP/.test(s)) return 'is-blocked';
    if (/(WAIT|NEED|REVIEW|QUEUED|PENDING|SCHEDULED)/.test(s)) return 'is-waiting';
    if (/(RUNNING|WORKING|PROCESSING|DELEGATING|ACTIVE|SCANNING)/.test(s)) return 'is-running';
    return 'is-skipped';
  }
  var pill = function (st, label?) { return '<span class="px-status ' + statusClass(st) + '">' + esc(label == null ? st || '-' : label) + '</span>'; };
  var priClass = function (p) {
    var k = String(p || '').toLowerCase();
    if (k === 'critical') return 'pri-critical';
    if (k === 'high') return 'pri-high';
    if (k === 'medium') return 'pri-medium';
    if (k === 'low') return 'pri-low';
    if (k === 'tbc/tbd') return 'pri-tbc';
    if (k === 'trivial') return 'pri-trivial';
    if (k === 'on hold') return 'pri-hold';
    if (k === 'postpone') return 'pri-postpone';
    return '';
  };
  var priPill = function (p) { var c = priClass(p); return c ? '<span class="pri-badge ' + c + '">' + esc(p) + '</span>' : ''; };
  var flowLabel = function (f) { return FLOW_LABEL[f] || f; };
  var worst = function (list) {
    var rank = { 'is-fail': 4, 'is-blocked': 3, 'is-waiting': 2, 'is-running': 2, 'is-pass': 1, 'is-skipped': 0 };
    var best = null; (list || []).forEach(function (s) { if (!best || rank[statusClass(s)] > rank[statusClass(best)]) best = s; });
    return best;
  };
  function svg(d) { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>'; }
  var IC = {
    copy: svg('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>'),
    check: svg('<path d="M5 12l5 5L20 7"/>'),
    play: svg('<path d="M7 4v16l13-8z"/>'),
    refresh: svg('<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>'),
    alert: svg('<path d="M12 3 2 21h20z"/><path d="M12 10v5M12 18h.01"/>'),
    off: svg('<path d="M2 2l20 20"/><path d="M8.5 16.5a5 5 0 0 1 7 0M5 13a10 10 0 0 1 5.2-2.8M19 13a10 10 0 0 0-2.2-1.6M12 20h.01"/>'),
    ext: svg('<path d="M7 17 17 7M9 7h8v8"/>'),
    x: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
    trash: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
    pause: svg('<path d="M8 5v14M16 5v14"/>'),
    key: svg('<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3"/>'),
    card: svg('<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>'),
    broom: svg('<path d="M19 3 9 13M7 14l3 3-4 4-4-1-1-4z"/>'),
    search: svg('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>'),
    edit: svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>'),
  };
  var cache = {};
  /** Replace innerHTML only when it changed; keeps typed input values, open <details> folds, scroll position, and focus across refreshes. */
  function setHTML(el, html) {
    if (typeof el === 'string') el = $(el);
    if (!el || cache[el.id] === html) return;
    var winY = window.scrollY;
    var keep = {}; var focus = document.activeElement && el.contains(document.activeElement) ? document.activeElement.id : null;
    el.querySelectorAll('input[id],textarea[id]').forEach(function (i) {
      if (i.classList && (i.classList.contains('doc-chk') || i.classList.contains('doc-fchk'))) return;
      if (i.type !== 'checkbox') keep[i.id] = i.value; else keep[i.id] = i.checked;
    });
    var foldKey = function (d) {
      if (d.id) return '#' + d.id;
      var t = d.querySelector && (d.querySelector('.px-fold-t') || d.querySelector('summary'));
      return t ? String(t.textContent || '').trim() : '';
    };
    var openFolds = {};
    el.querySelectorAll('details').forEach(function (d) {
      if (!d.open) return;
      var k = foldKey(d);
      if (k) openFolds[k] = true;
    });
    el.innerHTML = html; cache[el.id] = html;
    Object.keys(keep).forEach(function (id) { var i = document.getElementById(id); if (!i) return; if (i.type === 'checkbox') i.checked = keep[id]; else if (keep[id] && !i.value) i.value = keep[id]; });
    el.querySelectorAll('details').forEach(function (d) {
      var k = foldKey(d);
      if (k && openFolds[k]) d.open = true;
    });
    if (focus && document.getElementById(focus)) document.getElementById(focus).focus();
    if (el.id !== 'meta' && el.id !== 'navHealth' && Math.abs(window.scrollY - winY) > 2) {
      window.scrollTo(window.scrollX, winY);
    }
  }
  function toast(text, isErr?) {
    var t = $('toast'); if (!t || !text) return;
    t.textContent = text; t.className = 'toast' + (isErr ? ' is-err' : ''); t.hidden = false;
    clearTimeout((toast as any)._t); (toast as any)._t = setTimeout(function () { t.hidden = true; }, isErr ? 9000 : 6000);
  }
  var act = function (payload, confirmText?) { if (window.pacxAct) window.pacxAct(payload, confirmText || ''); };
  var actBtn = function (payload, label, cls?, confirmText?, icon?, title?) {
    return '<button type="button" class="btn ' + (cls || '') + '" data-act="' + attr(payload) + '"' + (confirmText ? ' data-confirm="' + esc(confirmText) + '"' : '') + (title ? ' title="' + esc(title) + '"' : '') + (S && S.canAct ? '' : ' disabled') + '>' + (icon || '') + esc(label) + '</button>';
  };
  var copyBtn = function (text, label?) { return '<button type="button" class="btn sm ghost" data-copy="' + esc(text) + '" title="Sao chép">' + IC.copy + (label ? esc(label) : '') + '</button>'; };
  var card = function (title, body, opts?) {
    opts = opts || {};
    return '<div class="card' + (opts.cls ? ' ' + opts.cls : '') + '"' + (opts.id ? ' id="' + opts.id + '"' : '') + '><div class="card-h"><h2>' + title + '</h2>' + (opts.sub ? '<span class="sub">' + opts.sub + '</span>' : '') + (opts.actions ? '<div class="actions">' + opts.actions + '</div>' : '') + '</div>' + body + '</div>';
  };
  /* ---------- glossary: every metric explained where it is shown ---------- */
  var GLOSS = {
    'VU': 'Virtual User: số người dùng ảo gửi request song song cùng lúc. 20 VU = 20 luồng bắn request liên tục.',
    'Reqs': 'Tổng số request đã gửi trong giai đoạn này.',
    'Tổng request': 'Tổng số request đã gửi và số request trả về thành công (HTTP 2xx/3xx).',
    'RPS': 'Requests Per Second: số request server xử lý được mỗi giây. Càng cao càng chịu tải tốt.',
    'RPS TB': 'RPS trung bình cả lần chạy; số trong ngoặc là đỉnh (peak) cao nhất đạt được.',
    'p50': 'Trung vị thời gian phản hồi: 50% request nhanh hơn mức này. Thể hiện trải nghiệm "thường gặp".',
    'p95': '95% request nhanh hơn mức này, 5% chậm nhất bị loại. Đây là chỉ số chính để so với SLA.',
    'p99': '99% request nhanh hơn mức này. Cho thấy các request chậm hiếm gặp (đuôi dài).',
    'Worst p95': 'p95 tệ nhất trong các giai đoạn của endpoint này.',
    'Err%': 'Tỉ lệ request lỗi (timeout, mất kết nối hoặc HTTP 4xx/5xx). Mục tiêu là 0%.',
    'Lỗi': 'Tỉ lệ request lỗi (timeout, mất kết nối hoặc HTTP 4xx/5xx). Mục tiêu là 0%.',
    'SLA': 'Service Level Agreement: ngưỡng p95 tối đa chấp nhận được. p95 vượt SLA thì lần chạy FAIL.',
    'SLA p95': 'Ngưỡng p95 tối đa (ms). Bỏ trống thì hệ thống tự chọn theo mục tiêu (API 3000ms, web 7000ms).',
    'Giai đoạn': 'Một pha của bài test (ví dụ tải ổn định, tăng dần, đột biến), mỗi pha có số VU riêng.',
    'Kiểu test': 'Load: tải ổn định. Stress: tăng VU đến khi gãy. Spike: tăng đột ngột rồi xem hồi phục. Soak: chạy lâu để tìm rò rỉ bộ nhớ. Baseline: đo mức chuẩn ít tải.',
    'Mục tiêu': 'Nhóm URL bị bắn tải: API công khai (khuyên dùng), web Storefront, Admin Portal hoặc trộn cả ba.',
    'Thời gian': 'Thời gian chạy mỗi giai đoạn, tính bằng giây.',
    'Điểm gãy': 'Số VU mà tại đó lỗi hoặc p95 bắt đầu vượt ngưỡng.',
    'Ngưỡng an toàn': 'Số VU cao nhất mà hệ thống vẫn đạt SLA và không lỗi.',
    'PASS': 'Đạt: mọi kiểm tra đúng kỳ vọng.',
    'FAIL': 'Lỗi: ít nhất một kiểm tra sai kỳ vọng, cần xem chi tiết.',
    'BLOCKED': 'Bị chặn: không test được vì môi trường hoặc dữ liệu (VPN, thiếu tài khoản, route chưa có). Không phải lỗi sản phẩm.',
    'SKIPPED': 'Bỏ qua có chủ đích (ví dụ tính năng tắt ở site đó, case cần đăng nhập khi không chạy live). Chưa được test.',
    'Skip': 'Bỏ qua có chủ đích, chưa được test.',
    'Pass': 'Số case đạt.',
    'Fail': 'Số case lỗi.',
    'Blocked': 'Số case không test được vì môi trường hoặc dữ liệu.',
    'Kết quả': 'PASS đạt · FAIL lỗi · BLOCKED bị chặn bởi môi trường · SKIPPED bỏ qua · CẢNH BÁO có phát hiện mức trung bình.',
    'Bằng chứng': 'Ảnh chụp chứng minh kết quả, đặt tên theo số case trong Sheet.',
    'Severity': 'Mức độ: High cần sửa ngay, Medium nên sửa, Low cải thiện khi rảnh.',
    'Site': 'Môi trường staging theo quốc gia: SG Singapore, MY Malaysia, TH Thailand, PH Philippines.',
    'Case': 'Mã test case (TC + số dòng trong Sheet).',
    'Chờ anh xử lý': 'Số gate hoặc quyết định đang chờ anh duyệt.',
    'Task đang mở': 'Số task QA chưa đóng trong pipeline.',
    'Sub agent đang chạy': 'Số job AI hoặc Playwright đang chạy; mỗi job chiếm một slot.',
    'Smoke & Hồi quy': 'Kết quả ma trận test tự động gần nhất trên 4 site. P = pass, F = fail, B = blocked.',
    'Agent': 'Tổng số vai trò agent bot phát hiện được (từ prompt và pipeline).',
    'Chi phí AI': 'Tổng chi phí gọi AI (USD) của các task đang theo dõi.',
    'Chế độ luồng': 'Nhanh: 5-7 bước gọn. Đầy đủ: khoảng 20 bước có review AI.',
    'Tỉ lệ 0-token': 'Phần trăm job chạy bằng Playwright/script không tốn token AI.',
    'Chi phí TB / task': 'Chi phí AI trung bình mỗi task.',
    'Tổng token tích lũy': 'Tổng số token AI đã dùng.',
    'Bộ test': 'Nhóm kiểm thử tự động: script theo task, Unit, API, chịu tải, bảo mật.',
    'Vấn đề cần xử lý': 'Lý do cụ thể khiến bộ test chưa đạt.',
    'Cập nhật': 'Lần chạy gần nhất. Nhãn "cũ" nghĩa là hơn 3 ngày chưa chạy lại.',
    'API checks': 'Số kiểm tra API (đúng mã HTTP, đúng dữ liệu, từ chối khi sai quyền) đã đạt trên tổng số.',
    'H/M/L': 'Số phát hiện theo mức High / Medium / Low.',
    'Phạm vi': 'Chạy test của QA Workspace, Backend Jest của PACX, hoặc cả hai.',
    'Lọc file test': 'Chỉ chạy các file có tên khớp (biểu thức chính quy, vd order|cart).',
    'URL tuỳ chọn': 'Thay danh sách URL mặc định bằng URL của anh. Production bị chặn.',
    'Phạm vi audit AI': 'Khu vực mã nguồn AI sẽ đọc kỹ khi audit bảo mật.',
    'Hồi phục sau Spike': 'Sau khi tải đột biến hạ xuống, thời gian phản hồi có trở lại bình thường không.',
    'Trượt latency': 'p95 cuối lần chạy so với đầu lần chạy. Tăng mạnh khi tải không đổi là dấu hiệu rò rỉ bộ nhớ hoặc cạn connection pool.',
    'Critical': 'Lỗ hổng nghiêm trọng, cần sửa trước khi release.',
    'High': 'Mức cao: cần sửa sớm.',
    'Medium': 'Mức trung bình: nên sửa (ví dụ thiếu security header).',
    'Low': 'Mức thấp: cải thiện khi có thời gian.',
    'Audit AI': 'Kết quả audit bảo mật sâu do AI đọc mã nguồn theo skill security-audit.',
    'Tự chạy': 'Bật để bot tự chạy các bộ test đã chọn theo lịch, chỉ trong khung giờ làm việc.',
    'Ngày chạy': 'Các ngày trong tuần được phép tự chạy.',
    'Từ giờ': 'Giờ bắt đầu khung tự chạy (giờ Việt Nam).',
    'Đến giờ': 'Giờ kết thúc khung tự chạy.',
    'Lặp lại mỗi': 'Khoảng cách giữa hai lượt tự chạy.',
    'Bộ chạy': 'Các bộ test được tự chạy theo lịch.',
    'Tổng vấn đề': 'Tổng số lỗi nhỏ phát hiện trong lần quét (thiếu bản dịch, lỗi giao diện, header bảo mật...).',
    'Độ sâu quét': 'Quét càng sâu càng lâu: Tối đa còn tạo tài khoản test và mua hàng thật trên staging.',
    'Ghi kết quả': 'Ghi danh sách lỗi lên tab Google Sheet để theo dõi.',
    'Task': 'Task có thư mục script tests/tasks/<ID>; số trong ngoặc là số case trong script.',
    'Tuỳ chọn': 'Không lưu bằng chứng: chạy thử, không chụp ảnh. Retest: ảnh đặt tên "retest". Live: dùng Chrome PACX-QA đã đăng nhập để chạy các case cần đăng nhập.',
    'Case trong script': 'Số test case khai báo trong file script; nếu nhiều hơn report nghĩa là có case chưa chạy.',
    'Thời lượng': 'Tổng thời gian chạy bộ test.'
  };
  var tip = function (term, label?) {
    var t = GLOSS[term];
    if (!t) return label == null ? esc(term) : label;
    return '<span class="tip" tabindex="0" data-tip="' + esc(t) + '">' + (label == null ? esc(term) : label) + '<i aria-hidden="true">?</i></span>';
  };
  var fld = function (label, control, opts?) {
    opts = opts || {};
    var tag = opts.group ? 'div' : 'label';
    return '<' + tag + ' class="fld' + (opts.wide ? ' fld-wide' : '') + '"><span class="fld-l">' + tip(label) + '</span>' + control + (opts.hint ? '<span class="fld-h">' + opts.hint + '</span>' : '') + '</' + tag + '>';
  };
  var pane = function (title, body) { return '<div class="pane"><div class="pane-h">' + title + '</div>' + body + '</div>'; };
  var stat = function (label, value, sub?, cls?) {
    return '<div class="stat"><span class="stat-l">' + tip(label) + '</span><span class="stat-v ' + (cls || '') + '">' + esc(value) + '</span>' + (sub ? '<span class="stat-s">' + sub + '</span>' : '') + '</div>';
  };
  var tbl = function (head, rows) { return '<div class="tbl"><table><thead><tr>' + head.map(function (h) { return '<th>' + (GLOSS[h] ? tip(h) : h) + '</th>'; }).join('') + '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>'; };
  // one floating tooltip for every [data-tip] (fixed position, so scrolling tables never clip it); hover, keyboard focus or tap
  (function () {
    var box = null, cur = null;
    function show(el) {
      if (!box) { box = document.createElement('div'); box.id = 'pxTip'; box.setAttribute('role', 'tooltip'); document.body.appendChild(box); }
      cur = el; box.textContent = el.getAttribute('data-tip'); box.classList.add('on');
      var r = el.getBoundingClientRect(), bw = box.offsetWidth, bh = box.offsetHeight;
      var left = Math.min(Math.max(8, r.left), window.innerWidth - bw - 8);
      var top = r.top - bh - 8 < 8 ? r.bottom + 8 : r.top - bh - 8;
      box.style.left = left + 'px'; box.style.top = top + 'px';
    }
    function hide() { cur = null; if (box) box.classList.remove('on'); }
    document.addEventListener('mouseover', function (e) { var el = e.target.closest && e.target.closest('[data-tip]'); if (el && el !== cur) show(el); else if (!el && cur) hide(); });
    document.addEventListener('focusin', function (e) { var el = e.target.closest && e.target.closest('[data-tip]'); if (el) show(el); });
    document.addEventListener('focusout', hide);
    window.addEventListener('scroll', hide, true);
  })();

  /* ---------- data ---------- */
  var S = null; // /api/state
  var H = null; // /api/hub
  var sseOk = false;
  var current = 'overview';

  function siteStatus(state) {
    var R = (state && state.reports) || {};
    var out = {};
    SITES.forEach(function (site) {
      var src = R.authMatrix && R.authMatrix.cells.some(function (c) { return c.site === site; }) ? R.authMatrix : R.authSmoke;
      var cells = src ? src.cells.filter(function (c) { return c.site === site && String(c.status).toUpperCase() !== 'SKIPPED'; }) : [];
      var proven = cells.filter(function (c) { return c.verified !== false; });
      out[site] = {
        status: cells.length ? worst((proven.length ? proven : cells).map(function (c) { return c.status; })) : null,
        pass: cells.filter(function (c) { return c.status === 'PASS'; }).length, total: cells.length,
        at: src ? src.generatedAt : null, gateway: (R.siteGateways && R.siteGateways[site] && R.siteGateways[site].gateway) || '',
        corporate: R.authMatrix && R.authMatrix.features && R.authMatrix.features.corporate ? R.authMatrix.features.corporate[site] : undefined,
      };
    });
    return out;
  }
  window.PacxUI = { statusClass: statusClass, siteStatus: siteStatus, flowLabel: flowLabel, esc: esc, fmt: fmt, dur: dur, state: function () { return S; }, hub: function () { return H; } };

  function onState(s) {
    if (!s || typeof s !== 'object') return;
    // the server restarted with new scripts: load them (unless the config page holds unsaved edits)
    if (s.assetV && window.PACX_ASSET_V && s.assetV !== window.PACX_ASSET_V && !window.__pacxDirty) { location.reload(); return; }
    S = s;
    try { renderChrome(); renderSection(); } catch (e) { console.error(e); }
    if (window.renderFloor && (current === 'tasks')) window.renderFloor(s);
    try { window.dispatchEvent(new CustomEvent('pacx:state', { detail: s })); } catch (_) { /* old browser */ }
  }
  function loadState() {
    return fetch('/api/state', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(onState)
      .catch(function () { setConn('off'); var m = $('meta'); if (m) m.textContent = 'mất kết nối tới dashboard :3900'; });
  }
  window.tick = loadState; // office.js calls it after an action
  function loadHub() {
    return fetch('/api/hub', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (h) {
      H = h; try { renderChrome(); renderSection(); } catch (e) { console.error(e); }
      try { window.dispatchEvent(new CustomEvent('pacx:hub', { detail: h })); } catch (_) { /* old browser */ }
    }).catch(function () { /* the :3900 server itself is down; loadState shows it */ });
  }
  function setConn(kind) {
    var p = $('connPill'); if (!p) return;
    var map = { live: ['is-pass', 'Trực tiếp'], poll: ['is-waiting', 'Làm mới định kỳ'], off: ['is-fail', 'Mất kết nối'] };
    var m = map[kind] || map.poll; p.className = 'px-status ' + m[0]; p.textContent = m[1];
  }
  function connectSSE() {
    if (!window.EventSource) { setConn('poll'); return; }
    var es;
    try { es = new EventSource('/api/events/stream'); } catch (_) { setConn('poll'); return; }
    es.addEventListener('connected', function () { sseOk = true; setConn('live'); });
    es.addEventListener('state_snapshot', function (e) { if (document.hidden) { pendingSnap = e.data; return; } try { onState(JSON.parse(e.data)); } catch (_) { /* partial */ } });
    es.addEventListener('telemetry', function (e) {
      if (!S) return;
      try {
        var ev = JSON.parse(e.data); var list = S.events || [];
        if (!list.some(function (x) { return x.eventId === ev.eventId; })) { S.events = [ev].concat(list).slice(0, 150); if (current === 'events' || current === 'overview') renderSection(); }
      } catch (_) { /* ignore */ }
    });
    es.onerror = function () { sseOk = false; setConn('poll'); es.close(); setTimeout(connectSSE, 5000); };
  }
  var pendingSnap = null;
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    if (pendingSnap) { try { onState(JSON.parse(pendingSnap)); } catch (_) { /* ignore */ } pendingSnap = null; }
    loadHub();
  });
  var lastPoll = 0;
  setInterval(function () {
    if (document.hidden) return;
    var now = Date.now();
    if (!sseOk && now - lastPoll >= REFRESH * 1000) { lastPoll = now; loadState(); }
    else if (sseOk && now - lastPoll >= 30000) { lastPoll = now; loadState(); }
  }, 1000);
  setInterval(function () {
    if (document.hidden) return;
    var busy = { overview: 1, auth: 1, trello: 1, bots: 1, smoke: 1, office: 1, cleanup: 1 };
    if (busy[current] || Date.now() - ((loadHub as any)._at || 0) > 20000) { (loadHub as any)._at = Date.now(); loadHub(); }
  }, 5000);

  /* ---------- routing ---------- */
  var SECTIONS = ['overview', 'review', 'doc-plan', 'office', 'tasks', 'automation', 'report', 'weekly-report', 'smoke', 'auth', 'trello', 'events', 'bots', 'cleanup', 'config'];
  var LEGACY_REDIRECTS = {
    review: ['tasks', 'pacx_tasks_tab', 'list'],
    trello: ['tasks', 'pacx_tasks_tab', 'trello'],
    report: ['automation', 'pacx_auto_tab', 'suites'],
    auth: ['smoke', 'pacx_smoke_tab', 'auth'],
    bots: ['events', 'pacx_ev_tab', 'bots'],
  };
  function route() {
    var h = (location.hash || '').replace('#', '');
    if (LEGACY_REDIRECTS[h]) {
      var rd = LEGACY_REDIRECTS[h];
      if (_SH.saveStoredTab) _SH.saveStoredTab(rd[1], rd[2]);
      h = rd[0];
      try { history.replaceState(null, '', '#' + h); } catch (_) {}
    }
    var sec = SECTIONS.indexOf(h) >= 0 ? h : 'overview';
    current = sec;
    document.querySelectorAll('.sec').forEach(function (el) { el.classList.toggle('active', el.id === 'sec-' + sec); });
    document.querySelectorAll('.nav-item').forEach(function (a) { var on = a.getAttribute('data-sec') === sec; a.classList.toggle('active', on); a.setAttribute('aria-selected', String(on)); });
    var el = $('sec-' + sec); var t = $('secTitle'); if (t && el) t.textContent = el.getAttribute('data-title');
    document.title = (el ? el.getAttribute('data-title') + ' - ' : '') + 'PACX QA';
    var navItem = document.querySelector('.nav-item.active');
    if (navItem && navItem.scrollIntoView && window.innerWidth < 900) navItem.scrollIntoView({ block: 'nearest', inline: 'center' });
    try { window.dispatchEvent(new CustomEvent('pacx:section', { detail: sec })); } catch (_) { /* old browser */ }
    if (S) { renderSection(); if (sec === 'tasks' && window.renderFloor) window.renderFloor(S); }
    if (sec === 'smoke' || sec === 'auth') refreshTotp(true);
    if (sec === 'cleanup' && !H) loadHub();
    if (sec === 'cleanup' && S && S.canAct && !authCleanupPreview && !authCleanupBusy) loadCleanupPreview(true);
  }
  window.addEventListener('hashchange', route);

  /* ---------- chrome: header meta, nav badges, health ---------- */
  function health() {
    var ab = (S && S.companions && S.companions.authBot) || {}, tb = (S && S.companions && S.companions.trelloBot) || {}, dw = (S && S.companions && S.companions.devWatch) || null;
    var authOn = H ? H.auth.online : ab.daemonOnline, trelloOn = H ? H.trello.online : tb.daemonOnline;
    var dwState = !dw || !dw.available ? ['is-fail', 'không thấy repo'] : ['is-pass', dw.schedule && dw.schedule.nextRunAt ? 'lượt tới ' + fmt(dw.schedule.nextRunAt, { weekday: 'short' }) : 'theo lịch'];
    return [
      { id: 'qa', name: 'pacx-qa-workspace', port: ':3900', sec: 'tasks', cls: S ? 'is-pass' : 'is-fail', text: S ? (S.watch && S.watch.alive ? 'watch đang chạy' : 'dashboard chạy, watch tắt') : 'mất kết nối' },
      { id: 'auth', name: 'pacx-auth-bot', port: ':3888', sec: 'auth', cls: authOn ? 'is-pass' : 'is-fail', text: authOn ? 'online' + (H && H.auth.status ? ' · ' + (H.auth.status.totalAccounts || 0) + ' TK' : '') : 'offline' },
      { id: 'trello', name: 'trello-claude-bot', port: ':3000', sec: 'trello', cls: trelloOn ? 'is-pass' : 'is-fail', text: trelloOn ? 'online' + (H && H.trello.report && H.trello.report.poller && H.trello.report.poller.scanning ? ' · đang quét' : '') : 'offline' },
      { id: 'dev', name: 'dev-watch-bot', port: 'GitHub Actions', sec: 'bots', cls: dwState[0], text: dwState[1] },
    ].concat(extraBots().map(function (x) {
      var a = x.agent || {}; var off = String(a.status || '').toUpperCase() === 'DISCONNECTED';
      return { id: x.bot.id, name: x.bot.name, port: x.bot.port ? ':' + x.bot.port : (x.bot.where || '-'), sec: 'bots', cls: off ? 'is-fail' : 'is-pass', text: off ? 'offline' : (a.currentExecution || 'online') };
    }));
  }
  /* bots added in config/projects.json (generic adapter), with their agent from the registry */
  function extraBots() {
    var reg = (S && S.projects) || null; if (!reg) return [];
    var all = (S.agentRegistry && S.agentRegistry.activeAgents) || [];
    return (reg.bots || []).filter(function (b) { return b.adapter === 'generic'; }).map(function (b) {
      return { bot: b, agent: all.find(function (a) { return a.id === 'bot:' + b.id; }) || null, project: (reg.projects || []).find(function (p) { return p.id === b.project; }) || null };
    });
  }
  function badge(id, val, cls) {
    var b = $('badge-' + id); if (!b) return;
    if (!val) { b.hidden = true; return; }
    b.hidden = false; b.textContent = val; b.className = 'nav-badge' + (cls ? ' ' + cls : '');
  }
  function renderChrome() {
    if (!S) return;
    var lockFree = /^FREE/.test(String(S.lock || ''));
    setHTML('meta', 'Cập nhật ' + esc(fmt(S.generatedAt, { second: '2-digit', day: undefined, month: undefined })) + (lockFree ? '' : ' · <code>LOCK đang giữ</code>'));
    var pendCnt = (S.pending || []).length;
    var dp = S.docPlan || {};
    var dpPending = (dp.items || []).filter(function (x) { return x.status !== 'DONE' && x.status !== 'SKIPPED'; }).length;
    badge('doc-plan', dp.batchRunning ? 'đang viết' : dp.scanning ? 'đang quét' : (dpPending || ''), dp.batchRunning || dp.scanning ? 'is-warn' : '');
    var running = (S.running || []).filter(function (r) { return r.status === 'RUNNING'; }).length;
    var hs = health();
    badge('tasks', hs[2].cls === 'is-fail' ? 'Trello off' : pendCnt ? (pendCnt + ' chờ') : (running ? running + ' chạy' : ''), hs[2].cls === 'is-fail' ? 'is-bad' : (pendCnt ? 'is-warn' : ''));
    var sm = (S.reports && S.reports.authMatrix) || null;
    var rp = S.reports && S.reports.automationSuites && S.reports.automationSuites.rollup;
    badge('automation', rp && (rp.overall === 'FAIL' || rp.overall === 'BLOCKED') ? rp.overall : '', 'is-bad');
    badge('smoke', hs[1].cls === 'is-fail' ? 'Auth off' : (sm && sm.overall && sm.overall !== 'PASS' ? sm.overall : ''), (hs[1].cls === 'is-fail' || (sm && sm.overall === 'FAIL')) ? 'is-bad' : 'is-warn');
    var anyBotDown = hs.some(function (b) { return b.cls === 'is-fail'; });
    badge('events', anyBotDown ? 'lỗi bot' : '', 'is-bad');
    var botIcon = '<svg class="hbot" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="8" width="14" height="11" rx="2"/><path d="M12 4v4M9 13h.01M15 13h.01M2 13v3M22 13v3"/></svg>';
    setHTML('navHealth', hs.map(function (h) { return '<a class="hrow ' + h.cls + '" href="#' + h.sec + '" title="' + esc(h.name + ' ' + h.port + ': ' + h.text) + '"><span class="hicon ' + h.cls + '">' + botIcon + '<i class="dot ' + h.cls + '"></i></span><span class="hname">' + esc(h.name) + '</span><span class="hstat">' + esc(h.cls === 'is-pass' ? 'OK' : 'off') + '</span></a>'; }).join(''));
    var sel = $('selAiProfile');
    if (sel && S.aiConfig) {
      var opts = (S.aiConfig.profiles || []).map(function (p) { return '<option value="' + esc(p) + '">' + esc(p) + '</option>'; }).join('');
      if (sel.__o !== opts) { sel.innerHTML = opts; sel.__o = opts; }
      if (document.activeElement !== sel) sel.value = S.aiConfig.profile || S.profile || '';
    }
    var selOv = $('selAiOverride');
    if (selOv && S.aiConfig && document.activeElement !== selOv) {
      var la = S.aiConfig.localAssign;
      var ovKeys = la ? Object.keys(la) : [];
      if (!ovKeys.length) {
        selOv.value = 'reset';
      } else {
        var specs = ovKeys.map(function (k) { var v = la[k]; return Array.isArray(v) ? v[0] : v; });
        var firstSpec = specs[0];
        var sameSpec = specs.every(function (x) { return x === firstSpec; });
        var optVal = sameSpec ? 'all:' + firstSpec : '';
        var hasOpt = optVal && Array.prototype.some.call(selOv.options, function (o) { return o.value === optVal; });
        selOv.value = hasOpt ? optVal : '';
      }
    }
    var wb = $('aiWarnBadge');
    if (wb && S.aiConfig) {
      var rt = S.aiConfig.routing || [];
      var usesGem = rt.some(function (r) { return (r.effectiveChain || []).some(function (c) { return /^gemini:/.test(c); }); });
      var gp = S.aiConfig.probe && S.aiConfig.probe.providers && S.aiConfig.probe.providers.gemini;
      if (usesGem && gp && gp.ok === false) {
        var isAuthErr = /Auth method|API key not valid|exit 41/i.test(gp.error || '') || gp.exit === 41;
        var isQuotaErr = /TerminalQuotaError|Quota exceeded|limit:\s*0|429|Quá thời gian|ETIMEDOUT/i.test(gp.error || '') || gp.exit === null;
        wb.hidden = false;
        wb.textContent = isAuthErr ? 'Gemini chưa login' : isQuotaErr ? 'Gemini hết quota / timeout (' + (gp.model || 'model') + ')' : 'Gemini lỗi';
        wb.title = gp.error || 'Gemini CLI chưa sẵn sàng';
      } else {
        wb.hidden = true;
      }
    }
  }

  /* ---------- sections ---------- */
  function renderSection() {
    if (!S) return;
    var prim = S.projects && (S.projects.projects || []).find(function (p) { return p.primary; });
    if (prim && prim.sites && prim.sites.length) SITES = prim.sites.slice();
    var fn = { overview: renderOverview, review: renderReview, 'doc-plan': renderDocPlan, tasks: renderTasks, automation: renderAutomation, report: renderReport, 'weekly-report': renderWeeklyReport, smoke: renderSmoke, auth: renderAuth, trello: renderTrello, events: renderEvents, bots: renderBots, cleanup: renderCleanup, office: renderOfficeNote, config: function () { /* config.js owns this section */ } }[current];
    if (fn) { try { fn(); } catch (e) { console.error(e); setHTML('sec-' + current, '<div class="banner is-bad">' + IC.alert + 'Lỗi vẽ mục này: ' + esc(e.message) + '</div>'); } }
  }

  function kpi(label, value, sub?, cls?, href?) {
    return '<' + (href ? 'a href="' + href + '"' : 'div') + ' class="kpi"><span class="kpi-l">' + tip(label) + '</span><span class="kpi-v ' + (cls || '') + '">' + esc(value) + '</span><span class="kpi-s">' + (sub || '&nbsp;') + '</span></' + (href ? 'a' : 'div') + '>';
  }

  function renderOverview() {
    var R = S.reports || {}, P = S.pending || [];
    var running = (S.running || []).filter(function (r) { return r.status === 'RUNNING'; }).length;
    var queued = (S.running || []).filter(function (r) { return r.status === 'QUEUED'; }).length;
    var openTasks = (S.workflows || []).filter(function (w) { return !/^(CLOSED|DONE)$/.test(String(w.currentStage || '')); }).length;
    var busySlots = (S.slots || []).filter(function (x) { return x.busy; }).length;
    var M = R.authMatrix, SM = R.authSmoke, cs = R.commitSmoke && R.commitSmoke.runs && R.commitSmoke.runs[0];
    var c = (S.agentRegistry && S.agentRegistry.counts) || {};
    var h = '';
    // local alerts (lib/alerts.mjs): bot offline > 10 min, verified FAIL
    var alertList = (S.alerts || []).slice(0, 6);
    if (alertList.length) h += '<div class="banner is-bad" role="alert">' + IC.alert + '<div class="grow"><b>' + alertList.length + ' cảnh báo cần chú ý</b><ul class="alert-list">' + alertList.map(function (al) { return '<li><b>' + esc(al.title) + '</b><span>' + esc(al.text) + '</span></li>'; }).join('') + '</ul></div></div>';
    if (P.length) h += '<div class="banner is-warn">' + IC.alert + '<div class="grow"><b>Có ' + P.length + ' việc ghi nhận chờ xử lý</b><div class="small muted">' + P.slice(0, 3).map(function (p) { return '#' + esc(p.task) + ' ' + esc(p.what); }).join(' · ') + (P.length > 3 ? ' ...' : '') + '</div></div><a class="btn primary" href="#review">Xem chi tiết</a></div>';
    var sr = M || SM || cs;
    var srVerdict = M ? (M.overallVerified || M.overall) : (SM ? SM.overall : cs && cs.overall);
    var srSub = M
      ? ((M.counts ? M.counts.pass + 'P · ' + M.counts.fail + 'F · ' + M.counts.blocked + 'B · ' : '') + esc(ago(M.generatedAt)))
      : SM ? esc(ago(SM.generatedAt)) : cs ? 'commit ' + esc(cs.sha) + ' · ' + esc(ago(cs.at)) : 'chưa có kết quả';
    var hs = health();
    var ss = siteStatus(S);
    var att = S.attention || { items: [], counts: { block: 0, need: 0, watch: 0, total: 0 }, allClear: true };
    var attItems = att.items || [];
    var blockItems = attItems.filter(function (x) { return x.severity === 'block'; });
    var needItems = attItems.filter(function (x) { return x.severity === 'need'; });
    var watchItems = attItems.filter(function (x) { return x.severity === 'watch'; });
    var fresh = _SH.freshness || function () { return ''; };
    var issueRow = _SH.issueRow || function (x) { return '<div class="att-row"><b>' + esc(x.title) + '</b></div>'; };
    var stepper = _SH.stepper || function () { return ''; };

    var refAt = (M && M.generatedAt) || (SM && SM.generatedAt) || (cs && cs.at) || null;
    h = '<div class="cfgx-hub-head" style="margin-bottom:2px">' +
      '<div><h3>Hôm nay</h3><p>' + (refAt ? fresh(refAt) + ' · ' : '') +
        (att.allClear ? 'Mọi thứ đang ổn định, không có vướng mắc nào cần bạn.' : (blockItems.length ? blockItems.length + ' chặn · ' : '') + (needItems.length ? needItems.length + ' cần bạn' : '')) +
      '</p></div>' +
      '<div class="cfgx-hub-actions">' +
        actBtn({ action: 'smoke-quick' }, 'Chạy Smoke 4 site', 'sm primary', '', IC.play) +
        '<a class="btn sm" href="#config">Lịch tự chạy</a>' +
      '</div></div>';

    if (blockItems.length || needItems.length) {
      var attBody = '<div class="att-list">' +
        (blockItems.length ? '<div class="att-grp">Chặn (' + blockItems.length + ')</div>' + blockItems.map(issueRow).join('') : '') +
        (needItems.length ? '<div class="att-grp">Cần bạn (' + needItems.length + ')</div>' + needItems.map(issueRow).join('') : '') +
        '</div>' +
        (watchItems.length ? '<div style="margin-top:10px">' + fold('Theo dõi thêm (' + watchItems.length + ')', '<div class="att-list">' + watchItems.map(issueRow).join('') + '</div>', { summary: 'không khẩn cấp' }) + '</div>' : '');
      h += card('Việc cần xử lý ngay (' + (blockItems.length + needItems.length) + ')', attBody);
    } else {
      h += '<div class="banner" style="background:var(--px-pass-bg);border-color:color-mix(in srgb, var(--px-pass) 35%, var(--px-line))"><div class="grow small" style="color:var(--px-pass)"><b>Không có vướng mắc nào cần bạn.</b> Các bot và môi trường kiểm thử đang ổn định.</div></div>' +
        (watchItems.length ? fold('Theo dõi thêm (' + watchItems.length + ')', '<div class="att-list">' + watchItems.map(issueRow).join('') + '</div>', { summary: 'không khẩn cấp' }) : '');
    }

    h += '<div class="kpis">' +
      kpi('Cần bạn xử lý', blockItems.length + needItems.length, (blockItems.length + needItems.length) ? (blockItems.length + ' chặn · ' + needItems.length + ' cần duyệt') : 'không có việc chờ', blockItems.length ? 'is-fail' : (needItems.length ? 'is-waiting' : 'is-pass'), '#review') +
      kpi('Task đang mở', openTasks, (S.taskViews || []).length + ' task theo dõi', '', '#tasks') +
      kpi('Smoke & Hồi quy', sr ? sr.overall || '-' : 'chưa có', sr ? esc(ago(M ? M.generatedAt : (SM ? SM.generatedAt : cs.at))) : 'bấm chạy Smoke', sr ? statusClass(srVerdict) : '', '#smoke') +
      '</div>';

    var activeTaskViews = (S.taskViews || []).filter(function (tv) { return tv.bucket !== 'done'; }).slice(0, 4);
    var taskSnapHtml = activeTaskViews.length
      ? '<div class="tv-list">' + activeTaskViews.map(function (tv) {
          var toneCls = tv.tone === 'block' ? 'FAIL' : tv.tone === 'env' ? 'BLOCKED' : tv.tone === 'need' ? 'WAITING' : tv.tone === 'pass' ? 'PASS' : 'RUNNING';
          return '<div class="tv-card" style="padding:10px 12px"><div class="tv-top"><b>#' + esc(tv.id) + '</b><span style="flex:1;min-width:140px">' + esc(tv.title) + '</span>' + pill(toneCls, tv.statusLabel) + '</div>' +
            stepper(tv.steps, tv.stepIndex) +
            '<div class="tv-meta"><span>' + esc(tv.site) + '</span><span>' + esc(tv.summary) + '</span><span class="grow"></span>' + (tv.nextAction ? '<a class="btn sm ghost" href="' + esc(tv.nextAction.href) + '"' + (/^https?:/.test(tv.nextAction.href) ? ' target="_blank" rel="noopener"' : '') + '>' + esc(tv.nextAction.label) + ' →</a>' : '') + '</div></div>';
        }).join('') + '</div>'
      : '<div class="empty">Chưa có task nào đang chạy.</div>';

    var sitesHtml = '<div class="sites">' + SITES.map(function (site) {
      var x = ss[site];
      return '<a class="site ' + statusClass(x.status) + '" href="#smoke" style="color:inherit;text-decoration:none"><h3>' + site + (x.status ? pill(x.status) : '<span class="chip">chưa chạy</span>') + '</h3><div class="muted">' + esc(SITE_NAME[site]) + (x.total ? ' · ' + x.pass + '/' + x.total + ' đạt' : '') + '</div></a>';
    }).join('') + '</div>' +
      '<div class="sep"></div><div class="health">' + hs.map(function (x) { return '<a class="hcard" href="#' + x.sec + '"><i class="dot ' + x.cls + '"></i><span><b>' + esc(x.name) + '</b><small>' + esc(x.cls === 'is-pass' ? 'đang hoạt động' : x.text) + '</small></span>' + pill(x.cls === 'is-pass' ? 'ONLINE' : x.cls === 'is-waiting' ? 'WAITING' : 'OFFLINE', x.cls === 'is-pass' ? 'Ổn' : 'Lỗi') + '</a>'; }).join('') + '</div>';

    h += '<div class="grid grid-2">' +
      card('Task đang làm', taskSnapHtml, { actions: '<a class="btn sm" href="#tasks">Tất cả task →</a>' }) +
      card('Staging & 3 Bot', sitesHtml, { sub: M ? fresh(M.generatedAt) : '', actions: '<a class="btn sm" href="#smoke">Chi tiết →</a>' }) +
      '</div>';
    h += '<div class="cfgx-sched-note" style="display:flex;flex-wrap:wrap;gap:8px 18px;align-items:center">' +
      '<b>Nên dùng tab nào?</b>' +
      '<span><a href="#automation"><b>Automation</b></a>: bấm chạy test</span>' +
      '<span><a href="#report"><b>Báo cáo</b></a>: xem kết quả &amp; lỗi</span>' +
      '<span><a href="#config"><b>Cấu hình</b></a>: chỉnh lịch tự chạy &amp; bot</span>' +
      '</div>';
    var evs = (S.events || []).slice(0, 7);
    var evHtml = evs.length ? '<div class="tbl"><table><tbody>' + evs.map(function (e) { return '<tr><td class="ev-time">' + esc(fmt(e.timestamp)) + '</td><td>' + pill(e.status) + '</td><td>' + esc(e.message) + '</td></tr>'; }).join('') + '</tbody></table></div>' : '<div class="empty">Chưa có sự kiện.</div>';
    var agentLine = (running ? running + ' đang chạy' : '0 đang chạy') + ' · ' + (busySlots + '/' + (S.slots || []).length + ' slot') + ' · Chi phí AI: ' + (S.totalCost || 0).toFixed(2) + ' USD';
    h += fold('Xem thêm (Chi phí AI, Agent & Sự kiện gần nhất)',
      '<div class="small muted">' + esc(agentLine) + ' · Chế độ Console: Automation · Hiển thị · Cấu hình · Dọn dẹp. <a href="#office">Mở văn phòng 3D →</a></div>' +
      evHtml +
      '<div style="text-align:right"><a class="btn sm" href="#events">Xem tất cả sự kiện</a></div>',
      { summary: 'Chi phí ' + (S.totalCost || 0).toFixed(2) + ' USD · ' + evs.length + ' sự kiện' }
    );
    setHTML('sec-overview', h);
  }

  function renderReview() {
    var P = S.pending || [];
    var h = '';
    var chr = (S && S.companions && S.companions.chrome) || {};
    if (chr.sandboxedDesktop) {
      h += '<div class="banner is-warn">' + IC.alert + '<div class="grow"><b>Bot dashboard đang chạy từ desktop ẩn của IDE (' + esc(chr.sandboxedDesktop) + ')</b><div class="small muted">Các nút bấm <i>Mở Chrome PACX-QA (:9222)</i> trên web sẽ không bật được cửa sổ lên màn hình thật cho tới khi anh chạy lại <code>start-all-bots.cmd</code> ngoài Windows. Mở ngay trên máy: <code>S:\\JOB\\PACX\\PACX\\tools\\pacx-chrome.cmd</code> ' + copyBtn('S:\\JOB\\PACX\\PACX\\tools\\pacx-chrome.cmd') + ' hoặc <code>S:\\work-space\\pacx-qa-workspace\\start-all-bots.cmd</code> ' + copyBtn('S:\\work-space\\pacx-qa-workspace\\start-all-bots.cmd') + '</div></div></div>';
    }
    if (!P.length) { setHTML('sec-review', h + card('Chờ xử lý', '<div class="empty">Không có việc nào cần xử lý.</div>')); return; }
    h += '<div class="review-list">' + P.map(function (p) {
      var adv = p.advice ? '<div class="advice"><div>' + pill(p.advice.verdict === 'GO' ? 'PASS' : p.advice.verdict === 'HOLD' ? 'FAIL' : 'WAITING', 'Ghi nhận: ' + p.advice.summary) + '</div>' + (p.advice.reasons && p.advice.reasons.length ? '<ul>' + p.advice.reasons.map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('') + '</ul>' : '') + '</div>' : '';
      return '<article class="ritem ' + statusClass(p.stage) + '"><div class="ritem-h"><span class="tid">#' + esc(p.task) + '</span>' + pill(p.stage) + '<span class="what">' + esc(p.what) + '</span></div>' +
        (p.message ? '<div class="muted small">' + esc(p.message) + '</div>' : '') + adv +
        '<div class="ritem-actions">' + actBtn({ action: 'abort', id: String(p.task) }, 'Đóng ngang', 'danger', 'Đóng ngang task #' + p.task + ' ngay lập tức (file giữ nguyên để dọn ở mục Dọn dẹp)?', IC.x) + '</div></article>';
    }).join('') + '</div>';
    setHTML('sec-review', h);
  }

  var docOpenEv = {};
  var docAddOpen = false;
  var docFilter = { tab: 'pending', q: '' };
  function applyDocFilter() {
    var sec = $('sec-doc-plan');
    if (!sec) return;
    var q = String(docFilter.q || '').trim().toLowerCase();
    var tab = docFilter.tab || 'pending';
    sec.querySelectorAll('[data-docflt]').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-docflt') === tab));
    });
    var shown = 0;
    sec.querySelectorAll('.doc-item').forEach(function (el) {
      var chk = el.getAttribute('data-docchecked') === '1';
      var st = el.getAttribute('data-docstatus') || '';
      var isDone = st === 'DONE';
      var hay = (el.getAttribute('data-docsearch') || '').toLowerCase();
      var okTab = tab === 'all' || (tab === 'pending' && !isDone) || (tab === 'checked' && !isDone && chk) || (tab === 'unchecked' && !isDone && !chk) || (tab === 'active' && !isDone && /^(RUNNING|QUEUED|FAILED|STOPPED)$/.test(st)) || (tab === 'done' && isDone);
      var okQ = !q || hay.indexOf(q) >= 0;
      var show = okTab && okQ;
      el.hidden = !show;
      if (show) shown++;
    });
    var emp = $('docEmptyFiltered');
    if (emp) emp.hidden = shown > 0 || !sec.querySelector('.doc-item');
  }
  function aiKindOptionsHtml(kind, includeDefault?, resetLabel?) {
    var ac = S.aiConfig;
    if (!ac || !ac.routing) return '<option value="">' + esc(resetLabel || 'Mặc định') + '</option>';
    var r = ac.routing.find(function (x) { return x.kind === kind; }) || { kind: kind, browser: kind === 'docPublish' };
    var la = ac.localAssign || {};
    var pa = ac.profileAssign || {};
    var allModels = ac.availableModels || ['claude:opus', 'claude:sonnet', 'claude:haiku', 'gemini:gemini-2.5-flash', 'gemini:gemini-2.5-pro'];
    var defVal = pa[r.kind];
    var defLabel = Array.isArray(defVal) ? defVal.join(' → ') : (defVal || 'claude:sonnet');
    var curOv = la[r.kind];
    var curPrimary = curOv ? (Array.isArray(curOv) ? curOv[0] : curOv) : '';
    var allowedOpts = allModels.filter(function (m) { return !r.browser || !/^gemini:/.test(m); });
    var firstOpt = includeDefault
      ? '<option value="">' + esc(resetLabel || ('Theo profile (' + defLabel + ')')) + '</option>'
      : '';
    return firstOpt + allowedOpts.map(function (m) {
      return '<option value="' + esc(m) + '"' + (curPrimary === m ? ' selected' : '') + '>' + esc(m) + '</option>';
    }).join('');
  }

  function aiProbeAlertBanner(usesGem, gp) {
    if (!usesGem || !gp || gp.ok !== false) return '';
    var isAuthErr = /Auth method|API key not valid|exit 41/i.test(gp.error || '') || gp.exit === 41;
    var isTimeoutErr = /Quá thời gian|ETIMEDOUT/i.test(gp.error || '') || gp.exit === null;
    var isQuotaErr = /TerminalQuotaError|Quota exceeded|limit:\s*0|429/i.test(gp.error || '');
    var titleTxt = isAuthErr
      ? 'Gemini CLI chưa đăng nhập / thiếu API key:'
      : isTimeoutErr
        ? 'Gemini CLI (' + esc(gp.model || '-') + ') quá thời gian kiểm tra (thường do dính 429 hết quota Free Tier và CLI tự retry):'
        : isQuotaErr
          ? 'Model Gemini (' + esc(gp.model || '-') + ') vượt quota / bị giới hạn Free Tier:'
          : 'Gemini CLI gặp lỗi (' + esc(gp.model || '-') + '):';
    var hintTxt = isAuthErr
      ? 'Chạy <code>gemini</code> trong terminal để Login with Google (hoặc đặt <code>GEMINI_API_KEY</code>).'
      : (isQuotaErr || isTimeoutErr)
        ? 'Key hiện ở Free Tier: <code>gemini-3-flash-preview</code> giới hạn 20 req/ngày, còn <code>3.1-pro</code> / <code>gemini-4-*</code> có <code>limit: 0</code>. Anh có thể chọn <code>gemini:gemini-2.5-flash</code> (Free Tier OK) hoặc <code>claude:opus</code> / <code>claude:sonnet</code>.'
        : 'Kiểm tra model hoặc bấm <b>Kiểm tra kết nối Claude / Gemini</b> lại.';
    return '<div class="banner is-bad" style="margin-bottom:10px">' + IC.alert + '<div><b>' + titleTxt + '</b> ' + esc(gp.error || 'exit non-zero') + '<br><span class="small">' + hintTxt + '</span></div></div>';
  }

  function renderDocPlan() {
    var sec = $('sec-doc-plan');
    if (sec && document.activeElement && sec.contains(document.activeElement) && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName)) {
      if (document.activeElement.className && /doc-sec-inp|doc-note-inp|doc-add/.test(document.activeElement.className + ' ' + document.activeElement.id) || document.activeElement.id === 'docFilterSearch') return;
    }
    var dp = S.docPlan || { items: [] };
    var sm = dp.scanMeta || {};
    var dm = dp.docMeta || {};
    var items = dp.items || [];
    var ac = S.aiConfig || {};
    var routing = ac.routing || [];
    var draftRoute = routing.find(function (r) { return r.kind === 'docDraft'; }) || null;
    var pubRoute = routing.find(function (r) { return r.kind === 'docPublish'; }) || null;
    var activeAiLabel = draftRoute && draftRoute.effectiveChain && draftRoute.effectiveChain.length ? draftRoute.effectiveChain.join(' → ') : (S.profile || '-');
    var activePubLabel = pubRoute && pubRoute.effectiveChain && pubRoute.effectiveChain.length ? pubRoute.effectiveChain.join(' → ') : 'claude:opus';
    var shortAiLabel = activeAiLabel.replace(/^[^:]+:/, '').split(' → ')[0];
    var cleanHdg = function (s) { return String(s || '').replace(/\s{2,}\d+$/, '').trim(); };
    var activeItems = items.filter(function (x) { return x.status !== 'DONE'; });
    var doneCount = items.length - activeItems.length;
    var checkedCount = activeItems.filter(function (x) { return x.checked; }).length;
    var uncheckedCount = activeItems.length - checkedCount;
    var runningCount = activeItems.filter(function (x) { return x.status === 'RUNNING' || x.status === 'QUEUED'; }).length;
    var activeOrErrCount = activeItems.filter(function (x) { return /^(RUNNING|QUEUED|FAILED|STOPPED)$/.test(x.status || ''); }).length;

    var kpiHtml = '<div class="kpis">' +
      kpi('Mục đã tích', checkedCount + '/' + activeItems.length, runningCount ? runningCount + ' đang viết · ' + doneCount + ' xong' : (doneCount ? doneCount + ' đã xong · ' + uncheckedCount + ' chưa tích' : (activeItems.length ? 'chờ xác nhận' : 'chưa quét')), checkedCount ? 'is-waiting' : (doneCount && !activeItems.length ? 'is-pass' : ''), '#doc-plan') +
      kpi('Staging & Doc gốc', dp.scannedAt ? (sm.stagingReachable && dm.docReadable ? 'Sẵn sàng' : 'Cần kiểm tra') : 'Chưa quét', dp.scannedAt ? ('+' + (sm.aheadCount || 0) + ' commit · Doc v' + esc(dm.latestVersion || '?')) : 'bấm Quét lại (0 token)', dp.scannedAt ? (sm.stagingReachable && dm.docReadable ? 'is-pass' : 'is-waiting') : '', '#doc-plan') +
      kpi('AI viết Doc', dp.batchRunning ? 'Đang viết' : shortAiLabel, 'Draft: ' + shortAiLabel + ' · Đăng: ' + activePubLabel.replace(/^[^:]+:/, '').split(' → ')[0], dp.batchRunning ? 'is-running' : '', '#tasks') +
      '</div>';

    var scanSites = SITES.map(function (s) { return '<option value="' + esc(s) + '"' + ((sm.stagingSite || 'SG') === s ? ' selected' : '') + '>' + esc(s) + '</option>'; }).join('');
    var scanActions = '<label class="ai-select"><span>Site</span><select id="docScanSite">' + scanSites + '</select></label>' +
      '<button type="button" class="btn sm" id="btnDocScan"' + (S.canAct && !dp.scanning && !dp.batchRunning ? '' : ' disabled') + '>' + IC.refresh + (dp.scanning ? 'Đang quét...' : 'Quét lại (0 token)') + '</button>' +
      (dm.docUrl ? '<a class="btn sm ghost" href="' + esc(dm.docUrl) + '" target="_blank" rel="noopener">' + IC.ext + 'Mở Google Doc</a>' : '') +
      '<a class="btn sm ghost" href="#tasks">Cấu hình AI (#tasks)</a>';

    var gp = ac.probe && ac.probe.providers ? ac.probe.providers.gemini : null;
    var draftUsesGem = /^gemini:/.test(activeAiLabel);
    var aiAlert = aiProbeAlertBanner(draftUsesGem, gp);

    var scanBanners = '';
    if (dp.scanError) scanBanners += '<div class="banner is-bad">' + IC.alert + '<div class="grow"><b>Lỗi quét:</b> ' + esc(dp.scanError) + '</div></div>';
    if (sm.fetchError) scanBanners += '<div class="banner is-warn" style="margin-top:8px">' + IC.alert + '<div class="grow"><b>Lưu ý git fetch:</b> ' + esc(sm.fetchError) + ' (đã dùng nhánh local hiện có)</div></div>';
    if (!dp.scannedAt) scanBanners += '<div class="banner"><div class="grow small">Chưa có kết quả quét. Bấm <b>Quét lại (0 token)</b> để bot đọc source <code>staging</code> &amp; <code>main</code>, kiểm tra web Staging và đối chiếu Google Doc trước khi tích xác nhận.</div></div>';

    var headingsDatalist = '<datalist id="docHeadingsList">' + (dm.headings || []).map(function (hd) { return '<option value="' + esc(cleanHdg(hd)) + '">'; }).join('') + '</datalist>';
    var addPanel = '<details class="doc-add-panel" id="docAddPanel"' + (docAddOpen ? ' open' : '') + '><summary>+ Thêm mục Doc thủ công (ngoài danh sách bot quét)</summary>' +
      '<div class="doc-add-grid">' +
      '<div class="cfgx-f"><label for="docAddTitle">Tiêu đề việc làm Doc <span class="cfgx-req">*</span></label><input type="text" id="docAddTitle" placeholder="Ví dụ: Cập nhật flow 3DS Checkout"></div>' +
      '<div class="cfgx-f"><label for="docAddSection">Mục Google Doc đích</label><input type="text" id="docAddSection" list="docHeadingsList" placeholder="Ví dụ: 3.1.3 Checkout"></div>' +
      '<div><button type="button" class="btn primary" id="btnDocAdd"' + (S.canAct ? '' : ' disabled') + '>+ Thêm vào danh sách</button></div>' +
      '</div></details>';

    var scanCard = card('Nguồn dữ liệu & Quét thay đổi', aiAlert + scanBanners + addPanel, {
      sub: dp.scannedAt ? 'Quét lúc ' + esc(fmt(dp.scannedAt)) + ' (' + esc(ago(dp.scannedAt)) + ') · 0 token AI' : '0 token AI · Quét source (staging & main), Staging Web và Google Doc gốc',
      actions: scanActions,
    });

    var confirmActions = (dp.batchRunning ? '<button type="button" class="btn danger sm" id="btnDocStop">' + IC.x + 'Dừng viết Doc</button>' : '') +
      '<button type="button" class="btn ok" id="btnDocConfirm"' + (S.canAct && checkedCount && !dp.batchRunning ? '' : ' disabled') + '>' + IC.check + 'Xác nhận &amp; Cho AI tự chạy viết Doc (' + checkedCount + ' mục)</button>';

    var filterBar = '<div class="filters">' +
      '<div class="seg" role="group" aria-label="Lọc danh sách Doc">' +
      '<button type="button" data-docflt="pending" aria-pressed="' + (docFilter.tab === 'pending') + '">Chờ làm (' + activeItems.length + ')</button>' +
      '<button type="button" data-docflt="checked" aria-pressed="' + (docFilter.tab === 'checked') + '">Đã tích (' + checkedCount + ')</button>' +
      '<button type="button" data-docflt="unchecked" aria-pressed="' + (docFilter.tab === 'unchecked') + '">Chưa tích (' + uncheckedCount + ')</button>' +
      '<button type="button" data-docflt="active" aria-pressed="' + (docFilter.tab === 'active') + '">Đang chạy / Lỗi (' + activeOrErrCount + ')</button>' +
      '<button type="button" data-docflt="done" aria-pressed="' + (docFilter.tab === 'done') + '">Đã xong (' + doneCount + ')</button>' +
      '</div>' +
      '<input type="search" id="docFilterSearch" value="' + esc(docFilter.q) + '" placeholder="Lọc tiêu đề, mục Doc, commit, route..." aria-label="Lọc mục Doc">' +
      '<button type="button" class="btn sm" data-docsel="1"' + (S.canAct && activeItems.length ? '' : ' disabled') + '>Chọn tất cả</button>' +
      '<button type="button" class="btn sm" data-docsel="0"' + (S.canAct && activeItems.length ? '' : ' disabled') + '>Bỏ chọn</button>' +
      '<label class="ai-select"><span>Chế độ ghi</span><select id="docApplyMode">' +
      '<option value="live"' + (dp.applyMode !== 'draft-only' ? ' selected' : '') + '>Ghi thẳng Google Doc</option>' +
      '<option value="draft-only"' + (dp.applyMode === 'draft-only' ? ' selected' : '') + '>Chỉ tạo Draft (.md / .html)</option>' +
      '</select></label>' +
      '</div>';

    var changeLabel = function (ct) {
      if (ct === 'ADD_SECTION') return '<span class="chip is-add">Thêm mục mới</span>';
      if (ct === 'FIX_MISMATCH') return '<span class="chip is-fix">Sửa sai lệch / đổi tên</span>';
      return '<span class="chip">Cập nhật mục</span>';
    };
    var itemStatusPill = function (it) {
      if (it.status === 'DONE') return pill('PASS', 'Xong');
      if (it.status === 'RUNNING') return pill('RUNNING', 'AI đang viết');
      if (it.status === 'QUEUED') return pill('QUEUED', 'Chờ lượt');
      if (it.status === 'FAILED') return pill('FAILED', 'Lỗi');
      if (it.status === 'STOPPED') return pill('BLOCKED', 'Đã dừng');
      return pill('WAITING', 'Chờ Hugo xác nhận');
    };
    var itemStateCls = function (it) {
      if (it.status === 'RUNNING' || it.status === 'QUEUED') return 'is-running';
      if (it.status === 'DONE') return 'is-pass';
      if (it.status === 'FAILED') return 'is-fail';
      if (it.status === 'STOPPED') return 'is-blocked';
      return it.checked ? 'is-checked' : 'is-unchecked';
    };

    var listHtml = items.length ? '<div class="review-list">' + items.map(function (it, idx) {
      var sid = 'di-' + idx;
      var stCommits = (it.commitsStaging || []).map(function (c) { return '<li><code>' + esc(c.sha) + '</code> (' + esc(c.date) + ') ' + esc(c.subject) + '</li>'; }).join('');
      var mnCommits = (it.commitsMain || []).map(function (c) { return '<li><code>' + esc(c.sha) + '</code> (' + esc(c.date) + ') ' + esc(c.subject) + '</li>'; }).join('');
      var stPages = ((it.stagingEvidence && it.stagingEvidence.matchedPages) || []).map(function (p) { return '<li><code>' + esc(p.path) + '</code> → HTTP ' + esc(p.status || '?') + ' (' + esc(p.title || p.h1 || (p.redirectedToLogin ? 'cần đăng nhập' : 'ok')) + ')</li>'; }).join('');
      var evHtml = '<details class="doc-ev" data-docid="' + esc(it.id) + '"' + (docOpenEv[it.id] ? ' open' : '') + '>' +
        '<summary>Xem chi tiết bằng chứng (commit, route, Staging, nội dung Doc hiện tại)</summary>' +
        '<div class="doc-ev-body">' +
        (it.routes && it.routes.length ? '<div><b>Routes:</b> <code>' + esc(it.routes.slice(0, 12).join(', ')) + '</code></div>' : '') +
        (stCommits ? '<div><b>Commits ở staging:</b><ul>' + stCommits + '</ul></div>' : '') +
        (mnCommits ? '<div><b>Commits ở main:</b><ul>' + mnCommits + '</ul></div>' : '') +
        (stPages ? '<div><b>Kiểm tra trên Staging Web:</b><ul>' + stPages + '</ul></div>' : (it.stagingSummary ? '<div class="muted">' + esc(it.stagingSummary) + '</div>' : '')) +
        (it.docExcerpt ? '<div><b>Nội dung Doc hiện tại:</b><pre class="mono doc-ev-pre">' + esc(it.docExcerpt) + '</pre></div>' : '') +
        '</div></details>';

      var resultBanner = '';
      if (it.lastReport || it.lastDraft || it.lastChangeRecord) {
        resultBanner = '<div class="banner is-ok doc-out">' + IC.check + '<div class="grow">' +
          (it.newVersion ? '<b>v' + esc(it.newVersion) + '</b> · ' : '') +
          (it.aiModel ? '<code>' + esc(it.aiModel) + '</code> · ' : '') +
          [it.lastDraft, it.lastChangeRecord, it.lastReport].filter(Boolean).map(function (f) { return '<code>' + esc(f) + '</code>'; }).join(' · ') +
          '</div></div>';
      }
      var errMeta = [it.updatedAt ? fmt(it.updatedAt) : '', it.aiModel || ''].filter(Boolean).join(' · ');
      var resumeBtn = S.canAct && !dp.batchRunning && it.hasPartialResume && it.status !== 'DONE' && it.status !== 'RUNNING'
        ? '<button type="button" class="btn sm ok" data-docresume="' + esc(it.id) + '">' + IC.check + 'Tiếp tục đăng phần còn lại</button>'
        : '';
      var partialHint = it.partialNote ? '<div class="small muted">Còn lại: ' + esc(it.partialNote) + '</div>' : '';
      var errBanner = it.lastError
        ? '<div class="banner is-bad doc-out">' + IC.alert + '<div class="grow"><div>' + esc(it.lastError) + '</div>' + partialHint + (errMeta ? '<div class="small muted">Ghi nhận lúc ' + esc(errMeta) + '</div>' : '') + '</div>' + resumeBtn + (S.canAct ? '<button type="button" class="btn sm ghost" data-docclr="' + esc(it.id) + '">Xóa lỗi cũ</button>' : '') + '</div>'
        : (it.hasPartialResume && it.status !== 'DONE' && it.status !== 'RUNNING'
          ? '<div class="banner is-warn doc-out">' + IC.alert + '<div class="grow"><div><b>Đã có Draft &amp; đang đăng dở lên Google Doc</b></div>' + partialHint + '</div>' + resumeBtn + '</div>'
          : '');
      var searchBlob = [it.title, it.docSection, it.note, it.branchScope, it.csvSummary, (it.routes || []).join(' '), (it.commitsStaging || []).map(function (c) { return c.sha + ' ' + c.subject; }).join(' '), (it.commitsMain || []).map(function (c) { return c.sha + ' ' + c.subject; }).join(' ')].join(' ');

      var curMode = it.editMode === 'replace' ? 'replace' : 'merge';

      return '<article class="ritem doc-item ' + itemStateCls(it) + '" data-docid="' + esc(it.id) + '" data-docchecked="' + (it.checked ? '1' : '0') + '" data-docstatus="' + esc(it.status || 'PENDING_CONFIRM') + '" data-docsearch="' + esc(searchBlob) + '">' +
        '<div class="doc-item-h">' +
        '<input type="checkbox" class="doc-chk" id="' + sid + '-chk" data-docid="' + esc(it.id) + '"' + (it.checked ? ' checked' : '') + (S.canAct && it.status !== 'RUNNING' ? '' : ' disabled') + ' aria-label="Chọn ' + esc(it.title) + '">' +
        '<div class="doc-item-main">' +
        '<div class="doc-title-row"><label class="doc-title" for="' + sid + '-chk">' + esc(it.title) + '</label>' + itemStatusPill(it) + changeLabel(it.changeType) + '<span class="chip">' + esc(it.branchScope || '-') + '</span><span class="chip">' + ((it.commitsStaging || []).length) + ' staging · ' + ((it.commitsMain || []).length) + ' main · ' + ((it.routes || []).length) + ' route</span></div>' +
        (it.csvSummary && !/^Chưa gắn task CSV$/i.test(it.csvSummary) ? '<div class="small muted">' + esc(String(it.csvSummary).replace(/\s*\([^)]*\[NEEDS VERIFICATION\][^)]*\)/gi, ' (AI xác minh theo source + Staging, liệt kê điểm cần check bên dưới)')) + '</div>' : '') +
        '</div>' +
        (it.custom && S.canAct ? '<button type="button" class="btn sm ghost danger" data-docrm="' + esc(it.id) + '">' + IC.trash + 'Xóa</button>' : '') +
        '</div>' +
        '<div class="doc-fields">' +
        '<div class="cfgx-f"><label for="' + sid + '-sec">Mục Google Doc đích</label><input type="text" class="doc-sec-inp" id="' + sid + '-sec" list="docHeadingsList" data-docid="' + esc(it.id) + '" value="' + esc(cleanHdg(it.docSection || '')) + '" placeholder="Mục trong Google Doc"' + (S.canAct ? '' : ' disabled') + '></div>' +
        '<div class="cfgx-f"><label for="' + sid + '-mode">Cách cập nhật mục cũ</label><select class="doc-mode-sel" id="' + sid + '-mode" data-docid="' + esc(it.id) + '"' + (S.canAct ? '' : ' disabled') + '>' +
        '<option value="merge"' + (curMode === 'merge' ? ' selected' : '') + '>Merge (giữ bài &amp; diagram cũ, chỉ chèn/cập nhật chỗ đổi)</option>' +
        '<option value="replace"' + (curMode === 'replace' ? ' selected' : '') + '>Replace (thay mới toàn bộ đoạn &amp; diagram mục này)</option>' +
        '</select></div>' +
        '<div class="cfgx-f doc-field-wide"><label for="' + sid + '-note">Ghi chú chỉ đạo cho AI (tuỳ chọn)</label><input type="text" class="doc-note-inp" id="' + sid + '-note" data-docid="' + esc(it.id) + '" value="' + esc(it.note || '') + '" placeholder="Ví dụ: nhấn mạnh luồng Portal mới, bổ sung chi tiết webhook..."' + (S.canAct ? '' : ' disabled') + '></div>' +
        '</div>' +
        (function () {
          var flist = Array.isArray(it.followups) ? it.followups : [];
          if (!flist.length) return '';
          var fCheckedOpen = flist.filter(function (f) { return f.checked && !f.done; }).length;
          return '<div class="doc-followups"><div class="doc-followups-h"><span>Điểm cần QA tích xác nhận để AI kiểm tra &amp; viết nốt (' + flist.filter(function (f) { return f.done; }).length + '/' + flist.length + ' xong)</span>' +
            (S.canAct && !dp.batchRunning ? '<button type="button" class="btn sm ok" data-docfgo="' + esc(it.id) + '"' + (fCheckedOpen ? '' : ' disabled') + '>' + IC.check + 'Cho AI làm nốt (' + fCheckedOpen + ')</button>' : '') +
            '</div>' + flist.map(function (f, fi) {
              var fid = sid + '-f-' + fi;
              return '<label class="doc-fitem' + (f.done ? ' is-done' : '') + '" for="' + fid + '"><input type="checkbox" class="doc-fchk" id="' + fid + '" data-docid="' + esc(it.id) + '" data-fchk="' + esc(f.id) + '"' + (f.checked ? ' checked' : '') + (S.canAct && !f.done && it.status !== 'RUNNING' ? '' : ' disabled') + '><span><b>' + esc(f.title) + '</b>' + (f.detail ? ' <span class="muted">— ' + esc(f.detail) + '</span>' : '') + (f.source ? ' <code>' + esc(f.source) + '</code>' : '') + (f.done ? ' ' + pill('PASS', 'Đã hoàn thiện') : '') + '</span></label>';
            }).join('') + '</div>';
        })() +
        resultBanner + errBanner + evHtml +
        '</article>';
    }).join('') + '</div><div class="empty" id="docEmptyFiltered" hidden>Không có mục Doc nào khớp bộ lọc hiện tại.</div>' : '<div class="empty">Chưa có mục Doc nào trong danh sách. Hãy bấm <b>Quét lại (0 token)</b> ở trên.</div>';

    var listCard = card('Danh sách xác nhận làm Doc', filterBar + listHtml, {
      sub: 'Tích các mục cần làm, chỉnh tên mục Doc / ghi chú nếu cần rồi bấm xác nhận',
      actions: confirmActions,
    });

    setHTML('sec-doc-plan', headingsDatalist + kpiHtml + scanCard + listCard);
    applyDocFilter();
  }

  function aiRoutingHtml() {
    var ac = S.aiConfig;
    if (!ac || !ac.routing) return '<div class="empty">Chưa tải được cấu hình AI module.</div>';
    var pr = (ac.probe && ac.probe.providers) || {};
    var gp = pr.gemini, cp = pr.claude;
    var usesGem = ac.routing.some(function (r) { return (r.effectiveChain || []).some(function (c) { return /^gemini:/.test(c); }); });
    var banner = aiProbeAlertBanner(usesGem, gp);
    var badgeOf = function (name, info) {
      if (!info) return '<span class="chip">' + name + ': chưa test</span>';
      return '<span class="px-status ' + (info.ok ? 'is-pass' : 'is-fail') + '">' + esc(name + ': ' + (info.ok ? 'sẵn sàng ' + (info.version || '') : 'lỗi ' + (info.exit != null ? 'exit ' + info.exit : ''))) + '</span>';
    };
    var pMode = S.pipelineMode === 'full' ? 'full' : 'fast';
    var pipeBar = '<span class="seg" role="group" aria-label="Luồng xử lý task">' +
      actBtn({ action: 'set-pipeline', mode: 'fast' }, 'Luồng Nhanh (5-7 bước)', pMode === 'fast' ? 'sm ok' : 'sm', '', '', 'Gộp phân tích + viết case 1 lượt, kiểm lint 0-token thay review lặp (~nhanh gấp 3-4 lần)') +
      actBtn({ action: 'set-pipeline', mode: 'full' }, 'Luồng Đầy đủ (~20 bước)', pMode === 'full' ? 'sm ok' : 'sm', '', '', 'Tách 3 worker + merge + 2 vòng review AI độc lập') +
      '</span>';
    var bar = '<div class="filters" style="margin-bottom:10px">' + badgeOf('Claude', cp) + badgeOf('Gemini', gp) + pipeBar +
      '<span class="topbar-spacer"></span>' +
      actBtn({ action: 'test-ai' }, 'Kiểm tra kết nối Claude / Gemini', 'sm') +
      actBtn({ action: 'set-ai', kind: 'reset', spec: 'reset' }, 'Khôi phục mặc định profile', 'sm ghost') + '</div>';
    var rows = ac.routing.map(function (r) {
      var modeTxt = r.mode === 'playwright-0-token' ? '<span class="chip">Playwright · 0 token</span>' :
        r.mode === 'playwright-with-chrome-fallback' ? '<span class="chip">Playwright chính · Chrome dự phòng</span>' :
        r.mode === 'chrome' ? '<span class="chip">Chrome Extension (Claude)</span>' : '<span class="chip">AI CLI</span>';
      var eff = r.mode === 'playwright-0-token'
        ? '<span class="muted small">Node / Playwright (0 token)</span>'
        : '<code class="mono">' + esc((r.effectiveChain || []).join(' → ')) + '</code>' + (r.skipped && r.skipped.length ? '<div class="small" style="color:var(--px-waiting)">' + esc(r.skipped[0]) + '</div>' : '');
      var opts = aiKindOptionsHtml(r.kind, true);
      return '<tr><td><b>' + esc(r.label) + '</b><div class="small muted"><code>' + esc(r.kind) + '</code></div></td>' +
        '<td>' + modeTxt + '</td><td>' + eff + '</td>' +
        '<td><select class="ai-kind-sel" data-aikind="' + esc(r.kind) + '"' + (S.canAct ? '' : ' disabled') + ' aria-label="Chọn model cho ' + esc(r.kind) + '">' + opts + '</select></td></tr>';
    });
    return banner + bar + tbl(['Module / Bước', 'Cơ chế', 'Model thực tế chạy', 'Chọn model riêng'], rows);
  }

  function renderTasks() {
    var routingCardEl = $('aiRoutingCard');
    var routingFocused = Boolean(routingCardEl && document.activeElement && routingCardEl.contains(document.activeElement));
    var routingSavedHtml = routingFocused ? routingCardEl.outerHTML : null;
    var wfs = S.workflows || [];
    var wfHtml = wfs.length ? tbl(['Workflow', 'Giai đoạn', 'Tiến độ', 'Đang chạy', 'Chờ', 'Thời lượng'], wfs.map(function (w) {
      return '<tr><td><b>' + esc(w.name) + '</b></td><td>' + pill(w.currentStage) + '</td><td><div class="room-bar" style="width:120px;display:inline-block;vertical-align:middle"><i style="width:' + (w.percent || 0) + '%"></i></div> <span class="mono">' + esc(w.percent != null ? w.percent + '%' : '-') + '</span></td><td class="num">' + (w.activeAgents || []).length + '</td><td class="num">' + (w.waitingAgents || []).length + '</td><td class="nowrap">' + esc(dur(w.durationSec)) + '</td></tr>';
    })) : '<div class="empty">Chưa có workflow.</div>';
    var run = (S.running || []).slice().sort(function (a, b) { return String(a.task).localeCompare(String(b.task)); });
    var runHtml = run.length ? tbl(['Task', 'Vai trò', 'Việc đang làm', 'Job', 'AI', 'Slot', 'PID', 'Đã chạy', 'Trạng thái'], run.map(function (r) {
      return '<tr><td><b>#' + esc(r.task) + '</b></td><td>' + esc(r.role || '-') + '</td><td>' + esc(r.label) + '</td><td><code>' + esc(r.key) + '</code></td><td>' + esc(r.ai) + '</td><td>' + esc(r.slot) + '</td><td>' + esc(r.pid || '-') + '</td><td class="nowrap">' + esc(dur(r.elapsedSec)) + '</td><td>' + (r.status === 'QUEUED' ? pill('QUEUED', 'chờ slot') : r.alive === false ? pill('FAILED', 'đã chết (mồ côi)') : pill('RUNNING', 'đang chạy')) + '</td></tr>';
    })) : '<div class="empty">Không có tiến trình CLI con nào đang chạy.</div>';
    var slots = '<div class="slots">' + (S.slots || []).map(function (x) { return '<div class="slot">' + pill(x.busy ? 'RUNNING' : 'IDLE', x.name) + (x.busy ? '<div class="muted small" style="margin-top:4px">' + esc(x.by || 'đang giữ') + '</div>' : ' <span class="muted small">rảnh</span>') + '</div>'; }).join('') + '</div>' +
      '<div class="small muted" style="margin-top:8px">' + ((S.sessions || []).length ? 'Phiên bot đang giữ task: ' + S.sessions.map(function (x) { return '#' + esc(x.task) + ' pid ' + esc(x.pid) + (x.alive ? '' : ' (đã dừng)'); }).join(', ') : 'Không có phiên bot nào đang giữ task.') + '</div>';
    var tasks = S.tasks || [];
    var tHtml = tasks.length ? '<div class="filters"><a class="btn sm" href="#cleanup">' + IC.trash + 'Mở mục Dọn dẹp file task &amp; báo cáo →</a></div>' +
      tbl(['Task', 'Site', 'Trạng thái', 'Tiến độ job', 'Vòng', 'AI', 'Chi phí', 'Cập nhật', 'Ghi chú', ''], tasks.map(function (x) {
        return '<tr><td><details><summary><b>#' + esc(x.id) + '</b></summary><div class="tbl"><table>' + x.jobs.map(function (j) { return '<tr><td><code>' + esc(j.key) + '</code></td><td>' + esc(j.label) + '</td><td>' + pill(j.status) + '</td><td>' + esc(j.ai) + (j.fallbackFrom ? '<div class="small muted">fallback từ ' + esc(j.fallbackFrom) + '</div>' : '') + '</td><td class="nowrap">' + esc(dur(j.durSec)) + '</td></tr>'; }).join('') + '</table></div></details></td><td>' + esc(x.site) + '</td><td>' + pill(x.stage) + '</td><td class="nowrap"><span class="mono">' + x.done + '/' + x.total + '</span>' + (x.running ? ' · ' + x.running + ' chạy' : '') + '</td><td class="num">' + esc(x.round) + '</td><td>' + esc(x.profile) + '</td><td class="num">' + (x.cost || 0).toFixed(2) + '</td><td class="nowrap muted">' + esc(fmt(x.updatedAt)) + '</td><td class="muted">' + esc(x.message) + '</td><td>' + (S.canAct && !/^(CLOSED|DONE)$/.test(x.stage) ? actBtn({ action: 'abort', id: String(x.id) }, 'Đóng ngang', 'sm danger', 'Đóng ngang task #' + x.id + ' (dừng mọi sub-agent và đánh dấu CLOSED — chưa xóa file)?') : '') + '</td></tr>';
      })) : '<div class="empty">Chưa có tệp trạng thái <code>state/&lt;id&gt;.json</code> cục bộ. Task trong task-index.md vẫn hiện ở Văn phòng 3D và mục Chờ anh xử lý.</div>';
    loadQuality();
    var ts = S.tokenStats || {};
    var tsHtml = '<div class="kpis" style="margin-bottom:8px">' +
      kpi('Chế độ luồng', ts.pipelineMode === 'full' ? 'Đầy đủ' : 'Nhanh', ts.pipelineMode === 'full' ? '~20 bước · Opus/review AI' : '5–7 bước · gọn & nhanh') +
      kpi('Tỉ lệ 0-token', (ts.zeroTokenPct || 0) + '%', (ts.zeroTokenJobs || 0) + ' job 0-token / ' + (ts.aiJobs || 0) + ' job AI') +
      kpi('Chi phí TB / task', '$' + (ts.avgCostUsd || 0).toFixed(2), 'tổng $' + (ts.totalCostUsd || 0).toFixed(2) + ' (' + (ts.totalTasks || 0) + ' task)') +
      kpi('Tổng token tích lũy', ((ts.totalTokens || 0) / 1e6).toFixed(2) + 'M', 'đã bật cache-reuse & budget cap') +
      '</div><div class="chips">' + (ts.activeFeatures || []).map(function (f) { return '<span class="chip is-ok">' + esc(f) + '</span>'; }).join('') + '</div>';
    var tViews = S.taskViews || [];
    var stepperFn = _SH.stepper || function () { return ''; };
    var freshFn = _SH.freshness || function () { return ''; };
    var tvBucket = _SH.loadStoredTab ? _SH.loadStoredTab('pacx_tv_bucket', ['all', 'need', 'running', 'fail', 'done'], 'all') : 'all';
    var tvFiltered = tvBucket === 'all' ? tViews : tViews.filter(function (x) { return x.bucket === tvBucket; });
    var tvTabs = _SH.subTabs ? _SH.subTabs([
      { id: 'all', label: 'Tất cả', badge: tViews.length },
      { id: 'need', label: 'Cần bạn', badge: tViews.filter(function (x) { return x.bucket === 'need'; }).length },
      { id: 'running', label: 'Đang chạy', badge: tViews.filter(function (x) { return x.bucket === 'running'; }).length },
      { id: 'fail', label: 'Có lỗi', badge: tViews.filter(function (x) { return x.bucket === 'fail'; }).length },
      { id: 'done', label: 'Xong / UAT', badge: tViews.filter(function (x) { return x.bucket === 'done'; }).length },
    ], tvBucket, { attr: 'data-tv-bucket', ariaLabel: 'Lọc task', style: 'margin:0 0 10px' }) : '';
    var tvHtml = tvTabs + (tvFiltered.length
      ? '<div class="tv-list">' + tvFiltered.slice(0, 25).map(function (tv) {
          var toneCls = tv.tone === 'block' ? 'FAIL' : tv.tone === 'env' ? 'BLOCKED' : tv.tone === 'need' ? 'WAITING' : tv.tone === 'pass' ? 'PASS' : 'RUNNING';
          return '<div class="tv-card"><div class="tv-top"><b>#' + esc(tv.id) + '</b><span style="flex:1;min-width:180px">' + esc(tv.title) + '</span>' + (tv.trelloList ? '<span class="chip">' + esc(tv.trelloList) + '</span>' : '') + pill(toneCls, tv.statusLabel) + '</div>' +
            stepperFn(tv.steps, tv.stepIndex) +
            '<div class="tv-meta"><span>Site: <b>' + esc(tv.site) + '</b></span><span>' + esc(tv.summary) + '</span>' + freshFn(tv.updatedAt) + '<span class="grow"></span>' + (tv.nextAction ? '<a class="btn sm ' + (tv.bucket === 'need' ? 'primary' : 'ghost') + '" href="' + esc(tv.nextAction.href) + '"' + (/^https?:/.test(tv.nextAction.href) ? ' target="_blank" rel="noopener"' : '') + '>' + esc(tv.nextAction.label) + ' →</a>' : '') + '</div></div>';
        }).join('') + '</div>'
      : '<div class="empty">Không có task nào trong nhóm này.</div>');

    var aiCardHtml = routingSavedHtml || card('Phân công Model AI theo Module / Bước', aiRoutingHtml(), { id: 'aiRoutingCard', sub: 'Profile ' + esc(S.aiConfig && S.aiConfig.profile || '-') });
    var P = S.pending || [];
    var pendingBox = P.length
      ? card('Cần bạn duyệt ngay (' + P.length + ')',
          '<div class="review-list">' + P.map(function (p) {
            var adv = p.advice ? '<div class="advice"><div>' + pill(p.advice.verdict === 'GO' ? 'PASS' : p.advice.verdict === 'HOLD' ? 'FAIL' : 'WAITING', 'Đề xuất: ' + p.advice.summary) + '</div>' + (p.advice.reasons && p.advice.reasons.length ? '<ul>' + p.advice.reasons.map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('') + '</ul>' : '') + '</div>' : '';
            return '<article class="ritem ' + statusClass(p.stage) + '"><div class="ritem-h"><span class="tid">#' + esc(p.task) + '</span>' + pill(p.stage) + '<span class="what">' + esc(p.what) + '</span></div>' +
              (p.message ? '<div class="muted small">' + esc(p.message) + '</div>' : '') + adv +
              '<div class="ritem-actions">' + actBtn({ action: 'abort', id: String(p.task) }, 'Đóng ngang', 'danger', 'Đóng ngang task #' + p.task + ' ngay lập tức (file giữ nguyên để dọn ở mục Dọn dẹp)?', IC.x) + '</div></article>';
          }).join('') + '</div>')
      : '';
    var tasksTab = _SH.loadStoredTab ? _SH.loadStoredTab('pacx_tasks_tab', ['list', 'trello', 'pipeline'], 'list') : 'list';
    var trelloRep = H && H.trello && H.trello.report;
    var trelloCnt = trelloRep && trelloRep.cardBriefs ? trelloRep.cardBriefs.length : 0;
    var tasksNav = _SH.subTabs ? _SH.subTabs([
      { id: 'list', label: 'Task & Cần duyệt', badge: P.length || tViews.length },
      { id: 'trello', label: 'Bảng cột Trello', badge: trelloCnt },
      { id: 'pipeline', label: 'Pipeline 2D & Model AI' },
    ], tasksTab, { attr: 'data-tasks-tab', ariaLabel: 'Nhóm Task & Trello', style: 'margin-top:0' }) : '';
    setHTML('tasksTop',
      '<div class="cfgx-hub-head" style="margin-bottom:10px">' +
        '<div><h3>Task &amp; Trello</h3><p>Gộp toàn bộ tiến độ Task, Gate cần duyệt, bảng thẻ Trello và cấu hình Model AI vào 1 nơi.</p></div>' +
        '<div class="cfgx-hub-actions">' +
          '<a class="btn sm" href="#automation">Chạy script task →</a>' +
        '</div>' +
      '</div>' +
      tasksNav +
      '<div class="cfgx-pane' + (tasksTab === 'list' ? ' is-active' : '') + '" data-tasks-pane="list" role="tabpanel">' +
        pendingBox +
        card('Danh sách Task thống nhất (Trello + QA Bot)', tvHtml, { sub: 'Mỗi card một dòng · tiến độ pipeline & việc tiếp theo' }) +
      '</div>' +
      '<div class="cfgx-pane' + (tasksTab === 'trello' ? ' is-active' : '') + '" data-tasks-pane="trello" role="tabpanel">' +
        buildTrelloHtml() +
      '</div>'
    );
    var fw = $('tasksFloorWrap');
    if (fw) fw.style.display = tasksTab === 'pipeline' ? '' : 'none';
    setHTML('tasksExtra',
      '<div class="cfgx-pane' + (tasksTab === 'pipeline' ? ' is-active' : '') + '" data-tasks-pane="pipeline" role="tabpanel">' +
        '<div style="display:grid;gap:10px">' +
          fold('Phân công Model AI theo Module / Bước', aiCardHtml, { summary: 'Profile ' + (S.aiConfig && S.aiConfig.profile || '-'), open: true }) +
          fold('Bảng trạng thái bot state chi tiết', tHtml, { summary: tasks.length + ' task' }) +
          fold('Hiệu năng & Tối ưu Token', tsHtml, { summary: (ts.zeroTokenPct || 0) + '% 0-token · $' + (ts.totalCostUsd || 0).toFixed(2) }) +
          fold('Workflow · Sub agent · Slot · Chất lượng test case', '<div class="grid">' + card('Workflow (pipeline 10 bước)', wfHtml) + card('Sub agent đang làm việc', runHtml) + card('Slot dùng chung và phiên làm việc', slots) + card('Chất lượng bộ test case', qualityHtml()) + '</div>', { summary: (S.workflows || []).length + ' workflow · ' + (S.running || []).length + ' job' }) +
          fold('Nhật ký gần nhất (logs/bot.log)', '<pre class="mono" style="margin:0;white-space:pre-wrap;max-height:380px;overflow:auto;font-size:12px">' + esc((S.logTail || []).join('\n')) + '</pre>', { summary: (S.logTail || []).length + ' dòng' }) +
        '</div>' +
      '</div>');
    var secTasksEl = $('sec-tasks');
    if (secTasksEl && !(secTasksEl as any).__tasksUnifiedBound) {
      (secTasksEl as any).__tasksUnifiedBound = true;
      secTasksEl.addEventListener('click', function (ev) {
        var tb = ev.target && ev.target.closest && ev.target.closest('[data-tasks-tab]');
        if (tb) {
          var nextTab = tb.getAttribute('data-tasks-tab');
          if (_SH.saveStoredTab) _SH.saveStoredTab('pacx_tasks_tab', nextTab);
          renderTasks();
          if (nextTab === 'pipeline' && window.renderFloor) window.renderFloor(S);
          return;
        }
        var b = ev.target && ev.target.closest && ev.target.closest('[data-tv-bucket]');
        if (b) {
          if (_SH.saveStoredTab) _SH.saveStoredTab('pacx_tv_bucket', b.getAttribute('data-tv-bucket'));
          renderTasks();
        }
      });
    }
  }

  /* ----- test-case quality (GET /api/quality?id=..) ----- */
  var quality = { at: 0, ids: '', items: {} };
  function qualityIds() {
    var o = {};
    (S.tasks || []).forEach(function (t) { o[String(t.id)] = 1; });
    (S.workflows || []).forEach(function (w) { if (w.taskId && /^[w-]+$/.test(w.taskId) && /^wf:(canonical|task):/.test(w.workflowId || '')) o[String(w.taskId)] = 1; });
    (S.pending || []).forEach(function (p) { o[String(p.task)] = 1; });
    return Object.keys(o).filter(function (x) { return !/^_/.test(x); }).sort().slice(0, 40);
  }
  function loadQuality() {
    var ids = qualityIds().join(',');
    if (!ids || (ids === quality.ids && Date.now() - quality.at < 30000) || (loadQuality as any)._busy) return;
    (loadQuality as any)._busy = true;
    fetch('/api/quality?id=' + encodeURIComponent(ids), { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) {
      quality = { at: Date.now(), ids: ids, items: (j && j.items) || {} };
      if (current === 'tasks') renderTasks();
    }).catch(function () { quality.at = Date.now(); }).then(function () { (loadQuality as any)._busy = false; });
  }
  function qualityHtml() {
    var ids = Object.keys(quality.items).filter(function (id) { return quality.items[id]; });
    if (!quality.at) return '<div class="empty">Đang đọc bộ test case...</div>';
    if (!ids.length) return '<div class="empty">Chưa có file test case (project/test-cases/&lt;ID&gt;.csv) cho các task đang mở.</div>';
    return '<div class="grid grid-2">' + ids.map(function (id) {
      var q = quality.items[id], br = q.byResult || {}, tot = q.total || 0;
      var seg = function (n, color, label) { return n ? '<i style="width:' + (n / tot * 100) + '%;background:' + color + '" title="' + label + ': ' + n + '"></i>' : ''; };
      var tech = Object.keys(q.byTechnique || {}).map(function (k) { var n = q.byTechnique[k]; return '<span class="chip"' + (n ? '' : ' style="opacity:.55"') + '>' + esc(k) + ' ' + n + '</span>'; }).join('');
      var lanes = q.lanes ? Object.keys(q.lanes).map(function (k) { var v = q.lanes[k]; return esc(k) + ' ' + esc(Array.isArray(v) ? v.length : typeof v === 'object' && v ? Object.keys(v).length : v); }).join(' · ') : 'chưa chia lane';
      return '<div class="tcard" style="gap:8px"><div class="ritem-h"><b style="font-size:var(--px-fs-lg)">#' + esc(id) + '</b><span class="muted small">' + tot + ' case · đã chạy ' + (q.executed || 0) + (q.passRate != null ? ' · PASS ' + q.passRate + '%' : '') + '</span></div>' +
        '<div class="qbar" role="img" aria-label="Pass ' + (br.Pass || 0) + ', Fail ' + (br.Fail || 0) + ', Pending ' + (br.Pending || 0) + ', Blocked ' + (br.Blocked || 0) + '">' + seg(br.Pass, 'var(--px-pass)', 'Pass') + seg(br.Fail, 'var(--px-fail)', 'Fail') + seg(br.Blocked, 'var(--px-blocked)', 'Blocked') + seg(br.Pending, 'var(--px-line-strong)', 'Pending') + '</div>' +
        '<div class="legend"><span><i style="background:var(--px-pass)"></i>Pass ' + (br.Pass || 0) + '</span><span><i style="background:var(--px-fail)"></i>Fail ' + (br.Fail || 0) + '</span><span><i style="background:var(--px-blocked)"></i>Blocked ' + (br.Blocked || 0) + '</span><span><i style="background:var(--px-line-strong)"></i>Pending ' + (br.Pending || 0) + '</span></div>' +
        '<div class="chips">' + tech + '</div>' +
        '<div class="small muted">API case: <b>' + (q.apiCases || 0) + '</b> · Lane: ' + lanes + ' · chưa ghi kỹ thuật: ' + (q.unlabelled || 0) + ' · ma trận AC: ' + (q.acMatrix ? 'có' : 'chưa') + ' · pairwise: ' + (q.pairwise ? 'có' : 'chưa') + '</div>' +
        ((q.issues || []).length ? '<ul class="reasons" style="color:var(--px-waiting)">' + q.issues.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '<div class="small" style="color:var(--px-pass)">Không có cảnh báo.</div>') + '</div>';
    }).join('') + '</div>';
  }

  /* ----- smoke / regression ----- */
  function cellHtml(c) {
    if (!c) return '<span class="mxc" title="không chạy">-</span>';
    var unv = c.verified === false;
    var title = (unv ? 'Chưa kiểm chứng trên staging. ' : '') + (c.account ? c.account + ' · ' : '') + (c.gateway ? c.gateway + ' · ' : '') + (c.sec ? c.sec + 's · ' : '') + (c.reason || '');
    return '<span class="mxc ' + statusClass(c.status) + (unv ? ' is-unverified' : '') + '" title="' + esc(title) + '">' + esc(c.status || '-') + '</span>' + (unv ? '<div><span class="chip is-unverified" title="Luồng viết từ source, selector chưa xác nhận trên staging">chưa kiểm chứng</span></div>' : '');
  }
  function matrixTable(cells, opts?) {
    opts = opts || {};
    var by = {}; cells.forEach(function (c) { by[c.site + '|' + c.flow] = c; });
    var flows = []; cells.forEach(function (c) { if (flows.indexOf(c.flow) < 0) flows.push(c.flow); });
    flows.sort(function (a, b) { return (FLOW_ORDER[a] == null ? 99 : FLOW_ORDER[a]) - (FLOW_ORDER[b] == null ? 99 : FLOW_ORDER[b]); });
    var sites = SITES.filter(function (s) { return cells.some(function (c) { return c.site === s; }); });
    var rows = flows.map(function (f) { return '<tr><td class="flow-name">' + esc(flowLabel(f)) + '<small>' + esc(f) + '</small></td>' + sites.map(function (s) { return '<td class="cell">' + cellHtml(by[s + '|' + f]) + '</td>'; }).join('') + '</tr>'; });
    if (opts.gateways) rows.push('<tr><td class="flow-name">Cổng thanh toán gặp thật</td>' + sites.map(function (s) { var g = opts.gateways[s]; return '<td class="cell small">' + esc((g && g.gateway) || '-') + '</td>'; }).join('') + '</tr>');
    if (opts.corporate) rows.push('<tr><td class="flow-name">Corporate trên site</td>' + sites.map(function (s) { return '<td class="cell">' + (opts.corporate[s] ? pill('PASS', 'Bật') : pill('SKIPPED', 'Tắt')) + '</td>'; }).join('') + '</tr>');
    var table = '<div class="tbl mx-grid"><table><thead><tr><th>Luồng</th>' + sites.map(function (s) { return '<th style="text-align:center">' + s + '</th>'; }).join('') + '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
    if (opts.omitReasons) return table;
    var bad = cells.filter(function (c) { return c.status !== 'PASS' && c.status !== 'SKIPPED'; });
    var seen = {}; var grouped = [];
    bad.forEach(function (c) { var k = c.status + '|' + String(c.reason || '').replace(/https?:\S+/g, '').slice(0, 80); if (seen[k]) { seen[k].sites.push(c.site + ' ' + c.flow); return; } seen[k] = { c: c, sites: [c.site + ' ' + c.flow] }; grouped.push(seen[k]); });
    var reasons = grouped.length ? '<details><summary>' + bad.length + ' ô chưa PASS (gộp theo lý do: ' + grouped.length + ')</summary><ul class="reasons">' + grouped.slice(0, 20).map(function (g) { return '<li>' + pill(g.c.status) + ' <b>' + esc(g.sites.slice(0, 6).join(', ')) + (g.sites.length > 6 ? ' +' + (g.sites.length - 6) : '') + '</b>: ' + esc(g.c.reason || '-') + '</li>'; }).join('') + '</ul></details>' : '';
    return table + reasons;
  }
  function countsLine(o) {
    if (!o || !o.counts) return '';
    var c = o.counts;
    return '<span class="muted small">' + (c.pass || 0) + ' pass · ' + (c.fail || 0) + ' fail · ' + (c.blocked || 0) + ' blocked · ' + (c.skipped || 0) + ' skipped' + (c.unverifiedFail ? ' · ' + c.unverifiedFail + ' fail chưa kiểm chứng' : '') + '</span>';
  }
  function verdictPills(o) { return pill(o.overall) + (o.overallVerified && o.overallVerified !== o.overall ? ' ' + pill(o.overallVerified, 'Đã kiểm chứng: ' + o.overallVerified) : ''); }
  function apiChecks(cells) {
    var withChecks = cells.filter(function (c) { return Array.isArray(c.checks) && c.checks.length; });
    if (!withChecks.length) return '';
    var totChecks = 0, okChecks = 0, failChecks = 0;
    withChecks.forEach(function (c) {
      totChecks += c.checks.length;
      c.checks.forEach(function (k) { if (k.ok) okChecks++; else if (k.ok === false) failChecks++; });
    });
    var inner = withChecks.map(function (c) {
      return '<details' + (c.checks.some(function (k) { return k.ok === false; }) ? ' open' : '') + ' style="margin-top:6px"><summary>' + esc(c.site) + ' · ' + esc(flowLabel(c.flow)) + ' · ' + c.checks.filter(function (k) { return k.ok; }).length + '/' + c.checks.length + ' check đạt ' + (c.verified === false ? '<span class="chip is-unverified">chưa kiểm chứng</span>' : '') + '</summary>' +
        tbl(['Check', 'Method', 'Path', 'Mong đợi', 'Thực tế', 'ms', 'Kết quả', 'Ghi chú'], c.checks.map(function (k) { return '<tr><td>' + esc(k.name) + '</td><td><code>' + esc(k.method) + '</code></td><td class="mono">' + esc(k.path) + '</td><td>' + esc(k.expect) + '</td><td>' + esc(k.status) + '</td><td class="num">' + esc(k.ms == null ? '-' : k.ms) + '</td><td>' + pill(k.ok ? 'PASS' : k.ok === false ? 'FAIL' : 'SKIPPED', k.ok ? 'đạt' : k.ok === false ? 'lỗi' : '-') + '</td><td class="muted">' + esc(k.note) + '</td></tr>'; })) + '</details>';
    }).join('');
    return '<details style="margin-top:10px"><summary>Chi tiết ' + withChecks.length + ' bảng check API &amp; Portal (' + okChecks + '/' + totChecks + ' đạt' + (failChecks ? ', ' + failChecks + ' lỗi' : '') + ')</summary>' + inner + '</details>';
  }
  function planHtml(pl, changedFiles) {
    if (!pl && !(changedFiles || []).length) return '';
    var h = '';
    if (pl && pl.modules && pl.modules.length) h += tbl(['Module bị chạm', 'Số file', 'Luồng chạy'], pl.modules.map(function (m) { return '<tr><td><b>' + esc(m.module) + '</b></td><td class="num">' + esc(m.files) + '</td><td><div class="chips">' + (m.flows || []).map(function (f) { return '<span class="chip" title="' + esc(f) + '">' + esc(flowLabel(f)) + '</span>'; }).join('') + '</div></td></tr>'; }));
    if (pl && pl.traceabilityGaps && pl.traceabilityGaps.length) h += '<div class="small" style="margin-top:6px"><b>File chưa map được luồng:</b> ' + pl.traceabilityGaps.map(function (g) { return '<code>' + esc(typeof g === 'string' ? g : JSON.stringify(g)) + '</code>'; }).join(' ') + '</div>';
    if (pl && pl.fallback) h += '<div class="small muted" style="margin-top:4px">Dùng phương án dự phòng: ' + esc(typeof pl.fallback === 'string' ? pl.fallback : 'chạy bộ core') + (pl.source ? ' · nguồn ' + esc(pl.source) : '') + '</div>';
    if ((changedFiles || []).length) h += '<details style="margin-top:6px"><summary>' + changedFiles.length + ' file thay đổi</summary><div class="chips" style="margin-top:6px">' + changedFiles.map(function (f) { return '<code>' + esc(typeof f === 'string' ? f : f.path || JSON.stringify(f)) + '</code>'; }).join(' ') + '</div></details>';
    return h;
  }
  function trendHtml(rows) {
    if (!rows || !rows.length) return '<div class="empty">Chưa có lịch sử trong reports/matrix.</div>';
    var tickOf = function (c) { if (!c) return 'is-skipped'; if (c.fail) return 'is-fail'; if (c.blocked) return c.pass ? 'is-blocked' : 'is-blocked'; if (c.pass) return 'is-pass'; return 'is-skipped'; };
    var h = '<div class="trend">' + SITES.map(function (site) {
      var tp = 0, tt = 0;
      var ticks = rows.map(function (r) { var c = r.sites[site]; if (c) { tp += c.pass; tt += c.pass + c.fail + c.blocked; } return '<span class="tk ' + tickOf(c) + '" title="' + esc(fmt(r.at) + ' · ' + site + ': ' + (c ? c.pass + ' pass, ' + c.fail + ' fail, ' + c.blocked + ' blocked, ' + c.skipped + ' skipped' : 'không chạy')) + '"></span>'; }).join('');
      return '<span class="lbl">' + site + '</span><span class="strip">' + ticks + '</span><span class="rate" title="Tỉ lệ PASS trên các lượt có kết quả">' + (tt ? Math.round(tp / tt * 100) + '%' : '-') + '</span>';
    }).join('') + '</div>';
    var max = Math.max.apply(null, rows.map(function (r) { var c = r.counts || {}; return (c.pass || 0) + (c.fail || 0) + (c.blocked || 0) + (c.skipped || 0); }).concat([1]));
    h += '<div class="bars" aria-label="Số ô theo trạng thái mỗi lượt">' + rows.map(function (r) {
      var c = r.counts || {};
      var seg = function (n, color) { return n ? '<i style="height:' + (n / max * 100) + '%;background:' + color + '"></i>' : ''; };
      return '<span class="bar-col" title="' + esc(fmt(r.at) + ' · ' + (r.trigger || '') + ' · ' + (c.pass || 0) + 'P ' + (c.fail || 0) + 'F ' + (c.blocked || 0) + 'B ' + (c.skipped || 0) + 'S') + '">' + seg(c.pass, 'var(--px-pass)') + seg(c.fail, 'var(--px-fail)') + seg(c.blocked, 'var(--px-blocked)') + seg(c.skipped, 'var(--px-line-strong)') + '</span>';
    }).join('') + '</div><div class="legend"><span><i style="background:var(--px-pass)"></i>PASS</span><span><i style="background:var(--px-fail)"></i>FAIL</span><span><i style="background:var(--px-blocked)"></i>BLOCKED</span><span><i style="background:var(--px-line-strong)"></i>SKIPPED</span><span>' + rows.length + ' lượt gần nhất, cũ bên trái</span></div>';
    return h;
  }
  function commitRuns(cs) {
    if (!cs || !cs.runs || !cs.runs.length) return '<div class="empty">Chưa có lượt smoke theo commit.</div>';
    var total = cs.runs.length;
    var shown = cs.runs.slice(0, 5);
    var table = tbl(['Commit', 'Nội dung, module và luồng', 'Card', 'Kết quả', 'Hồi quy', 'Lúc'], shown.map(function (r) {
      var bySite = r.bySite || {};
      var flowsRan = []; Object.keys(bySite).forEach(function (s) { bySite[s].forEach(function (x) { if (flowsRan.indexOf(x.flow) < 0) flowsRan.push(x.flow); }); });
      var siteBadges = SITES.filter(function (s) { return bySite[s] && bySite[s].length; }).map(function (s) {
        var it = bySite[s]; var p = it.filter(function (x) { return x.status === 'PASS'; }).length, f = it.filter(function (x) { return x.status === 'FAIL'; }).length, b = it.filter(function (x) { return x.status === 'BLOCKED'; }).length;
        return '<span class="px-status ' + (f ? 'is-fail' : b ? 'is-blocked' : p ? 'is-pass' : 'is-skipped') + '" title="' + esc(it.map(function (x) { return x.flow + ': ' + x.status + (x.verified === false ? ' (chưa kiểm chứng)' : '') + (x.reason ? ' (' + x.reason + ')' : ''); }).join(' | ')) + '">' + s + ' ' + p + 'P ' + f + 'F' + (b ? ' ' + b + 'B' : '') + '</span>';
      }).join(' ');
      var mods = r.impact && r.impact.modules && r.impact.modules.length ? '<div class="chips" style="margin-top:4px">' + r.impact.modules.map(function (m) { return '<span class="chip" title="' + esc((m.files || 0) + ' file · ' + (m.flows || []).join(', ')) + '">' + esc(m.module) + '</span>'; }).join('') + '</div>' : '';
      var fails = []; Object.keys(bySite).forEach(function (s) { bySite[s].forEach(function (x) { if (x.status === 'FAIL') fails.push(s + ' ' + x.flow + ': ' + x.reason); }); });
      return '<tr><td class="mono nowrap">' + esc(r.sha) + (r.commits > 1 ? ' (+' + (r.commits - 1) + ')' : '') + '</td><td>' + esc(r.subject) + '<div class="muted small">' + esc(r.author) + (r.suite ? ' · bộ <b>' + esc(r.suite) + '</b>' : '') + (r.flows ? ' · ' + esc(r.flows) : '') + '</div>' + mods +
        (flowsRan.length ? '<div class="small muted" style="margin-top:4px">Luồng đã chạy: ' + flowsRan.map(function (f) { return esc(flowLabel(f)); }).join(', ') + '</div>' : '') + (siteBadges ? '<div class="chips" style="margin-top:4px">' + siteBadges + '</div>' : '') +
        (fails.length ? '<details style="margin-top:4px"><summary>' + fails.length + ' lỗi</summary><ul class="reasons">' + fails.slice(0, 12).map(function (f) { return '<li>' + esc(f) + '</li>'; }).join('') + '</ul></details>' : '') + '</td><td>' + ((r.cards || []).map(function (c) { return '#' + esc(c); }).join(' ') || '-') + '</td><td>' + (r.overall ? verdictPills(r) : pill('RUNNING', 'đang chạy')) + (r.counts ? '<div class="muted small">' + r.counts.pass + 'P / ' + r.counts.fail + 'F / ' + r.counts.blocked + 'B</div>' : '') + '</td><td>' + (r.regression ? pill(r.regression.status) + (r.regression.specCount ? ' <span class="small muted">' + (r.regression.passed || 0) + '/' + r.regression.specCount + '</span>' : '') : '-') + '</td><td class="nowrap muted">' + esc(fmt(r.at)) + '</td></tr>';
    }));
    return table + (total > 5 ? '<div class="small muted" style="margin-top:6px">Đang hiển thị 5 / ' + total + ' lượt chạy gần nhất.</div>' : '');
  }
  function automationSuitesHtml(R, part?) {
    var auto = (R && R.automationSuites) || {};
    var st = auto.status || {};
    var u = auto.unit, a = auto.api, pf = auto.perf, sc = auto.security, sa = auto.securityAi;
    var uBusy = Boolean(st.unit && st.unit.running), aBusy = Boolean(st.api && st.api.running), pBusy = Boolean(st.perf && st.perf.running), sBusy = Boolean(st.security && st.security.running), saBusy = Boolean(st.securityAi && st.securityAi.running);
    var dis = function (busy) { return S && S.canAct && !busy ? '' : ' disabled'; };

    var siteOpts = function (list, sel) { return list.map(function (s) { return '<option value="' + s + '"' + (s === sel ? ' selected' : '') + '>' + (s === 'ALL' ? 'Cả 4 site' : s) + '</option>'; }).join(''); };
    var updated = function (iso, extra?, _kind?) {
      return '<div class="pane-foot">' + (extra ? extra + ' · ' : '') + 'Cập nhật ' + esc(ago(iso)) + '</div>';
    };
    var glossFor = function (terms) { return '<details class="gloss-mini"><summary>Các chỉ số nghĩa là gì?</summary><dl>' + terms.map(function (k) { return '<dt>' + esc(k) + '</dt><dd>' + esc(GLOSS[k] || '') + '</dd>'; }).join('') + '</dl></details>'; };

    /* ----- Unit ----- */
    var unitRows = [
      ['backend', 'Backend Jest'],
      ['portal', 'Portal Jest'],
      ['storefront', 'Storefront Jest'],
    ];
    var unitFailures: any[] = u
      ? unitRows.reduce(function (acc: any[], pair) {
          var sub = u[pair[0]];
          if (sub && sub.failures && sub.failures.length) {
            sub.failures.forEach(function (f) { acc.push({ part: pair[0], file: f.file, tests: f.tests, message: f.message }); });
          }
          return acc;
        }, [] as any[])
      : [];
    var unitBody = pane('Thiết lập lần chạy',
      '<div class="fgrid">' +
        fld('Phạm vi', '<select id="autoUnitTarget"><option value="all" selected>Toàn bộ dự án PACX (Backend + Portal + Storefront)</option><option value="backend">Chỉ PACX Backend (Jest)</option><option value="portal">Chỉ PACX Portal (Jest)</option><option value="storefront">Chỉ PACX Storefront (Jest)</option></select>') +
        fld('Lọc file test', '<input type="text" id="autoUnitScope" placeholder="vd: order|cart|auth">', { hint: 'Để trống để chạy tất cả trong S:\\JOB\\PACX\\PACX' }) +
      '</div>' +
      '<div class="fact"><button type="button" class="btn primary" data-autostart="unit"' + dis(uBusy) + '>' + IC.play + (uBusy ? 'Đang chạy...' : 'Chạy Unit Test PACX') + '</button></div>') +
      pane('Kết quả lần chạy gần nhất', u
        ? '<div class="stats">' +
            stat('Kết quả', u.overall, '', statusClass(u.overall)) +
            stat('Pass', u.summary.passed, '', 'is-pass') +
            stat('Fail', u.summary.failed, '', u.summary.failed ? 'is-fail' : '') +
            stat('Skip', u.summary.skipped) +
            stat('Thời lượng', ((u.summary.durationMs || 0) / 1000).toFixed(1) + 's') +
          '</div>' +
          '<dl class="kv">' +
            unitRows.map(function (pair) {
              var sub = u[pair[0]];
              if (!sub) return '';
              return '<dt>' + esc(pair[1]) + '</dt><dd>' + pill(sub.status) + ' ' +
                esc((sub.suitesPassed || 0) + ' suite pass, ' + (sub.suitesSkipped || 0) + ' bỏ qua, ' + (sub.suitesFailed || 0) + ' lỗi (' + (sub.passed || 0) + ' pass / ' + (sub.failed || 0) + ' fail)') +
                (sub.dbSkippedReason ? '<div class="small muted">' + esc(sub.dbSkippedReason) + '</div>' : '') +
                '</dd>';
            }).join('') +
          '</dl>' +
          (unitFailures.length ? '<details><summary class="small">' + unitFailures.length + ' suite lỗi</summary><ul class="reasons">' + unitFailures.slice(0, 12).map(function (f) { return '<li><code>' + esc(f.part + '/' + f.file) + '</code>: ' + esc((f.tests || []).join(', ') || f.message) + '</li>'; }).join('') + '</ul></details>' : '') +
          updated(u.endedAt, '', 'unit')
        : '<div class="empty">Chưa chạy Unit Test qua dashboard.</div>');

    /* ----- API ----- */
    var apiBody = pane('Thiết lập lần chạy',
      '<div class="fgrid">' + fld('Site', '<select id="autoApiSite">' + siteOpts(['SG', 'MY', 'TH', 'PH', 'ALL'], 'SG') + '</select>') + '</div>' +
      '<div class="fact"><button type="button" class="btn primary" data-autostart="api"' + dis(aBusy) + '>' + IC.play + (aBusy ? 'Đang chạy...' : 'Chạy API Test') + '</button></div>') +
      pane('Kết quả lần chạy gần nhất', a
        ? '<div class="stats">' +
            stat('Kết quả', a.overall, '', statusClass(a.overall)) +
            stat('API checks', (a.summary.checksPassed || 0) + '/' + (a.summary.checksTotal || 0), 'kiểm tra đạt') +
            stat('Site', a.site) +
          '</div>' +
          (a.error ? '<div class="banner is-bad">' + IC.alert + '<div class="grow small">' + esc(a.error) + '</div></div>' : '') +
          ((a.sites || []).length ? tbl(['Site', 'Kết quả', 'API checks', 'Ghi chú'], a.sites.map(function (x) { return '<tr><td><b>' + esc(x.site) + '</b></td><td>' + pill(x.status) + '</td><td class="num">' + esc(x.checksPassed + '/' + x.checksTotal) + '</td><td class="small">' + esc(x.reason || '-') + '</td></tr>'; })) : '') +
          updated(a.endedAt, '', 'api')
        : '<div class="empty">Chưa chạy API Test riêng lẻ.</div>');

    /* ----- Performance ----- */
    var perfIns = [];
    if (pf && pf.insights) {
      var ins = pf.insights;
      if (ins.maxSafeConcurrency != null) perfIns.push(stat('Ngưỡng an toàn', ins.maxSafeConcurrency + ' VU'));
      if (ins.breakingPointConcurrency != null) perfIns.push(stat('Điểm gãy', ins.breakingPointConcurrency + ' VU', '', 'is-fail'));
      if (ins.recoveryOk != null) perfIns.push(stat('Hồi phục sau Spike', ins.recoveryOk ? 'Ổn' : 'Chậm/Lỗi', '', ins.recoveryOk ? 'is-pass' : 'is-fail'));
      if (ins.latencyDriftPct != null) perfIns.push(stat('Trượt latency', (ins.latencyDriftPct > 0 ? '+' : '') + ins.latencyDriftPct + '%', ins.leakSuspected ? 'nghi rò rỉ bộ nhớ' : 'đầu so với cuối lần chạy', ins.leakSuspected ? 'is-waiting' : ''));
    }
    var perfBody = pane('Thiết lập lần chạy',
      '<div class="fgrid">' +
        fld('Kiểu test', '<select id="autoPerfMode"><option value="load">Load: tải ổn định</option><option value="stress">Stress: tăng dần tìm điểm gãy</option><option value="spike">Spike: đột biến và hồi phục</option><option value="soak">Soak: chạy lâu tìm rò rỉ</option><option value="baseline">Baseline: đo mức chuẩn</option></select>') +
        fld('Mục tiêu', '<select id="autoPerfTarget"><option value="api-public">API công khai (khuyên dùng)</option><option value="mixed">Trộn Web + API + Portal</option><option value="storefront">Storefront (web)</option><option value="portal">Admin Portal</option></select>') +
        fld('Site', '<select id="autoPerfSite">' + siteOpts(SITES, 'SG') + '</select>') +
        fld('VU', '<input type="number" id="autoPerfConc" min="1" max="100" value="10">', { hint: '1 đến 100' }) +
        fld('Thời gian', '<input type="number" id="autoPerfDur" min="2" max="600" value="15">', { hint: 'giây, 2 đến 600' }) +
        fld('SLA p95', '<input type="number" id="autoPerfSla" min="200" max="30000" step="100" placeholder="Tự động">', { hint: 'ms, để trống = tự động' }) +
        fld('URL tuỳ chọn', '<input type="text" id="autoPerfUrl" placeholder="https://www.sg.net/api/... (nhiều URL cách nhau dấu phẩy)">', { wide: true, hint: 'Chỉ chấp nhận URL staging (.sg.net) hoặc localhost' }) +
      '</div>' +
      '<div class="fact"><button type="button" class="btn primary" data-autostart="perf"' + dis(pBusy) + '>' + IC.play + (pBusy ? esc(st.perf && st.perf.phase ? 'Đang chạy ' + st.perf.phase + '...' : 'Đang test tải...') : 'Chạy test chịu tải') + '</button></div>') +
      pane('Kết quả lần chạy gần nhất', pf
        ? '<div class="chips" style="margin-bottom:10px">' + pill(pf.overall) + '<span class="chip">' + esc(String(pf.mode || '').toUpperCase()) + '</span>' + (pf.targetKind ? '<span class="chip">' + esc(pf.targetKind) + '</span>' : '') + '<span class="chip">' + esc(pf.site || '') + '</span></div>' +
          '<div class="stats">' +
            stat('Tổng request', pf.summary.totalRequests, esc(pf.summary.okCount + ' thành công')) +
            stat('RPS TB', pf.summary.avgRps, 'đỉnh ' + esc(pf.summary.peakRps)) +
            stat('p95', pf.summary.worstP95Ms + 'ms', pf.insights && pf.insights.slaFailMs ? 'SLA &lt; ' + esc(pf.insights.slaFailMs) + 'ms' : '') +
            stat('p99', pf.summary.worstP99Ms + 'ms') +
            stat('Lỗi', pf.summary.errorRatePct + '%', '', Number(pf.summary.errorRatePct) > 0 ? 'is-fail' : 'is-pass') +
          '</div>' +
          (perfIns.length ? '<div class="stats">' + perfIns.join('') + '</div>' : '') +
          (pf.stages && pf.stages.length ? tbl(['Giai đoạn', 'VU', 'Reqs', 'RPS', 'p50', 'p95', 'p99', 'Err%'], pf.stages.map(function (sg) { return '<tr><td>' + esc(sg.label || (sg.concurrency + ' VU')) + '</td><td class="num">' + sg.concurrency + '</td><td class="num">' + sg.totalRequests + '</td><td class="num">' + sg.rps + '</td><td class="num">' + sg.p50Ms + 'ms</td><td class="num">' + sg.p95Ms + 'ms</td><td class="num">' + (sg.p99Ms != null ? sg.p99Ms + 'ms' : '-') + '</td><td class="num">' + sg.errorRatePct + '%</td></tr>'; })) : '') +
          (pf.byEndpoint && pf.byEndpoint.length ? '<details><summary class="small">Chi tiết ' + pf.byEndpoint.length + ' endpoint</summary>' + tbl(['Endpoint', 'Reqs', 'Err%', 'Worst p95'], pf.byEndpoint.map(function (ep) { return '<tr><td><code>' + esc(ep.url.replace(/^https?:\/\/[^/]+/, '')) + '</code></td><td class="num">' + ep.totalRequests + '</td><td class="num">' + ep.errorRatePct + '%</td><td class="num">' + ep.worstP95Ms + 'ms</td></tr>'; })) + '</details>' : '') +
          glossFor(['VU', 'RPS', 'p50', 'p95', 'p99', 'Err%', 'SLA', 'Kiểu test']) +
          updated(pf.endedAt, 'Chỉ chạy trên Staging/Local', 'perf')
        : '<div class="empty">Chưa có kết quả kiểm thử chịu tải.</div>');

    /* ----- Security ----- */
    var secBody = pane('Thiết lập lần chạy',
      '<div class="fgrid">' +
        fld('Site', '<select id="autoSecSite">' + siteOpts(SITES, 'SG') + '</select>') +
        fld('Phạm vi audit AI', '<input type="text" id="autoSecScope" placeholder="vd: auth, xinvoice, webhook">', { hint: 'Chỉ dùng cho audit AI' }) +
      '</div>' +
      '<div class="fact"><button type="button" class="btn" data-autostart="security"' + dis(sBusy) + '>' + IC.play + (sBusy ? 'Đang quét...' : 'Quét Headers + CORS (0 token)') + '</button>' +
      '<button type="button" class="btn primary" data-autostart="security-ai"' + dis(saBusy) + '>' + IC.play + (saBusy ? 'Đang audit...' : 'Audit sâu bằng AI') + '</button></div>') +
      pane('Kết quả lần chạy gần nhất', (sc || sa)
        ? (sc ? '<div class="stats">' +
              stat('Kết quả', sc.overall === 'WARN' ? 'CẢNH BÁO' : sc.overall, 'quét Headers + CORS', statusClass(sc.overall === 'WARN' ? 'WAITING' : sc.overall)) +
              stat('High', sc.summary.high, '', sc.summary.high ? 'is-fail' : '') +
              stat('Medium', sc.summary.medium, '', sc.summary.medium ? 'is-waiting' : '') +
              stat('Low', sc.summary.low) +
            '</div>' +
            (sc.findings && sc.findings.length ? '<details><summary class="small">Xem ' + sc.findings.length + ' phát hiện</summary><ul class="reasons">' + sc.findings.slice(0, 10).map(function (f) { return '<li><b>[' + esc(f.severity) + ']</b> ' + esc(f.title) + ' <span class="muted">(' + esc(f.target) + ')</span></li>'; }).join('') + '</ul></details>' : '<div class="small muted">Headers và CORS ổn trên các URL đã quét.</div>') +
            updated(sc.endedAt, sc.cloudflareSkillReady ? 'Skill audit AI sẵn sàng' : 'Thiếu skill audit AI', 'security') : '') +
          (sa ? '<div class="stats" style="margin-top:10px">' +
              stat('Audit AI', sa.overall, '', statusClass(sa.overall)) +
              stat('Critical', sa.counts.critical, '', sa.counts.critical ? 'is-fail' : '') +
              stat('High', sa.counts.high, '', sa.counts.high ? 'is-fail' : '') +
              stat('Medium', sa.counts.medium) +
            '</div><div class="small muted">Validator: ' + (sa.validatorOk ? 'OK' : 'lỗi') + ' · báo cáo <code>' + esc(sa.outDir) + '</code></div>' + updated(sa.endedAt) : '')
        : '<div class="empty">Chưa chạy quét bảo mật.</div>');

    var sch = auto.schedule || { enabled: false, days: [1, 2, 3, 4, 5], startHour: 8, endHour: 18, utcOffsetHours: 7, intervalMinutes: 240, site: 'SG', suites: ['unit', 'api', 'security'] };
    var schSt = auto.scheduleState || null;
    var mt = auto.mongoTest || null;
    var dayNames = [[1, 'T2'], [2, 'T3'], [3, 'T4'], [4, 'T5'], [5, 'T6'], [6, 'T7'], [0, 'CN']];
    var suiteNames = [['unit', 'Unit Test'], ['api', 'API Test'], ['security', 'Security Headers'], ['perf', 'Load nhẹ']];
    var tun = mt && mt.tunnel;
    var tunList = mt && Array.isArray(mt.tunnels) && mt.tunnels.length
      ? mt.tunnels
      : (tun && tun.configured ? [{ id: 'sg', label: 'DB SG', localHost: '127.0.0.1', localPort: tun.localPort, active: tun.active }] : []);
    var anyTunClosed = tunList.some(function (t) { return !t.active; });
    var tunAllBtn = tunList.length && anyTunClosed
      ? ' ' + actBtn({ action: 'open-mongo-tunnel', site: 'ALL' }, 'Mở tất cả SSH (' + tunList.map(function (t) { return String(t.id || '').toUpperCase(); }).join('/') + ')', '', '', '', 'Mở song song các SSH tunnel local để Compass / Unit Test / MCP dùng chung không block nhau')
      : '';
    var tunListHtml = tunList.length
      ? '<div class="small" style="margin-top:6px;display:flex;flex-wrap:wrap;align-items:center;gap:6px"><b>SSH Tunnel dùng chung (Compass · Test · MCP):</b> ' +
        tunList.map(function (t) {
          var hostPort = (t.localHost || '127.0.0.1') + ':' + t.localPort;
          var label = (t.label || String(t.id || '').toUpperCase()) + ' ' + hostPort;
          return '<span style="display:inline-flex;align-items:center;gap:4px">' +
            pill(t.active ? 'PASS' : 'WARN', label + (t.active ? ' ONLINE' : ' ĐÓNG')) +
            copyBtn(hostPort, 'Copy ' + hostPort) +
            (!t.active ? actBtn({ action: 'open-mongo-tunnel', site: t.id }, 'Mở', '', '', '', 'Mở SSH tunnel ' + label) : '') +
            '</span>';
        }).join('') +
        '<span class="muted">· Trong MongoDB Compass <b>tắt SSH</b> và trỏ thẳng Hostname:Port local ở trên để kết nối nhiều DB cùng lúc không block nhau.</span></div>'
      : '';
    var mongoHtml = mt
      ? '<div class="banner' + (mt.status === 'usable' ? '' : mt.status === 'refused' ? ' is-bad' : ' is-warn') + '" style="margin-bottom:10px"><div class="grow"><b>MONGODB_TEST_URL (Backend DB Tests):</b> ' +
        pill(mt.status === 'usable' ? 'PASS' : mt.status === 'refused' ? 'FAIL' : 'WAITING', mt.status === 'usable' ? 'Hợp lệ (' + mt.database + ')' : mt.status === 'refused' ? 'Bị từ chối' : 'Chưa cấu hình (đang skip DB)') +
        tunAllBtn +
        ' <span class="small muted">' + esc(mt.reason) + '</span>' +
        (mt.status !== 'usable' ? '<div class="small muted" style="margin-top:4px">Thêm 1 dòng vào <code>backend/.env</code> (DB tên kết thúc bằng <code>-test</code>): <code>MONGODB_TEST_URL=mongodb://127.0.0.1:27018/pi-ecom-test</code> ' + copyBtn('MONGODB_TEST_URL=mongodb://127.0.0.1:27018/pi-ecom-test', 'Copy mẫu') + '</div>' : '<div class="small muted" style="margin-top:4px">Đã cấu hình &amp; ẩn thông tin kết nối.' + (tun && tun.configured ? ' · Unit Test tự bật SSH tunnel khi chạy' : '') + '</div>') +
        tunListHtml +
        '</div></div>'
      : '';
    var schedHtml = '<div class="fgrid">' +
      fld('Tự chạy', '<span class="fchk"><input type="checkbox" id="autoSchedEn"' + (sch.enabled ? ' checked' : '') + '> Bật trong giờ làm việc</span>', { group: true }) +
      fld('Ngày chạy', '<span class="fchk">' + dayNames.map(function (d) { return '<label><input type="checkbox" class="auto-sch-day" value="' + d[0] + '"' + ((sch.days || []).indexOf(d[0]) >= 0 ? ' checked' : '') + '>' + d[1] + '</label>'; }).join('') + '</span>', { group: true, wide: true }) +
      fld('Từ giờ', '<input type="number" id="autoSchedStart" min="0" max="23" value="' + esc(sch.startHour) + '">') +
      fld('Đến giờ', '<input type="number" id="autoSchedEnd" min="1" max="24" value="' + esc(sch.endHour) + '">') +
      fld('Lặp lại mỗi', '<input type="number" id="autoSchedInt" min="15" max="1440" value="' + esc(sch.intervalMinutes) + '">', { hint: 'phút' }) +
      fld('Site', '<select id="autoSchedSite">' + ['SG', 'MY', 'TH', 'PH', 'ALL'].map(function (s) { return '<option value="' + s + '"' + (sch.site === s ? ' selected' : '') + '>' + (s === 'ALL' ? 'Cả 4 site' : s) + '</option>'; }).join('') + '</select>') +
      fld('Bộ chạy', '<span class="fchk">' + suiteNames.map(function (s) { return '<label><input type="checkbox" class="auto-sch-suite" value="' + s[0] + '"' + ((sch.suites || []).indexOf(s[0]) >= 0 ? ' checked' : '') + '>' + s[1] + '</label>'; }).join('') + '</span>', { group: true, wide: true, hint: 'Đều chạy 0 token' }) +
      '</div>' +
      '<div class="fact"><button type="button" class="btn ok" id="btnSaveAutoSched"' + (S && S.canAct ? '' : ' disabled') + '>' + IC.check + 'Lưu lịch chạy</button></div>' +
      '<div class="pane-foot">Mặc định lấy từ <code>config/bot.json</code> (UTC+' + esc(sch.utcOffsetHours) + '). ' + (schSt && schSt.lastRunAt ? 'Lần tự chạy gần nhất: <b>' + esc(fmt(schSt.lastRunAt)) + '</b> (' + esc((schSt.suites || []).join(', ')) + ').' : 'Chưa có lượt tự chạy nào.') + '</div>';

    var minorHtml = (function () {
      var mi = (R && R.minorIssue) || {};
      var miBusy = Boolean(mi.running);
      var cnt = mi.counts || { total: 0, high: 0, medium: 0, low: 0 };
      var defTab = mi.tabName || 'minor issue';
      var formHtml = pane('Thiết lập lần quét',
        '<div class="fgrid">' +
          fld('Site', '<select id="minorScanSites"><option value="SG,MY,TH,PH">Cả 4 site</option><option value="SG,MY,PH">SG, MY, PH</option><option value="SG">Chỉ SG</option></select>') +
          fld('Độ sâu quét', '<select id="minorScanMode"><option value="deep-safe">Sâu: mã nguồn + mọi route/tab + mobile + API</option><option value="deep-full">Tối đa: thêm tạo tài khoản và mua hàng E2E</option><option value="crawl-only">Giao diện, route, static và bảo mật (không E2E)</option><option value="static-only">Chỉ mã nguồn và i18n (nhanh nhất)</option></select>', { wide: true }) +
          fld('Ghi kết quả', '<span class="fchk"><input type="checkbox" id="minorWriteSheet" checked> Ghi lên Google Sheet tab <code>' + esc(defTab) + '</code></span>', { group: true, wide: true }) +
        '</div>' +
        '<div class="fact"><button type="button" class="btn primary" id="btnMinorIssueScan"' + dis(miBusy) + '>' + IC.play + (miBusy ? 'Đang quét...' : 'Bắt đầu quét') + '</button></div>');
      var liveBanner = miBusy
        ? '<div class="banner" style="margin-bottom:8px"><div class="grow"><b>Đang quét:</b> ' + esc(mi.phase || 'Khởi động...') + (mi.partialCount != null ? ' · Tạm ghi nhận <b>' + esc(mi.partialCount) + '</b> vấn đề' : '') + '</div></div>'
        : '';
      var statusLine = mi.endedAt
        ? '<div class="stats">' +
            stat('Tổng vấn đề', cnt.total || 0, '', cnt.total ? 'is-waiting' : 'is-pass') +
            stat('High', cnt.high || 0, '', cnt.high ? 'is-fail' : '') +
            stat('Medium', cnt.medium || 0, '', cnt.medium ? 'is-waiting' : '') +
            stat('Low', cnt.low || 0) +
          '</div>' +
          '<div class="pane-foot">Sheet tab <code>' + esc(defTab) + '</code>: ' + esc(mi.sheetStatus || '-') + ' · quét lúc ' + esc(fmt(mi.endedAt)) + (mi.tabUrl ? ' · <a href="' + esc(mi.tabUrl) + '" target="_blank" rel="noopener">Mở Sheet</a>' : '') + '</div>' +
          (mi.error ? '<div class="small" style="color:var(--px-fail);margin-bottom:6px">' + esc(mi.error) + '</div>' : '') +
          (mi.issues && mi.issues.length
            ? '<details><summary class="small">Xem ' + mi.issues.length + ' vấn đề (High trước)</summary>' + tbl(['Severity', 'Site', 'Process', 'Mô tả lỗi', 'Bằng chứng'], mi.issues.slice().sort(function (a, b) { var r = { Critical: 0, High: 1, Medium: 2, Low: 3 }; return (r[a.severity] == null ? 4 : r[a.severity]) - (r[b.severity] == null ? 4 : r[b.severity]); }).slice(0, 50).map(function (it) {
                return '<tr><td>' + pill(it.severity === 'High' || it.severity === 'Critical' ? 'FAIL' : it.severity === 'Medium' ? 'WARN' : 'WAITING', it.severity) + '</td><td>' + esc(it.site || '-') + '</td><td>' + esc(it.process || '-') + '</td><td><b>' + esc(it.title) + '</b><div class="small muted">' + esc(it.actual) + '</div></td><td class="small">' + (it.proof ? '<code>' + esc(it.proof) + '</code>' : '-') + '</td></tr>';
              })) + '</details>'
            : '<div class="small muted">Lượt quét lúc ' + esc(fmt(mi.endedAt)) + ' không ghi nhận lỗi nào.</div>')
        : (!miBusy ? '<div class="empty">Chưa quét sâu toàn dự án. Bấm nút trên để Playwright + Source + Security + Flows tự moi từng route/tab &amp; xuất ra tab <code>' + esc(defTab) + '</code> trên Google Sheet.</div>' : '');
      return card('Quét lỗi toàn dự án', formHtml + pane('Kết quả lần quét gần nhất', liveBanner + (statusLine || '')), { sub: 'Mã nguồn, mọi trang Storefront/Portal, mobile, bảo mật, luồng chính → Google Sheet' });
    })();

    var rollupHtml = (function () {
      var ru = auto.rollup;
      if (!ru || !ru.rows) return '';
      var vp = function (v) { return pill(v === 'WARN' ? 'WAITING' : v === 'NONE' ? 'SKIPPED' : v, v === 'WARN' ? 'CẢNH BÁO' : v === 'NONE' ? 'CHƯA CHẠY' : v); };
      var c = ru.counts || {};
      var head = '<div class="chips" style="margin-bottom:8px">' + vp(ru.overall) +
        '<span class="chip">' + esc((c.pass || 0) + ' đạt · ' + (c.warn || 0) + ' cảnh báo · ' + (c.fail || 0) + ' lỗi · ' + (c.blocked || 0) + ' bị chặn · ' + (c.none || 0) + ' chưa chạy') + '</span>' +
        (c.stale ? '<span class="chip">' + esc(c.stale + ' bộ dữ liệu cũ hơn 3 ngày') + '</span>' : '') + '</div>';
      var body = tbl(['Bộ test', 'Kết quả', 'Tóm tắt', 'Vấn đề cần xử lý', 'Cập nhật'], ru.rows.map(function (r) {
        return '<tr><td><b>' + esc(r.label) + '</b></td><td>' + vp(r.verdict) + '</td><td class="small">' + esc(r.headline) + '</td><td class="small">' +
          (r.problems.length ? '<ul class="reasons">' + r.problems.map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') + '</ul>' : '<span class="muted">-</span>') +
          '</td><td class="small muted">' + (r.endedAt ? esc(ago(r.endedAt)) + (r.stale ? ' ' + pill('WAITING', 'cũ') : '') : '-') + '</td></tr>';
      }));
      return card('Báo cáo tổng hợp Automation', head + body, { sub: 'Unit · API · Chịu tải · Security (kết quả lần chạy gần nhất)' });
    })();

    var taskHtml = (function () {
      var TS = (R && R.taskSpecs) || [];
      var vmap = { passed: 'PASS', failed: 'FAIL', blocked: 'BLOCKED', skipped: 'SKIPPED' };
      if (!TS.length) return card('Script test riêng theo task', '<div class="empty">Chưa có task nào có thư mục script <code>tests/tasks/&lt;ID&gt;</code>.</div>', { sub: 'tools/pipeline/qa-repo' });
      var body = TS.map(function (t) {
        var rp = t.report, c = rp && rp.counts;
        var head = '<div class="task-h"><h3>Task #' + esc(t.id) + '</h3>' + (c ? pill(c.failed ? 'FAIL' : c.blocked ? 'BLOCKED' : 'PASS') : pill('SKIPPED', 'Chưa chạy')) +
          '<span class="small muted">' + esc((rp && rp.sites && rp.sites.length ? 'Site ' + rp.sites.join(', ') + ' · ' : '') + (t.lastRunAt ? ago(t.lastRunAt) : '')) + '</span></div>' +
          (c ? '<div class="stats">' +
            stat('Pass', c.passed + '/' + c.total, '', 'is-pass') +
            stat('Fail', c.failed, '', c.failed ? 'is-fail' : '') +
            stat('Blocked', c.blocked, '', c.blocked ? 'is-blocked' : '') +
            stat('Skip', c.skipped) +
            stat('Case trong script', t.caseCount, t.notRun ? esc(t.notRun + ' chưa có trong report') : '') +
          '</div>' : '');
        var fails = rp ? rp.rows.filter(function (r) { return r.verdict === 'failed' || r.verdict === 'blocked'; }) : [];
        var failHtml = fails.length ? '<div class="banner is-bad" style="margin-bottom:8px">' + IC.alert + '<div class="grow"><b>' + fails.length + ' case cần xử lý:</b><ul class="reasons">' + fails.slice(0, 10).map(function (r) { return '<li><b>' + esc(r.tc + ' ' + r.site) + '</b> (' + esc(r.verdict) + '): ' + esc(r.note || r.title) + '</li>'; }).join('') + '</ul></div></div>' : '';
        var table = rp && rp.rows.length ? '<details' + (fails.length ? ' open' : '') + '><summary class="small">Báo cáo đầy đủ ' + rp.rows.length + ' case' + (rp.updated ? ' · ' + esc(rp.updated) : '') + '</summary>' +
          tbl(['Case', 'Site', 'Nội dung', 'Kết quả', 'Bằng chứng', 'Ghi chú'], rp.rows.map(function (r) { return '<tr><td><b>' + esc(r.tc) + '</b></td><td>' + esc(r.site) + '</td><td class="small">' + esc(r.title) + '</td><td>' + pill(vmap[r.verdict] || r.status, (vmap[r.verdict] || r.status)) + '</td><td class="small">' + esc(r.evidence || '-') + '</td><td class="small">' + esc(r.note || '-') + '</td></tr>'; })) + '</details>' : '';
        var hist = t.history && t.history.length ? '<details><summary class="small">Lịch sử ' + t.history.length + ' lần chạy</summary>' + tbl(['Lúc', 'Chế độ', 'Site', 'Pass', 'Fail', 'Blocked', 'Skip', 'Thời gian'], t.history.slice(0, 10).map(function (h) { var k = h.counts || {}; return '<tr><td class="small">' + esc(fmt(h.at)) + '</td><td class="small">' + esc(h.mode) + '</td><td class="small">' + esc((h.sites || []).join(',')) + '</td><td class="num">' + esc(k.passed != null ? k.passed : '-') + '</td><td class="num">' + esc(k.failed != null ? k.failed : '-') + '</td><td class="num">' + esc(k.blocked != null ? k.blocked : '-') + '</td><td class="num">' + esc(k.skipped != null ? k.skipped : '-') + '</td><td class="small">' + esc(((h.durationMs || 0) / 1000).toFixed(0) + 's') + (h.error ? ' · ' + esc(h.error) : '') + '</td></tr>'; })) + '</details>' : '';
        return '<div class="task-spec-block">' + head + failHtml + table + hist + '<div class="pane-foot">File báo cáo: <code>' + esc(t.reportPath) + '</code></div></div>';
      }).join('');
      return card('Script test riêng theo task', body, { sub: 'tests/tasks/&lt;ID&gt; · node tools/run-task-spec.js · 0 token' });
    })();

    var taskRunHtml = (function () {
      var TS = (R && R.taskSpecs) || [];
      var anyBusy = TS.some(function (t) { return t.running; });
      if (!TS.length) return card('Chạy script test của task', '<div class="empty">Chưa có task nào có thư mục script <code>tests/tasks/&lt;ID&gt;</code>.</div>', { sub: 'tools/pipeline/qa-repo' });
      var form = pane('Thiết lập lần chạy',
        '<div class="fgrid">' +
          fld('Task', '<select id="taskRunId">' + TS.map(function (t) { return '<option value="' + esc(t.id) + '">#' + esc(t.id) + ' (' + esc(t.caseCount) + ' case)</option>'; }).join('') + '</select>') +
          fld('Site', '<input type="text" id="taskRunSites" value="SG">', { hint: 'SG, MY, TH, PH, cách nhau dấu phẩy' }) +
          fld('Tuỳ chọn', '<span class="fchk"><label><input type="checkbox" class="task-opt" data-opt="noEvidence" checked> Không lưu bằng chứng</label><label><input type="checkbox" class="task-opt" data-opt="retest"> Retest</label><label><input type="checkbox" class="task-opt" data-opt="live"> Live (Chrome PACX-QA đã đăng nhập)</label></span>', { group: true, wide: true }) +
        '</div>' +
        '<div class="fact"><button type="button" class="btn primary" id="btnTaskRun"' + dis(anyBusy) + '>' + IC.play + (anyBusy ? 'Đang chạy...' : 'Chạy script') + '</button><a class="btn sm" href="#cleanup">' + IC.trash + 'Dọn script ở mục Dọn dẹp →</a></div>' +
        '<div class="pane-foot">Cần VPN công ty. Kết quả hiện ở mục <a href="#report">Báo cáo</a>. Lần chạy chỉ gặp lỗi kết nối staging sẽ không ghi đè báo cáo trước.</div>');
      return card('Chạy script test của task', form, { sub: 'node tools/run-task-spec.js · 0 token' });
    })();

    var glossCard = fold('Từ điển chỉ số (VU, RPS, p95, SLA...)', '<div class="gloss"><dl>' + Object.keys(GLOSS).map(function (k) { return '<dt>' + esc(k) + '</dt><dd>' + esc(GLOSS[k]) + '</dd>'; }).join('') + '</dl></div>', { summary: 'Rê chuột dấu ? hoặc bấm để xem' });
    var fb = S && S.companions && S.companions.firebaseDb;
    var fbHtml = fb
      ? '<div class="banner' + (fb.configured ? '' : ' is-warn') + '" style="margin-bottom:10px"><div class="grow"><b>Firebase Cloud Firestore (DB Realtime riêng):</b> ' +
        pill(fb.configured ? 'PASS' : 'WAITING', fb.configured ? 'Đã kết nối (' + fb.projectId + ')' : fb.authMode === 'firebase-auth-pending' ? 'Đã nhận project (' + fb.projectId + ') — thiếu user Auth' : 'Chưa cấu hình') +
        (fb.configured
          ? ' ' + actBtn({ action: 'db-sync' }, 'Đồng bộ Firebase ngay', 'sm primary', '', IC.refresh, 'Đẩy toàn bộ state task, automation, minor issue lên Cloud Firestore') +
            '<div class="small muted" style="margin-top:4px">Tự động sync realtime mỗi khi task / automation thay đổi (' + esc(fb.authMode === 'firebase-auth' ? 'Firebase Auth' : 'Service Account') + ').' + (fb.lastSyncAt ? ' Lần đồng bộ gần nhất: <b>' + esc(fmt(fb.lastSyncAt)) + '</b> (' + esc(fb.lastCollection || 'full') + (fb.totalSyncedDocs ? ', ' + esc(fb.totalSyncedDocs) + ' docs' : '') + ').' : '') + (fb.lastError ? ' <span style="color:var(--px-fail)">Lỗi: ' + esc(fb.lastError) + '</span>' : '') + '</div>'
          : fb.authMode === 'firebase-auth-pending'
            ? '<div class="small muted" style="margin-top:4px">Đã gắn Web Config <code>' + esc(fb.projectId) + '</code>. Tạo 1 user bot trong Firebase Authentication (Email/Password) rồi điền <code>botEmail</code> &amp; <code>botPassword</code> vào <code>config/firebase-web.json</code>, sau đó chạy <code>node bot.mjs db push</code>.</div>'
            : '<div class="small muted" style="margin-top:4px">Lưu Service Account vào <code>config/firebase-sa.json</code> hoặc Web Config + Auth vào <code>config/firebase-web.json</code> rồi chạy <code>node bot.mjs db push</code>.</div>') +
        '</div></div>'
      : '';
    var gb = S && S.companions && S.companions.gitBackup;
    var gbHtml = gb
      ? '<div class="banner' + (gb.enabled && (!gb.push || gb.push === 'ok' || gb.push.indexOf('lỗi') < 0) ? '' : ' is-warn') + '" style="margin-bottom:10px"><div class="grow"><b>Git Backup (<code>pacx-bot-data</code> · ' + esc(gb.intervalHours || 6) + 'h/lần):</b> ' +
        pill(gb.enabled ? (gb.lastAt ? 'PASS' : 'WAITING') : 'SKIPPED', gb.enabled ? (gb.lastAt ? 'Tự động (' + gb.intervalHours + 'h)' : 'Chờ lượt đầu') : 'Đã tắt') +
        ' ' + actBtn({ action: 'run-backup' }, 'Backup Git ngay', 'sm', '', IC.refresh, 'Sao lưu file non-secret sang pacx-bot-data & commit/push lên GitHub ngay') +
        '<div class="small muted" style="margin-top:4px">' +
        (gb.lastAt ? 'Lần gần nhất: <b>' + esc(fmt(gb.lastAt)) + '</b> (' + esc(gb.copied != null ? gb.copied + ' file' : '') + (gb.commit ? ', commit <code>' + esc(gb.commit) + '</code>' : '') + (gb.push ? ', push: ' + esc(gb.push) : '') + ').' : 'Chưa chạy bản sao lưu nào tại thư mục hiện tại.') +
        '</div></div></div>'
      : '';
    if (part === 'report') return rollupHtml + taskHtml + glossCard;
    var autoTab = _SH.loadStoredTab ? _SH.loadStoredTab('pacx_auto_tab', ['suites', 'tasks', 'env'], 'suites') : 'suites';
    var autoTabItems = [
      { id: 'suites', label: 'Bộ test & Kết quả (4 Suites)', ico: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 11 3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>' },
      { id: 'tasks', label: 'Script Task & Quét lỗi', ico: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>' },
      { id: 'env', label: 'Lịch & Môi trường', ico: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>' },
    ];
    var autoNav = _SH.subTabs
      ? _SH.subTabs(autoTabItems, autoTab, { attr: 'data-auto-tab', ariaLabel: 'Nhóm Automation', style: 'margin-top:0' })
      : '';
    var paneSuites =
      '<div class="cfgx-pane' + (autoTab === 'suites' ? ' is-active' : '') + '" data-auto-pane="suites" role="tabpanel">' +
        rollupHtml +
        '<div class="auto-suite-grid">' +
          card('Unit Test', unitBody, { sub: 'Jest Backend PACX & QA Bots' }) +
          card('API Test', apiBody, { sub: 'Kiểm tra API qua pacx-auth-bot' }) +
          card('Chịu tải (Performance)', perfBody, { sub: 'Đo tốc độ, SLA p95 & tỉ lệ lỗi trên staging' }) +
          card('Bảo mật (Security)', secBody, { sub: 'Security header, CORS và audit sâu AI' }) +
        '</div>' +
        glossCard +
      '</div>';
    var paneTasks =
      '<div class="cfgx-pane' + (autoTab === 'tasks' ? ' is-active' : '') + '" data-auto-pane="tasks" role="tabpanel">' +
        taskRunHtml + taskHtml + minorHtml +
      '</div>';
    var paneEnv =
      '<div class="cfgx-pane' + (autoTab === 'env' ? ' is-active' : '') + '" data-auto-pane="env" role="tabpanel">' +
        '<div class="auto-suite-grid">' +
          card('Lịch tự chạy 0-token', schedHtml + '<div class="small muted" style="margin-top:8px">Quản lý tập trung mọi lịch (Local &amp; Hosted) tại <a href="#config"><b>Cấu hình &amp; Lịch chạy</b></a>.</div>') +
          card('Cơ sở dữ liệu & Môi trường', fbHtml + gbHtml + (mongoHtml || ''), { sub: 'Cloud Firestore Sync · Git Backup · MONGODB_TEST_URL' }) +
        '</div>' +
      '</div>';
    return autoNav + paneSuites + paneTasks + paneEnv;
  }

  function smokeBaselineHtml(R) {
    var B = R && R.smokeBaseline;
    if (!B || !B.hasData || !B.groups || !B.groups.length) return '';
    var badge = B.confirmedAt
      ? (B.withinBaseline
          ? pill('PASS', 'Đạt Baseline Chuẩn (0 lỗi mới)')
          : pill('FAIL', 'Phát sinh ' + (B.newRegressions || []).length + ' lỗi MỚI ngoài Baseline'))
      : pill('WAITING', 'Chưa chốt Baseline Chuẩn');
    var btns = actBtn({ action: 'save-smoke-baseline' }, B.confirmedAt ? 'Cập nhật Baseline Chuẩn' : 'Xác nhận hiện trạng làm Baseline Chuẩn', 'ok', 'Xác nhận danh sách ' + B.totalNonPass + ' ô đang FAIL/BLOCKED/SKIPPED do hạ tầng & dữ liệu này làm Baseline Chuẩn (các lần chạy sau chỉ báo đỏ nếu phát sinh lỗi MỚI)?', IC.check) +
      (B.confirmedAt ? actBtn({ action: 'clear-smoke-baseline' }, 'Xóa Baseline', 'sm ghost', 'Xóa Baseline Chuẩn đã xác nhận?') : '');
    var newRegHtml = B.confirmedAt && B.newRegressions && B.newRegressions.length
      ? '<div class="banner is-bad" style="margin-bottom:10px">' + IC.alert + '<div class="grow"><b>Phát sinh ' + B.newRegressions.length + ' lỗi MỚI so với Baseline (' + esc(fmt(B.confirmedAt)) + '):</b><ul class="reasons">' + B.newRegressions.slice(0, 8).map(function (r) { return '<li><b>' + esc(r.site + ' ' + flowLabel(r.flow)) + '</b> (' + esc(r.status) + '): ' + esc(r.reason) + '</li>'; }).join('') + '</ul></div></div>'
      : '';
    var rows = B.groups.map(function (g) {
      var listTxt = g.cells.map(function (c) { return c.site + ':' + c.flow; }).slice(0, 8).join(', ') + (g.cells.length > 8 ? ' (+' + (g.cells.length - 8) + ')' : '');
      var stPill = B.confirmedAt && g.baselinedCount === g.count
        ? pill('PASS', 'Đã thuộc Baseline (' + g.count + ')')
        : g.verifiedFailCount
          ? pill('FAIL', g.verifiedFailCount + ' fail · ' + g.count + ' ô')
          : pill('SKIPPED', g.count + ' ô');
      return '<tr><td><b>' + esc(g.label) + '</b><div class="small muted">' + esc(g.sampleReason) + '</div></td><td><code>' + esc(listTxt) + '</code></td><td>' + stPill + '</td></tr>';
    });
    return card('Vì sao Smoke & Regression chưa Pass hết · Baseline Chuẩn', '<div class="filters" style="margin-bottom:8px">' + badge +
      (B.confirmedAt ? '<span class="small muted">Đã chốt ' + esc(fmt(B.confirmedAt)) + ' · ' + esc(B.confirmedCount) + '/' + esc(B.totalNonPass) + ' khớp Baseline' + (B.resolvedCount ? ' · ' + B.resolvedCount + ' ô đã PASS lại' : '') + '</span>' : '<span class="small muted">Gom nhóm nguyên nhân từ lượt chạy ' + esc(fmt(B.generatedAt)) + ' để QA xác nhận đâu là lỗi môi trường / dữ liệu đã biết</span>') +
      '</div>' + newRegHtml + tbl(['Nhóm nguyên nhân thực tế', 'Site / Luồng ảnh hưởng', 'Trạng thái'], rows), { actions: btns });
  }

  function suiteButtons() {
    return actBtn({ action: 'smoke-quick' }, 'Smoke nhanh (4 site)', 'primary', '', IC.play) + actBtn({ action: 'qa-suite', suite: 'regression' }, 'Hồi quy toàn bộ core', '', '', IC.refresh) + actBtn({ action: 'smoke-full' }, 'Full Matrix + Commit Specs', '', '');
  }
  function renderSmoke() {
    var secEl = $('sec-smoke');
    if (secEl && document.activeElement && secEl.contains(document.activeElement) && /^(INPUT|SELECT)$/.test(document.activeElement.tagName)) return;
    var R = S.reports || {}, M = R.authMatrix, SM = R.authSmoke, IM = R.authImpact;
    var CS = (H && H.trello && H.trello.report && H.trello.report.commitSmoke) || R.commitSmoke;
    var smokeTab = _SH.loadStoredTab ? _SH.loadStoredTab('pacx_smoke_tab', ['matrix', 'auth'], 'matrix') : 'matrix';
    var A = H && H.auth;
    var accTotal = A && A.accounts ? A.accounts.length : 0;
    var smokeNav = _SH.subTabs ? _SH.subTabs([
      { id: 'matrix', label: 'Ma trận Smoke & Hồi quy' },
      { id: 'auth', label: 'Vault 2FA & Thẻ thanh toán', badge: accTotal },
    ], smokeTab, { attr: 'data-smoke-tab', ariaLabel: 'Nhóm Staging & Auth', style: 'margin-top:0' }) : '';
    var hasBase = !!(R.smokeBaseline && R.smokeBaseline.hasData && R.smokeBaseline.groups && R.smokeBaseline.groups.length);
    var imStaleDup = M && IM && IM.cells && IM.cells.length >= 40 && M.generatedAt && IM.generatedAt && IM.generatedAt <= M.generatedAt;
    var imMatrixHtml = IM && IM.cells && IM.cells.length
      ? (imStaleDup
          ? '<details style="margin-top:8px"><summary>Xem lại ma trận ' + IM.cells.length + ' ô của lượt impact (' + esc(fmt(IM.generatedAt)) + ' — cũ hơn lượt Hồi quy đầy đủ ở trên)</summary>' + matrixTable(IM.cells, { omitReasons: true }) + apiChecks(IM.cells) + '</details>'
          : matrixTable(IM.cells) + apiChecks(IM.cells))
      : '<div class="empty">Không có luồng nào chạy.</div>';
    var G = R.gatewayIntel;
    var matrixPane =
      smokeBaselineHtml(R) +
      card('Hồi quy đầy đủ (ma trận site x luồng)', M ? '<div class="filters">' + verdictPills(M) + countsLine(M) + '<span class="muted small">lượt ' + esc(fmt(M.generatedAt)) + (M.trigger ? ' · ' + esc(M.trigger) : '') + '</span></div>' + matrixTable(M.cells, { gateways: R.siteGateways, corporate: M.features && M.features.corporate, omitReasons: hasBase }) + apiChecks(M.cells) : '<div class="empty">Chưa có ma trận. Bấm "Hồi quy toàn bộ core" ở trên để chạy.</div>') +
      '<div style="display:grid;gap:10px">' +
        fold('Smoke nhanh gần nhất & Xu hướng PASS / FAIL',
          '<div class="grid grid-2">' + card('Smoke nhanh gần nhất', SM ? '<div class="filters">' + verdictPills(SM) + countsLine(SM) + '<span class="muted small">' + esc(fmt(SM.generatedAt)) + '</span></div>' + matrixTable(SM.cells) : '<div class="empty">Chưa có reports/latest-smoke.json.</div>') +
          card('Xu hướng PASS / FAIL theo site', trendHtml(R.matrixTrend), { sub: 'reports/matrix' }) + '</div>',
          { summary: SM ? (SM.overall || '-') + ' · ' + fmt(SM.generatedAt) : 'chưa có' }) +
        fold('Smoke & Hồi quy theo commit (Git staging)',
          commitRuns(CS),
          { summary: CS ? 'nhánh ' + (CS.branch || 'staging') + ' · ' + String(CS.head || '-').slice(0, 7) : 'chưa có' }) +
        fold('Test theo ảnh hưởng của commit (impact)',
          IM ? '<div class="filters">' + verdictPills(IM) + countsLine(IM) + '<span class="muted small">' + esc(fmt(IM.generatedAt)) + (IM.trigger ? ' · ' + esc(IM.trigger) : '') + '</span></div>' + planHtml(IM.plan, IM.changedFiles) + '<div class="sep"></div>' + imMatrixHtml : '<div class="empty">Chưa có reports/latest-impact.json.</div>',
          { summary: IM ? (IM.overall || '-') + ' · ' + fmt(IM.generatedAt) : 'chưa có' }) +
        fold('Thẻ test so với tài liệu chính thức (Stripe / Xendit)',
          G ? '<div class="chips">' + ['stripe', 'xendit'].map(function (g) { var x = G.gateways[g]; if (!x) return '<span class="chip">' + g + ': chưa kiểm</span>'; return pill(x.status === 'OK' ? 'PASS' : x.status === 'ERROR' ? 'BLOCKED' : 'FAIL', g + ': ' + x.status) + (x.notInDocs ? ' <span class="small muted">' + x.notInDocs + ' thẻ không còn trong tài liệu</span>' : '') + (x.newInDocs ? ' <span class="small muted">' + x.newInDocs + ' thẻ mới</span>' : ''); }).join(' ') + '</div><div class="small muted" style="margin-top:6px">kiểm lúc ' + esc(fmt(G.checkedAt)) + '</div>' : '<div class="empty">Chưa đối chiếu. Bấm Gateway Intel ở tab Vault 2FA.</div>',
          { summary: G ? 'kiểm ' + fmt(G.checkedAt) : 'chưa đối chiếu' }) +
      '</div>';

    var h =
      '<div class="cfgx-hub-head" style="margin-bottom:10px">' +
        '<div><h3>Staging &amp; Auth 2FA</h3><p>Gộp toàn bộ sức khỏe 4 site Staging (SG, MY, TH, PH), ma trận Smoke/Hồi quy, kho mã 2FA TOTP và thẻ thanh toán test.</p></div>' +
        '<div class="cfgx-hub-actions">' + suiteButtons() + '</div>' +
      '</div>' +
      smokeNav +
      '<div class="cfgx-pane' + (smokeTab === 'matrix' ? ' is-active' : '') + '" data-smoke-pane="matrix" role="tabpanel">' + matrixPane + '</div>' +
      '<div class="cfgx-pane' + (smokeTab === 'auth' ? ' is-active' : '') + '" data-smoke-pane="auth" role="tabpanel">' + buildAuthHtml() + '</div>';
    setHTML('sec-smoke', h);
    if (_SH.bindSubTabs) {
      _SH.bindSubTabs(secEl, {
        attr: 'data-smoke-tab',
        paneAttr: 'data-smoke-pane',
        storageKey: 'pacx_smoke_tab',
        onChange: function (id) { if (id === 'auth') { paintTotp(); refreshTotp(true); } },
      });
    }
    if (smokeTab === 'auth') { paintTotp(); refreshTotp(false); }
  }

  function renderAutomation() {
    var secEl = $('sec-automation');
    if (secEl && document.activeElement && secEl.contains(document.activeElement) && /^(INPUT|SELECT)$/.test(document.activeElement.tagName)) return;
    var R = S.reports || {};
    setHTML('sec-automation',
      '<div class="cfgx-hub-head" style="margin-bottom:10px">' +
        '<div><h3>Automation &amp; Báo cáo</h3><p>Chạy test và xem ngay kết quả tại một nơi: Unit, API, Chịu tải, Bảo mật, Script Task và Quét lỗi nhỏ (0 token).</p></div>' +
        '<div class="cfgx-hub-actions">' +
          '<a class="btn sm" href="#config">Quản lý lịch chạy</a>' +
          '<a class="btn sm" href="#smoke">Staging &amp; Auth →</a>' +
        '</div>' +
      '</div>' + automationSuitesHtml(R));
    if (_SH.bindSubTabs) {
      _SH.bindSubTabs(secEl, { attr: 'data-auto-tab', paneAttr: 'data-auto-pane', storageKey: 'pacx_auto_tab' });
    }
  }

  var weeklyReportState: any = { loading: false, data: null, err: '', fetchedAt: 0, editMode: false, customBody: '', sideTab: 'tasks' };

  function loadWeeklyReport(refresh?) {
    if (weeklyReportState.loading) return;
    weeklyReportState.loading = true;
    var url = refresh ? '/api/weekly-report/refresh' : '/api/weekly-report';
    var opts: any = refresh
      ? { method: 'POST', headers: { 'content-type': 'application/json', 'x-pacx-dash': '1' }, body: '{}' }
      : { cache: 'no-store' };
    fetch(url, opts)
      .then(function (r) { return r.json(); })
      .then(function (d) {
        weeklyReportState.loading = false;
        weeklyReportState.fetchedAt = Date.now();
        if (d && d.ok && d.report) {
          weeklyReportState.data = d.report;
          weeklyReportState.customBody = '';
          weeklyReportState.err = '';
          if (refresh) toast('Đã cập nhật Weekly QA Report (' + esc(d.report.week && d.report.week.label || '') + ')');
        } else {
          weeklyReportState.err = (d && d.error) || 'Không tải được Weekly QA Report';
          if (refresh) toast(weeklyReportState.err, true);
        }
        renderWeeklyReport();
      })
      .catch(function (e) {
        weeklyReportState.loading = false;
        weeklyReportState.err = String((e && e.message) || e || 'Lỗi kết nối');
        if (refresh) toast(weeklyReportState.err, true);
        renderWeeklyReport();
      });
  }

  function weeklyReportTasksHtml(list, isDone) {
    if (!list || !list.length) {
      return '<div class="empty">' + (isDone ? 'Chưa có task Done từ Discord trong tuần này.' : 'Không có task In Progress từ Discord.') + '</div>';
    }
    return '<div class="wr-task-group">' + list.map(function (t) {
      var badge = isDone
        ? pill('PASS', 'DONE')
        : (t.failCount > 0 ? pill('FAIL', t.failCount + ' failed') : pill('RUNNING', 'IN PROGRESS'));
      var cls = isDone ? 'is-done' : (t.failCount > 0 ? 'is-warn' : '');
      var sub = (t.notes && t.notes.length)
        ? '<ul class="wr-task-notes">' + t.notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul>'
        : '';
      var srcs = (t.sources && t.sources.length)
        ? t.sources.map(function (s) { return '<span class="chip">' + esc(s) + '</span>'; }).join('')
        : '';
      var sc = t.sheetCheck;
      var sheetChip = '';
      if (sc && !sc.error && sc.totalCases > 0) {
        if (sc.allPassed) {
          sheetChip = '<span class="chip is-ok">Sheet: Đủ ' + esc(sc.passCount) + '/' + esc(sc.totalCases) + ' Pass</span>';
        } else {
          var pParts = [sc.passCount + 'P'];
          if (sc.failCount > 0) pParts.push(sc.failCount + 'F');
          if (sc.blockedCount > 0) pParts.push(sc.blockedCount + 'B');
          if (sc.pendingCount > 0) pParts.push(sc.pendingCount + ' chưa chạy');
          sheetChip = '<span class="chip">' + esc('Sheet: ' + pParts.join(' · ') + ' / ' + sc.totalCases) + '</span>';
        }
      } else if (sc && sc.error) {
        sheetChip = '<span class="chip is-unverified" title="' + esc(sc.error) + '">Sheet: chưa đọc được</span>';
      }
      var sheetLink = t.sheetUrl
        ? '<a class="chip" href="' + esc(t.sheetUrl) + '" target="_blank" rel="noopener">Mở Sheet ↗</a>'
        : '';
      return '<div class="wr-task-item ' + cls + '">' +
        '<div class="wr-task-top">' +
          '<span class="wr-task-title">' + esc(t.displayTitle || t.title || '') + '</span>' +
          '<span style="flex-shrink:0">' + badge + '</span>' +
        '</div>' +
        '<div class="wr-task-meta"><span>Cập nhật: ' + esc(t.updatedDate || '-') + '</span>' + srcs + sheetChip + sheetLink + '</div>' +
        sub +
      '</div>';
    }).join('') + '</div>';
  }

  function weeklyReportEmailPreviewHtml(bodyText) {
    var lines = String(bodyText || '').split(/\r?\n/);
    var html = '';
    var inList = false;
    var inSubList = false;
    var inSig = false;
    function closeLists() {
      if (inSubList) { html += '</ul>'; inSubList = false; }
      if (inList) { html += '</ul>'; inList = false; }
    }
    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i];
      var trimmed = raw.trim();
      if (!inSig && /^Best regards,/i.test(trimmed)) {
        closeLists();
        inSig = true;
        html += '<div class="wr-mail-sig">' + esc(raw);
        continue;
      }
      if (inSig) {
        html += '\n' + esc(raw);
        continue;
      }
      if (!trimmed) {
        closeLists();
        continue;
      }
      if (/^(Done|In Progress|Next Week)$/i.test(trimmed)) {
        closeLists();
        html += '<h4>' + esc(trimmed) + '</h4>';
        continue;
      }
      if (/^\s{4}[-•]\s+/.test(raw) || /^\s{2,}[-•]\s+/.test(raw)) {
        var subTxt = trimmed.replace(/^[-•]\s+/, '');
        if (!inList) { html += '<ul>'; inList = true; }
        if (!inSubList) { html += '<ul>'; inSubList = true; }
        html += '<li>' + esc(subTxt) + '</li>';
        continue;
      }
      if (/^[-•]\s+/.test(trimmed)) {
        if (inSubList) { html += '</ul>'; inSubList = false; }
        if (!inList) { html += '<ul>'; inList = true; }
        html += '<li>' + esc(trimmed.replace(/^[-•]\s+/, '')) + '</li>';
        continue;
      }
      closeLists();
      if (/^Project:/i.test(trimmed)) {
        html += '<p><b>' + esc(trimmed) + '</b></p>';
      } else {
        html += '<p>' + esc(trimmed) + '</p>';
      }
    }
    closeLists();
    if (inSig) html += '</div>';
    return '<div class="wr-mail-body">' + html + '</div>';
  }

  function weeklyReportDiscordMsgsHtml(wr) {
    var list = (wr && wr.discordSignals) || [];
    var foot = '<div class="wr-task-meta" style="margin-top:10px;justify-content:space-between">' +
      '<span>Nguồn: Discord kênh báo cáo QA</span>' +
      '<a class="btn sm ghost" href="#cleanup">' + IC.trash + ' Dọn dẹp tin nhắn Discord →</a>' +
    '</div>';
    if (!list.length) {
      return '<div class="dc-empty">Chưa nhận diện được tin nhắn báo cáo nào trên Discord trong tuần này. Bấm <b>Đồng bộ Discord</b> để quét lại.</div>' + foot;
    }
    return '<div class="wr-msg-list">' + list.map(function (m) {
      var stBadge = m.status === 'done'
        ? pill('PASS', 'DONE')
        : (m.failCount > 0 ? pill('FAIL', m.failCount + ' failed') : pill('RUNNING', 'IN PROGRESS'));
      return '<div class="wr-msg-item">' +
        '<div class="wr-msg-head">' +
          '<span><b>' + esc(m.authorName || 'bot') + '</b> · <span class="dc-time">' + esc(fmt(m.sentAt)) + '</span></span>' +
          stBadge +
        '</div>' +
        '<div class="wr-task-title">' + esc(m.displayTitle || m.rawTitle || '-') + '</div>' +
        '<div class="wr-msg-content">' + esc(m.content || '') + '</div>' +
      '</div>';
    }).join('') + '</div>' + foot;
  }

  function weeklyReportHtml() {
    var stale = !weeklyReportState.fetchedAt || (Date.now() - weeklyReportState.fetchedAt > 5 * 60000);
    var serverNewer = Boolean(S && S.weeklyReportAt && weeklyReportState.data && weeklyReportState.data.generatedAt !== S.weeklyReportAt);
    if ((!weeklyReportState.data || stale || serverNewer) && !weeklyReportState.loading && !weeklyReportState.err) {
      loadWeeklyReport(false);
    }
    var wr = weeklyReportState.data;
    var refreshBtn = '<button class="btn" data-weekly-act="refresh"' + (weeklyReportState.loading ? ' disabled' : '') + '>' + (weeklyReportState.loading ? 'Đang đồng bộ...' : 'Đồng bộ Discord &amp; Sheet') + '</button>';
    if (!wr) {
      var msg = weeklyReportState.err ? '<div class="empty">' + esc(weeklyReportState.err) + '</div>' : '<div class="empty">Đang tổng hợp Weekly QA Report từ Discord...</div>';
      return card('Weekly QA Report', msg, { actions: refreshBtn });
    }
    var doneCount = (wr.doneTasks || []).length;
    var ipCount = (wr.inProgressTasks || []).length;
    var msgCount = (wr.discordSignals && wr.discordSignals.length) || (wr.signals && wr.signals.activityEntriesCount) || 0;
    var weekLbl = (wr.week && wr.week.label) || '-';

    var toolbar = '<div class="wr-toolbar">' +
      '<div class="wr-toolbar-info">' +
        '<span class="wr-week-badge">Tuần ' + esc(weekLbl) + '</span>' +
        (wr.isFridayFinal ? pill('PASS', 'FRIDAY FINAL') : pill('RUNNING', 'LIVE T2–T6')) +
        '<span class="small muted">Cập nhật: ' + esc(fmt(wr.generatedAt)) + '</span>' +
      '</div>' +
      '<div class="wr-toolbar-actions">' +
        refreshBtn +
        '<button class="btn" data-weekly-act="copy-subject">Copy Tiêu đề</button>' +
        '<button class="btn primary" data-weekly-act="copy">Copy Email</button>' +
      '</div>' +
    '</div>';

    var kpis = '<div class="kpis">' +
      kpi('Tuần báo cáo', weekLbl, wr.isFridayFinal ? 'Friday Final (đã chốt)' : 'Live tự động cập nhật', wr.isFridayFinal ? 'is-pass' : 'is-running') +
      kpi('Task Done', String(doneCount), 'Hoàn thành trong tuần', doneCount > 0 ? 'is-pass' : '') +
      kpi('In Progress', String(ipCount), 'Đang theo dõi / retest', ipCount > 0 ? 'is-waiting' : '') +
      kpi('Tin nhắn Discord', String(msgCount), 'Đã nhận diện trong tuần') +
    '</div>';

    var warnHtml = wr.discordSyncWarning
      ? '<div class="banner is-warn">' + IC.alert + '<div class="grow small"><b>Lưu ý đồng bộ Discord:</b> ' + esc(wr.discordSyncWarning) + '</div></div>'
      : '';

    var currentBody = weeklyReportState.customBody || wr.bodyText || '';
    var hasCustom = Boolean(weeklyReportState.customBody && weeklyReportState.customBody !== wr.bodyText);
    var emailModeSeg = '<div class="wr-seg">' +
      '<button type="button" class="wr-seg-btn' + (!weeklyReportState.editMode ? ' is-active' : '') + '" data-weekly-act="mode-preview">Xem trước Email</button>' +
      '<button type="button" class="wr-seg-btn' + (weeklyReportState.editMode ? ' is-active' : '') + '" data-weekly-act="mode-edit">Chỉnh sửa nhanh</button>' +
    '</div>' + (hasCustom ? '<button type="button" class="btn sm ghost" data-weekly-act="reset-edit">Khôi phục mặc định</button>' : '');

    var mailMeta = '<dl class="wr-mail-meta">' +
      '<dt>Tiêu đề</dt><dd><b>' + esc(wr.subject || '') + '</b></dd>' +
      '<dt>Người nhận</dt><dd>' + esc(wr.to || '') + '</dd>' +
      '<dt>Ngày tạo</dt><dd>' + esc(fmt(wr.generatedAt)) + '</dd>' +
    '</dl>';

    var bodyView = weeklyReportState.editMode
      ? '<textarea id="weeklyEmailEditor" class="wr-editor">' + esc(currentBody) + '</textarea>'
      : weeklyReportEmailPreviewHtml(currentBody);

    var emailCard = card('Mẫu Email Weekly QA Report', mailMeta + bodyView, { actions: emailModeSeg });

    var sideTab = weeklyReportState.sideTab === 'messages' ? 'messages' : 'tasks';
    var sideSeg = '<div class="wr-seg">' +
      '<button type="button" class="wr-seg-btn' + (sideTab === 'tasks' ? ' is-active' : '') + '" data-weekly-act="tab-tasks">Task (' + (doneCount + ipCount) + ')</button>' +
      '<button type="button" class="wr-seg-btn' + (sideTab === 'messages' ? ' is-active' : '') + '" data-weekly-act="tab-messages">Tin nhắn Discord (' + msgCount + ')</button>' +
    '</div>';

    var sideContent = sideTab === 'messages'
      ? card('Tin nhắn Discord đã nhận diện', weeklyReportDiscordMsgsHtml(wr), { actions: sideSeg })
      : '<div class="wr-side-col">' +
          card('Done (' + doneCount + ')', weeklyReportTasksHtml(wr.doneTasks, true), { actions: sideSeg }) +
          card('In Progress (' + ipCount + ')', weeklyReportTasksHtml(wr.inProgressTasks, false)) +
        '</div>';

    return toolbar + kpis + warnHtml + '<div class="wr-workspace">' + emailCard + sideContent + '</div>';
  }

  function renderWeeklyReport() {
    setHTML('sec-weekly-report',
      '<div class="cfgx-hub-head" style="margin-bottom:12px"><div><h3>Báo cáo tuần (T2–T6)</h3><p>Tự đồng bộ tin nhắn Discord (45s/lần) và đối chiếu Google Sheet.</p></div></div>' +
      weeklyReportHtml());
  }

  function renderReport() {
    var R = S.reports || {};
    setHTML('sec-report',
      '<div class="cfgx-hub-head" style="margin-bottom:12px">' +
        '<div><h3>Báo cáo kiểm thử</h3><p>Tổng hợp kết quả Unit, API, Chịu tải, Security và script theo task.</p></div>' +
        '<div class="cfgx-hub-actions">' +
          '<a class="btn sm primary" href="#automation">Chạy test (Automation)</a>' +
          '<a class="btn sm" href="#smoke">Smoke / Hồi quy</a>' +
        '</div>' +
      '</div>' + automationSuitesHtml(R, 'report'));
  }

  /* ----- auth ----- */
  var authFilter = { site: 'ALL', q: '' };
  var totp = {}; // key -> {code, remaining, period, at}
  function accountsList() {
    var list = (H && H.auth && H.auth.accounts) || [];
    var q = authFilter.q.toLowerCase();
    return list.filter(function (a) {
      if (authFilter.site !== 'ALL' && a.country !== authFilter.site) return false;
      if (q && (a.name + ' ' + a.email + ' ' + a.issuer + ' ' + a.userType).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
  }
  var tkey = function (a) { return (a.email || a.name) + '|' + (a.country || ''); };
  function refreshTotp(force?) {
    if ((current !== 'auth' && current !== 'smoke') || document.hidden || !H || !H.auth || !H.auth.online) return;
    var list = accountsList().filter(function (a) { return a.hasSecret; }).slice(0, 24);
    var now = Date.now();
    var need = list.filter(function (a) { var t = totp[tkey(a)]; return force || !t || t.remaining - (now - t.at) / 1000 <= 0.3; });
    if (!need.length || (refreshTotp as any)._busy) return;
    (refreshTotp as any)._busy = true;
    Promise.all(need.map(function (a) {
      var u = '/api/auth/2fa?email=' + encodeURIComponent(a.email || a.name) + (a.country ? '&site=' + encodeURIComponent(a.country) : '');
      return fetch(u, { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { if (j && j.code) totp[tkey(a)] = { code: j.code, remaining: Number(j.remainingSeconds) || 30, period: Number(j.period) || a.period || 30, at: Date.now() }; }).catch(function () { /* daemon went offline */ });
    })).then(function () { (refreshTotp as any)._busy = false; paintTotp(); });
  }
  function paintTotp() {
    var now = Date.now();
    document.querySelectorAll('[data-totp]').forEach(function (el) {
      var t = totp[el.getAttribute('data-totp')];
      if (!t) return;
      var left = Math.max(0, t.remaining - (now - t.at) / 1000);
      var per = t.period || 30;
      var C = 2 * Math.PI * 8.5;
      el.innerHTML = '<svg class="ring' + (left < 6 ? ' is-low' : '') + '" viewBox="0 0 22 22" aria-hidden="true"><circle class="bg" cx="11" cy="11" r="8.5"/><circle class="fg" cx="11" cy="11" r="8.5" stroke-dasharray="' + C.toFixed(2) + '" stroke-dashoffset="' + (C * (1 - left / per)).toFixed(2) + '"/></svg><b>' + esc(String(t.code).replace(/(\d{3})(\d{3})/, '$1 $2')) + '</b><span class="muted small">' + Math.ceil(left) + 's</span>' + copyBtn(t.code);
    });
  }
  setInterval(function () { if ((current === 'auth' || current === 'smoke') && !document.hidden) { paintTotp(); refreshTotp(false); } }, 1000);

  var authCleanupPreview = null, authCleanupSel = {}, authCleanupBusy = false;
  function loadCleanupPreview(silent) {
    if (authCleanupBusy) return;
    authCleanupBusy = true;
    if (current === 'cleanup') renderCleanup();
    fetch('/api/action', { method: 'POST', headers: { 'content-type': 'application/json', 'x-pacx-dash': '1' }, body: JSON.stringify({ action: 'cleanup-preview' }) })
      .then(function (r) { return r.json(); })
      .then(function (o) {
        authCleanupBusy = false;
        if (!o.ok) { if (!silent) toast('Lỗi preview: ' + (o.error || 'không rõ'), true); if (current === 'cleanup') renderCleanup(); return; }
        authCleanupPreview = o;
        authCleanupSel = {};
        if (!silent) toast(o.message || 'Đã tải danh sách xem trước.');
        if (current === 'cleanup') renderCleanup();
      })
      .catch(function (err) { authCleanupBusy = false; if (!silent) toast('Lỗi kết nối: ' + err.message, true); if (current === 'cleanup') renderCleanup(); });
  }
  function renderCleanupPreviewBox() {
    if (!authCleanupPreview) return '';
    var p = authCleanupPreview.preview || {};
    var gp = authCleanupPreview.googleProvider || null;
    var sf = authCleanupPreview.staleFirestore || { total: 0, byCollection: {} };
    var cands = p.candidates || [];
    var keptCustom = p.keptCustom || [];
    var kept = p.keptProtected || [];
    var ds = (p.dailySummary && p.dailySummary.sites) || {};
    var siteCaps = Object.keys(ds).map(function (site) {
      var slots = ds[site] || {};
      var used = Object.keys(slots).filter(function (k) { return slots[k] && slots[k].email; });
      return '<span class="chip">' + esc(site) + ': ' + used.length + '/4 slot hôm nay</span>';
    }).join(' ');
    var gpLine = gp
      ? 'Google OAuth Provider (bên thứ 3): <b>' + esc(gp.mode || 'disabled') + '</b>' + (gp.mode === 'pool' ? ' (còn ' + esc(gp.poolRemaining || 0) + ' sẵn sàng)' : gp.endpointConfigured ? ' (đã nối webhook)' : ' (chưa cấu hình)')
      : '';
    var chosenCount = cands.filter(function (c) { return !!authCleanupSel[c.email]; }).length;
    var rows = cands.map(function (c) {
      var chk = authCleanupSel[c.email] ? ' checked' : '';
      var tag = c.inDailyToday ? ' <span class="chip">đang dùng hôm nay</span>' : ' <span class="chip">chưa giữ</span>';
      return '<tr><td><input type="checkbox" class="cleanup-acc-chk" data-email="' + esc(c.email) + '"' + chk + '></td><td><b>' + esc(c.email) + '</b>' + tag + '</td><td>' + esc((c.sources || []).join(', ')) + '</td><td>' + esc(c.issuer || '-') + '</td><td class="small muted">' + esc(c.reason || '-') + '</td><td><button type="button" class="btn sm" data-keepemail="' + esc(c.email) + '"' + (authCleanupBusy ? ' disabled' : '') + '>Giữ lại dùng</button></td></tr>';
    });
    var keptCustomRows = keptCustom.map(function (k) {
      var tag = k.inDailyToday ? ' <span class="chip">đang dùng hôm nay</span>' : '';
      return '<tr><td><span class="chip ok">Đang giữ dùng</span></td><td><b>' + esc(k.email) + '</b>' + tag + '</td><td>' + esc((k.sources || []).join(', ')) + '</td><td>' + esc(k.issuer || '-') + '</td><td><button type="button" class="btn sm ghost" data-unkeepemail="' + esc(k.email) + '"' + (authCleanupBusy ? ' disabled' : '') + '>Bỏ giữ</button></td></tr>';
    });
    var keptPermList = kept.length
      ? '<details style="margin-top:6px"><summary class="small muted" style="cursor:pointer">Xem ' + esc(kept.length) + ' tài khoản cố định (Admin / Portal / Ghim) luôn được bảo vệ</summary><div class="chips" style="margin-top:6px">' + kept.map(function (k) { return '<span class="chip" title="' + esc(k.reason || '') + '">' + esc(k.email) + '</span>'; }).join('') + '</div></details>'
      : '';
    var staleInfo = sf.total
      ? 'Firestore <code>qa-workspace-69911</code> có <b>' + esc(sf.total) + '</b> doc cũ (' + Object.keys(sf.byCollection || {}).map(function (k) { return esc(k) + ': ' + esc((sf.byCollection[k] || []).length); }).join(' · ') + ').'
      : 'Không có doc Firestore cũ thừa.';
    var body = '<div class="small muted" style="margin-bottom:8px">' +
      (siteCaps ? '<div class="chips" style="margin-bottom:6px">' + siteCaps + '</div>' : '') +
      (gpLine ? '<div>' + gpLine + '</div>' : '') +
      '<div>Đang giữ lại dùng: <b>' + esc(keptCustom.length) + '</b> · Tài khoản tự sinh chưa giữ: <b>' + esc(cands.length) + '</b> · Cố định (Admin/Portal): <b>' + esc(kept.length) + '</b> · ' + staleInfo + '</div>' +
      keptPermList +
      '</div>' +
      (keptCustomRows.length ? '<div style="margin-bottom:12px"><div class="small" style="font-weight:600;margin-bottom:4px">Tài khoản tự sinh đang giữ lại dùng (không bao giờ tự xóa)</div>' + tbl(['Trạng thái', 'Email', 'Kho đang lưu', 'Issuer', 'Thao tác'], keptCustomRows) + '</div>' : '') +
      '<div class="chips" style="margin-bottom:8px">' +
        '<button type="button" class="btn sm" data-cleanupsel="all">Chọn hết chưa giữ (' + cands.length + ')</button>' +
        '<button type="button" class="btn sm" data-cleanupsel="old">Chỉ chọn tài khoản cũ (giữ slot hôm nay)</button>' +
        '<button type="button" class="btn sm" data-cleanupsel="none">Bỏ chọn hết</button>' +
        '<button type="button" class="btn sm" id="btnCleanupKeep"' + (authCleanupBusy || !chosenCount ? ' disabled' : '') + '>Giữ lại ' + chosenCount + ' mục đã chọn</button>' +
        '<button type="button" class="btn sm ghost" id="btnCleanupClose">Đóng xem trước</button>' +
      '</div>' +
      (rows.length ? tbl(['Chọn', 'Email', 'Kho đang lưu', 'Issuer', 'Trạng thái', 'Giữ dùng'], rows) : '<div class="empty">Không còn tài khoản test tự sinh nào ở trạng thái chờ dọn.</div>') +
      '<div style="margin-top:10px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">' +
        '<button type="button" class="btn danger" id="btnCleanupConfirm"' + (authCleanupBusy || (!chosenCount && !sf.total) ? ' disabled' : '') + '>' + IC.trash + ' Xác nhận xóa ' + chosenCount + ' tài khoản' + (sf.total ? ' + ' + sf.total + ' doc DB cũ' : '') + ' &amp; Đồng bộ 2 Firebase + Git</button>' +
        '<span class="small muted">Tick tài khoản rồi bấm <b>Giữ lại</b> để giữ dùng lâu dài, hoặc bấm <b>Xác nhận xóa</b> để xóa khỏi máy local, Vault 2FA (fa-job-2283d), Firestore (qa-workspace-69911) và push lên pacx-bot-data.</span>' +
      '</div>';
    return card('Quản lý giữ / xóa tài khoản test tự sinh & DB cũ', body, { id: 'authCleanupPreviewBox' });
  }

  var discordManualIdVal = '';
  var discordEditState = { id: '', content: '', loading: false, saving: false };
  var discordConfirmState = { mode: '', id: '', count: 0, busy: false, manual: false };
  function isDiscordInputFocused() {
    var ae = document.activeElement;
    return Boolean(ae && (ae.id === 'discordMsgIdInput' || ae.id === 'discordEditInput'));
  }
  function renderDiscordCleanupCard(T) {
    var rep = T && T.report;
    var dMsgs = (rep && rep.discordMessages) || [];
    var dDay = (rep && rep.discordDayKey) || 'hôm nay';
    var dCanAct = Boolean(S && S.canAct && T && T.online);
    var dEnvOn = rep ? rep.discordEnvEnabled !== false : true;
    var dAutoOn = rep ? rep.discordAutoEnabled !== false : true;
    var autoChip = !dEnvOn
      ? '<span class="chip is-bad" title="Cấu hình DISCORD_ENABLED=false">Env: TẮT</span>'
      : '<span class="chip ' + (dAutoOn ? 'is-ok' : 'is-warn') + '">' + (dAutoOn ? 'Auto gửi: BẬT' : 'Auto gửi: TẮT (/discord off)') + '</span>';
    var autoBtn = dEnvOn
      ? '<button type="button" class="btn sm ' + (dAutoOn ? 'ghost' : 'primary') + '" id="btnToggleDiscordAuto" data-next-auto="' + (dAutoOn ? '0' : '1') + '"' + (dCanAct ? '' : ' disabled') + '>' + (dAutoOn ? 'Tắt tự gửi' : 'Bật lại tự gửi') + '</button>'
      : '';
    var dAct = autoChip + autoBtn +
      '<button type="button" class="btn sm" id="btnSyncDiscordToday"' + (dCanAct ? '' : ' disabled') + '>' + IC.search + ' Đồng bộ</button>' +
      (dMsgs.length ? '<button type="button" class="btn sm danger" id="btnClearDiscordToday"' + (dCanAct ? '' : ' disabled') + '>' + IC.trash + ' Xóa hết (' + dMsgs.length + ')</button>' : '');
    var manualRow = '<div class="dc-toolbar">' +
      '<input type="text" id="discordMsgIdInput" value="' + esc(discordManualIdVal) + '" placeholder="Dán Message ID gửi sai (vd: 1575096557156442113)" aria-label="Message ID Discord">' +
      '<button type="button" class="btn sm" id="btnEditDiscordById"' + (dCanAct ? '' : ' disabled') + '>' + IC.edit + ' Sửa theo ID</button>' +
      '<button type="button" class="btn sm danger" id="btnDeleteDiscordById"' + (dCanAct ? '' : ' disabled') + '>' + IC.trash + ' Xóa theo ID</button>' +
      '<span class="dc-hint">Giữ log theo ngày VN · không tự xóa tin thật</span>' +
      '</div>';
    var confirmBoxHtml = discordConfirmState.mode
      ? '<div id="discordConfirmBox" class="dc-confirm-box">' +
          '<span>' + (discordConfirmState.mode === 'all'
            ? 'Xác nhận xóa <b>TOÀN BỘ ' + esc(discordConfirmState.count) + ' tin nhắn</b> do bot gửi trong hôm nay khỏi kênh Discord?'
            : 'Xác nhận xóa tin nhắn Discord <span class="chip">#' + esc(discordConfirmState.id) + '</span> khỏi kênh?') + '</span>' +
          '<div class="dc-confirm-actions">' +
            '<button type="button" class="btn sm ghost" id="btnCancelDiscordConfirm"' + (discordConfirmState.busy ? ' disabled' : '') + '>Hủy</button>' +
            '<button type="button" class="btn sm danger" id="btnConfirmDiscordDelete"' + (!dCanAct || discordConfirmState.busy ? ' disabled' : '') + '>' + IC.trash + ' ' + (discordConfirmState.busy ? 'Đang xóa...' : 'Xác nhận xóa') + '</button>' +
          '</div>' +
        '</div>'
      : '';
    var editLen = discordEditState.content.length;
    var editBoxHtml = discordEditState.id
      ? '<div id="discordEditBox" class="dc-edit-box">' +
          '<div class="dc-edit-head">' +
            '<span>Đang sửa tin nhắn Discord <span class="chip">#' + esc(discordEditState.id) + '</span></span>' +
            '<span id="discordEditCount" class="dc-count' + (editLen > 2000 ? ' is-over' : '') + '">' + editLen + '/2000</span>' +
          '</div>' +
          '<textarea id="discordEditInput" placeholder="Nội dung tin nhắn Discord (tối đa 2000 ký tự)..."' + (discordEditState.loading || discordEditState.saving ? ' disabled' : '') + '>' + esc(discordEditState.loading ? 'Đang tải nội dung từ Discord...' : discordEditState.content) + '</textarea>' +
          '<div class="dc-edit-foot">' +
            '<button type="button" class="btn sm ghost" id="btnCancelDiscordEdit"' + (discordEditState.saving ? ' disabled' : '') + '>Hủy</button>' +
            '<button type="button" class="btn sm primary" id="btnSaveDiscordEdit"' + (!dCanAct || discordEditState.loading || discordEditState.saving ? ' disabled' : '') + '>' + (discordEditState.saving ? 'Đang lưu...' : 'Lưu lên Discord') + '</button>' +
          '</div>' +
        '</div>'
      : '';
    var listHtml = dMsgs.length
      ? '<div class="dc-list">' + dMsgs.map(function (m) {
        var preview = String(m.preview || '').trim();
        var statusTag = m.status ? pill(m.status, m.isRetest ? m.status + ' · retest' : m.status) : '';
        var editedTag = m.editedAt ? '<span class="chip">đã sửa</span>' : '';
        return '<div class="dc-item">' +
          '<div class="dc-top">' +
            '<div class="dc-meta">' +
              '<span class="dc-time">' + esc(fmt(m.sentAt, { second: '2-digit' })) + '</span>' +
              '<span class="dc-title">' + esc(m.cardName || m.cardId || '-') + '</span>' +
              statusTag +
              editedTag +
              '<span class="chip">#' + esc(m.id) + copyBtn(m.id) + '</span>' +
              '<span class="chip">' + esc(m.senderRole || 'bot') + '</span>' +
            '</div>' +
            '<div class="dc-actions">' +
              '<button type="button" class="btn sm ghost" data-edit-discord="' + esc(m.id) + '"' + (dCanAct ? '' : ' disabled') + '>' + IC.edit + ' Sửa</button>' +
              '<button type="button" class="btn sm ghost danger" data-del-discord="' + esc(m.id) + '"' + (dCanAct ? '' : ' disabled') + '>' + IC.trash + ' Xóa</button>' +
            '</div>' +
          '</div>' +
          (preview ? '<div class="dc-preview" title="' + esc(preview) + '">' + esc(preview) + '</div>' : '') +
        '</div>';
      }).join('') + '</div>'
      : '<div class="dc-empty">Chưa có tin nhắn Discord nào trong ngày hôm nay. Bấm <b>Đồng bộ</b> để tải từ kênh hoặc dán Message ID ở trên để sửa/xóa.</div>';
    return card('Dọn dẹp tin nhắn Discord bot gửi hôm nay (' + esc(dDay) + ')', manualRow + confirmBoxHtml + editBoxHtml + listHtml, { actions: dAct, sub: dMsgs.length + ' tin hôm nay · kiểm soát, sửa & xóa nhanh nếu gửi sai' });
  }

  var cleanupTaskSel = {};
  function renderCleanup() {
    if (isDiscordInputFocused()) return;
    var tasks = S && S.tasks || [];
    var R = S && S.reports || {};
    var specs = R.taskSpecs || [];
    var specMap = {};
    specs.forEach(function (sp) { specMap[String(sp.id)] = sp; });

    // 1. Dọn file/state/log của task (hiển thị danh sách để tích chọn — giữ nguyên tests/tasks/<id>)
    var closedCount = tasks.filter(function (x) { return /^(CLOSED|DONE)$/i.test(String(x.stage || '')); }).length;
    var chosenTaskIds = tasks.filter(function (x) { return !!cleanupTaskSel[String(x.id)]; }).map(function (x) { return String(x.id); });
    var taskRows = tasks.map(function (x) {
      var idStr = String(x.id);
      var chk = cleanupTaskSel[idStr] ? ' checked' : '';
      var hasScript = Boolean(specMap[idStr]);
      return '<tr><td><input type="checkbox" class="task-chk" value="' + esc(idStr) + '" aria-label="Chọn #' + esc(idStr) + '"' + chk + '></td>' +
        '<td><b>#' + esc(idStr) + '</b></td>' +
        '<td>' + esc(x.site || '-') + '</td>' +
        '<td>' + pill(x.stage) + '</td>' +
        '<td class="nowrap"><span class="mono">' + esc(x.done + '/' + x.total) + '</span></td>' +
        '<td class="nowrap muted">' + esc(fmt(x.updatedAt)) + '</td>' +
        '<td class="small">' + (hasScript ? '<span class="chip is-ok">Giữ script tests/tasks/' + esc(idStr) + '</span>' : '<span class="muted">không có script riêng</span>') + '</td>' +
        '<td class="small muted">' + esc(x.message || '-') + '</td></tr>';
    });
    var taskToolbar = S.canAct ? '<div class="filters">' +
      '<button type="button" class="btn sm" data-cleantasksel="closed">Chọn task đã CLOSED/DONE (' + closedCount + ')</button>' +
      '<button type="button" class="btn sm" data-cleantasksel="all">Chọn tất cả (' + tasks.length + ')</button>' +
      '<button type="button" class="btn sm" data-cleantasksel="none">Bỏ chọn hết</button>' +
      '<button type="button" class="btn sm danger" id="btnDeleteSelected"' + (!chosenTaskIds.length ? ' disabled' : '') + '>' + IC.trash + ' Xóa file ' + chosenTaskIds.length + ' task đã chọn</button>' +
      '</div>' : '';
    var taskCard = card(
      'Dọn file & state của Task (giữ nguyên script)',
      taskToolbar + (taskRows.length
        ? tbl(['Chọn', 'Task', 'Site', 'Trạng thái', 'Job', 'Cập nhật', 'Script riêng', 'Ghi chú'], taskRows)
        : '<div class="empty">Không có file state task nào trong <code>state/&lt;id&gt;.json</code>. Khi anh chạy hoặc đóng ngang task ở mục Task &amp; pipeline, dữ liệu có thể dọn tại đây.</div>'),
      { sub: 'Xóa report, state/<id>.json, logs/<id> và gates khỏi máy & Firestore · Giữ nguyên tests/tasks/<id>' }
    );

    // Báo cáo tổng hợp & Script riêng theo task (tests/tasks/<id>)
    var auto = R.automationSuites || {};
    var mi = R.minorIssue || null;
    var reportItems = [
      ['unit', 'Unit Test (PACX Backend + QA Bots)', auto.unit && auto.unit.endedAt],
      ['api', 'API Automation Test', auto.api && auto.api.endedAt],
      ['perf', 'Performance / Load / Stress', auto.perf && auto.perf.endedAt],
      ['security', 'Security Headers Baseline', auto.security && auto.security.endedAt],
      ['security-ai', 'Cloudflare Security Audit AI', auto.securityAi && auto.securityAi.endedAt],
      ['minor-issue', 'Quét lỗi toàn dự án (Minor Issue)', mi && mi.endedAt],
    ].filter(function (it) { return Boolean(it[2]); });
    var reportRows = reportItems.map(function (it) {
      return '<tr><td><b>' + esc(it[1]) + '</b></td><td class="nowrap muted">' + esc(fmt(it[2])) + '</td><td>' +
        (S.canAct ? actBtn({ action: 'delete-report', target: it[0] }, 'Xóa báo cáo', 'sm ghost danger', 'Xóa báo cáo "' + it[1] + '" khỏi máy và Cloud Firestore?', IC.trash) : '') +
        '</td></tr>';
    });
    var specRows = specs.map(function (sp) {
      var rp = sp.report;
      return '<tr><td><b>#' + esc(sp.id) + '</b></td><td class="num">' + esc(sp.caseCount || 0) + '</td><td class="small">' + (rp ? esc(rp.counts.passed + 'P / ' + rp.counts.failed + 'F') + ' · ' + esc(ago(sp.lastRunAt)) : '<span class="muted">chưa có báo cáo</span>') + '</td><td><div class="chips">' +
        (S.canAct && rp ? actBtn({ action: 'delete-report', target: 'task-spec', id: String(sp.id) }, 'Chỉ xóa báo cáo chạy', 'sm ghost danger', 'Chỉ xóa báo cáo chạy script của task #' + sp.id + ' (giữ nguyên script tests/tasks/' + sp.id + ')?', IC.trash) : '') +
        (S.canAct ? actBtn({ action: 'delete-task-spec', id: String(sp.id) }, 'Xóa vĩnh viễn script', 'sm danger', 'Xóa vĩnh viễn thư mục script tests/tasks/' + sp.id + ' và lịch sử chạy của script này?', IC.trash) : '') +
        '</div></td></tr>';
    });
    var reportsCard = card(
      'Báo cáo test & Script Playwright riêng (tests/tasks/<id>)',
      '<h3 style="margin:4px 0 8px">Báo cáo tổng hợp đang có (' + reportRows.length + ')</h3>' +
      (reportRows.length ? tbl(['Báo cáo', 'Cập nhật', 'Thao tác'], reportRows) : '<div class="empty" style="margin-bottom:10px">Chưa có báo cáo tổng hợp nào cần dọn.</div>') +
      '<h3 style="margin:14px 0 8px">Script test riêng theo task (' + specRows.length + ')</h3>' +
      (specRows.length ? tbl(['Task', 'Số case', 'Báo cáo gần nhất', 'Thao tác'], specRows) : '<div class="empty">Chưa có thư mục script <code>tests/tasks/&lt;ID&gt;</code> nào.</div>'),
      { sub: 'Tách riêng thao tác xóa Báo cáo khỏi xóa vĩnh viễn Script' }
    );

    // Tài khoản test tự động & file rác (Preview -> Tích chọn -> Đồng bộ 2 Firebase + pacx-bot-data)
    var A = H && H.auth;
    var st = A && A.status;
    var dbCard = card(
      'Tài khoản test, Firestore cũ & File rác cục bộ',
      '<div class="small muted" style="margin-bottom:10px">Xem trước toàn bộ tài khoản test tự động (bảo vệ nguyên vẹn tài khoản ghim, Admin &amp; slot ngày) và doc Firestore cũ trước khi xác nhận xóa đồng bộ cả 3 nơi.</div>' +
      (S.canAct ? '<div class="chips"><button type="button" class="btn primary" id="btnCleanupPreview"' + (authCleanupBusy ? ' disabled' : '') + '>' + IC.search + (authCleanupBusy ? ' Đang tải danh sách...' : ' Tải danh sách Xem trước (Preview)') + '</button>' +
        actBtn({ action: 'storage-cleanup' }, 'Dọn file ảnh/temp rác & cắt log', '', 'Dọn ảnh chụp cũ, temp Chrome bị kẹt và cắt file log > 5MB (không xóa tài khoản test hay script task)?', IC.broom) +
      '</div>' : '') +
      (st ? '<div class="small muted" style="margin-top:10px">Kho local <code>pacx-auth-bot</code>: <b>' + esc(st.totalAccounts) + '</b> TK 2FA · <b>' + esc(st.rememberedCredentials || 0) + '</b> MK nhớ · reports <b>' + esc(st.storageReportsMb) + ' MB</b> (' + esc(st.storageFiles) + ' file).</div>' : ''),
      { sub: 'Đồng bộ loại trừ 2 chiều trên Firebase 2FA (fa-job-2283d), Firestore (qa-workspace-69911) & Git pacx-bot-data' }
    );

    var T = H && H.trello;
    var dCount = ((T && T.report && T.report.discordMessages) || []).length;
    var cleanTab = _SH.loadStoredTab ? _SH.loadStoredTab('pacx_clean_tab', ['discord', 'accounts', 'files'], 'discord') : 'discord';
    var cleanNav = _SH.subTabs ? _SH.subTabs([
      { id: 'discord', label: 'Tin nhắn Discord', badge: dCount },
      { id: 'accounts', label: 'Tài khoản & Lưu trữ' },
      { id: 'files', label: 'File Task & Báo cáo', badge: tasks.length + reportRows.length },
    ], cleanTab, { attr: 'data-clean-tab', ariaLabel: 'Nhóm dọn dẹp', style: 'margin-top:0' }) : '';
    var summaryHead =
      '<div class="cfgx-hub-head" style="margin-bottom:10px">' +
        '<div><h3>Dọn dẹp &amp; Lưu trữ</h3><p>Xóa tin Discord gửi sai, tài khoản test tự động và file tạm (giữ nguyên script <code>tests/tasks</code>).</p></div>' +
        '<div class="cfgx-hub-actions">' +
          '<span class="chip">Reports: ' + esc(st ? (st.storageReportsMb + ' MB') : '-') + '</span>' +
          '<a class="btn sm ghost" href="#tasks">← Task &amp; pipeline</a>' +
        '</div>' +
      '</div>';
    var summaryKpis = summaryHead + cleanNav + '<div class="cfgx-pane' + (cleanTab === 'discord' ? ' is-active' : '') + '" data-clean-pane="discord" role="tabpanel">';
    setHTML('sec-cleanup', summaryKpis + renderDiscordCleanupCard(T) + '</div>' +
      '<div class="cfgx-pane' + (cleanTab === 'accounts' ? ' is-active' : '') + '" data-clean-pane="accounts" role="tabpanel">' + dbCard + renderCleanupPreviewBox() + '</div>' +
      '<div class="cfgx-pane' + (cleanTab === 'files' ? ' is-active' : '') + '" data-clean-pane="files" role="tabpanel">' + taskCard + reportsCard + '</div>'
    );
    if (_SH.bindSubTabs) {
      _SH.bindSubTabs($('sec-cleanup'), { attr: 'data-clean-tab', paneAttr: 'data-clean-pane', storageKey: 'pacx_clean_tab' });
    }
  }

  function buildAuthHtml() {
    var A = H && H.auth, R = S.reports || {}, ab = (S.companions && S.companions.authBot) || {};
    var online = A ? A.online : ab.daemonOnline;
    var buttons = actBtn({ action: 'gateway-intel' }, 'Gateway Intel', 'primary', '', IC.card) + actBtn({ action: 'accounts-check' }, 'Check Accounts', '', '', IC.search) + '<a class="btn sm" href="#cleanup">' + IC.trash + 'Trung tâm Dọn dẹp →</a>';
    var h = '';
    if (!A) h += '<div class="banner">Đang tải dữ liệu pacx-auth-bot...</div>';
    else if (!online) h += '<div class="banner is-off">' + IC.off + '<div class="grow"><b>pacx-auth-bot (:3888) đang offline</b><div class="small muted">Danh sách vault và mã 2FA cần daemon chạy (<code>S:\\work-space\\pacx-auth-bot\\start-bot.bat</code>).</div></div></div>';
    var st = A && A.status;
    h += card('pacx-auth-bot (:3888)', '<dl class="kv"><dt>Trạng thái</dt><dd>' + pill(online ? 'ONLINE' : 'OFFLINE', online ? 'Online' : 'Offline') + '</dd>' + (st ? '<dt>Thời gian chạy</dt><dd>' + esc(dur(st.uptimeSeconds)) + '</dd><dt>Tài khoản vault</dt><dd>' + esc(st.totalAccounts) + ' · ' + esc(st.rememberedCredentials || 0) + ' mật khẩu nhớ</dd><dt>Lưu trữ reports</dt><dd>' + esc(st.storageReportsMb) + ' MB · ' + esc(st.storageFiles) + ' file</dd>' : '') + '<dt>Vault web</dt><dd><a href="https://2fa-cloud-vault.vercel.app/" target="_blank" rel="noopener">2fa-cloud-vault.vercel.app</a> · <a href="http://127.0.0.1:3888/" target="_blank" rel="noopener">127.0.0.1:3888</a></dd></dl>', { actions: buttons });
    var feats = (A && A.features && A.features.corporate) || (R.authMatrix && R.authMatrix.features && R.authMatrix.features.corporate) || null;
    var ta = (A && A.testAccounts) || {};
    var featHtml = '<div class="sites">' + SITES.map(function (s) {
      var on = feats ? feats[s] : undefined;
      return '<div class="site ' + (on ? 'is-pass' : '') + '"><h3>' + s + (on === undefined ? '<span class="chip">?</span>' : on ? pill('PASS', 'Corporate bật') : pill('SKIPPED', 'Corporate tắt')) + '</h3><div class="muted">Individual: ' + esc((ta.individual && ta.individual[s]) || '-') + '</div><div class="muted">Corporate: ' + esc((ta.corporate && ta.corporate[s]) || '-') + '</div></div>';
    }).join('') + '</div>';
    if (A && A.accounts) {
      var list = accountsList();
      var rows = list.slice(0, 80).map(function (a) {
        return '<tr><td><b>' + esc(a.name) + '</b>' + (a.email && a.email !== a.name ? '<div class="muted small">' + esc(a.email) + '</div>' : '') + '</td><td>' + esc(a.issuer || '-') + '</td><td>' + esc(a.country || '-') + '</td><td>' + esc(a.userType || '-') + '</td><td class="nowrap">' + (a.hasSecret ? '<span class="totp" data-totp="' + esc(tkey(a)) + '"><span class="muted small">' + (list.indexOf(a) < 24 ? 'đang lấy mã...' : 'lọc để xem mã') + '</span></span>' : '<span class="muted small">không có secret</span>') + '</td></tr>';
      });
      h += card('Tài khoản vault và mã 2FA', '<div class="filters"><div class="seg" role="group" aria-label="Lọc site">' + ['ALL'].concat(SITES).map(function (s) { return '<button type="button" data-authsite="' + s + '" aria-pressed="' + (authFilter.site === s) + '">' + (s === 'ALL' ? 'Tất cả' : s) + '</button>'; }).join('') + '</div><input type="search" id="authSearch" placeholder="Tìm email, issuer, loại..." aria-label="Tìm tài khoản"><span class="muted small">' + list.length + '/' + A.accounts.length + ' tài khoản</span></div>' +
        (rows.length ? tbl(['Tài khoản', 'Issuer', 'Site', 'Loại', 'Mã 2FA'], rows) : '<div class="empty">Không có tài khoản khớp.</div>'), { id: 'authAccounts' });
    } else if (A && online) h += card('Tài khoản vault và mã 2FA', '<div class="banner is-bad">Không đọc được vault qua proxy: ' + esc(A.accountsError || 'lỗi') + '</div>');
    var authExtras = [fold('Tính năng theo site và tài khoản test', featHtml)];
    var C = A && A.cards;
    if (C) {
      var gw = function (key, g) {
        if (!g) return '';
        return '<h3 style="margin:10px 0 8px">' + esc(g.gateway || key) + (key === 'xendit' && g.otpVerified === false ? ' <span class="chip is-unverified" title="' + esc(g.otpNote || '') + '">OTP 3DS chưa xác nhận</span>' : '') + '</h3><div class="cards-grid">' + Object.keys(g.cards).map(function (k) {
          var c = g.cards[k];
          return '<div class="tcard"><div class="chips">' + pill(c.role === 'decline' ? 'FAIL' : /3ds/.test(c.role) ? 'WAITING' : 'PASS', c.role) + (c.inDocs === false ? '<span class="chip is-unverified">không còn trong tài liệu</span>' : '') + '</div><div class="num">' + esc(String(c.number).replace(/(\d{4})(?=\d)/g, '$1 ')) + copyBtn(c.number) + '</div><div class="small muted">HSD ' + esc(c.expiry) + (c.cvc ? ' · CVC ' + esc(c.cvc) : '') + (c.otp ? ' · OTP ' + esc(c.otp) : '') + (c.postalCode ? ' · ZIP ' + esc(c.postalCode) : '') + '</div><div class="small">' + esc(c.description || k) + '</div></div>';
        }).join('') + '</div>';
      };
      authExtras.push(fold('Thẻ thanh toán test (Stripe & Xendit)', gw('stripe', C.stripe) + gw('xendit', C.xendit), { summary: C.checkedAt ? 'đối chiếu ' + fmt(C.checkedAt) : '' }));
    }
    var AC = R.accountsCheck;
    if (AC) authExtras.push(fold('Kiểm tra độ phủ tài khoản', (AC.missing && AC.missing.length ? '<div class="chips">' + AC.missing.map(function (m) { return pill('BLOCKED', m); }).join('') + '</div>' : '<div class="empty">Đủ tài khoản cho 4 site.</div>') + '<div class="small muted" style="margin-top:6px">kiểm lúc ' + esc(fmt(AC.checkedAt)) + '</div>', { summary: (AC.missing && AC.missing.length) ? AC.missing.length + ' thiếu' : 'đủ 4 site' }));
    h += '<div style="display:grid;gap:10px">' + authExtras.join('') + '</div>';
    return h;
  }
  function renderAuth() {
    setHTML('sec-auth', buildAuthHtml());
    paintTotp();
    refreshTotp(false);
  }

  /* ----- trello ----- */
  var LISTS = ['Done Development', 'Internal QA', 'Staging UAT', 'In Progress'];
  var listKey = function (name) { var n = String(name || '').toLowerCase(); if (/done/.test(n)) return 0; if (/internal/.test(n)) return 1; if (/uat|staging/.test(n)) return 2; if (/progress/.test(n)) return 3; return -1; };
  function buildTrelloHtml() {
    var T = H && H.trello, R = S.reports || {};
    var rep = T ? T.report : null;
    var h = '';
    if (!T) h += '<div class="banner">Đang tải dữ liệu trello-claude-bot...</div>';
    else if (!T.online) h += '<div class="banner is-off">' + IC.off + '<div class="grow"><b>trello-claude-bot (:3000) đang offline</b><div class="small muted">Dữ liệu dưới đây đọc từ file lưu cuối của bot.</div></div></div>';
    var po = rep && rep.poller;
    var chr = (S && S.companions && S.companions.chrome) || {};
    var openChromeBtn = !chr.connected ? actBtn({ action: 'open-pacx-chrome' }, 'Mở Chrome PACX-QA (:9222)', '', '', '', 'Mở cửa sổ Chrome riêng PACX-QA ở cổng :9222 dùng cho Google Sheet / Drive / Doc') : '';
    h += card('trello-claude-bot (:3000)', (chr.sandboxedDesktop ? '<div class="banner is-warn" style="margin-bottom:8px">' + IC.alert + '<div class="grow"><b>Desktop ẩn (' + esc(chr.sandboxedDesktop) + ')</b> — chạy ngoài Windows: <code>S:\\work-space\\pacx-qa-workspace\\start-all-bots.cmd</code> ' + copyBtn('S:\\work-space\\pacx-qa-workspace\\start-all-bots.cmd') + '</div></div>' : '') + '<dl class="kv"><dt>Trạng thái</dt><dd>' + pill(T && T.online ? 'ONLINE' : 'OFFLINE', T && T.online ? 'Online' : 'Offline') + ' ' + pill(chr.connected ? 'ONLINE' : 'WARN', chr.connected ? 'Chrome :9222 sẵn' : 'Chrome :9222 chưa mở') + '</dd>' + (po ? '<dt>Poller</dt><dd>' + esc(po.pollMode || '-') + (po.scanning ? ' · đang quét' : '') + ' · đang xử lý ' + esc(po.inFlightCount || 0) + ' card</dd>' : '') + '<dt>Dashboard riêng</dt><dd><a href="http://127.0.0.1:3000/dashboard" target="_blank" rel="noopener">127.0.0.1:3000/dashboard</a></dd></dl>', { actions: openChromeBtn });
    if (rep) {
      var briefs = (rep.cardBriefs || []).slice().sort(function (a, b) {
        return ((a.priorityRank != null ? a.priorityRank : 7) - (b.priorityRank != null ? b.priorityRank : 7));
      });
      var cols = LISTS.map(function () { return []; }); var other = [];
      briefs.forEach(function (b) { var k = listKey(b.list); (k >= 0 ? cols[k] : other).push(b); });
      h += card('Card theo cột trên Trello', '<div class="lists">' + LISTS.map(function (l, i) { return '<div class="tlist"><h3><span>' + esc(l) + '</span><span>' + cols[i].length + '</span></h3>' + (cols[i].slice(0, 8).map(function (b) { return '<div class="tcardmini">' + priPill(b.priority) + ' <b>#' + esc(b.taskId) + '</b> ' + esc(b.name.replace(/^\[PACX\]\s*#?\d*\s*/, '')) + '</div>'; }).join('') || '<div class="muted small">trống</div>') + '</div>'; }).join('') + '</div>' + (other.length ? '<div class="small muted" style="margin-top:6px">Cột khác: ' + other.map(function (b) { return '#' + esc(b.taskId) + ' (' + esc(b.list || '?') + ')'; }).join(', ') + '</div>' : ''));
      var prs = rep.prs || [];
      var uat = Object.keys(rep.pendingUat || {}).map(function (k) { return Object.assign({ id: k }, rep.pendingUat[k]); });
      var deb = Object.keys(rep.debounce || {}).map(function (k) { return Object.assign({ id: k }, rep.debounce[k]); });
      var G1 = R.gate1Shadow || [];
      h += '<div style="display:grid;gap:10px">' +
        fold('Brief chi tiết đọc từ mô tả card', briefs.length ? tbl(['Card', 'Ưu tiên', 'Cột', 'Site', 'AC', 'Branch', 'Auth/Pay', 'Lưu ý', 'Cập nhật'], briefs.slice(0, 30).map(function (b) {
          return '<tr><td><b>#' + esc(b.taskId) + '</b> ' + (b.url ? '<a href="' + esc(b.url) + '" target="_blank" rel="noopener">' + esc(b.name) + '</a>' : esc(b.name)) + '</td><td>' + (priPill(b.priority) || '<span class="muted small">-</span>') + '</td><td>' + esc(b.list) + '</td><td>' + esc((b.sites || []).join(', ') || '-') + '</td><td class="num">' + b.acCount + '</td><td class="mono">' + esc(b.branch || '-') + '</td><td>' + (b.touchesAuthPayment ? pill('WAITING', 'có') : '-') + '</td><td>' + ((b.gaps || []).length ? '<span title="' + esc(b.gaps.join('; ')) + '">' + pill('BLOCKED', b.gaps.length + ' lưu ý') + '</span>' : '-') + '</td><td class="nowrap muted">' + esc(fmt(b.updatedAt)) + '</td></tr>';
        })) : '<div class="empty">Chưa có card brief.</div>', { summary: briefs.length + ' card' }) +
        fold('Pull Request · Hàng chờ UAT · Gom lỗi (debounce)',
          '<div class="grid grid-3">' +
            card('Pull Request', prs.length ? tbl(['PR', 'Trạng thái', 'Nhánh', 'Card / module'], prs.map(function (p) {
              var im = p.impact && p.impact.modules ? p.impact.modules.map(function (m) { return '<span class="chip">' + esc(m.module || m) + '</span>'; }).join('') : '';
              return '<tr><td><b>#' + esc(p.number) + '</b> ' + esc(p.title) + '</td><td>' + pill(p.merged ? 'MERGED' : p.action, p.merged ? 'merged' : p.action) + (p.overall ? ' ' + pill(p.overall) : '') + '</td><td class="mono">' + esc(p.base || '-') + '</td><td><div class="chips">' + (p.cards || []).map(function (c) { return '<span class="chip">#' + esc(c) + '</span>'; }).join('') + im + '</div></td></tr>';
            })) : '<div class="empty">Chưa nhận PR nào qua webhook.</div>') +
            card('Hàng chờ chuyển UAT', uat.length ? uat.map(function (u) { return '<div class="tcardmini"><b>#' + esc(u.taskId || u.id) + '</b> ' + esc(u.cardName || '') + '<div class="small muted">Hẹn: ' + esc(fmt(u.scheduledFor || u.dueAt)) + '</div></div>'; }).join('') : '<div class="empty">Không có card nào chờ chuyển UAT.</div>') +
            card('Bộ đệm gom lỗi (debounce)', deb.length ? deb.map(function (d) { return '<div class="tcardmini"><b>' + esc(d.cardName || d.id) + '</b><div class="small muted">' + esc(d.failedCount || (d.failedCases || []).length || 1) + ' case lỗi · gửi lúc ' + esc(fmt(d.dueAt)) + '</div>' + ((d.failedCases || []).length ? '<div class="small">' + d.failedCases.slice(0, 5).map(function (c) { return 'Case ' + esc(c.no) + ': ' + esc(c.desc); }).join('<br>') + '</div>' : '') + '</div>'; }).join('') : '<div class="empty">Không có lỗi đang gom.</div>') +
          '</div>',
          { summary: prs.length + ' PR · ' + uat.length + ' UAT · ' + deb.length + ' debounce' }) +
        fold('Gate 1 tự kéo card (chạy thử)', G1.length ? tbl(['Card', 'Kết quả', 'Lý do giữ', 'Lúc'], G1.slice(0, 12).map(function (g) { return '<tr><td>' + esc(g.name) + '</td><td>' + (g.wouldMove ? pill('PASS', 'lẽ ra kéo') : pill('BLOCKED', 'giữ')) + '</td><td class="muted">' + esc((g.blockers || []).join('; ') || '-') + '</td><td class="nowrap muted">' + esc(fmt(g.at)) + '</td></tr>'; })) : '<div class="empty">Chưa có card nào bị giữ ở Done Development.</div>', { summary: G1.length + ' mục' }) +
        '</div>';
    }
    return h;
  }
  function renderTrello() {
    if (isDiscordInputFocused()) return;
    setHTML('sec-trello', buildTrelloHtml());
  }

  /* ----- events & companion bots (unified inside #events) ----- */
  var filters = { project: 'ALL', agent: 'ALL', status: 'ALL', q: '' };
  function renderEvents() {
    var secEl = $('sec-events');
    if (secEl && document.activeElement && secEl.contains(document.activeElement) && /^(INPUT|SELECT)$/.test(document.activeElement.tagName)) return;
    var evs = S.events || [];
    var opt = function (vals, cur, all) { return '<option value="ALL">' + all + '</option>' + vals.map(function (v) { return '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + esc(v) + '</option>'; }).join(''); };
    var uniq = function (f) { var o = {}; evs.forEach(function (e) { var v = f(e); if (v) o[v] = 1; }); return Object.keys(o).sort(); };
    var list = evs.filter(function (e) {
      if (filters.project !== 'ALL' && e.projectId !== filters.project) return false;
      if (filters.agent !== 'ALL' && e.agentId !== filters.agent) return false;
      if (filters.status !== 'ALL' && String(e.status).toUpperCase() !== filters.status) return false;
      if (filters.q && (e.message + ' ' + e.agentId + ' ' + (e.taskId || '') + ' ' + e.eventType).toLowerCase().indexOf(filters.q.toLowerCase()) < 0) return false;
      return true;
    });
    var evTab = _SH.loadStoredTab ? _SH.loadStoredTab('pacx_ev_tab', ['bots', 'events'], 'bots') : 'bots';
    var evNav = _SH.subTabs ? _SH.subTabs([
      { id: 'bots', label: 'Trạng thái 4 Bot' },
      { id: 'events', label: 'Nhật ký Sự kiện', badge: evs.length },
    ], evTab, { attr: 'data-ev-tab', ariaLabel: 'Nhóm Bot & Nhật ký', style: 'margin-top:0' }) : '';
    var evPane = card('Dòng thời gian sự kiện', '<div class="filters"><select id="fltProject" aria-label="Lọc dự án">' + opt(uniq(function (e) { return e.projectId; }), filters.project, 'Mọi dự án') + '</select><select id="fltAgent" aria-label="Lọc agent">' + opt(uniq(function (e) { return e.agentId; }), filters.agent, 'Mọi agent') + '</select><select id="fltStatus" aria-label="Lọc trạng thái">' + opt(uniq(function (e) { return String(e.status || '').toUpperCase(); }), filters.status, 'Mọi trạng thái') + '</select><input type="search" id="fltSearch" placeholder="Tìm task, agent, nội dung..." aria-label="Tìm sự kiện"><span class="muted small">' + list.length + '/' + evs.length + '</span></div>' +
      (list.length ? tbl(['Lúc', 'Loại', 'Agent', 'Task', 'Trạng thái', 'Nguồn', 'Nội dung'], list.slice(0, 80).map(function (e) { return '<tr><td class="ev-time">' + esc(fmt(e.timestamp, { second: '2-digit' })) + '</td><td><code>' + esc(e.eventType) + '</code></td><td>' + esc(e.agentId) + '</td><td>' + (e.taskId ? '#' + esc(e.taskId) : '-') + '</td><td>' + pill(e.status) + '</td><td class="muted">' + esc(e.source) + '</td><td>' + esc(e.message) + '</td></tr>'; })) : '<div class="empty">Không có sự kiện khớp bộ lọc.</div>'), { sub: 'SSE /api/events/stream' });
    var ta = S.telemetryAudit;
    if (ta) evPane += fold('Độ phủ dữ liệu theo nguồn (adapter)', tbl(['Nguồn', 'Đường dẫn', 'Trạng thái', 'Độ phủ', 'Chi tiết'], (ta.sources || []).map(function (s) { var c = s.coverage === 'FULL' ? 'PASS' : s.coverage === 'PARTIAL' ? 'WAITING' : 'FAIL'; return '<tr><td><b>' + esc(s.name) + '</b></td><td class="mono">' + esc(s.path) + '</td><td>' + pill(c, s.status) + '</td><td>' + pill(c, s.coverage) + '</td><td>' + esc(s.detail) + (s.missingReason ? '<div class="small" style="color:var(--px-waiting)">' + esc(s.missingReason) + '</div>' : '') + '</td></tr>'; })), { summary: (ta.sources || []).length + ' nguồn' });
    setHTML('sec-events',
      '<div class="cfgx-hub-head" style="margin-bottom:10px">' +
        '<div><h3>Bot &amp; Nhật ký hệ thống</h3><p>Trạng thái trực tiếp của các Bot đồng hành, lịch quét CVE/EOL và dòng thời gian sự kiện.</p></div>' +
        '<div class="cfgx-hub-actions"><a class="btn sm" href="#config">Cấu hình dự án &amp; bot →</a></div>' +
      '</div>' +
      evNav +
      '<div class="cfgx-pane' + (evTab === 'bots' ? ' is-active' : '') + '" data-ev-pane="bots" role="tabpanel">' + buildBotsHtml() + '</div>' +
      '<div class="cfgx-pane' + (evTab === 'events' ? ' is-active' : '') + '" data-ev-pane="events" role="tabpanel">' + evPane + '</div>'
    );
    if (_SH.bindSubTabs) {
      _SH.bindSubTabs(secEl, { attr: 'data-ev-tab', paneAttr: 'data-ev-pane', storageKey: 'pacx_ev_tab' });
    }
  }

  /* ----- companion bots ----- */
  function agentCard(a, extra?) {
    if (!a) return '';
    return '<div class="card" style="--bc:' + esc(a.color || 'var(--px-accent)') + '"><div class="card-h"><h2>' + esc(a.name) + '</h2>' + pill(a.status) + '</div><dl class="kv"><dt>Vai trò</dt><dd>' + esc(a.role) + '</dd><dt>Đang làm</dt><dd>' + esc(a.currentExecution || '-') + '</dd><dt>Gần nhất</dt><dd>' + esc(a.latestActivity || '-') + '</dd><dt>Nhịp</dt><dd>' + esc(a.slot || '-') + '</dd>' + (a.errorInfo ? '<dt>Lỗi</dt><dd style="color:var(--px-fail)">' + esc(a.errorInfo) + '</dd>' : '') + '</dl>' + (extra || '') + '</div>';
  }
  function buildBotsHtml() {
    var all = ((S.agentRegistry && S.agentRegistry.activeAgents) || []);
    var find = function (id) { return all.find(function (a) { return a.id === id; }); };
    var dw = S.companions && S.companions.devWatch;
    var dwExtra = '';
    if (dw) {
      dwExtra = '<div class="sep"></div>' + (dw.available ? '' : '<div class="banner is-off">Không thấy ' + esc(dw.root) + '</div>') +
        '<dl class="kv"><dt>Chạy ở đâu</dt><dd>GitHub Actions' + (dw.schedule ? ', ' + esc(dw.schedule.trigger) : '') + '</dd><dt>Lịch</dt><dd>Thứ 2, 4, 6 lúc 08:00 giờ VN</dd><dt>Lượt tới</dt><dd>' + esc(dw.schedule && dw.schedule.nextRunAt ? fmt(dw.schedule.nextRunAt, { weekday: 'long' }) : '-') + '</dd><dt>Cảnh báo gần nhất</dt><dd>' + esc(dw.lastAlertDay || 'chưa có') + '</dd></dl>' +
        fold('Chi tiết dự án & workflow dev-watch-bot',
          tbl(['Dự án', 'Hạng mục theo dõi', 'Cảnh báo gần nhất'], (dw.projects || []).map(function (p) { return '<tr><td><b>' + esc(p.id) + '</b></td><td><div class="chips">' + (p.items || []).map(function (i) { return '<span class="chip">' + esc(i) + '</span>'; }).join('') + '</div></td><td>' + esc(p.lastAlertDay || '-') + '</td></tr>'; })),
          { summary: (dw.projects || []).length + ' dự án' });
    }
    var hs = health();
    var h = '<div class="health" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr))">' + hs.map(function (x) { return '<a class="hcard" href="#' + x.sec + '"><i class="dot ' + x.cls + '"></i><span><b>' + esc(x.name) + '</b><small>' + esc(x.port) + ' · ' + esc(x.text) + '</small></span></a>'; }).join('') + '</div>';
    h += '<div class="grid grid-2" style="margin-top:12px">' + agentCard(find('bot:pacx-auth-bot'), '<div style="margin-top:8px"><a class="btn sm" href="#auth">Mở Vault 2FA →</a></div>') + agentCard(find('bot:trello-claude-bot'), '<div style="margin-top:8px"><a class="btn sm" href="#trello">Mở Bảng Trello →</a></div>') + '</div>';
    h += '<div style="margin-top:12px">' + agentCard(find('bot:dev-watch-bot') || { name: 'dev-watch-bot', status: 'UNKNOWN', role: 'CVE và EOL scanner' }, dwExtra) + '</div>';
    var ex = extraBots();
    if (ex.length) h += '<div class="grid grid-2" style="margin-top:12px">' + ex.map(function (x) {
      var link = x.bot.port && x.bot.page ? '<div style="margin-top:8px"><a class="btn sm" href="http://127.0.0.1:' + x.bot.port + esc(x.bot.page) + '" target="_blank" rel="noopener">Mở trang của bot</a></div>' : '';
      return agentCard(x.agent || { name: x.bot.name, status: 'UNKNOWN', role: x.bot.label, color: x.bot.color }, '<div class="small muted" style="margin-top:6px">Dự án: ' + esc(x.project ? x.project.name : 'Dùng chung') + '</div>' + link);
    }).join('') + '</div>';
    var reg = S.projects;
    var sched = all.filter(function (a) { return a.type === 'SCHEDULER' || a.type === 'SCHEDULED_AGENT'; });
    var botExtras = [];
    if (reg) botExtras.push(fold('Danh sách dự án & bot đăng ký', tbl(['Dự án', 'Site', 'Bot'], (reg.projects || []).map(function (p) {
      return '<tr><td><i class="dot" style="background:' + esc(p.color) + '"></i> <b>' + esc(p.name) + '</b>' + (p.primary ? ' <span class="chip">chính</span>' : '') + '</td><td>' + esc((p.sites || []).join(', ') || '-') + '</td><td>' + esc((reg.bots || []).filter(function (b) { return b.project === p.id; }).map(function (b) { return b.name; }).join(', ') || '-') + '</td></tr>';
    }).concat((reg.bots || []).some(function (b) { return !b.project; }) ? ['<tr><td><b>Dùng chung</b></td><td>-</td><td>' + esc(reg.bots.filter(function (b) { return !b.project; }).map(function (b) { return b.name; }).join(', ')) + '</td></tr>'] : [])), { summary: (reg.projects || []).length + ' dự án · ' + (reg.bots || []).length + ' bot' }));
    if (sched.length) botExtras.push(fold('Bộ lập lịch nội bộ của pacx-qa-workspace', tbl(['Tên', 'Trạng thái', 'Đang làm', 'Nhịp'], sched.map(function (a) { return '<tr><td><b>' + esc(a.shortName || a.name) + '</b></td><td>' + pill(a.status) + '</td><td>' + esc(a.latestActivity || a.currentExecution || '-') + '</td><td>' + esc(a.slot || '-') + '</td></tr>'; })), { summary: sched.length + ' lịch' }));
    if (botExtras.length) h += '<div style="display:grid;gap:10px;margin-top:12px">' + botExtras.join('') + '</div>';
    return h;
  }
  function renderBots() {
    setHTML('sec-bots', buildBotsHtml());
  }

  function renderOfficeNote() {
    var c = (S.agentRegistry && S.agentRegistry.counts) || {};
    var n = $('officeNote'); if (n) n.textContent = (S.officeLayout ? S.officeLayout.rooms.length : 0) + ' phòng · ' + (c.activeInOffice || 0) + ' bàn · ' + ((c.working || 0) + (c.processing || 0)) + ' đang làm · ' + (c.waiting || 0) + ' chờ';
  }

  /* ---------- events wiring ---------- */
  document.addEventListener('click', function (e) {
    var t = e.target.closest ? e.target : null; if (!t) return;
    var cp = t.closest('[data-copy]');
    if (cp) {
      var text = cp.getAttribute('data-copy');
      var done = function () { toast('Đã sao chép: ' + text); };
      if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
      else { fallbackCopy(text); done(); }
      return;
    }
    var site = t.closest('[data-authsite]');
    if (site) { authFilter.site = site.getAttribute('data-authsite'); renderAuth(); refreshTotp(true); return; }
    if (t.closest('#btnAiModules') || t.closest('#aiWarnBadge')) {
      setTimeout(function () { var c = $('aiRoutingCard'); if (c && c.scrollIntoView) c.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 80);
    }
    var det = t.closest('details.doc-ev');
    if (det && t.tagName === 'SUMMARY') {
      var did = det.getAttribute('data-docid');
      if (did) setTimeout(function () { docOpenEv[did] = det.open; }, 0);
    }
    var addDet = t.closest('#docAddPanel');
    if (addDet && t.tagName === 'SUMMARY') {
      setTimeout(function () { docAddOpen = addDet.open; }, 0);
    }
    var docFlt = t.closest('[data-docflt]');
    if (docFlt) {
      docFilter.tab = docFlt.getAttribute('data-docflt') || 'all';
      applyDocFilter();
      return;
    }
    if (t.closest('#btnDocScan')) {
      var sEl = $('docScanSite');
      act({ action: 'doc-scan', site: sEl ? sEl.value : 'SG' });
      return;
    }
    if (t.closest('#btnDocStop')) {
      act({ action: 'doc-stop' }, 'Dừng hàng đợi viết Doc của AI?');
      return;
    }
    if (t.closest('#btnDocAdd')) {
      var at = $('docAddTitle'), as = $('docAddSection');
      if (!at || !at.value.trim()) { toast('Cần nhập tiêu đề mục Doc', true); return; }
      act({ action: 'doc-toggle', subaction: 'add-item', title: at.value.trim(), docSection: as ? as.value.trim() : '' });
      at.value = ''; if (as) as.value = '';
      return;
    }
    var docSelAll = t.closest('[data-docsel]');
    if (docSelAll) {
      act({ action: 'doc-toggle', subaction: 'select-all', checked: docSelAll.getAttribute('data-docsel') === '1' });
      return;
    }
    var docRm = t.closest('[data-docrm]');
    if (docRm) {
      act({ action: 'doc-toggle', subaction: 'remove-item', id: docRm.getAttribute('data-docrm') });
      return;
    }
    var docClr = t.closest('[data-docclr]');
    if (docClr) {
      act({ action: 'doc-toggle', subaction: 'clear-error', id: docClr.getAttribute('data-docclr') });
      return;
    }
    var collectDocForm = function () {
      var upds = {};
      var chosen = [];
      document.querySelectorAll('.doc-chk').forEach(function (c) {
        var did2 = c.getAttribute('data-docid');
        if (!did2) return;
        var escId = did2.replace(/"/g, '\\"');
        var sInp = document.querySelector('.doc-sec-inp[data-docid="' + escId + '"]');
        var nInp = document.querySelector('.doc-note-inp[data-docid="' + escId + '"]');
        var mSel = document.querySelector('.doc-mode-sel[data-docid="' + escId + '"]');
        var fMap = {};
        document.querySelectorAll('.doc-fchk[data-docid="' + escId + '"]').forEach(function (fc) {
          var fid = fc.getAttribute('data-fchk');
          if (fid) fMap[fid] = fc.checked;
        });
        upds[did2] = {
          checked: c.checked,
          docSection: sInp ? sInp.value : undefined,
          note: nInp ? nInp.value : undefined,
          editMode: mSel ? mSel.value : undefined,
          followups: fMap,
        };
        if (c.checked) chosen.push(did2);
      });
      return { upds: upds, chosen: chosen };
    };
    var docFGo = t.closest('[data-docfgo]');
    if (docFGo) {
      var fgId = docFGo.getAttribute('data-docfgo');
      var dsElF = $('docScanSite');
      var dfF = collectDocForm();
      act(
        { action: 'doc-confirm', ids: [fgId], updates: dfF.upds, applyMode: 'live', followup: true, site: dsElF ? dsElF.value : 'SG' },
        'Cho AI kiểm tra nguồn code + Staging theo các điểm đã tích và hoàn thiện Google Doc?'
      );
      return;
    }
    if (t.closest('#btnTaskRun')) {
      var tidEl = $('taskRunId'), tsEl = $('taskRunSites');
      var tid = tidEl && tidEl.value;
      var tp: Record<string, any> = { action: 'run-task-spec', id: tid, sites: (tsEl && tsEl.value.trim().toUpperCase()) || 'SG' };
      document.querySelectorAll('.task-opt').forEach(function (cb) { tp[cb.getAttribute('data-opt')] = cb.checked; });
      act(tp, tp.live ? 'Chạy script #' + tid + ' trên Chrome PACX-QA đang đăng nhập?' : '');
      return;
    }
    var autoBtn = t.closest('[data-autostart]');
    if (autoBtn) {
      var sKind = autoBtn.getAttribute('data-autostart');
      var payload: Record<string, any> = { action: 'auto-test', suite: sKind };
      if (sKind === 'unit') {
        payload.target = ($('autoUnitTarget') && $('autoUnitTarget').value) || 'all';
        payload.scope = ($('autoUnitScope') && $('autoUnitScope').value.trim()) || '';
      } else if (sKind === 'api') {
        payload.site = ($('autoApiSite') && $('autoApiSite').value) || 'SG';
      } else if (sKind === 'perf') {
        payload.mode = ($('autoPerfMode') && $('autoPerfMode').value) || 'load';
        payload.target = ($('autoPerfTarget') && $('autoPerfTarget').value) || 'api-public';
        payload.site = ($('autoPerfSite') && $('autoPerfSite').value) || 'SG';
        payload.concurrency = ($('autoPerfConc') && $('autoPerfConc').value) || 10;
        payload.duration = ($('autoPerfDur') && $('autoPerfDur').value) || 15;
        payload.sla = ($('autoPerfSla') && $('autoPerfSla').value.trim()) || '';
        payload.url = ($('autoPerfUrl') && $('autoPerfUrl').value.trim()) || '';
      } else if (sKind === 'security' || sKind === 'security-ai') {
        payload.site = ($('autoSecSite') && $('autoSecSite').value) || 'SG';
        payload.scope = ($('autoSecScope') && $('autoSecScope').value.trim()) || '';
      }
      act(payload, sKind === 'security-ai' ? 'Chạy AI Audit bảo mật sâu với Cloudflare Security Skill?' : '');
      return;
    }
    if (t.closest('#btnMinorIssueScan')) {
      var msEl = $('minorScanSites');
      var mmEl = $('minorScanMode');
      var mwEl = $('minorWriteSheet');
      var siteList = ((msEl && msEl.value) || 'SG,MY,TH,PH').split(',');
      var scanMode = (mmEl && mmEl.value) || 'deep-safe';
      var writeSh = Boolean(!mwEl || mwEl.checked);
      act({
        action: 'minor-issue-scan',
        sites: siteList,
        scanMode: scanMode,
        writeSheet: writeSh,
      }, 'Quét sâu toàn dự án (' + scanMode + ') trên [' + siteList.join(', ') + ']' + (writeSh ? ' và xuất vào tab Google Sheet "minor issue dd/mm"?' : '?'));
      return;
    }
    if (t.closest('#btnSaveAutoSched')) {
      var days = Array.prototype.map.call(document.querySelectorAll('.auto-sch-day:checked'), function (c) { return Number(c.value); });
      var suites = Array.prototype.map.call(document.querySelectorAll('.auto-sch-suite:checked'), function (c) { return c.value; });
      act({
        action: 'auto-schedule',
        enabled: Boolean($('autoSchedEn') && $('autoSchedEn').checked),
        days: days,
        startHour: Number($('autoSchedStart') ? $('autoSchedStart').value : 8),
        endHour: Number($('autoSchedEnd') ? $('autoSchedEnd').value : 18),
        intervalMinutes: Number($('autoSchedInt') ? $('autoSchedInt').value : 240),
        site: $('autoSchedSite') ? $('autoSchedSite').value : 'SG',
        suites: suites,
      });
      return;
    }
    var docResume = t.closest('[data-docresume]');
    if (docResume) {
      var rid = docResume.getAttribute('data-docresume');
      var dsElR = $('docScanSite');
      var df = collectDocForm();
      act(
        { action: 'doc-confirm', ids: [rid], updates: df.upds, applyMode: 'live', resume: true, site: dsElR ? dsElR.value : 'SG' },
        'Tiếp tục đăng nốt các phần chưa cập nhật lên Google Doc (giữ nguyên Draft đã soạn và bỏ qua các Edit đã chèn)?'
      );
      return;
    }
    if (t.closest('#btnDocConfirm')) {
      var form = collectDocForm();
      if (!form.chosen.length) { toast('Hãy tích chọn ít nhất 1 mục Doc', true); return; }
      var mEl = $('docApplyMode');
      var dsEl = $('docScanSite');
      var modeVal = mEl ? mEl.value : 'live';
      act(
        { action: 'doc-confirm', ids: form.chosen, updates: form.upds, applyMode: modeVal, site: dsEl ? dsEl.value : 'SG' },
        'Xác nhận để Bot AI tự động chạy viết Doc cho ' + form.chosen.length + ' mục đã tích (' + (modeVal === 'draft-only' ? 'chỉ soạn Draft .md' : 'cập nhật trực tiếp Google Doc') + ')?'
      );
      return;
    }
    var cleanTaskBtn = t.closest('[data-cleantasksel]');
    if (cleanTaskBtn) {
      var modeT = cleanTaskBtn.getAttribute('data-cleantasksel');
      cleanupTaskSel = {};
      (S && S.tasks || []).forEach(function (x) {
        if (modeT === 'all' || (modeT === 'closed' && /^(CLOSED|DONE)$/i.test(String(x.stage || '')))) {
          cleanupTaskSel[String(x.id)] = true;
        }
      });
      renderCleanup();
      return;
    }
    var taskChkEl = t.closest('.task-chk');
    if (taskChkEl) {
      cleanupTaskSel[taskChkEl.value] = taskChkEl.checked;
      renderCleanup();
      return;
    }
    if (t.closest('#btnDeleteSelected')) {
      var ids = Object.keys(cleanupTaskSel).filter(function (k) { return !!cleanupTaskSel[k]; });
      if (ids.length) {
        act({ action: 'delete', ids: ids }, 'Xóa file report, state/<id>.json, logs/<id> và gates của ' + ids.length + ' task (' + ids.map(function (x) { return '#' + x; }).join(', ') + ') khỏi máy & Firestore? (Thư mục script tests/tasks/<id> nếu có vẫn giữ nguyên)');
        cleanupTaskSel = {};
      }
      return;
    }
    if (t.closest('#btnCleanupPreview')) {
      loadCleanupPreview(false);
      return;
    }
    var clChk = t.closest('.cleanup-acc-chk');
    if (clChk) {
      var em = clChk.getAttribute('data-email');
      if (em) authCleanupSel[em] = clChk.checked;
      renderCleanup();
      return;
    }
    var clSelBtn = t.closest('[data-cleanupsel]');
    if (clSelBtn) {
      var modeSel = clSelBtn.getAttribute('data-cleanupsel');
      authCleanupSel = {};
      var cands = (authCleanupPreview && authCleanupPreview.preview && authCleanupPreview.preview.candidates) || [];
      cands.forEach(function (c) {
        if (modeSel === 'all' || (modeSel === 'old' && !c.inDailyToday)) authCleanupSel[c.email] = true;
      });
      renderCleanup();
      return;
    }
    if (t.closest('#btnCleanupClose')) {
      authCleanupPreview = null; authCleanupSel = {}; renderCleanup();
      return;
    }
    function applyKeepEmails(keepList, releaseList, okMsg) {
      if (authCleanupBusy || !authCleanupPreview) return;
      authCleanupBusy = true; renderCleanup();
      fetch('/api/action', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-pacx-dash': '1' },
        body: JSON.stringify({ action: 'cleanup-keep', keepEmails: keepList || [], releaseEmails: releaseList || [] })
      })
        .then(function (r) { return r.json(); })
        .then(function (o) {
          authCleanupBusy = false;
          if (!o.ok) { toast('Lỗi cập nhật danh sách giữ: ' + (o.error || 'không rõ'), true); renderCleanup(); return; }
          authCleanupPreview.preview = o.preview || authCleanupPreview.preview;
          if (o.googleProvider) authCleanupPreview.googleProvider = o.googleProvider;
          (keepList || []).forEach(function (em) { delete authCleanupSel[em]; });
          toast(o.message || okMsg || 'Đã cập nhật danh sách giữ lại.');
          renderCleanup();
        })
        .catch(function (err) { authCleanupBusy = false; toast('Lỗi kết nối: ' + err.message, true); renderCleanup(); });
    }
    var keepBtn = t.closest('[data-keepemail]');
    if (keepBtn) {
      var kEm = keepBtn.getAttribute('data-keepemail');
      if (kEm) applyKeepEmails([kEm], [], 'Đã giữ lại ' + kEm);
      return;
    }
    var unkeepBtn = t.closest('[data-unkeepemail]');
    if (unkeepBtn) {
      var uEm = unkeepBtn.getAttribute('data-unkeepemail');
      if (uEm) applyKeepEmails([], [uEm], 'Đã bỏ giữ ' + uEm);
      return;
    }
    if (t.closest('#btnCleanupKeep')) {
      var chosenKeep = Object.keys(authCleanupSel).filter(function (k) { return !!authCleanupSel[k]; });
      if (!chosenKeep.length) { toast('Chưa tick tài khoản nào để giữ lại.', true); return; }
      applyKeepEmails(chosenKeep, [], 'Đã giữ lại ' + chosenKeep.length + ' tài khoản.');
      return;
    }
    var toggleDisc = t.closest('#btnToggleDiscordAuto');
    if (toggleDisc) {
      var nextVal = toggleDisc.getAttribute('data-next-auto') === '1';
      toggleDisc.disabled = true;
      fetch('/api/trello/discord/auto', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-pacx-dash': '1' },
        body: JSON.stringify({ enabled: nextVal })
      })
        .then(function (r) { return r.json(); })
        .then(function (o) {
          if (!o.ok) { toggleDisc.disabled = false; toast('Không đổi được trạng thái Auto Discord: ' + (o.error || 'lỗi'), true); return; }
          toast('Auto gửi Discord đã chuyển sang ' + (o.autoEnabled ? 'BẬT' : 'TẮT'));
          loadHub();
        })
        .catch(function (err) { toggleDisc.disabled = false; toast('Lỗi kết nối: ' + err.message, true); });
      return;
    }
    var editDisc = t.closest('[data-edit-discord]');
    if (editDisc || t.closest('#btnEditDiscordById')) {
      var edId = editDisc ? editDisc.getAttribute('data-edit-discord') : (($('discordMsgIdInput') && $('discordMsgIdInput').value) || discordManualIdVal || '').trim();
      if (!/^\d{10,30}$/.test(String(edId || ''))) { toast('Message ID Discord không hợp lệ (cần dãy số ID tin nhắn).', true); return; }
      discordEditState = { id: String(edId), content: '', loading: true, saving: false };
      renderCleanup();
      fetch('/api/trello/discord/messages/' + encodeURIComponent(edId))
        .then(function (r) { return r.json(); })
        .then(function (o) {
          if (!o.ok) {
            discordEditState = { id: '', content: '', loading: false, saving: false };
            toast('Không tải được tin Discord: ' + (o.error || 'lỗi'), true);
            renderCleanup();
            return;
          }
          discordEditState = { id: String(edId), content: String(o.content || ''), loading: false, saving: false };
          renderCleanup();
          var ta = $('discordEditInput');
          if (ta) ta.focus();
        })
        .catch(function (err) {
          discordEditState = { id: '', content: '', loading: false, saving: false };
          toast('Lỗi kết nối: ' + err.message, true);
          renderCleanup();
        });
      return;
    }
    if (t.closest('#btnCancelDiscordEdit')) {
      discordEditState = { id: '', content: '', loading: false, saving: false };
      renderCleanup();
      return;
    }
    if (t.closest('#btnSaveDiscordEdit')) {
      if (!discordEditState.id || discordEditState.saving) return;
      var taEl = $('discordEditInput');
      var nextContent = String((taEl && taEl.value) || discordEditState.content || '').trim();
      if (!nextContent) { toast('Nội dung tin nhắn không được để trống.', true); return; }
      if (nextContent.length > 2000) { toast('Nội dung vượt quá 2000 ký tự của Discord (' + nextContent.length + '/2000).', true); return; }
      discordEditState.content = nextContent;
      discordEditState.saving = true;
      renderCleanup();
      fetch('/api/trello/discord/messages/' + encodeURIComponent(discordEditState.id), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'x-pacx-dash': '1' },
        body: JSON.stringify({ content: nextContent })
      })
        .then(function (r) { return r.json(); })
        .then(function (o) {
          if (!o.ok) {
            discordEditState.saving = false;
            toast('Không sửa được tin Discord: ' + (o.error || 'lỗi'), true);
            renderCleanup();
            return;
          }
          var savedId = discordEditState.id;
          discordEditState = { id: '', content: '', loading: false, saving: false };
          toast('Đã cập nhật tin nhắn Discord #' + savedId);
          renderCleanup();
          loadHub();
        })
        .catch(function (err) {
          discordEditState.saving = false;
          toast('Lỗi kết nối: ' + err.message, true);
          renderCleanup();
        });
      return;
    }
    if (t.closest('#btnCancelDiscordConfirm')) {
      if (discordConfirmState.busy) return;
      discordConfirmState = { mode: '', id: '', count: 0, busy: false, manual: false };
      renderCleanup();
      return;
    }
    if (t.closest('#btnConfirmDiscordDelete')) {
      if (!discordConfirmState.mode || discordConfirmState.busy) return;
      var cState = { mode: discordConfirmState.mode, id: discordConfirmState.id, manual: discordConfirmState.manual };
      discordConfirmState.busy = true;
      renderCleanup();
      if (cState.mode === 'all') {
        fetch('/api/trello/discord/messages', {
          method: 'DELETE',
          headers: { 'x-pacx-dash': '1' }
        })
          .then(function (r) { return r.json(); })
          .then(function (o) {
            discordConfirmState = { mode: '', id: '', count: 0, busy: false, manual: false };
            toast('Đã xóa ' + (o.deletedCount || 0) + '/' + (o.total || 0) + ' tin nhắn Discord hôm nay.', !o.ok);
            renderCleanup();
            loadHub();
          })
          .catch(function (err) {
            discordConfirmState.busy = false;
            toast('Lỗi kết nối: ' + err.message, true);
            renderCleanup();
          });
      } else {
        fetch('/api/trello/discord/messages/' + encodeURIComponent(cState.id), {
          method: 'DELETE',
          headers: { 'x-pacx-dash': '1' }
        })
          .then(function (r) { return r.json(); })
          .then(function (o) {
            if (!o.ok) {
              discordConfirmState.busy = false;
              toast('Không xóa được tin Discord: ' + (o.error || 'lỗi'), true);
              renderCleanup();
              return;
            }
            if (cState.manual) discordManualIdVal = '';
            discordConfirmState = { mode: '', id: '', count: 0, busy: false, manual: false };
            toast('Đã xóa tin nhắn Discord #' + cState.id);
            renderCleanup();
            loadHub();
          })
          .catch(function (err) {
            discordConfirmState.busy = false;
            toast('Lỗi kết nối: ' + err.message, true);
            renderCleanup();
          });
      }
      return;
    }
    var delDisc = t.closest('[data-del-discord]');
    if (delDisc || t.closest('#btnDeleteDiscordById')) {
      var dmId = delDisc ? delDisc.getAttribute('data-del-discord') : (($('discordMsgIdInput') && $('discordMsgIdInput').value) || discordManualIdVal || '').trim();
      if (!/^\d{10,30}$/.test(String(dmId || ''))) { toast('Message ID Discord không hợp lệ (cần dãy số ID tin nhắn).', true); return; }
      discordConfirmState = { mode: 'one', id: String(dmId), count: 1, busy: false, manual: !delDisc };
      renderCleanup();
      var cBox = $('discordConfirmBox');
      if (cBox && cBox.scrollIntoView) cBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }
    if (t.closest('#btnSyncDiscordToday')) {
      var syncBtn = t.closest('#btnSyncDiscordToday');
      syncBtn.disabled = true;
      fetch('/api/trello/discord/messages/sync', {
        method: 'POST',
        headers: { 'x-pacx-dash': '1' }
      })
        .then(function (r) { return r.json(); })
        .then(function (o) {
          syncBtn.disabled = false;
          if (!o.ok) { toast('Không đồng bộ được: ' + (o.error || 'lỗi'), true); return; }
          toast('Đã đồng bộ Discord: thêm ' + (o.importedCount || 0) + ' tin hôm nay (tổng ' + ((o.messages || []).length) + ' tin).');
          loadHub();
        })
        .catch(function (err) { syncBtn.disabled = false; toast('Lỗi kết nối: ' + err.message, true); });
      return;
    }
    if (t.closest('#btnClearDiscordToday')) {
      var totalToday = (H && H.trello && H.trello.report && H.trello.report.discordMessages) ? H.trello.report.discordMessages.length : 0;
      discordConfirmState = { mode: 'all', id: '', count: totalToday, busy: false, manual: false };
      renderCleanup();
      var clrBox = $('discordConfirmBox');
      if (clrBox && clrBox.scrollIntoView) clrBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }
    if (t.closest('#btnCleanupConfirm')) {
      if (authCleanupBusy || !authCleanupPreview) return;
      var chosenEmails = Object.keys(authCleanupSel).filter(function (k) { return !!authCleanupSel[k]; });
      var staleTot = (authCleanupPreview.staleFirestore && authCleanupPreview.staleFirestore.total) || 0;
      if (!chosenEmails.length && !staleTot) { toast('Chưa chọn mục nào để xóa.', true); return; }
      if (!window.confirm('Xác nhận xóa thủ công ' + chosenEmails.length + ' tài khoản test' + (staleTot ? ' và ' + staleTot + ' doc Firestore cũ' : '') + ', đồng thời đồng bộ xóa lên Firebase 2FA (fa-job-2283d), Firestore workspace (qa-workspace-69911) và pacx-bot-data?')) return;
      authCleanupBusy = true; renderCleanup();
      fetch('/api/action', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-pacx-dash': '1' },
        body: JSON.stringify({ action: 'storage-cleanup-confirm', selectedEmails: chosenEmails, includeStaleFirestore: staleTot > 0 })
      })
        .then(function (r) { return r.json(); })
        .then(function (o) {
          authCleanupBusy = false;
          if (!o.ok) { toast('Lỗi dọn DB: ' + (o.error || 'không rõ'), true); renderCleanup(); return; }
          authCleanupPreview = null; authCleanupSel = {};
          toast(o.message || 'Đã dọn và đồng bộ xong.');
          loadHub(); if (window.tick) window.tick();
        })
        .catch(function (err) { authCleanupBusy = false; toast('Lỗi kết nối: ' + err.message, true); renderCleanup(); });
      return;
    }
  });
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t.id === 'selAiProfile' && t.value) act({ action: 'set-ai', profile: t.value, clearAssign: true });
    if (t.id === 'selAiOverride' && t.value) {
      var v = t.value;
      if (v === 'reset') act({ action: 'set-ai', kind: 'reset', spec: 'reset' });
      else if (v.indexOf('all:') === 0) act({ action: 'set-ai', kind: 'all', spec: v.slice(4) });
    }
    if (t.classList && t.classList.contains('ai-kind-sel')) {
      var kName = t.getAttribute('data-aikind');
      if (kName) act({ action: 'set-ai', kind: kName, spec: t.value || 'reset' });
    }
    if (t.classList && t.classList.contains('doc-chk')) {
      var dcId = t.getAttribute('data-docid');
      if (dcId) act({ action: 'doc-toggle', id: dcId, checked: t.checked });
    }
    if (t.classList && t.classList.contains('doc-sec-inp')) {
      var dsId = t.getAttribute('data-docid');
      if (dsId) act({ action: 'doc-toggle', id: dsId, docSection: t.value });
    }
    if (t.classList && t.classList.contains('doc-mode-sel')) {
      var dmId = t.getAttribute('data-docid');
      if (dmId) act({ action: 'doc-toggle', id: dmId, editMode: t.value });
    }
    if (t.classList && t.classList.contains('doc-note-inp')) {
      var dnId = t.getAttribute('data-docid');
      if (dnId) act({ action: 'doc-toggle', id: dnId, note: t.value });
    }
    if (t.classList && t.classList.contains('doc-fchk')) {
      var dfId = t.getAttribute('data-docid');
      var fid = t.getAttribute('data-fchk');
      if (dfId && fid) act({ action: 'doc-toggle', subaction: 'toggle-followup', id: dfId, fid: fid, checked: t.checked });
    }
    if (t.id === 'fltProject') { filters.project = t.value; renderEvents(); }
    if (t.id === 'fltAgent') { filters.agent = t.value; renderEvents(); }
    if (t.id === 'fltStatus') { filters.status = t.value; renderEvents(); }
  });
  document.addEventListener('input', function (e) {
    var t = e.target;
    if (t.id === 'fltSearch') { filters.q = t.value; clearTimeout((renderEvents as any)._t); (renderEvents as any)._t = setTimeout(renderEvents, 200); }
    if (t.id === 'authSearch') { authFilter.q = t.value; clearTimeout((renderAuth as any)._t); (renderAuth as any)._t = setTimeout(function () { renderAuth(); refreshTotp(true); }, 250); }
    if (t.id === 'docFilterSearch') { docFilter.q = t.value; applyDocFilter(); }
    if (t.id === 'weeklyEmailEditor') { weeklyReportState.customBody = t.value; }
    if (t.id === 'discordMsgIdInput') { discordManualIdVal = t.value; }
    if (t.id === 'discordEditInput') {
      discordEditState.content = t.value;
      var cntEl = $('discordEditCount');
      if (cntEl) {
        var len = t.value.length;
        cntEl.textContent = len + '/2000';
        cntEl.classList.toggle('is-over', len > 2000);
      }
    }
  });
  function fallbackCopy(text) {
    var ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (_) { /* nothing else to try */ } ta.remove();
  }
  document.addEventListener('click', function (e) {
    var btn = e.target && (e.target as HTMLElement).closest ? (e.target as HTMLElement).closest('[data-weekly-act]') : null;
    if (!btn) return;
    var wa = btn.getAttribute('data-weekly-act');
    if (wa === 'refresh') loadWeeklyReport(true);
    if (wa === 'mode-preview' && weeklyReportState.data) {
      weeklyReportState.editMode = false;
      renderWeeklyReport();
    }
    if (wa === 'mode-edit' && weeklyReportState.data) {
      weeklyReportState.editMode = true;
      renderWeeklyReport();
    }
    if (wa === 'reset-edit' && weeklyReportState.data) {
      weeklyReportState.customBody = '';
      toast('Đã khôi phục nội dung email mặc định');
      renderWeeklyReport();
    }
    if (wa === 'tab-tasks' && weeklyReportState.data) {
      weeklyReportState.sideTab = 'tasks';
      renderWeeklyReport();
    }
    if (wa === 'tab-messages' && weeklyReportState.data) {
      weeklyReportState.sideTab = 'messages';
      renderWeeklyReport();
    }
    if (wa === 'copy-subject' && weeklyReportState.data) {
      var subj = weeklyReportState.data.subject || '';
      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(subj).then(function () { toast('Đã copy tiêu đề: ' + subj); }, function () { fallbackCopy(subj); toast('Đã copy tiêu đề!'); });
      } else { fallbackCopy(subj); toast('Đã copy tiêu đề!'); }
    }
    if (wa === 'copy' && weeklyReportState.data) {
      var txt = weeklyReportState.customBody || weeklyReportState.data.bodyText || weeklyReportState.data.fullEmailText || '';
      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(txt).then(function () { toast('Đã copy nội dung Weekly QA Report!'); }, function () { fallbackCopy(txt); toast('Đã copy nội dung Weekly QA Report!'); });
      } else {
        fallbackCopy(txt);
        toast('Đã copy nội dung Weekly QA Report!');
      }
    }
  });
  // office.js writes action results into #floorMsg (Task section); mirror them as a toast so every section sees them
  var fm = $('floorMsg');
  if (fm && window.MutationObserver) new MutationObserver(function () { if (!fm.hidden && fm.textContent) toast(fm.textContent, fm.classList.contains('err')); }).observe(fm, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });

  if (window.PacxDayNight) window.PacxDayNight.mountControl($('pxTheme'));
  (function initNavCollapse() {
    var appEl = $('app');
    var btn = $('btnNavToggle');
    if (!appEl || !btn) return;
    try {
      if (localStorage.getItem('pacx.navCollapsed') === '1') appEl.classList.add('is-nav-collapsed');
    } catch (_) {}
    btn.addEventListener('click', function () {
      var collapsed = appEl.classList.toggle('is-nav-collapsed');
      try { localStorage.setItem('pacx.navCollapsed', collapsed ? '1' : '0'); } catch (_) {}
    });
  })();
  route();
  loadState();
  loadHub();
  connectSSE();
})();
