/**
 * Live dashboard: http://127.0.0.1:<port> (local only). The page polls /api/state every few seconds.
 * Shows which sub agent works on which task and step, which processes are alive, shared slots, what waits for Hugo,
 * every task with progress and cost, and the latest log lines. Read-only: it never changes bot state.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

/** Human label (Vietnamese) for a job key. */
export function jobLabel(key) {
  const k = key.replace(/^(r|g)(\d+)-/, '');
  const round = /^r(\d+)-/.exec(key)?.[1], gap = /^g(\d+)-/.exec(key)?.[1];
  const pre = round ? `Retest vòng ${round}: ` : gap ? `Gap case vòng ${gap}: ` : '';
  const map = [
    [/^scan-/, 'Quét task dở và case Ready for Retest'],
    [/^plan$/, 'Gate 1 + đọc card Trello + chia module'],
    [/^analyze-merge$/, 'Gộp phân tích các module'],
    [/^analyze-(.+)$/, (m) => `Phân tích module "${m[1]}"`],
    [/^cases-merge-fix$/, 'Sửa bộ case theo Reviewer'],
    [/^cases-merge$/, 'Gộp, sắp xếp, chia lane bộ case'],
    [/^cases-(.+)$/, (m) => `Viết case nhóm "${m[1]}"`],
    [/^review-cases(-2)?$/, (m) => `Reviewer độc lập soát bộ case${m[1] ? ' (lần 2)' : ''}`],
    [/^sheet-gap$/, 'Ghi gap case lên Sheet'],
    [/^sheet$/, 'Ghi bộ case lên Google Sheet'],
    [/^signin$/, 'auth-bot đăng nhập profile Playwright'],
    [/^execute-sf$/, 'Chạy case Storefront (lane Playwright)'],
    [/^execute-publish$/, 'Đưa kết quả Storefront lên Sheet/Drive'],
    [/^execute$/, 'Chạy test trên staging (Chrome)'],
    [/^retest-plan$/, 'Lập kế hoạch retest từ fix diff'],
    [/^retest-execute$/, 'Chạy retest trên staging'],
    [/^gap-execute$/, 'Chạy gap case đã duyệt'],
    [/^review-results$/, 'Reviewer độc lập soát kết quả + evidence'],
    [/^auth-smoke$/, 'Smoke login/đăng ký/thanh toán (auth-bot)'],
    [/^bug-(\d+)$/, (m) => `Soạn bug cho case ${m[1]}`],
    [/^audit$/, 'Audit + đề xuất Release Gate'],
    [/^state$/, 'Cập nhật task-index/activity log (giữ LOCK)'],
    [/^doc-/, 'Cập nhật Google Doc (playbook 07)'],
    [/^close-state-/, 'Đặt trạng thái CLOSED trong task-index'],
    [/^close-/, 'Close-out: kiểm Proof + manifest'],
  ];
  for (const [re, lab] of map) { const m = re.exec(k); if (m) return pre + (typeof lab === 'function' ? lab(m) : lab); }
  return pre + k;
}

const HUGO = {
  WAITING_GATE2: (id) => [`Duyệt bộ case tab #${id}`, `bot approve ${id} gate2`],
  WAITING_GATE2_GAP: (id) => [`Duyệt gap case mới của #${id}`, `bot approve ${id} gap`],
  REVIEW_FAILED: (id) => [`Reviewer FAIL 2 lần ở #${id}: sửa hoặc chấp nhận`, `bot approve ${id} review`],
  WAITING_FOR_FIX: (id) => [`Gửi bug draft của #${id} cho dev (outputs/bugs/${id})`, ''],
  WAITING_GATE5: (id) => [`Quyết định release #${id} (report.md)`, ''],
  NEED_LOGIN: (id) => [`#${id} cần đăng nhập/extension`, `bot run ${id}`],
  NEED_HUMAN: (id) => [`#${id} cần anh quyết định`, ''],
  BLOCKED: (id) => [`#${id} bị chặn (xem lý do)`, `bot run ${id}`],
  ERROR: (id) => [`#${id} lỗi engine (xem log)`, `bot run ${id}`],
};

