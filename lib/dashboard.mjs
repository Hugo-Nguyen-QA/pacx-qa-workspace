/**
 * Live dashboard & Dynamic 3D AI Office: http://127.0.0.1:<port> (local only).
 *
 * Architecture (10 separated layers):
 * 1. Project Discovery & Integration Adapters (./adapters.mjs)
 * 2. Dynamic Agent Registry & 11-State Engine (./state-engine.mjs)
 * 3. Dynamic Workflow Reconstruction & 3D Organization Layout Generator (./workflow-engine.mjs)
 * 4. Normalized Event Ingestion & SSE Stream (./events.mjs)
 * 5. Dynamic Three.js 3D Isometric Virtual Office Client (/office3d.js)
 * 6. 2D Task Room & Desk Floor View (/office.js + /office.css)
 *
 * The backend event/state layer is the single source of truth; the 3D scene never invents or hardcodes state.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { activityOfJob } from './activity.mjs';
import { taskProgress, stageAverages, ribbonStepOf, STAGES } from './progress.mjs';
import {
  readOrchestratorTelemetry,
  readPacxWorkspaceTelemetry,
  readAuthBotTelemetry,
  readTrelloBotTelemetry,
  readDevWatchTelemetry,
  buildTelemetryAudit,
  refreshDaemonProbes,
} from './adapters.mjs';
import { advise, logDecision, readTaskEvidence } from './decide.mjs';
import { evaluateAutoGate, shadowStats, DEFAULT_AUTO_GATE } from './auto-gate.mjs';
import { readQuestions, pendingAnswers } from './questions.mjs';
import { buildAgentRegistry } from './state-engine.mjs';
import { buildWorkflows, generate3DOrganization } from './workflow-engine.mjs';
import { ingestTelemetryEvents, getOrderedEvents, subscribeEventStream, broadcastStateSnapshot } from './events.mjs';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), 'web');
const readJsonSafe = (p, d = null) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };

/** Legacy role metadata kept exported for backward compatibility with 2D floor & existing callers. */
export const ROLES = [
  { id: 'hugo', name: 'QA Lead (Hugo)', short: 'QA Lead', dept: 'Command & Release Gates', desc: 'Duyệt Gate 2, Gate 5, xử lý Review Fail & quyết định Release sản phẩm', color: '#eab308', icon: '👑', pos: [0, 0, 4.4], rotY: Math.PI },
  { id: 'trellobot', name: 'Trello-Claude Bot', short: 'Trello Bot', dept: 's:\\trello-claude-bot (:3000)', desc: 'Đồng bộ thẻ Trello (Done Dev → Internal QA), kích hoạt /qa-run, giữ nhịp 45p UAT Delay & báo Discord', color: '#0284c7', icon: '📋', pos: [-6.8, 0, 3.1], rotY: Math.PI * 0.62, isExternalBot: true },
  { id: 'planner', name: 'Planner & Scanner', short: 'Planner', dept: 'Intake & Retest Plan', desc: 'Quét task dở, kiểm Gate 1, đọc card Trello, chia module & lập kế hoạch retest', color: '#38bdf8', icon: '🧭', pos: [-6.2, 0, 0.1], rotY: Math.PI * 0.72 },
  { id: 'analyst', name: 'Code Analyst', short: 'Analyst', dept: 'Source Investigation', desc: 'Đọc source code phân tích từng module & gộp tài liệu phân tích kỹ thuật', color: '#818cf8', icon: '🔬', pos: [-4.5, 0, -2.5], rotY: Math.PI * 0.84 },
  { id: 'designer', name: 'Test Designer', short: 'Designer', dept: 'Test Case Architecture', desc: 'Viết bộ test case (valid, special, related, api), chia lane & sửa theo review', color: '#c084fc', icon: '✍️', pos: [-1.7, 0, -4.0], rotY: Math.PI * 0.95 },
  { id: 'reviewer', name: 'Independent Reviewer', short: 'Reviewer', dept: 'Quality Gatekeeper', desc: 'Soát độc lập bộ test case (Section 2) & kết quả chạy + bằng chứng (Section 3)', color: '#2dd4bf', icon: '🛡️', pos: [1.7, 0, -4.0], rotY: -Math.PI * 0.95 },
  { id: 'executor', name: 'Test Executor', short: 'Executor', dept: 'Staging Browser & PW', desc: 'Chạy test trên Staging (Chrome & Playwright lane), phối hợp cùng pacx-auth-bot', color: '#34d399', icon: '🚀', pos: [4.5, 0, -2.5], rotY: -Math.PI * 0.84 },
  { id: 'auditor', name: 'Bug & Auditor', short: 'Auditor', dept: 'Defect & Release Audit', desc: 'Soạn bug report cho các case Fail, tổng hợp Audit & đề xuất Release Gate', color: '#fb7185', icon: '🐞', pos: [6.2, 0, 0.1], rotY: -Math.PI * 0.72 },
  { id: 'authbot', name: 'PACX Auth & Payment Bot', short: 'Auth Bot', dept: 's:\\pacx-auth-bot (:3888)', desc: 'Cấp mã 2FA TOTP từ https://2fa-cloud-vault.vercel.app/, đăng nhập Staging/Playwright, điền thẻ Stripe/Xendit', color: '#10b981', icon: '🔐', pos: [6.8, 0, 3.1], rotY: -Math.PI * 0.62, isExternalBot: true },
  { id: 'scribe', name: 'State & Doc Scribe', short: 'Scribe', dept: 'Sheet, Docs & Workspace Lock', desc: 'Ghi Google Sheet, đưa kết quả lên Drive, cập nhật Google Doc & giữ PACX LOCK', color: '#fb923c', icon: '📑', pos: [0, 0, -0.4], rotY: Math.PI },
];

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

export function readCompanionDiskInfo(HERE, cfg, authBotTelemetry, trelloBotTelemetry) {
  const authRoot = cfg?.authBot?.root || 'S:\\pacx-auth-bot';
  const trelloRoot = process.env.PACX_BOT_TRELLOBOT || 'S:\\trello-claude-bot';

  const matrix = readJsonSafe(path.join(authRoot, 'reports', 'latest-matrix.json'));
  const smoke = readJsonSafe(path.join(authRoot, 'reports', 'latest-smoke.json'));
  const gate1Shadow = readJsonSafe(path.join(trelloRoot, 'data', 'gate1-shadow.json'), []);
  const intel = readJsonSafe(path.join(authRoot, 'reports', 'gateway-intel.json'));
  const siteGateways = readJsonSafe(path.join(authRoot, 'data', 'site-gateways.json'), {});
  const accountsCheck = readJsonSafe(path.join(authRoot, 'reports', 'accounts-check.json'));
  const commitSmoke = readJsonSafe(path.join(trelloRoot, 'data', 'commit-smoke.json'));
  const briefs = readJsonSafe(path.join(trelloRoot, 'data', 'card-briefs.json'), {});

  const reports = {
    authMatrix: matrix ? {
      generatedAt: matrix.endedAt || matrix.generatedAt || null, overall: matrix.overall || null, counts: matrix.counts || null, gaps: matrix.gaps || [],
      cells: (matrix.results || []).map((r) => ({ site: r.site, flow: r.flow, status: r.status, reason: String(r.reason || '').slice(0, 200), gateway: r.gateway || '', account: r.account || '', sec: Math.round((r.durationMs || 0) / 1000) })),
    } : null,
    authSmoke: smoke ? {
      generatedAt: smoke.endedAt || null, overall: smoke.overall || null, counts: smoke.counts || null,
      cells: (smoke.results || []).map((r) => ({ site: r.site, flow: r.flow, status: r.status, reason: String(r.reason || '').slice(0, 200), sec: Math.round((r.durationMs || 0) / 1000) })),
    } : null,
    gate1Shadow: (Array.isArray(gate1Shadow) ? gate1Shadow : []).slice(0, 20).map((g) => ({ at: g.at, name: String(g.name || '').slice(0, 100), wouldMove: Boolean(g.wouldMove), blockers: (g.blockers || []).slice(0, 4) })),
    gatewayIntel: intel ? {
      checkedAt: intel.checkedAt || null,
      gateways: Object.fromEntries(['stripe', 'xendit'].map((g) => [g, intel[g] ? { status: intel[g].status, pageUpdatedAt: intel[g].pageUpdatedAt || null, notInDocs: (intel[g].notInDocs || []).length, newInDocs: (intel[g].newInDocs || []).length, error: intel[g].error || '' } : null])),
    } : null,
    siteGateways,
    accountsCheck: accountsCheck ? { checkedAt: accountsCheck.checkedAt, missing: accountsCheck.missing || [], sites: accountsCheck.sites || {} } : null,
    commitSmoke: commitSmoke ? {
      head: commitSmoke.head || null, branch: commitSmoke.branch || 'staging', lastCheckedAt: commitSmoke.lastCheckedAt || null, lastError: commitSmoke.lastError || '',
      running: commitSmoke.running || null,
      runs: (commitSmoke.runs || []).slice(0, 12).map((r) => ({
        sha: String(r.sha || '').slice(0, 9), subject: String(r.subject || '').slice(0, 120), author: r.author || '', at: r.at || r.endedAt || r.startedAt || null, cards: r.cards || [],
        commits: r.commitCount || 1, overall: r.overall || null, counts: r.counts || null, flows: r.flows || '', regression: r.regression || null,
        fails: (r.results || []).filter((x) => x.status !== 'PASS').slice(0, 8).map((x) => ({ site: x.site, flow: x.flow, status: x.status, reason: String(x.reason || '').slice(0, 160) })),
      })),
    } : null,
    cardBriefs: Object.values(briefs || {}).sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))).slice(0, 20)
      .map((b) => ({ taskId: b.taskId, name: String(b.name || '').slice(0, 100), list: b.list || '', sites: b.sites || [], acCount: (b.acceptance || []).length, links: (b.links || []).length, branch: b.branch || '', touchesAuthPayment: Boolean(b.touchesAuthPayment), updatedAt: b.updatedAt || null })),
  };

  return {
    reports,
    authBot: {
      root: authRoot,
      vaultUrl: 'https://2fa-cloud-vault.vercel.app/',
      daemonOnline: Boolean(authBotTelemetry?.daemonOnline),
      uptimeSec: authBotTelemetry?.uptimeSec ?? null,
      accountsCount: authBotTelemetry?.accountsCount || 0,
      preflights: authBotTelemetry?.preflights || [],
    },
    trelloBot: {
      root: trelloRoot,
      daemonOnline: Boolean(trelloBotTelemetry?.daemonOnline),
      uptimeSec: trelloBotTelemetry?.uptimeSec ?? null,
      scanning: Boolean(trelloBotTelemetry?.scanning),
      inFlightCount: trelloBotTelemetry?.inFlightCount || 0,
      pendingUatCount: trelloBotTelemetry?.pendingUatCount || 0,
      trackedCards: trelloBotTelemetry?.trackedCards || 0,
      totalRuns: trelloBotTelemetry?.totalRuns || 0,
      debounceCount: trelloBotTelemetry?.debounceCount || 0,
    },
  };
}

