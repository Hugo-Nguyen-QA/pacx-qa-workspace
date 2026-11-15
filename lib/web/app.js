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

  /* ---------- helpers ---------- */
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var attr = function (o) { return esc(JSON.stringify(o)); };
  var TZ = (window.PacxDayNight && window.PacxDayNight.location && window.PacxDayNight.location.tz) || 'Asia/Ho_Chi_Minh';
  var fmt = function (iso, opt) {
    if (!iso) return '-';
    var d = new Date(iso); if (isNaN(d)) return String(iso);
    try { return d.toLocaleString('vi-VN', Object.assign({ timeZone: TZ, hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }, opt || {})); } catch (_) { return d.toLocaleString('vi-VN'); }
  };
  var ago = function (iso) {
    if (!iso) return '-';
    var s = (Date.now() - Date.parse(iso)) / 1000; if (isNaN(s)) return '-';
    if (s < 0) return 'sắp tới';
    if (s < 60) return Math.round(s) + ' giây trước';
    if (s < 3600) return Math.round(s / 60) + ' phút trước';
    if (s < 86400) return Math.round(s / 3600) + ' giờ trước';
    return Math.round(s / 86400) + ' ngày trước';
  };
  var dur = function (s) { if (s == null || isNaN(s)) return '-'; s = Math.max(0, Math.round(s)); return s < 60 ? s + ' giây' : s < 3600 ? Math.floor(s / 60) + ' phút ' + (s % 60) + 's' : Math.floor(s / 3600) + ' giờ ' + Math.floor(s % 3600 / 60) + ' phút'; };
  function statusClass(st) {
    var s = String(st || '').toUpperCase();
    if (/^(PASS|DONE|COMPLETED|CLOSED|OK|ONLINE|GO|SUCCESS|PASSED|MERGED)/.test(s)) return 'is-pass';
    if (/(FAIL|ERROR|DISCONNECTED|HOLD|CRASH)/.test(s)) return 'is-fail';
    if (/BLOCKED|STOP/.test(s)) return 'is-blocked';
    if (/(WAIT|NEED|REVIEW|QUEUED|PENDING|SCHEDULED)/.test(s)) return 'is-waiting';
    if (/(RUNNING|WORKING|PROCESSING|DELEGATING|ACTIVE|SCANNING)/.test(s)) return 'is-running';
    return 'is-skipped';
  }
  var pill = function (st, label) { return '<span class="px-status ' + statusClass(st) + '">' + esc(label == null ? st || '-' : label) + '</span>'; };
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
  };
  var cache = {};
  /** Replace innerHTML only when it changed; keeps typed input values and focus across refreshes. */
  function setHTML(el, html) {
    if (typeof el === 'string') el = $(el);
    if (!el || cache[el.id] === html) return;
    var keep = {}; var focus = document.activeElement && el.contains(document.activeElement) ? document.activeElement.id : null;
    el.querySelectorAll('input[id],select[id],textarea[id]').forEach(function (i) { if (i.type !== 'checkbox') keep[i.id] = i.value; else keep[i.id] = i.checked; });
    el.innerHTML = html; cache[el.id] = html;
    Object.keys(keep).forEach(function (id) { var i = document.getElementById(id); if (!i) return; if (i.type === 'checkbox') i.checked = keep[id]; else if (keep[id] && !i.value) i.value = keep[id]; });
    if (focus && document.getElementById(focus)) document.getElementById(focus).focus();
  }
  function toast(text, isErr) {
    var t = $('toast'); if (!t || !text) return;
    t.textContent = text; t.className = 'toast' + (isErr ? ' is-err' : ''); t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.hidden = true; }, isErr ? 9000 : 6000);
  }
  var act = function (payload, confirmText) { if (window.pacxAct) window.pacxAct(payload, confirmText || ''); };
  var actBtn = function (payload, label, cls, confirmText, icon, title) {
    return '<button type="button" class="btn ' + (cls || '') + '" data-act="' + attr(payload) + '"' + (confirmText ? ' data-confirm="' + esc(confirmText) + '"' : '') + (title ? ' title="' + esc(title) + '"' : '') + (S && S.canAct ? '' : ' disabled') + '>' + (icon || '') + esc(label) + '</button>';
  };
  var copyBtn = function (text, label) { return '<button type="button" class="btn sm ghost" data-copy="' + esc(text) + '" title="Sao chép">' + IC.copy + (label ? esc(label) : '') + '</button>'; };
  var card = function (title, body, opts) {
    opts = opts || {};
    return '<div class="card' + (opts.cls ? ' ' + opts.cls : '') + '"' + (opts.id ? ' id="' + opts.id + '"' : '') + '><div class="card-h"><h2>' + title + '</h2>' + (opts.sub ? '<span class="sub">' + opts.sub + '</span>' : '') + (opts.actions ? '<div class="actions">' + opts.actions + '</div>' : '') + '</div>' + body + '</div>';
  };
  var tbl = function (head, rows) { return '<div class="tbl"><table><thead><tr>' + head.map(function (h) { return '<th>' + h + '</th>'; }).join('') + '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>'; };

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
    var busy = { overview: 1, auth: 1, trello: 1, bots: 1, smoke: 1, office: 1 };
    if (busy[current] || Date.now() - (loadHub._at || 0) > 20000) { loadHub._at = Date.now(); loadHub(); }
  }, 5000);

  /* ---------- routing ---------- */
  var SECTIONS = ['overview', 'review', 'office', 'tasks', 'smoke', 'auth', 'trello', 'events', 'bots', 'config'];
  function route() {
    var h = (location.hash || '').replace('#', '');
    var sec = SECTIONS.indexOf(h) >= 0 ? h : 'overview';
    current = sec;
    document.querySelectorAll('.sec').forEach(function (el) { el.classList.toggle('active', el.id === 'sec-' + sec); });
    document.querySelectorAll('.nav-item').forEach(function (a) { var on = a.getAttribute('data-sec') === sec; a.classList.toggle('active', on); a.setAttribute('aria-selected', String(on)); });
    var el = $('sec-' + sec); var t = $('secTitle'); if (t && el) t.textContent = el.getAttribute('data-title');
    document.title = (el ? el.getAttribute('data-title') + ' - ' : '') + 'PACX QA';
    var navItem = document.querySelector('.nav-item.active'); if (navItem && navItem.scrollIntoView && window.innerWidth < 900) navItem.scrollIntoView({ block: 'nearest', inline: 'center' });
    try { window.dispatchEvent(new CustomEvent('pacx:section', { detail: sec })); } catch (_) { /* old browser */ }
    if (S) { renderSection(); if (sec === 'tasks' && window.renderFloor) window.renderFloor(S); }
    if (sec === 'auth') refreshTotp(true);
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
    setHTML('meta', 'Cập nhật ' + esc(fmt(S.generatedAt, { second: '2-digit', day: undefined, month: undefined })) + ' · LOCK <code>' + esc(String(S.lock || '-').split('|')[0].trim()) + '</code>' + (lockFree ? '' : ' (đang giữ)') + ' · watch ' + (S.watch && S.watch.alive ? 'bật' : 'tắt'));
    badge('review', (S.pending || []).length, (S.pending || []).length ? 'is-warn' : '');
    var running = (S.running || []).filter(function (r) { return r.status === 'RUNNING'; }).length;
    badge('tasks', running ? running + ' chạy' : '', '');
    var sm = (S.reports && S.reports.authMatrix) || null;
    badge('smoke', sm && sm.overall && sm.overall !== 'PASS' ? sm.overall : '', sm && sm.overall === 'FAIL' ? 'is-bad' : 'is-warn');
    var hs = health();
    badge('auth', hs[1].cls === 'is-fail' ? 'off' : '', 'is-bad');
    badge('trello', hs[2].cls === 'is-fail' ? 'off' : '', 'is-bad');
    setHTML('navHealth', hs.map(function (h) { return '<a class="hrow" href="#' + h.sec + '" title="' + esc(h.name + ' ' + h.port + ': ' + h.text) + '"><i class="dot ' + h.cls + '"></i>' + esc(h.name) + '<span>' + esc(h.cls === 'is-pass' ? 'OK' : 'off') + '</span></a>'; }).join(''));
    var sel = $('selAiProfile');
    if (sel && S.aiConfig) {
      var opts = (S.aiConfig.profiles || []).map(function (p) { return '<option value="' + esc(p) + '">' + esc(p) + '</option>'; }).join('');
      if (sel.__o !== opts) { sel.innerHTML = opts; sel.__o = opts; }
      if (document.activeElement !== sel) sel.value = S.aiConfig.profile || S.profile || '';
    }
  }

  /* ---------- sections ---------- */
  function renderSection() {
    if (!S) return;
    var prim = S.projects && (S.projects.projects || []).find(function (p) { return p.primary; });
    if (prim && prim.sites && prim.sites.length) SITES = prim.sites.slice();
    var fn = { overview: renderOverview, review: renderReview, tasks: renderTasks, smoke: renderSmoke, auth: renderAuth, trello: renderTrello, events: renderEvents, bots: renderBots, office: renderOfficeNote, config: function () { /* config.js owns this section */ } }[current];
    if (fn) { try { fn(); } catch (e) { console.error(e); setHTML('sec-' + current, '<div class="banner is-bad">' + IC.alert + 'Lỗi vẽ mục này: ' + esc(e.message) + '</div>'); } }
  }

  function kpi(label, value, sub, cls, href) {
    return '<' + (href ? 'a href="' + href + '"' : 'div') + ' class="kpi"><span class="kpi-l">' + esc(label) + '</span><span class="kpi-v ' + (cls || '') + '">' + esc(value) + '</span><span class="kpi-s">' + (sub || '&nbsp;') + '</span></' + (href ? 'a' : 'div') + '>';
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
    (S.alerts || []).slice(0, 4).forEach(function (al) { h += '<div class="banner is-bad" role="alert">' + IC.alert + '<div class="grow"><b>' + esc(al.title) + '</b><div class="small">' + esc(al.text) + '</div></div></div>'; });
    if (P.length) h += '<div class="banner is-warn">' + IC.alert + '<div class="grow"><b>Có ' + P.length + ' việc chờ anh xử lý</b><div class="small muted">' + P.slice(0, 3).map(function (p) { return '#' + esc(p.task) + ' ' + esc(p.what); }).join(' · ') + (P.length > 3 ? ' ...' : '') + '</div></div><a class="btn primary" href="#review">Mở danh sách</a></div>';
    h += '<div class="kpis">' +
      kpi('Chờ anh xử lý', P.length, P.length ? 'gate / quyết định' : 'không có việc chờ', P.length ? 'is-waiting' : 'is-pass', '#review') +
      kpi('Task đang mở', openTasks, (S.workflows || []).length + ' workflow', '', '#tasks') +
      kpi('Sub agent đang chạy', running, queued ? queued + ' chờ slot' : busySlots + '/' + (S.slots || []).length + ' slot bận', running ? 'is-running' : '', '#tasks') +
      kpi('Hồi quy 4 site', M ? M.overall || '-' : 'chưa có', M ? (M.counts ? M.counts.pass + ' pass · ' + M.counts.fail + ' fail · ' + M.counts.blocked + ' blocked' : '') + ' · ' + esc(ago(M.generatedAt)) : 'chưa chạy ma trận', M ? statusClass(M.overallVerified || M.overall) : '', '#smoke') +
      kpi('Smoke gần nhất', SM ? SM.overall || '-' : cs ? cs.overall || '-' : 'chưa có', SM ? esc(ago(SM.generatedAt)) : cs ? 'commit ' + esc(cs.sha) + ' · ' + esc(ago(cs.at)) : '', statusClass(SM ? SM.overall : cs && cs.overall), '#smoke') +
      kpi('Agent', c.totalDiscovered || 0, (c.working || 0) + (c.processing || 0) + ' đang làm · ' + (c.waiting || 0) + ' chờ', '', '#office') +
      kpi('Chi phí AI', (S.totalCost || 0).toFixed(2) + ' USD', 'profile ' + esc(S.profile || '-'), '', '#tasks') +
      '</div>';
    var hs = health();
    var healthHtml = '<div class="health">' + hs.map(function (x) { return '<a class="hcard" href="#' + x.sec + '"><i class="dot ' + x.cls + '"></i><span><b>' + esc(x.name) + '</b><small>' + esc(x.port) + ' · ' + esc(x.text) + '</small></span>' + pill(x.cls === 'is-pass' ? 'ONLINE' : x.cls === 'is-waiting' ? 'WAITING' : 'OFFLINE', x.cls === 'is-pass' ? 'OK' : 'Offline') + '</a>'; }).join('') + '</div>';
    var ss = siteStatus(S);
    var sitesHtml = '<div class="sites">' + SITES.map(function (site) {
      var x = ss[site];
      return '<a class="site ' + statusClass(x.status) + '" href="#smoke" style="color:inherit;text-decoration:none"><h3>' + site + (x.status ? pill(x.status) : '<span class="chip">chưa có</span>') + '</h3><div class="muted">' + esc(SITE_NAME[site]) + ' · ' + (x.total ? x.pass + '/' + x.total + ' luồng PASS' : 'chưa có kết quả') + '</div><div class="muted">Cổng: ' + esc(x.gateway || '-') + (x.corporate === undefined ? '' : ' · Corporate ' + (x.corporate ? 'bật' : 'tắt')) + '</div></a>';
    }).join('') + '</div>';
    var evs = (S.events || []).slice(0, 7);
    var evHtml = evs.length ? '<div class="tbl"><table><tbody>' + evs.map(function (e) { return '<tr><td class="ev-time">' + esc(fmt(e.timestamp)) + '</td><td>' + pill(e.status) + '</td><td>' + esc(e.message) + '</td></tr>'; }).join('') + '</tbody></table></div>' : '<div class="empty">Chưa có sự kiện.</div>';
    var ag = S.autoGate;
    var agHtml = ag ? '<div class="small muted">Tự duyệt gate: <b>' + esc(ag.mode === 'live' ? 'BẬT THẬT' : ag.mode === 'off' ? 'TẮT' : 'CHẠY THỬ') + '</b> · gate ' + esc((ag.gates || []).join(', ')) + ' · đã đánh giá ' + ag.stats.evaluated + ', lẽ ra duyệt ' + ag.stats.wouldApprove + ', anh cũng duyệt ' + ag.stats.hugoAlsoApproved + '</div>' : '';
    h += '<div class="grid grid-2">' + card('Tình trạng 3 bot', healthHtml + (agHtml ? '<div class="sep"></div>' + agHtml : '')) + card('4 site staging', sitesHtml, { sub: M ? 'theo ma trận ' + esc(fmt(M.generatedAt)) : '' }) + '</div>';
    var csHtml = cs ? '<dl class="kv"><dt>Commit</dt><dd><span class="mono">' + esc(cs.sha) + '</span> ' + esc(cs.subject) + '</dd><dt>Kết quả</dt><dd>' + pill(cs.overall) + (cs.counts ? ' <span class="muted">' + cs.counts.pass + 'P / ' + cs.counts.fail + 'F / ' + cs.counts.blocked + 'B</span>' : '') + (cs.suite ? ' <span class="chip">' + esc(cs.suite) + '</span>' : '') + '</dd><dt>Lúc</dt><dd>' + esc(fmt(cs.at)) + ' (' + esc(ago(cs.at)) + ')</dd>' + (cs.impact && cs.impact.modules.length ? '<dt>Module</dt><dd><div class="chips">' + cs.impact.modules.map(function (m) { return '<span class="chip">' + esc(m.module) + '</span>'; }).join('') + '</div></dd>' : '') + '</dl>' : '<div class="empty">Chưa có lượt smoke theo commit.</div>';
    h += '<div class="grid grid-2">' + card('Sự kiện mới nhất', evHtml, { actions: '<a class="btn sm" href="#events">Xem tất cả</a>' }) + card('Smoke theo commit gần nhất', csHtml, { actions: '<a class="btn sm" href="#trello">Trello</a>' }) + '</div>';
    setHTML('sec-overview', h);
  }

  function renderReview() {
    var P = S.pending || [];
    var ag = S.autoGate;
    var h = '';
    if (ag) h += '<div class="banner"><div class="grow small">Tự duyệt gate: <b>' + esc(ag.mode === 'live' ? 'BẬT THẬT' : ag.mode === 'off' ? 'TẮT' : 'CHẠY THỬ (không duyệt thật)') + '</b> · gate: ' + esc((ag.gates || []).join(', ')) + ' · ma trận tối đa ' + esc(ag.maxMatrixAgeHours) + ' giờ · đã đánh giá ' + ag.stats.evaluated + ', lẽ ra duyệt ' + ag.stats.wouldApprove + ', anh cũng duyệt ' + ag.stats.hugoAlsoApproved + ', anh duyệt nhưng bot giữ ' + ag.stats.hugoApprovedBotHeld + '</div></div>';
    if (!P.length) { setHTML('sec-review', h + card('Chờ anh xử lý', '<div class="empty">Không có việc nào chờ anh. Bot đang tự chạy.</div>')); return; }
    h += '<div class="review-list">' + P.map(function (p) {
      var m = p.cmd ? /^bot approve (\S+) (\S+)$/.exec(p.cmd) : null;
      var primary = '';
      if (m) primary = actBtn({ action: 'approve', id: m[1], what: m[2] }, 'Duyệt và chạy tiếp', 'ok', 'Duyệt ' + m[2] + ' cho #' + m[1] + ' và chạy tiếp?', IC.check);
      else if (p.cmd && /^bot run /.test(p.cmd)) primary = actBtn({ action: 'run', ids: [String(p.task)] }, 'Chạy lại', 'primary', '', IC.play);
      var adv = p.advice ? '<div class="advice"><div>' + pill(p.advice.verdict === 'GO' ? 'PASS' : p.advice.verdict === 'HOLD' ? 'FAIL' : 'WAITING', 'Đề xuất: ' + p.advice.summary) + (p.advice.binding ? ' <span class="muted small">chỉ đề xuất, anh quyết</span>' : '') + '</div>' + (p.advice.reasons && p.advice.reasons.length ? '<ul>' + p.advice.reasons.map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('') + '</ul>' : '') +
        (p.autoGate && p.autoGate.eligible ? '<div class="small"><b>Tự duyệt (' + (p.autoGate.mode === 'live' ? 'thật' : 'chạy thử') + '):</b> ' + (p.autoGate.wouldApprove ? 'lẽ ra đã duyệt ' + esc(p.autoGate.gate) : 'không duyệt: ' + p.autoGate.blockers.map(esc).join('; ')) + '</div>' : '') + '</div>' : '';
      var qs = (p.questions || []);
      var open = qs.filter(function (q) { return !q.answered; }).length;
      var qHtml = qs.length ? '<details' + (open ? ' open' : '') + '><summary>' + open + ' câu hỏi chờ anh / ' + qs.length + '</summary>' + qs.map(function (q, i) {
        var iid = 'qa-' + String(p.task).replace(/[^\w-]/g, '_') + '-' + i;
        return '<div class="q"><b>' + esc(q.q) + '</b><div class="small muted">Bot đã giả định: ' + esc(q.assumption) + ' · case: ' + esc(q.cases) + '</div>' +
          (q.answered ? '<div class="small" style="color:var(--px-pass)">Anh trả lời: ' + esc(q.answer) + '</div>' : (S.canAct ? '<div class="q-row"><input id="' + iid + '" placeholder="Câu trả lời của anh" aria-label="Câu trả lời"><button type="button" class="btn" data-answer="' + attr({ action: 'answer', id: String(p.task), file: q.file, line: q.line }) + '" data-input="' + iid + '">Lưu</button></div>' : '')) + '</div>';
      }).join('') + (S.canAct && p.pendingAnswers ? '<div style="margin-top:8px">' + actBtn({ action: 'apply-answers', id: String(p.task) }, 'Áp dụng ' + p.pendingAnswers + ' câu trả lời và test lại', 'ok') + '</div>' : '') + '</details>' : '';
      return '<article class="ritem ' + statusClass(p.stage) + '"><div class="ritem-h"><span class="tid">#' + esc(p.task) + '</span>' + pill(p.stage) + '<span class="what">' + esc(p.what) + '</span></div>' +
        (p.message ? '<div class="muted small">' + esc(p.message) + '</div>' : '') +
        (p.cmd ? '<div><span class="cmd"><span>' + esc(p.cmd) + '</span>' + copyBtn(p.cmd) + '</span></div>' : '') + adv + qHtml +
        '<div class="ritem-actions">' + primary + actBtn({ action: 'abort', id: String(p.task) }, 'Đóng ngang', 'danger', 'Đóng ngang task #' + p.task + ' ngay lập tức?', IC.x) + actBtn({ action: 'delete', id: String(p.task) }, 'Xóa file', 'danger', 'Xóa toàn bộ file trạng thái và log của task #' + p.task + ' khỏi máy?', IC.trash) + '</div></article>';
    }).join('') + '</div>';
    setHTML('sec-review', h);
  }

  function renderTasks() {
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
    var tHtml = tasks.length ? '<div class="filters">' + (S.canAct ? '<button type="button" class="btn sm" data-selall="1">Chọn tất cả</button><button type="button" class="btn sm" data-selall="0">Bỏ chọn</button><button type="button" class="btn sm danger" id="btnDeleteSelected" disabled>' + IC.trash + 'Xóa các task đã chọn</button>' + actBtn({ action: 'delete-closed' }, 'Xóa mọi task đã CLOSED', 'sm danger', 'Xóa hoàn toàn mọi task đã CLOSED / DONE khỏi máy?') : '') + '</div>' +
      tbl(['', 'Task', 'Site', 'Trạng thái', 'Tiến độ job', 'Vòng', 'AI', 'Chi phí', 'Cập nhật', 'Ghi chú', ''], tasks.map(function (x) {
        return '<tr><td><input type="checkbox" class="task-chk" id="chk-' + esc(x.id) + '" value="' + esc(x.id) + '" aria-label="Chọn #' + esc(x.id) + '"></td><td><details><summary><b>#' + esc(x.id) + '</b></summary><div class="tbl"><table>' + x.jobs.map(function (j) { return '<tr><td><code>' + esc(j.key) + '</code></td><td>' + esc(j.label) + '</td><td>' + pill(j.status) + '</td><td>' + esc(j.ai) + '</td><td class="nowrap">' + esc(dur(j.durSec)) + '</td></tr>'; }).join('') + '</table></div></details></td><td>' + esc(x.site) + '</td><td>' + pill(x.stage) + '</td><td class="nowrap"><span class="mono">' + x.done + '/' + x.total + '</span>' + (x.running ? ' · ' + x.running + ' chạy' : '') + '</td><td class="num">' + esc(x.round) + '</td><td>' + esc(x.profile) + '</td><td class="num">' + (x.cost || 0).toFixed(2) + '</td><td class="nowrap muted">' + esc(fmt(x.updatedAt)) + '</td><td class="muted">' + esc(x.message) + '</td><td>' + (S.canAct ? '<div class="chips">' + (!/^(CLOSED|DONE)$/.test(x.stage) ? actBtn({ action: 'abort', id: String(x.id) }, 'Đóng ngang', 'sm danger', 'Đóng ngang task #' + x.id + ' (dừng mọi sub-agent và đánh dấu CLOSED)?') : '') + actBtn({ action: 'delete', id: String(x.id) }, 'Xóa file', 'sm danger', 'Xóa hoàn toàn state/' + x.id + '.json, logs/' + x.id + ' và gates khỏi máy?') + '</div>' : '') + '</td></tr>';
      })) : '<div class="empty">Chưa có tệp trạng thái <code>state/&lt;id&gt;.json</code> cục bộ. Task trong task-index.md vẫn hiện ở Văn phòng 3D và mục Chờ anh xử lý.</div>';
    loadQuality();
    setHTML('tasksExtra', '<div class="grid">' + card('Chất lượng bộ test case', qualityHtml(), { sub: 'lib/quality.mjs, giống lệnh bot quality &lt;ID&gt;' }) + card('Workflow (pipeline 10 bước)', wfHtml) + card('Sub agent đang làm việc', runHtml) + card('Slot dùng chung và phiên làm việc', slots) + card('Tất cả task trong bot state', tHtml) +
      card('Nhật ký gần nhất (logs/bot.log)', '<pre class="mono" style="margin:0;white-space:pre-wrap;max-height:380px;overflow:auto;font-size:12px">' + esc((S.logTail || []).join('\n')) + '</pre>') + '</div>');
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
    if (!ids || (ids === quality.ids && Date.now() - quality.at < 30000) || loadQuality._busy) return;
    loadQuality._busy = true;
    fetch('/api/quality?id=' + encodeURIComponent(ids), { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) {
      quality = { at: Date.now(), ids: ids, items: (j && j.items) || {} };
      if (current === 'tasks') renderTasks();
    }).catch(function () { quality.at = Date.now(); }).then(function () { loadQuality._busy = false; });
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
  function matrixTable(cells, opts) {
    opts = opts || {};
    var by = {}; cells.forEach(function (c) { by[c.site + '|' + c.flow] = c; });
    var flows = []; cells.forEach(function (c) { if (flows.indexOf(c.flow) < 0) flows.push(c.flow); });
    flows.sort(function (a, b) { return (FLOW_ORDER[a] == null ? 99 : FLOW_ORDER[a]) - (FLOW_ORDER[b] == null ? 99 : FLOW_ORDER[b]); });
    var sites = SITES.filter(function (s) { return cells.some(function (c) { return c.site === s; }); });
    var rows = flows.map(function (f) { return '<tr><td class="flow-name">' + esc(flowLabel(f)) + '<small>' + esc(f) + '</small></td>' + sites.map(function (s) { return '<td class="cell">' + cellHtml(by[s + '|' + f]) + '</td>'; }).join('') + '</tr>'; });
    if (opts.gateways) rows.push('<tr><td class="flow-name">Cổng thanh toán gặp thật</td>' + sites.map(function (s) { var g = opts.gateways[s]; return '<td class="cell small">' + esc((g && g.gateway) || '-') + '</td>'; }).join('') + '</tr>');
    if (opts.corporate) rows.push('<tr><td class="flow-name">Corporate trên site</td>' + sites.map(function (s) { return '<td class="cell">' + (opts.corporate[s] ? pill('PASS', 'Bật') : pill('SKIPPED', 'Tắt')) + '</td>'; }).join('') + '</tr>');
    var table = '<div class="tbl mx-grid"><table><thead><tr><th>Luồng</th>' + sites.map(function (s) { return '<th style="text-align:center">' + s + '</th>'; }).join('') + '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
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
    return withChecks.map(function (c) {
      return '<details' + (c.checks.some(function (k) { return k.ok === false; }) ? ' open' : '') + ' style="margin-top:8px"><summary>' + esc(c.site) + ' · ' + esc(flowLabel(c.flow)) + ' · ' + c.checks.filter(function (k) { return k.ok; }).length + '/' + c.checks.length + ' check đạt ' + (c.verified === false ? '<span class="chip is-unverified">chưa kiểm chứng</span>' : '') + '</summary>' +
        tbl(['Check', 'Method', 'Path', 'Mong đợi', 'Thực tế', 'ms', 'Kết quả', 'Ghi chú'], c.checks.map(function (k) { return '<tr><td>' + esc(k.name) + '</td><td><code>' + esc(k.method) + '</code></td><td class="mono">' + esc(k.path) + '</td><td>' + esc(k.expect) + '</td><td>' + esc(k.status) + '</td><td class="num">' + esc(k.ms == null ? '-' : k.ms) + '</td><td>' + pill(k.ok ? 'PASS' : k.ok === false ? 'FAIL' : 'SKIPPED', k.ok ? 'đạt' : k.ok === false ? 'lỗi' : '-') + '</td><td class="muted">' + esc(k.note) + '</td></tr>'; })) + '</details>';
    }).join('');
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
  function suiteButtons() {
    return actBtn({ action: 'qa-suite', suite: 'smoke' }, 'Smoke 4 site', 'primary', '', IC.play) + actBtn({ action: 'qa-suite', suite: 'regression' }, 'Hồi quy toàn bộ core (4 site)', '', '', IC.refresh) + actBtn({ action: 'smoke-full' }, 'Full matrix 4 site', '', '') + actBtn({ action: 'smoke-quick' }, 'Smoke nhanh + regression', '', '');
  }
  function renderSmoke() {
    var R = S.reports || {}, M = R.authMatrix, SM = R.authSmoke, IM = R.authImpact;
    var h = '<div class="banner"><div class="grow small muted">Kết quả do pacx-auth-bot ghi ra <code>reports/</code>. Ô viền nét đứt = luồng mới viết từ source, chưa kiểm chứng trên staging (FAIL của nó không giữ gate).</div><div class="chips">' + suiteButtons() + '</div></div>';
    var TG = R.traceabilityGaps || [];
    if (TG.length) h += card('File chưa có trong regression-map (14 ngày)', '<div class="small muted" style="margin-bottom:8px">Các file này đã đổi nhưng không khớp dòng nào của <code>regression-map.md</code>, nên commit của chúng chỉ được chạy smoke. Bổ sung vào map để lần sau test đúng luồng liên quan.</div>' +
      tbl(['File', 'Số lần đổi', 'Gần nhất'], TG.slice(0, 25).map(function (g) { return '<tr><td><code>' + esc(g.file) + '</code></td><td>' + esc(g.count) + '</td><td class="small muted">' + esc(fmt(g.lastAt)) + (g.where ? ' · ' + esc(g.where) : '') + '</td></tr>'; })) + (TG.length > 25 ? '<div class="small muted">... và ' + (TG.length - 25) + ' file khác</div>' : ''));
    h += card('Hồi quy đầy đủ (ma trận site x luồng)', M ? '<div class="filters">' + verdictPills(M) + countsLine(M) + '<span class="muted small">lượt ' + esc(fmt(M.generatedAt)) + (M.trigger ? ' · ' + esc(M.trigger) : '') + '</span></div>' + matrixTable(M.cells, { gateways: R.siteGateways, corporate: M.features && M.features.corporate }) + apiChecks(M.cells) : '<div class="empty">Chưa có ma trận. Bấm "Hồi quy toàn bộ core" hoặc chạy <code>node S:\\pacx-auth-bot\\dist\\cli.js matrix --site all</code>.</div>');
    h += '<div class="grid grid-2">' + card('Smoke nhanh gần nhất', SM ? '<div class="filters">' + verdictPills(SM) + countsLine(SM) + '<span class="muted small">' + esc(fmt(SM.generatedAt)) + '</span></div>' + matrixTable(SM.cells) + apiChecks(SM.cells) : '<div class="empty">Chưa có reports/latest-smoke.json.</div>') +
      card('Xu hướng PASS / FAIL theo site', trendHtml(R.matrixTrend), { sub: 'reports/matrix' }) + '</div>';
    h += card('Test theo ảnh hưởng của commit (impact)', IM ? '<div class="filters">' + verdictPills(IM) + countsLine(IM) + '<span class="muted small">' + esc(fmt(IM.generatedAt)) + (IM.trigger ? ' · ' + esc(IM.trigger) : '') + '</span></div>' + planHtml(IM.plan, IM.changedFiles) + '<div class="sep"></div>' + (IM.cells.length ? matrixTable(IM.cells) + apiChecks(IM.cells) : '<div class="empty">Không có luồng nào chạy.</div>') : '<div class="empty">Chưa có reports/latest-impact.json.</div>');
    var G = R.gatewayIntel;
    h += card('Thẻ test so với tài liệu chính thức', G ? '<div class="chips">' + ['stripe', 'xendit'].map(function (g) { var x = G.gateways[g]; if (!x) return '<span class="chip">' + g + ': chưa kiểm</span>'; return pill(x.status === 'OK' ? 'PASS' : x.status === 'ERROR' ? 'BLOCKED' : 'FAIL', g + ': ' + x.status) + (x.notInDocs ? ' <span class="small muted">' + x.notInDocs + ' thẻ không còn trong tài liệu</span>' : '') + (x.newInDocs ? ' <span class="small muted">' + x.newInDocs + ' thẻ mới</span>' : ''); }).join(' ') + '</div><div class="small muted" style="margin-top:6px">kiểm lúc ' + esc(fmt(G.checkedAt)) + '</div>' : '<div class="empty">Chưa đối chiếu. Bấm Gateway Intel ở mục Auth.</div>');
    setHTML('sec-smoke', h);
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
  function refreshTotp(force) {
    if (current !== 'auth' || document.hidden || !H || !H.auth || !H.auth.online) return;
    var list = accountsList().filter(function (a) { return a.hasSecret; }).slice(0, 24);
    var now = Date.now();
    var need = list.filter(function (a) { var t = totp[tkey(a)]; return force || !t || t.remaining - (now - t.at) / 1000 <= 0.3; });
    if (!need.length || refreshTotp._busy) return;
    refreshTotp._busy = true;
    Promise.all(need.map(function (a) {
      var u = '/api/auth/2fa?email=' + encodeURIComponent(a.email || a.name) + (a.country ? '&site=' + encodeURIComponent(a.country) : '');
      return fetch(u, { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { if (j && j.code) totp[tkey(a)] = { code: j.code, remaining: Number(j.remainingSeconds) || 30, period: Number(j.period) || a.period || 30, at: Date.now() }; }).catch(function () { /* daemon went offline */ });
    })).then(function () { refreshTotp._busy = false; paintTotp(); });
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
  setInterval(function () { if (current === 'auth' && !document.hidden) { paintTotp(); refreshTotp(false); } }, 1000);

  function renderAuth() {
    var A = H && H.auth, R = S.reports || {}, ab = (S.companions && S.companions.authBot) || {};
    var online = A ? A.online : ab.daemonOnline;
    var buttons = actBtn({ action: 'qa-suite', suite: 'smoke' }, 'Smoke 4 site', 'primary', '', IC.play) + actBtn({ action: 'qa-suite', suite: 'regression' }, 'Hồi quy 4 site', '', '', IC.refresh) + actBtn({ action: 'gateway-intel' }, 'Gateway Intel', '', '', IC.card) + actBtn({ action: 'accounts-check' }, 'Check Accounts', '', '', IC.search) + actBtn({ action: 'storage-cleanup' }, 'Dọn dẹp lưu trữ', '', '', IC.broom);
    var h = '';
    if (!A) h += '<div class="banner">Đang tải dữ liệu pacx-auth-bot...</div>';
    else if (!online) h += '<div class="banner is-off">' + IC.off + '<div class="grow"><b>pacx-auth-bot (:3888) đang offline</b><div class="small muted">Danh sách vault và mã 2FA cần daemon chạy (<code>S:\\pacx-auth-bot\\start-bot.bat</code>). Thẻ test và cấu hình Corporate dưới đây đọc từ file trên đĩa.</div></div></div>';
    var st = A && A.status;
    h += card('pacx-auth-bot', '<dl class="kv"><dt>Trạng thái</dt><dd>' + pill(online ? 'ONLINE' : 'OFFLINE', online ? 'Online' : 'Offline') + '</dd>' + (st ? '<dt>Thời gian chạy</dt><dd>' + esc(dur(st.uptimeSeconds)) + '</dd><dt>Tài khoản vault</dt><dd>' + esc(st.totalAccounts) + ' · ' + esc(st.rememberedCredentials || 0) + ' mật khẩu nhớ</dd><dt>Lệch giờ NTP</dt><dd>' + esc(st.timeOffsetMs) + ' ms</dd><dt>Lưu trữ reports</dt><dd>' + esc(st.storageReportsMb) + ' MB · ' + esc(st.storageFiles) + ' file</dd>' : '') + '<dt>Vault web</dt><dd><a href="https://2fa-cloud-vault.vercel.app/" target="_blank" rel="noopener">2fa-cloud-vault.vercel.app</a></dd><dt>Trang dự phòng</dt><dd><a href="http://127.0.0.1:3888/" target="_blank" rel="noopener">127.0.0.1:3888</a></dd></dl>', { actions: buttons });
    var feats = (A && A.features && A.features.corporate) || (R.authMatrix && R.authMatrix.features && R.authMatrix.features.corporate) || null;
    var ta = (A && A.testAccounts) || {};
    var featHtml = '<div class="sites">' + SITES.map(function (s) {
      var on = feats ? feats[s] : undefined;
      return '<div class="site ' + (on ? 'is-pass' : '') + '"><h3>' + s + (on === undefined ? '<span class="chip">?</span>' : on ? pill('PASS', 'Corporate bật') : pill('SKIPPED', 'Corporate tắt')) + '</h3><div class="muted">Individual: ' + esc((ta.individual && ta.individual[s]) || '-') + '</div><div class="muted">Corporate: ' + esc((ta.corporate && ta.corporate[s]) || '-') + '</div></div>';
    }).join('') + '</div><div class="small muted" style="margin-top:8px">Corporate tắt thì login-corporate và register-corporate được SKIPPED ở site đó (không tính lỗi). Đổi bằng <code>node dist/cli.js features</code> hoặc trang :3888.</div>';
    h += card('Tính năng theo site và tài khoản test', featHtml);
    if (A && A.accounts) {
      var list = accountsList();
      var rows = list.slice(0, 80).map(function (a) {
        return '<tr><td><b>' + esc(a.name) + '</b>' + (a.email && a.email !== a.name ? '<div class="muted small">' + esc(a.email) + '</div>' : '') + '</td><td>' + esc(a.issuer || '-') + '</td><td>' + esc(a.country || '-') + '</td><td>' + esc(a.userType || '-') + '</td><td class="nowrap">' + (a.hasSecret ? '<span class="totp" data-totp="' + esc(tkey(a)) + '"><span class="muted small">' + (list.indexOf(a) < 24 ? 'đang lấy mã...' : 'lọc để xem mã') + '</span></span>' : '<span class="muted small">không có secret</span>') + '</td></tr>';
      });
      h += card('Tài khoản vault và mã 2FA', '<div class="filters"><div class="seg" role="group" aria-label="Lọc site">' + ['ALL'].concat(SITES).map(function (s) { return '<button type="button" data-authsite="' + s + '" aria-pressed="' + (authFilter.site === s) + '">' + (s === 'ALL' ? 'Tất cả' : s) + '</button>'; }).join('') + '</div><input type="search" id="authSearch" placeholder="Tìm email, issuer, loại..." aria-label="Tìm tài khoản"><span class="muted small">' + list.length + '/' + A.accounts.length + ' tài khoản · mã lấy qua :3900 proxy, chỉ 24 dòng đầu</span></div>' +
        (rows.length ? tbl(['Tài khoản', 'Issuer', 'Site', 'Loại', 'Mã 2FA'], rows) : '<div class="empty">Không có tài khoản khớp.</div>'), { id: 'authAccounts' });
    } else if (A && online) h += card('Tài khoản vault và mã 2FA', '<div class="banner is-bad">Không đọc được vault qua proxy: ' + esc(A.accountsError || 'lỗi') + '</div>');
    var C = A && A.cards;
    if (C) {
      var gw = function (key, g) {
        if (!g) return '';
        return '<h3 style="margin:10px 0 8px">' + esc(g.gateway || key) + (key === 'xendit' && g.otpVerified === false ? ' <span class="chip is-unverified" title="' + esc(g.otpNote || '') + '">OTP 3DS chưa xác nhận</span>' : '') + '</h3><div class="cards-grid">' + Object.keys(g.cards).map(function (k) {
          var c = g.cards[k];
          return '<div class="tcard"><div class="chips">' + pill(c.role === 'decline' ? 'FAIL' : /3ds/.test(c.role) ? 'WAITING' : 'PASS', c.role) + (c.inDocs === false ? '<span class="chip is-unverified">không còn trong tài liệu</span>' : '') + '</div><div class="num">' + esc(String(c.number).replace(/(\d{4})(?=\d)/g, '$1 ')) + copyBtn(c.number) + '</div><div class="small muted">HSD ' + esc(c.expiry) + (c.cvc ? ' · CVC ' + esc(c.cvc) : '') + (c.otp ? ' · OTP ' + esc(c.otp) : '') + (c.postalCode ? ' · ZIP ' + esc(c.postalCode) : '') + '</div><div class="small">' + esc(c.description || k) + '</div></div>';
        }).join('') + '</div>';
      };
      h += card('Thẻ thanh toán test', gw('stripe', C.stripe) + gw('xendit', C.xendit), { sub: C.checkedAt ? 'đối chiếu ' + esc(fmt(C.checkedAt)) : '' });
    }
    var AC = R.accountsCheck;
    if (AC) h += card('Kiểm tra độ phủ tài khoản', (AC.missing && AC.missing.length ? '<div class="chips">' + AC.missing.map(function (m) { return pill('BLOCKED', m); }).join('') + '</div>' : '<div class="empty">Đủ tài khoản cho 4 site.</div>') + '<div class="small muted" style="margin-top:6px">kiểm lúc ' + esc(fmt(AC.checkedAt)) + '</div>');
    setHTML('sec-auth', h);
    paintTotp();
    refreshTotp(false);
  }

  /* ----- trello ----- */
  var LISTS = ['Done Development', 'Internal QA', 'Staging UAT', 'In Progress'];
  var listKey = function (name) { var n = String(name || '').toLowerCase(); if (/done/.test(n)) return 0; if (/internal/.test(n)) return 1; if (/uat|staging/.test(n)) return 2; if (/progress/.test(n)) return 3; return -1; };
  function commitRuns(cs) {
    if (!cs || !cs.runs || !cs.runs.length) return '<div class="empty">Chưa có lượt smoke theo commit.</div>';
    return tbl(['Commit', 'Nội dung, module và luồng', 'Card', 'Kết quả', 'Hồi quy', 'Lúc'], cs.runs.map(function (r) {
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
  }
  function renderTrello() {
    var T = H && H.trello, R = S.reports || {};
    var rep = T ? T.report : null;
    var h = '';
    if (!T) h += '<div class="banner">Đang tải dữ liệu trello-claude-bot...</div>';
    else if (!T.online) h += '<div class="banner is-off">' + IC.off + '<div class="grow"><b>trello-claude-bot (:3000) đang offline</b><div class="small muted">Dữ liệu dưới đây đọc từ <code>S:\\trello-claude-bot\\data</code> (lần ghi cuối của bot). Poller và webhook không chạy.</div></div></div>';
    var po = rep && rep.poller;
    var btns = actBtn({ action: 'smoke-quick' }, 'Smoke nhanh + regression (4 site)', 'primary', '', IC.play) + actBtn({ action: 'qa-suite', suite: 'regression' }, 'Hồi quy toàn bộ core', '', '', IC.refresh) + actBtn({ action: 'retry-blocked' }, 'VPN đã bật: chạy lại task BLOCKED', 'ok', '', IC.refresh, 'Xoá cache preflight VPN cũ và chạy tiếp các task đang bị BLOCKED');
    h += card('trello-claude-bot', '<dl class="kv"><dt>Trạng thái</dt><dd>' + pill(T && T.online ? 'ONLINE' : 'OFFLINE', T && T.online ? 'Online' : 'Offline') + '</dd>' + (po ? '<dt>Poller</dt><dd>' + esc(po.pollMode || '-') + (po.scanning ? ' · đang quét' : '') + (po.errorStreak ? ' · ' + po.errorStreak + ' lỗi liên tiếp' : '') + '</dd><dt>Đang xử lý</dt><dd>' + esc(po.inFlightCount || 0) + ' card</dd>' : '') + (rep && rep.runner ? '<dt>Runner</dt><dd>' + esc(rep.runner) + '</dd>' : '') + (rep && rep.uptime != null && T.online ? '<dt>Thời gian chạy</dt><dd>' + esc(dur(rep.uptime)) + '</dd>' : '') + '<dt>Trang dự phòng</dt><dd><a href="http://127.0.0.1:3000/dashboard" target="_blank" rel="noopener">127.0.0.1:3000/dashboard</a></dd></dl>', { actions: btns });
    if (rep) {
      var briefs = rep.cardBriefs || [];
      var cols = LISTS.map(function () { return []; }); var other = [];
      briefs.forEach(function (b) { var k = listKey(b.list); (k >= 0 ? cols[k] : other).push(b); });
      h += card('Card theo cột (Done Dev, Internal QA, Staging UAT, In Progress)', '<div class="lists">' + LISTS.map(function (l, i) { return '<div class="tlist"><h3><span>' + esc(l) + '</span><span>' + cols[i].length + '</span></h3>' + (cols[i].slice(0, 8).map(function (b) { return '<div class="tcardmini"><b>#' + esc(b.taskId) + '</b> ' + esc(b.name.replace(/^\[PACX\]\s*#?\d*\s*/, '')) + '</div>'; }).join('') || '<div class="muted small">trống</div>') + '</div>'; }).join('') + '</div>' + (other.length ? '<div class="small muted" style="margin-top:6px">Cột khác: ' + other.map(function (b) { return '#' + esc(b.taskId) + ' (' + esc(b.list || '?') + ')'; }).join(', ') + '</div>' : ''));
      h += card('Brief đọc từ mô tả card', briefs.length ? tbl(['Card', 'Cột', 'Site', 'AC', 'Branch', 'Auth/Pay', 'Lưu ý', 'Cập nhật'], briefs.slice(0, 30).map(function (b) {
        return '<tr><td><b>#' + esc(b.taskId) + '</b> ' + (b.url ? '<a href="' + esc(b.url) + '" target="_blank" rel="noopener">' + esc(b.name) + '</a>' : esc(b.name)) + '</td><td>' + esc(b.list) + '</td><td>' + esc((b.sites || []).join(', ') || '-') + '</td><td class="num">' + b.acCount + '</td><td class="mono">' + esc(b.branch || '-') + '</td><td>' + (b.touchesAuthPayment ? pill('WAITING', 'có') : '-') + '</td><td>' + ((b.gaps || []).length ? '<span title="' + esc(b.gaps.join('; ')) + '">' + pill('BLOCKED', b.gaps.length + ' lưu ý') + '</span>' : '-') + '</td><td class="nowrap muted">' + esc(fmt(b.updatedAt)) + '</td></tr>';
      })) : '<div class="empty">Chưa có card brief.</div>');
      var cs = rep.commitSmoke;
      h += card('Smoke theo commit', commitRuns(cs), { sub: cs ? 'nhánh ' + esc(cs.branch) + ' · HEAD <span class="mono">' + esc(String(cs.head || '-').slice(0, 9)) + '</span> · kiểm ' + esc(ago(cs.lastCheckedAt)) + (cs.running ? ' · đang smoke ' + esc(String(cs.running.sha || '').slice(0, 9)) : '') + (cs.lastError ? ' · lỗi: ' + esc(cs.lastError) : '') : '' });
      var prs = rep.prs || [];
      var uat = Object.keys(rep.pendingUat || {}).map(function (k) { return Object.assign({ id: k }, rep.pendingUat[k]); });
      var deb = Object.keys(rep.debounce || {}).map(function (k) { return Object.assign({ id: k }, rep.debounce[k]); });
      h += '<div class="grid grid-3">' +
        card('Pull Request', prs.length ? tbl(['PR', 'Trạng thái', 'Nhánh', 'Card / module'], prs.map(function (p) {
          var im = p.impact && p.impact.modules ? p.impact.modules.map(function (m) { return '<span class="chip">' + esc(m.module || m) + '</span>'; }).join('') : '';
          return '<tr><td><b>#' + esc(p.number) + '</b> ' + esc(p.title) + '</td><td>' + pill(p.merged ? 'MERGED' : p.action, p.merged ? 'merged' : p.action) + (p.overall ? ' ' + pill(p.overall) : '') + '</td><td class="mono">' + esc(p.base || '-') + '</td><td><div class="chips">' + (p.cards || []).map(function (c) { return '<span class="chip">#' + esc(c) + '</span>'; }).join('') + im + '</div></td></tr>';
        })) : '<div class="empty">Chưa nhận PR nào qua webhook.</div>') +
        card('Hàng chờ chuyển UAT', uat.length ? uat.map(function (u) { return '<div class="tcardmini"><b>#' + esc(u.taskId || u.id) + '</b> ' + esc(u.cardName || '') + '<div class="small muted">Hẹn: ' + esc(fmt(u.scheduledFor || u.dueAt)) + '</div></div>'; }).join('') : '<div class="empty">Không có card nào chờ chuyển UAT.</div>') +
        card('Bộ đệm gom lỗi (debounce)', deb.length ? deb.map(function (d) { return '<div class="tcardmini"><b>' + esc(d.cardName || d.id) + '</b><div class="small muted">' + esc(d.failedCount || (d.failedCases || []).length || 1) + ' case lỗi · gửi lúc ' + esc(fmt(d.dueAt)) + '</div>' + ((d.failedCases || []).length ? '<div class="small">' + d.failedCases.slice(0, 5).map(function (c) { return 'Case ' + esc(c.no) + ': ' + esc(c.desc); }).join('<br>') + '</div>' : '') + '</div>'; }).join('') : '<div class="empty">Không có lỗi đang gom.</div>') + '</div>';
    }
    var G1 = R.gate1Shadow || [];
    h += card('Gate 1 tự kéo card (chạy thử)', G1.length ? tbl(['Card', 'Kết quả', 'Lý do giữ', 'Lúc'], G1.slice(0, 12).map(function (g) { return '<tr><td>' + esc(g.name) + '</td><td>' + (g.wouldMove ? pill('PASS', 'lẽ ra kéo') : pill('BLOCKED', 'giữ')) + '</td><td class="muted">' + esc((g.blockers || []).join('; ') || '-') + '</td><td class="nowrap muted">' + esc(fmt(g.at)) + '</td></tr>'; })) : '<div class="empty">Chưa có card nào bị giữ ở Done Development.</div>');
    setHTML('sec-trello', h);
  }

  /* ----- events ----- */
  var filters = { project: 'ALL', agent: 'ALL', status: 'ALL', q: '' };
  function renderEvents() {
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
    var h = card('Dòng thời gian sự kiện', '<div class="filters"><select id="fltProject" aria-label="Lọc dự án">' + opt(uniq(function (e) { return e.projectId; }), filters.project, 'Mọi dự án') + '</select><select id="fltAgent" aria-label="Lọc agent">' + opt(uniq(function (e) { return e.agentId; }), filters.agent, 'Mọi agent') + '</select><select id="fltStatus" aria-label="Lọc trạng thái">' + opt(uniq(function (e) { return String(e.status || '').toUpperCase(); }), filters.status, 'Mọi trạng thái') + '</select><input type="search" id="fltSearch" placeholder="Tìm task, agent, nội dung..." aria-label="Tìm sự kiện"><span class="muted small">' + list.length + '/' + evs.length + '</span></div>' +
      (list.length ? tbl(['Lúc', 'Loại', 'Agent', 'Task', 'Trạng thái', 'Nguồn', 'Nội dung'], list.slice(0, 80).map(function (e) { return '<tr><td class="ev-time">' + esc(fmt(e.timestamp, { second: '2-digit' })) + '</td><td><code>' + esc(e.eventType) + '</code></td><td>' + esc(e.agentId) + '</td><td>' + (e.taskId ? '#' + esc(e.taskId) : '-') + '</td><td>' + pill(e.status) + '</td><td class="muted">' + esc(e.source) + '</td><td>' + esc(e.message) + '</td></tr>'; })) : '<div class="empty">Không có sự kiện khớp bộ lọc.</div>'), { sub: 'SSE /api/events/stream' });
    var ta = S.telemetryAudit;
    if (ta) h += card('Độ phủ dữ liệu theo nguồn (adapter)', tbl(['Nguồn', 'Đường dẫn', 'Trạng thái', 'Độ phủ', 'Chi tiết'], (ta.sources || []).map(function (s) { var c = s.coverage === 'FULL' ? 'PASS' : s.coverage === 'PARTIAL' ? 'WAITING' : 'FAIL'; return '<tr><td><b>' + esc(s.name) + '</b></td><td class="mono">' + esc(s.path) + '</td><td>' + pill(c, s.status) + '</td><td>' + pill(c, s.coverage) + '</td><td>' + esc(s.detail) + (s.missingReason ? '<div class="small" style="color:var(--px-waiting)">' + esc(s.missingReason) + '</div>' : '') + '</td></tr>'; })));
    setHTML('sec-events', h);
  }

  /* ----- companion bots ----- */
  function agentCard(a, extra) {
    if (!a) return '';
    return '<div class="card" style="border-top:3px solid ' + esc(a.color || 'var(--px-accent)') + '"><div class="card-h"><h2>' + esc(a.name) + '</h2>' + pill(a.status) + '</div><dl class="kv"><dt>Vai trò</dt><dd>' + esc(a.role) + '</dd><dt>Đang làm</dt><dd>' + esc(a.currentExecution || '-') + '</dd><dt>Gần nhất</dt><dd>' + esc(a.latestActivity || '-') + '</dd><dt>Công cụ</dt><dd>' + esc((a.tools || []).join(', ') || '-') + '</dd><dt>Nhịp</dt><dd>' + esc(a.slot || '-') + '</dd>' + (a.errorInfo ? '<dt>Lỗi</dt><dd style="color:var(--px-fail)">' + esc(a.errorInfo) + '</dd>' : '') + '</dl>' + (extra || '') + '</div>';
  }
  function renderBots() {
    var all = ((S.agentRegistry && S.agentRegistry.activeAgents) || []);
    var find = function (id) { return all.find(function (a) { return a.id === id; }); };
    var dw = S.companions && S.companions.devWatch;
    var dwExtra = '';
    if (dw) {
      dwExtra = '<div class="sep"></div>' + (dw.available ? '' : '<div class="banner is-off">Không thấy ' + esc(dw.root) + '</div>') +
        '<dl class="kv"><dt>Chạy ở đâu</dt><dd>GitHub Actions' + (dw.schedule ? ', ' + esc(dw.schedule.trigger) : '') + '</dd><dt>Lịch</dt><dd>Thứ 2, 4, 6 lúc 08:00 giờ VN' + (dw.schedule && dw.schedule.cron ? ' <span class="muted small">(cron UTC <code>' + esc(dw.schedule.cron) + '</code>)</span>' : '') + '</dd><dt>Lượt tới</dt><dd>' + esc(dw.schedule && dw.schedule.nextRunAt ? fmt(dw.schedule.nextRunAt, { weekday: 'long' }) : '-') + '</dd><dt>Cảnh báo gần nhất</dt><dd>' + esc(dw.lastAlertDay || 'chưa có') + '</dd><dt>state.json trên máy</dt><dd>' + esc(fmt(dw.stateUpdatedAt)) + ' <span class="muted small">(cập nhật khi git pull repo dev-watch-bot)</span></dd></dl>' +
        tbl(['Dự án', 'Hạng mục theo dõi', 'Cảnh báo gần nhất', 'Các ngày có cảnh báo'], (dw.projects || []).map(function (p) { return '<tr><td><b>' + esc(p.id) + '</b></td><td><div class="chips">' + (p.items || []).map(function (i) { return '<span class="chip">' + esc(i) + '</span>'; }).join('') + '</div></td><td>' + esc(p.lastAlertDay || '-') + (p.lastAlertItems && p.lastAlertItems.length ? '<div class="muted small">' + esc(p.lastAlertItems.join(', ')) + '</div>' : '') + '</td><td class="small muted">' + esc((p.alertDays || []).slice(-6).join(', ')) + '</td></tr>'; })) +
        '<div class="small muted" style="margin-top:6px">Workflow: ' + (dw.workflows || []).map(function (w) { return esc(w.name) + ' (' + esc(w.file) + (w.project ? ', ' + esc(w.project) : '') + ')'; }).join(' · ') + '</div>';
    }
    var hs = health();
    var h = '<div class="health" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr))">' + hs.map(function (x) { return '<a class="hcard" href="#' + x.sec + '"><i class="dot ' + x.cls + '"></i><span><b>' + esc(x.name) + '</b><small>' + esc(x.port) + ' · ' + esc(x.text) + '</small></span></a>'; }).join('') + '</div>';
    h += '<div class="grid grid-2">' + agentCard(find('bot:pacx-auth-bot'), '<div style="margin-top:8px"><a class="btn sm" href="#auth">Mở mục Auth</a></div>') + agentCard(find('bot:trello-claude-bot'), '<div style="margin-top:8px"><a class="btn sm" href="#trello">Mở mục Trello</a></div>') + '</div>';
    h += agentCard(find('bot:dev-watch-bot') || { name: 'dev-watch-bot', status: 'UNKNOWN', role: 'CVE và EOL scanner' }, dwExtra);
    var ex = extraBots();
    if (ex.length) h += '<div class="grid grid-2">' + ex.map(function (x) {
      var link = x.bot.port && x.bot.page ? '<div style="margin-top:8px"><a class="btn sm" href="http://127.0.0.1:' + x.bot.port + esc(x.bot.page) + '" target="_blank" rel="noopener">Mở trang của bot</a></div>' : '';
      return agentCard(x.agent || { name: x.bot.name, status: 'UNKNOWN', role: x.bot.label, color: x.bot.color }, '<div class="small muted" style="margin-top:6px">Dự án: ' + esc(x.project ? x.project.name : 'Dùng chung') + '</div>' + link);
    }).join('') + '</div>';
    var reg = S.projects;
    if (reg) h += card('Dự án', tbl(['Dự án', 'Site', 'Bot'], (reg.projects || []).map(function (p) {
      return '<tr><td><i class="dot" style="background:' + esc(p.color) + '"></i> <b>' + esc(p.name) + '</b>' + (p.primary ? ' <span class="chip">chính</span>' : '') + '</td><td>' + esc((p.sites || []).join(', ') || '-') + '</td><td>' + esc((reg.bots || []).filter(function (b) { return b.project === p.id; }).map(function (b) { return b.name; }).join(', ') || '-') + '</td></tr>';
    }).concat((reg.bots || []).some(function (b) { return !b.project; }) ? ['<tr><td><b>Dùng chung</b></td><td>-</td><td>' + esc(reg.bots.filter(function (b) { return !b.project; }).map(function (b) { return b.name; }).join(', ')) + '</td></tr>'] : [])) +
      ((reg.errors || []).concat(reg.warnings || []).length ? '<div class="banner is-warn" style="margin-top:8px">' + (reg.errors || []).concat(reg.warnings || []).map(esc).join('<br>') + '</div>' : '') +
      '<div class="small muted" style="margin-top:6px">Thêm dự án hoặc bot: mục <a href="#config">Cấu hình</a> (cần đăng nhập).</div>');
    var sched = all.filter(function (a) { return a.type === 'SCHEDULER' || a.type === 'SCHEDULED_AGENT'; });
    if (sched.length) h += card('Bộ lập lịch của pacx-qa-workspace', tbl(['Tên', 'Trạng thái', 'Đang làm', 'Nhịp'], sched.map(function (a) { return '<tr><td><b>' + esc(a.shortName || a.name) + '</b></td><td>' + pill(a.status) + '</td><td>' + esc(a.latestActivity || a.currentExecution || '-') + '</td><td>' + esc(a.slot || '-') + '</td></tr>'; })));
    setHTML('sec-bots', h);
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
    var sa = t.closest('[data-selall]');
    if (sa) { document.querySelectorAll('.task-chk').forEach(function (c) { c.checked = sa.getAttribute('data-selall') === '1'; }); syncDel(); return; }
    if (t.closest('#btnDeleteSelected')) {
      var ids = Array.prototype.map.call(document.querySelectorAll('.task-chk:checked'), function (c) { return c.value; });
      if (ids.length) act({ action: 'delete', ids: ids }, 'Xóa sạch ' + ids.length + ' task (' + ids.map(function (x) { return '#' + x; }).join(', ') + ') khỏi máy?');
    }
  });
  function syncDel() { var b = $('btnDeleteSelected'); if (b) b.disabled = !document.querySelectorAll('.task-chk:checked').length; }
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t.classList && t.classList.contains('task-chk')) syncDel();
    if (t.id === 'selAiProfile' && t.value) act({ action: 'set-ai', profile: t.value });
    if (t.id === 'selAiOverride' && t.value) {
      var v = t.value; t.value = '';
      if (v === 'reset') act({ action: 'set-ai', kind: 'reset', spec: 'reset' });
      else if (v.indexOf('all:') === 0) act({ action: 'set-ai', kind: 'all', spec: v.slice(4) });
    }
    if (t.id === 'fltProject') { filters.project = t.value; renderEvents(); }
    if (t.id === 'fltAgent') { filters.agent = t.value; renderEvents(); }
    if (t.id === 'fltStatus') { filters.status = t.value; renderEvents(); }
  });
  document.addEventListener('input', function (e) {
    var t = e.target;
    if (t.id === 'fltSearch') { filters.q = t.value; clearTimeout(renderEvents._t); renderEvents._t = setTimeout(renderEvents, 200); }
    if (t.id === 'authSearch') { authFilter.q = t.value; clearTimeout(renderAuth._t); renderAuth._t = setTimeout(function () { renderAuth(); refreshTotp(true); }, 250); }
  });
  function fallbackCopy(text) {
    var ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (_) { /* nothing else to try */ } ta.remove();
  }
  // office.js writes action results into #floorMsg (Task section); mirror them as a toast so every section sees them
  var fm = $('floorMsg');
  if (fm && window.MutationObserver) new MutationObserver(function () { if (!fm.hidden && fm.textContent) toast(fm.textContent, fm.classList.contains('err')); }).observe(fm, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });

  if (window.PacxDayNight) window.PacxDayNight.mountControl($('pxTheme'));
  route();
  loadState();
  loadHub();
  connectSSE();
})();
