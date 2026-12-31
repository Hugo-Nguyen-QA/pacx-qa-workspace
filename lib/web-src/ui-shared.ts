/*
 * Single source of truth for shared dashboard UI/UX helpers (`window.PacxShared`).
 * Loaded before office.js, app.js and config.js so every section uses identical
 * escaping, formatting, API headers, status pills and reusable chip selectors.
 */
(function () {
  'use strict';
  var HTML_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  var DEFAULT_TZ = 'Asia/Ho_Chi_Minh';
  var DAY_LABELS: [number, string][] = [[1, 'T2'], [2, 'T3'], [3, 'T4'], [4, 'T5'], [5, 'T6'], [6, 'T7'], [0, 'CN']];

  function esc(s: any): string {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return HTML_MAP[c]; });
  }

  function clamp(x: number, a: number, b: number): number {
    return Math.min(b, Math.max(a, x));
  }

  function getTz(): string {
    return (window.PacxDayNight && window.PacxDayNight.location && window.PacxDayNight.location.tz) || DEFAULT_TZ;
  }

  function fmtDateTime(iso: any, opt?: Intl.DateTimeFormatOptions): string {
    if (!iso) return '-';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    try {
      return d.toLocaleString('vi-VN', Object.assign({
        timeZone: getTz(),
        hour: '2-digit',
        minute: '2-digit',
        day: '2-digit',
        month: '2-digit',
      }, opt || {}));
    } catch (_) {
      return d.toLocaleString('vi-VN');
    }
  }

  function dur(seconds: any): string {
    if (seconds == null || isNaN(seconds)) return '-';
    var s = Math.max(0, Math.round(Number(seconds)));
    if (s < 60) return s + ' giây';
    if (s < 3600) return Math.floor(s / 60) + ' phút ' + (s % 60) + ' giây';
    return Math.floor(s / 3600) + ' giờ ' + Math.floor((s % 3600) / 60) + ' phút';
  }

  function api(path: string, body?: any): Promise<any> {
    var opt: RequestInit = body === undefined
      ? { headers: { accept: 'application/json' } }
      : {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-pacx-dash': '1' },
          body: JSON.stringify(body),
        };
    return fetch(path, opt).then(function (r) {
      return r.json()
        .catch(function () { return { ok: false, error: 'HTTP ' + r.status }; })
        .then(function (j) { j.status = r.status; return j; });
    });
  }

  function pill(cls: string, text: string): string {
    return '<span class="cfgx-st ' + esc(cls) + '"><i></i>' + esc(text) + '</span>';
  }

  function dayPills(attrName: string, scope: string, arr: any): string {
    var list = Array.isArray(arr) ? arr : [];
    return '<div class="cfgx-daypills">' + DAY_LABELS.map(function (d) {
      return '<label class="cfgx-daypill"><input type="checkbox" ' + attrName + '="' + esc(scope) + '" value="' + d[0] + '"' + (list.indexOf(d[0]) >= 0 ? ' checked' : '') + '>' + d[1] + '</label>';
    }).join('') + '</div>';
  }

  function emptyState(message: string): string {
    return '<p class="small muted" style="margin:0">' + esc(message) + '</p>';
  }

  function copyText(text: string): Promise<boolean> {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(String(text || '')).then(function () { return true; }, function () { return false; });
    }
    return Promise.resolve(false);
  }

  function loadStoredTab(storageKey: string, allowed: string[], fallback: string): string {
    try {
      var v = sessionStorage.getItem(storageKey);
      return (v && allowed.indexOf(v) >= 0) ? v : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function saveStoredTab(storageKey: string, tabId: string): void {
    try { sessionStorage.setItem(storageKey, tabId); } catch (_) {}
  }

  function subTabs(items: Array<{ id: string; label: string; ico?: string; dirty?: boolean; badge?: number }>, activeId: string, opts: { attr?: string; ariaLabel?: string; style?: string } = {}): string {
    var attr = opts.attr || 'data-subtab';
    var style = opts.style ? ' style="' + esc(opts.style) + '"' : '';
    return '<nav class="cfgx-tabs" role="tablist" aria-label="' + esc(opts.ariaLabel || 'Nhóm') + '"' + style + '>' +
      items.map(function (it) {
        var active = activeId === it.id;
        return '<button type="button" role="tab" aria-selected="' + active + '" class="cfgx-tab' + (active ? ' is-active' : '') + '" ' + attr + '="' + esc(it.id) + '">' +
          (it.ico ? '<span class="cfgx-tab-ico" aria-hidden="true">' + it.ico + '</span>' : '') +
          '<span>' + esc(it.label) + '</span>' +
          (it.dirty ? '<span class="cfgx-tab-dot" title="Có thay đổi chưa lưu"></span>' : '') +
          (typeof it.badge === 'number' && it.badge > 0 ? '<span class="cfgx-tab-badge">' + it.badge + '</span>' : '') +
          '</button>';
      }).join('') +
      '</nav>';
  }

  function bindSubTabs(rootEl: Element | null, opts: { attr?: string; paneAttr?: string; storageKey?: string; onChange?: (id: string) => void } = {}): void {
    if (!rootEl || (rootEl as any).__pacxSubTabBound) return;
    (rootEl as any).__pacxSubTabBound = true;
    var attr = opts.attr || 'data-subtab';
    var paneAttr = opts.paneAttr || 'data-pane';
    rootEl.addEventListener('click', function (ev) {
      var target = ev.target as any;
      var btn = target && target.closest && target.closest('[' + attr + ']');
      if (!btn || !rootEl.contains(btn)) return;
      var id = btn.getAttribute(attr);
      if (!id) return;
      if (opts.storageKey) saveStoredTab(opts.storageKey, id);
      rootEl.querySelectorAll('[' + attr + ']').forEach(function (b) {
        var on = b.getAttribute(attr) === id;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', String(on));
      });
      rootEl.querySelectorAll('[' + paneAttr + ']').forEach(function (p) {
        p.classList.toggle('is-active', p.getAttribute(paneAttr) === id);
      });
      if (opts.onChange) opts.onChange(id);
    });
  }

  function fold(title: string, bodyHtml: string, opts: { summary?: string; open?: boolean; cls?: string } = {}): string {
    var cls = 'px-fold' + (opts.cls ? ' ' + opts.cls : '');
    return '<details class="' + esc(cls) + '"' + (opts.open ? ' open' : '') + '>' +
      '<summary class="px-fold-sum">' +
        '<span class="px-fold-chev" aria-hidden="true">▸</span>' +
        '<b class="px-fold-t">' + esc(title) + '</b>' +
        (opts.summary ? '<span class="px-fold-meta">' + esc(opts.summary) + '</span>' : '') +
      '</summary>' +
      '<div class="px-fold-body">' + bodyHtml + '</div>' +
      '</details>';
  }

  /** Unified QA-friendly status vocabulary across the entire dashboard. */
  function qaStatus(raw: any): { tone: string; label: string } {
    var s = String(raw || '').toUpperCase();
    if (/^(PASS|OK|DONE|CLOSED|ONLINE|COMPLETED)$/.test(s)) return { tone: 'is-pass', label: 'Đạt' };
    if (/^(FAIL|FAILED|ERROR|OFFLINE|DISCONNECTED|BLOCK)$/.test(s)) return { tone: 'is-fail', label: 'Chặn' };
    if (/^(BLOCKED|ENV)$/.test(s)) return { tone: 'is-blocked', label: 'Bị chặn bởi môi trường' };
    if (/^(WAITING|NEED|REVIEW|GATE|PENDING|WARN)$/.test(s)) return { tone: 'is-waiting', label: 'Cần bạn' };
    if (/^(RUNNING|QUEUED|WORKING|PROCESSING)$/.test(s)) return { tone: 'is-running', label: 'Đang chạy' };
    return { tone: 'is-skipped', label: 'Chưa có dữ liệu' };
  }

  /** Relative freshness pill; highlights stale (> 6h) in amber so QA never trusts old data. */
  function freshness(iso: any, staleHours = 6): string {
    if (!iso) return '<span class="px-fresh is-empty">Chưa có dữ liệu</span>';
    var ms = Date.parse(String(iso));
    if (!ms) return '';
    var diffSec = Math.max(0, Math.round((Date.now() - ms) / 1000));
    var stale = diffSec > staleHours * 3600;
    var text = diffSec < 60
      ? diffSec + ' giây trước'
      : diffSec < 3600
        ? Math.floor(diffSec / 60) + ' phút trước'
        : diffSec < 86400
          ? Math.floor(diffSec / 3600) + ' giờ trước'
          : Math.floor(diffSec / 86400) + ' ngày trước';
    return '<span class="px-fresh' + (stale ? ' is-stale' : '') + '" title="' + esc(fmtDateTime(iso)) + '">' +
      (stale ? 'Dữ liệu cũ · ' : 'Cập nhật ') + esc(text) + '</span>';
  }

  /** Renders one actionable Attention row: severity badge, conclusion title, impact/cause, and one CTA. */
  function issueRow(item: any): string {
    var sev = item.severity === 'block' ? ['is-fail', 'Chặn'] : item.severity === 'need' ? ['is-waiting', 'Cần bạn'] : ['is-skipped', 'Theo dõi'];
    var meta = [item.impact, item.cause].filter(Boolean).join(' · ');
    var btn = item.action && item.action.href
      ? '<a class="btn sm ' + (item.severity === 'block' ? 'danger' : item.severity === 'need' ? 'primary' : 'ghost') + '" href="' + esc(item.action.href) + '">' + esc(item.action.label || 'Xem') + '</a>'
      : '';
    return '<div class="att-row ' + sev[0] + '">' +
      '<span class="px-status ' + sev[0] + '">' + sev[1] + '</span>' +
      '<div class="att-main"><b>' + esc(item.title) + '</b>' + (meta ? '<small>' + esc(meta) + '</small>' : '') + '</div>' +
      btn +
      '</div>';
  }

  /** Compact pipeline stepper for Task cards. */
  function stepper(steps: string[], currentIdx: number): string {
    var list = Array.isArray(steps) && steps.length ? steps : ['Plan', 'Phân tích', 'Test case', 'Sheet', 'Chạy test', 'Review', 'Xong'];
    return '<div class="px-stepper" aria-label="Tiến độ pipeline">' + list.map(function (name, idx) {
      var cls = idx < currentIdx ? 'is-done' : idx === currentIdx ? 'is-cur' : '';
      return '<span class="px-step ' + cls + '"><i></i>' + esc(name) + '</span>';
    }).join('') + '</div>';
  }

  window.PacxShared = {
    esc: esc,
    clamp: clamp,
    getTz: getTz,
    fmtDateTime: fmtDateTime,
    dur: dur,
    api: api,
    pill: pill,
    dayPills: dayPills,
    DAY_LABELS: DAY_LABELS,
    emptyState: emptyState,
    copyText: copyText,
    loadStoredTab: loadStoredTab,
    saveStoredTab: saveStoredTab,
    subTabs: subTabs,
    bindSubTabs: bindSubTabs,
    fold: fold,
    qaStatus: qaStatus,
    freshness: freshness,
    issueRow: issueRow,
    stepper: stepper,
  };
})();