export function buildState({ HERE: botRoot, RUN: runDir, cfg, listTasks, readPacxLock, pidAlive, profileName, act }) {
  const HERE = runDir || botRoot; // runtime data directory (respects PACX_BOT_HOME in isolated self-tests)
  const RUN = HERE;
  const ROOT = botRoot || HERE;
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

  // --- Phase 3: Provider-Independent Integration Adapters ---
  const isIsolatedTest = Boolean(process.env.PACX_BOT_HOME) && path.resolve(HERE) !== path.resolve(ROOT);
  const orchestrator = readOrchestratorTelemetry({
    botRoot: ROOT,
    runDir: HERE,
    cfg,
    listTasks,
    readPacxLock,
    pidAlive,
    profileName,
  });
  const dismissedSet = new Set((orchestrator.dismissedIds || []).map(String));
  const pacxWorkspace = readPacxWorkspaceTelemetry(cfg?.pacxRoot || 'S:\\JOB\\PACX\\PACX', isIsolatedTest);
  const authBotTelemetry = readAuthBotTelemetry(HERE, cfg);
  const trelloBotTelemetry = readTrelloBotTelemetry();
  const devWatchTelemetry = readDevWatchTelemetry();

  const companions = readCompanionDiskInfo(HERE, cfg, authBotTelemetry, trelloBotTelemetry);

  const pending = tasks
    .filter((t) => !dismissedSet.has(String(t.id)) && !['CLOSED', 'DONE'].includes(String(t.stage || '').toUpperCase()) && HUGO[t.stage])
    .map((t) => { const [what, cmd] = HUGO[t.stage](t.id); return { task: t.id, stage: t.stage, what, cmd, message: t.message || '' }; });

  // If no state/<id>.json exists for open tasks discovered in S:\JOB\PACX\PACX\project\knowledge\task-index.md (in live mode),
  // surface those open tasks in pending so Hugo's gates are always accurate.
  const stateTaskIds = new Set(tasks.map((t) => String(t.id)));
  for (const row of pacxWorkspace.indexTasks || []) {
    if (stateTaskIds.has(String(row.id)) || dismissedSet.has(String(row.id)) || row.normalizedStage === 'CLOSED') continue;
    if (HUGO[row.normalizedStage]) {
      const [what, cmd] = HUGO[row.normalizedStage](row.id);
      pending.push({
        task: row.id,
        stage: row.normalizedStage,
        what,
        cmd,
        message: `${row.feature || ''} (${row.casesSummary || row.rawState || 'từ task-index.md'})`,
      });
    }
  }

  const pacxRootDir = cfg?.pacxRoot || 'S:\JOB\PACX\PACX';
  const pacxReportDir = (id) => path.join(pacxRootDir, 'outputs', 'reports', id);
  const pacxBugsDir = (id) => path.join(pacxRootDir, 'outputs', 'bugs', id);
  // Proposed decision per waiting item, from live smoke / gateway / commit evidence (proposal only: gates stay Hugo's)
  for (const p of pending) {
    const site = tasks.find((t) => String(t.id) === String(p.task))?.site || (pacxWorkspace.indexTasks || []).find((r) => String(r.id) === String(p.task))?.site;
    try {
      p.advice = advise(p, companions.reports, { site, evidence: readTaskEvidence(pacxReportDir(String(p.task))) });
      p.questions = readQuestions(pacxReportDir(String(p.task))).slice(0, 30).map((q) => ({ file: q.file, line: q.lineNo, q: q.q, assumption: q.assumption, cases: q.cases, answered: q.answered, answer: q.answer }));
      p.pendingAnswers = pendingAnswers(pacxReportDir(String(p.task))).length;
      p.autoGate = evaluateAutoGate(p, p.advice, { reports: companions.reports, reportDir: pacxReportDir, bugsDir: pacxBugsDir, policy: cfg?.autoGate, nowMs: now });
      logDecision(RUN, p, p.advice, undefined, p.autoGate.eligible ? p.autoGate : null);
    } catch { /* advice is optional */ }
  }

  const taskRows = tasks
    .filter((t) => !dismissedSet.has(String(t.id)))
    .map((t) => {
      const js = Object.entries(t.jobs || {}).map(([key, j]) => ({
        key, role: roleOfJob(key), label: jobLabel(key), status: j.status, ai: j.ai || '-', startedAt: j.startedAt, endedAt: j.endedAt,
        durSec: j.startedAt ? Math.round(((j.endedAt ? Date.parse(j.endedAt) : now) - Date.parse(j.startedAt)) / 1000) : null,
      }));
      const last = js.map((j) => j.endedAt || j.startedAt).filter(Boolean).sort().at(-1) || t.startedAt;
      return {
        id: t.id, site: t.site, profile: t.profile || orchestrator.profileName, round: t.retestRound || 1, stage: t.stage, message: String(t.message || '').split(/\r?\n/)[0],
        done: js.filter((j) => j.status === 'DONE').length, total: js.length, running: js.filter((j) => j.status === 'RUNNING').length,
        cost: t.cost?.usd || 0, costByKind: t.cost?.byKind || {}, updatedAt: last, jobs: js,
      };
    }).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));

  // One entry per running/queued subagent with live transcript tail
  const logsDir = path.join(RUN, 'logs');
  const agents = running.map((r) => ({ ...r, activity: r.status === 'RUNNING' ? activityOfJob(logsDir, r.task, r.key, r.ai) : null }));

  // Per-task progress for the 2D floor view (/office.js)
  const hasGate = (id, n) => fs.existsSync(path.join(RUN, 'gates', `${id}.${n}`));
  const avg = stageAverages(tasks, hasGate);
  const rawById = Object.fromEntries(tasks.map((t) => [String(t.id), t]));
  const stepTasks = {};
  for (const row of taskRows) {
    row.progress = taskProgress(rawById[String(row.id)], hasGate, avg, now);
    row.startedAt = rawById[String(row.id)].startedAt || null;
    row.recentDone = row.jobs.filter((j) => j.status === 'DONE' && j.endedAt).sort((a, b) => String(b.endedAt).localeCompare(String(a.endedAt))).slice(0, 5)
      .map((j) => ({ key: j.key, label: j.label, role: j.role, durSec: j.durSec, ai: j.ai }));
    if (['CLOSED', 'DONE'].includes(row.stage) || String(row.id).startsWith('_')) continue;
    const step = ribbonStepOf(row.progress);
    const curStage = [...row.progress.stages, ...row.progress.rounds.flatMap((x) => x.stages)].find((x) => x.key === row.progress.current);
    if (step) (stepTasks[step] ||= []).push({ id: row.id, status: curStage?.status || 'pending' });
  }

  // --- Phase 2 & 4: Dynamic Agent Registry & 11-State Engine ---
  const agentRegistry = buildAgentRegistry({
    orchestrator,
    pacxWorkspace,
    authBot: authBotTelemetry,
    trelloBot: trelloBotTelemetry,
    devWatch: devWatchTelemetry,
    pendingGates: pending,
    jobLabelFn: jobLabel,
    nowMs: now,
  });

  // --- Phase 2 & 5: Dynamic Workflow Reconstruction & 3D Organization Generator ---
  const { workflows, connections } = buildWorkflows({
    orchestrator,
    pacxWorkspace,
    authBot: authBotTelemetry,
    trelloBot: trelloBotTelemetry,
    devWatch: devWatchTelemetry,
    taskRows,
    agentRegistry,
    nowMs: now,
  });

  const officeLayout = generate3DOrganization({
    agentRegistry,
    workflows,
    connections,
  });

  // --- Phase 3 & 7: Normalized Event Ingestion & Telemetry Audit ---
  const telemetryAudit = buildTelemetryAudit({
    orchestrator,
    pacxWorkspace,
    authBot: authBotTelemetry,
    trelloBot: trelloBotTelemetry,
    devWatch: devWatchTelemetry,
  });

  const events = ingestTelemetryEvents({
    orchestrator,
    pacxWorkspace,
    authBot: authBotTelemetry,
    trelloBot: trelloBotTelemetry,
    devWatch: devWatchTelemetry,
    agentRegistry,
    workflows,
  });

  let logTail = [];
  try { logTail = fs.readFileSync(path.join(HERE, 'logs', 'bot.log'), 'utf8').trim().split(/\r?\n/).slice(-40).reverse(); } catch {}

  return {
    generatedAt: new Date(now).toISOString(),
    profile: orchestrator.profileName,
    aiConfig: {
      profile: orchestrator.profileName,
      profiles: Object.keys(orchestrator.aiCfg?.profiles || {}),
      localProfile: orchestrator.aiLocal?.profile || null,
      localAssign: orchestrator.aiLocal?.assign || {},
      profileAssign: orchestrator.aiCfg?.profiles?.[orchestrator.profileName]?.assign || {},
    },
    lock: readPacxLock().line,
    watch,
    running,
    slots,
    sessions,
    pending,
    autoGate: (() => {
      const policy = { ...DEFAULT_AUTO_GATE, ...(cfg?.autoGate || {}) };
      let decisions = [];
      try { decisions = JSON.parse(fs.readFileSync(path.join(RUN, 'decisions.json'), 'utf8')); } catch { /* none yet */ }
      return { mode: policy.mode, gates: policy.gates, maxMatrixAgeHours: policy.maxMatrixAgeHours, stats: shadowStats(decisions, (id, f) => fs.existsSync(path.join(RUN, 'gates', `${id}.${f}`))) };
    })(),
    companions,
    reports: companions.reports,
    agents,
    stepTasks,
    stageDefs: STAGES.map((x) => ({ key: x.key, name: x.name, role: x.role })),
    canAct: typeof act === 'function',
    tasks: taskRows,
    totalCost: +taskRows.reduce((s, t) => s + t.cost, 0).toFixed(2),
    logTail,
    // Dynamic 3D AI Office & Real-Time Telemetry Payloads
    agentRegistry,
    workflows,
    officeLayout,
    events: events.slice(0, 120),
    telemetryAudit,
  };
}

