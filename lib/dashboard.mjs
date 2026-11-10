/**
 * Live dashboard: http://127.0.0.1:<port> (local only). The page polls /api/state every few seconds.
 * Includes an interactive 3D Virtual QA Office showing 3D human characters for each QA role + external helper bots
 * (pacx-auth-bot & trello-claude-bot) working in real time, animated 3D Document Courier passing dossiers along
 * the 10-step operational pipeline, procedural scrolling terminal screens, coffee steam, camera controls,
 * plus detailed tables for running sub agents, shared slots, Hugo's gates, all tasks, and latest log lines.
 * Read-only: it never changes bot state.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

/** Role definitions for the 3D Virtual QA Office (8 pipeline roles + 2 external companion bots). */
export const ROLES = [
  {
    id: 'hugo',
    name: 'QA Lead (Hugo)',
    short: 'QA Lead',
    dept: 'Command & Release Gates',
    desc: 'Duyệt Gate 2, Gate 5, xử lý Review Fail & quyết định Release sản phẩm',
    color: '#eab308',
    icon: '👑',
    pos: [0, 0, 4.4],
    rotY: Math.PI,
  },
  {
    id: 'trellobot',
    name: 'Trello-Claude Bot',
    short: 'Trello Bot',
    dept: 's:\\trello-claude-bot (:3000)',
    desc: 'Đồng bộ thẻ Trello (Done Dev → Internal QA), kích hoạt /qa-run, giữ nhịp 45p UAT Delay & báo Discord',
    color: '#0284c7',
    icon: '📋',
    pos: [-6.8, 0, 3.1],
    rotY: Math.PI * 0.62,
    isExternalBot: true,
  },
  {
    id: 'planner',
    name: 'Planner & Scanner',
    short: 'Planner',
    dept: 'Intake & Retest Plan',
    desc: 'Quét task dở, kiểm Gate 1, đọc card Trello, chia module & lập kế hoạch retest',
    color: '#38bdf8',
    icon: '🧭',
    pos: [-6.2, 0, 0.1],
    rotY: Math.PI * 0.72,
  },
  {
    id: 'analyst',
    name: 'Code Analyst',
    short: 'Analyst',
    dept: 'Source Investigation',
    desc: 'Đọc source code phân tích từng module & gộp tài liệu phân tích kỹ thuật',
    color: '#818cf8',
    icon: '🔬',
    pos: [-4.5, 0, -2.5],
    rotY: Math.PI * 0.84,
  },
  {
    id: 'designer',
    name: 'Test Designer',
    short: 'Designer',
    dept: 'Test Case Architecture',
    desc: 'Viết bộ test case (valid, special, related, api), chia lane & sửa theo review',
    color: '#c084fc',
    icon: '✍️',
    pos: [-1.7, 0, -4.0],
    rotY: Math.PI * 0.95,
  },
  {
    id: 'reviewer',
    name: 'Independent Reviewer',
    short: 'Reviewer',
    dept: 'Quality Gatekeeper',
    desc: 'Soát độc lập bộ test case (Section 2) & kết quả chạy + bằng chứng (Section 3)',
    color: '#2dd4bf',
    icon: '🛡️',
    pos: [1.7, 0, -4.0],
    rotY: -Math.PI * 0.95,
  },
  {
    id: 'executor',
    name: 'Test Executor',
    short: 'Executor',
    dept: 'Staging Browser & PW',
    desc: 'Chạy test trên Staging (Chrome & Playwright lane), phối hợp cùng pacx-auth-bot',
    color: '#34d399',
    icon: '🚀',
    pos: [4.5, 0, -2.5],
    rotY: -Math.PI * 0.84,
  },
  {
    id: 'auditor',
    name: 'Bug & Auditor',
    short: 'Auditor',
    dept: 'Defect & Release Audit',
    desc: 'Soạn bug report cho các case Fail, tổng hợp Audit & đề xuất Release Gate',
    color: '#fb7185',
    icon: '🐞',
    pos: [6.2, 0, 0.1],
    rotY: -Math.PI * 0.72,
  },
  {
    id: 'authbot',
    name: 'PACX Auth & Payment Bot',
    short: 'Auth Bot',
    dept: 's:\\pacx-auth-bot (:3888)',
    desc: 'Cấp mã 2FA TOTP từ https://2fa-cloud-vault.vercel.app/, đăng nhập Staging/Playwright, điền thẻ Stripe/Xendit',
    color: '#10b981',
    icon: '🔐',
    pos: [6.8, 0, 3.1],
    rotY: -Math.PI * 0.62,
    isExternalBot: true,
  },
  {
    id: 'scribe',
    name: 'State & Doc Scribe',
    short: 'Scribe',
    dept: 'Sheet, Docs & Workspace Lock',
    desc: 'Ghi Google Sheet, đưa kết quả lên Drive, cập nhật Google Doc & giữ PACX LOCK',
    color: '#fb923c',
    icon: '📑',
    pos: [0, 0, -0.4],
    rotY: Math.PI,
  },
];

/** The 10-step official QA pipeline operation sequence with document handover. */
export const PIPELINE_STEPS = [
  { step: 1, roleId: 'trellobot', stage: 'trello', name: 'Nhận Thẻ Trello', outDoc: 'Trello Card Intake', docIcon: '📋', desc: 'Kiểm checklist Done Dev & chuyển sang Internal QA' },
  { step: 2, roleId: 'planner', stage: 'plan', name: 'Lập Kế Hoạch & Gate 1', outDoc: 'card.md + plan.json', docIcon: '🧭', desc: 'Đọc card, kiểm tra Gate 1, phân rã 2-6 module' },
  { step: 3, roleId: 'analyst', stage: 'analyze', name: 'Phân Tích Source Code', outDoc: 'analysis.md', docIcon: '🔬', desc: 'Truy vết mã nguồn từng module và gộp tổng thể' },
  { step: 4, roleId: 'designer', stage: 'cases', name: 'Thiết Kế Test Case', outDoc: 'test-cases/<ID>.csv', docIcon: '✍️', desc: 'Viết test case: Valid, Special, Related, API' },
  { step: 5, roleId: 'reviewer', stage: 'review-cases', name: 'Soát Độc Lập Case', outDoc: 'review-cases.md', docIcon: '🛡️', desc: 'Reviewer độc lập thẩm định chất lượng bộ case' },
  { step: 6, roleId: 'hugo', stage: 'gate2', name: 'Hugo Duyệt Gate 2', outDoc: 'gate2.approved', docIcon: '👑', desc: 'Hugo xem xét Sheet tab & duyệt Gate 2' },
  { step: 7, roleId: 'executor', stage: 'execute', name: 'Chạy Test Staging & PW', outDoc: 'execution.md + evidence', docIcon: '🚀', desc: 'Chạy Chrome & Playwright; Auth-Bot tự động cấp 2FA & thẻ test' },
  { step: 8, roleId: 'reviewer', stage: 'review-results', name: 'Soát Kết Quả & Evidence', outDoc: 'review-results.md', docIcon: '🔍', desc: 'Soát độc lập kết quả chạy và bằng chứng chụp' },
  { step: 9, roleId: 'auditor', stage: 'audit', name: 'Báo Cáo Bug & Audit', outDoc: 'outputs/bugs + report.md', docIcon: '🐞', desc: 'Lập phiếu lỗi cho case Fail và dự thảo Release Gate' },
  { step: 10, roleId: 'scribe', stage: 'gate5', name: 'Ghi Sổ, Doc & Release Gate 5', outDoc: 'task-index + Doc Release', docIcon: '📑', desc: 'Cập nhật sổ cái task-index dưới PACX LOCK & Hugo ký duyệt Release' },
];

/** Maps a job key to one of the specialist role IDs. */
export function roleOfJob(key) {
  const k = String(key || '').replace(/^(r|g)\d+-/, '');
  if (/^scan-|^plan$|^retest-plan$/.test(k)) return 'planner';
  if (/^analyze-/.test(k)) return 'analyst';
  if (/^cases-/.test(k)) return 'designer';
  if (/^review-(cases|results)/.test(k)) return 'reviewer';
  if (/^(signin|auth-smoke)$/.test(k)) return 'authbot';
  if (/^(execute-publish|sheet|sheet-gap|state)$|^doc-|^close-/.test(k)) return 'scribe';
  if (/^(execute|execute-sf|retest-execute|gap-execute)$/.test(k)) return 'executor';
  if (/^(bug-\d+|audit)$/.test(k)) return 'auditor';
  return 'executor';
}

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

/** Non-blocking background cache for companion bot HTTP daemons (:3888 pacx-auth-bot & :3000 trello-claude-bot). */
const companionHttpCache = {
  authBot: null,
  trelloBot: null,
};

function probeJson(url, timeoutMs = 450) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try { resolve(JSON.parse(body)); return; } catch {}
        }
        resolve(null);
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

async function refreshCompanionBots() {
  const [authStatus, trelloDiag] = await Promise.all([
    probeJson('http://127.0.0.1:3888/api/status'),
    probeJson('http://127.0.0.1:3000/diag'),
  ]);
  companionHttpCache.authBot = authStatus;
  companionHttpCache.trelloBot = trelloDiag;
}

function readCompanionDiskInfo(HERE, cfg) {
  const authRoot = cfg?.authBot?.root || 'S:\\pacx-auth-bot';
  const trelloRoot = process.env.PACX_BOT_TRELLOBOT || 'S:\\trello-claude-bot';

  let accountsCount = 0;
  try {
    const acc = JSON.parse(fs.readFileSync(path.join(authRoot, 'data', 'accounts.json'), 'utf8'));
    accountsCount = Array.isArray(acc) ? acc.length : Object.keys(acc || {}).length;
  } catch {}

  const preflights = [];
  const cacheDir = path.join(HERE, 'state', 'cache');
  if (fs.existsSync(cacheDir)) {
    for (const f of fs.readdirSync(cacheDir)) {
      if (/^preflight-(.+)\.json$/.test(f)) {
        try {
          const site = /^preflight-(.+)\.json$/.exec(f)[1];
          const p = JSON.parse(fs.readFileSync(path.join(cacheDir, f), 'utf8'));
          preflights.push({ site, ...p });
        } catch {}
      }
    }
  }

  const isFixtureKey = (k) => /^(test_card_|card_A_|card_B_|card_retest_batch_)/.test(String(k));
  let trackedCards = 0, totalRuns = 0, debounceCards = [];
  try {
    const cs = JSON.parse(fs.readFileSync(path.join(trelloRoot, 'data', 'card-state.json'), 'utf8'));
    const entries = Object.entries(cs || {}).filter(([k]) => !isFixtureKey(k)).map(([, v]) => v);
    trackedCards = entries.length;
    totalRuns = entries.reduce((s, x) => s + (Number(x.testRuns) || 0), 0);
  } catch {}
  try {
    const db = JSON.parse(fs.readFileSync(path.join(trelloRoot, 'data', 'pending-failure-debounce.json'), 'utf8'));
    const nowMs = Date.now();
    debounceCards = Object.entries(db || {})
      .filter(([k, v]) => !isFixtureKey(k) && (!v.dueAt || v.dueAt > nowMs - 3600e3))
      .map(([, v]) => v);
  } catch {}

  return {
    authBot: {
      root: authRoot,
      vaultUrl: 'https://2fa-cloud-vault.vercel.app/',
      daemonOnline: Boolean(companionHttpCache.authBot?.status === 'ONLINE'),
      uptimeSec: companionHttpCache.authBot?.uptimeSeconds ?? null,
      accountsCount: companionHttpCache.authBot?.totalAccounts || accountsCount,
      preflights,
    },
    trelloBot: {
      root: trelloRoot,
      daemonOnline: Boolean(companionHttpCache.trelloBot?.status === 'ok'),
      uptimeSec: companionHttpCache.trelloBot?.uptimeSeconds ?? null,
      scanning: Boolean(companionHttpCache.trelloBot?.poller?.scanning),
      inFlightCount: companionHttpCache.trelloBot?.poller?.inFlightCount || 0,
      pendingUatCount: companionHttpCache.trelloBot?.poller?.pendingUatCount || 0,
      trackedCards,
      totalRuns,
      debounceCount: debounceCards.length,
    },
  };
}

