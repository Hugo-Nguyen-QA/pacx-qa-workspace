/*
 * PACX day/night theme (shared, one copy per repo, no network).
 * The sun position for the configured place (default Ho Chi Minh City, lat 10.82, lon 106.63, Asia/Ho_Chi_Minh)
 * comes from the NOAA solar calculator equations. Daytime = light theme, night = dark theme; around dawn and dusk the
 * surfaces are tinted gradually so the switch is soft. Manual override Tự động / Sáng / Tối is kept in localStorage.
 *
 * API: window.PacxDayNight = { solar(date, lat, lon), sunTimes(date, lat, lon, tz), state(), setMode(m), getMode(),
 *      mountControl(el, {info:true}), refresh() }   Event: window 'pacx:daynight' (detail = state()).
 * Location override: window.PACX_UI_LOCATION = { lat, lon, tz, name } before this script runs.
 */
(function () {
  'use strict';
  var KEY = 'pacx.theme.mode';
  var LOC = (function () {
    var d = { lat: 10.82, lon: 106.63, tz: 'Asia/Ho_Chi_Minh', name: 'TP. Hồ Chí Minh' };
    var o = window.PACX_UI_LOCATION || {};
    var lat = Number(o.lat), lon = Number(o.lon);
    return {
      lat: isFinite(lat) && Math.abs(lat) <= 90 ? lat : d.lat,
      lon: isFinite(lon) && Math.abs(lon) <= 180 ? lon : d.lon,
      tz: typeof o.tz === 'string' && o.tz ? o.tz : d.tz,
      name: typeof o.name === 'string' && o.name ? o.name : d.name,
    };
  })();
  var rad = function (x) { return x * Math.PI / 180; };
  var deg = function (x) { return x * 180 / Math.PI; };
  var clamp = (window.PacxShared && window.PacxShared.clamp) || function (x, a, b) { return Math.min(b, Math.max(a, x)); };

  /* NOAA: Julian century + the sun's declination and equation of time for a UTC instant */
  function sunCore(ms) {
    var jd = ms / 86400000 + 2440587.5;
    var jc = (jd - 2451545) / 36525;
    var L0 = (280.46646 + jc * (36000.76983 + jc * 0.0003032)) % 360;
    var M = 357.52911 + jc * (35999.05029 - 0.0001537 * jc);
    var e = 0.016708634 - jc * (0.000042037 + 0.0000001267 * jc);
    var C = Math.sin(rad(M)) * (1.914602 - jc * (0.004817 + 0.000014 * jc)) + Math.sin(rad(2 * M)) * (0.019993 - 0.000101 * jc) + Math.sin(rad(3 * M)) * 0.000289;
    var trueLong = L0 + C;
    var omega = 125.04 - 1934.136 * jc;
    var appLong = trueLong - 0.00569 - 0.00478 * Math.sin(rad(omega));
    var meanObliq = 23 + (26 + (21.448 - jc * (46.815 + jc * (0.00059 - jc * 0.001813))) / 60) / 60;
    var obliq = meanObliq + 0.00256 * Math.cos(rad(omega));
    var decl = deg(Math.asin(Math.sin(rad(obliq)) * Math.sin(rad(appLong))));
    var y = Math.pow(Math.tan(rad(obliq / 2)), 2);
    var eqTime = 4 * deg(y * Math.sin(2 * rad(L0)) - 2 * e * Math.sin(rad(M)) + 4 * e * y * Math.sin(rad(M)) * Math.cos(2 * rad(L0))
      - 0.5 * y * y * Math.sin(4 * rad(L0)) - 1.25 * e * e * Math.sin(2 * rad(M)));
    return { decl: decl, eqTime: eqTime };
  }

  /** Sun altitude (degrees above the horizon, with simple refraction) and azimuth (degrees clockwise from north). */
  function solar(date, lat, lon) {
    var ms = +date;
    var c = sunCore(ms);
    var d = new Date(ms);
    var minutesUtc = d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60;
    var tst = ((minutesUtc + c.eqTime + 4 * lon) % 1440 + 1440) % 1440;
    var ha = tst / 4 < 0 ? tst / 4 + 180 : tst / 4 - 180;
    var cosZen = Math.sin(rad(lat)) * Math.sin(rad(c.decl)) + Math.cos(rad(lat)) * Math.cos(rad(c.decl)) * Math.cos(rad(ha));
    var zen = deg(Math.acos(clamp(cosZen, -1, 1)));
    var alt = 90 - zen;
    var refr = 0;
    if (alt > -0.575 && alt <= 85) {
      var te = Math.tan(rad(alt));
      refr = alt > 5 ? 58.1 / te - 0.07 / Math.pow(te, 3) + 0.000086 / Math.pow(te, 5) : 1735 + alt * (-518.2 + alt * (103.4 + alt * (-12.79 + alt * 0.711)));
      refr /= 3600;
    } else if (alt <= -0.575) refr = -20.772 / Math.tan(rad(alt)) / 3600;
    var den = Math.cos(rad(lat)) * Math.sin(rad(zen));
    var az;
    if (Math.abs(den) < 1e-9) az = lat > 0 ? 180 : 0;
    else {
      var a = deg(Math.acos(clamp((Math.sin(rad(lat)) * Math.cos(rad(zen)) - Math.sin(rad(c.decl))) / den, -1, 1)));
      az = ha > 0 ? (a + 180) % 360 : (540 - a) % 360;
    }
    return { altitude: alt + refr, azimuth: az };
  }

  function localDateParts(date, tz) {
    try {
      var s = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
      var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
      if (m) return [+m[1], +m[2] - 1, +m[3]];
    } catch (_) { /* unknown tz: use the browser's date */ }
    return [date.getFullYear(), date.getMonth(), date.getDate()];
  }

  /** Sunrise, solar noon and sunset (Date objects) for the local calendar day of `date` in `tz`. */
  function sunTimes(date, lat, lon, tz) {
    var p = localDateParts(date, tz || LOC.tz);
    var midnightUtc = Date.UTC(p[0], p[1], p[2]);
    var noonGuess = midnightUtc + (720 - 4 * lon) * 60000;
    var c = sunCore(noonGuess);
    var noonMin = 720 - 4 * lon - c.eqTime;
    var cosHa = Math.cos(rad(90.833)) / (Math.cos(rad(lat)) * Math.cos(rad(c.decl))) - Math.tan(rad(lat)) * Math.tan(rad(c.decl));
    var out = { solarNoon: new Date(midnightUtc + noonMin * 60000), sunrise: null, sunset: null };
    if (cosHa >= -1 && cosHa <= 1) {
      var haMin = deg(Math.acos(cosHa)) * 4;
      out.sunrise = new Date(midnightUtc + (noonMin - haMin) * 60000);
      out.sunset = new Date(midnightUtc + (noonMin + haMin) * 60000);
    }
    return out;
  }

  /* palette used for the soft tint around dawn/dusk (must match tokens.css) */
  var LIGHT = { '--px-bg': '#f3f5f8', '--px-surface': '#ffffff', '--px-surface-2': '#f7f9fb', '--px-surface-3': '#edf1f5', '--px-line': '#e1e6ed' };
  var DARK = { '--px-bg': '#0c1017', '--px-surface': '#131923', '--px-surface-2': '#182030', '--px-surface-3': '#1e2738', '--px-line': '#263043' };
  var MAX_TINT = 0.16;
  function hex(h) { h = h.replace('#', ''); return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]; }
  function mix(a, b, t) { var x = hex(a), y = hex(b); return 'rgb(' + x.map(function (v, i) { return Math.round(v + (y[i] - v) * t); }).join(',') + ')'; }

  var memoryMode = null; // used when localStorage is blocked
  function getMode() {
    if (memoryMode) return memoryMode;
    try { var m = window.localStorage.getItem(KEY); return m === 'light' || m === 'dark' ? m : 'auto'; } catch (_) { return 'auto'; }
  }
  var current = null;

  function compute(now) {
    var sun = solar(now, LOC.lat, LOC.lon);
    var times = sunTimes(now, LOC.lat, LOC.lon, LOC.tz);
    var f = clamp((sun.altitude + 6) / 12, 0, 1);
    f = f * f * (3 - 2 * f); // smoothstep: civil twilight (-6 deg) = night, +6 deg = full day
    var mode = getMode();
    var theme = mode === 'light' ? 'light' : mode === 'dark' ? 'dark' : f >= 0.5 ? 'light' : 'dark';
    return { mode: mode, theme: theme, daylight: f, sun: sun, times: times, location: LOC, at: now.toISOString() };
  }

  function apply() {
    var st = compute(new Date());
    var root = document.documentElement;
    root.setAttribute('data-theme', st.theme);
    root.setAttribute('data-theme-mode', st.mode);
    root.style.setProperty('--px-daylight', st.daylight.toFixed(3));
    var tint = 0;
    if (st.mode === 'auto' && st.daylight > 0 && st.daylight < 1) tint = st.theme === 'light' ? (1 - st.daylight) / 0.5 * MAX_TINT : st.daylight / 0.5 * MAX_TINT;
    Object.keys(LIGHT).forEach(function (k) {
      if (tint > 0.002) root.style.setProperty(k, st.theme === 'light' ? mix(LIGHT[k], DARK[k], tint) : mix(DARK[k], LIGHT[k], tint));
      else root.style.removeProperty(k);
    });
    var changed = !current || current.theme !== st.theme || current.mode !== st.mode || Math.abs(current.daylight - st.daylight) > 0.001;
    current = st;
    syncControls();
    if (changed) { try { window.dispatchEvent(new CustomEvent('pacx:daynight', { detail: st })); } catch (_) { /* old browser */ } }
    return st;
  }

  function setMode(m) {
    m = m === 'light' || m === 'dark' ? m : 'auto';
    memoryMode = null;
    try { if (m === 'auto') window.localStorage.removeItem(KEY); else window.localStorage.setItem(KEY, m); } catch (_) { memoryMode = m; }
    return apply();
  }

  var fmt = function (d) {
    if (!d) return '--:--';
    try { return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: LOC.tz }); } catch (_) { return d.toTimeString().slice(0, 5); }
  };
  var ICON = {
    auto: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 3v18" /><path d="M12 7a5 5 0 0 1 0 10" fill="currentColor"/></svg>',
    light: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    dark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>',
  };
  var controls = [];
  function syncControls() {
    if (!current) return;
    controls.forEach(function (c) {
      c.el.querySelectorAll('button[data-mode]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-mode') === current.mode)); });
      var info = c.el.querySelector('.px-theme__info');
      if (info) {
        info.textContent = 'Mọc ' + fmt(current.times.sunrise) + ' · Lặn ' + fmt(current.times.sunset);
        info.title = LOC.name + ' (' + LOC.lat + ', ' + LOC.lon + ') · độ cao mặt trời ' + current.sun.altitude.toFixed(1) + '°';
      }
    });
  }
  function mountControl(el, opts) {
    if (!el) return;
    opts = opts || {};
    el.classList.add('px-theme');
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', 'Giao diện sáng / tối');
    el.innerHTML = [['auto', 'Tự động', 'Theo giờ mặt trời mọc/lặn thật tại ' + LOC.name], ['light', 'Sáng', 'Luôn sáng'], ['dark', 'Tối', 'Luôn tối']].map(function (m) {
      return '<button type="button" data-mode="' + m[0] + '" title="' + m[2] + '" aria-pressed="false">' + ICON[m[0]] + '<span>' + m[1] + '</span></button>';
    }).join('') + (opts.info === false ? '' : '<span class="px-theme__info"></span>');
    el.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('button[data-mode]') : null;
      if (b) setMode(b.getAttribute('data-mode'));
    });
    controls.push({ el: el });
    syncControls();
  }

  window.PacxDayNight = { solar: solar, sunTimes: sunTimes, state: function () { return current || apply(); }, setMode: setMode, getMode: getMode, mountControl: mountControl, refresh: apply, location: LOC };
  apply();
  setInterval(apply, 60000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) apply(); });
  window.addEventListener('storage', function (e) { if (e.key === KEY) apply(); });
})();