export function buildState({ HERE, cfg, listTasks, readPacxLock, pidAlive, profileName }) {
  const now = Date.now();
  const tasks = listTasks();
  const running = [];
  for (const t of tasks) {
    for (const [key, j] of Object.entries(t.jobs || {})) {
      if (j.status !== 'RUNNING' && j.status !== 'QUEUED') continue;
      const alive = j.pid ? pidAlive(j.pid) : j.botPid ? pidAlive(j.botPid) : null;
      const since = j.startedAt || j.queuedAt;
      running.push({ task: t.id, key, label: jobLabel(key), status: j.status, ai: j.ai || '-', slot: j.slot || '-', pid: j.pid || null, botPid: j.botPid || null,
        startedAt: since, elapsedSec: since ? Math.round((now - Date.parse(since)) / 1000) : null, alive });
    }
  }
  const slotsDir = path.join(HERE, 'state', 'slots');
  const slots = [];
  const add = (name, n) => { for (let i = 0; i < n; i++) slots.push({ name: `${name}-${i}`, busy: fs.existsSync(path.join(slotsDir, `${name}-${i}.lock`)) }); };
  add('session', cfg.maxParallelSessions); add('browser', cfg.browserSlots); add('playwright', cfg.playwrightLane?.slots || 1); add('writer', 1);
  for (const s of slots) s.by = running.filter((r) => r.slot.split(',').includes(s.name)).map((r) => `#${r.task} ${r.label}`).join('; ');
  const sessions = fs.readdirSync(path.join(HERE, 'state')).filter((f) => /^task-.+\.lock$/.test(f)).map((f) => {
    let o = {}; try { o = JSON.parse(fs.readFileSync(path.join(HERE, 'state', f), 'utf8')); } catch {}
    return { task: f.slice(5, -5), pid: o.pid, alive: o.pid ? pidAlive(o.pid) : false, since: o.at ? new Date(o.at).toISOString() : null };
  });
  let watch = null;
  try { const w = JSON.parse(fs.readFileSync(path.join(HERE, 'state', 'watch.lock'), 'utf8')); watch = { pid: w.pid, alive: pidAlive(w.pid), lastTick: new Date(w.at).toISOString() }; } catch {}
  const pending = tasks.filter((t) => HUGO[t.stage]).map((t) => { const [what, cmd] = HUGO[t.stage](t.id); return { task: t.id, stage: t.stage, what, cmd, message: t.message || '' }; });
  const taskRows = tasks.map((t) => {
    const js = Object.entries(t.jobs || {}).map(([key, j]) => ({ key, label: jobLabel(key), status: j.status, ai: j.ai || '-', startedAt: j.startedAt, endedAt: j.endedAt,
      durSec: j.startedAt ? Math.round(((j.endedAt ? Date.parse(j.endedAt) : now) - Date.parse(j.startedAt)) / 1000) : null }));
    const last = js.map((j) => j.endedAt || j.startedAt).filter(Boolean).sort().at(-1) || t.startedAt;
    return { id: t.id, site: t.site, profile: t.profile, round: t.retestRound || 1, stage: t.stage, message: String(t.message || '').split(/\r?\n/)[0],
      done: js.filter((j) => j.status === 'DONE').length, total: js.length, running: js.filter((j) => j.status === 'RUNNING').length,
      cost: t.cost?.usd || 0, costByKind: t.cost?.byKind || {}, updatedAt: last, jobs: js };
  }).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  let logTail = [];
  try { logTail = fs.readFileSync(path.join(HERE, 'logs', 'bot.log'), 'utf8').trim().split(/\r?\n/).slice(-40).reverse(); } catch {}
  return { generatedAt: new Date(now).toISOString(), profile: profileName, lock: readPacxLock().line, watch, running, slots, sessions, pending,
    tasks: taskRows, totalCost: +taskRows.reduce((s, t) => s + t.cost, 0).toFixed(2), logTail };
}