export function buildState({ HERE, cfg, listTasks, readPacxLock, pidAlive, profileName }) {
  const now = Date.now();
  const tasks = listTasks();
  const running = [];
  for (const t of tasks) {
    for (const [key, j] of Object.entries(t.jobs || {})) {
      if (j.status !== 'RUNNING' && j.status !== 'QUEUED') continue;
      const alive = j.pid ? pidAlive(j.pid) : j.botPid ? pidAlive(j.botPid) : null;
      const since = j.startedAt || j.queuedAt;
      running.push({
        task: t.id, key, role: roleOfJob(key), label: jobLabel(key), status: j.status, ai: j.ai || '-', slot: j.slot || '-',
        pid: j.pid || null, botPid: j.botPid || null, startedAt: since,
        elapsedSec: since ? Math.round((now - Date.parse(since)) / 1000) : null, alive,
      });
    }
  }
  const slotsDir = path.join(HERE, 'state', 'slots');
  const slots = [];
  const add = (name, n) => { for (let i = 0; i < n; i++) slots.push({ name: `${name}-${i}`, busy: fs.existsSync(path.join(slotsDir, `${name}-${i}.lock`)) }); };
  add('session', cfg.maxParallelSessions); add('browser', cfg.browserSlots); add('playwright', cfg.playwrightLane?.slots || 1); add('writer', 1);
  for (const s of slots) s.by = running.filter((r) => r.slot.split(',').includes(s.name)).map((r) => `#${r.task} ${r.label}`).join('; ');
  const stateDir = path.join(HERE, 'state');
  const sessionFiles = fs.existsSync(stateDir) ? fs.readdirSync(stateDir).filter((f) => /^task-.+\.lock$/.test(f)) : [];
  const sessions = sessionFiles.map((f) => {
    let o = {}; try { o = JSON.parse(fs.readFileSync(path.join(stateDir, f), 'utf8')); } catch {}
    return { task: f.slice(5, -5), pid: o.pid, alive: o.pid ? pidAlive(o.pid) : false, since: o.at ? new Date(o.at).toISOString() : null };
  });
  let watch = null;
  try { const w = JSON.parse(fs.readFileSync(path.join(HERE, 'state', 'watch.lock'), 'utf8')); watch = { pid: w.pid, alive: pidAlive(w.pid), lastTick: new Date(w.at).toISOString() }; } catch {}
  const pending = tasks.filter((t) => HUGO[t.stage]).map((t) => { const [what, cmd] = HUGO[t.stage](t.id); return { task: t.id, stage: t.stage, what, cmd, message: t.message || '' }; });
  const taskRows = tasks.map((t) => {
    const js = Object.entries(t.jobs || {}).map(([key, j]) => ({
      key, role: roleOfJob(key), label: jobLabel(key), status: j.status, ai: j.ai || '-', startedAt: j.startedAt, endedAt: j.endedAt,
      durSec: j.startedAt ? Math.round(((j.endedAt ? Date.parse(j.endedAt) : now) - Date.parse(j.startedAt)) / 1000) : null,
    }));
    const last = js.map((j) => j.endedAt || j.startedAt).filter(Boolean).sort().at(-1) || t.startedAt;
    return {
      id: t.id, site: t.site, profile: t.profile, round: t.retestRound || 1, stage: t.stage, message: String(t.message || '').split(/\r?\n/)[0],
      done: js.filter((j) => j.status === 'DONE').length, total: js.length, running: js.filter((j) => j.status === 'RUNNING').length,
      cost: t.cost?.usd || 0, costByKind: t.cost?.byKind || {}, updatedAt: last, jobs: js,
    };
  }).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));

  const companions = readCompanionDiskInfo(HERE, cfg);
  const allJobsFlat = taskRows.flatMap((t) => t.jobs.map((j) => ({ ...j, task: t.id })));

  // Determine current active pipeline stage (1 to 10) for live document carrier
  let activePipelineStep = 1;
  const runningRole = running.find((r) => r.status === 'RUNNING')?.role;
  if (pending.length) {
    activePipelineStep = pending.some((p) => p.stage === 'WAITING_GATE5') ? 10 : 6;
  } else if (runningRole) {
    const foundStep = PIPELINE_STEPS.find((s) => s.roleId === runningRole);
    if (foundStep) activePipelineStep = foundStep.step;
  }

  // Build per-role live summary for the 3D Virtual QA Office (10 Roles)
  const roles = ROLES.map((r) => {
    if (r.id === 'hugo') {
      const active = pending.map((p) => ({
        task: p.task, key: p.stage, label: p.what, status: 'ATTENTION', ai: 'Human (Hugo)',
        slot: p.cmd || 'manual', elapsedSec: null, alive: true, cmd: p.cmd,
      }));
      return {
        ...r,
        state: active.length ? 'ATTENTION' : 'IDLE',
        activeJobs: active,
        queuedJobs: [],
        doneCount: taskRows.filter((t) => t.stage === 'CLOSED' || t.stage === 'DONE').length,
        totalCount: taskRows.length,
        recentJobs: active.slice(0, 6),
        botMeta: null,
      };
    }

    if (r.id === 'authbot') {
      const cliRunning = running.filter((j) => j.role === 'authbot' && j.status === 'RUNNING');
      const cliQueued = running.filter((j) => j.role === 'authbot' && j.status === 'QUEUED');
      const execAssist = running
        .filter((j) => j.role === 'executor' && j.status === 'RUNNING')
        .map((j) => ({
          task: j.task,
          key: `ext-assist(${j.key})`,
          label: `Cấp 2FA TOTP từ https://2fa-cloud-vault.vercel.app/ & điền thẻ test cho #${j.task}`,
          status: 'RUNNING',
          ai: 'pacx-auth-bot Ext + Vault',
          slot: j.slot,
          elapsedSec: j.elapsedSec,
          alive: true,
        }));
      const activeJobs = [...cliRunning, ...execAssist];
      const rHistory = allJobsFlat.filter((j) => j.role === 'authbot');
      const doneCount = rHistory.filter((j) => j.status === 'DONE').length + companions.authBot.preflights.length;
      const state = activeJobs.length ? 'WORKING' : cliQueued.length ? 'QUEUED' : 'IDLE';
      return {
        ...r,
        state,
        activeJobs,
        queuedJobs: cliQueued,
        doneCount,
        totalCount: rHistory.length + companions.authBot.preflights.length,
        recentJobs: [...activeJobs, ...rHistory.slice(0, 4)],
        botMeta: companions.authBot,
      };
    }

    if (r.id === 'trellobot') {
      const tb = companions.trelloBot;
      const plannerRunning = running.filter((j) => j.role === 'planner' && j.status === 'RUNNING');
      const activeJobs = [];
      if (tb.scanning || tb.inFlightCount > 0) {
        activeJobs.push({
          task: 'Trello',
          key: 'webhook-poller',
          label: `Đang đồng bộ Trello Board (${tb.inFlightCount} card đang chạy)`,
          status: 'RUNNING',
          ai: 'trello-claude-bot :3000',
          slot: 'port:3000',
          elapsedSec: tb.uptimeSec,
          alive: true,
        });
      }
      for (const pj of plannerRunning) {
        activeJobs.push({
          task: pj.task,
          key: `trello-card(${pj.key})`,
          label: `Cung cấp dữ liệu Card Trello & Gate 1 cho #${pj.task}`,
          status: 'RUNNING',
          ai: 'Trello API / Poller',
          slot: pj.slot,
          elapsedSec: pj.elapsedSec,
          alive: true,
        });
      }
      const queuedJobs = [];
      if (tb.pendingUatCount > 0 || tb.debounceCount > 0) {
        queuedJobs.push({
          task: 'Buffer',
          key: 'uat-debounce',
          label: `Đệm 45p UAT: ${tb.pendingUatCount} card · Gom lỗi Debounce: ${tb.debounceCount} card`,
          status: 'QUEUED',
          ai: 'trello-claude-bot',
          slot: 'timer',
          elapsedSec: null,
          alive: true,
        });
      }
      const state = activeJobs.length ? 'WORKING' : queuedJobs.length ? 'QUEUED' : 'IDLE';
      return {
        ...r,
        state,
        activeJobs,
        queuedJobs,
        doneCount: tb.trackedCards || 0,
        totalCount: tb.totalRuns || tb.trackedCards || 0,
        recentJobs: [...activeJobs, ...queuedJobs],
        botMeta: tb,
      };
    }

    const rRunning = running.filter((j) => j.role === r.id && j.status === 'RUNNING');
    const rQueued = running.filter((j) => j.role === r.id && j.status === 'QUEUED');
    const rHistory = allJobsFlat.filter((j) => j.role === r.id);
    const doneCount = rHistory.filter((j) => j.status === 'DONE').length;
    const hasDead = rRunning.some((j) => j.alive === false);
    const state = hasDead ? 'ERROR' : rRunning.length ? 'WORKING' : rQueued.length ? 'QUEUED' : 'IDLE';
    const recentJobs = [...rHistory].sort((a, b) => String(b.endedAt || b.startedAt || '').localeCompare(String(a.endedAt || a.startedAt || ''))).slice(0, 6);
    return {
      ...r,
      state,
      activeJobs: rRunning,
      queuedJobs: rQueued,
      doneCount,
      totalCount: rHistory.length,
      recentJobs,
      botMeta: null,
    };
  });

  let logTail = [];
  try { logTail = fs.readFileSync(path.join(HERE, 'logs', 'bot.log'), 'utf8').trim().split(/\r?\n/).slice(-40).reverse(); } catch {}
  return {
    generatedAt: new Date(now).toISOString(), profile: profileName, lock: readPacxLock().line, watch, running, slots, sessions, pending,
    companions, roles, activePipelineStep, pipelineSteps: PIPELINE_STEPS, tasks: taskRows, totalCost: +taskRows.reduce((s, t) => s + t.cost, 0).toFixed(2), logTail,
  };
}

