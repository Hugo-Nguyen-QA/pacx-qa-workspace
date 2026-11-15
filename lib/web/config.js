/*
 * Section "Cấu hình" (#config): the owner's account adds, edits or turns off projects and bots (config/projects.json).
 * Layout: one card per project with its bots (live online/offline dot); a click opens an editor panel on the right.
 * Fields are checked while typing (same rules as lib/projects.mjs, which checks again on save); Save is blocked while
 * an error remains. Ctrl+S saves, Esc closes the panel. Nothing is written before "Lưu cấu hình".
 */
(function () {
  'use strict';
  var root = function () { return document.getElementById('cfgRoot'); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
  var PROPS = [['desk', 'Bàn làm việc + tủ máy'], ['vault', 'Két sắt (bảo mật)'], ['board', 'Bảng Trello'], ['rack', 'Tủ máy chủ + ăng-ten']];
  var BUILTIN = { self: 'Bot điều phối', auth: 'Có sẵn', trello: 'Có sẵn', devwatch: 'Có sẵn' };
  var PALETTE = ['#14b8a6', '#f97316', '#8b5cf6', '#ec4899', '#0ea5e9', '#84cc16', '#eab308', '#ef4444'];
  var st = { me: null, model: null, saved: null, savedIds: { projects: {}, bots: {} }, msg: null, log: [], busy: false, edit: null, pw: false, showPw: false, probe: {}, loginErr: '', tried: false };

  /* ---------- server ---------- */
  function api(path, body) {
    var opt = body === undefined ? { headers: { accept: 'application/json' } } : { method: 'POST', headers: { 'content-type': 'application/json', 'x-pacx-dash': '1' }, body: JSON.stringify(body) };
    return fetch(path, opt).then(function (r) { return r.json().catch(function () { return { ok: false, error: 'HTTP ' + r.status }; }).then(function (j) { j.status = r.status; return j; }); });
  }
  function load() {
    return api('/api/admin/me').then(function (me) {
      st.me = me;
      if (!me.user) { render(); return; }
      if (dirty() && st.model) { render(); return; } // keep unsaved edits
      return api('/api/admin/registry').then(function (r) {
        if (!r.ok) { flash('bad', esc(r.error || 'Không đọc được cấu hình')); return; }
        adopt(r.registry, r.log);
        var notes = (r.errors || []).concat(r.warnings || []);
        if (notes.length) flash('warn', notes.map(esc).join('<br>')); else render();
      });
    }).catch(function (e) { flash('bad', 'Mất kết nối tới dashboard: ' + esc(e.message)); });
  }
  function adopt(reg, log) {
    st.saved = JSON.stringify(reg);
    st.model = JSON.parse(st.saved);
    st.savedIds = { projects: {}, bots: {} };
    reg.projects.forEach(function (p) { st.savedIds.projects[p.id] = 1; });
    reg.bots.forEach(function (b) { st.savedIds.bots[b.id] = 1; });
    if (log) st.log = log;
  }
  var dirty = function () { var d = Boolean(st.model) && JSON.stringify(st.model) !== st.saved; window.__pacxDirty = d; return d; };
  function flash(kind, html) { st.msg = kind ? { kind: kind, html: html } : null; render(); if (kind === 'ok') setTimeout(function () { if (st.msg && st.msg.kind === 'ok') { st.msg = null; renderBar(); } }, 6000); }

  /* ---------- validation (mirrors lib/projects.mjs) ---------- */
  function validate() {
    var m = st.model, err = {}, warn = {}, list = [];
    var add = function (key, msg) { if (!err[key]) { err[key] = msg; list.push(msg); } };
    if (!m) return { err: err, warn: warn, list: list };
    var pids = {};
    m.projects.forEach(function (p, i) {
      var n = p.name || p.id || 'dự án mới';
      if (!ID.test(p.id || '')) add('projects:' + i + ':id', n + ': mã chỉ gồm a-z, 0-9, dấu - (bắt đầu bằng chữ hoặc số)');
      else if (pids[p.id]) add('projects:' + i + ':id', n + ': trùng mã với dự án khác');
      pids[p.id] = 1;
      if (!String(p.name || '').trim()) add('projects:' + i + ':name', n + ': cần tên hiển thị');
    });
    var bids = {}, ports = {};
    m.bots.forEach(function (b, i) {
      var n = b.name || b.id || 'bot mới', k = 'bots:' + i + ':';
      if (!ID.test(b.id || '')) add(k + 'id', n + ': mã chỉ gồm a-z, 0-9, dấu -');
      else if (bids[b.id]) add(k + 'id', n + ': trùng mã với bot khác');
      bids[b.id] = 1;
      if (b.port != null && b.port !== '') {
        if (!(Number.isInteger(b.port) && b.port > 0 && b.port < 65536)) add(k + 'port', n + ': cổng từ 1 đến 65535');
        else if (ports[b.port]) add(k + 'port', n + ': cổng ' + b.port + ' đã dùng cho ' + ports[b.port]);
        else ports[b.port] = n;
      }
      if (b.project && !pids[b.project]) add(k + 'project', n + ': dự án không tồn tại');
      if (b.health && b.health.charAt(0) !== '/') add(k + 'health', n + ': đường dẫn phải bắt đầu bằng /');
      if (b.page && b.page.charAt(0) !== '/') add(k + 'page', n + ': đường dẫn phải bắt đầu bằng /');
      if (b.start && !b.dir) add(k + 'dir', n + ': có lệnh chạy thì cần thư mục');
      if (b.buildScript && !/^[\w:.-]{1,40}$/.test(b.buildScript)) add(k + 'buildScript', n + ': chỉ là tên npm script, ví dụ build');
      if (b.adapter === 'self' && (!b.port || !b.start || !b.dir)) add(k + 'port', n + ': bot điều phối cần cổng, thư mục và lệnh chạy');
      if ((b.adapter || 'generic') === 'generic' && b.port && !b.health) warn[k + 'health'] = 'Nên có, để biết bot sống hay chết';
    });
    return { err: err, warn: warn, list: list };
  }

  /* ---------- live status from the dashboard state ---------- */
  function botStatus(b) {
    if (!st.savedIds.bots[b.id]) return ['is-new', 'chưa lưu'];
    if (b.enabled === false) return ['is-off', 'đang tắt'];
    var S = window.PacxUI && window.PacxUI.state && window.PacxUI.state();
    var a = S && S.agentRegistry && (S.agentRegistry.activeAgents || []).find(function (x) { return x.id === 'bot:' + b.id; });
    if (b.adapter === 'self') return ['is-on', 'online'];
    if (!a) return b.port ? ['is-unknown', 'chưa thấy'] : ['is-unknown', b.where || 'không có cổng'];
    var s = String(a.status || '').toUpperCase();
    if (s === 'DISCONNECTED') return ['is-down', 'offline'];
    if (/WORKING|PROCESSING/.test(s)) return ['is-busy', 'đang làm'];
    if (s === 'FAILED') return ['is-down', 'lỗi'];
    return ['is-on', 'online'];
  }

  /* ---------- render ---------- */
  function render() {
    var el = root(); if (!el) return;
    var me = st.me;
    if (!me) { el.innerHTML = '<div class="card"><p class="muted">Đang tải...</p></div>'; return; }
    if (!me.hasAccount) {
      el.innerHTML = '<div class="card cfgx-login"><h2>Chưa có tài khoản quản trị</h2><p>Tạo tài khoản trên máy đang chạy bot:</p><p><code>node bot.mjs admin create hugo</code></p><p class="small muted">Lệnh in mật khẩu ngẫu nhiên một lần.</p></div>';
      return;
    }
    if (!me.user) { el.innerHTML = loginHtml(); var u = document.getElementById('cfgUser'); if (u && !u.value) u.focus(); return; }
    var focus = document.activeElement && document.activeElement.id;
    el.innerHTML = '<div class="cfgx-bar" id="cfgBar"></div><div id="cfgMsg"></div><div id="cfgGate"></div><div class="cfgx-grid" id="cfgGrid"></div>' + logHtml() + '<div id="cfgDrawer"></div>';
    renderBar(); renderGateCard(); renderGrid(); renderDrawer();
    if (focus && document.getElementById(focus)) document.getElementById(focus).focus();
  }

  function loginHtml() {
    var me = st.me;
    return '<form class="card cfgx-login" id="cfgLogin" autocomplete="on" novalidate>' +
      '<div class="cfgx-login-h"><span class="cfgx-lock" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg></span><div><h2>Đăng nhập quản trị</h2><p class="small muted">Chỉ chủ tài khoản được thêm, sửa dự án và bot. Xem dashboard thì không cần đăng nhập.</p></div></div>' +
      '<div class="cfgx-f"><label for="cfgUser">Tên đăng nhập</label><input id="cfgUser" name="username" autocomplete="username" autocapitalize="off" spellcheck="false" required></div>' +
      '<div class="cfgx-f"><label for="cfgPass">Mật khẩu</label><div class="cfgx-pw"><input id="cfgPass" name="password" type="' + (st.showPw ? 'text' : 'password') + '" autocomplete="current-password" required><button type="button" class="btn sm ghost" data-act="show-pw" aria-pressed="' + st.showPw + '">' + (st.showPw ? 'Ẩn' : 'Hiện') + '</button></div></div>' +
      (st.loginErr ? '<p class="cfgx-err" role="alert">' + esc(st.loginErr) + '</p>' : '') +
      (me.lockedMin ? '<p class="cfgx-err" role="alert">Sai quá nhiều lần, thử lại sau ' + me.lockedMin + ' phút.</p>' : '') +
      '<button type="submit" class="btn primary cfgx-wide"' + (st.busy ? ' disabled' : '') + '>' + (st.busy ? 'Đang kiểm tra...' : 'Đăng nhập') + '</button>' +
      '<p class="small muted" style="margin:10px 0 0">Quên mật khẩu: chạy <code>node bot.mjs admin reset</code> trên máy chạy bot.</p></form>';
  }

  function renderBar() {
    var bar = document.getElementById('cfgBar'); if (!bar) return;
    var v = validate(), d = dirty();
    var state = v.list.length ? '<span class="cfgx-state is-bad">' + v.list.length + ' lỗi cần sửa</span>' : d ? '<span class="cfgx-state is-warn">Có thay đổi chưa lưu</span>' : '<span class="cfgx-state is-ok">Đã lưu</span>';
    bar.innerHTML = '<div class="cfgx-who"><span class="cfgx-avatar" aria-hidden="true">' + esc(String(st.me.user || '?').charAt(0).toUpperCase()) + '</span><span><b>' + esc(st.me.user) + '</b><small>Quản trị</small></span></div>' + state +
      '<span class="cfgx-btns"><button type="button" class="btn sm ghost" data-act="toggle-pw">Đổi mật khẩu</button><button type="button" class="btn sm ghost" data-act="logout">Đăng xuất</button>' +
      '<button type="button" class="btn" data-act="revert"' + (d ? '' : ' disabled') + '>Hoàn tác</button>' +
      '<button type="button" class="btn primary" data-act="save" title="Ctrl+S"' + (d && !st.busy ? '' : ' disabled') + '>' + (st.busy ? 'Đang lưu...' : 'Lưu cấu hình') + '</button></span>';
    var msg = document.getElementById('cfgMsg');
    if (msg) msg.innerHTML = (st.msg ? '<div class="banner is-' + st.msg.kind + '" role="status"><div class="grow">' + st.msg.html + '</div><button type="button" class="btn sm ghost" data-act="close-msg">Đóng</button></div>' : '') +
      (v.list.length && d && st.tried ? '<div class="banner is-bad"><div class="grow"><b>Chưa lưu được.</b> ' + v.list.slice(0, 4).map(esc).join(' · ') + (v.list.length > 4 ? ' ...' : '') + '</div></div>' : '') +
      (st.pw ? pwHtml() : '');
  }

  function pwHtml() {
    return '<form id="cfgPw" class="card cfgx-pwcard" autocomplete="off"><div class="card-h"><h2>Đổi mật khẩu</h2><span class="sub">Ít nhất 10 ký tự. Đổi xong sẽ phải đăng nhập lại.</span></div><div class="cfgx-row">' +
      '<div class="cfgx-f"><label for="pwCur">Mật khẩu hiện tại</label><input id="pwCur" type="password" autocomplete="current-password" required></div>' +
      '<div class="cfgx-f"><label for="pwNew">Mật khẩu mới</label><input id="pwNew" type="password" autocomplete="new-password" minlength="10" required></div>' +
      '<div class="cfgx-f"><label for="pwNew2">Nhập lại</label><input id="pwNew2" type="password" autocomplete="new-password" minlength="10" required></div></div>' +
      '<div class="cfgx-actions"><button type="button" class="btn" data-act="toggle-pw">Huỷ</button><button type="submit" class="btn primary">Lưu mật khẩu</button></div></form>';
  }

  function botRow(b, i) {
    var s = botStatus(b), sel = st.edit && st.edit.kind === 'bot' && st.edit.i === i;
    return '<button type="button" class="cfgx-bot' + (sel ? ' is-sel' : '') + (b.enabled === false ? ' is-disabled' : '') + '" data-act="edit-bot" data-i="' + i + '" data-status-bot="' + esc(b.id) + '">' +
      '<i class="cfgx-sw" style="background:' + esc(b.color) + '"></i>' +
      '<span class="cfgx-bot-n"><b>' + esc(b.name || b.id || 'Bot mới') + '</b><small>' + esc(b.label || (b.adapter && BUILTIN[b.adapter]) || '') + '</small></span>' +
      (b.port ? '<span class="chip">:' + esc(b.port) + '</span>' : '') +
      '<span class="cfgx-st ' + s[0] + '"><i></i>' + esc(s[1]) + '</span>' +
      '<svg class="cfgx-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></button>';
  }

  function renderGrid() {
    var g = document.getElementById('cfgGrid'); if (!g) return;
    var m = st.model; if (!m) { g.innerHTML = '<div class="card"><p class="muted">Đang tải cấu hình...</p></div>'; return; }
    var v = validate();
    var cards = m.projects.map(function (p, pi) {
      var bots = m.bots.map(function (b, i) { return [b, i]; }).filter(function (x) { return x[0].project === p.id; });
      var sel = st.edit && st.edit.kind === 'project' && st.edit.i === pi;
      var bad = Object.keys(v.err).some(function (k) { return k.indexOf('projects:' + pi + ':') === 0; });
      return '<section class="cfgx-proj' + (sel ? ' is-sel' : '') + (bad ? ' is-bad' : '') + '" style="--pc:' + esc(p.color) + '">' +
        '<header><button type="button" class="cfgx-proj-h" data-act="edit-project" data-i="' + pi + '"><span class="cfgx-proj-dot"></span><span><b>' + esc(p.name || p.id || 'Dự án mới') + '</b>' + (p.primary ? ' <span class="chip">chính</span>' : '') + (!st.savedIds.projects[p.id] ? ' <span class="chip is-new">mới</span>' : '') +
        '<small>' + ((p.sites || []).length ? esc(p.sites.join(' · ')) : 'chưa có site') + ' · ' + bots.length + ' bot</small></span><span class="cfgx-edit">Sửa</span></button></header>' +
        '<div class="cfgx-bots">' + (bots.length ? bots.map(function (x) { return botRow(x[0], x[1]); }).join('') : '<p class="small muted cfgx-empty">Chưa có bot nào.</p>') + '</div>' +
        '<footer><button type="button" class="btn sm" data-act="add-bot" data-project="' + esc(p.id) + '">+ Thêm bot</button></footer></section>';
    });
    var shared = m.bots.map(function (b, i) { return [b, i]; }).filter(function (x) { return !x[0].project; });
    if (shared.length) cards.push('<section class="cfgx-proj" style="--pc:#64748b"><header><div class="cfgx-proj-h is-static"><span class="cfgx-proj-dot"></span><span><b>Dùng chung</b><small>Bot phục vụ mọi dự án · ' + shared.length + ' bot</small></span></div></header><div class="cfgx-bots">' + shared.map(function (x) { return botRow(x[0], x[1]); }).join('') + '</div><footer><button type="button" class="btn sm" data-act="add-bot" data-project="">+ Thêm bot dùng chung</button></footer></section>');
    cards.push('<button type="button" class="cfgx-add" data-act="add-project"><span aria-hidden="true">+</span><b>Thêm dự án</b><small>Mỗi dự án có một dãy riêng trong văn phòng 3D</small></button>');
    g.innerHTML = cards.join('');
  }

  /* ---------- editor panel ---------- */
  function f(label, kind, i, k, value, o) {
    o = o || {};
    var id = 'cfg-' + kind + '-' + i + '-' + k, key = kind + ':' + i + ':' + k;
    var attrs = ' id="' + id + '" data-list="' + kind + '" data-i="' + i + '" data-k="' + k + '"' + (o.ro ? ' readonly' : '') + (o.ph ? ' placeholder="' + esc(o.ph) + '"' : '') + ' aria-describedby="' + id + '-m"';
    var input;
    if (o.type === 'select') input = '<select' + attrs + '>' + o.options.map(function (x) { return '<option value="' + esc(x[0]) + '"' + (String(x[0]) === String(value == null ? '' : value) ? ' selected' : '') + '>' + esc(x[1]) + '</option>'; }).join('') + '</select>';
    else if (o.type === 'color') input = '<div class="cfgx-color"><input type="color"' + attrs + ' value="' + esc(value || '#64748b') + '"><span>' + esc(value || '') + '</span><span class="cfgx-swatches">' + PALETTE.map(function (c) { return '<button type="button" class="cfgx-swatch" style="background:' + c + '" data-act="pick-color" data-kind="' + kind + '" data-i="' + i + '" data-color="' + c + '" aria-label="Màu ' + c + '"></button>'; }).join('') + '</span></div>';
    else if (o.type === 'toggle') return '<label class="cfgx-toggle"><input type="checkbox"' + attrs + (value ? ' checked' : '') + '><span class="cfgx-tg" aria-hidden="true"></span><span><b>' + esc(label) + '</b>' + (o.hint ? '<small>' + esc(o.hint) + '</small>' : '') + '</span></label>';
    else input = '<input type="' + (o.type || 'text') + '"' + attrs + ' value="' + esc(value == null ? '' : value) + '"' + (o.type === 'number' ? ' min="1" max="65535" inputmode="numeric"' : '') + ' autocomplete="off" spellcheck="false">';
    return '<div class="cfgx-f' + (o.wide ? ' is-wide' : '') + '"><label for="' + id + '">' + esc(label) + (o.req ? ' <span class="cfgx-req">*</span>' : '') + '</label>' + input +
      '<small id="' + id + '-m" class="cfgx-m" data-msg="' + key + '" data-hint="' + esc(o.hint || '') + '">' + esc(o.hint || '') + '</small></div>';
  }

  function renderDrawer() {
    var d = document.getElementById('cfgDrawer'); if (!d) return;
    var e = st.edit, m = st.model;
    document.body.classList.toggle('cfgx-open', Boolean(e && m));
    if (!e || !m) { d.innerHTML = ''; renderDrawer._key = null; return; }
    var html = '';
    if (e.kind === 'project') {
      var p = m.projects[e.i]; if (!p) { st.edit = null; d.innerHTML = ''; return; }
      var saved = st.savedIds.projects[p.id], used = m.bots.some(function (b) { return b.project === p.id; });
      html = head('Dự án', p.name || 'Dự án mới', p.color) + '<div class="cfgx-body">' +
        group('Thông tin', f('Tên hiển thị', 'projects', e.i, 'name', p.name, { req: true, ph: 'vd Shop X' }) +
          f('Mã', 'projects', e.i, 'id', p.id, { req: true, ro: saved, ph: 'vd shop-x', hint: saved ? 'Mã đã lưu không đổi được' : 'a-z, 0-9, dấu -. Dùng để gắn bot vào dự án' }) +
          f('Màu', 'projects', e.i, 'color', p.color, { type: 'color' }) +
          f('Site', 'projects', e.i, 'sites', (p.sites || []).join(', '), { ph: 'vd SG, MY, TH', hint: 'Cách nhau bởi dấu phẩy. Site của dự án chính là các cột trong 3D' }) +
          f('Mô tả', 'projects', e.i, 'description', p.description, { wide: true, ph: 'Không bắt buộc' })) +
        (p.primary ? '' : group('Quy trình QA (tuỳ chọn)', f('Thư mục QA của dự án', 'projects', e.i, 'qaRoot', p.qaRoot, { wide: true, ph: 'S:\\JOB\\ShopX', hint: 'Repo tài liệu QA, cùng cấu trúc với repo PACX (project/knowledge, outputs/reports, playbooks). Có thư mục này thì chạy được: node bot.mjs run <ID> --project ' + (p.id || '<mã>') }) +
          f('Site mặc định', 'projects', e.i, 'defaultSite', p.defaultSite, { ph: (p.sites || [])[0] || 'vd VN', hint: 'Dùng khi task không ghi site' }))) +
        '<div class="cfgx-actions">' + (p.primary ? '<span class="chip">Đây là dự án chính</span>' : '<button type="button" class="btn sm" data-act="primary" data-i="' + e.i + '">Đặt làm dự án chính</button>') +
        '<span class="grow"></span><button type="button" class="btn sm danger" data-act="del-project" data-i="' + e.i + '"' + (used || p.primary ? ' disabled title="' + (p.primary ? 'Dự án chính không xoá được' : 'Chuyển hoặc xoá các bot của dự án trước') + '"' : '') + '>Xoá dự án</button></div></div>';
    } else {
      var b = m.bots[e.i]; if (!b) { st.edit = null; d.innerHTML = ''; return; }
      var savedB = st.savedIds.bots[b.id], builtIn = b.adapter && b.adapter !== 'generic', self = b.adapter === 'self';
      var pr = st.probe[e.i];
      var projOpts = [['', 'Dùng chung (mọi dự án)']].concat(m.projects.map(function (p) { return [p.id, p.name || p.id]; }));
      html = head(builtIn ? 'Bot ' + BUILTIN[b.adapter].toLowerCase() : 'Bot', b.name || 'Bot mới', b.color) + '<div class="cfgx-body">' +
        (self ? '<div class="banner"><div class="grow small">Bot này chạy chính dashboard, nên luôn bật; cổng, thư mục và lệnh chạy không sửa ở đây.</div></div>' : '') +
        group('Cơ bản', f('Tên hiển thị', 'bots', e.i, 'name', b.name, { req: true, ph: 'vd shop-x-bot' }) +
          f('Mã', 'bots', e.i, 'id', b.id, { req: true, ro: savedB || builtIn, ph: 'vd shop-x-bot', hint: savedB ? 'Mã đã lưu không đổi được' : 'a-z, 0-9, dấu -' }) +
          f('Thuộc dự án', 'bots', e.i, 'project', b.project || '', { type: 'select', options: projOpts }) +
          f('Nhãn ngắn', 'bots', e.i, 'label', b.label, { ph: 'vd Thanh toán', hint: 'Hiện cạnh tên trong văn phòng 3D' }) +
          f('Màu', 'bots', e.i, 'color', b.color, { type: 'color' }) +
          f('Hình trong văn phòng 3D', 'bots', e.i, 'props', b.props || 'desk', { type: 'select', options: PROPS })) +
        group('Kết nối', f('Cổng HTTP', 'bots', e.i, 'port', b.port, { type: 'number', ro: self, ph: 'vd 3100', hint: 'Để trống nếu bot không có web (vd chạy trên GitHub Actions)' }) +
          f('Đường dẫn kiểm tra sống', 'bots', e.i, 'health', b.health, { ph: '/health', hint: 'Trả mã 2xx là online. JSON có "activity" sẽ hiện thành việc đang làm' }) +
          '<div class="cfgx-f is-wide"><div class="cfgx-probe"><button type="button" class="btn sm" data-act="probe" data-i="' + e.i + '"' + (b.port ? '' : ' disabled') + '>Kiểm tra kết nối</button>' +
          (pr ? '<span class="cfgx-st ' + (pr.busy ? 'is-unknown' : pr.online ? 'is-on' : 'is-down') + '"><i></i>' + esc(pr.busy ? 'đang thử...' : pr.online ? 'online (HTTP ' + pr.status + ')' : 'không trả lời' + (pr.error ? ' (' + pr.error + ')' : pr.status ? ' (HTTP ' + pr.status + ')' : '')) + '</span>' + (pr.sample ? '<code class="cfgx-sample">' + esc(pr.sample) + '</code>' : '') : '<span class="small muted">Thử gọi http://127.0.0.1:' + esc(b.port || '...') + esc(b.health || '/') + '</span>') + '</div></div>' +
          f('Trang riêng của bot', 'bots', e.i, 'page', b.page, { ph: '/', hint: 'Có thì mục Bot đồng hành hiện nút mở trang' })) +
        group('Khởi động cùng start-all', (self ? '' : f('Đang bật', 'bots', e.i, 'enabled', b.enabled !== false, { type: 'toggle', hint: 'Tắt thì start-all không chạy bot này và 3D ẩn khu của nó' })) +
          f('Thư mục', 'bots', e.i, 'dir', b.dir, { wide: true, ro: self, ph: 'S:\\shop-x-bot' }) +
          f('Lệnh chạy bằng node', 'bots', e.i, 'start', (b.start || []).join(' '), { wide: true, ro: self, ph: 'src/server.js', hint: 'Các phần cách nhau bởi dấu cách. Để trống nếu bot tự chạy ở nơi khác' })) +
        '<details class="cfgx-adv"' + (b.buildScript || b.buildCheck || b.where || b.freePort ? ' open' : '') + '><summary>Nâng cao</summary><div class="cfgx-row">' +
          f('npm script build', 'bots', e.i, 'buildScript', b.buildScript, { ph: 'build', hint: 'Chạy khi thiếu file dưới đây' }) +
          f('File cần có sau build', 'bots', e.i, 'buildCheck', b.buildCheck, { ph: 'dist/server.js' }) +
          f('Chạy ở đâu (nếu không có cổng)', 'bots', e.i, 'where', b.where, { ph: 'vd GitHub Actions' }) +
          f('Giải phóng cổng khi khởi động', 'bots', e.i, 'freePort', b.freePort === true, { type: 'toggle', hint: 'start-all tắt tiến trình đang giữ cổng này. Chỉ bật khi chắc cổng là của bot này' }) +
        '</div></details>' +
        (builtIn ? '' : '<div class="cfgx-actions"><span class="grow"></span><button type="button" class="btn sm danger" data-act="del-bot" data-i="' + e.i + '">Xoá bot</button></div>') + '</div>';
    }
    var key = e.kind + ':' + e.i, anim = renderDrawer._key !== key; renderDrawer._key = key;
    d.innerHTML = '<div class="cfgx-backdrop" data-act="close-edit"></div><aside class="cfgx-drawer' + (anim ? ' is-anim' : '') + '" role="dialog" aria-modal="false" aria-label="Sửa">' + html +
      '<div class="cfgx-foot"><span class="small muted">Thay đổi chỉ được ghi khi bấm Lưu cấu hình</span><span class="grow"></span><button type="button" class="btn primary" data-act="close-edit">Xong</button></div></aside>';
    updateMessages();
  }
  function head(kind, title, color) {
    return '<div class="cfgx-dh" style="--pc:' + esc(color || '#64748b') + '"><span class="cfgx-proj-dot"></span><div><small>' + esc(kind) + '</small><h2>' + esc(title) + '</h2></div><span class="grow"></span><button type="button" class="btn sm ghost" data-act="close-edit" aria-label="Đóng">Đóng</button></div>';
  }
  function group(title, inner) { return '<fieldset class="cfgx-group"><legend>' + esc(title) + '</legend><div class="cfgx-row">' + inner + '</div></fieldset>'; }

  /* field messages: error > warning > hint, without redrawing the inputs */
  function updateMessages() {
    var v = validate(), el = root(); if (!el) return;
    el.querySelectorAll('[data-msg]').forEach(function (m) {
      var key = m.getAttribute('data-msg'), e = v.err[key], w = v.warn[key];
      var inp = document.getElementById(m.id.slice(0, -2));
      if (e && inp && !st.tried && !String(inp.value || '').trim()) e = ''; // an empty new field is not an error until Save is pressed
      m.textContent = e || w || m.getAttribute('data-hint') || '';
      m.className = 'cfgx-m' + (e ? ' is-err' : w ? ' is-warn' : '');
      var input = document.getElementById(m.id.slice(0, -2)); if (input) input.setAttribute('aria-invalid', e ? 'true' : 'false');
    });
  }
  function updateStatus() {
    if (!st.model || !root()) return;
    root().querySelectorAll('[data-status-bot]').forEach(function (row) {
      var i = Number(row.getAttribute('data-i')), b = st.model.bots[i]; if (!b) return;
      var s = botStatus(b), dot = row.querySelector('.cfgx-st'); if (!dot) return;
      dot.className = 'cfgx-st ' + s[0]; dot.innerHTML = '<i></i>' + esc(s[1]);
    });
  }

  /* live auto-gate kill switch (Gate 2 / gap approve themselves when green; Gate 5 always waits for Hugo) */
  function renderGateCard() {
    var g = document.getElementById('cfgGate'); if (!g) return;
    var S = window.PacxUI && window.PacxUI.state && window.PacxUI.state(), ag = (S && S.autoGate) || {};
    var live = ag.mode === 'live' && !ag.off;
    g.innerHTML = '<div class="card cfgx-gate"><div class="cfgx-gate-t"><b>Tự duyệt gate (auto-gate)</b><small>' + (ag.mode !== 'live' ? 'Chế độ ' + esc(ag.mode || '?') + ' trong config/bot.json: chưa tự duyệt.' : live ? 'Đang BẬT: Gate 2 và gap tự duyệt khi mọi bằng chứng xanh. Gate 5 luôn chờ anh.' : 'Đang TẮT: mọi gate chờ anh duyệt.') + '</small></div>' +
      (ag.mode === 'live' ? '<label class="cfgx-toggle cfgx-gate-sw"><input type="checkbox" id="cfgAutoGate"' + (live ? ' checked' : '') + '><span class="cfgx-tg" aria-hidden="true"></span><span><b>' + (live ? 'Bật' : 'Tắt') + '</b></span></label>' : '') + '</div>';
  }

  function logHtml() {
    if (!st.log.length) return '';
    return '<details class="card cfgx-log"><summary><b>Nhật ký thay đổi</b> <span class="small muted">' + st.log.length + ' dòng gần nhất · logs/config-changes.log</span></summary><ul>' + st.log.map(function (l) {
      var m = /^(\S+)\s+(\S+)\s*(.*)$/.exec(l) || [l, '', l, ''];
      var what = { 'save-registry': 'Lưu cấu hình', login: 'Đăng nhập', 'login-fail': 'Đăng nhập sai', 'password-changed': 'Đổi mật khẩu' }[m[2]] || m[2];
      var when = m[1] ? new Date(m[1]).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '';
      return '<li><span class="muted">' + esc(when) + '</span> <b>' + esc(what) + '</b> <span class="small muted">' + esc(m[3]) + '</span></li>';
    }).join('') + '</ul></details>';
  }

  /* ---------- events ---------- */
  function onInput(e) {
    var t = e.target, list = t.getAttribute && t.getAttribute('data-list'); if (!list || !st.model) return;
    // text fields are handled on "input"; their "change" fires on blur, often in the middle of a click on Save, and a
    // redraw then would swallow that click
    if (e.type === 'change' && t.tagName === 'INPUT' && t.type !== 'checkbox' && t.type !== 'color') return;
    var i = Number(t.getAttribute('data-i')), item = st.model[list][i], k = t.getAttribute('data-k'); if (!item) return;
    var v = t.type === 'checkbox' ? t.checked : t.value;
    if (k === 'port') v = v === '' ? null : Number(v);
    else if (k === 'sites') v = String(v).split(/[,\s]+/).map(function (s) { return s.trim().toUpperCase(); }).filter(Boolean);
    else if (k === 'start') { var a = String(v).trim().split(/\s+/).filter(Boolean); v = a.length ? a : null; }
    else if (k === 'project') v = v || null;
    else if (k === 'id') v = String(v).trim().toLowerCase();
    else if (typeof v === 'string' && ['health', 'page', 'buildScript', 'buildCheck', 'dir', 'where', 'label', 'description', 'qaRoot'].indexOf(k) >= 0) v = v.trim() || null;
    else if (k === 'defaultSite') v = String(v).trim().toUpperCase() || null;
    // a new item's id follows its name until the id is typed by hand
    var oldId = item.id;
    if (k === 'name' && !st.savedIds[list][item.id] && !item._idTouched) { item.id = slug(v); var idIn = document.getElementById('cfg-' + list + '-' + i + '-id'); if (idIn) idIn.value = item.id; }
    if (k === 'id') item._idTouched = true;
    if (k === 'project' && list === 'bots' && st.edit) { /* the bot moves to another card */ }
    item[k] = v;
    // a new project's id changed (typed, or following its name): its bots follow it
    if (list === 'projects' && item.id !== oldId) st.model.bots.forEach(function (b) { if (b.project === oldId && oldId) b.project = item.id; });
    if (k === 'color') { var sp = t.parentNode && t.parentNode.querySelector('span'); if (sp) sp.textContent = v; }
    if (k === 'port') delete st.probe[i];
    // keep the panel title, colour bar and the connection test in step without redrawing the inputs
    var dh = root().querySelector('.cfgx-dh');
    if (dh && (k === 'name' || k === 'color')) { dh.style.setProperty('--pc', item.color || '#64748b'); var h2 = dh.querySelector('h2'); if (h2) h2.textContent = item.name || (list === 'bots' ? 'Bot mới' : 'Dự án mới'); }
    if (list === 'bots' && (k === 'port' || k === 'health')) {
      var pb = root().querySelector('.cfgx-probe');
      if (pb) pb.innerHTML = '<button type="button" class="btn sm" data-act="probe" data-i="' + i + '"' + (item.port ? '' : ' disabled') + '>Kiểm tra kết nối</button><span class="small muted">Thử gọi http://127.0.0.1:' + esc(item.port || '...') + esc(item.health || '/') + '</span>';
    }
    renderBar(); renderGrid(); updateMessages();
  }
  function slug(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40); }
  function strip(model) { return { projects: model.projects.map(clean), bots: model.bots.map(clean) }; }
  function clean(o) { var c = {}; Object.keys(o).forEach(function (k) { if (k.charAt(0) !== '_') c[k] = o[k]; }); return c; }

  function onClick(e) {
    var b = e.target.closest && e.target.closest('[data-act]'); if (!b || !root().contains(b)) return;
    var act = b.getAttribute('data-act'), i = Number(b.getAttribute('data-i')), m = st.model;
    if (act === 'show-pw') { var pv = document.getElementById('cfgPass'), keep = pv ? pv.value : '', uv = (document.getElementById('cfgUser') || {}).value || ''; st.showPw = !st.showPw; render(); document.getElementById('cfgUser').value = uv; var np = document.getElementById('cfgPass'); np.value = keep; np.focus(); return; }
    if (act === 'close-msg') { st.msg = null; return renderBar(); }
    if (act === 'logout') { if (dirty() && !confirm('Có thay đổi chưa lưu. Vẫn đăng xuất?')) return; return api('/api/admin/logout', {}).then(function () { st.model = null; st.saved = null; st.edit = null; st.msg = null; document.body.classList.remove('cfgx-open'); load(); }); }
    if (act === 'toggle-pw') { st.pw = !st.pw; renderBar(); if (st.pw) { var c = document.getElementById('pwCur'); if (c) c.focus(); } return; }
    if (!m) return;
    if (act === 'edit-project') { st.edit = { kind: 'project', i: i }; renderGrid(); renderDrawer(); focusFirst(); return; }
    if (act === 'edit-bot') { st.edit = { kind: 'bot', i: i }; renderGrid(); renderDrawer(); focusFirst(); return; }
    if (act === 'close-edit') { st.edit = null; renderGrid(); renderDrawer(); return; }
    if (act === 'add-project') {
      m.projects.push({ id: '', name: '', color: PALETTE[m.projects.length % PALETTE.length], sites: [], primary: false, description: '' });
      st.edit = { kind: 'project', i: m.projects.length - 1 };
    } else if (act === 'add-bot') {
      var pid = b.getAttribute('data-project') || null;
      var proj = m.projects.find(function (p) { return p.id === pid; });
      m.bots.push({ id: '', project: pid, name: '', label: '', adapter: 'generic', port: null, health: '/health', page: null, dir: null, start: null, buildScript: null, buildCheck: null, where: null, freePort: false, enabled: true, color: proj ? proj.color : PALETTE[0], props: 'desk' });
      st.edit = { kind: 'bot', i: m.bots.length - 1 };
    } else if (act === 'del-project') {
      if (!confirm('Xoá dự án "' + (m.projects[i].name || m.projects[i].id) + '"? (Chỉ có hiệu lực khi bấm Lưu cấu hình.)')) return;
      m.projects.splice(i, 1); st.edit = null;
    } else if (act === 'del-bot') {
      if (!confirm('Xoá bot "' + (m.bots[i].name || m.bots[i].id) + '"? Thư mục của bot không bị xoá. (Chỉ có hiệu lực khi bấm Lưu cấu hình.)')) return;
      m.bots.splice(i, 1); st.edit = null; st.probe = {};
    } else if (act === 'primary') { m.projects.forEach(function (p, j) { p.primary = j === i; }); }
    else if (act === 'pick-color') {
      var kind = b.getAttribute('data-kind'), it = m[kind][i]; it.color = b.getAttribute('data-color');
    } else if (act === 'revert') { if (!confirm('Bỏ mọi thay đổi chưa lưu?')) return; st.model = JSON.parse(st.saved); st.edit = null; st.msg = null; st.probe = {}; st.tried = false; }
    else if (act === 'probe') { return probe(i); }
    else if (act === 'save') return save();
    renderBar(); renderGrid(); renderDrawer();
    if (act === 'add-project' || act === 'add-bot') focusFirst();
  }
  function focusFirst() { var x = root().querySelector('.cfgx-drawer input:not([readonly]), .cfgx-drawer select'); if (x) x.focus(); }

  function probe(i) {
    var b = st.model.bots[i]; if (!b || !b.port) return;
    st.probe[i] = { busy: true }; renderDrawer();
    api('/api/admin/probe', { port: b.port, path: b.health || '/' }).then(function (r) {
      st.probe[i] = r.ok ? r : { online: false, error: r.error || ('HTTP ' + r.status) };
      if (r.status === 401) return sessionLost();
      renderDrawer();
    }).catch(function (err) { st.probe[i] = { online: false, error: err.message }; renderDrawer(); });
  }
  function sessionLost() { st.me.user = null; flash('bad', 'Phiên đăng nhập đã hết. Đăng nhập lại; thay đổi chưa lưu vẫn còn trong trang này.'); }

  function save() {
    var v = validate(); st.tried = true;
    if (v.list.length) {
      renderBar(); updateMessages();
      // open the first item with an error so the field is visible
      var k = Object.keys(v.err)[0].split(':'); st.edit = { kind: k[0] === 'projects' ? 'project' : 'bot', i: Number(k[1]) }; renderGrid(); renderDrawer();
      var bad = root().querySelector('.cfgx-drawer [aria-invalid="true"]'); if (bad) bad.focus();
      return;
    }
    st.busy = true; renderBar();
    api('/api/admin/registry', { registry: strip(st.model) }).then(function (r) {
      st.busy = false;
      if (r.status === 401) return sessionLost();
      if (!r.ok) return flash('bad', '<b>Chưa lưu.</b> ' + (r.errors || [r.error]).map(esc).join('<br>'));
      st.tried = false; var keepEdit = st.edit; adopt(r.registry, r.log); st.edit = keepEdit && st.model[keepEdit.kind === 'project' ? 'projects' : 'bots'][keepEdit.i] ? keepEdit : null;
      flash('ok', '<b>Đã lưu.</b> Dashboard và văn phòng 3D đã cập nhật. Bot mới có lệnh chạy sẽ được khởi động ở lần chạy <code>start-all-bots.cmd</code> sau.' + ((r.warnings || []).length ? '<br>' + r.warnings.map(esc).join('<br>') : ''));
      var lg = root().querySelector('.cfgx-log'); if (lg) lg.outerHTML = logHtml(); else { var g = document.getElementById('cfgGrid'); if (g) g.insertAdjacentHTML('afterend', logHtml()); }
    }).catch(function (err) { st.busy = false; flash('bad', 'Không lưu được: ' + esc(err.message)); });
  }

  function onGateToggle(e) {
    if (!e.target || e.target.id !== 'cfgAutoGate') return;
    var on = e.target.checked;
    if (!on && !confirm('Tắt tự duyệt? Mọi Gate 2 và gap sẽ chờ anh duyệt cho tới khi bật lại.')) { e.target.checked = true; return; }
    api('/api/admin/autogate', { on: on }).then(function (r) {
      if (r.status === 401) return sessionLost();
      if (!r.ok) return flash('bad', esc(r.error || 'Không đổi được'));
      var S = window.PacxUI && window.PacxUI.state && window.PacxUI.state(); if (S && S.autoGate) S.autoGate.off = r.off;
      renderGateCard(); flash('ok', r.off ? 'Đã TẮT tự duyệt gate.' : 'Đã BẬT lại tự duyệt gate.');
    });
  }
  function onSubmit(e) {
    if (e.target.id === 'cfgLogin') {
      e.preventDefault();
      var u = document.getElementById('cfgUser').value.trim(), p = document.getElementById('cfgPass').value;
      if (!u || !p) { st.loginErr = 'Nhập tên đăng nhập và mật khẩu'; render(); document.getElementById('cfgUser').value = u; return; }
      st.busy = true; st.loginErr = ''; render(); document.getElementById('cfgUser').value = u;
      api('/api/admin/login', { username: u, password: p }).then(function (r) {
        st.busy = false;
        if (!r.ok) { st.loginErr = r.error || 'Đăng nhập không được'; return api('/api/admin/me').then(function (me) { st.me = me; render(); var uu = document.getElementById('cfgUser'); uu.value = u; document.getElementById('cfgPass').focus(); }); }
        st.loginErr = ''; st.showPw = false; load();
      }).catch(function (err) { st.busy = false; st.loginErr = 'Mất kết nối: ' + err.message; render(); });
    } else if (e.target.id === 'cfgPw') {
      e.preventDefault();
      var cur = document.getElementById('pwCur').value, n1 = document.getElementById('pwNew').value, n2 = document.getElementById('pwNew2').value;
      if (n1 !== n2) return flash('bad', 'Hai lần nhập mật khẩu mới không khớp');
      api('/api/admin/password', { current: cur, next: n1 }).then(function (r) {
        if (!r.ok) return flash('bad', esc(r.error || 'Không đổi được mật khẩu'));
        st.pw = false; st.model = null; st.edit = null; st.me.user = null; document.body.classList.remove('cfgx-open');
        st.msg = { kind: 'ok', html: 'Đã đổi mật khẩu. Đăng nhập lại bằng mật khẩu mới.' }; load();
      });
    }
  }
  function onKey(e) {
    if (location.hash !== '#config' || !st.model) return;
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) { e.preventDefault(); if (dirty()) save(); }
    else if (e.key === 'Escape' && st.edit) { st.edit = null; renderGrid(); renderDrawer(); }
  }

  function init() {
    var el = root(); if (!el) return;
    el.addEventListener('input', onInput);
    el.addEventListener('change', onInput);
    el.addEventListener('change', onGateToggle);
    el.addEventListener('click', onClick);
    el.addEventListener('submit', onSubmit);
    document.addEventListener('keydown', onKey);
    window.addEventListener('pacx:section', function (e) { if (e.detail === 'config') load(); else document.body.classList.remove('cfgx-open'); });
    window.addEventListener('pacx:state', function () { updateStatus(); if (st.me && st.me.user) renderGateCard(); });
    setInterval(function () { if (location.hash === '#config' && !document.hidden) updateStatus(); }, 5000);
    window.addEventListener('beforeunload', function (e) { if (dirty()) { e.preventDefault(); e.returnValue = ''; } });
    if ((location.hash || '') === '#config') load();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