const PAGE = (refresh) => `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>PACX QA Bot</title><style>
:root{--bg:#f6f7f9;--card:#fff;--ink:#16181d;--mute:#5d6470;--line:#e2e5ea;--ok:#127a3e;--okbg:#e3f5ea;--run:#1d4ed8;--runbg:#e3ebff;--warn:#9a5b00;--warnbg:#fff1d6;--bad:#b42318;--badbg:#fde7e5}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#171a21;--ink:#e8eaee;--mute:#9aa1ad;--line:#2a2f3a;--ok:#5fd38d;--okbg:#12301f;--run:#8fb0ff;--runbg:#16234a;--warn:#f3b95f;--warnbg:#3a2a0e;--bad:#ff8a80;--badbg:#3b1512}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 "Segoe UI",system-ui,sans-serif}
header{display:flex;flex-wrap:wrap;gap:8px 20px;align-items:baseline;padding:16px 20px;border-bottom:1px solid var(--line);background:var(--card)}
h1{font-size:18px;margin:0}h2{font-size:15px;margin:0 0 10px}.mute{color:var(--mute)}main{padding:16px 20px;display:grid;gap:16px;max-width:1400px;margin:0 auto}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px}.kpi,.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px}
.kpi b{display:block;font-size:24px}.card{overflow-x:auto}table{width:100%;border-collapse:collapse}th,td{padding:7px 9px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{font-size:12px;color:var(--mute);font-weight:600}.pill{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600;white-space:nowrap}
.ok{background:var(--okbg);color:var(--ok)}.run{background:var(--runbg);color:var(--run)}.warn{background:var(--warnbg);color:var(--warn)}.bad{background:var(--badbg);color:var(--bad)}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;vertical-align:middle}.slots{display:flex;flex-wrap:wrap;gap:8px}
.slot{border:1px solid var(--line);border-radius:8px;padding:6px 10px;min-width:150px}.bar{height:6px;background:var(--line);border-radius:3px;overflow:hidden;min-width:90px}.bar i{display:block;height:100%;background:var(--run)}
code{font-family:Consolas,monospace;font-size:12px;background:var(--bg);padding:1px 5px;border-radius:4px}details summary{cursor:pointer}pre{margin:0;font:12px/1.5 Consolas,monospace;white-space:pre-wrap;max-height:320px;overflow:auto}
.empty{color:var(--mute);padding:6px 0}@media (max-width:640px){main,header{padding:12px 16px}}
</style></head><body>
<header><h1>PACX QA Bot</h1><span class="mute" id="meta">đang tải...</span></header>
<main>
<div class="kpis" id="kpis"></div>
<section class="card"><h2>Sub agent đang làm việc</h2><div id="running"></div></section>
<section class="card"><h2>Slot dùng chung</h2><div class="slots" id="slots"></div><div id="sessions" style="margin-top:10px"></div></section>
<section class="card"><h2>Chờ anh xử lý</h2><div id="pending"></div></section>
<section class="card"><h2>Tất cả task</h2><div id="tasks"></div></section>
<section class="card"><h2>Log gần nhất</h2><pre id="log"></pre></section>
</main>
<script>
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const dur=s=>s==null?'-':s<60?s+' giây':s<3600?Math.floor(s/60)+' phút '+(s%60)+'s':Math.floor(s/3600)+' giờ '+Math.floor(s%3600/60)+' phút';
const t=iso=>iso?new Date(iso).toLocaleString('vi-VN'):'-';
const cls=st=>/^DONE/.test(st)?'ok':st==='RUNNING'?'run':/WAITING|NEED|REVIEW/.test(st)?'warn':/BLOCKED|FAIL|ERROR|STOP/.test(st)?'bad':'';
async function tick(){
 let s; try{s=await (await fetch('/api/state',{cache:'no-store'})).json()}catch(e){document.getElementById('meta').textContent='mất kết nối tới bot dashboard';return}
 document.getElementById('meta').innerHTML='cập nhật '+t(s.generatedAt)+' &middot; profile AI <b>'+esc(s.profile)+'</b> &middot; PACX LOCK: <code>'+esc(s.lock)+'</code> &middot; watch: '+(s.watch?(s.watch.alive?'<span class="pill ok">đang chạy</span>':'<span class="pill bad">đã dừng</span>')+' lượt cuối '+t(s.watch.lastTick):'<span class="mute">không chạy</span>');
 const active=s.tasks.filter(x=>x.running>0).length;
 document.getElementById('kpis').innerHTML=[['Sub agent đang chạy',s.running.filter(r=>r.status==='RUNNING').length],['Đang chờ slot',s.running.filter(r=>r.status==='QUEUED').length],['Task đang hoạt động',active],['Chờ anh xử lý',s.pending.length],['Tổng task',s.tasks.length],['Chi phí Claude (USD)',s.totalCost.toFixed(2)]].map(([a,b])=>'<div class="kpi"><span class="mute">'+a+'</span><b>'+b+'</b></div>').join('');
 document.getElementById('running').innerHTML=s.running.length?'<table><tr><th>Task</th><th>Việc đang làm</th><th>Job</th><th>AI / model</th><th>Slot</th><th>PID</th><th>Đã chạy</th><th>Tiến trình</th></tr>'+s.running.sort((a,b)=>String(a.task).localeCompare(String(b.task))).map(r=>'<tr><td><b>#'+esc(r.task)+'</b></td><td>'+esc(r.label)+'</td><td><code>'+esc(r.key)+'</code></td><td>'+esc(r.ai)+'</td><td>'+esc(r.slot)+'</td><td>'+(r.pid||'-')+'</td><td>'+dur(r.elapsedSec)+'</td><td>'+(r.status==='QUEUED'?'<span class="pill warn">chờ slot</span>':r.alive===false?'<span class="pill bad">đã chết (mồ côi)</span>':'<span class="pill run"><span class="dot" style="background:currentColor"></span>đang chạy</span>')+'</td></tr>').join('')+'</table>':'<div class="empty">Không có sub agent nào đang chạy.</div>';
 document.getElementById('slots').innerHTML=s.slots.map(x=>'<div class="slot"><span class="pill '+(x.busy?'run':'ok')+'">'+esc(x.name)+'</span> '+(x.busy?'<div class="mute" style="margin-top:4px">'+esc(x.by||'đang giữ')+'</div>':'<span class="mute">rảnh</span>')+'</div>').join('');
 document.getElementById('sessions').innerHTML=s.sessions.length?'<span class="mute">Phiên bot đang giữ task: </span>'+s.sessions.map(x=>'<span class="pill '+(x.alive?'run':'bad')+'">#'+esc(x.task)+' pid '+x.pid+(x.alive?'':' (đã dừng)')+'</span>').join(' '):'<span class="mute">Không có phiên bot nào đang giữ task.</span>';
 document.getElementById('pending').innerHTML=s.pending.length?'<table><tr><th>Task</th><th>Trạng thái</th><th>Việc cần làm</th><th>Lệnh</th><th>Chi tiết</th></tr>'+s.pending.map(p=>'<tr><td><b>#'+esc(p.task)+'</b></td><td><span class="pill '+cls(p.stage)+'">'+esc(p.stage)+'</span></td><td>'+esc(p.what)+'</td><td>'+(p.cmd?'<code>'+esc(p.cmd)+'</code>':'-')+'</td><td class="mute">'+esc(p.message)+'</td></tr>').join('')+'</table>':'<div class="empty">Không có việc nào chờ anh.</div>';
 document.getElementById('tasks').innerHTML=s.tasks.length?'<table><tr><th>Task</th><th>Site</th><th>Trạng thái</th><th>Tiến độ job</th><th>Vòng</th><th>AI</th><th>Chi phí</th><th>Cập nhật</th><th>Ghi chú</th></tr>'+s.tasks.map(x=>'<tr><td><details><summary><b>#'+esc(x.id)+'</b></summary><table>'+x.jobs.map(j=>'<tr><td><code>'+esc(j.key)+'</code></td><td>'+esc(j.label)+'</td><td><span class="pill '+cls(j.status)+'">'+esc(j.status)+'</span></td><td>'+esc(j.ai)+'</td><td>'+dur(j.durSec)+'</td></tr>').join('')+'</table></details></td><td>'+esc(x.site)+'</td><td><span class="pill '+cls(x.stage)+'">'+esc(x.stage)+'</span></td><td><div class="bar"><i style="width:'+(x.total?Math.round(x.done/x.total*100):0)+'%"></i></div><span class="mute">'+x.done+'/'+x.total+(x.running?' &middot; '+x.running+' đang chạy':'')+'</span></td><td>'+x.round+'</td><td>'+esc(x.profile)+'</td><td>'+x.cost.toFixed(2)+'</td><td class="mute">'+t(x.updatedAt)+'</td><td class="mute">'+esc(x.message)+'</td></tr>').join('')+'</table>':'<div class="empty">Chưa có task nào.</div>';
 document.getElementById('log').textContent=s.logTail.join('\\n');
}
tick();setInterval(tick,${refresh * 1000});
</script></body></html>`;

export function startDashboard(ctx, port, refreshSeconds = 3) {
  const srv = http.createServer((req, res) => {
    const host = String(req.headers.host || '');
    if (!/^(127\.0\.0\.1|localhost):\d+$/.test(host)) { res.writeHead(403); return res.end(); } // no DNS rebinding
    if (req.url.startsWith('/api/state')) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(JSON.stringify(buildState(ctx)));
    }
    if (req.url === '/' || req.url.startsWith('/?')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(PAGE(refreshSeconds));
    }
    res.writeHead(404); res.end();
  });
  srv.listen(port, '127.0.0.1');
  return srv;
}
