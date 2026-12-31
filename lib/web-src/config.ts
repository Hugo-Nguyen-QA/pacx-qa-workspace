/*
 * Section "Cấu hình" (#config): the owner's account adds, edits or turns off projects and bots (config/projects.json).
 * Layout: one card per project with its bots (live online/offline dot); a click opens an editor panel on the right.
 * Fields are checked while typing (same rules as lib/projects.mjs, which checks again on save); Save is blocked while
 * an error remains. Ctrl+S saves, Esc closes the panel. Nothing is written before "Lưu cấu hình".
 */
(function () {
  'use strict';
  var root = function () { return document.getElementById('cfgRoot'); };
  var _SH = window.PacxShared || {};
  var esc = _SH.esc || function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
  var PROPS = [['desk', 'Bàn làm việc + tủ máy'], ['vault', 'Két sắt (bảo mật)'], ['board', 'Bảng Trello'], ['rack', 'Tủ máy chủ + ăng-ten']];
  var BUILTIN = { self: 'Bot điều phối', auth: 'Có sẵn', trello: 'Có sẵn', devwatch: 'Có sẵn' };
  var PALETTE = ['#14b8a6', '#f97316', '#8b5cf6', '#ec4899', '#0ea5e9', '#84cc16', '#eab308', '#ef4444'];
  var loadTab = function () { return _SH.loadStoredTab ? _SH.loadStoredTab('pacx_cfg_tab', ['schedules', 'projects', 'integrations', 'logs'], 'schedules') : 'schedules'; };
  var saveTab = function (v) { if (_SH.saveStoredTab) _SH.saveStoredTab('pacx_cfg_tab', v); };
  var st: Record<string, any> = { tab: loadTab(), me: null, model: null, saved: null, savedIds: { projects: {}, bots: {} }, intg: null, intgSaved: null, intgMeta: null, intgEdit: null, intgTest: {}, intgBusy: false, sched: null, schedSaved: null, schedAuth: null, schedBusy: false, schedMsg: null, dbShowPw: {}, pmEditKey: false, authSt: null, vaultForm: { pin: '' }, msg: null, log: [], busy: false, edit: null, pw: false, showPw: false, probe: {}, loginErr: '', tried: false };

  /* ---------- server ---------- */
  var api = _SH.api || function (path, body?) {
    var opt = body === undefined ? { headers: { accept: 'application/json' } } : { method: 'POST', headers: { 'content-type': 'application/json', 'x-pacx-dash': '1' }, body: JSON.stringify(body) };
    return fetch(path, opt).then(function (r) { return r.json().catch(function () { return { ok: false, error: 'HTTP ' + r.status }; }).then(function (j) { j.status = r.status; return j; }); });
  };
  function load() {
    return api('/api/admin/me').then(function (me) {
      st.me = me;
      if (!me.user) { render(); return; }
      if ((dirty() && st.model) || (intgDirty() && st.intg) || (schedDirty() && st.sched)) { render(); return; } // keep unsaved edits
      return Promise.all([api('/api/admin/registry'), api('/api/admin/integrations'), api('/api/admin/auth/status').catch(function () { return null; }), api('/api/admin/schedules').catch(function () { return null; })]).then(function (res) {
        var r = res[0], ig = res[1], au = res[2], sc = res[3];
        if (!r.ok) { flash('bad', esc(r.error || 'Không đọc được cấu hình')); return; }
        adopt(r.registry, r.log);
        if (ig && ig.ok && ig.integrations) adoptIntg(ig.integrations);
        if (au && au.ok && au.status) st.authSt = au.status;
        if (sc && sc.ok && sc.schedules) adoptSched(sc.schedules, sc.auth);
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
  function normalizeIntgForForm(data) {
    return {
      postman: {
        enabled: data.postman && data.postman.enabled !== false,
        mode: (data.postman && data.postman.mode) || 'remote-minimal',
        workspaceId: (data.postman && data.postman.workspaceId) || '',
        workspaceName: (data.postman && data.postman.workspaceName) || '',
        accountUser: (data.postman && data.postman.accountUser) || '',
        teamName: (data.postman && data.postman.teamName) || '',
        apiKey: '',
        clearApiKey: false,
      },
      databases: (data.databases || []).map(function (d) {
        return {
          id: d.id || '',
          label: d.label || '',
          favorite: d.favorite || '',
          enabled: d.enabled !== false,
          readOnly: d.readOnly !== false,
          host: d.host || '127.0.0.1',
          port: d.port || 27017,
          database: d.database || '',
          authSource: d.authSource || 'admin',
          username: d.username || '',
          password: '',
          customUri: '',
          clearSecret: false,
          ssh: Object.assign({
            enabled: false, useProxyJump: false, jumpHost: '10.1.30.2', jumpPort: 23356,
            jumpUser: 'heysheep01', targetHost: '', targetPort: 2222, targetUser: 'adminos',
            localPort: 27021, keyFile: 'C:/Users/ACER/.ssh/ethanhskey2',
          }, d.ssh || {}),
        };
      }),
    };
  }
  function adoptIntg(data) {
    var clean = normalizeIntgForForm(data);
    st.intgSaved = JSON.stringify(clean);
    st.intg = JSON.parse(st.intgSaved);
    st.intgMeta = data;
    st.pmEditKey = false;
  }
  var intgDirty = function () { return Boolean(st.intg) && JSON.stringify(st.intg) !== st.intgSaved; };
  function adoptSched(data, authMeta?) {
    st.schedSaved = JSON.stringify(data);
    st.sched = JSON.parse(st.schedSaved);
    if (authMeta !== undefined) st.schedAuth = authMeta;
  }
  var schedDirty = function () { return Boolean(st.sched) && JSON.stringify(st.sched) !== st.schedSaved; };
  var dirty = function () { var d = Boolean(st.model) && JSON.stringify(st.model) !== st.saved; window.__pacxDirty = d || intgDirty() || schedDirty(); return d; };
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
      el.innerHTML = '<div class="card cfgx-login"><h2>Chưa có tài khoản quản trị</h2><p>Tạo tài khoản trên máy đang chạy bot:</p><p><code>node dist/bot.js admin create hugo</code></p><p class="small muted">Lệnh in mật khẩu ngẫu nhiên một lần.</p></div>';
      return;
    }
    if (!me.user) { el.innerHTML = loginHtml(); var u = document.getElementById('cfgUser'); if (u && !u.value) u.focus(); return; }
    var focus = document.activeElement && document.activeElement.id;
    var t = st.tab || 'schedules';
    el.innerHTML =
      '<div class="cfgx-bar" id="cfgBar"></div>' +
      '<div id="cfgMsg"></div>' +
      '<nav class="cfgx-tabs" id="cfgTabs" role="tablist" aria-label="Nhóm cấu hình"></nav>' +
      '<div class="cfgx-pane' + (t === 'schedules' ? ' is-active' : '') + '" data-pane="schedules" role="tabpanel"><div id="cfgSchedules"></div></div>' +
      '<div class="cfgx-pane' + (t === 'projects' ? ' is-active' : '') + '" data-pane="projects" role="tabpanel"><div id="cfgGate"></div><div class="cfgx-grid" id="cfgGrid"></div></div>' +
      '<div class="cfgx-pane' + (t === 'integrations' ? ' is-active' : '') + '" data-pane="integrations" role="tabpanel"><div id="cfgIntegrations"></div></div>' +
      '<div class="cfgx-pane' + (t === 'logs' ? ' is-active' : '') + '" data-pane="logs" role="tabpanel">' + logHtml(true) + '</div>' +
      '<div id="cfgDrawer"></div>';
    renderBar(); renderTabs(); renderGateCard(); renderSchedules(); renderGrid(); renderIntegrations(); renderDrawer();
    if (focus && document.getElementById(focus)) document.getElementById(focus).focus();
  }

  function renderTabs() {
    var nav = document.getElementById('cfgTabs'); if (!nav) return;
    var cur = st.tab || 'schedules';
    var items = [
      { id: 'schedules', label: 'Lịch chạy tự động', dirty: schedDirty(), ico: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>' },
      { id: 'projects', label: 'Dự án & Bot', dirty: Boolean(st.model) && JSON.stringify(st.model) !== st.saved, ico: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>' },
      { id: 'integrations', label: 'Kết nối & Vault', dirty: intgDirty(), ico: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.07 0l2.83-2.83a5 5 0 0 0-7.07-7.07L11 4.93"/><path d="M14 11a5 5 0 0 0-7.07 0L4.1 13.83a5 5 0 1 0 7.07 7.07L13 19.07"/></svg>' },
      { id: 'logs', label: 'Nhật ký', badge: st.log.length || 0, ico: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h16M4 18h10"/></svg>' },
    ];
    nav.innerHTML = _SH.subTabs
      ? _SH.subTabs(items, cur, { attr: 'data-act="cfg-tab" data-tab', ariaLabel: 'Nhóm cấu hình' }).replace(/^<nav[^>]*>|<\/nav>$/g, '')
      : items.map(function (it) {
          var active = cur === it.id;
          return '<button type="button" role="tab" aria-selected="' + active + '" class="cfgx-tab' + (active ? ' is-active' : '') + '" data-act="cfg-tab" data-tab="' + it.id + '">' +
            '<span class="cfgx-tab-ico" aria-hidden="true">' + it.ico + '</span>' +
            '<span>' + esc(it.label) + '</span>' +
            (it.dirty ? '<span class="cfgx-tab-dot" title="Có thay đổi chưa lưu"></span>' : '') +
            (typeof it.badge === 'number' && it.badge > 0 ? '<span class="cfgx-tab-badge">' + it.badge + '</span>' : '') +
            '</button>';
        }).join('');
  }

  function switchTab(id) {
    if (!id || id === st.tab) return;
    st.tab = id; saveTab(id);
    var el = root(); if (!el) return;
    el.querySelectorAll('.cfgx-pane').forEach(function (p) {
      p.classList.toggle('is-active', p.getAttribute('data-pane') === id);
    });
    renderTabs();
  }

  function loginHtml() {
    var me = st.me;
    return '<form class="card cfgx-login" id="cfgLogin" autocomplete="on" novalidate>' +
      '<div class="cfgx-login-h"><span class="cfgx-lock" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg></span><div><h2>Đăng nhập quản trị</h2><p class="small muted">Chỉ chủ tài khoản được cấu hình dự án, bot, Postman, Database và kéo Vault 2FA. Xem dashboard thì không cần đăng nhập.</p></div></div>' +
      '<div class="cfgx-f"><label for="cfgUser">Tên đăng nhập</label><input id="cfgUser" name="username" autocomplete="username" autocapitalize="off" spellcheck="false" required></div>' +
      '<div class="cfgx-f"><label for="cfgPass">Mật khẩu</label><div class="cfgx-pw"><input id="cfgPass" name="password" type="' + (st.showPw ? 'text' : 'password') + '" autocomplete="current-password" required><button type="button" class="btn sm ghost" data-act="show-pw" aria-pressed="' + st.showPw + '">' + (st.showPw ? 'Ẩn' : 'Hiện') + '</button></div></div>' +
      (st.loginErr ? '<p class="cfgx-err" role="alert">' + esc(st.loginErr) + '</p>' : '') +
      (me.lockedMin ? '<p class="cfgx-err" role="alert">Sai quá nhiều lần, thử lại sau ' + me.lockedMin + ' phút.</p>' : '') +
      '<button type="submit" class="btn primary cfgx-wide"' + (st.busy ? ' disabled' : '') + '>' + (st.busy ? 'Đang kiểm tra...' : 'Đăng nhập') + '</button>' +
      '<p class="small muted" style="margin:10px 0 0">Quên mật khẩu: chạy <code>node dist/bot.js admin reset</code> trên máy chạy bot.</p></form>';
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
    renderTabs();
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
    if (!e || !m) { d.innerHTML = ''; (renderDrawer as any)._key = null; return; }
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
    var key = e.kind + ':' + e.i, anim = (renderDrawer as any)._key !== key; (renderDrawer as any)._key = key;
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

  function renderGateCard() {
    var g = document.getElementById('cfgGate'); if (!g) return;
    var html = '<div class="card cfgx-gate"><div class="cfgx-gate-t"><b>Điều phối test từng task đã tắt ở pacx-qa-workspace</b><small>Workspace này chỉ chạy <b>Automation</b>, <b>Hiển thị</b>, <b>Cấu hình</b> và <b>Dọn dẹp data test</b>. Giao &amp; thực thi test task dùng trực tiếp <code>trello-claude-bot</code> (:3000) + Claude CLI (<code>/qa-run</code> tại <code>S:\\JOB\\PACX\\PACX</code>).</small></div></div>';
    if (g.__h !== html) { g.innerHTML = html; g.__h = html; }
  }

  function intgTestBadge(key) {
    var r = st.intgTest[key];
    if (!r) return '';
    if (r.busy) return '<div class="cfgx-test-msg">Đang kiểm tra kết nối...</div>';
    if (r.ok) {
      var detail = r.user ? 'Đã xác thực Postman: ' + r.user + (r.team ? ' (' + r.team + ')' : '') + (Array.isArray(r.workspaces) && r.workspaces.length ? ' · ' + r.workspaces.length + ' workspace' : '')
        : r.message ? r.message
        : 'Kết nối thành công (' + (r.count || 0) + ' DB: ' + (r.databases || []).slice(0, 6).join(', ') + ((r.databases || []).length > 6 ? ', ...' : '') + ' · ' + (r.tunnelMode || '') + ' · ' + (r.latencyMs || 0) + 'ms)';
      return '<div class="cfgx-test-msg is-ok">' + esc(detail) + '</div>';
    }
    return '<div class="cfgx-test-msg is-bad">' + esc(r.error || 'Kết nối thất bại') + '</div>';
  }

  function renderSchedules() {
    var wrap = document.getElementById('cfgSchedules');
    if (!wrap) return;
    var openFolds: Record<string, boolean> = {};
    wrap.querySelectorAll('details').forEach(function (d) {
      if (!d.open) return;
      var t = d.querySelector('.px-fold-t') || d.querySelector('summary');
      var k = t ? String(t.textContent || '').trim() : '';
      if (k) openFolds[k] = true;
    });
    if (!st.sched) {
      wrap.innerHTML = '<div class="cfgx-hub-head"><div><h3>Lịch chạy tự động (Local &amp; Hosted)</h3><p>Đang tải cấu hình lịch...</p></div></div>';
      return;
    }
    var sc = st.sched;
    var sDirty = schedDirty();
    var authMeta = st.schedAuth || { online: false, status: null };
    var nextAuth = authMeta.status && authMeta.status.nextRunAt
      ? new Date(authMeta.status.nextRunAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })
      : '—';
    function dayPills(scope, arr) {
      if (_SH.dayPills) return _SH.dayPills('data-sched-day', scope, arr);
      var list = Array.isArray(arr) ? arr : [];
      return '<div class="cfgx-daypills">' + (_SH.DAY_LABELS || [[1, 'T2'], [2, 'T3'], [3, 'T4'], [4, 'T5'], [5, 'T6'], [6, 'T7'], [0, 'CN']]).map(function (d) {
        return '<label class="cfgx-daypill"><input type="checkbox" data-sched-day="' + scope + '" value="' + d[0] + '"' + (list.indexOf(d[0]) >= 0 ? ' checked' : '') + '>' + d[1] + '</label>';
      }).join('') + '</div>';
    }
    function suitePills(arr) {
      var list = Array.isArray(arr) ? arr : [];
      return '<div class="cfgx-daypills">' + ['unit', 'api', 'security', 'perf'].map(function (sn) {
        return '<label class="cfgx-daypill" style="min-width:62px"><input type="checkbox" data-sched-suite="' + sn + '"' + (list.indexOf(sn) >= 0 ? ' checked' : '') + '>' + sn + '</label>';
      }).join('') + '</div>';
    }
    var a = sc.authScheduler || { enabled: true, mode: 'core', times: ['10:00'], days: [1, 3, 5] };
    var au = sc.automation || { enabled: false, intervalMinutes: 240, startHour: 8, endHour: 18, days: [1, 2, 3, 4, 5], site: 'SG', suites: ['unit', 'api', 'security'] };
    var w = sc.watch || { taskOrchestration: false, autoResumeAi: false, autoRetestAi: false, allowInProgressTasks: false, intervalMinutes: 30, startHour: 8, endHour: 18, days: [1, 2, 3, 4, 5] };
    var bk = sc.backup || { enabled: true, intervalHours: 6, hour: 22 };
    var wr = sc.weeklyReport || { enabled: true, updateIntervalMinutes: 30, startHour: 8, endHour: 18, fridayHour: 16, days: [1, 2, 3, 4, 5] };
    var activeCount = [a.enabled, au.enabled, w.taskOrchestration, bk.enabled, wr.enabled].filter(Boolean).length;
    var authBadge = authMeta.online
      ? pillSpan('is-on', 'Online · kế tiếp ' + nextAuth)
      : pillSpan('is-unknown', 'Offline · chờ Firestore');
    var msgHtml = st.schedMsg
      ? '<div class="cfgx-test-msg ' + (st.schedMsg.ok ? 'is-ok' : 'is-bad') + '">' + esc(st.schedMsg.text) + '</div>'
      : '';

    var dayName = { 1: 'T2', 2: 'T3', 3: 'T4', 4: 'T5', 5: 'T6', 6: 'T7', 0: 'CN' };
    var fmtDays = function (arr) { return (Array.isArray(arr) && arr.length) ? arr.map(function (d) { return dayName[d] || d; }).join(', ') : '—'; };
    var fold = _SH.fold || function (title, body) { return '<details class="px-fold"><summary class="px-fold-sum"><b>' + esc(title) + '</b></summary><div class="px-fold-body">' + body + '</div></details>'; };

    wrap.innerHTML =
      '<div class="cfgx-hub-head">' +
        '<div><h3>Lịch chạy tự động (Local &amp; Hosted)</h3>' +
        '<p>' + activeCount + '/5 luồng đang bật · Đồng bộ cục bộ &amp; Firestore (<code>qa_config/*</code>).</p></div>' +
        '<div class="cfgx-hub-actions">' +
          '<span class="cfgx-state ' + (sDirty ? 'is-warn' : 'is-ok') + '">' + (sDirty ? 'Chưa lưu lịch' : 'Đã đồng bộ') + '</span>' +
          '<button type="button" class="btn sm" data-act="revert-sched"' + (sDirty ? '' : ' disabled') + '>Hoàn tác</button>' +
          '<button type="button" class="btn sm primary" data-act="save-sched"' + (st.schedBusy ? ' disabled' : '') + '>' + (st.schedBusy ? 'Đang lưu...' : 'Lưu &amp; Áp dụng') + '</button>' +
        '</div>' +
      '</div>' +
      msgHtml +
      '<div class="cfgx-sched-grid">' +
        '<section class="cfgx-sched-card" style="--sc:#0ea5e9">' +
          '<div class="cfgx-sched-ch"><div><b>Login / Đăng ký / Mua hàng</b><small>pacx-auth-bot (:3888)</small></div>' + authBadge + '</div>' +
          '<div class="cfgx-sched-summary"><span>Chế độ:</span> <code>' + esc(a.mode) + '</code> · <code>' + esc((a.times || ['10:00']).join(', ')) + '</code> · <span>' + esc(fmtDays(a.days)) + '</span></div>' +
          '<div class="cfgx-sw-grid"><label class="cfgx-sw-pill"><input type="checkbox" data-sched="authScheduler.enabled"' + (a.enabled ? ' checked' : '') + '>Bật lịch tự động</label></div>' +
          fold('Chỉnh giờ, chế độ & ngày chạy',
            '<div class="cfgx-fields-grid">' +
              '<div class="cfgx-f"><label>Chế độ chạy</label><select data-sched="authScheduler.mode">' +
                '<option value="core"' + (a.mode === 'core' ? ' selected' : '') + '>core (đầy đủ 4 site)</option>' +
                '<option value="all"' + (a.mode === 'all' ? ' selected' : '') + '>all (6 luồng chính)</option>' +
                '<option value="smoke"' + (a.mode === 'smoke' ? ' selected' : '') + '>smoke (nhanh, an toàn)</option></select></div>' +
              '<div class="cfgx-f"><label>Giờ chạy (GMT+7)</label><input type="text" data-sched="authScheduler.times" value="' + esc((a.times || ['10:00']).join(', ')) + '" placeholder="10:00, 14:30"></div>' +
            '</div>' +
            '<div class="cfgx-f"><label>Ngày chạy trong tuần</label>' + dayPills('authScheduler', a.days) + '</div>'
          ) +
        '</section>' +

        '<section class="cfgx-sched-card" style="--sc:#10b981">' +
          '<div class="cfgx-sched-ch"><div><b>Automation Suites 0-token</b><small>Unit · API · Security · Performance</small></div>' + pillSpan(au.enabled ? 'is-on' : 'is-off', au.enabled ? 'Đang bật' : 'Đang tắt') + '</div>' +
          '<div class="cfgx-sched-summary"><span>Site:</span> <code>' + esc(au.site) + '</code> · <code>' + esc(au.intervalMinutes) + 'p</code> · <span>' + esc(au.startHour + 'h–' + au.endHour + 'h') + '</span> · <span>' + esc((au.suites || []).join(', ')) + '</span></div>' +
          '<div class="cfgx-sw-grid"><label class="cfgx-sw-pill"><input type="checkbox" data-sched="automation.enabled"' + (au.enabled ? ' checked' : '') + '>Bật chạy định kỳ</label></div>' +
          fold('Chỉnh site, chu kỳ & suites',
            '<div class="cfgx-fields-grid">' +
              '<div class="cfgx-f"><label>Site</label><select data-sched="automation.site">' + ['SG', 'MY', 'TH', 'PH', 'ALL'].map(function (s) { return '<option value="' + s + '"' + (au.site === s ? ' selected' : '') + '>' + s + '</option>'; }).join('') + '</select></div>' +
              '<div class="cfgx-f"><label>Chu kỳ (phút)</label><input type="number" min="15" max="1440" data-sched="automation.intervalMinutes" value="' + esc(au.intervalMinutes) + '"></div>' +
              '<div class="cfgx-f"><label>Từ giờ</label><input type="number" min="0" max="23" data-sched="automation.startHour" value="' + esc(au.startHour) + '"></div>' +
              '<div class="cfgx-f"><label>Đến giờ</label><input type="number" min="1" max="24" data-sched="automation.endHour" value="' + esc(au.endHour) + '"></div>' +
            '</div>' +
            '<div class="cfgx-f"><label>Suites</label>' + suitePills(au.suites) + '</div>' +
            '<div class="cfgx-f"><label>Ngày chạy</label>' + dayPills('automation', au.days) + '</div>'
          ) +
        '</section>' +

        '<section class="cfgx-sched-card" style="--sc:#f59e0b">' +
          '<div class="cfgx-sched-ch"><div><b>Watch điều phối Task &amp; Retest</b><small>Tự quét task &amp; Ready for Retest</small></div>' + pillSpan(w.taskOrchestration ? 'is-on' : 'is-off', w.taskOrchestration ? 'Đang bật' : 'Đang tắt') + '</div>' +
          '<div class="cfgx-sched-summary"><span>Chu kỳ:</span> <code>' + esc(w.intervalMinutes) + 'p</code> · <span>' + esc(w.startHour + 'h–' + w.endHour + 'h') + '</span> · <span>' + esc(fmtDays(w.days)) + '</span> · <span>AI: ' + (w.autoResumeAi ? 'ON' : 'OFF') + '</span></div>' +
          '<div class="cfgx-sw-grid">' +
            '<label class="cfgx-sw-pill"><input type="checkbox" data-sched="watch.taskOrchestration"' + (w.taskOrchestration ? ' checked' : '') + '>Bật Watch</label>' +
            '<label class="cfgx-sw-pill"><input type="checkbox" data-sched="watch.autoResumeAi"' + (w.autoResumeAi ? ' checked' : '') + '>Auto AI</label>' +
          '</div>' +
          fold('Chỉnh tùy chọn nâng cao & khung giờ',
            '<div class="cfgx-sw-grid">' +
              '<label class="cfgx-sw-pill"><input type="checkbox" data-sched="watch.autoRetestAi"' + (w.autoRetestAi ? ' checked' : '') + '>Tự Retest AI</label>' +
              '<label class="cfgx-sw-pill"><input type="checkbox" data-sched="watch.allowInProgressTasks"' + (w.allowInProgressTasks ? ' checked' : '') + '>Quét In Progress</label>' +
            '</div>' +
            '<div class="cfgx-fields-grid">' +
              '<div class="cfgx-f"><label>Chu kỳ (phút)</label><input type="number" min="5" max="1440" data-sched="watch.intervalMinutes" value="' + esc(w.intervalMinutes) + '"></div>' +
              '<div class="cfgx-f"><label>Từ giờ</label><input type="number" min="0" max="23" data-sched="watch.startHour" value="' + esc(w.startHour) + '"></div>' +
              '<div class="cfgx-f"><label>Đến giờ</label><input type="number" min="1" max="24" data-sched="watch.endHour" value="' + esc(w.endHour) + '"></div>' +
            '</div>' +
            '<div class="cfgx-f"><label>Ngày chạy</label>' + dayPills('watch', w.days) + '</div>'
          ) +
        '</section>' +

        '<section class="cfgx-sched-card" style="--sc:#8b5cf6">' +
          '<div class="cfgx-sched-ch"><div><b>Backup &amp; Weekly QA Report</b><small>Sao lưu git &amp; báo cáo Thứ 6</small></div>' + pillSpan((bk.enabled || wr.enabled) ? 'is-on' : 'is-off', (bk.enabled ? 'Backup ON' : 'Backup OFF') + ' · ' + (wr.enabled ? 'Report ON' : 'Report OFF')) + '</div>' +
          '<div class="cfgx-sched-summary"><span>Backup:</span> <code>' + esc(bk.intervalHours) + 'h / ' + esc(bk.hour) + ':00</code> · <span>Report T6:</span> <code>' + esc(wr.fridayHour) + ':00</code></div>' +
          '<div class="cfgx-sw-grid">' +
            '<label class="cfgx-sw-pill"><input type="checkbox" data-sched="backup.enabled"' + (bk.enabled ? ' checked' : '') + '>Backup Git</label>' +
            '<label class="cfgx-sw-pill"><input type="checkbox" data-sched="weeklyReport.enabled"' + (wr.enabled ? ' checked' : '') + '>Weekly Report</label>' +
          '</div>' +
          fold('Chỉnh chu kỳ & giờ chốt',
            '<div class="cfgx-fields-grid">' +
              '<div class="cfgx-f"><label>Backup mỗi (giờ)</label><input type="number" min="1" max="168" data-sched="backup.intervalHours" value="' + esc(bk.intervalHours) + '"></div>' +
              '<div class="cfgx-f"><label>Giờ backup đêm</label><input type="number" min="0" max="23" data-sched="backup.hour" value="' + esc(bk.hour) + '"></div>' +
              '<div class="cfgx-f"><label>Chốt Thứ 6 (giờ)</label><input type="number" min="0" max="23" data-sched="weeklyReport.fridayHour" value="' + esc(wr.fridayHour) + '"></div>' +
              '<div class="cfgx-f"><label>Sync report (phút)</label><input type="number" min="5" max="1440" data-sched="weeklyReport.updateIntervalMinutes" value="' + esc(wr.updateIntervalMinutes) + '"></div>' +
            '</div>'
          ) +
        '</section>' +
      '</div>' +
      '<p class="cfgx-sched-note">Riêng <b>dev-watch-bot</b> (08:00 &amp; 08:30 T2-T4-T6) chạy trên GitHub Actions (<code>.github/workflows/*.yml</code>).</p>';
    wrap.querySelectorAll('details').forEach(function (d) {
      var t = d.querySelector('.px-fold-t') || d.querySelector('summary');
      var k = t ? String(t.textContent || '').trim() : '';
      if (k && openFolds[k]) d.open = true;
    });
  }

  function onSchedInput(e) {
    var t = e.target;
    if (!t || !st.sched) return;
    var dayScope = t.getAttribute && t.getAttribute('data-sched-day');
    if (dayScope) {
      if (e.type !== 'change') return;
      var dayVal = Number(t.value);
      var arr = Array.isArray(st.sched[dayScope].days) ? st.sched[dayScope].days.slice() : [];
      var idx = arr.indexOf(dayVal);
      if (t.checked && idx < 0) arr.push(dayVal);
      if (!t.checked && idx >= 0) arr.splice(idx, 1);
      arr.sort(function (a, b) { return a - b; });
      st.sched[dayScope].days = arr;
      syncSchedBar();
      return;
    }
    var suiteVal = t.getAttribute && t.getAttribute('data-sched-suite');
    if (suiteVal) {
      if (e.type !== 'change') return;
      var sa = Array.isArray(st.sched.automation.suites) ? st.sched.automation.suites.slice() : [];
      var si = sa.indexOf(suiteVal);
      if (t.checked && si < 0) sa.push(suiteVal);
      if (!t.checked && si >= 0) sa.splice(si, 1);
      st.sched.automation.suites = sa;
      syncSchedBar();
      return;
    }
    var pathAttr = t.getAttribute && t.getAttribute('data-sched');
    if (!pathAttr) return;
    if (e.type === 'change' && t.tagName === 'INPUT' && t.type !== 'checkbox') return;
    var parts = pathAttr.split('.');
    var sec = parts[0], key = parts[1];
    if (!st.sched[sec]) return;
    if (t.type === 'checkbox') st.sched[sec][key] = t.checked;
    else if (t.type === 'number') st.sched[sec][key] = Number(t.value);
    else if (key === 'times') st.sched[sec][key] = String(t.value || '').split(/[\s,;]+/).map(function (x) { return x.trim(); }).filter(Boolean);
    else st.sched[sec][key] = t.value;
    syncSchedBar();
  }

  function syncSchedBar() {
    dirty();
    var sec = document.getElementById('cfgSchedules');
    if (sec) {
      var d = schedDirty();
      var pill = sec.querySelector('.cfgx-state');
      if (pill) { pill.className = 'cfgx-state ' + (d ? 'is-warn' : 'is-ok'); pill.textContent = d ? 'Chưa lưu lịch' : 'Đã đồng bộ'; }
      var rev = sec.querySelector('[data-act="revert-sched"]') as HTMLButtonElement | null;
      if (rev) rev.disabled = !d;
    }
    renderTabs();
  }

  function saveSchedules() {
    if (!st.sched || st.schedBusy) return;
    st.schedBusy = true; st.schedMsg = null; renderSchedules();
    api('/api/admin/schedules', st.sched).then(function (r) {
      st.schedBusy = false;
      if (r.status === 401) return sessionLost();
      if (!r.ok) { st.schedMsg = { ok: false, text: r.error || 'Không lưu được lịch' }; renderSchedules(); return; }
      adoptSched(r.schedules);
      api('/api/admin/schedules').then(function (re) {
        if (re && re.ok) st.schedAuth = re.auth;
        st.schedMsg = {
          ok: true,
          text: r.authOnline
            ? 'Đã lưu & áp dụng ngay vào pacx-auth-bot (:3888), bot watch và đồng bộ Firestore.'
            : 'Đã lưu cục bộ & đồng bộ Firestore. pacx-auth-bot đang offline nên sẽ tự nhận lịch mới khi online.'
        };
        dirty();
        renderSchedules();
      }).catch(function () { renderSchedules(); });
    }).catch(function (err) {
      st.schedBusy = false;
      st.schedMsg = { ok: false, text: err.message || 'Lỗi kết nối' };
      renderSchedules();
    });
  }

  function renderIntegrations() {
    var wrap = document.getElementById('cfgIntegrations');
    if (!wrap) return;
    if (!st.intg) { wrap.innerHTML = ''; return; }
    var ig = st.intg, meta = st.intgMeta || {}, pmMeta = meta.postman || {};
    var iDirty = intgDirty();
    var favList = (meta.compassFavorites || []).map(function (fv) { return '<option value="' + esc(fv) + '">'; }).join('');
    var pmModeOpts = [
      ['remote-minimal', 'Remote OAuth — Minimal (https://mcp.postman.com/minimal)'],
      ['remote-full', 'Remote OAuth — Full 100+ tools (https://mcp.postman.com/mcp)'],
      ['remote-apikey', 'Remote + API Key (Bearer Header)'],
      ['local-apikey', 'Local npx (@postman/postman-mcp-server + API Key)'],
    ];
    var pmApiHint = ig.postman.clearApiKey
      ? 'Sẽ xóa API key khi bấm Lưu'
      : pmMeta.hasApiKey
        ? 'Đã nối (' + esc(pmMeta.apiKeyMasked || '****') + (pmMeta.apiKeySource === 'postman-cli' ? ' · từ Postman CLI' : '') + ') — để trống nếu giữ nguyên'
        : 'PMAK-... (hoặc bấm Kết nối & Lưu nếu đã login Postman CLI)';
    var pmConnected = ig.postman.enabled && (pmMeta.hasApiKey || pmMeta.cliConnected);
    var pmBadgeText = !ig.postman.enabled
      ? 'Đang tắt'
      : pmMeta.accountUser
        ? 'Đã kết nối (' + esc(pmMeta.accountUser) + (pmMeta.workspaceName ? ' · ' + esc(pmMeta.workspaceName) : '') + ')'
        : pmMeta.hasApiKey
          ? 'Đã lưu API Key'
          : pmMeta.pluginInstalled
            ? 'Plugin OAuth sẵn sàng'
            : 'OAuth sẵn sàng';

    var pmKeyBoxHtml = (pmMeta.hasApiKey || pmMeta.cliConnected) && !ig.postman.clearApiKey && !st.pmEditKey
      ? '<div class="cfgx-f"><label>Postman API Key</label><div class="cfgx-pw">' +
        '<span class="chip">Đã nối: <code>' + esc(pmMeta.apiKeyMasked || 'PMAK-...') + '</code>' + (pmMeta.cliConnected ? ' · Postman CLI' : '') + '</span>' +
        '<button type="button" class="btn sm ghost" data-act="edit-pm-key">Đổi key</button>' +
        (pmMeta.hasApiKey ? '<button type="button" class="btn sm ghost" data-act="clear-pm-key">Xoá key</button>' : '') +
        '</div><small class="cfgx-m">Đang dùng key thật đã lưu (không cần dán lại). Muốn tạo key mới: vào <a href="https://go.postman.co/settings/me/api-keys" target="_blank" rel="noopener">Postman API Keys</a>.</small></div>'
      : '<div class="cfgx-f"><label for="intgPmKey">Postman API Key (tuỳ chọn)</label><div class="cfgx-pw"><input id="intgPmKey" name="pacx_pm_key_nofill" type="text" data-intg="pm" data-k="apiKey" value="' + esc(ig.postman.apiKey) + '" placeholder="' + pmApiHint + '" autocomplete="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true">' +
        (st.pmEditKey ? '<button type="button" class="btn sm ghost" data-act="cancel-pm-key">Huỷ</button>' : '') +
        (pmMeta.hasApiKey && !ig.postman.clearApiKey ? '<button type="button" class="btn sm ghost" data-act="clear-pm-key">Xoá key</button>' : '') +
        '</div><small class="cfgx-m">Lấy key <code>PMAK-...</code> tại <a href="https://go.postman.co/settings/me/api-keys" target="_blank" rel="noopener">go.postman.co/settings/me/api-keys</a> → Generate API Key.</small></div>';

    var pmHtml = '<div class="cfgx-intg-sec"><div class="cfgx-intg-sec-h"><b>Postman MCP</b>' +
      pillSpan(ig.postman.enabled ? (pmConnected ? 'is-on' : 'is-new') : 'is-down', pmBadgeText) +
      '<span class="grow"></span>' +
      '<button type="button" class="btn sm primary" data-act="connect-postman">Kết nối &amp; Lưu</button>' +
      '<button type="button" class="btn sm" data-act="test-postman">Kiểm tra Postman</button></div>' +
      '<div class="cfgx-row">' +
      '<label class="cfgx-toggle"><input type="checkbox" data-intg="pm" data-k="enabled"' + (ig.postman.enabled ? ' checked' : '') + '><span class="cfgx-tg" aria-hidden="true"></span><span><b>Bật kết nối Postman MCP</b><small>Đồng bộ vào mục <code>postman</code> trong <code>mcp_config.json</code></small></span></label>' +
      '<div class="cfgx-f"><label for="intgPmMode">Chế độ kết nối</label><select id="intgPmMode" data-intg="pm" data-k="mode">' +
      pmModeOpts.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (ig.postman.mode === o[0] ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') +
      '</select></div>' +
      pmKeyBoxHtml +
      '</div>' + intgTestBadge('postman') + '</div>';

    var dbCards = ig.databases.map(function (db, idx) {
      var dbMeta = (meta.databases || []).find(function (x) { return x.id === db.id; }) || {};
      var dst = dbMeta.status || {};
      var open = st.intgEdit === idx;
      var readyCls = !db.enabled ? 'is-down' : (dst.hasPassword || db.password || db.customUri) ? 'is-on' : 'is-new';
      var readyTxt = !db.enabled ? 'Đang tắt' : db.password || db.customUri ? 'Sẵn sàng (chờ lưu)' : dst.hasPassword ? 'Sẵn sàng (' + (dst.source || 'saved') + ')' : 'Thiếu mật khẩu DB';
      var sshChip = db.ssh && db.ssh.enabled
        ? '<span class="chip">:' + esc(db.ssh.localPort) + ' · ' + (db.ssh.useProxyJump ? 'SSH đa chặng' : 'SSH jumpbox') + '</span>'
        : '<span class="chip">Kết nối trực tiếp</span>';
      var compassChip = dst.compassFound
        ? (dst.compassNeedsSync
            ? '<span class="cfgx-st is-new" title="Compass hiện đang trỏ ' + esc(dst.compassTarget) + (dst.compassHasSsh ? ' + SSH riêng' : '') + '"><i></i>Compass: ' + esc(dst.compassTarget) + (dst.compassHasSsh ? ' (SSH riêng)' : '') + '</span>'
            : '<span class="cfgx-st is-on"><i></i>Compass: ' + esc(dst.localEndpoint || '') + '</span>')
        : '';
      var passPh = db.clearSecret
        ? 'Sẽ xóa mật khẩu khi bấm Lưu'
        : dst.hasPassword
          ? 'Đã lưu (' + esc(dst.source) + ') — để trống nếu giữ nguyên'
          : 'Nhập mật khẩu MongoDB (Compass không xuất mật khẩu plaintext)';

      var body = !open ? '' : '<div class="cfgx-db-body">' +
        '<div class="cfgx-row">' +
        '<label class="cfgx-toggle"><input type="checkbox" data-intg="db" data-i="' + idx + '" data-k="enabled"' + (db.enabled ? ' checked' : '') + '><span class="cfgx-tg" aria-hidden="true"></span><span><b>Bật kết nối site này trong Antigravity MCP</b></span></label>' +
        '<label class="cfgx-toggle"><input type="checkbox" data-intg="db" data-i="' + idx + '" data-k="readOnly"' + (db.readOnly ? ' checked' : '') + '><span class="cfgx-tg" aria-hidden="true"></span><span><b>Chế độ chỉ đọc (--readOnly)</b><small>Khuyên bật để tránh ghi/xóa nhầm dữ liệu</small></span></label>' +
        intgField('Mã site (a-z, 0-9, -)', 'db', idx, 'id', db.id, { ro: Boolean(dbMeta.id), ph: 'vd sg, my, th, ph' }) +
        intgField('Tên hiển thị', 'db', idx, 'label', db.label, { ph: 'vd DB MY (Malaysia)' }) +
        intgField('Compass Favorite', 'db', idx, 'favorite', db.favorite, { ph: 'vd DB MY', list: 'cfgCompassFavs' }) +
        intgField('Database mặc định', 'db', idx, 'database', db.database, { ph: 'để trống = tất cả DB' }) +
        intgField('Auth Source', 'db', idx, 'authSource', db.authSource, { ph: 'admin' }) +
        intgField('Host MongoDB', 'db', idx, 'host', db.host, { ph: '127.0.0.1' }) +
        intgField('Port MongoDB', 'db', idx, 'port', db.port, { type: 'number' }) +
        intgField('Username DB', 'db', idx, 'username', db.username, { ph: 'lấy từ Compass nếu có' }) +
        '<div class="cfgx-f"><label>Mật khẩu DB</label><div class="cfgx-pw"><input type="text" name="pacx_db_secret_' + idx + '" style="' + (st.dbShowPw[idx] ? '' : '-webkit-text-security:disc') + '" data-intg="db" data-i="' + idx + '" data-k="password" data-af-guard="1" readonly value="' + esc(db.password) + '" placeholder="' + passPh + '" autocomplete="new-password" data-lpignore="true" data-1p-ignore="true">' +
        '<button type="button" class="btn sm ghost" data-act="toggle-db-pw" data-i="' + idx + '">' + (st.dbShowPw[idx] ? 'Ẩn' : 'Hiện') + '</button>' +
        (dst.hasPassword && !db.clearSecret ? '<button type="button" class="btn sm ghost" data-act="clear-db-secret" data-i="' + idx + '">Xoá</button>' : '') +
        '</div></div>' +
        intgField('URI tùy chỉnh ghi đè (không bắt buộc)', 'db', idx, 'customUri', db.customUri, { wide: true, ph: dst.hasCustomUri ? 'Đã lưu URI tùy chỉnh — nhập mới nếu muốn đổi' : 'mongodb://user:pass@host:port/db?authSource=admin' }) +
        '</div>' +
        '<fieldset class="cfgx-group"><legend>SSH Tunnel (linh động cho SG / MY / TH)</legend><div class="cfgx-row">' +
        '<label class="cfgx-toggle"><input type="checkbox" data-intg="ssh" data-i="' + idx + '" data-k="enabled"' + (db.ssh.enabled ? ' checked' : '') + '><span class="cfgx-tg" aria-hidden="true"></span><span><b>Tự động mở SSH Tunnel khi truy vấn</b></span></label>' +
        (db.ssh.enabled ? (
          '<label class="cfgx-toggle"><input type="checkbox" data-intg="ssh" data-i="' + idx + '" data-k="useProxyJump"' + (db.ssh.useProxyJump ? ' checked' : '') + '><span class="cfgx-tg" aria-hidden="true"></span><span><b>SSH đa chặng qua Jumpbox (dùng cho MY / TH)</b></span></label>' +
          intgField('Jumpbox Host', 'ssh', idx, 'jumpHost', db.ssh.jumpHost, { ph: '10.1.30.2' }) +
          intgField('Jumpbox Port', 'ssh', idx, 'jumpPort', db.ssh.jumpPort, { type: 'number' }) +
          intgField('Jumpbox User', 'ssh', idx, 'jumpUser', db.ssh.jumpUser, { ph: 'heysheep01' }) +
          intgField('Target Host', 'ssh', idx, 'targetHost', db.ssh.targetHost, { ph: db.ssh.useProxyJump ? '10.1.61.18' : '10.2.12.2' }) +
          intgField('Target Port', 'ssh', idx, 'targetPort', db.ssh.targetPort, { type: 'number' }) +
          (db.ssh.useProxyJump ? intgField('Target SSH User', 'ssh', idx, 'targetUser', db.ssh.targetUser, { ph: 'adminos' }) : '') +
          intgField('Cổng Forward Local', 'ssh', idx, 'localPort', db.ssh.localPort, { type: 'number' }) +
          intgField('SSH Key File', 'ssh', idx, 'keyFile', db.ssh.keyFile, { wide: true, ph: 'C:/Users/ACER/.ssh/ethanhskey2' })
        ) : '') +
        '</div></fieldset>' +
        '<div class="cfgx-actions"><span class="grow"></span><button type="button" class="btn sm danger" data-act="del-db" data-i="' + idx + '">Xoá kết nối DB này</button></div>' +
        '</div>';

      return '<div class="cfgx-db-item">' +
        '<div class="cfgx-db-head">' +
        '<div class="cfgx-db-title"><b>' + esc(db.label || db.id || 'DB mới') + '</b><small>' + esc(dst.maskedUri || (db.host + ':' + db.port)) + '</small></div>' +
        '<span class="chip">' + (db.readOnly ? 'Read-Only' : 'Read-Write') + '</span>' + sshChip + compassChip +
        pillSpan(readyCls, readyTxt) +
        '<button type="button" class="btn sm" data-act="test-db" data-i="' + idx + '">Kiểm tra SSH + DB</button>' +
        '<button type="button" class="btn sm ghost" data-act="toggle-db" data-i="' + idx + '">' + (open ? 'Thu gọn' : 'Cấu hình') + '</button>' +
        '</div>' + intgTestBadge('db:' + (db.id || idx)) + body + '</div>';
    }).join('');

    var au = st.authSt || {}, vm = au.vaultMeta || {}, fba = au.firebaseAuth || {};
    var vaultOwner = vm.ownerEmail || vm.ownerUid || fba.email || fba.uid || (au.status === 'ONLINE' ? 'Dữ liệu cũ chưa gắn tài khoản' : 'Chưa đọc được trạng thái :3888');
    var vaultCount = typeof au.totalAccounts === 'number' ? au.totalAccounts : '?';
    var vaultHtml = '<div class="cfgx-intg-sec"><div class="cfgx-intg-sec-h"><b>pacx-auth-bot · Firebase Vault theo tài khoản Google</b>' +
      pillSpan(fba.signedIn ? 'is-on' : 'is-new', vaultOwner + ' · ' + vaultCount + ' mã 2FA') +
      '<span class="grow"></span><button type="button" class="btn sm primary" data-act="google-vault-login">Đăng nhập Google (suga4026...)</button><a class="btn sm ghost" href="https://2fa-cloud-vault.vercel.app/" target="_blank" rel="noopener">Mở Web Vault</a><a class="btn sm ghost" href="http://localhost:3888/" target="_blank" rel="noopener">Mở :3888</a></div>' +
      '<div class="cfgx-row">' +
      '<div class="cfgx-f is-wide"><label for="intgVaultPin">Master PIN (PACX_VAULT_PIN)</label><div class="cfgx-pw"><input id="intgVaultPin" data-vform="pin" type="password" data-af-guard="1" readonly value="' + esc(st.vaultForm.pin) + '" placeholder="' + (au.pinConfigured ? 'Đã cấu hình (' + esc(au.pinSource) + ') — nhập mới nếu muốn đổi' : 'Nhập PACX_VAULT_PIN để lưu...') + '" autocomplete="new-password" data-lpignore="true"><button type="button" class="btn sm" data-act="save-vault-pin">Lưu PIN</button>' + (au.pinConfigured && au.pinSource !== 'env' ? '<button type="button" class="btn sm ghost" data-act="clear-vault-pin">Xoá PIN</button>' : '') + '<button type="button" class="btn sm" data-act="pull-vault-pin">Kéo lại theo tài khoản</button><button type="button" class="btn sm" data-act="clear-vault-old">Xoá dữ liệu cũ</button></div><small class="cfgx-m">1) Nhập <b>PACX_VAULT_PIN</b> rồi bấm <b>Lưu PIN</b>. 2) Bấm <b>Đăng nhập Google</b> (hoặc mở <code>2fa-cloud-vault.vercel.app</code> trên Chrome có Extension) để lấy đúng mã 2FA của tài khoản Google của bạn (vd <code>suga4026@gmail.com</code>).</small></div>' +
      '</div>' + intgTestBadge('vault') + '</div>';

    wrap.innerHTML = '<section class="card cfgx-intg">' +
      '<div class="cfgx-intg-h"><div><h3>Kết nối Postman &amp; Database (MongoDB Compass + SSH)</h3>' +
      '<p class="small muted">Cấu hình tài khoản/mật khẩu và tunnel tại đây để đồng bộ tự động vào <code>' + esc(meta.mcpConfigFile || 'mcp_config.json') + '</code>.</p></div>' +
      '<span class="cfgx-state ' + (iDirty ? 'is-warn' : 'is-ok') + '">' + (iDirty ? 'Chưa lưu kết nối' : 'Đã đồng bộ MCP') + '</span>' +
      '<button type="button" class="btn sm" data-act="revert-intg"' + (iDirty ? '' : ' disabled') + '>Hoàn tác</button>' +
      '<button type="button" class="btn sm primary" data-act="save-intg"' + (st.intgBusy ? ' disabled' : '') + '>' + (st.intgBusy ? 'Đang lưu...' : 'Lưu &amp; Đồng bộ MCP') + '</button></div>' +
      pmHtml + vaultHtml +
      '<div class="cfgx-intg-sec"><div class="cfgx-intg-sec-h"><b>MongoDB Compass &amp; SSH Tunnels</b><span class="grow"></span><button type="button" class="btn sm primary" data-act="sync-compass">Mở SSH &amp; Đồng bộ Compass</button><button type="button" class="btn sm" data-act="add-db">+ Thêm kết nối DB</button></div>' + intgTestBadge('compass') +
      '<div class="cfgx-db-list">' + dbCards + '</div><datalist id="cfgCompassFavs">' + favList + '</datalist></div>' +
      '</section>';
  }

  var pillSpan = _SH.pill || function (cls, text) { return '<span class="cfgx-st ' + cls + '"><i></i>' + esc(text) + '</span>'; };
  function intgField(label, scope, idx, k, val, o) {
    o = o || {};
    var attrs = ' data-intg="' + scope + '" data-i="' + idx + '" data-k="' + k + '"' + (o.ro ? ' readonly' : '') + (o.ph ? ' placeholder="' + esc(o.ph) + '"' : '') + (o.list ? ' list="' + o.list + '"' : '');
    var type = o.type || 'text';
    return '<div class="cfgx-f' + (o.wide ? ' is-wide' : '') + '"><label>' + esc(label) + '</label>' +
      '<input type="' + type + '"' + attrs + ' value="' + esc(val == null ? '' : val) + '"' + (type === 'number' ? ' min="1" max="65535"' : '') + ' autocomplete="off" spellcheck="false"></div>';
  }

  function logHtml(asCard?) {
    if (!st.log.length) return asCard ? '<section class="card"><p class="muted" style="margin:0">Chưa có nhật ký thay đổi cấu hình nào.</p></section>' : '';
    var items = st.log.map(function (l) {
      var m = /^(\S+)\s+(\S+)\s*(.*)$/.exec(l) || [l, '', l, ''];
      var what = { 'save-registry': 'Lưu cấu hình', 'save-integrations': 'Lưu kết nối Postman & DB', 'save-schedules': 'Lưu lịch chạy tự động', login: 'Đăng nhập', 'login-fail': 'Đăng nhập sai', 'password-changed': 'Đổi mật khẩu' }[m[2]] || m[2];
      var when = m[1] ? new Date(m[1]).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '';
      return '<li><span class="muted">' + esc(when) + '</span> <b>' + esc(what) + '</b> <span class="small muted">' + esc(m[3]) + '</span></li>';
    }).join('');
    if (asCard) return '<section class="card cfgx-log"><div class="card-h"><h2>Nhật ký thay đổi</h2><span class="sub">' + st.log.length + ' dòng gần nhất · logs/config-changes.log</span></div><ul>' + items + '</ul></section>';
    return '<details class="card cfgx-log"><summary><b>Nhật ký thay đổi</b> <span class="small muted">' + st.log.length + ' dòng gần nhất · logs/config-changes.log</span></summary><ul>' + items + '</ul></details>';
  }

  function onIntgInput(e) {
    var t = e.target, scope = t && t.getAttribute && t.getAttribute('data-intg');
    if (!scope || !st.intg) return;
    if (e.type === 'change' && t.tagName === 'INPUT' && t.type !== 'checkbox') return;
    var k = t.getAttribute('data-k'), v = t.type === 'checkbox' ? t.checked : t.value;
    if (scope === 'pm') {
      st.intg.postman[k] = v;
      if (k === 'apiKey' && v) st.intg.postman.clearApiKey = false;
      if (k === 'mode') renderIntegrations(); else syncIntgBar();
      return;
    }
    var idx = Number(t.getAttribute('data-i')), db = st.intg.databases[idx];
    if (!db) return;
    if (scope === 'db') {
      if (k === 'port') v = v === '' ? 27017 : Number(v);
      else if (k === 'id') v = String(v).trim().toLowerCase();
      db[k] = v;
      if ((k === 'password' || k === 'customUri') && v) db.clearSecret = false;
      syncIntgBar();
    } else if (scope === 'ssh') {
      if (k === 'jumpPort' || k === 'targetPort' || k === 'localPort') v = v === '' ? 0 : Number(v);
      db.ssh[k] = v;
      if (k === 'enabled' || k === 'useProxyJump') renderIntegrations(); else syncIntgBar();
    }
  }
  function syncIntgBar() {
    dirty();
    renderTabs();
    var sec = document.getElementById('cfgIntegrations');
    if (!sec) return;
    var badge = sec.querySelector('.cfgx-intg-h .cfgx-state');
    var rev = sec.querySelector('[data-act="revert-intg"]');
    var d = intgDirty();
    if (badge) { badge.className = 'cfgx-state ' + (d ? 'is-warn' : 'is-ok'); badge.textContent = d ? 'Chưa lưu kết nối' : 'Đã đồng bộ MCP'; }
    if (rev) rev.disabled = !d;
  }

  /* ---------- events ---------- */
  function onInput(e) {
    var vf = e.target && e.target.getAttribute && e.target.getAttribute('data-vform');
    if (vf) { st.vaultForm[vf] = e.target.value; return; }
    if (e.target && e.target.getAttribute && e.target.getAttribute('data-intg')) return onIntgInput(e);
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
    if (act === 'logout') { if ((dirty() || intgDirty()) && !confirm('Có thay đổi chưa lưu. Vẫn đăng xuất?')) return; return api('/api/admin/logout', {}).then(function () { st.model = null; st.saved = null; st.intg = null; st.intgSaved = null; st.edit = null; st.msg = null; document.body.classList.remove('cfgx-open'); load(); }); }
    if (act === 'toggle-pw') { st.pw = !st.pw; renderBar(); if (st.pw) { var c = document.getElementById('pwCur'); if (c) c.focus(); } return; }
    if (act === 'cfg-tab') { switchTab(b.getAttribute('data-tab')); return; }
    if (act === 'save-sched') { saveSchedules(); return; }
    if (act === 'revert-sched') { if (st.schedSaved) { adoptSched(JSON.parse(st.schedSaved)); st.schedMsg = null; dirty(); renderSchedules(); } return; }
    if (act === 'save-intg') return saveIntegrationsUi();
    if (act === 'revert-intg') { if (!confirm('Bỏ thay đổi kết nối chưa lưu?')) return; st.intg = JSON.parse(st.intgSaved); st.intgTest = {}; st.pmEditKey = false; renderIntegrations(); dirty(); return; }
    if (act === 'edit-pm-key') { st.pmEditKey = true; renderIntegrations(); var pk = document.getElementById('intgPmKey'); if (pk) pk.focus(); return; }
    if (act === 'cancel-pm-key' && st.intg) { st.pmEditKey = false; st.intg.postman.apiKey = ''; renderIntegrations(); dirty(); return; }
    if (act === 'test-postman') return runPostmanTest();
    if (act === 'connect-postman') return runPostmanConnect();
    if (act === 'google-vault-login') {
      window.open('http://localhost:3888/auth/google', 'pacxGoogleAuth', 'width=500,height=640');
      return;
    }
    if (act === 'save-vault-pin') return runVaultPinSave(false);
    if (act === 'clear-vault-pin') return runVaultPinSave(true);
    if (act === 'pull-vault-pin') return runVaultPull();
    if (act === 'clear-vault-old') return runVaultClear();
    if (act === 'clear-pm-key' && st.intg) { st.intg.postman.apiKey = ''; st.intg.postman.clearApiKey = true; renderIntegrations(); dirty(); return; }
    if (act === 'toggle-db') { st.intgEdit = st.intgEdit === i ? null : i; renderIntegrations(); return; }
    if (act === 'toggle-db-pw') { st.dbShowPw[i] = !st.dbShowPw[i]; renderIntegrations(); return; }
    if (act === 'test-db') return runDbTest(i);
    if (act === 'sync-compass') return runCompassSync();
    if (act === 'clear-db-secret' && st.intg && st.intg.databases[i]) { st.intg.databases[i].password = ''; st.intg.databases[i].customUri = ''; st.intg.databases[i].clearSecret = true; renderIntegrations(); dirty(); return; }
    if (act === 'add-db' && st.intg) {
      var usedPorts = {}; st.intg.databases.forEach(function (d) { if (d.ssh && d.ssh.localPort) usedPorts[d.ssh.localPort] = 1; });
      var nextPort = 27021; while (usedPorts[nextPort]) nextPort++;
      st.intg.databases.push({ id: '', label: 'DB mới', favorite: '', enabled: true, readOnly: true, host: '127.0.0.1', port: 27017, database: '', authSource: 'admin', username: '', password: '', customUri: '', clearSecret: false, ssh: { enabled: true, useProxyJump: true, jumpHost: '10.1.30.2', jumpPort: 23356, jumpUser: 'heysheep01', targetHost: '', targetPort: 2222, targetUser: 'adminos', localPort: nextPort, keyFile: 'C:/Users/ACER/.ssh/ethanhskey2' } });
      st.intgEdit = st.intg.databases.length - 1; renderIntegrations(); dirty(); return;
    }
    if (act === 'del-db' && st.intg && st.intg.databases[i]) {
      if (!confirm('Xoá kết nối DB "' + (st.intg.databases[i].label || st.intg.databases[i].id) + '"?')) return;
      st.intg.databases.splice(i, 1); st.intgEdit = null; renderIntegrations(); dirty(); return;
    }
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

  function saveIntegrationsUi() {
    if (!st.intg) return;
    st.intgBusy = true; renderIntegrations();
    api('/api/admin/integrations', st.intg).then(function (r) {
      st.intgBusy = false;
      if (r.status === 401) return sessionLost();
      if (!r.ok) return flash('bad', '<b>Chưa lưu kết nối.</b> ' + (r.errors || [r.error]).map(esc).join('<br>'));
      adoptIntg(r.integrations);
      if (r.log) st.log = r.log;
      dirty();
      flash('ok', '<b>Đã lưu kết nối Postman &amp; Database</b> và đồng bộ sang <code>' + esc((r.sync && r.sync.mcpConfigFile) || 'mcp_config.json') + '</code>. Làm mới MCP Servers trong Antigravity để áp dụng.');
    }).catch(function (err) { st.intgBusy = false; flash('bad', 'Không lưu được kết nối: ' + esc(err.message)); });
  }
  function runVaultPinSave(clear) {
    var pin = (st.vaultForm.pin || '').trim();
    if (!clear && pin.length < 4) {
      st.intgTest.vault = { ok: false, error: 'Nhập PACX_VAULT_PIN (tối thiểu 4 ký tự) rồi bấm Lưu PIN.' };
      return renderIntegrations();
    }
    st.intgTest.vault = { busy: true }; renderIntegrations();
    api('/api/admin/auth/vault-pin', clear ? { clear: true } : { pin: pin, persist: true }).then(function (r) {
      if (r.status === 401) return sessionLost();
      if (r.ok) {
        st.authSt = Object.assign({}, st.authSt || {}, { pinConfigured: r.pinConfigured, pinSource: r.pinSource });
        st.vaultForm.pin = '';
        st.intgTest.vault = { ok: true, message: clear ? 'Đã xoá PACX_VAULT_PIN đã lưu.' : 'Đã lưu PACX_VAULT_PIN vĩnh viễn cho pacx-auth-bot (' + (r.pinSource || 'config') + ').' };
      } else {
        st.intgTest.vault = { ok: false, error: r.error || 'Không lưu được PIN' };
      }
      renderIntegrations();
    }).catch(function (err) { st.intgTest.vault = { ok: false, error: err.message }; renderIntegrations(); });
  }
  function runVaultPull() {
    var pin = (st.vaultForm.pin || '').trim();
    st.intgTest.vault = { busy: true }; renderIntegrations();
    api('/api/admin/auth/firebase-pull', { pin: pin, remember: true, replace: true }).then(function (r) {
      if (r.status === 401) return sessionLost();
      if (r.ok) {
        if (r.vaultMeta || r.firebaseAuth) {
          st.authSt = Object.assign({}, st.authSt || {}, {
            totalAccounts: r.pulledAccounts,
            pinConfigured: r.pinConfigured,
            pinSource: r.pinSource,
            vaultMeta: r.vaultMeta,
            firebaseAuth: r.firebaseAuth,
          });
        }
        st.intgTest.vault = { ok: true, message: 'Đã kéo thành công ' + (r.pulledAccounts || 0) + ' mã 2FA của tài khoản ' + ((r.vaultMeta && r.vaultMeta.ownerEmail) || (r.firebaseAuth && r.firebaseAuth.email) || 'hiện tại') + '.' };
      } else {
        st.intgTest.vault = { ok: false, error: r.error || 'Không kéo được từ Firebase' };
      }
      renderIntegrations();
    }).catch(function (err) { st.intgTest.vault = { ok: false, error: err.message }; renderIntegrations(); });
  }
  function runVaultClear() {
    if (!confirm('Xóa toàn bộ dữ liệu vault cũ trên pacx-auth-bot để chuẩn bị đồng bộ đúng tài khoản của bạn?')) return;
    st.intgTest.vault = { busy: true }; renderIntegrations();
    api('/api/admin/auth/vault-clear', {}).then(function (r) {
      if (r.status === 401) return sessionLost();
      if (r.ok) {
        st.authSt = Object.assign({}, st.authSt || {}, { totalAccounts: 0, vaultMeta: null });
        st.intgTest.vault = { ok: true, message: 'Đã xóa toàn bộ dữ liệu vault cũ (0 tài khoản).' };
      } else {
        st.intgTest.vault = { ok: false, error: r.error || 'Không xóa được' };
      }
      renderIntegrations();
    }).catch(function (err) { st.intgTest.vault = { ok: false, error: err.message }; renderIntegrations(); });
  }
  function runPostmanTest() {
    if (!st.intg) return;
    st.intgTest.postman = { busy: true }; renderIntegrations();
    api('/api/admin/integrations/test-postman', { apiKey: st.intg.postman.apiKey, mode: st.intg.postman.mode }).then(function (r) {
      if (r.status === 401) return sessionLost();
      st.intgTest.postman = r; renderIntegrations();
    }).catch(function (err) { st.intgTest.postman = { ok: false, error: err.message }; renderIntegrations(); });
  }
  function runPostmanConnect() {
    if (!st.intg) return;
    st.intgTest.postman = { busy: true }; renderIntegrations();
    api('/api/admin/integrations/connect-postman', { apiKey: st.intg.postman.apiKey, mode: st.intg.postman.mode, workspaceId: st.intg.postman.workspaceId }).then(function (r) {
      if (r.status === 401) return sessionLost();
      if (r.ok && r.integrations) {
        adoptIntg(r.integrations);
        if (r.log) st.log = r.log;
        st.intgTest.postman = r.connection || { ok: true, message: 'Đã kết nối và lưu cấu hình Postman.' };
        flash('ok', '<b>Đã kết nối &amp; lưu cấu hình Postman</b> (' + esc((r.integrations.postman && r.integrations.postman.accountUser) || 'Postman') + ')');
      } else {
        st.intgTest.postman = { ok: false, error: r.error || (r.errors && r.errors.join(', ')) || 'Không kết nối được Postman' };
      }
      render();
    }).catch(function (err) { st.intgTest.postman = { ok: false, error: err.message }; renderIntegrations(); });
  }
  function runDbTest(idx) {
    var db = st.intg && st.intg.databases[idx]; if (!db) return;
    if (!db.id) { st.intgTest['db:' + idx] = { ok: false, error: 'Nhập mã site trước khi kiểm tra (hoặc lưu trước)' }; renderIntegrations(); return; }
    var key = 'db:' + db.id;
    var dbDraft = {
      id: db.id, label: db.label, favorite: db.favorite, enabled: db.enabled, readOnly: db.readOnly,
      host: db.host, port: db.port, database: db.database, authSource: db.authSource, username: db.username,
      ssh: db.ssh,
    };
    st.intgTest[key] = { busy: true }; renderIntegrations();
    api('/api/admin/integrations/test-mongo', { site: db.id, password: db.password, customUri: db.customUri, db: dbDraft }).then(function (r) {
      if (r.status === 401) return sessionLost();
      st.intgTest[key] = r; renderIntegrations();
    }).catch(function (err) { st.intgTest[key] = { ok: false, error: err.message }; renderIntegrations(); });
  }
  function runCompassSync() {
    st.intgTest.compass = { busy: true }; renderIntegrations();
    api('/api/admin/integrations/sync-compass', {}).then(function (r) {
      if (r.status === 401) return sessionLost();
      if (r.integrations) adoptIntg(r.integrations);
      if (r.log) st.log = r.log;
      var updated = (r.compassSync && r.compassSync.updated) || [];
      var okSites = (r.results || []).filter(function (x) { return x.ok; }).map(function (x) { return x.site.toUpperCase() + ' (' + x.localEndpoint + ')'; });
      var failSites = (r.results || []).filter(function (x) { return !x.ok; }).map(function (x) { return x.site.toUpperCase() + ': ' + (x.error || 'lỗi'); });
      if (r.results) {
        r.results.forEach(function (res) { if (res && res.site) st.intgTest['db:' + res.site] = res; });
      }
      st.intgTest.compass = r.ok
        ? { ok: true, message: 'Đã mở SSH & đồng bộ Compass (' + updated.map(function (u) { return u.favorite + ' -> ' + u.hostPort; }).join(', ') + '). Nếu Compass đang mở, hãy đóng mở lại (Reload) để dùng ngay.' }
        : { ok: false, error: 'Đang mở: ' + (okSites.join(', ') || '0') + (failSites.length ? ' · Lỗi: ' + failSites.join('; ') : '') };
      render();
    }).catch(function (err) { st.intgTest.compass = { ok: false, error: err.message }; renderIntegrations(); });
  }

  function onGateToggle(e) {
    if (!e.target) return;
    if (e.target.id === 'cfgAutoGate') {
      var on = e.target.checked;
      if (!on && !confirm('Tắt tự duyệt? Mọi Gate 2 và gap sẽ chờ anh duyệt cho tới khi bật lại.')) { e.target.checked = true; return; }
      api('/api/admin/autogate', { on: on }).then(function (r) {
        if (r.status === 401) return sessionLost();
        if (!r.ok) return flash('bad', esc(r.error || 'Không đổi được'));
        var S = window.PacxUI && window.PacxUI.state && window.PacxUI.state(); if (S && S.autoGate) S.autoGate.off = r.off;
        renderGateCard(); flash('ok', r.off ? 'Đã TẮT tự duyệt gate.' : 'Đã BẬT lại tự duyệt gate.');
      });
    } else if (e.target.id === 'cfgWatchAutoAi') {
      var aiOn = e.target.checked;
      if (aiOn && !confirm('Bật tự động chạy AI (Opus/Sonnet) ngay khi Watch phát hiện task? Khi bật, workspace khởi động lên có thể tự gọi AI và tốn token.')) { e.target.checked = false; return; }
      api('/api/admin/watch-auto-ai', { on: aiOn }).then(function (r) {
        if (r.status === 401) return sessionLost();
        if (!r.ok) return flash('bad', esc(r.error || 'Không đổi được'));
        var S = window.PacxUI && window.PacxUI.state && window.PacxUI.state(); if (S && S.watchPolicy) S.watchPolicy.autoResumeAi = r.autoResumeAi;
        renderGateCard(); flash('ok', r.autoResumeAi ? 'Đã BẬT tự động chạy AI trong Watch.' : 'Đã TẮT tự động chạy AI — Watch chỉ quét Playwright 0 token.');
      });
    } else if (e.target.id === 'cfgAllowInProgress') {
      var inpOn = e.target.checked;
      api('/api/admin/in-progress', { on: inpOn }).then(function (r) {
        if (r.status === 401) return sessionLost();
        if (!r.ok) return flash('bad', esc(r.error || 'Không đổi được'));
        var S = window.PacxUI && window.PacxUI.state && window.PacxUI.state(); if (S && S.watchPolicy) S.watchPolicy.allowInProgress = r.allowInProgress;
        renderGateCard(); flash('ok', r.allowInProgress ? 'Đã BẬT tự động scan/test cả task ở cột In Progress.' : 'Đã tắt tự động scan In Progress (vẫn chạy thủ công được).');
      });
    }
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

  function unlockAutofillGuard(e) {
    var t = e && e.target;
    if (t && t.getAttribute && t.getAttribute('data-af-guard') === '1' && t.hasAttribute('readonly')) {
      t.removeAttribute('readonly');
    }
  }
  function init() {
    var el = root(); if (!el) return;
    el.addEventListener('pointerdown', unlockAutofillGuard);
    el.addEventListener('focusin', unlockAutofillGuard);
    el.addEventListener('input', onInput);
    el.addEventListener('change', onInput);
    el.addEventListener('input', onSchedInput);
    el.addEventListener('change', onSchedInput);
    el.addEventListener('change', onGateToggle);
    el.addEventListener('click', onClick);
    el.addEventListener('submit', onSubmit);
    document.addEventListener('keydown', onKey);
    window.addEventListener('pacx:section', function (e) { if (e.detail === 'config') load(); else document.body.classList.remove('cfgx-open'); });
    window.addEventListener('pacx:state', function () {
      updateStatus();
      if (st.me && st.me.user) {
        renderGateCard();
        if (!st.authSt) api('/api/admin/auth/status').then(function (au) { if (au && au.ok && au.status) { st.authSt = au.status; renderIntegrations(); } }).catch(function () {});
      }
    });
    window.addEventListener('message', function (ev) {
      if (ev && ev.data && ev.data.type === 'pacx-firebase-auth') {
        api('/api/admin/auth/status').then(function (au) {
          if (au && au.ok && au.status) st.authSt = au.status;
          var d = ev.data;
          if (typeof d.syncedAccounts === 'number') {
            st.intgTest.vault = { ok: true, message: 'Đã đăng nhập Google & đồng bộ ' + d.syncedAccounts + ' mã 2FA của ' + ((d.firebaseAuth && d.firebaseAuth.email) || '') + '.' };
          } else if (d.needPin) {
            st.intgTest.vault = { ok: true, message: 'Đã đăng nhập Google: ' + ((d.firebaseAuth && d.firebaseAuth.email) || '') + '. Nhập PACX_VAULT_PIN và bấm Lưu PIN / Kéo lại.' };
          }
          renderIntegrations();
        }).catch(function () {});
      }
    });
    setInterval(function () { if (location.hash === '#config' && !document.hidden) updateStatus(); }, 5000);
    window.addEventListener('beforeunload', function (e) { if (dirty() || intgDirty() || schedDirty()) { e.preventDefault(); e.returnValue = ''; } });
    if ((location.hash || '') === '#config') load();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