const PAGE = (refresh) => `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>PACX Dynamic 3D AI Office — Autonomous Workforce</title><link rel="stylesheet" href="/office.css"><style>
:root{--bg:#f6f7f9;--card:#fff;--ink:#16181d;--mute:#5d6470;--line:#e2e5ea;--ok:#127a3e;--okbg:#e3f5ea;--run:#1d4ed8;--runbg:#e3ebff;--warn:#9a5b00;--warnbg:#fff1d6;--bad:#b42318;--badbg:#fde7e5;--stage:#0b0f19;--stage-card:rgba(15,23,42,0.86);--stage-line:rgba(148,163,184,0.22)}
@media (prefers-color-scheme:dark){:root{--bg:#0b0e14;--card:#141821;--ink:#e8eaee;--mute:#9aa1ad;--line:#262c3a;--ok:#5fd38d;--okbg:#12301f;--run:#8fb0ff;--runbg:#16234a;--warn:#f3b95f;--warnbg:#3a2a0e;--bad:#ff8a80;--badbg:#3b1512}}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
body{margin:0;background:var(--bg);color:var(--ink);font:13.5px/1.45 "Segoe UI",system-ui,sans-serif;overflow-x:hidden}
h1{font-size:16px;margin:0;color:#f8fafc;letter-spacing:.2px}
h2{font-size:15px;margin:0 0 10px}
.mute{color:var(--mute)}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px;overflow-x:auto}
table{width:100%;border-collapse:collapse}th,td{padding:7px 9px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{font-size:12px;color:var(--mute);font-weight:600}
.pill{display:inline-block;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:600;white-space:nowrap}
.ok{background:var(--okbg);color:var(--ok)}.run{background:var(--runbg);color:var(--run)}.warn{background:var(--warnbg);color:var(--warn)}.bad{background:var(--badbg);color:var(--bad)}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;vertical-align:middle}
.slots{display:flex;flex-wrap:wrap;gap:8px}
.slot{border:1px solid var(--line);border-radius:8px;padding:6px 10px;min-width:150px}
.bar{height:6px;background:var(--line);border-radius:3px;overflow:hidden;min-width:90px}.bar i{display:block;height:100%;background:var(--run)}
code{font-family:Consolas,monospace;font-size:12px;background:var(--bg);padding:1px 5px;border-radius:4px}
details summary{cursor:pointer}
pre{margin:0;font:12px/1.5 Consolas,monospace;white-space:pre-wrap;max-height:420px;overflow:auto}
.empty{color:var(--mute);padding:6px 0}

/* ============================================================================
   1. FULL-VIEWPORT 3D HERO SCREEN (100% Width x 100vh Height)
   ============================================================================ */
.hero-viewport{width:100%;height:100vh;min-height:600px;display:flex;flex-direction:column;background:#070b14;color:#f1f5f9;overflow:hidden;border-bottom:2px solid #1e293b}
.office-toolbar{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;justify-content:space-between;padding:6px 12px;background:rgba(11,15,25,0.96);border-bottom:1px solid rgba(148,163,184,0.14);flex-shrink:0}
.office-title{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-weight:700;font-size:13.5px;color:#f8fafc}
.hdr-meta{font-size:11px;color:#94a3b8;font-weight:400;margin-left:2px}
.hdr-meta code{background:#1e293b;color:#e2e8f0}
.office-controls{display:flex;flex-wrap:wrap;gap:4px;align-items:center}
.ctrl-sep{width:1px;height:15px;background:#334155;margin:0 2px}
.btn-3d{background:#1e293b;color:#e2e8f0;border:1px solid #334155;border-radius:5px;padding:3px 7px;font:600 11px/1.25 "Segoe UI",system-ui,sans-serif;cursor:pointer;transition:all .15s;display:inline-flex;align-items:center;gap:3px;white-space:nowrap}
.btn-3d:hover{background:#334155;border-color:#60a5fa;color:#fff}
.btn-3d.active{background:#2563eb;border-color:#3b82f6;color:#fff}
.btn-3d.walk-on{background:#059669;border-color:#10b981;color:#fff}
.btn-3d.demo-on{background:#d97706;border-color:#f59e0b;color:#fff}

/* Ultra-Slim Single-Line KPI Bar */
.kpis{display:flex;flex-wrap: nowrap;align-items:center;gap:6px;padding:4px 12px;background:#090d18;border-bottom:1px solid rgba(148,163,184,0.12);overflow-x:auto;flex-shrink:0;scrollbar-width:none}
.kpi{display:inline-flex;align-items:center;gap:6px;background:rgba(23,31,50,0.72);border:1px solid rgba(148,163,184,0.15);border-radius:6px;padding:2px 8px;white-space:nowrap;flex-shrink:0}
.kpi .mute{color:#94a3b8;font-size:10.5px}
.kpi b{font-size:12px;color:#f8fafc}

/* Dynamic Workflow Ribbon */
.pipeline-ribbon{display:flex;align-items:center;overflow-x:auto;background:#080c16;border-bottom:1px solid rgba(148,163,184,0.12);padding:3px 12px;gap:5px;scrollbar-width:none;flex-shrink:0}
.pipe-step{display:flex;align-items:center;gap:5px;padding:2px 8px;border-radius:5px;background:#151f32;border:1px solid #24324d;font-size:10.5px;color:#cbd5e1;cursor:pointer;white-space:nowrap;transition:all .15s;flex-shrink:0}
.pipe-step:hover{background:#1e293b;border-color:#60a5fa;color:#fff}
.pipe-step.current{background:#1e3a8a;border-color:#3b82f6;color:#fff}
.pipe-step-num{display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:15px;padding:0 3px;border-radius:99px;background:rgba(255,255,255,0.1);font-weight:700;font-size:9.5px}
.pipe-step.current .pipe-step-num{background:#3b82f6;color:#fff}

/* Full-Bleed 3D Stage & Collapsible Right Sidebar */
.office-body{flex:1;min-height:0;display:grid;grid-template-columns:1fr 330px;position:relative;overflow:hidden;transition:grid-template-columns .2s ease}
.office-body.sidebar-collapsed{grid-template-columns:1fr 0px}
.office-body.sidebar-collapsed .office-sidebar{padding:0;border-left:none;overflow:hidden;opacity:0;pointer-events:none}
@media (max-width:1080px){
  .hero-viewport{height:auto;min-height:100vh}
  .office-body{grid-template-columns:1fr;min-height:540px}
  .office-sidebar{max-height:420px;border-left:none!important;border-top:1px solid rgba(148,163,184,0.16)}
}
.stage-wrap{position:relative;width:100%;height:100%;min-height:420px;background:radial-gradient(circle at 50% 38%,#162442 0%,#070b14 76%);overflow:hidden;user-select:none}
.stage-wrap.fullscreen{position:fixed;inset:0;width:100vw;height:100vh;z-index:9999;border-radius:0}
#officeCanvas{width:100%;height:100%;display:block;cursor:grab}
#officeCanvas:active{cursor:grabbing}

/* Ultra-Minimal 1-Line Floating Tags (Hidden on Idle by default, never bulky multi-line boxes) */
.labels-layer{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.char-label{position:absolute;transform:translate(-50%,-115%);pointer-events:auto;cursor:pointer;background:rgba(11,17,30,0.84);backdrop-filter:blur(4px);border:1px solid rgba(148,163,184,0.28);border-radius:999px;padding:1px 7px;color:#f8fafc;font-size:10px;line-height:1.3;box-shadow:0 2px 8px rgba(0,0,0,0.45);white-space:nowrap;z-index:10;transition:transform .12s,border-color .12s}
.char-label::after{content:"";position:absolute;left:50%;bottom:-3px;transform:translateX(-50%);border-width:3px 3px 0;border-style:solid;border-color:rgba(11,17,30,0.84) transparent transparent}
.cl-head{display:inline-flex;align-items:center;gap:4px;font-weight:600;color:#f8fafc}
.cl-dot{width:5px;height:5px;border-radius:50%;flex-shrink:0}
.cl-badge{font-size:8.5px;padding:0 4px;border-radius:99px;font-weight:700;display:none}
.char-label.is-busy .cl-badge,.char-label:hover .cl-badge,.char-label.is-hovered .cl-badge,.char-label.selected .cl-badge{display:inline-block}
.cl-detail{display:none}
.cl-job{color:#cbd5e1;font-size:9.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:170px;margin-top:1px}
.char-label:hover,.char-label.is-hovered,.char-label.selected{border-color:#60a5fa;background:rgba(11,17,30,0.96);box-shadow:0 0 0 1.5px rgba(96,165,250,0.45),0 4px 14px rgba(0,0,0,0.7);z-index:35;transform:translate(-50%,-120%) scale(1.04)}

/* Mode 1 (Default - mode-active): Hide all IDLE tags unless hovered or selected! Zero clutter! */
.labels-layer.mode-active .char-label:not(.is-busy):not(.selected):not(.is-hovered):not(:hover){display:none!important}
/* Mode 2 (mode-smart): Tiny icon+name pill for all; crowded idle ones show icon only */
.char-label.st-IDLE,.char-label.st-UNKNOWN,.char-label.st-PAUSED{opacity:0.68}
.char-label.cl-crowded:not(:hover):not(.is-hovered):not(.selected) .cl-name{display:none}
/* Mode 3 (mode-hidden): Only show on hover! */
.labels-layer.mode-hidden .char-label:not(.is-hovered):not(:hover){display:none!important}
/* Mode 4 (mode-full): Show 2-line mini card */
.labels-layer.mode-full .char-label{border-radius:6px;padding:3px 7px;opacity:0.92}
.labels-layer.mode-full .cl-detail{display:block}

/* Slim Floating Banner & Legend */
.courier-banner{position:absolute;top:8px;left:50%;transform:translateX(-50%);background:rgba(11,17,30,0.82);border:1px solid rgba(56,189,248,0.35);padding:3px 11px;border-radius:99px;color:#e2e8f0;font-size:10.5px;font-weight:600;display:flex;align-items:center;gap:6px;pointer-events:none;z-index:15;white-space:nowrap;max-width:85%;overflow:hidden;text-overflow:ellipsis}
.courier-dot{width:6px;height:6px;border-radius:50%;background:#38bdf8;box-shadow:0 0 6px #38bdf8;animation:pulseDot 1.2s infinite;flex-shrink:0}
@keyframes pulseDot{0%{opacity:.4;transform:scale(.8)}50%{opacity:1;transform:scale(1.2)}100%{opacity:.4;transform:scale(.8)}}

.stage-legend{position:absolute;left:10px;bottom:8px;display:flex;flex-wrap:wrap;gap:7px;background:rgba(11,17,30,0.76);border:1px solid rgba(148,163,184,0.16);padding:3px 8px;border-radius:6px;font-size:9.5px;color:#cbd5e1;pointer-events:none}
.leg-item{display:flex;align-items:center;gap:3px}
.leg-dot{width:6px;height:6px;border-radius:50%}

/* Sidebar Inspector & Roster (Compact & Clean) */
.office-sidebar{background:#0b111e;border-left:1px solid rgba(148,163,184,0.16);padding:9px;display:flex;flex-direction:column;gap:8px;height:100%;overflow-y:auto;transition:opacity .15s}
.role-grid{display:grid;grid-template-columns:1fr;gap:4px}
.role-row{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 8px;border-radius:6px;background:#162033;border:1px solid #293853;cursor:pointer;transition:all .15s}
.role-row:hover,.role-row.selected{border-color:#60a5fa;background:#1e2b45}
.role-row-left{display:flex;align-items:center;gap:6px;min-width:0}
.role-icon{width:22px;height:22px;border-radius:5px;display:flex;align-items:center;justify-content:center;font-size:12px;flex-shrink:0}
.role-info{min-width:0}
.role-name{font-weight:700;font-size:11.5px;color:#f8fafc;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.role-sub{font-size:10px;color:#94a3b8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.inspector-box{background:#131d31;border:1px solid #2dd4bf44;border-radius:7px;padding:8px;font-size:11px;color:#e2e8f0}
.inspector-box h3{margin:0 0 4px;font-size:12px;color:#fff;display:flex;align-items:center;justify-content:space-between;gap:5px}
.ins-desc{color:#94a3b8;font-size:10.5px;margin-bottom:5px}
.ins-job{background:#0b111e;border:1px solid #283650;border-radius:5px;padding:5px 7px;margin-top:4px}
.vault-link-btn{display:inline-flex;align-items:center;gap:5px;background:#065f46;color:#a7f3d0;border:1px solid #059669;padding:3px 8px;border-radius:5px;text-decoration:none;font-size:11px;margin-top:5px;font-weight:600}
.vault-link-btn:hover{background:#047857;color:#fff}

/* ============================================================================
   2. BOTTOM TABBED OPERATIONS DOCK (All Detailed Views in Clean Tabs)
   ============================================================================ */
.ops-dock{min-height:100vh;background:var(--bg);display:flex;flex-direction:column}
.ops-tabbar{position:sticky;top:0;z-index:50;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:10px 20px;background:var(--card);border-bottom:1px solid var(--line);box-shadow:0 4px 12px rgba(0,0,0,0.08)}
.ops-tabs{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.tab-btn{font:600 13px/1.3 "Segoe UI",system-ui,sans-serif;padding:7px 14px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--mute);cursor:pointer;display:inline-flex;align-items:center;gap:7px;transition:all .15s}
.tab-btn:hover{border-color:var(--run);color:var(--ink)}
.tab-btn.active{background:var(--run);border-color:var(--run);color:#fff;box-shadow:0 2px 10px rgba(29,78,216,0.28)}
.tab-count{font-size:11px;padding:1px 6px;border-radius:99px;background:rgba(148,163,184,0.22);color:inherit;font-variant-numeric:tabular-nums}
.tab-btn.active .tab-count{background:rgba(255,255,255,0.24);color:#fff}
.tab-count.warn-badge{background:var(--warnbg);color:var(--warn)}
.tab-btn.active .tab-count.warn-badge{background:#fbbf24;color:#0f172a}

.ops-content{padding:18px 20px;width:100%;max-width:1760px;margin:0 auto;flex:1}
.tab-pane{display:none;gap:16px}
.tab-pane.active{display:grid}
</style></head><body>

<!-- ==================== SCREEN 1: 100% W x 100% H DYNAMIC 3D AI OFFICE ==================== -->
<section class="hero-viewport" id="heroViewport" aria-label="Không gian 3D Văn phòng AI Toàn màn hình">
  <header class="office-toolbar">
    <div class="office-title">
      <h1>🏢 PACX 3D AI Office</h1>
      <span class="pill ok" id="modeIndicatorBadge" title="Nguồn dữ liệu hiện tại của văn phòng 3D">🟢 LIVE</span>
      <span class="pill run" id="officeSummaryPill">Đang khám phá...</span>
      <span class="pill ok" id="sseStatusPill" title="Luồng đẩy fs.watch + Server-Sent Events độ trễ dưới 200ms">⚡ SSE</span>
      <span class="hdr-meta" id="meta">đang tải...</span>
    </div>
    <div class="office-controls">
      <select id="selAiProfile" class="btn-3d" onchange="window.changeAiProfile&&window.changeAiProfile(this.value)" title="Chuyển Profile AI hoạt động (claude / hybrid / gemini-max / cheap)">
        <option value="claude">🤖 AI: claude</option>
        <option value="hybrid">🤖 AI: hybrid</option>
        <option value="gemini-max">🤖 AI: gemini-max</option>
        <option value="cheap">🤖 AI: cheap</option>
      </select>
      <select id="selAiOverride" class="btn-3d" onchange="window.changeAiOverride&&window.changeAiOverride(this.value);this.value=''" title="Chỉnh nhanh Model AI cho toàn bộ Agent hoặc khôi phục mặc định">
        <option value="">⚙️ Chỉnh Model AI...</option>
        <option value="reset">🔄 Theo mặc định Profile</option>
        <option value="all:claude:opus">✨ Tất cả → claude:opus</option>
        <option value="all:claude:sonnet">⚡ Tất cả → claude:sonnet</option>
        <option value="all:claude:haiku">🪶 Tất cả → claude:haiku</option>
        <option value="all:gemini:pro">💎 Tất cả → gemini:pro</option>
        <option value="all:gemini:flash">🚀 Tất cả → gemini:flash</option>
      </select>
      <span class="ctrl-sep"></span>
      <button type="button" class="btn-3d active" id="btnTopoSwarm" onclick="setTopologyMode('swarm')" title="Tự tổ chức theo cường độ hoạt động &amp; cụm Task Swarm">🧬 Swarm</button>
      <button type="button" class="btn-3d" id="btnTopoHierarchy" onclick="setTopologyMode('hierarchy')" title="Tự tổ chức theo phân cấp Parent → Child">🌳 Cây</button>
      <button type="button" class="btn-3d" id="btnTopoEcosystem" onclick="setTopologyMode('ecosystem')" title="Tự tổ chức theo từng kho mã nguồn dự án">🗂️ Dự án</button>
      <span class="ctrl-sep"></span>
      <button type="button" class="btn-3d" id="btnCamOverview" onclick="setCameraPreset('overview')">🎥 Toàn cảnh</button>
      <button type="button" class="btn-3d active" id="btnCamIso" onclick="setCameraPreset('iso')">📐 Iso</button>
      <button type="button" class="btn-3d" id="btnCamFront" onclick="setCameraPreset('front')">👀 Trực diện</button>
      <button type="button" class="btn-3d" id="btnCamCloseup" onclick="setCameraPreset('closeup')" title="Zoom sát vào bàn làm việc của Agent đang chọn (hoặc nhấp đúp chuột vào nhân vật)">🔍 Cận cảnh</button>
      <button type="button" class="btn-3d" id="btnWalkthrough" onclick="toggleWalkthrough()">▶ Focus</button>
      <button type="button" class="btn-3d active" id="btnLabelMode" onclick="cycleLabelMode()" title="Chuyển chế độ nhãn trên đầu nhân vật: Chỉ Đang Chạy/Chọn (Mặc định) → Tinh gọn → Ẩn → Chi tiết">🎯 Nhãn: Tối giản</button>
      <span class="ctrl-sep"></span>
      <button type="button" class="btn-3d" id="btnDemo" onclick="toggleDemoMode()" title="Tách biệt hoàn toàn dữ liệu giả lập với dữ liệu Live">🎬 Demo</button>
      <button type="button" class="btn-3d" id="btnToggleSidebar" onclick="toggleOfficeSidebar()" title="Ẩn/Hiện thanh Inspector bên phải để mở rộng 100% chiều ngang 3D">📋 Sidebar</button>
      <button type="button" class="btn-3d" id="btnFullscreen" onclick="toggleStageFullscreen()">⛶</button>
      <button type="button" class="btn-3d active" onclick="jumpToCompanions()" title="Cuộn xuống xem &amp; điều khiển cả 3 bot (Auth + Trello + QA)">🤖 3 Bot &amp; Smoke</button>
      <button type="button" class="btn-3d active" onclick="scrollToOpsDock()">⬇ Tab</button>
    </div>
  </header>

  <!-- Ultra-Slim Single-Line KPI Strip -->
  <div class="kpis" id="kpis"></div>

  <!-- Dynamic Reconstructed Workflows & Connections Ribbon -->
  <div class="pipeline-ribbon" id="pipelineRibbon"></div>

  <!-- Full-Height 3D Canvas + Right Inspector Sidebar -->
  <div class="office-body" id="officeBody">
    <div class="stage-wrap" id="stageWrap">
      <canvas id="officeCanvas"></canvas>
      <div class="courier-banner" id="courierBanner">
        <i class="courier-dot"></i>
        <span id="courierText">Đang đồng bộ sơ đồ tổ chức...</span>
      </div>
      <div class="labels-layer mode-active" id="labelsLayer"></div>
      <div class="stage-legend">
        <span class="leg-item"><i class="leg-dot" style="background:#3b82f6"></i>WORKING</span>
        <span class="leg-item"><i class="leg-dot" style="background:#8b5cf6"></i>PROCESSING</span>
        <span class="leg-item"><i class="leg-dot" style="background:#38bdf8"></i>DELEGATING</span>
        <span class="leg-item"><i class="leg-dot" style="background:#f59e0b"></i>WAITING</span>
        <span class="leg-item"><i class="leg-dot" style="background:#f97316"></i>BLOCKED</span>
        <span class="leg-item"><i class="leg-dot" style="background:#ef4444"></i>FAILED</span>
        <span class="leg-item"><i class="leg-dot" style="background:#10b981"></i>DONE</span>
        <span class="leg-item" style="margin-left:auto;color:#94a3b8">🖱️ Kéo trái: Xoay &middot; Kéo phải/Shift: Dịch tâm &middot; Lăn chuột: Zoom sát &middot; Nhấp đúp: Cận cảnh bàn</span>
      </div>
    </div>
    <aside class="office-sidebar" id="officeSidebar">
      <div id="roleInspector"></div>
      <div style="font-weight:700;font-size:10.5px;color:#94a3b8;text-transform:uppercase;letter-spacing:.4px">Danh sách Agent</div>
      <div class="role-grid" id="roleRoster"></div>
    </aside>
  </div>
</section>

<!-- ==================== SCREEN 2: TABBED OPERATIONS DOCK BELOW ==================== -->
<main class="ops-dock" id="opsDock">
  <nav class="ops-tabbar" aria-label="Các Tab thông tin điều hành">
    <div class="ops-tabs" role="tablist">
      <button type="button" class="tab-btn active" data-tab="floor" onclick="switchOpsTab('floor')">
        🏢 Tầng 2D &amp; Chờ Duyệt <span class="tab-count warn-badge" id="tabBadgeFloor">0</span>
      </button>
      <button type="button" class="tab-btn" data-tab="runtime" onclick="switchOpsTab('runtime')">
        ⚡ Sub-Agents &amp; Slot <span class="tab-count" id="tabBadgeRuntime">0</span>
      </button>
      <button type="button" class="tab-btn" data-tab="timeline" onclick="switchOpsTab('timeline')">
        ⏱️ Dòng Thời Gian Sự Kiện (SSE) <span class="tab-count" id="tabBadgeTimeline">0</span>
      </button>
      <button type="button" class="tab-btn" data-tab="companions" onclick="switchOpsTab('companions')">
        🤖 Bot Đồng Hành (Auth &amp; Trello) <span class="tab-count" id="tabBadgeCompanions">2</span>
      </button>
      <button type="button" class="tab-btn" data-tab="tasks" onclick="switchOpsTab('tasks')">
        📋 Tất Cả Task &amp; Nhật Ký Log <span class="tab-count" id="tabBadgeTasks">0</span>
      </button>
      <button type="button" class="tab-btn" data-tab="audit" onclick="switchOpsTab('audit')">
        🔌 Độ Phủ Telemetry &amp; Adapter <span class="tab-count" id="tabBadgeAudit">7</span>
      </button>
    </div>
    <button type="button" class="fbtn" onclick="window.scrollTo({top:0,behavior:'smooth'})">⬆ Lên Không Gian 3D Toàn Màn Hình</button>
  </nav>

  <div class="ops-content">
    <!-- TAB 1: 2D Floor & Waiting for Hugo Gates -->
    <div class="tab-pane active" id="tab-floor" role="tabpanel">
      <section class="card">
        <h2>👑 Chờ anh xử lý (Gates &amp; Quyết định từ task-index / bot state)</h2>
        <div id="pending"></div>
      </section>
      <section class="card floor-card" aria-label="Tầng văn phòng theo task">
        <div class="floor-head">
          <h2>🏢 Tầng văn phòng 2D: mỗi task một phòng, mỗi sub agent một bàn</h2>
          <form class="floor-run" id="runForm" onsubmit="return false">
            <input id="runIds" placeholder="ID task, vd: 350 351 352" autocomplete="off" aria-label="ID task">
            <div class="site-selector" id="siteSelector" title="Tick chọn một hoặc nhiều site để chạy test (SG, MY, TH, PH)">
              <span class="site-selector-label">Sites</span>
              <label class="site-chk-item" title="Singapore (SG)">
                <input type="checkbox" class="run-site-chk" value="SG" checked>
                <span class="site-tag">SG</span>
              </label>
              <label class="site-chk-item" title="Malaysia (MY)">
                <input type="checkbox" class="run-site-chk" value="MY">
                <span class="site-tag">MY</span>
              </label>
              <label class="site-chk-item" title="Thailand (TH)">
                <input type="checkbox" class="run-site-chk" value="TH">
                <span class="site-tag">TH</span>
              </label>
              <label class="site-chk-item" title="Philippines (PH)">
                <input type="checkbox" class="run-site-chk" value="PH">
                <span class="site-tag">PH</span>
              </label>
              <button type="button" class="btn-sites-toggle" id="btnToggleAllSites" title="Chọn / Bỏ chọn tất cả 4 site">All</button>
            </div>
            <button type="button" class="fbtn primary" id="runBtn">Chạy task</button>
            <label class="floor-toggle"><input type="checkbox" id="showClosed"> hiện task đã xong</label>
          </form>
        </div>
        <div id="floorMsg" class="floor-msg" hidden></div>
        <div id="floor" class="floor"></div>
      </section>
      <section class="card" aria-label="Tổng quan 2 bot đồng hành">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px">
          <h2 style="margin:0">🤖 Trạng Thái &amp; Điều Khiển 2 Bot Đồng Hành (Auth-Bot &amp; Trello-Bot)</h2>
          <button type="button" class="fbtn" onclick="switchOpsTab('companions')">Mở toàn bộ chi tiết ↗</button>
        </div>
        <div id="companionsSummary" class="companions"></div>
      </section>
    </div>

    <!-- TAB 2: Running Subagents & Shared Semaphore Slots -->
    <div class="tab-pane" id="tab-runtime" role="tabpanel">
      <section class="card">
        <h2>⚡ Sub agent đang làm việc</h2>
        <div id="running"></div>
      </section>
      <section class="card">
        <h2>🔒 Slot dùng chung &amp; Phiên làm việc (File Semaphores)</h2>
        <div class="slots" id="slots"></div>
        <div id="sessions" style="margin-top:10px"></div>
      </section>
    </div>

    <!-- TAB 3: Normalized Real-Time Activity Timeline -->
    <div class="tab-pane" id="tab-timeline" role="tabpanel">
      <section class="card" aria-label="Dòng thời gian sự kiện chuẩn hoá">
        <h2>⏱️ Dòng thời gian sự kiện chuẩn hoá (Normalized Activity Timeline &amp; SSE)</h2>
        <div class="timeline-filters">
          <select id="fltProject" aria-label="Lọc theo Project"><option value="ALL">All Projects</option></select>
          <select id="fltWorkflow" aria-label="Lọc theo Workflow"><option value="ALL">All Workflows</option></select>
          <select id="fltAgent" aria-label="Lọc theo Agent"><option value="ALL">All Agents</option></select>
          <select id="fltStatus" aria-label="Lọc theo Status"><option value="ALL">All Statuses</option></select>
          <input id="fltSearch" type="search" placeholder="Tìm theo task, agent, thông điệp..." aria-label="Tìm kiếm sự kiện">
        </div>
        <div id="activityTimeline"></div>
      </section>
    </div>

    <!-- TAB 4: Companion Bots (pacx-auth-bot & trello-claude-bot) -->
    <div class="tab-pane" id="tab-companions" role="tabpanel">
      <section class="card" aria-label="Bot đồng hành">
        <h2>🤖 Bot đồng hành: Báo cáo Smoke Matrix, Gateway Intel &amp; Trello Commit Watcher</h2>
        <div id="companions" class="companions"></div>
      </section>
    </div>

    <!-- TAB 5: All Tasks & Bot Log -->
    <div class="tab-pane" id="tab-tasks" role="tabpanel">
      <section class="card">
        <h2>📋 Tất cả task trong bot state</h2>
        <div id="tasks"></div>
      </section>
      <section class="card">
        <h2>📜 Nhật ký hệ thống gần nhất (logs/bot.log)</h2>
        <pre id="log"></pre>
      </section>
    </div>

    <!-- TAB 6: Telemetry & Integration Coverage Audit -->
    <div class="tab-pane" id="tab-audit" role="tabpanel">
      <section class="card" aria-label="Độ phủ Telemetry và Adapter tích hợp">
        <h2>🔌 Độ phủ Telemetry &amp; Kiến trúc Adapter Tích hợp (Integration Audit)</h2>
        <div id="telemetryAuditPanel"></div>
      </section>
    </div>
  </div>
</main>
<script src="https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js"></script>
<script src="/office3d.js"></script>
<script>
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const dur=s=>s==null?'-':s<60?s+' giây':s<3600?Math.floor(s/60)+' phút '+(s%60)+'s':Math.floor(s/3600)+' giờ '+Math.floor(s%3600/60)+' phút';
const t=iso=>iso?new Date(iso).toLocaleString('vi-VN'):'-';
const cls=st=>/^DONE|CLOSED|COMPLETED/.test(st)?'ok':/RUNNING|WORKING|PROCESSING|DELEGATING/.test(st)?'run':/WAITING|NEED|REVIEW/.test(st)?'warn':/BLOCKED|FAIL|ERROR|STOP/.test(st)?'bad':'';

function switchOpsTab(tabName, scrollDown) {
  document.querySelectorAll('.ops-tabs .tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-tab') === tabName);
  });
  document.querySelectorAll('.ops-content .tab-pane').forEach(pane => {
    pane.classList.toggle('active', pane.id === 'tab-' + tabName);
  });
  if (scrollDown) scrollToOpsDock();
}

function scrollToOpsDock() {
  const dock = document.getElementById('opsDock');
  if (dock) dock.scrollIntoView({ behavior: 'smooth' });
}

function toggleOfficeSidebar() {
  const body = document.getElementById('officeBody');
  const btn = document.getElementById('btnToggleSidebar');
  if (!body) return;
  const collapsed = body.classList.toggle('sidebar-collapsed');
  if (btn) btn.classList.toggle('active', collapsed);
  setTimeout(() => window.dispatchEvent(new Event('resize')), 220);
}

window.jumpToCompanions = function() {
  switchOpsTab('companions');
  const dock = document.getElementById('opsDock');
  if (dock) dock.scrollIntoView({ behavior: 'smooth' });
};

async function tick(){
 let s; try{s=await (await fetch('/api/state',{cache:'no-store'})).json()}catch(e){document.getElementById('meta').textContent='mất kết nối tới bot dashboard';return}
 const ab = s.companions?.authBot;
 const tb = s.companions?.trelloBot;
 const latestRun = s.reports?.commitSmoke?.runs?.[0];
 const smokeTag = latestRun ? ' &middot; Smoke: <b>' + esc(latestRun.overall || '-') + '</b>' : '';
 const extStatus = ' &middot; <a href="#opsDock" onclick="window.jumpToCompanions();return false" style="color:inherit;text-decoration:none;cursor:pointer" title="Xem chi tiết 3 Bot">' +
   'Auth-Bot: ' + (ab?.daemonOnline ? '<span class="pill ok">ONLINE (' + (ab?.accountsCount || 0) + ' TK)</span>' : '<span>OFF (' + (ab?.accountsCount || 0) + ' TK)</span>') +
   ' &middot; Trello-Bot: ' + (tb?.daemonOnline ? '<span class="pill ok">ONLINE</span>' : '<span>OFF</span>') + smokeTag + '</a>';
 document.getElementById('meta').innerHTML='cập nhật '+t(s.generatedAt)+' &middot; AI <b>'+esc(s.profile)+'</b> &middot; LOCK: <code>'+esc(s.lock)+'</code> &middot; watch: '+(s.watch?(s.watch.alive?'<span class="pill ok">ON</span>':'<span class="pill bad">OFF</span>'):'<span>OFF</span>')+extStatus;

 if (window.__updateLiveTelemetry) window.__updateLiveTelemetry(s);

 // Update Tab Badge Counters dynamically
 const setBadge = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
 setBadge('tabBadgeFloor', (s.pending?.length || 0) + ' chờ · ' + (s.tasks?.length || 0) + ' phòng');
 setBadge('tabBadgeRuntime', (s.running?.length || 0) + ' job · ' + (s.slots?.filter(x => x.busy).length || 0) + '/' + (s.slots?.length || 0) + ' slot');
 setBadge('tabBadgeTimeline', (s.events?.length || 0));
 setBadge('tabBadgeCompanions', (ab?.daemonOnline ? 1 : 0) + (tb?.daemonOnline ? 1 : 0) + '/2 online');
 setBadge('tabBadgeTasks', (s.tasks?.length || 0));
 setBadge('tabBadgeAudit', (s.telemetryAudit?.sources?.length || 0));

 document.getElementById('running').innerHTML=s.running.length?'<table><tr><th>Task</th><th>Role</th><th>Việc đang làm</th><th>Job</th><th>AI / model</th><th>Slot</th><th>PID</th><th>Đã chạy</th><th>Tiến trình</th></tr>'+s.running.sort((a,b)=>String(a.task).localeCompare(String(b.task))).map(r=>'<tr><td><b>#'+esc(r.task)+'</b></td><td><span class="pill run">'+esc(r.role||'-')+'</span></td><td>'+esc(r.label)+'</td><td><code>'+esc(r.key)+'</code></td><td>'+esc(r.ai)+'</td><td>'+esc(r.slot)+'</td><td>'+(r.pid||'-')+'</td><td>'+dur(r.elapsedSec)+'</td><td>'+(r.status==='QUEUED'?'<span class="pill warn">chờ slot</span>':r.alive===false?'<span class="pill bad">đã chết (mồ côi)</span>':'<span class="pill run"><span class="dot" style="background:currentColor"></span>đang chạy</span>')+'</td></tr>').join('')+'</table>':'<div class="empty">Không có tiến trình CLI con nào đang chạy tại thời điểm này. Văn phòng 3D phía trên vẫn hiển thị đầy đủ các Agent được khám phá thực tế, trạng thái chờ Gate/Fix từ <code>task-index.md</code> và lịch sử thực thi.</div>';
 document.getElementById('slots').innerHTML=s.slots.map(x=>'<div class="slot"><span class="pill '+(x.busy?'run':'ok')+'">'+esc(x.name)+'</span> '+(x.busy?'<div class="mute" style="margin-top:4px">'+esc(x.by||'đang giữ')+'</div>':'<span class="mute">rảnh</span>')+'</div>').join('');
 document.getElementById('sessions').innerHTML=s.sessions.length?'<span class="mute">Phiên bot đang giữ task: </span>'+s.sessions.map(x=>'<span class="pill '+(x.alive?'run':'bad')+'">#'+esc(x.task)+' pid '+x.pid+(x.alive?'':' (đã dừng)')+'</span>').join(' '):'<span class="mute">Không có phiên bot nào đang giữ task.</span>';
 window.updateSelTaskCount=function(){
   var chks=document.querySelectorAll('.task-chk:checked');
   var el=document.getElementById('selTaskCount');
   var btn=document.getElementById('btnDeleteSelected');
   if(el)el.textContent=chks.length;
   if(btn)btn.disabled=chks.length===0;
 };
 window.toggleSelectAllTasks=function(val){
   document.querySelectorAll('.task-chk').forEach(function(c){c.checked=val;});
   window.updateSelTaskCount();
 };
 window.deleteSelectedTasks=function(){
   var ids=Array.from(document.querySelectorAll('.task-chk:checked')).map(function(c){return c.value;});
   if(!ids.length)return alert('Chưa chọn task nào để xóa.');
   if(window.confirm('Xóa sạch hoàn toàn '+ids.length+' task ('+ids.map(function(x){return '#'+x;}).join(', ')+') khỏi máy?')) {
     if(window.pacxAct)window.pacxAct({action:'delete',ids:ids});
   }
 };

 (function(h){var el=document.getElementById('pending');if(el.__h!==h){el.__h=h;el.innerHTML=h;}})((s.autoGate?'<div class="mute" style="margin-bottom:6px">Tự duyệt gate: <b>'+esc(s.autoGate.mode==='live'?'BẬT THẬT':s.autoGate.mode==='off'?'TẮT':'CHẠY THỬ (không duyệt thật)')+'</b> · gate: '+esc((s.autoGate.gates||[]).join(', '))+' · ma trận tối đa '+esc(s.autoGate.maxMatrixAgeHours)+' giờ · đã đánh giá '+s.autoGate.stats.evaluated+', lẽ ra duyệt '+s.autoGate.stats.wouldApprove+', anh cũng duyệt '+s.autoGate.stats.hugoAlsoApproved+', anh duyệt nhưng bot giữ '+s.autoGate.stats.hugoApprovedBotHeld+'</div>':'')+(s.pending.length?'<table><tr><th>Task</th><th>Trạng thái</th><th>Việc cần làm</th><th>Lệnh</th><th>Đề xuất (từ bằng chứng smoke)</th><th>Chi tiết</th><th>Thao tác</th></tr>'+s.pending.map(p=>'<tr><td><b>#'+esc(p.task)+'</b></td><td><span class="pill '+cls(p.stage)+'">'+esc(p.stage)+'</span></td><td>'+esc(p.what)+'</td><td>'+(p.cmd?'<code>'+esc(p.cmd)+'</code>':'-')+'</td><td>'+(p.advice?'<span class="pill '+(p.advice.verdict==='GO'?'run':p.advice.verdict==='HOLD'?'bad':'warn')+'">'+esc(p.advice.summary)+'</span><div class="mute" style="font-size:11px;margin-top:3px">'+p.advice.reasons.map(esc).join('<br>')+(p.advice.binding?'<br><i>chỉ đề xuất, anh quyết</i>':'')+'</div>':'-')+(p.autoGate&&p.autoGate.eligible?'<div style="font-size:11px;margin-top:4px"><b>Tự duyệt ('+(p.autoGate.mode==='live'?'thật':'chạy thử')+'):</b> '+(p.autoGate.wouldApprove?'<span class="pill run">lẽ ra đã duyệt '+esc(p.autoGate.gate)+'</span>':'<span class="pill warn">không duyệt</span><br>'+p.autoGate.blockers.map(esc).join('<br>'))+'</div>':'')+'</td><td class="mute">'+esc(p.message)+((p.questions&&p.questions.length)?'<details style="margin-top:6px"'+(p.questions.some(function(q){return !q.answered;})?' open':'')+'><summary style="cursor:pointer;color:var(--warn);font-weight:600">'+p.questions.filter(function(q){return !q.answered;}).length+' câu hỏi chờ anh / '+p.questions.length+'</summary>'+p.questions.map(function(q,i){var iid='qa-'+esc(p.task)+'-'+i;return '<div style="margin:6px 0;padding:6px;border:1px solid var(--line,#333);border-radius:6px"><div><b>'+esc(q.q)+'</b></div><div style="font-size:11px">Bot đã giả định: '+esc(q.assumption)+' · case: '+esc(q.cases)+'</div>'+(q.answered?'<div style="font-size:12px;color:var(--ok,#22c55e)">Anh trả lời: '+esc(q.answer)+'</div>':(s.canAct?'<div style="display:flex;gap:4px;margin-top:4px"><input id="'+iid+'" style="flex:1" placeholder="Câu trả lời của anh"><button class="fbtn" data-answer="'+esc(JSON.stringify({action:'answer',id:String(p.task),file:q.file,line:q.line}))+'" data-input="'+iid+'">Lưu</button></div>':''))+'</div>';}).join('')+(s.canAct&&p.pendingAnswers?'<button class="fbtn ok" data-act="'+esc(JSON.stringify({action:'apply-answers',id:String(p.task)}))+'">Áp dụng '+p.pendingAnswers+' câu trả lời và test lại</button>':'')+'</details>':'')+'</td><td>'+(s.canAct?'<div style="display:flex;gap:5px;flex-wrap:wrap"><button class="fbtn danger" data-act="'+esc(JSON.stringify({action:'abort',id:String(p.task)}))+'" data-confirm="Đóng ngang task #'+esc(p.task)+' ngay lập tức?">✕ Đóng ngang</button><button class="fbtn danger" data-act="'+esc(JSON.stringify({action:'delete',id:String(p.task)}))+'" data-confirm="Xóa toàn bộ file trạng thái & log của task #'+esc(p.task)+' khỏi máy?">🗑️ Xóa file</button></div>':'-')+'</td></tr>').join('')+'</table>':'<div class="empty">Không có việc nào chờ anh.</div>'));
 document.getElementById('tasks').innerHTML=s.tasks.length?
   '<div style="display:flex;gap:7px;align-items:center;margin-bottom:10px;flex-wrap:wrap">'+
     (s.canAct?
       '<button type="button" class="fbtn" onclick="window.toggleSelectAllTasks(true)">☑ Chọn tất cả</button>'+
       '<button type="button" class="fbtn" onclick="window.toggleSelectAllTasks(false)">☐ Bỏ chọn</button>'+
       '<button type="button" class="fbtn danger" id="btnDeleteSelected" onclick="window.deleteSelectedTasks()" disabled>🗑️ Xóa các task đã chọn (<span id="selTaskCount">0</span>)</button>'+
       '<button type="button" class="fbtn danger" data-act="'+esc(JSON.stringify({action:'delete-closed'}))+'" data-confirm="Xóa hoàn toàn mọi task đã CLOSED / DONE khỏi máy?">🧹 Xóa sạch tất cả task đã CLOSED</button>'
     :'')+
   '</div>'+
   '<table><tr><th style="width:36px">Chọn</th><th>Task</th><th>Site</th><th>Trạng thái</th><th>Tiến độ job</th><th>Vòng</th><th>AI</th><th>Chi phí</th><th>Cập nhật</th><th>Ghi chú</th><th>Thao tác</th></tr>'+s.tasks.map(x=>'<tr><td><input type="checkbox" class="task-chk" value="'+esc(x.id)+'" onchange="window.updateSelTaskCount()"></td><td><details><summary><b>#'+esc(x.id)+'</b></summary><table>'+x.jobs.map(j=>'<tr><td><code>'+esc(j.key)+'</code></td><td>'+esc(j.label)+'</td><td><span class="pill '+cls(j.status)+'">'+esc(j.status)+'</span></td><td>'+esc(j.ai)+'</td><td>'+dur(j.durSec)+'</td></tr>').join('')+'</table></details></td><td>'+esc(x.site)+'</td><td><span class="pill '+cls(x.stage)+'">'+esc(x.stage)+'</span></td><td><div class="bar"><i style="width:'+(x.total?Math.round(x.done/x.total*100):0)+'%"></i></div><span class="mute">'+x.done+'/'+x.total+(x.running?' &middot; '+x.running+' đang chạy':'')+'</span></td><td>'+x.round+'</td><td>'+esc(x.profile)+'</td><td>'+x.cost.toFixed(2)+'</td><td class="mute">'+t(x.updatedAt)+'</td><td class="mute">'+esc(x.message)+'</td><td>'+(s.canAct?'<div style="display:flex;gap:5px;flex-wrap:wrap">'+(!/^(CLOSED|DONE)$/.test(x.stage)?'<button class="fbtn danger" data-act="'+esc(JSON.stringify({action:'abort',id:String(x.id)}))+'" data-confirm="Đóng ngang task #'+esc(x.id)+' (dừng mọi sub-agent và đánh dấu CLOSED)?">✕ Đóng ngang</button>':'')+'<button class="fbtn danger" data-act="'+esc(JSON.stringify({action:'delete',id:String(x.id)}))+'" data-confirm="Xóa hoàn toàn file trạng thái state/'+esc(x.id)+'.json, logs/'+esc(x.id)+' và gates khỏi máy?">🗑️ Xóa file</button></div>':'-')+'</td></tr>').join('')+'</table>':'<div class="empty">Chưa có tệp trạng thái <code>state/&lt;id&gt;.json</code> cục bộ (các task trong <code>task-index.md</code> được hiển thị trên Văn phòng 3D &amp; mục Chờ xử lý).</div>';
 document.getElementById('log').textContent=s.logTail.join('\\n');
 if (window.renderFloor) window.renderFloor(s);
}
</script>
<script src="/office.js"></script>
<script>tick();setInterval(tick,${refresh * 1000});</script></body></html>`;

