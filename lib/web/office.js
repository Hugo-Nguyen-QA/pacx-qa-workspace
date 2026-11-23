/*
 * Office floor of the PACX QA Bot dashboard. One room per task, one desk per sub agent (a RUNNING or QUEUED job),
 * a stage track with percent and ETA per task, and the smoke reports of the two companion bots.
 * Data: /api/state (state.tasks[].progress, state.agents[], state.reports). Actions: POST /api/action.
 * A room is re-rendered only when its HTML changed; clocks tick locally from data-start, so animations do not restart.
 */
(function () {
  'use strict';
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var dur = function (s) { if (s == null || isNaN(s)) return '-'; s = Math.max(0, Math.round(s)); return s < 60 ? s + ' giây' : s < 3600 ? Math.floor(s / 60) + ' phút ' + (s % 60) + ' giây' : Math.floor(s / 3600) + ' giờ ' + Math.floor(s % 3600 / 60) + ' phút'; };
  var hhmm = function (iso) { return iso ? new Date(iso).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }) : '-'; };

  var ROLE = {
    planner: { name: 'Planner', tag: 'PLAN', color: '#38bdf8' }, analyst: { name: 'Code Analyst', tag: 'CODE', color: '#818cf8' },
    designer: { name: 'Test Designer', tag: 'CASE', color: '#c084fc' }, reviewer: { name: 'Reviewer', tag: 'REVIEW', color: '#2dd4bf' },
    executor: { name: 'Test Executor', tag: 'EXEC', color: '#34d399' }, auditor: { name: 'Bug & Auditor', tag: 'AUDIT', color: '#fb7185' },
    scribe: { name: 'Scribe', tag: 'SHEET', color: '#fb923c' }, authbot: { name: 'Auth Bot', tag: 'AUTH', color: '#10b981' },
    hugo: { name: 'Hugo', tag: 'HUGO', color: '#eab308' }, trellobot: { name: 'Trello Bot', tag: 'TRELLO', color: '#0284c7' },
  };
  var svg = function (d) { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>'; };
  var IC = {
    play: svg('<path d="M7 4v16l13-8z"/>'),
    pause: svg('<path d="M9 5v14M15 5v14"/>'),
    x: svg('<path d="M18 6 6 18M6 6l12 12"/>'),
    search: svg('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/>'),
    card: svg('<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>'),
    trash: svg('<path d="M3 6h18M8 6V4h8v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>'),
    smoke: svg('<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>'),
    globe: svg('<circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>'),
    refresh: svg('<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>'),
  };
  var STAGE_PILL = function (st) { return /^DONE|^CLOSED/.test(st) ? 'ok' : /WAITING|NEED|REVIEW/.test(st) ? 'warn' : /BLOCKED|FAIL|ERROR|STOP/.test(st) ? 'bad' : 'run'; };
  var person = function (role) { var r = ROLE[role] || ROLE.executor; return '<div class="person" style="--rc:' + r.color + '"><i class="head"></i><i class="body"></i><i class="hand l"></i><i class="hand r"></i><span class="tag">' + r.tag + '</span></div>'; };

  var cache = {};            // room id -> last html
  var lastState = null;

  function msg(text, isErr) {
    var el = document.getElementById('floorMsg'); if (!el) return;
    el.hidden = !text; el.textContent = text || ''; el.className = 'floor-msg' + (isErr ? ' err' : '');
    if (text && !isErr) setTimeout(function () { if (el.textContent === text) el.hidden = true; }, 8000);
  }

  var lastActKey = '';
  var lastActAt = 0;
  var inFlight = {};

  function act(payload, confirmText) {
    var actKey = JSON.stringify(payload || {});
    if (inFlight[actKey]) {
      msg('Lệnh này đang chạy — vui lòng chờ giây lát...');
      return;
    }
    if (actKey === lastActKey && Date.now() - lastActAt < 2500) {
      msg('Lệnh vừa được gửi, đang xử lý — vui lòng chờ giây lát...');
      return;
    }
    if (confirmText && !window.confirm(confirmText)) return;
    inFlight[actKey] = true;
    lastActKey = actKey;
    lastActAt = Date.now();
    fetch('/api/action', { method: 'POST', headers: { 'content-type': 'application/json', 'x-pacx-dash': '1' }, body: JSON.stringify(payload) })
      .then(function (r) { return r.json(); })
      .then(function (o) { msg(o.ok ? (o.message || 'Đã gửi lệnh.') : 'Lỗi: ' + (o.error || 'không rõ'), !o.ok); })
      .catch(function (e) { msg('Lỗi kết nối: ' + e.message, true); })
      .then(function () { delete inFlight[actKey]; if (window.tick) window.tick(); });
  }
  window.pacxAct = act;

  function stageChip(s) {
    var count = s.total > 1 || (s.status === 'running' && s.total) ? ' ' + s.done + '/' + s.total : '';
    var title = s.name + ': ' + ({ done: 'xong', running: 'đang chạy', queued: 'chờ slot', waiting: 'chờ anh', blocked: 'bị chặn', pending: 'chưa tới', skipped: 'bỏ qua' }[s.status] || s.status)
      + (s.durSec ? ' · ' + dur(s.durSec) : '') + (s.reason ? ' · ' + s.reason : '');
    return '<span class="stg stg-' + esc(s.status) + '" title="' + esc(title) + '">' + esc(s.name) + count + '</span>';
  }

  function deskAgent(a) {
    var r = ROLE[a.role] || ROLE.executor;
    var act_ = a.activity || {};
    var cls = a.status === 'QUEUED' ? 'desk-queued' : a.alive === false ? 'desk-dead' : 'desk-running';
    var screen;
    if (a.status === 'QUEUED') screen = '<div class="screen off">Chờ slot trống (' + esc(/browser|sheet|execute|plan|doc|close/.test(a.key) ? 'Chrome / phiên' : 'phiên') + ')</div>';
    else if (a.alive === false) screen = '<div class="screen badscr">Tiến trình đã chết (mồ côi). Chạy lại task để tiếp tục.</div>';
    else {
      var prev = (act_.recent || []).slice(1, 3).map(function (x) { return '<div class="prev">' + esc(x) + '</div>'; }).join('');
      screen = '<div class="screen" title="' + esc((act_.recent || []).join('\n')) + '"><div class="now">' + esc(act_.now || 'Đang làm việc') + '<i class="caret"></i></div>' + prev + '</div>';
    }
    var quiet = a.status === 'RUNNING' && act_.lastAt ? '<span data-quiet="' + esc(act_.lastAt) + '"></span>' : '';
    return '<div class="desk ' + cls + '">' + person(a.role) +
      '<div class="desk-title">' + esc(r.name) + '</div>' +
      '<div class="desk-job" title="' + esc(a.key) + '">' + esc(a.label) + '</div>' + screen +
      '<div class="desk-foot"><span>' + esc(a.ai) + '</span><span>' + esc(a.slot) + '</span>' +
      '<span data-start="' + esc(a.startedAt || '') + '">' + dur(a.elapsedSec) + '</span>' +
      (act_.toolCalls ? '<span>' + act_.toolCalls + ' thao tác gần đây</span>' : '') + quiet + '</div></div>';
  }

  function deskHuman(t, p) {
    var what = p ? p.what : 'Cần anh xử lý';
    var btn = '';
    var m = p && p.cmd ? /^bot approve (\S+) (\S+)$/.exec(p.cmd) : null;
    if (lastState && lastState.canAct) {
      if (m) btn = '<button class="fbtn ok" data-act=\'' + esc(JSON.stringify({ action: 'approve', id: m[1], what: m[2] })) + '\' data-confirm="Duyệt ' + esc(m[2]) + ' cho #' + esc(m[1]) + ' và chạy tiếp?">Duyệt và chạy tiếp</button>';
      else if (p && /^bot run /.test(p.cmd)) btn = '<button class="fbtn primary" data-act=\'' + esc(JSON.stringify({ action: 'run', ids: [String(t.id)], site: (t.site || 'SG').replace(/\s+/g, '') })) + '\'>Chạy lại</button>';
    }
    return '<div class="desk desk-human">' + person('hugo') +
      '<div class="desk-title">Chờ anh Hugo</div><div class="desk-job">' + esc(what) + '</div>' +
      '<div class="screen warnscr">' + esc(t.message || t.stage) + '</div>' +
      '<div class="desk-cmd">' + (p && p.cmd ? '<code>' + esc(p.cmd) + '</code>' : '') + btn + '</div></div>';
  }

  function roomHtml(t, agents, pending) {
    var P = t.progress || { percent: 0, stages: [], rounds: [] };
    var live = agents.some(function (a) { return a.status === 'RUNNING' && a.alive !== false; });
    var dead = agents.some(function (a) { return a.alive === false; });
    var done = /^(CLOSED|DONE)$/.test(t.stage);
    var kind = done ? 'is-done' : dead || P.halted ? 'is-bad' : live ? 'is-live' : P.waitingHuman ? 'is-wait' : '';
    var canRunNow = lastState && lastState.canAct && !done && !agents.length && /^(INTAKE_READY|FAILED|STOPPED|NEW)$/i.test(String(t.stage || ''));
    var canStop = lastState && lastState.canAct && agents.length;
    var canAbort = lastState && lastState.canAct && !done;
    var head = '<div class="room-head"><span class="room-id">#' + esc(t.id) + '</span>' +
      (t.priority ? '<span class="pri-badge pri-' + String(t.priority).toLowerCase().replace(/[^a-z]+/g, '') + '">' + esc(t.priority) + '</span>' : '') +
      '<span class="pill ' + (done ? 'ok' : 'run') + '">' + esc(t.site || '-') + '</span>' +
      '<span class="pill ' + STAGE_PILL(t.stage) + '">' + esc(t.stage) + '</span>' +
      '<span class="room-phase">' + esc(P.track && P.track !== 'main' ? (P.track[0] === 'g' ? 'Gap case vòng ' : 'Retest vòng ') + P.track.slice(1) + ': ' : '') + esc(P.currentName || '') + '</span>' +
      '<span class="room-spacer"></span>' +
      (agents.length ? '<span class="room-meta">' + agents.filter(function (a) { return a.status === 'RUNNING'; }).length + ' đang làm · ' + agents.filter(function (a) { return a.status === 'QUEUED'; }).length + ' chờ</span>' : '') +
      (P.etaSec != null && P.etaSec >= 60 && live ?'<span class="room-meta">còn khoảng ' + dur(P.etaSec) + '</span>' : '') +
      '<span class="room-meta">' + (t.cost ? t.cost.toFixed(2) + ' USD' : '') + '</span>' +
      '<div class="room-bar" title="' + P.percent + '%"><i style="width:' + P.percent + '%"></i></div><span class="room-pct">' + P.percent + '%</span>' +
      (canRunNow ? '<button class="fbtn primary" data-act=\'' + esc(JSON.stringify({ action: 'run', ids: [String(t.id)], site: (t.site || 'SG').replace(/\s+/g, '') })) + '\'>' + IC.play + 'Chạy</button>' : '') +
      (canStop ? '<button class="fbtn danger" data-act=\'' + esc(JSON.stringify({ action: 'stop', id: String(t.id) })) + '\' data-confirm="Tạm dừng các sub agent đang chạy của #' + esc(t.id) + '?">' + IC.pause + 'Dừng</button>' : '') +
      (canAbort ? '<button class="fbtn danger" data-act=\'' + esc(JSON.stringify({ action: 'abort', id: String(t.id) })) + '\' data-confirm="Đóng ngang task #' + esc(t.id) + ' (dừng mọi sub-agent và đánh dấu CLOSED — file giữ lại để dọn ở mục Dọn dẹp)?">' + IC.x + 'Đóng ngang</button>' : '') +
      '</div>';
    var tracks = '<div class="track"><span class="track-label">Lần đầu</span>' + P.stages.map(stageChip).join('') + '</div>' +
      (P.rounds || []).map(function (r) { return '<div class="track"><span class="track-label">' + (r.kind === 'gap' ? 'Gap ' : 'Retest ') + r.number + '</span>' + r.stages.map(stageChip).join('') + '</div>'; }).join('');
    var desks = agents.map(deskAgent);
    if (pending || (P.waitingHuman && !agents.length) || (P.halted && !agents.length)) desks.push(deskHuman(t, pending));
    var body = desks.length ? '<div class="desks">' + desks.join('') + '</div>' : '';
    var recent = (t.recentDone || []).length ? '<div class="room-foot"><span>Vừa xong:</span>' + t.recentDone.map(function (j) { return '<span class="done-chip" title="' + esc(j.key + ' · ' + j.ai) + '">' + esc(j.label) + ' · ' + dur(j.durSec) + '</span>'; }).join('') + '</div>' : '';
    var note = !desks.length && t.message ? '<div class="room-note">' + esc(t.message) + '</div>' : '';
    return { cls: 'room ' + kind, html: head + tracks + body + recent + note };
  }

  function renderRooms(s) {
    var floor = document.getElementById('floor'); if (!floor) return;
    var showClosed = document.getElementById('showClosed') && document.getElementById('showClosed').checked;
    var agentsBy = {}; (s.agents || []).forEach(function (a) { (agentsBy[a.task] = agentsBy[a.task] || []).push(a); });
    var pendBy = {}; (s.pending || []).forEach(function (p) { pendBy[p.task] = p; });
    var tasks = (s.tasks || []).filter(function (t) { return showClosed || !/^(CLOSED|DONE)$/.test(t.stage) || (agentsBy[t.id] || []).length; });
    // rooms with people working first, then rooms waiting for Hugo, then the rest (ordered by Trello priority inside each group)
    var rank = function (t) { return (agentsBy[t.id] || []).length ? 0 : pendBy[t.id] ? 1 : 2; };
    tasks = tasks.map(function (t, i) { return [t, i]; }).sort(function (a, b) {
      return rank(a[0]) - rank(b[0]) || ((a[0].priorityRank || 7) - (b[0].priorityRank || 7)) || a[1] - b[1];
    }).map(function (x) { return x[0]; });
    var seen = {};
    if (!tasks.length) { floor.innerHTML = '<div class="floor-empty">Chưa có task nào đang mở. Nhập ID ở ô phía trên rồi bấm "Chạy task", hoặc gõ <code>bot run 350 351</code>.</div>'; cache = {}; return; }
    var empty = floor.querySelector('.floor-empty'); if (empty) empty.remove();
    tasks.forEach(function (t, i) {
      var id = 'room-' + String(t.id).replace(/[^\w-]/g, '_');
      seen[id] = 1;
      var r = roomHtml(t, agentsBy[t.id] || [], pendBy[t.id]);
      var el = document.getElementById(id);
      if (!el) { el = document.createElement('div'); el.id = id; floor.appendChild(el); cache[id] = null; }
      if (cache[id] !== r.cls + r.html) { el.className = r.cls; el.innerHTML = r.html; cache[id] = r.cls + r.html; }
      if (floor.children[i] !== el) floor.insertBefore(el, floor.children[i] || null);
    });
    Array.prototype.slice.call(floor.children).forEach(function (el) { if (!seen[el.id]) { delete cache[el.id]; el.remove(); } });
  }

  /* ---------- companion bots ---------- */
  function authCard(s) {
    var R = s.reports || {}, ab = (s.companions || {}).authBot || {};
    var I = R.gatewayIntel, A = R.accountsCheck;
    var canAct = s.canAct;
    var btns = canAct ? ' <span style="margin-left:auto;display:inline-flex;gap:6px;flex-wrap:wrap">' +
      '<button class="fbtn" data-act=\'{"action":"accounts-check"}\'>' + IC.search + 'Check Accounts</button>' +
      '<button class="fbtn" data-act=\'{"action":"gateway-intel"}\'>' + IC.card + 'Gateway Intel</button>' +
      '<a class="fbtn" href="#cleanup">' + IC.trash + 'Trung tâm Dọn dẹp</a>' +
      '<a class="fbtn" href="#smoke">' + IC.smoke + 'Smoke &amp; Hồi quy →</a>' +
      '</span>' : '';
    var h = '<div class="comp"><h3 style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">pacx-auth-bot <span class="pill ' + (ab.daemonOnline ? 'ok' : '') + '">' + (ab.daemonOnline ? 'Worker ONLINE (' + (ab.accountsCount || 0) + ' TK · ' + (ab.rememberedCredentials || 0) + ' MK nhớ)' : 'Worker OFF (' + (ab.rememberedCredentials || 0) + ' MK nhớ)') + '</span>' + btns + '</h3>';
    if (I) {
      h += '<div class="sub" style="margin-top:8px">Thẻ test so với tài liệu chính thức, kiểm lúc ' + hhmm(I.checkedAt) + ': ' + ['stripe', 'xendit'].map(function (g) {
        var x = I.gateways[g]; if (!x) return g + ': chưa kiểm';
        var ok = x.status === 'OK';
        return '<span class="mx mx-' + (ok ? 'PASS' : x.status === 'ERROR' ? 'BLOCKED' : 'FAIL') + '" title="' + esc(x.error || '') + '">' + g + ': ' + esc(x.status) + '</span>' + (x.notInDocs ? ' ' + x.notInDocs + ' thẻ không còn trong tài liệu' : '') + (x.newInDocs ? ' ' + x.newInDocs + ' thẻ mới' : '');
      }).join(' · ') + '</div>';
    } else h += '<div class="sub" style="margin-top:8px">Chưa kiểm thẻ test với tài liệu Stripe/Xendit. Bấm <b>💳 Gateway Intel</b> ở trên.</div>';
    if (A && A.missing.length) h += '<div class="sub">Thiếu trong vault: ' + A.missing.map(function (m) { return '<span class="mx mx-BLOCKED">' + esc(m) + '</span>'; }).join(' ') + '</div>';
    return h + '</div>';
  }

  function trelloCard(s) {
    var R = s.reports || {}, tb = (s.companions || {}).trelloBot || {}, chr = (s.companions || {}).chrome || {};
    var B = R.cardBriefs || [];
    var tbtn = s.canAct ? ' <span style="margin-left:auto;display:inline-flex;gap:6px;flex-wrap:wrap">' +
      (!chr.connected ? '<button class="fbtn" data-act=\'{"action":"open-pacx-chrome"}\' title="Mở cửa sổ Chrome PACX-QA (:9222) cho Google Sheet/Drive/Doc (Trello đã đọc qua API, không cần Chrome)">' + IC.globe + 'Mở Chrome PACX-QA (:9222)</button>' : '') +
      '<button class="fbtn ok" data-act=\'{"action":"retry-blocked"}\' title="Xoá cache preflight VPN cũ và chạy tiếp các task đang bị BLOCKED">' + IC.refresh + 'VPN Đã Bật → Chạy Lại Task BLOCKED</button>' +
      '<a class="fbtn" href="#smoke">' + IC.smoke + 'Smoke &amp; Hồi quy →</a>' +
      '</span>' : '';
    var h = '<div class="comp"><h3 style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">trello-claude-bot <span class="pill ' + (tb.daemonOnline ? 'ok' : '') + '">' + (tb.daemonOnline ? 'Worker ONLINE · API Trello sẵn' : 'Worker OFF') + '</span> <span class="pill ' + (chr.connected ? 'ok' : 'warn') + '" title="Google Sheets/Drive cần Chrome PACX-QA mở ở cổng :9222; đọc thẻ Trello dùng API khi bot chạy">' + (chr.connected ? 'Chrome :9222 OK' : 'Chrome :9222 chưa mở') + '</span>' + tbtn + '</h3>';
    h += '<div class="sub">' + (tb.trackedCards || 0) + ' card đã theo dõi · chờ UAT: ' + (tb.pendingUatCount || 0) + ' · đang gom lỗi: ' + (tb.debounceCount || 0) + '</div>';
    var G1 = R.gate1Shadow || [];
    if (G1.length) {
      var w = G1.filter(function (g) { return g.wouldMove; }).length;
      h += '<div class="sub" style="margin-top:10px">Gate 1 tự kéo card (chạy thử, D-WS-178): ' + G1.length + ' card đang giữ, lẽ ra kéo ' + w + '</div><table><tr><th>Card</th><th>Kết quả</th><th>Lý do giữ</th><th>Lúc</th></tr>' + G1.slice(0, 10).map(function (g) {
        return '<tr><td>' + esc(g.name) + '</td><td>' + (g.wouldMove ? '<span class="mx mx-PASS">lẽ ra kéo</span>' : '<span class="mx mx-BLOCKED">giữ</span>') + '</td><td class="mute">' + esc((g.blockers || []).join('; ') || '-') + '</td><td class="mute">' + hhmm(g.at) + '</td></tr>';
      }).join('') + '</table>';
    } else h += '<div class="sub" style="margin-top:10px">Gate 1 tự kéo card (chạy thử): chưa có card nào bị giữ ở Done Development.</div>';
    if (B.length) h += '<div class="sub" style="margin-top:10px">Brief đọc từ mô tả card</div><table><tr><th>Card</th><th>Cột</th><th>Site</th><th>AC</th><th>Branch</th><th>Auth/Payment</th></tr>' + B.slice(0, 10).map(function (b) {
      return '<tr><td><b>#' + esc(b.taskId) + '</b> ' + esc(b.name) + '</td><td>' + esc(b.list) + '</td><td>' + esc((b.sites || []).join(', ')) + '</td><td>' + b.acCount + '</td><td>' + esc(b.branch || '-') + '</td><td>' + (b.touchesAuthPayment ? 'có' : '-') + '</td></tr>';
    }).join('') + '</table>';
    return h + '</div>';
  }

  var compCache = '';
  function renderCompanions(s) {
    var el = document.getElementById('companions');
    var sum = document.getElementById('companionsSummary');
    if (!el && !sum) return;
    var h = authCard(s) + trelloCard(s);
    if (h !== compCache) {
      if (el) el.innerHTML = h;
      if (sum) sum.innerHTML = h;
      compCache = h;
    }
  }

  window.renderFloor = function (s) {
    lastState = s;
    var runBtn = document.getElementById('runBtn');
    if (runBtn) { runBtn.disabled = !s.canAct; runBtn.title = s.canAct ? '' : 'Dashboard này chỉ xem'; }
    try { renderRooms(s); } catch (e) { msg('Lỗi vẽ tầng văn phòng: ' + e.message, true); }
    try { renderCompanions(s); } catch (e) { msg('Lỗi vẽ bot đồng hành: ' + e.message, true); }
  };

  // local clocks: elapsed time of each desk, and a warning when an agent has written nothing for a while
  setInterval(function () {
    var now = Date.now();
    document.querySelectorAll('[data-start]').forEach(function (el) { var t = Date.parse(el.getAttribute('data-start')); if (t) el.textContent = dur((now - t) / 1000); });
    document.querySelectorAll('[data-quiet]').forEach(function (el) {
      var q = (now - Date.parse(el.getAttribute('data-quiet'))) / 1000;
      el.textContent = q > 240 ? 'im lặng ' + dur(q) : ''; el.style.color = q > 240 ? 'var(--warn)' : '';
    });
  }, 1000);

  document.addEventListener('click', function (e) {
    var qa = e.target.closest ? e.target.closest('[data-answer]') : null;
    if (qa) {
      var inp = document.getElementById(qa.getAttribute('data-input'));
      var text = inp ? String(inp.value || '').trim() : '';
      if (!text) return msg('Nhập câu trả lời trước khi lưu.', true);
      try { var o = JSON.parse(qa.getAttribute('data-answer')); o.text = text; act(o, ''); } catch (_) {}
      return;
    }
    var b = e.target.closest ? e.target.closest('[data-act]') : null;
    if (b) { try { act(JSON.parse(b.getAttribute('data-act')), b.getAttribute('data-confirm') || ''); } catch (_) {} return; }
    if (e.target.id === 'btnToggleAllSites') {
      var chks = document.querySelectorAll('.run-site-chk');
      var allChecked = Array.from(chks).every(function (c) { return c.checked; });
      chks.forEach(function (c) { c.checked = !allChecked; });
      e.target.textContent = allChecked ? 'All' : 'SG';
      return;
    }
    if (e.target.id === 'runBtn' || e.target.id === 'retestBtn') {
      var rawTokens = (document.getElementById('runIds').value || '').split(/[\s;]+/).map(function (x) { return x.trim(); }).filter(Boolean);
      var isRetest = e.target.id === 'retestBtn';
      if (rawTokens.length && /^retest$/i.test(rawTokens[0])) {
        isRetest = true;
        rawTokens.shift();
      }
      var ids = [];
      var cases = '';
      rawTokens.forEach(function (tok) {
        if (isRetest && ids.length === 1 && /^\d+(?:,\d+)+$/.test(tok)) { cases = tok; return; }
        tok.split(',').forEach(function (part) {
          var clean = part.replace(/^#/, '').trim();
          if (clean) ids.push(clean);
        });
      });
      if (!ids.length) return msg('Nhập ít nhất một ID task.', true);
      var checkedSites = Array.from(document.querySelectorAll('.run-site-chk:checked')).map(function (c) { return c.value.toUpperCase(); });
      if (!checkedSites.length) {
        var sgChk = document.querySelector('.run-site-chk[value="SG"]');
        if (sgChk) sgChk.checked = true;
        checkedSites = ['SG'];
      }
      var siteLabel = checkedSites.join(', ');
      if (isRetest) {
        var retestMsg = 'Retest ' + ids.map(function (x) { return '#' + x; }).join(', ') + (cases ? ' (case ' + cases + ')' : '') + ' trên ' + (checkedSites.length > 1 ? checkedSites.length + ' site [' + siteLabel + ']' : 'site ' + siteLabel) + '?';
        act({ action: 'retest', ids: ids, cases: cases || undefined, sites: checkedSites, site: checkedSites.join(',') }, retestMsg);
      } else {
        var promptMsg = 'Chạy ' + ids.map(function (x) { return '#' + x; }).join(', ') + ' trên ' + (checkedSites.length > 1 ? checkedSites.length + ' site [' + siteLabel + ']' : 'site ' + siteLabel) + '?';
        act({ action: 'run', ids: ids, sites: checkedSites, site: checkedSites.join(',') }, promptMsg);
      }
      document.getElementById('runIds').value = '';
    }
  });
  document.addEventListener('change', function (e) { if (e.target.id === 'showClosed' && lastState) renderRooms(lastState); });
})();