const PAGE = (refresh) => `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>PACX QA Bot — 3D Command Center</title><style>
:root{--bg:#f6f7f9;--card:#fff;--ink:#16181d;--mute:#5d6470;--line:#e2e5ea;--ok:#127a3e;--okbg:#e3f5ea;--run:#1d4ed8;--runbg:#e3ebff;--warn:#9a5b00;--warnbg:#fff1d6;--bad:#b42318;--badbg:#fde7e5;--stage:#0b0f19;--stage-card:rgba(15,23,42,0.86);--stage-line:rgba(148,163,184,0.22)}
@media (prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#171a21;--ink:#e8eaee;--mute:#9aa1ad;--line:#2a2f3a;--ok:#5fd38d;--okbg:#12301f;--run:#8fb0ff;--runbg:#16234a;--warn:#f3b95f;--warnbg:#3a2a0e;--bad:#ff8a80;--badbg:#3b1512}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 "Segoe UI",system-ui,sans-serif}
header{display:flex;flex-wrap:wrap;gap:8px 20px;align-items:center;justify-content:space-between;padding:14px 20px;border-bottom:1px solid var(--line);background:var(--card)}
.hdr-left{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:baseline}
h1{font-size:18px;margin:0}h2{font-size:15px;margin:0 0 10px}.mute{color:var(--mute)}
main{padding:16px 20px;display:grid;gap:16px;max-width:1480px;margin:0 auto}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px}
.kpi,.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px}
.kpi b{display:block;font-size:24px}.card{overflow-x:auto}
table{width:100%;border-collapse:collapse}th,td{padding:7px 9px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{font-size:12px;color:var(--mute);font-weight:600}
.pill{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600;white-space:nowrap}
.ok{background:var(--okbg);color:var(--ok)}.run{background:var(--runbg);color:var(--run)}.warn{background:var(--warnbg);color:var(--warn)}.bad{background:var(--badbg);color:var(--bad)}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;vertical-align:middle}
.slots{display:flex;flex-wrap:wrap;gap:8px}
.slot{border:1px solid var(--line);border-radius:8px;padding:6px 10px;min-width:150px}
.bar{height:6px;background:var(--line);border-radius:3px;overflow:hidden;min-width:90px}.bar i{display:block;height:100%;background:var(--run)}
code{font-family:Consolas,monospace;font-size:12px;background:var(--bg);padding:1px 5px;border-radius:4px}
details summary{cursor:pointer}
pre{margin:0;font:12px/1.5 Consolas,monospace;white-space:pre-wrap;max-height:320px;overflow:auto}
.empty{color:var(--mute);padding:6px 0}

/* 3D Virtual Office Styles */
.office-card{padding:0;overflow:hidden;background:#0b101d;border-color:#1e293b;color:#f1f5f9}
.office-toolbar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;padding:11px 16px;background:rgba(15,23,42,0.95);border-bottom:1px solid rgba(148,163,184,0.16)}
.office-title{display:flex;flex-wrap:wrap;align-items:center;gap:10px;font-weight:700;font-size:14.5px;color:#f8fafc}
.office-controls{display:flex;flex-wrap:wrap;gap:7px;align-items:center}
.btn-3d{background:#1e293b;color:#e2e8f0;border:1px solid #334155;border-radius:7px;padding:5px 10px;font:600 12px/1.3 "Segoe UI",system-ui,sans-serif;cursor:pointer;transition:all .15s;display:inline-flex;align-items:center;gap:5px}
.btn-3d:hover{background:#334155;border-color:#475569;color:#fff}
.btn-3d.active{background:#2563eb;border-color:#3b82f6;color:#fff;box-shadow:0 0 12px rgba(37,99,235,0.45)}
.btn-3d.walk-on{background:#059669;border-color:#10b981;color:#fff;box-shadow:0 0 12px rgba(16,185,129,0.45)}
.btn-3d.demo-on{background:#d97706;border-color:#f59e0b;color:#fff;box-shadow:0 0 12px rgba(245,158,11,0.45)}

/* Pipeline Step Ribbon */
.pipeline-ribbon{display:flex;align-items:stretch;overflow-x:auto;background:#090e1a;border-bottom:1px solid rgba(148,163,184,0.16);padding:6px 10px;gap:6px;scrollbar-width:thin}
.pipe-step{display:flex;align-items:center;gap:6px;padding:5px 9px;border-radius:6px;background:#151f32;border:1px solid #24324d;font-size:11px;color:#cbd5e1;cursor:pointer;white-space:nowrap;transition:all .15s;flex-shrink:0}
.pipe-step:hover{background:#1e293b;border-color:#60a5fa;color:#fff}
.pipe-step.current{background:#1e3a8a;border-color:#3b82f6;color:#fff;box-shadow:0 0 10px rgba(59,130,246,0.5)}
.pipe-step-num{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:50%;background:rgba(255,255,255,0.1);font-weight:700;font-size:10px}
.pipe-step.current .pipe-step-num{background:#3b82f6;color:#fff}
.pipe-arrow{color:#475569;font-size:10px;margin-left:2px}

.office-body{display:grid;grid-template-columns:1fr 360px;min-height:560px;position:relative}
@media (max-width:1080px){.office-body{grid-template-columns:1fr}.office-sidebar{border-left:none!important;border-top:1px solid rgba(148,163,184,0.16)}}
.stage-wrap{position:relative;width:100%;height:560px;background:radial-gradient(circle at 50% 35%,#172544 0%,#090d18 75%);overflow:hidden;user-select:none}
.stage-wrap.fullscreen{position:fixed;inset:0;width:100vw;height:100vh;z-index:9999;border-radius:0}
#officeCanvas{width:100%;height:100%;display:block;cursor:grab}
#officeCanvas:active{cursor:grabbing}
.labels-layer{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.char-label{position:absolute;transform:translate(-50%,-100%);pointer-events:auto;cursor:pointer;background:rgba(15,23,42,0.88);backdrop-filter:blur(6px);border:1px solid rgba(148,163,184,0.28);border-radius:9px;padding:5px 9px;min-width:128px;max-width:205px;color:#f8fafc;font-size:11.5px;line-height:1.3;box-shadow:0 6px 18px rgba(0,0,0,0.45);transition:border-color .15s,box-shadow .15s}
.char-label:hover,.char-label.selected{border-color:#60a5fa;box-shadow:0 0 0 2px rgba(96,165,250,0.35),0 8px 20px rgba(0,0,0,0.6);z-index:20}
.char-label.st-WORKING{border-color:#3b82f6;box-shadow:0 0 14px rgba(59,130,246,0.38)}
.char-label.st-QUEUED{border-color:#f59e0b;box-shadow:0 0 14px rgba(245,158,11,0.32)}
.char-label.st-ATTENTION{border-color:#eab308;box-shadow:0 0 16px rgba(234,179,8,0.45)}
.char-label.st-ERROR{border-color:#ef4444;box-shadow:0 0 16px rgba(239,68,68,0.45)}
.char-label::after{content:"";position:absolute;left:50%;bottom:-6px;transform:translateX(-50%);border-width:6px 6px 0;border-style:solid;border-color:rgba(15,23,42,0.9) transparent transparent}
.cl-head{display:flex;align-items:center;justify-content:space-between;gap:6px;font-weight:700;color:#fff}
.cl-badge{font-size:10px;padding:1px 6px;border-radius:99px;font-weight:700;letter-spacing:.2px}
.b-WORKING{background:#1d4ed8;color:#dbeafe}
.b-QUEUED{background:#b45309;color:#fef3c7}
.b-ATTENTION{background:#a16207;color:#fef08a}
.b-ERROR{background:#b91c1c;color:#fee2e2}
.b-IDLE{background:#1e293b;color:#94a3b8}
.cl-job{margin-top:3px;color:#cbd5e1;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cl-meta{margin-top:2px;color:#94a3b8;font-size:10px;display:flex;justify-content:space-between;gap:6px}

/* Floating Courier Banner */
.courier-banner{position:absolute;top:12px;left:50%;transform:translateX(-50%);background:rgba(15,23,42,0.92);backdrop-filter:blur(8px);border:1px solid #38bdf888;padding:6px 14px;border-radius:99px;color:#f8fafc;font-size:12px;font-weight:600;display:flex;align-items:center;gap:8px;box-shadow:0 4px 18px rgba(0,0,0,0.5);pointer-events:none;z-index:15;white-space:nowrap}
.courier-dot{width:8px;height:8px;border-radius:50%;background:#38bdf8;box-shadow:0 0 8px #38bdf8;animation:pulseDot 1.2s infinite}
@keyframes pulseDot{0%{opacity:.4;transform:scale(.8)}50%{opacity:1;transform:scale(1.2)}100%{opacity:.4;transform:scale(.8)}}

.stage-legend{position:absolute;left:12px;bottom:12px;display:flex;flex-wrap:wrap;gap:10px;background:rgba(15,23,42,0.85);border:1px solid rgba(148,163,184,0.2);padding:6px 11px;border-radius:8px;font-size:11.5px;color:#cbd5e1;pointer-events:none}
.leg-item{display:flex;align-items:center;gap:5px}
.leg-dot{width:9px;height:9px;border-radius:50%}
.stage-hint{position:absolute;right:12px;bottom:12px;background:rgba(15,23,42,0.78);border:1px solid rgba(148,163,184,0.18);padding:5px 10px;border-radius:7px;font-size:11px;color:#94a3b8;pointer-events:none}

/* Sidebar Role Inspector & Roster */
.office-sidebar{background:#0f172a;border-left:1px solid rgba(148,163,184,0.16);padding:14px;display:flex;flex-direction:column;gap:11px;max-height:560px;overflow-y:auto}
.role-grid{display:grid;grid-template-columns:1fr;gap:6px}
.role-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border-radius:8px;background:#1e293b;border:1px solid #334155;cursor:pointer;transition:all .15s}
.role-row:hover,.role-row.selected{border-color:#60a5fa;background:#1e293b}
.role-row-left{display:flex;align-items:center;gap:8px;min-width:0}
.role-icon{width:28px;height:28px;border-radius:7px;display:flex;align-items:center;justify-content:center;font-size:15px;flex-shrink:0}
.role-info{min-width:0}
.role-name{font-weight:700;font-size:12.5px;color:#f8fafc;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.role-sub{font-size:11px;color:#94a3b8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.inspector-box{background:#151f32;border:1px solid #2dd4bf44;border-radius:9px;padding:11px;font-size:12px;color:#e2e8f0}
.inspector-box h3{margin:0 0 6px;font-size:13.5px;color:#fff;display:flex;align-items:center;justify-content:space-between}
.ins-desc{color:#94a3b8;font-size:11.5px;margin-bottom:8px}
.ins-job{background:#0f172a;border:1px solid #334155;border-radius:6px;padding:6px 8px;margin-top:6px}
.vault-link-btn{display:inline-flex;align-items:center;gap:5px;background:#065f46;color:#a7f3d0;border:1px solid #059669;padding:3px 8px;border-radius:5px;text-decoration:none;font-size:11px;margin-top:5px;font-weight:600}
.vault-link-btn:hover{background:#047857;color:#fff}
@media (max-width:640px){main,header{padding:12px 16px}.stage-wrap{height:440px}}
</style></head><body>
<header>
  <div class="hdr-left"><h1>PACX QA Bot</h1><span class="mute" id="meta">đang tải...</span></div>
</header>
<main>
<div class="kpis" id="kpis"></div>

<section class="card office-card" aria-label="Không gian 3D Văn phòng QA">
  <div class="office-toolbar">
    <div class="office-title">
      <span>🏢 Quy Trình Vận Hành QA 3D (Chuyển Giao Tài Liệu &amp; Nhân Sự AI)</span>
      <span class="pill run" id="officeSummaryPill">10 Roles</span>
    </div>
    <div class="office-controls">
      <button type="button" class="btn-3d active" id="btnCamOverview" onclick="setCameraPreset('overview')">🎥 Toàn cảnh</button>
      <button type="button" class="btn-3d" id="btnCamIso" onclick="setCameraPreset('iso')">📐 Góc nghiêng 3D</button>
      <button type="button" class="btn-3d" id="btnCamFront" onclick="setCameraPreset('front')">👀 Trực diện</button>
      <button type="button" class="btn-3d" id="btnWalkthrough" onclick="toggleWalkthrough()">▶ Diễn Hoạ Chuyển Giao (10 Bước)</button>
      <button type="button" class="btn-3d" id="btnDemo" onclick="toggleDemoMode()">🎬 Giả lập làm việc (Demo)</button>
      <button type="button" class="btn-3d" id="btnFullscreen" onclick="toggleStageFullscreen()">⛶ Toàn màn hình</button>
    </div>
  </div>

  <!-- Interactive 10-Step Pipeline Flow Ribbon -->
  <div class="pipeline-ribbon" id="pipelineRibbon"></div>

  <div class="office-body">
    <div class="stage-wrap" id="stageWrap">
      <canvas id="officeCanvas"></canvas>
      <div class="courier-banner" id="courierBanner">
        <i class="courier-dot"></i>
        <span id="courierText">Đang theo dõi tiến trình vận hành</span>
      </div>
      <div class="labels-layer" id="labelsLayer"></div>
      <div class="stage-legend">
        <span class="leg-item"><i class="leg-dot" style="background:#3b82f6;box-shadow:0 0 6px #3b82f6"></i>Đang làm việc (Màn hình cuộn code)</span>
        <span class="leg-item"><i class="leg-dot" style="background:#f59e0b;box-shadow:0 0 6px #f59e0b"></i>Chờ Slot / Buffer (Giơ tay)</span>
        <span class="leg-item"><i class="leg-dot" style="background:#eab308;box-shadow:0 0 6px #eab308"></i>Hugo duyệt Gate 2 / Gate 5</span>
        <span class="leg-item"><i class="leg-dot" style="background:#10b981;box-shadow:0 0 6px #10b981"></i>Hồ sơ tài liệu bay chuyển giao (3D)</span>
      </div>
      <div class="stage-hint">🖱️ Kéo chuột: Xoay &middot; Cuộn: Zoom &middot; Click thanh bước / nhân vật: Xem chi tiết</div>
    </div>
    <aside class="office-sidebar">
      <div id="roleInspector"></div>
      <div style="font-weight:700;font-size:12px;color:#94a3b8;text-transform:uppercase;letter-spacing:.5px">10 Role &amp; Bot Đồng Hành</div>
      <div class="role-grid" id="roleRoster"></div>
    </aside>
  </div>
</section>

<section class="card"><h2>Sub agent đang làm việc</h2><div id="running"></div></section>
<section class="card"><h2>Slot dùng chung</h2><div class="slots" id="slots"></div><div id="sessions" style="margin-top:10px"></div></section>
<section class="card"><h2>Chờ anh xử lý</h2><div id="pending"></div></section>
<section class="card"><h2>Tất cả task</h2><div id="tasks"></div></section>
<section class="card"><h2>Log gần nhất</h2><pre id="log"></pre></section>
</main>
<script src="https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js"></script>
<script>
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const dur=s=>s==null?'-':s<60?s+' giây':s<3600?Math.floor(s/60)+' phút '+(s%60)+'s':Math.floor(s/3600)+' giờ '+Math.floor(s%3600/60)+' phút';
const t=iso=>iso?new Date(iso).toLocaleString('vi-VN'):'-';
const cls=st=>/^DONE/.test(st)?'ok':st==='RUNNING'?'run':/WAITING|NEED|REVIEW/.test(st)?'warn':/BLOCKED|FAIL|ERROR|STOP/.test(st)?'bad':'';

const DEFAULT_ROLES = ${JSON.stringify(ROLES)};
const PIPELINE_STEPS = ${JSON.stringify(PIPELINE_STEPS)};
let liveState = null;
let demoMode = false;
let walkthroughMode = false;
let walkthroughStep = 1;
let selectedRoleId = 'hugo';
let demoTickCounter = 0;

const STATE_LABEL = {
  WORKING: 'ĐANG LÀM VIỆC',
  QUEUED: 'CHỜ SLOT / BUFFER',
  ATTENTION: 'CẦN XỬ LÝ',
  ERROR: 'LỖI TIẾN TRÌNH',
  IDLE: 'ĐANG RẢNH',
};

function buildDemoRoles() {
  demoTickCounter++;
  const demoScenarios = {
    hugo: {
      state: 'ATTENTION',
      activeJobs: [
        { task: '350', key: 'WAITING_GATE2', label: 'Duyệt bộ case tab #350', ai: 'Human (Hugo)', slot: 'bot approve 350 gate2', elapsedSec: 125, alive: true },
        { task: '352', key: 'WAITING_GATE5', label: 'Quyết định release #352 (report.md)', ai: 'Human (Hugo)', slot: 'Gate 5', elapsedSec: 310, alive: true },
      ],
      queuedJobs: [], doneCount: 8, totalCount: 10,
    },
    trellobot: {
      state: 'WORKING',
      activeJobs: [
        { task: '355', key: 'trello-webhook', label: 'Kéo thẻ #355 sang Internal QA & kích hoạt /qa-run SG', ai: 'trello-claude-bot :3000', slot: 'port:3000', elapsedSec: 18 + demoTickCounter * 3, alive: true },
      ],
      queuedJobs: [
        { task: '348', key: 'uat-delay', label: 'Đệm 45p UAT Delay (1 card) & Gom lỗi Debounce (2 card)', ai: 'trello-claude-bot', slot: 'timer', elapsedSec: 420, alive: true },
      ],
      doneCount: 7, totalCount: 18,
      botMeta: { daemonOnline: true, uptimeSec: 8420, trackedCards: 7, totalRuns: 18, pendingUatCount: 1, debounceCount: 2 },
    },
    planner: {
      state: 'WORKING',
      activeJobs: [{ task: '355', key: 'plan', label: 'Gate 1 + đọc card Trello + chia module', ai: 'claude:opus', slot: 'session-0,browser-0', elapsedSec: 42 + demoTickCounter * 3, alive: true }],
      queuedJobs: [], doneCount: 14, totalCount: 15,
    },
    analyst: {
      state: 'WORKING',
      activeJobs: [
        { task: '354', key: 'analyze-checkout', label: 'Phân tích module "checkout"', ai: 'gemini:pro', slot: 'session-1', elapsedSec: 78 + demoTickCounter * 3, alive: true },
        { task: '354', key: 'analyze-payment', label: 'Phân tích module "payment"', ai: 'gemini:pro', slot: 'session-2', elapsedSec: 74 + demoTickCounter * 3, alive: true },
      ],
      queuedJobs: [], doneCount: 28, totalCount: 30,
    },
    designer: {
      state: 'WORKING',
      activeJobs: [{ task: '353', key: 'cases-valid', label: 'Viết case nhóm "valid"', ai: 'claude:opus', slot: 'session-3', elapsedSec: 115 + demoTickCounter * 3, alive: true }],
      queuedJobs: [{ task: '353', key: 'cases-special', label: 'Viết case nhóm "special"', ai: 'gemini:pro', slot: '-', elapsedSec: 19, alive: true }],
      doneCount: 36, totalCount: 38,
    },
    reviewer: {
      state: 'WORKING',
      activeJobs: [{ task: '351', key: 'review-cases', label: 'Reviewer độc lập soát bộ case', ai: 'gemini:pro', slot: 'session-0', elapsedSec: 53 + demoTickCounter * 3, alive: true }],
      queuedJobs: [], doneCount: 19, totalCount: 20,
    },
    executor: {
      state: 'WORKING',
      activeJobs: [
        { task: '349', key: 'execute-sf', label: 'Chạy case Storefront (lane Playwright)', ai: 'claude:sonnet', slot: 'session-1,playwright-0', elapsedSec: 210 + demoTickCounter * 3, alive: true },
        { task: '349', key: 'execute', label: 'Chạy test trên staging (Chrome)', ai: 'claude:sonnet', slot: 'session-2,browser-0', elapsedSec: 205 + demoTickCounter * 3, alive: true },
      ],
      queuedJobs: [], doneCount: 22, totalCount: 24,
    },
    authbot: {
      state: 'WORKING',
      activeJobs: [
        { task: '349', key: 'auth-smoke', label: 'Cấp mã 2FA TOTP & thẻ test Stripe từ https://2fa-cloud-vault.vercel.app/', ai: 'pacx-auth-bot CLI + Ext', slot: 'port:3888', elapsedSec: 34 + demoTickCounter * 3, alive: true },
      ],
      queuedJobs: [], doneCount: 34, totalCount: 34,
      botMeta: { daemonOnline: true, uptimeSec: 14200, accountsCount: 36, vaultUrl: 'https://2fa-cloud-vault.vercel.app/', preflights: [{ site: 'SG', overall: 'PASS' }] },
    },
    auditor: {
      state: 'QUEUED',
      activeJobs: [],
      queuedJobs: [{ task: '348', key: 'bug-14', label: 'Soạn bug cho case 14', ai: 'gemini:flash', slot: 'chờ slot', elapsedSec: 15 + demoTickCounter * 3, alive: true }],
      doneCount: 17, totalCount: 18,
    },
    scribe: {
      state: demoTickCounter % 2 === 0 ? 'WORKING' : 'IDLE',
      activeJobs: demoTickCounter % 2 === 0 ? [{ task: '348', key: 'state', label: 'Cập nhật task-index/activity log (giữ LOCK)', ai: 'claude:sonnet', slot: 'writer-0', elapsedSec: 27, alive: true }] : [],
      queuedJobs: [], doneCount: 31, totalCount: 31,
    },
  };
  return DEFAULT_ROLES.map(r => {
    const d = demoScenarios[r.id] || { state: 'IDLE', activeJobs: [], queuedJobs: [], doneCount: 5, totalCount: 5 };
    return { ...r, ...d, recentJobs: [...d.activeJobs, ...d.queuedJobs] };
  });
}

function getActiveRoles() {
  if (demoMode) return buildDemoRoles();
  if (liveState && Array.isArray(liveState.roles) && liveState.roles.length) return liveState.roles;
  return DEFAULT_ROLES.map(r => ({ ...r, state: 'IDLE', activeJobs: [], queuedJobs: [], doneCount: 0, totalCount: 0, recentJobs: [] }));
}

function getCurrentPipelineStep() {
  if (walkthroughMode) return walkthroughStep;
  if (liveState && liveState.activePipelineStep) return liveState.activePipelineStep;
  if (demoMode) return ((Math.floor(demoTickCounter / 2) % 10) + 1);
  return 1;
}

function selectPipelineStep(stepNum) {
  walkthroughStep = stepNum;
  const pStep = PIPELINE_STEPS.find(s => s.step === stepNum);
  if (pStep) {
    selectRole(pStep.roleId, true);
    if (window.__office3D) window.__office3D.setCourierTarget(stepNum);
  }
  renderPipelineRibbon();
}

function toggleWalkthrough() {
  walkthroughMode = !walkthroughMode;
  const btn = document.getElementById('btnWalkthrough');
  btn.classList.toggle('walk-on', walkthroughMode);
  btn.textContent = walkthroughMode ? '⏸ Dừng Diễn Hoạ Quy Trình' : '▶ Diễn Hoạ Chuyển Giao (10 Bước)';
  if (walkthroughMode) {
    walkthroughStep = 1;
    selectPipelineStep(1);
  }
}

function toggleDemoMode() {
  demoMode = !demoMode;
  const btn = document.getElementById('btnDemo');
  btn.classList.toggle('demo-on', demoMode);
  btn.textContent = demoMode ? '🟢 Đang bật Giả lập (Tắt để xem Live)' : '🎬 Giả lập làm việc (Demo)';
  const roles = getActiveRoles();
  renderRoleUI(roles);
  if (window.__office3D) window.__office3D.syncRoles(roles);
}

function toggleStageFullscreen() {
  const wrap = document.getElementById('stageWrap');
  if (!document.fullscreenElement) {
    wrap.requestFullscreen?.() || wrap.webkitRequestFullscreen?.();
  } else {
    document.exitFullscreen?.() || document.webkitExitFullscreen?.();
  }
}

function setCameraPreset(preset) {
  for (const [id, p] of [['btnCamOverview','overview'],['btnCamIso','iso'],['btnCamFront','front']]) {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('active', p === preset);
  }
  if (window.__office3D) window.__office3D.setPreset(preset);
}

function selectRole(roleId, focusCam = true) {
  selectedRoleId = roleId;
  renderRoleUI(getActiveRoles());
  if (focusCam && window.__office3D) window.__office3D.focusRole(roleId);
}

function renderPipelineRibbon() {
  const ribbon = document.getElementById('pipelineRibbon');
  if (!ribbon) return;
  const cur = getCurrentPipelineStep();
  ribbon.innerHTML = PIPELINE_STEPS.map((s, idx) => {
    const isCur = s.step === cur;
    return '<div class="pipe-step' + (isCur ? ' current' : '') + '" onclick="selectPipelineStep(' + s.step + ')">' +
      '<span class="pipe-step-num">' + s.step + '</span>' +
      '<span>' + s.docIcon + ' ' + esc(s.name) + '</span>' +
      (idx < PIPELINE_STEPS.length - 1 ? '<span class="pipe-arrow">&rarr;</span>' : '') +
    '</div>';
  }).join('');

  // Update floating courier banner
  const banner = document.getElementById('courierText');
  const activeS = PIPELINE_STEPS.find(s => s.step === cur);
  if (banner && activeS) {
    banner.innerHTML = 'Bước ' + activeS.step + '/10: <b>' + esc(activeS.name) + '</b> &middot; Tài liệu: <code>' + esc(activeS.outDoc) + '</code>';
  }
}

function formatBotIdleMeta(r) {
  if (r.id === 'authbot' && r.botMeta) {
    const st = r.botMeta.daemonOnline ? '🟢 :3888 ONLINE' : '⚪ CLI/Ext Sẵn sàng';
    return [st, '🔑 ' + (r.botMeta.accountsCount || 36) + ' TK 2FA Cloud'];
  }
  if (r.id === 'trellobot' && r.botMeta) {
    const st = r.botMeta.daemonOnline ? '🟢 :3000 ONLINE' : '⚪ Poller/Disk';
    return [st, '📋 ' + (r.botMeta.trackedCards || 0) + ' thẻ (' + (r.botMeta.totalRuns || 0) + ' lượt)'];
  }
  return ['Đã xong: ' + r.doneCount + ' job', 'Sẵn sàng'];
}

function renderRoleUI(roles) {
  const workingCount = roles.filter(r => r.state === 'WORKING').length;
  const queuedCount = roles.filter(r => r.state === 'QUEUED').length;
  const attnCount = roles.filter(r => r.state === 'ATTENTION' || r.state === 'ERROR').length;
  const pill = document.getElementById('officeSummaryPill');
  if (pill) {
    pill.textContent = (demoMode ? '[DEMO] ' : '') + workingCount + ' đang làm · ' + queuedCount + ' chờ/buffer · ' + attnCount + ' cần duyệt';
    pill.className = 'pill ' + (workingCount > 0 ? 'run' : attnCount > 0 ? 'warn' : 'ok');
  }

  renderPipelineRibbon();

  // Labels overlay
  const layer = document.getElementById('labelsLayer');
  if (layer) {
    for (const r of roles) {
      let el = document.getElementById('lbl-' + r.id);
      if (!el) {
        el = document.createElement('div');
        el.id = 'lbl-' + r.id;
        el.onclick = () => selectRole(r.id, true);
        layer.appendChild(el);
      }
      el.className = 'char-label st-' + r.state + (selectedRoleId === r.id ? ' selected' : '');
      const topJob = r.activeJobs[0] || r.queuedJobs[0];
      const extraCount = (r.activeJobs.length + r.queuedJobs.length) - 1;
      const [mLeft, mRight] = formatBotIdleMeta(r);
      const jobHtml = topJob
        ? '<div class="cl-job"><b>#' + esc(topJob.task) + '</b> ' + esc(topJob.label) + '</div>' +
          '<div class="cl-meta"><span>🤖 ' + esc(topJob.ai) + '</span><span>' + (topJob.elapsedSec != null ? dur(topJob.elapsedSec) : esc(topJob.slot)) + (extraCount > 0 ? ' (×' + (extraCount + 1) + ')' : '') + '</span></div>'
        : '<div class="cl-job" style="color:#64748b">' + esc(r.dept) + '</div>' +
          '<div class="cl-meta"><span>' + esc(mLeft) + '</span><span>' + esc(mRight) + '</span></div>';
      el.innerHTML =
        '<div class="cl-head"><span>' + r.icon + ' ' + esc(r.short) + '</span><span class="cl-badge b-' + r.state + '">' + STATE_LABEL[r.state] + '</span></div>' +
        jobHtml;
    }
  }

  // Roster sidebar
  const roster = document.getElementById('roleRoster');
  if (roster) {
    roster.innerHTML = roles.map(r => {
      const topJob = r.activeJobs[0] || r.queuedJobs[0];
      const [mLeft, mRight] = formatBotIdleMeta(r);
      const subText = topJob ? '#' + topJob.task + ' · ' + topJob.label : mLeft + ' · ' + mRight;
      return '<div class="role-row' + (selectedRoleId === r.id ? ' selected' : '') + '" onclick="selectRole(\\'' + r.id + '\\', true)">' +
        '<div class="role-row-left">' +
          '<div class="role-icon" style="background:' + r.color + '22;border:1px solid ' + r.color + '66">' + r.icon + '</div>' +
          '<div class="role-info"><div class="role-name">' + esc(r.name) + '</div><div class="role-sub">' + esc(subText) + '</div></div>' +
        '</div>' +
        '<span class="cl-badge b-' + r.state + '">' + STATE_LABEL[r.state] + '</span>' +
      '</div>';
    }).join('');
  }

  // Selected Role Inspector
  const ins = document.getElementById('roleInspector');
  const sel = roles.find(r => r.id === selectedRoleId) || roles[0];
  if (ins && sel) {
    const jobsList = [...sel.activeJobs, ...sel.queuedJobs];
    let extraBotBanner = '';
    if (sel.id === 'authbot') {
      const pf = (sel.botMeta?.preflights || []).map(p => p.site + ':' + p.overall).join(', ') || 'sẵn sàng';
      extraBotBanner = '<div class="ins-job" style="border-color:#10b98166"><b>⚡ PACX Auth &amp; 2FA Cloud Vault:</b><br>' +
        'Cloud Vault: <b><a href="https://2fa-cloud-vault.vercel.app/" target="_blank" style="color:#34d399;text-decoration:underline">https://2fa-cloud-vault.vercel.app/</a></b><br>' +
        'Daemon <code>:3888</code>: <b>' + (sel.botMeta?.daemonOnline ? 'ONLINE' : 'OFFLINE (dùng CLI &amp; Extension)') + '</b> &middot; <b>' + (sel.botMeta?.accountsCount || 36) + ' tài khoản 2FA</b><br>' +
        'Preflight: <code>' + esc(pf) + '</code><br>' +
        '<a href="https://2fa-cloud-vault.vercel.app/" target="_blank" class="vault-link-btn">🔑 Mở 2FA Cloud Vault (Vercel) &rarr;</a>' +
        '</div>';
    } else if (sel.id === 'trellobot' && sel.botMeta) {
      extraBotBanner = '<div class="ins-job" style="border-color:#0284c766"><b>📋 Trạng thái trello-claude-bot:</b><br>' +
        'Server <code>:3000</code>: <b>' + (sel.botMeta.daemonOnline ? 'ONLINE' : 'OFFLINE (đọc data/)') + '</b> &middot; Đã theo dõi: <b>' + (sel.botMeta.trackedCards || 0) + ' card (' + (sel.botMeta.totalRuns || 0) + ' lượt test)</b><br>' +
        'UAT 45p Buffer: <b>' + (sel.botMeta.pendingUatCount || 0) + '</b> &middot; Debounce lỗi: <b>' + (sel.botMeta.debounceCount || 0) + ' card</b></div>';
    }

    // Role pipeline contribution info
    const roleSteps = PIPELINE_STEPS.filter(s => s.roleId === sel.id);
    const stepsSummary = roleSteps.length
      ? '<div style="margin-top:6px;font-size:11px;color:#93c5fd">Quy trình phụ trách: ' + roleSteps.map(s => '<b>' + s.name + '</b> (<code>' + s.outDoc + '</code>)').join(' &middot; ') + '</div>'
      : '';

    const jobsMarkup = jobsList.length
      ? jobsList.map(j =>
          '<div class="ins-job">' +
            '<div style="display:flex;justify-content:space-between;gap:6px"><b>#' + esc(j.task) + ' · ' + esc(j.key) + '</b><span class="cl-badge b-' + (j.status === 'QUEUED' ? 'QUEUED' : sel.state) + '">' + esc(j.status) + '</span></div>' +
            '<div style="color:#cbd5e1;margin-top:2px">' + esc(j.label) + '</div>' +
            '<div style="color:#94a3b8;font-size:11px;margin-top:3px">AI/Engine: <code>' + esc(j.ai) + '</code> &middot; Slot: <code>' + esc(j.slot) + '</code>' + (j.elapsedSec != null ? ' &middot; ' + dur(j.elapsedSec) : '') + '</div>' +
          '</div>'
        ).join('')
      : '<div style="color:#64748b;font-size:11.5px;padding:4px 0">Hiện không có tiến trình nào đang chạy. Đã hoàn thành <b>' + sel.doneCount + '</b> tác vụ.</div>';
    ins.innerHTML =
      '<div class="inspector-box" style="border-color:' + sel.color + '66">' +
        '<h3><span>' + sel.icon + ' ' + esc(sel.name) + '</span><span class="cl-badge b-' + sel.state + '">' + STATE_LABEL[sel.state] + '</span></h3>' +
        '<div class="ins-desc">' + esc(sel.desc) + '</div>' +
        stepsSummary +
        extraBotBanner +
        jobsMarkup +
      '</div>';
  }
}

/* ---------- Three.js 3D Virtual QA Office Engine (Smooth Handover & Procedural Graphics) ---------- */
(function initOffice3D() {
  const canvas = document.getElementById('officeCanvas');
  const wrap = document.getElementById('stageWrap');
  if (!canvas || !wrap) return;

  if (!window.THREE) {
    const ctx = canvas.getContext('2d');
    function drawFallback() {
      canvas.width = wrap.clientWidth; canvas.height = wrap.clientHeight;
      ctx.fillStyle = '#0b101d'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      const roles = getActiveRoles();
      const cx = canvas.width * 0.5, cy = canvas.height * 0.52;
      roles.forEach((r) => {
        const sx = cx + r.pos[0] * 45, sy = cy + r.pos[2] * 35;
        ctx.fillStyle = r.state === 'WORKING' ? '#2563eb' : r.state === 'QUEUED' ? '#d97706' : r.state === 'ATTENTION' ? '#eab308' : '#334155';
        ctx.beginPath(); ctx.arc(sx, sy, 18, 0, Math.PI * 2); ctx.fill();
        const lbl = document.getElementById('lbl-' + r.id);
        if (lbl) { lbl.style.left = sx + 'px'; lbl.style.top = (sy - 24) + 'px'; }
      });
      requestAnimationFrame(drawFallback);
    }
    requestAnimationFrame(drawFallback);
    return;
  }

  const THREE = window.THREE;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x090d18);
  scene.fog = new THREE.FogExp2(0x090d18, 0.024);

  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 130);

  // Orbit camera state
  const camState = {
    theta: 0.0,
    phi: 0.90,
    radius: 19.5,
    target: new THREE.Vector3(0, 0.9, 0.4),
    goalTheta: 0.0,
    goalPhi: 0.90,
    goalRadius: 19.5,
    goalTarget: new THREE.Vector3(0, 0.9, 0.4),
  };

  // Lighting
  const hemi = new THREE.HemisphereLight(0x93c5fd, 0x0f172a, 0.85);
  scene.add(hemi);

  const dirLight = new THREE.DirectionalLight(0xf8fafc, 0.95);
  dirLight.position.set(9, 16, 11);
  dirLight.castShadow = true;
  dirLight.shadow.mapSize.width = 1024;
  dirLight.shadow.mapSize.height = 1024;
  dirLight.shadow.camera.near = 2;
  dirLight.shadow.camera.far = 42;
  const d = 12;
  dirLight.shadow.camera.left = -d; dirLight.shadow.camera.right = d;
  dirLight.shadow.camera.top = d; dirLight.shadow.camera.bottom = -d;
  scene.add(dirLight);

  const centerPointLight = new THREE.PointLight(0x38bdf8, 0.65, 22);
  centerPointLight.position.set(0, 5, 0);
  scene.add(centerPointLight);

  // Office Floor & Architecture
  const floorGeo = new THREE.CylinderGeometry(11.8, 12.2, 0.35, 56);
  const floorMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.75, metalness: 0.15 });
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.position.y = -0.18;
  floor.receiveShadow = true;
  scene.add(floor);

  const gridHelper = new THREE.PolarGridHelper(11.5, 16, 8, 64, 0x1e293b, 0x1e3a8a);
  gridHelper.position.y = 0.01;
  scene.add(gridHelper);

  // Central Hub Ring on the floor
  const hubRing = new THREE.Mesh(
    new THREE.RingGeometry(1.5, 1.75, 48),
    new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.35 })
  );
  hubRing.rotation.x = -Math.PI / 2;
  hubRing.position.set(0, 0.02, -0.4);
  scene.add(hubRing);

  // Floor Links connecting Companion Bots to pipeline workstations
  function createFloorLink(posA, posB, hexColor) {
    const pts = [
      new THREE.Vector3(posA[0], 0.03, posA[2]),
      new THREE.Vector3((posA[0] + posB[0]) * 0.5, 0.03, (posA[2] + posB[2]) * 0.5),
      new THREE.Vector3(posB[0], 0.03, posB[2]),
    ];
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({ color: hexColor, transparent: true, opacity: 0.65 });
    const line = new THREE.Line(geo, mat);
    scene.add(line);
    const pulse = new THREE.Mesh(
      new THREE.SphereGeometry(0.09, 10, 10),
      new THREE.MeshBasicMaterial({ color: hexColor })
    );
    pulse.position.set(posA[0], 0.08, posA[2]);
    scene.add(pulse);
    return { posA, posB, pulse, mat };
  }

  const trelloRole = DEFAULT_ROLES.find(r => r.id === 'trellobot');
  const plannerRole = DEFAULT_ROLES.find(r => r.id === 'planner');
  const authRole = DEFAULT_ROLES.find(r => r.id === 'authbot');
  const execRole = DEFAULT_ROLES.find(r => r.id === 'executor');
  const companionLinks = [];
  if (trelloRole && plannerRole) companionLinks.push({ roleId: 'trellobot', ...createFloorLink(trelloRole.pos, plannerRole.pos, 0x0284c7) });
  if (authRole && execRole) companionLinks.push({ roleId: 'authbot', ...createFloorLink(authRole.pos, execRole.pos, 0x10b981) });

  // Procedural Animated Terminal Canvas for Workstation Monitors
  const termCanvas = document.createElement('canvas');
  termCanvas.width = 256; termCanvas.height = 160;
  const termCtx = termCanvas.getContext('2d');
  const termTexture = new THREE.CanvasTexture(termCanvas);
  termTexture.minFilter = THREE.LinearFilter;

  const CODE_SNIPPETS = [
    'const task = await pacx.plan(350);',
    'if (card.gate1 !== PASS) throw Halt();',
    'POST /api/2fa -> OTP: 849201 [OK]',
    'chromium.launch({ headless: true });',
    'expect(checkout.status).toBe(200);',
    'git lock acquired by Claude Scribe',
    'matrix audit: 0 Critical, 0 High',
    'syncing https://2fa-cloud-vault.vercel.app',
    'review-cases: Section 2 verified ✓',
    'Release Gate: APPROVED for staging',
    'trello.moveCard("Internal QA")',
  ];

  function updateTerminalTexture(time) {
    termCtx.fillStyle = '#0a1120';
    termCtx.fillRect(0, 0, 256, 160);
    termCtx.font = '10px monospace';
    termCtx.fillStyle = '#065f46';
    for (let y = 12; y < 160; y += 14) {
      termCtx.fillRect(8, y - 8, 240, 1);
    }
    const offset = Math.floor(time * 6) % CODE_SNIPPETS.length;
    for (let i = 0; i < 9; i++) {
      const idx = (offset + i) % CODE_SNIPPETS.length;
      termCtx.fillStyle = i % 3 === 0 ? '#38bdf8' : i % 2 === 0 ? '#34d399' : '#94a3b8';
      termCtx.fillText('> ' + CODE_SNIPPETS[idx], 12, 16 + i * 16);
    }
    termTexture.needsUpdate = true;
  }

  // Build 3D Human Character + Workstation per Role
  const workstations = new Map();
  const skinMat = new THREE.MeshStandardMaterial({ color: 0xfdba74, roughness: 0.55 });
  const darkMetalMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4, metalness: 0.6 });
  const deskTopMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5, metalness: 0.2 });
  const pantsMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.7 });
  const shoeMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.6 });

  function createWorkstation(role) {
    const root = new THREE.Group();
    root.position.set(role.pos[0], role.pos[1], role.pos[2]);
    root.rotation.y = role.rotY;
    scene.add(root);

    const roleColor = new THREE.Color(role.color);

    // Status floor glow ring under workstation
    const ringMat = new THREE.MeshBasicMaterial({ color: roleColor, side: THREE.DoubleSide, transparent: true, opacity: 0.28 });
    const baseRing = new THREE.Mesh(new THREE.RingGeometry(1.12, 1.35, 36), ringMat);
    baseRing.rotation.x = -Math.PI / 2;
    baseRing.position.y = 0.02;
    root.add(baseRing);

    // Desk
    const deskGroup = new THREE.Group();
    deskGroup.position.set(0, 0, 0.58);
    root.add(deskGroup);

    const isLead = role.id === 'hugo';
    const isExtBot = Boolean(role.isExternalBot);
    const deskW = isLead ? 1.85 : 1.48;
    const deskTop = new THREE.Mesh(new THREE.BoxGeometry(deskW, 0.07, 0.76), deskTopMat);
    deskTop.position.y = 0.74;
    deskTop.castShadow = true; deskTop.receiveShadow = true;
    deskGroup.add(deskTop);

    const stripMat = new THREE.MeshBasicMaterial({ color: roleColor });
    const deskStrip = new THREE.Mesh(new THREE.BoxGeometry(deskW, 0.025, 0.02), stripMat);
    deskStrip.position.set(0, 0.74, 0.385);
    deskGroup.add(deskStrip);

    for (const lx of [-deskW * 0.44, deskW * 0.44]) {
      for (const lz of [-0.3, 0.3]) {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.74, 10), darkMetalMat);
        leg.position.set(lx, 0.37, lz);
        leg.castShadow = true;
        deskGroup.add(leg);
      }
    }

    // Document In-Tray on desk
    const trayGeo = new THREE.BoxGeometry(0.32, 0.03, 0.25);
    const inTray = new THREE.Mesh(trayGeo, darkMetalMat);
    inTray.position.set(-deskW * 0.33, 0.785, -0.15);
    deskGroup.add(inTray);

    // Dual Monitors with procedural scrolling terminal canvas
    const screenMat = new THREE.MeshStandardMaterial({
      map: termTexture,
      emissive: roleColor,
      emissiveIntensity: 0.35,
      roughness: 0.2,
    });
    const monOffsets = isLead ? [[-0.36, 0.12, 0.18], [0.36, 0.12, -0.18]] : [[-0.28, 0.1, 0.14], [0.28, 0.1, -0.14]];
    for (const [mx, mz, ry] of monOffsets) {
      const mGroup = new THREE.Group();
      mGroup.position.set(mx, 0.78, mz);
      mGroup.rotation.y = ry;
      const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.03, 0.22, 8), darkMetalMat);
      stand.position.y = 0.11;
      mGroup.add(stand);
      const panel = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.35, 0.03), darkMetalMat);
      panel.position.y = 0.28;
      panel.castShadow = true;
      mGroup.add(panel);
      const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.51, 0.30), screenMat);
      scr.position.set(0, 0.28, -0.017);
      scr.rotation.y = Math.PI;
      mGroup.add(scr);
      deskGroup.add(mGroup);
    }

    // Keyboard & Coffee Mug + Steam
    const kb = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.02, 0.14), darkMetalMat);
    kb.position.set(0, 0.785, -0.15);
    deskGroup.add(kb);

    const mug = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.04, 0.1, 12), new THREE.MeshStandardMaterial({ color: roleColor, roughness: 0.3 }));
    mug.position.set(deskW * 0.36, 0.82, -0.12);
    deskGroup.add(mug);

    // Coffee Steam Particle Group
    const steamGroup = new THREE.Group();
    steamGroup.position.set(deskW * 0.36, 0.89, -0.12);
    deskGroup.add(steamGroup);
    const steamDots = [];
    const steamMat = new THREE.MeshBasicMaterial({ color: 0xe2e8f0, transparent: true, opacity: 0.35 });
    for (let i = 0; i < 5; i++) {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.018 + i * 0.005, 6, 6), steamMat);
      dot.position.set((Math.random() - 0.5) * 0.03, i * 0.06, (Math.random() - 0.5) * 0.03);
      steamGroup.add(dot);
      steamDots.push({ mesh: dot, speed: 0.4 + Math.random() * 0.3, offset: Math.random() * Math.PI * 2 });
    }

    if (isExtBot) {
      const srvTower = new THREE.Mesh(
        new THREE.BoxGeometry(0.18, 0.28, 0.22),
        new THREE.MeshStandardMaterial({ color: 0x0f172a, emissive: roleColor, emissiveIntensity: 0.35, metalness: 0.6, roughness: 0.3 })
      );
      srvTower.position.set(deskW * 0.38, 0.91, 0.12);
      deskGroup.add(srvTower);
    }

    // Ergonomic Chair + Seated 3D Human Character
    const chairGroup = new THREE.Group();
    chairGroup.position.set(0, 0, -0.12);
    root.add(chairGroup);

    const chairBase = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.04, 16), darkMetalMat);
    chairBase.position.y = 0.02;
    chairGroup.add(chairBase);
    const chairStem = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.42, 10), darkMetalMat);
    chairStem.position.y = 0.22;
    chairGroup.add(chairStem);
    const chairSeat = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.06, 0.44), darkMetalMat);
    chairSeat.position.y = 0.44;
    chairSeat.castShadow = true;
    chairGroup.add(chairSeat);
    const chairBack = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.56, 0.06), darkMetalMat);
    chairBack.position.set(0, 0.76, -0.20);
    chairBack.castShadow = true;
    chairGroup.add(chairBack);

    // Human Character Rig
    const charGroup = new THREE.Group();
    charGroup.position.set(0, 0.48, 0);
    chairGroup.add(charGroup);

    const shirtMat = new THREE.MeshStandardMaterial({ color: roleColor, roughness: 0.5, metalness: 0.1 });

    for (const side of [-0.11, 0.11]) {
      const thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.068, 0.38, 12), pantsMat);
      thigh.rotation.x = Math.PI / 2;
      thigh.position.set(side, 0.04, 0.16);
      charGroup.add(thigh);

      const shin = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.052, 0.38, 12), pantsMat);
      shin.position.set(side, -0.15, 0.33);
      charGroup.add(shin);

      const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.07, 0.20), shoeMat);
      shoe.position.set(side, -0.35, 0.37);
      charGroup.add(shoe);
    }

    const torsoPivot = new THREE.Group();
    torsoPivot.position.set(0, 0.06, 0);
    charGroup.add(torsoPivot);

    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.48, 0.22), shirtMat);
    torso.position.y = 0.24;
    torso.castShadow = true;
    torsoPivot.add(torso);

    const badge = new THREE.Mesh(new THREE.PlaneGeometry(0.09, 0.12), new THREE.MeshBasicMaterial({ color: 0xf8fafc }));
    badge.position.set(0.09, 0.30, 0.115);
    torsoPivot.add(badge);

    const headPivot = new THREE.Group();
    headPivot.position.set(0, 0.52, 0);
    torsoPivot.add(headPivot);

    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.1, 10), skinMat);
    neck.position.y = 0.03;
    headPivot.add(neck);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.165, 20, 20), skinMat);
    head.position.y = 0.19;
    head.castShadow = true;
    headPivot.add(head);

    const hairMat = new THREE.MeshStandardMaterial({ color: isLead ? 0x1e293b : 0x0f172a, roughness: 0.7 });
    const hair = new THREE.Mesh(new THREE.SphereGeometry(0.172, 18, 14, 0, Math.PI * 2, 0, Math.PI * 0.58), hairMat);
    hair.position.y = 0.20;
    hair.rotation.x = -0.15;
    headPivot.add(hair);

    const eyeMat = new THREE.MeshBasicMaterial({ color: 0x0f172a });
    for (const ex of [-0.055, 0.055]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.02, 8, 8), eyeMat);
      eye.position.set(ex, 0.20, 0.15);
      headPivot.add(eye);
    }

    if (isLead) {
      const crown = new THREE.Mesh(
        new THREE.CylinderGeometry(0.13, 0.11, 0.07, 8),
        new THREE.MeshStandardMaterial({ color: 0xfacc15, metalness: 0.7, roughness: 0.2, emissive: 0xca8a04, emissiveIntensity: 0.3 })
      );
      crown.position.y = 0.37;
      headPivot.add(crown);
    } else if (isExtBot) {
      const visor = new THREE.Mesh(
        new THREE.BoxGeometry(0.24, 0.055, 0.05),
        new THREE.MeshStandardMaterial({ color: roleColor, emissive: roleColor, emissiveIntensity: 0.85 })
      );
      visor.position.set(0, 0.20, 0.155);
      headPivot.add(visor);
    }

    function makeArm(isLeft) {
      const sPivot = new THREE.Group();
      sPivot.position.set(isLeft ? -0.23 : 0.23, 0.43, 0);
      torsoPivot.add(sPivot);

      const upper = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.048, 0.26, 10), shirtMat);
      upper.position.y = -0.13;
      upper.castShadow = true;
      sPivot.add(upper);

      const ePivot = new THREE.Group();
      ePivot.position.y = -0.26;
      sPivot.add(ePivot);

      const forearm = new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.04, 0.25, 10), skinMat);
      forearm.position.y = -0.125;
      forearm.castShadow = true;
      ePivot.add(forearm);

      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.048, 10, 10), skinMat);
      hand.position.y = -0.26;
      ePivot.add(hand);

      return { sPivot, ePivot };
    }

    const leftArm = makeArm(true);
    const rightArm = makeArm(false);

    const beaconMat = new THREE.MeshStandardMaterial({
      color: roleColor,
      emissive: roleColor,
      emissiveIntensity: 0.6,
      roughness: 0.2,
      metalness: 0.5,
    });
    const beacon = new THREE.Mesh(new THREE.OctahedronGeometry(0.13, 0), beaconMat);
    beacon.position.set(0, 1.58, -0.1);
    root.add(beacon);

    const hitBox = new THREE.Mesh(
      new THREE.BoxGeometry(1.6, 1.9, 1.6),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    hitBox.position.set(0, 0.95, 0.2);
    hitBox.userData.roleId = role.id;
    root.add(hitBox);

    const ws = {
      roleId: role.id,
      baseColor: roleColor,
      state: 'IDLE',
      root,
      chairGroup,
      torsoPivot,
      headPivot,
      leftArm,
      rightArm,
      beacon,
      beaconMat,
      ringMat,
      screenMat,
      steamDots,
      hitBox,
      inTrayPos: new THREE.Vector3().setFromMatrixPosition(inTray.matrixWorld),
      phaseOffset: Math.random() * Math.PI * 2,
    };
    workstations.set(role.id, ws);
  }

  DEFAULT_ROLES.forEach(createWorkstation);

  // 3D Animated Document Courier Dossier Model
  const courierGroup = new THREE.Group();
  scene.add(courierGroup);

  const folderMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0284c7, emissiveIntensity: 0.45, roughness: 0.3 });
  const folderCover = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.04, 0.48), folderMat);
  folderCover.castShadow = true;
  courierGroup.add(folderCover);

  const paperMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const paperSheet = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.02, 0.44), paperMat);
  paperSheet.position.y = 0.03;
  courierGroup.add(paperSheet);

  const glowAura = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.18, 0),
    new THREE.MeshBasicMaterial({ color: 0x38bdf8, wireframe: true, transparent: true, opacity: 0.85 })
  );
  glowAura.position.y = 0.16;
  courierGroup.add(glowAura);

  // Document Flight State along the 10-Step Pipeline
  const courierFlight = {
    currentStep: 1,
    targetStep: 2,
    progress: 0,
    speed: 0.35,
    isHovering: false,
    hoverTimer: 0,
  };

  function setCourierTarget(stepNum) {
    courierFlight.currentStep = (stepNum - 1 + 10) % 10 || 10;
    courierFlight.targetStep = stepNum;
    courierFlight.progress = 0;
    courierFlight.isHovering = false;
  }

  // Sync role statuses from live or demo state
  function syncRoles(roles) {
    for (const r of roles) {
      const ws = workstations.get(r.id);
      if (!ws) continue;
      ws.state = r.state || 'IDLE';
      if (ws.state === 'WORKING') {
        ws.ringMat.color.setHex(0x3b82f6);
        ws.ringMat.opacity = 0.55;
        ws.beaconMat.color.setHex(0x38bdf8);
        ws.beaconMat.emissive.setHex(0x2563eb);
        ws.beaconMat.emissiveIntensity = 0.95;
        ws.screenMat.emissive.copy(ws.baseColor);
        ws.screenMat.emissiveIntensity = 0.85;
      } else if (ws.state === 'QUEUED') {
        ws.ringMat.color.setHex(0xf59e0b);
        ws.ringMat.opacity = 0.5;
        ws.beaconMat.color.setHex(0xfbbf24);
        ws.beaconMat.emissive.setHex(0xd97706);
        ws.beaconMat.emissiveIntensity = 0.85;
        ws.screenMat.emissive.setHex(0xf59e0b);
        ws.screenMat.emissiveIntensity = 0.5;
      } else if (ws.state === 'ATTENTION') {
        ws.ringMat.color.setHex(0xeab308);
        ws.ringMat.opacity = 0.65;
        ws.beaconMat.color.setHex(0xfacc15);
        ws.beaconMat.emissive.setHex(0xca8a04);
        ws.beaconMat.emissiveIntensity = 1.0;
        ws.screenMat.emissive.setHex(0xfacc15);
        ws.screenMat.emissiveIntensity = 0.9;
      } else if (ws.state === 'ERROR') {
        ws.ringMat.color.setHex(0xef4444);
        ws.ringMat.opacity = 0.65;
        ws.beaconMat.color.setHex(0xf87171);
        ws.beaconMat.emissive.setHex(0xdc2626);
        ws.beaconMat.emissiveIntensity = 1.0;
        ws.screenMat.emissive.setHex(0xef4444);
        ws.screenMat.emissiveIntensity = 0.8;
      } else {
        ws.ringMat.color.copy(ws.baseColor);
        ws.ringMat.opacity = 0.22;
        ws.beaconMat.color.copy(ws.baseColor);
        ws.beaconMat.emissive.copy(ws.baseColor);
        ws.beaconMat.emissiveIntensity = 0.25;
        ws.screenMat.emissive.copy(ws.baseColor);
        ws.screenMat.emissiveIntensity = 0.22;
      }
    }
  }

  function setPreset(name) {
    if (name === 'iso') {
      camState.goalTheta = 0.68; camState.goalPhi = 0.82; camState.goalRadius = 19.0;
      camState.goalTarget.set(0, 0.8, 0.2);
    } else if (name === 'front') {
      camState.goalTheta = 0.0; camState.goalPhi = 1.12; camState.goalRadius = 16.8;
      camState.goalTarget.set(0, 0.9, 0.6);
    } else {
      camState.goalTheta = 0.0; camState.goalPhi = 0.88; camState.goalRadius = 19.5;
      camState.goalTarget.set(0, 0.9, 0.4);
    }
  }

  function focusRole(roleId) {
    const ws = workstations.get(roleId);
    if (!ws) return;
    const p = ws.root.position;
    camState.goalTarget.set(p.x, 1.0, p.z);
    camState.goalRadius = 7.8;
    camState.goalPhi = 1.02;
    camState.goalTheta = Math.atan2(p.x, p.z + 4.5) * 0.45;
  }

  window.__office3D = { syncRoles, setPreset, focusRole, setCourierTarget };

  // Pointer orbit / zoom / click raycasting
  let isDragging = false, dragMoved = false, prevX = 0, prevY = 0;
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();

  canvas.addEventListener('pointerdown', (e) => {
    isDragging = true; dragMoved = false; prevX = e.clientX; prevY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!isDragging) return;
    const dx = e.clientX - prevX, dy = e.clientY - prevY;
    if (Math.abs(dx) + Math.abs(dy) > 3) dragMoved = true;
    prevX = e.clientX; prevY = e.clientY;
    camState.goalTheta -= dx * 0.0065;
    camState.goalPhi = Math.max(0.35, Math.min(1.42, camState.goalPhi - dy * 0.0055));
  });
  canvas.addEventListener('pointerup', (e) => {
    isDragging = false;
    if (!dragMoved) {
      const rect = canvas.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const targets = Array.from(workstations.values()).map(w => w.hitBox);
      const hits = raycaster.intersectObjects(targets, false);
      if (hits.length && hits[0].object.userData.roleId) {
        selectRole(hits[0].object.userData.roleId, true);
      }
    }
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    camState.goalRadius = Math.max(5.5, Math.min(28, camState.goalRadius + e.deltaY * 0.01));
  }, { passive: false });

  function resize() {
    const w = wrap.clientWidth || 800, h = wrap.clientHeight || 560;
    if (canvas.width !== w || canvas.height !== h) {
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
  }
  window.addEventListener('resize', resize);
  resize();

  const projVec = new THREE.Vector3();
  const clock = new THREE.Clock();

  function animate() {
    requestAnimationFrame(animate);
    resize();
    const delta = clock.getDelta();
    const t = clock.getElapsedTime();

    // Procedural terminal code stream update
    updateTerminalTexture(t);

    // Smooth camera interpolation
    camState.theta += (camState.goalTheta - camState.theta) * 0.09;
    camState.phi += (camState.goalPhi - camState.phi) * 0.09;
    camState.radius += (camState.goalRadius - camState.radius) * 0.09;
    camState.target.lerp(camState.goalTarget, 0.09);

    camera.position.x = camState.target.x + camState.radius * Math.sin(camState.phi) * Math.sin(camState.theta);
    camera.position.y = camState.target.y + camState.radius * Math.cos(camState.phi);
    camera.position.z = camState.target.z + camState.radius * Math.sin(camState.phi) * Math.cos(camState.theta);
    camera.lookAt(camState.target);

    // Animate floor pulses between companion bots and pipeline workstations
    for (const lnk of companionLinks) {
      const ws = workstations.get(lnk.roleId);
      const active = ws && (ws.state === 'WORKING' || ws.state === 'QUEUED');
      const speed = active ? 1.4 : 0.35;
      const u = (t * speed) % 1;
      lnk.pulse.position.x = lnk.posA[0] + (lnk.posB[0] - lnk.posA[0]) * u;
      lnk.pulse.position.z = lnk.posA[2] + (lnk.posB[2] - lnk.posA[2]) * u;
      lnk.pulse.scale.setScalar(active ? 1.35 : 0.75);
      lnk.mat.opacity = active ? 0.85 : 0.28;
    }

    // 3D Document Courier Flight Animation along the 10-step pipeline
    const curStepObj = PIPELINE_STEPS[courierFlight.currentStep - 1] || PIPELINE_STEPS[0];
    const targetStepObj = PIPELINE_STEPS[courierFlight.targetStep - 1] || PIPELINE_STEPS[1];
    const wsFrom = workstations.get(curStepObj.roleId);
    const wsTo = workstations.get(targetStepObj.roleId);

    if (wsFrom && wsTo) {
      const pFrom = wsFrom.root.position;
      const pTo = wsTo.root.position;

      if (courierFlight.isHovering) {
        courierFlight.hoverTimer += delta;
        courierGroup.position.set(pTo.x, 0.95 + Math.sin(t * 3.5) * 0.04, pTo.z + 0.45);
        courierGroup.rotation.y = t * 1.5;
        glowAura.rotation.y = t * 3.0;

        // Auto advance in walkthrough mode or demo mode
        const advanceInterval = walkthroughMode ? 2.8 : 3.6;
        if (courierFlight.hoverTimer > advanceInterval) {
          courierFlight.hoverTimer = 0;
          courierFlight.isHovering = false;
          courierFlight.currentStep = courierFlight.targetStep;
          courierFlight.targetStep = (courierFlight.targetStep % 10) + 1;
          if (walkthroughMode) {
            walkthroughStep = courierFlight.targetStep;
            renderPipelineRibbon();
            focusRole(PIPELINE_STEPS[walkthroughStep - 1].roleId);
          }
        }
      } else {
        courierFlight.progress += delta * (walkthroughMode ? 0.85 : 0.65);
        const u = Math.min(1.0, courierFlight.progress);
        const midX = (pFrom.x + pTo.x) * 0.5;
        const midZ = (pFrom.z + pTo.z) * 0.5;
        const arcY = 0.9 + Math.sin(u * Math.PI) * 2.2;

        courierGroup.position.x = pFrom.x + (pTo.x - pFrom.x) * u;
        courierGroup.position.z = (pFrom.z + 0.45) + ((pTo.z + 0.45) - (pFrom.z + 0.45)) * u;
        courierGroup.position.y = arcY;

        // Bank folder in flight direction
        courierGroup.rotation.y = Math.atan2(pTo.x - pFrom.x, pTo.z - pFrom.z) + Math.sin(t * 5) * 0.2;
        courierGroup.rotation.z = Math.sin(u * Math.PI) * 0.35;
        glowAura.rotation.x = t * 4;
        glowAura.rotation.y = t * 4;

        if (u >= 1.0) {
          courierFlight.isHovering = true;
          courierFlight.hoverTimer = 0;
          // Document arrival ripple wave on destination desk
          wsTo.ringMat.opacity = 0.9;
        }
      }
    }

    // Animate each 3D human character according to its live Role state
    const w = wrap.clientWidth, h = wrap.clientHeight;
    workstations.forEach((ws) => {
      const p = t + ws.phaseOffset;
      ws.beacon.rotation.y = t * 1.8;

      // Animate Coffee Steam
      ws.steamDots.forEach((s) => {
        s.mesh.position.y = ((t * s.speed + s.offset) % 0.35);
        s.mesh.position.x = Math.sin(t * 2 + s.offset) * 0.02;
        s.mesh.scale.setScalar(1 + s.mesh.position.y * 3.5);
      });

      if (ws.state === 'WORKING' || ws.state === 'ATTENTION') {
        ws.chairGroup.rotation.y = Math.sin(p * 1.2) * 0.04;
        ws.torsoPivot.rotation.x = 0.22 + Math.sin(p * 4) * 0.025;
        ws.headPivot.rotation.y = Math.sin(p * 2.2) * 0.22;
        ws.headPivot.rotation.x = 0.08 + Math.sin(p * 5) * 0.04;

        ws.leftArm.sPivot.rotation.x = -0.78 + Math.sin(p * 15) * 0.08;
        ws.leftArm.sPivot.rotation.z = 0.12;
        ws.leftArm.ePivot.rotation.x = -0.82 + Math.cos(p * 15) * 0.14;

        ws.rightArm.sPivot.rotation.x = -0.78 + Math.cos(p * 15) * 0.08;
        ws.rightArm.sPivot.rotation.z = -0.12;
        ws.rightArm.ePivot.rotation.x = -0.82 + Math.sin(p * 15) * 0.14;

        ws.beacon.position.y = 1.62 + Math.sin(p * 4.5) * 0.06;
      } else if (ws.state === 'QUEUED') {
        ws.chairGroup.rotation.y = Math.sin(p * 1.5) * 0.08;
        ws.torsoPivot.rotation.x = 0.06;
        ws.headPivot.rotation.y = Math.sin(p * 1.8) * 0.32;
        ws.headPivot.rotation.x = -0.08;

        ws.leftArm.sPivot.rotation.x = -0.65;
        ws.leftArm.sPivot.rotation.z = 0.1;
        ws.leftArm.ePivot.rotation.x = -0.75 + Math.sin(p * 6) * 0.08;

        ws.rightArm.sPivot.rotation.x = -2.45 + Math.sin(p * 5) * 0.12;
        ws.rightArm.sPivot.rotation.z = -0.25 + Math.cos(p * 5) * 0.12;
        ws.rightArm.ePivot.rotation.x = -0.35;

        ws.beacon.position.y = 1.64 + Math.abs(Math.sin(p * 3.5)) * 0.1;
      } else if (ws.state === 'ERROR') {
        ws.torsoPivot.rotation.x = 0.32;
        ws.headPivot.rotation.x = 0.35;
        ws.headPivot.rotation.y = Math.sin(p * 2) * 0.08;
        ws.leftArm.sPivot.rotation.x = -0.4;
        ws.leftArm.ePivot.rotation.x = -0.4;
        ws.rightArm.sPivot.rotation.x = -0.4;
        ws.rightArm.ePivot.rotation.x = -0.4;
        ws.beacon.position.y = 1.58 + Math.sin(p * 8) * 0.05;
      } else {
        ws.chairGroup.rotation.y = Math.sin(p * 0.7) * 0.16;
        ws.torsoPivot.rotation.x = -0.06 + Math.sin(p * 1.8) * 0.025;
        ws.headPivot.rotation.y = Math.sin(p * 0.9) * 0.18;
        ws.headPivot.rotation.x = Math.sin(p * 1.5) * 0.04;

        ws.leftArm.sPivot.rotation.x = -0.32;
        ws.leftArm.sPivot.rotation.z = 0.14;
        ws.leftArm.ePivot.rotation.x = -0.85;

        ws.rightArm.sPivot.rotation.x = -0.32;
        ws.rightArm.sPivot.rotation.z = -0.14;
        ws.rightArm.ePivot.rotation.x = -0.85;

        ws.beacon.position.y = 1.55 + Math.sin(p * 2) * 0.04;
      }

      // Project 3D beacon position to 2D floating HTML badge
      const lbl = document.getElementById('lbl-' + ws.roleId);
      if (lbl) {
        ws.beacon.getWorldPosition(projVec);
        projVec.y += 0.22;
        projVec.project(camera);
        if (projVec.z > 1) {
          lbl.style.display = 'none';
        } else {
          lbl.style.display = 'block';
          const sx = (projVec.x * 0.5 + 0.5) * w;
          const sy = (-projVec.y * 0.5 + 0.5) * h;
          lbl.style.left = sx.toFixed(1) + 'px';
          lbl.style.top = sy.toFixed(1) + 'px';
        }
      }
    });

    renderer.render(scene, camera);
  }

  const initRoles = getActiveRoles();
  renderRoleUI(initRoles);
  syncRoles(initRoles);
  animate();
})();

async function tick(){
 let s; try{s=await (await fetch('/api/state',{cache:'no-store'})).json()}catch(e){document.getElementById('meta').textContent='mất kết nối tới bot dashboard';return}
 liveState = s;
 const ab = s.companions?.authBot;
 const tb = s.companions?.trelloBot;
 const extStatus = ' &middot; auth-bot: ' + (ab?.daemonOnline ? '<span class="pill ok">:3888 ONLINE</span>' : '<span class="mute">CLI/Ext (' + (ab?.accountsCount || 0) + ' TK)</span>') +
   ' &middot; trello-bot: ' + (tb?.daemonOnline ? '<span class="pill ok">:3000 ONLINE</span>' : '<span class="mute">' + (tb?.trackedCards || 0) + ' thẻ</span>');
 document.getElementById('meta').innerHTML='cập nhật '+t(s.generatedAt)+' &middot; profile AI <b>'+esc(s.profile)+'</b> &middot; PACX LOCK: <code>'+esc(s.lock)+'</code> &middot; watch: '+(s.watch?(s.watch.alive?'<span class="pill ok">đang chạy</span>':'<span class="pill bad">đã dừng</span>')+' lượt cuối '+t(s.watch.lastTick):'<span class="mute">không chạy</span>')+extStatus;
 const active=s.tasks.filter(x=>x.running>0).length;
 document.getElementById('kpis').innerHTML=[['Sub agent đang chạy',s.running.filter(r=>r.status==='RUNNING').length],['Đang chờ slot',s.running.filter(r=>r.status==='QUEUED').length],['Task đang hoạt động',active],['Chờ anh xử lý',s.pending.length],['Tổng task',s.tasks.length],['Chi phí Claude (USD)',s.totalCost.toFixed(2)]].map(([a,b])=>'<div class="kpi"><span class="mute">'+a+'</span><b>'+b+'</b></div>').join('');
 const rolesNow = getActiveRoles();
 renderRoleUI(rolesNow);
 if (window.__office3D) window.__office3D.syncRoles(rolesNow);
 document.getElementById('running').innerHTML=s.running.length?'<table><tr><th>Task</th><th>Role</th><th>Việc đang làm</th><th>Job</th><th>AI / model</th><th>Slot</th><th>PID</th><th>Đã chạy</th><th>Tiến trình</th></tr>'+s.running.sort((a,b)=>String(a.task).localeCompare(String(b.task))).map(r=>'<tr><td><b>#'+esc(r.task)+'</b></td><td><span class="pill run">'+esc(r.role||'-')+'</span></td><td>'+esc(r.label)+'</td><td><code>'+esc(r.key)+'</code></td><td>'+esc(r.ai)+'</td><td>'+esc(r.slot)+'</td><td>'+(r.pid||'-')+'</td><td>'+dur(r.elapsedSec)+'</td><td>'+(r.status==='QUEUED'?'<span class="pill warn">chờ slot</span>':r.alive===false?'<span class="pill bad">đã chết (mồ côi)</span>':'<span class="pill run"><span class="dot" style="background:currentColor"></span>đang chạy</span>')+'</td></tr>').join('')+'</table>':'<div class="empty">Không có sub agent nào đang chạy. (Bấm nút <b>"🎬 Giả lập làm việc (Demo)"</b> hoặc <b>"▶ Diễn Hoạ Chuyển Giao"</b> ở khung 3D phía trên để xem các Role làm việc và chuyển giao tài liệu).</div>';
 document.getElementById('slots').innerHTML=s.slots.map(x=>'<div class="slot"><span class="pill '+(x.busy?'run':'ok')+'">'+esc(x.name)+'</span> '+(x.busy?'<div class="mute" style="margin-top:4px">'+esc(x.by||'đang giữ')+'</div>':'<span class="mute">rảnh</span>')+'</div>').join('');
 document.getElementById('sessions').innerHTML=s.sessions.length?'<span class="mute">Phiên bot đang giữ task: </span>'+s.sessions.map(x=>'<span class="pill '+(x.alive?'run':'bad')+'">#'+esc(x.task)+' pid '+x.pid+(x.alive?'':' (đã dừng)')+'</span>').join(' '):'<span class="mute">Không có phiên bot nào đang giữ task.</span>';
 document.getElementById('pending').innerHTML=s.pending.length?'<table><tr><th>Task</th><th>Trạng thái</th><th>Việc cần làm</th><th>Lệnh</th><th>Chi tiết</th></tr>'+s.pending.map(p=>'<tr><td><b>#'+esc(p.task)+'</b></td><td><span class="pill '+cls(p.stage)+'">'+esc(p.stage)+'</span></td><td>'+esc(p.what)+'</td><td>'+(p.cmd?'<code>'+esc(p.cmd)+'</code>':'-')+'</td><td class="mute">'+esc(p.message)+'</td></tr>').join('')+'</table>':'<div class="empty">Không có việc nào chờ anh.</div>';
 document.getElementById('tasks').innerHTML=s.tasks.length?'<table><tr><th>Task</th><th>Site</th><th>Trạng thái</th><th>Tiến độ job</th><th>Vòng</th><th>AI</th><th>Chi phí</th><th>Cập nhật</th><th>Ghi chú</th></tr>'+s.tasks.map(x=>'<tr><td><details><summary><b>#'+esc(x.id)+'</b></summary><table>'+x.jobs.map(j=>'<tr><td><code>'+esc(j.key)+'</code></td><td>'+esc(j.label)+'</td><td><span class="pill '+cls(j.status)+'">'+esc(j.status)+'</span></td><td>'+esc(j.ai)+'</td><td>'+dur(j.durSec)+'</td></tr>').join('')+'</table></details></td><td>'+esc(x.site)+'</td><td><span class="pill '+cls(x.stage)+'">'+esc(x.stage)+'</span></td><td><div class="bar"><i style="width:'+(x.total?Math.round(x.done/x.total*100):0)+'%"></i></div><span class="mute">'+x.done+'/'+x.total+(x.running?' &middot; '+x.running+' đang chạy':'')+'</span></td><td>'+x.round+'</td><td>'+esc(x.profile)+'</td><td>'+x.cost.toFixed(2)+'</td><td class="mute">'+t(x.updatedAt)+'</td><td class="mute">'+esc(x.message)+'</td></tr>').join('')+'</table>':'<div class="empty">Chưa có task nào.</div>';
 document.getElementById('log').textContent=s.logTail.join('\\n');
}
tick();setInterval(tick,${refresh * 1000});
</script></body></html>`;

export function startDashboard(ctx, port, refreshSeconds = 3) {
  refreshCompanionBots();
  const timer = setInterval(refreshCompanionBots, Math.max(2000, refreshSeconds * 1000));
  timer.unref?.();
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
  srv.on('close', () => clearInterval(timer));
  srv.listen(port, '127.0.0.1');
  return srv;
}