export function startDashboard(ctx, port, refreshSeconds = 3) {
  refreshDaemonProbes();
  const timer = setInterval(async () => {
    await refreshDaemonProbes();
    try { broadcastStateSnapshot(buildState(ctx), 'daemon-probe'); } catch {}
  }, Math.max(2000, refreshSeconds * 1000));
  timer.unref?.();

  // Real-time fs.watch across all discovered project telemetry directories (debounced at 120ms)
  const watchers = [];
  let watchDebounce = null;
  const triggerLivePush = (sourceLabel) => {
    if (watchDebounce) clearTimeout(watchDebounce);
    watchDebounce = setTimeout(() => {
      watchDebounce = null;
      try { broadcastStateSnapshot(buildState(ctx), sourceLabel); } catch {}
    }, 120);
    watchDebounce.unref?.();
  };

  const botRoot = ctx.HERE;
  const runDir = ctx.RUN || ctx.HERE;
  const isIsolatedTest = Boolean(process.env.PACX_BOT_HOME) && path.resolve(runDir) !== path.resolve(botRoot);
  const authRoot = ctx.cfg?.authBot?.root || 'S:\\pacx-auth-bot';
  const trelloRoot = process.env.PACX_BOT_TRELLOBOT || 'S:\\trello-claude-bot';
  const pacxRoot = ctx.cfg?.pacxRoot || 'S:\\JOB\\PACX\\PACX';

  const watchTargets = [
    [path.join(runDir, 'state'), 'state'],
    [path.join(runDir, 'state', 'slots'), 'state/slots'],
    [path.join(runDir, 'gates'), 'gates'],
    [path.join(runDir, 'logs'), 'logs'],
    [path.join(botRoot, 'config'), 'config'],
    [path.join(botRoot, 'prompts'), 'prompts'],
  ];
  if (!isIsolatedTest) {
    watchTargets.push(
      [path.join(authRoot, 'data'), 'pacx-auth-bot/data'],
      [path.join(authRoot, 'reports'), 'pacx-auth-bot/reports'],
      [path.join(trelloRoot, 'data'), 'trello-claude-bot/data'],
      [path.join(pacxRoot, 'project', 'knowledge'), 'PACX/project/knowledge'],
      [path.join(pacxRoot, 'outputs', 'reports', '_workspace'), 'PACX/outputs/reports/_workspace'],
    );
  }
  for (const [dirPath, label] of watchTargets) {
    if (!fs.existsSync(dirPath)) continue;
    try {
      const w = fs.watch(dirPath, { persistent: false }, (_eventType, filename) => {
        triggerLivePush(filename ? `${label}/${filename}` : label);
      });
      w.on('error', () => {});
      watchers.push(w);
    } catch {}
  }

  const STATIC = {
    '/office.js': ['office.js', 'text/javascript; charset=utf-8'],
    '/office3d.js': ['office3d.js', 'text/javascript; charset=utf-8'],
    '/office.css': ['office.css', 'text/css; charset=utf-8'],
  };
  const dashToken = String(process.env.PACX_DASH_TOKEN || '').trim();
  const safeEq = (a, b) => {
    const ba = Buffer.from(String(a || ''), 'utf8');
    const bb = Buffer.from(String(b || ''), 'utf8');
    return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
  };
  const dashCookieSig = dashToken ? crypto.createHmac('sha256', dashToken).update('pacx-dash-session').digest('hex') : '';
  const parseCookie = (raw = '') => Object.fromEntries(String(raw).split(';').map((s) => s.trim().split('=')).filter((x) => x.length >= 2).map(([k, ...v]) => [k, v.join('=')]));

  const proxyToWorker = (req, res, targetPort, targetPath) => {
    const fwdHeaders = { ...req.headers, host: `127.0.0.1:${targetPort}` };
    const pReq = http.request({ host: '127.0.0.1', port: targetPort, path: targetPath, method: req.method, headers: fwdHeaders }, (pRes) => {
      res.writeHead(pRes.statusCode || 502, pRes.headers);
      pRes.pipe(res);
    });
    pReq.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: `Worker port ${targetPort} offline` }));
    });
    req.pipe(pReq);
  };

  const srv = http.createServer((req, res) => {
    const host = String(req.headers.host || '');
    const hasProxyHeaders = Boolean(req.headers['cf-connecting-ip'] || req.headers['cf-ray'] || req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']);
    const isDirectLocal = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) && !hasProxyHeaders;
    const proto = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
    const urlObj = new URL(req.url, `${proto}://${host || '127.0.0.1'}`);
    const pathname = urlObj.pathname;

    // Webhooks (/trello, /github) verify their own cryptographic signatures and forward through the single unified port
    if ((pathname === '/trello' && (req.method === 'HEAD' || req.method === 'POST')) || (pathname === '/github' && req.method === 'POST')) {
      return proxyToWorker(req, res, 3000, pathname + urlObj.search);
    }

    if (!isDirectLocal && !dashToken) { res.writeHead(403); return res.end(); } // no DNS rebinding or unauthenticated tunnel access
    const json = (code, o) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };

    // If accessed via remote tunnel (non-localhost or proxy headers) with PACX_DASH_TOKEN set, enforce token auth
    if (!isDirectLocal && dashToken) {
      if (pathname === '/auth-login' && req.method === 'POST') {
        let b = '';
        req.on('data', (d) => { b += d; if (b.length > 1024) req.destroy(); });
        req.on('end', () => {
          const params = new URLSearchParams(b);
          const tok = params.get('token') || '';
          if (safeEq(tok, dashToken)) {
            res.writeHead(302, { 'Set-Cookie': `pacx_dash_auth=${dashCookieSig}; HttpOnly; Path=/; SameSite=Lax`, Location: '/' });
            return res.end();
          }
          res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' });
          return res.end('<body style="background:#090d16;color:#f87171;font-family:sans-serif;padding:40px"><h3>Sai ma truy cap (Token)</h3><a href="/" style="color:#38bdf8">Thu lai</a></body>');
        });
        return;
      }
      const cookies = parseCookie(req.headers.cookie);
      const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const queryTok = urlObj.searchParams.get('token') || '';
      const authed = safeEq(cookies.pacx_dash_auth, dashCookieSig) || safeEq(bearer, dashToken) || safeEq(queryTok, dashToken);
      if (safeEq(queryTok, dashToken) && pathname === '/') {
        res.writeHead(302, { 'Set-Cookie': `pacx_dash_auth=${dashCookieSig}; HttpOnly; Path=/; SameSite=Lax`, Location: '/' });
        return res.end();
      }
      if (!authed) {
        if (pathname.startsWith('/api/')) return json(401, { ok: false, error: 'Unauthorized: missing PACX_DASH_TOKEN' });
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end('<!doctype html><html><body style="background:#090d16;color:#f8fafc;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><form method="POST" action="/auth-login" style="background:#111827;padding:32px;border-radius:12px;border:1px solid #374151;width:320px"><h2 style="margin-top:0;font-size:18px">PACX Unified Dashboard</h2><p style="font-size:13px;color:#94a3b8">Nhap PACX_DASH_TOKEN de truy cap tu xa:</p><input type="password" name="token" placeholder="Token..." style="width:100%;padding:10px;border-radius:6px;border:1px solid #4b5563;background:#1f2937;color:#fff;box-sizing:border-box;margin-bottom:12px" autofocus><button type="submit" style="width:100%;padding:10px;border:none;border-radius:6px;background:#3b82f6;color:#fff;font-weight:700;cursor:pointer">Dang nhap</button></form></body></html>');
      }
    }

    if (pathname === '/api/state') return json(200, buildState(ctx));
    if (pathname === '/api/discovery') {
      const s = buildState(ctx);
      return json(200, {
        generatedAt: s.generatedAt,
        agentRegistry: s.agentRegistry,
        workflows: s.workflows,
        officeLayout: s.officeLayout,
        telemetryAudit: s.telemetryAudit,
      });
    }
    if (pathname === '/api/events/stream') {
      buildState(ctx); // ensure latest events ingested
      return subscribeEventStream(req, res);
    }
    if (pathname === '/api/events') {
      buildState(ctx);
      const events = getOrderedEvents({
        projectId: urlObj.searchParams.get('projectId') || undefined,
        workflowId: urlObj.searchParams.get('workflowId') || undefined,
        agentId: urlObj.searchParams.get('agentId') || undefined,
        taskId: urlObj.searchParams.get('taskId') || undefined,
        status: urlObj.searchParams.get('status') || undefined,
        limit: Number(urlObj.searchParams.get('limit')) || 150,
      });
      return json(200, { count: events.length, events });
    }
    if (pathname.startsWith('/api/auth/')) {
      return proxyToWorker(req, res, 3888, '/api/' + pathname.slice('/api/auth/'.length) + urlObj.search);
    }
    if (pathname.startsWith('/api/trello/')) {
      return proxyToWorker(req, res, 3000, '/api/' + pathname.slice('/api/trello/'.length) + urlObj.search);
    }

    const stat = STATIC[pathname];
    if (stat) {
      try { res.writeHead(200, { 'content-type': stat[1], 'cache-control': 'no-store' }); return res.end(fs.readFileSync(path.join(WEB, stat[0]))); }
      catch { res.writeHead(404); return res.end(); }
    }
    /*
     * Actions (run / approve / stop / smoke). Same effect as typing the bot command. Guards against other websites calling it:
     * POST only, JSON only, the custom header x-pacx-dash (a cross-site page cannot send it without a CORS preflight,
     * which this server never answers) and, when the browser sends Origin, it must be this dashboard.
     */
    if (pathname === '/api/action') {
      const origin = req.headers.origin;
      const fwdHost = String(req.headers['x-forwarded-host'] || host);
      const validOrigin = !origin || origin === `http://${host}` || (!isDirectLocal && dashToken && (origin === `https://${fwdHost}` || origin === `http://${fwdHost}` || origin === `https://${host}`));
      if (req.method !== 'POST' || req.headers['x-pacx-dash'] !== '1' || !/^application\/json/.test(String(req.headers['content-type'] || ''))
        || !validOrigin) return json(403, { ok: false, error: 'forbidden' });
      if (typeof ctx.act !== 'function') return json(501, { ok: false, error: 'actions are not enabled in this process' });
      let body = '';
      req.on('data', (d) => { body += d; if (body.length > 4096) req.destroy(); });
      req.on('end', async () => {
        let o; try { o = JSON.parse(body); } catch { return json(400, { ok: false, error: 'bad json' }); }
        try { json(200, { ok: true, ...(await ctx.act(o)) }); } catch (e) { json(400, { ok: false, error: String(e.message || e) }); }
      });
      return;
    }
    if (pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(PAGE(refreshSeconds));
    }
    res.writeHead(404); res.end();
  });
  srv.on('close', () => {
    clearInterval(timer);
    if (watchDebounce) clearTimeout(watchDebounce);
    for (const w of watchers) { try { w.close(); } catch {} }
  });
  srv.listen(port, '127.0.0.1');
  return srv;
}
