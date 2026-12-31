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
import { REPO_ROOT } from './env.js';
import { activityOfJob } from './activity.js';
import { generateAndSaveWeeklyReport, getReportingWeekWindow, syncDiscordChannelForWeek, verifyWeeklyTaskSheets } from './weekly-report.js';
import { taskProgress, stageAverages, ribbonStepOf, STAGES } from './progress.js';
import {
  readOrchestratorTelemetry,
  readPacxWorkspaceTelemetry,
  readAuthBotTelemetry,
  readTrelloBotTelemetry,
  readDevWatchTelemetry,
  buildTelemetryAudit,
  refreshDaemonProbes,
  getDaemonProbes,
  probeHealth,
} from './adapters.js';
import { readFirebaseDbStatus, queueFirestoreSync } from './firebase-db.js';
import { loadUnifiedSchedules, saveUnifiedSchedules, fetchLiveAuthScheduler } from './schedules.js';
import { buildAttention } from './attention.js';
import { buildTaskViews } from './task-view.js';
import { advise, logDecision, readTaskEvidence } from './decide.js';
import { evaluateAutoGate, shadowStats, DEFAULT_AUTO_GATE } from './auto-gate.js';
import { readQuestions, pendingAnswers } from './questions.js';
import { buildAgentRegistry } from './state-engine.js';
import { buildWorkflows, generate3DOrganization } from './workflow-engine.js';
import { readTaskQuality } from './quality.js';
import { loadRegistry, publicRegistry, saveRegistry } from './projects.js';
import * as admin from './admin.js';
import * as integrations from './integrations.js';
import { processAlerts } from './alerts.js';
import { loadAi, resolveChain } from './ai.js';
import { docItemSlug, readDocPartialState, readDocDraftFollowups } from './pw/doc-tools.js';
import { classifyCardPriority } from './pw/trello.js';
import { readAutomationSuitesSummary, buildSmokeBaselineReport } from './automation-suites.js';
import { listTaskSpecs, summarizeTaskSpecs } from './task-specs.js';
import { buildAutomationRollup } from './automation-suites.js';
import { formatMinorIssueTabName } from './pw/minor-issues.js';

let currentAlerts: any[] = []; // refreshed about once a minute by startDashboard (lib/alerts.mjs)
import { ingestTelemetryEvents, getOrderedEvents, subscribeEventStream, broadcastStateSnapshot } from './events.js';

const WEB = path.join(REPO_ROOT, 'lib', 'web');
const WEB_JS = path.join(REPO_ROOT, 'dist', 'web');
const readJsonSafe = (p: string, d: any = null): any => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };

const AI_MODULE_DEFS = [
  { kind: 'plan', label: 'Lập kế hoạch & chia module', pwIntake: true },
  { kind: 'analyzeWorker', label: 'Phân tích từng module', out: true },
  { kind: 'analyzeMerge', label: 'Gộp phân tích kỹ thuật' },
  { kind: 'casesWorker', label: 'Viết test case từng phần', out: true },
  { kind: 'casesMerge', label: 'Gộp & kiểm lỗi bộ case' },
  { kind: 'reviewCases', label: 'Reviewer soát bộ case', out: true },
  { kind: 'sheet', label: 'Ghi bộ case lên Sheet', browser: true, pwZero: true },
  { kind: 'executeSf', label: 'Chạy Storefront (Playwright)', pwZero: true },
  { kind: 'executeApi', label: 'Chạy API lane' },
  { kind: 'specGen', label: 'Sinh Playwright task spec' },
  { kind: 'execute', label: 'Chạy Chrome / Admin lane', browser: true },
  { kind: 'reviewResults', label: 'Reviewer soát kết quả', out: true, pwZero: true },
  { kind: 'bug', label: 'Soạn báo cáo BUG', out: true },
  { kind: 'audit', label: 'Audit & Release Gate', out: true },
  { kind: 'retestPlan', label: 'Lập kế hoạch Retest' },
  { kind: 'stateMerge', label: 'Cập nhật task-index/state', pwZero: true },
  { kind: 'docDraft', label: 'Soạn nội dung Doc (playbook 07)' },
  { kind: 'doc', label: 'Chỉnh Doc trên Chrome (legacy non-PW)', browser: true, legacyOnly: true },
  { kind: 'docPublish', label: 'Đăng Doc lên Google Docs', browser: true, pwZero: true },
  { kind: 'securityAudit', label: 'Bảo mật Cloudflare AI (Security Skill)' },
  { kind: 'scan', label: 'Quét Trello / task dở', browser: true, pwZero: true },
  { kind: 'close', label: 'Đóng task & kiểm Proof', browser: true },
];

function buildAiRoutingSnapshot(botRoot: string, runDir: string, cfg: any, orchestrator: any) {
  const pwOn = cfg?.playwrightScripts?.enabled !== false;
  let ai: any = null;
  try { ai = loadAi(botRoot, []); } catch { ai = null; }
  const pAssign = orchestrator.aiCfg?.profiles?.[orchestrator.profileName]?.assign || {};
  const lAssign = orchestrator.aiLocal?.assign || {};
  const routing = AI_MODULE_DEFS.filter((d) => !(pwOn && d.legacyOnly)).map((d) => {
    const browser = d.pwIntake ? !pwOn : Boolean(d.browser);
    const configured = lAssign[d.kind] ?? pAssign[d.kind] ?? 'claude:sonnet';
    const skipped: string[] = [];
    const chain = ai
      ? resolveChain(ai, { key: d.kind, kind: d.kind, browser, out: d.out ? 'out' : null }, (m) => skipped.push(m))
      : [];
    const effectiveChain = chain.map((a) => `${a.provider}:${a.model}`);
    const mode = d.pwZero && pwOn
      ? (browser ? 'playwright-with-chrome-fallback' : 'playwright-0-token')
      : browser
        ? 'chrome'
        : 'ai';
    return {
      kind: d.kind,
      label: d.label,
      browser,
      out: Boolean(d.out),
      mode,
      overridden: Object.prototype.hasOwnProperty.call(lAssign, d.kind),
      configured: Array.isArray(configured) ? configured : [configured],
      effectiveChain,
      skipped,
    };
  });
  const models: string[] = [];
  for (const [pname, pcfg] of Object.entries(orchestrator.aiCfg?.providers || {}) as [string, any][]) {
    const ms = pcfg.models || (pcfg.defaultModel ? [pcfg.defaultModel] : []);
    for (const m of ms) models.push(`${pname}:${m}`);
  }
  const probe = readJsonSafe(path.join(runDir, 'state', 'ai-probe.json'), { providers: {} });
  return { routing, availableModels: models, probe };
}

/** Legacy role metadata kept exported for backward compatibility with 2D floor & existing callers. */
export const ROLES = [
  { id: 'hugo', name: 'QA Lead (Hugo)', short: 'QA Lead', dept: 'Command & Release Gates', desc: 'Duyệt Gate 2, Gate 5, xử lý Review Fail & quyết định Release sản phẩm', color: '#eab308', icon: '👑', pos: [0, 0, 4.4], rotY: Math.PI },
  { id: 'trellobot', name: 'Trello-Claude Bot', short: 'Trello Bot', dept: 's:\\work-space\\trello-claude-bot (:3000)', desc: 'Đồng bộ thẻ Trello (Done Dev → Internal QA), kích hoạt /qa-run, giữ nhịp 45p UAT Delay & báo Discord', color: '#0284c7', icon: '📋', pos: [-6.8, 0, 3.1], rotY: Math.PI * 0.62, isExternalBot: true },
  { id: 'planner', name: 'Planner & Scanner', short: 'Planner', dept: 'Intake & Retest Plan', desc: 'Quét task dở, kiểm Gate 1, đọc card Trello, chia module & lập kế hoạch retest', color: '#38bdf8', icon: '🧭', pos: [-6.2, 0, 0.1], rotY: Math.PI * 0.72 },
  { id: 'analyst', name: 'Code Analyst', short: 'Analyst', dept: 'Source Investigation', desc: 'Đọc source code phân tích từng module & gộp tài liệu phân tích kỹ thuật', color: '#818cf8', icon: '🔬', pos: [-4.5, 0, -2.5], rotY: Math.PI * 0.84 },
  { id: 'designer', name: 'Test Designer', short: 'Designer', dept: 'Test Case Architecture', desc: 'Viết bộ test case (valid, special, related, api), chia lane & sửa theo review', color: '#c084fc', icon: '✍️', pos: [-1.7, 0, -4.0], rotY: Math.PI * 0.95 },
  { id: 'reviewer', name: 'Independent Reviewer', short: 'Reviewer', dept: 'Quality Gatekeeper', desc: 'Soát độc lập bộ test case (Section 2) & kết quả chạy + bằng chứng (Section 3)', color: '#2dd4bf', icon: '🛡️', pos: [1.7, 0, -4.0], rotY: -Math.PI * 0.95 },
  { id: 'executor', name: 'Test Executor', short: 'Executor', dept: 'Staging Browser & PW', desc: 'Chạy test trên Staging (Chrome & Playwright lane), phối hợp cùng pacx-auth-bot', color: '#34d399', icon: '🚀', pos: [4.5, 0, -2.5], rotY: -Math.PI * 0.84 },
  { id: 'auditor', name: 'Bug & Auditor', short: 'Auditor', dept: 'Defect & Release Audit', desc: 'Soạn bug report cho các case Fail, tổng hợp Audit & đề xuất Release Gate', color: '#fb7185', icon: '🐞', pos: [6.2, 0, 0.1], rotY: -Math.PI * 0.72 },
  { id: 'authbot', name: 'PACX Auth & Payment Bot', short: 'Auth Bot', dept: 's:\\work-space\\pacx-auth-bot (:3888)', desc: 'Cấp mã 2FA TOTP từ https://2fa-cloud-vault.vercel.app/, đăng nhập Staging/Playwright, điền thẻ Stripe/Xendit', color: '#10b981', icon: '🔐', pos: [6.8, 0, 3.1], rotY: -Math.PI * 0.62, isExternalBot: true },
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
  const map: Array<[RegExp, string | ((m: RegExpExecArray) => string)]> = [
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

const HUGO: Record<string, (id: any) => [string, string]> = {
  WAITING_GATE2: (id) => [`Duyệt bộ case tab #${id}`, `bot approve ${id} gate2`],
  WAITING_GATE2_GAP: (id) => [`Duyệt gap case mới của #${id}`, `bot approve ${id} gap`],
  REVIEW_FAILED: (id) => [`Reviewer FAIL 2 lần ở #${id}: sửa hoặc chấp nhận`, `bot approve ${id} review`],
  WAITING_FOR_FIX: (id) => [`Gửi bug draft của #${id} cho dev (outputs/bugs/${id})`, ''],
  WAITING_GATE5: (id) => [`Quyết định release #${id} (report.md)`, ''],
  NEED_LOGIN: (id) => [`#${id} cần đăng nhập/extension`, `bot run ${id}`],
  NEED_HUMAN: (id) => [`#${id} cần anh quyết định`, `bot run ${id}`],
  BLOCKED: (id) => [`#${id} bị chặn (xem lý do)`, `bot run ${id}`],
  ERROR: (id) => [`#${id} lỗi engine (xem log)`, `bot run ${id}`],
};

/* ---- report helpers for the unified dashboard (read-only, small summaries) ---- */

const trendCache = new Map<string, { mtimeMs: number; row: any }>(); // file -> { mtimeMs, row }
/** PASS/FAIL trend: one row per matrix run in <auth>/reports/matrix (newest last), counts per site. Cached by mtime. */
export function readMatrixTrend(authRoot: string, limit = 30) {
  const dir = path.join(authRoot, 'reports', 'matrix');
  let files: string[] = [];
  try { files = fs.readdirSync(dir).filter((f) => /^matrix-.*.json$/.test(f)).sort().slice(-limit); } catch { return []; }
  const rows: any[] = [];
  for (const f of files) {
    const full = path.join(dir, f);
    let st; try { st = fs.statSync(full); } catch { continue; }
    const hit = trendCache.get(full);
    if (hit && hit.mtimeMs === st.mtimeMs) { rows.push(hit.row); continue; }
    const m = readJsonSafe(full);
    if (!m) continue;
    const sites: Record<string, any> = {};
    for (const r of m.results || []) {
      const k = String(r.site || '?');
      const c = (sites[k] ||= { pass: 0, fail: 0, blocked: 0, skipped: 0 });
      const st2 = String(r.status || '').toUpperCase();
      if (st2 === 'PASS') c.pass++; else if (st2 === 'FAIL') c.fail++; else if (st2 === 'SKIPPED') c.skipped++; else c.blocked++;
    }
    const row = { file: f, at: m.endedAt || m.startedAt || null, kind: m.kind || 'matrix', trigger: m.trigger || '', overall: m.overall || null, overallVerified: m.overallVerified || null, counts: m.counts || null, sites };
    trendCache.set(full, { mtimeMs: st.mtimeMs, row });
    rows.push(row);
  }
  return rows;
}
export function readCompanionDiskInfo(HERE: string, cfg: any, authBotTelemetry?: any, trelloBotTelemetry?: any, devWatchTelemetry?: any): Record<string, any> {
  const authRoot = cfg?.authBot?.root || 'S:\\work-space\\pacx-auth-bot';
  const trelloRoot = process.env.PACX_BOT_TRELLOBOT || 'S:\\work-space\\trello-claude-bot';

  const matrix = readJsonSafe(path.join(authRoot, 'reports', 'latest-matrix.json'));
  const impactDoc = readJsonSafe(path.join(authRoot, 'reports', 'latest-impact.json'));
  // one cell per flow result; verified=false means the flow was written from source and its selectors are not yet
  // confirmed on staging (lib/decide.mjs reads cell.verified); checks = API sub-checks of api-core / org-switch / portal-nav
  const checksOf = (r) => (Array.isArray(r.checks) ? r.checks.slice(0, 80).map((c) => ({ name: String(c.name || '').slice(0, 120), method: c.method || '', path: String(c.path || '').slice(0, 160), expect: c.expect ?? '', status: c.status ?? '', ms: c.ms ?? null, ok: c.ok, note: String(c.note || '').slice(0, 200) })) : undefined);
  const cellOf = (r) => ({ site: r.site, flow: r.flow, status: r.status, reason: String(r.reason || '').slice(0, 200), gateway: r.gateway || '', account: r.account || '', sec: Math.round((r.durationMs || 0) / 1000), verified: r.verified !== false, checks: checksOf(r) });
  const planOf = (pl) => (pl ? {
    modules: (pl.modules || []).slice(0, 40).map((m) => ({ module: m.module || m.name || String(m), files: Array.isArray(m.files) ? m.files.length : Number(m.files) || 0, flows: m.flows || [] })),
    traceabilityGaps: (pl.traceabilityGaps || []).slice(0, 40), fallback: pl.fallback ?? null, source: pl.source || null,
  } : null);
  const smoke = readJsonSafe(path.join(authRoot, 'reports', 'latest-smoke.json'));
  const gate1Shadow = readJsonSafe(path.join(trelloRoot, 'data', 'gate1-shadow.json'), []);
  const intel = readJsonSafe(path.join(authRoot, 'reports', 'gateway-intel.json'));
  const siteGateways = readJsonSafe(path.join(authRoot, 'data', 'site-gateways.json'), {});
  const accountsCheck = readJsonSafe(path.join(authRoot, 'reports', 'accounts-check.json'));
  const commitSmoke = readJsonSafe(path.join(trelloRoot, 'data', 'commit-smoke.json'));
  const briefs = readJsonSafe(path.join(trelloRoot, 'data', 'card-briefs.json'), {});

  const reports: Record<string, any> = {
    authMatrix: matrix ? {
      generatedAt: matrix.endedAt || matrix.generatedAt || null, overall: matrix.overall || null, counts: matrix.counts || null, gaps: matrix.gaps || [],
      startedAt: matrix.startedAt || null, trigger: matrix.trigger || '', flows: matrix.flows || [], features: matrix.features || null, overallVerified: matrix.overallVerified || null,
      cells: (matrix.results || []).map(cellOf),
    } : null,
    authSmoke: smoke ? {
      generatedAt: smoke.endedAt || null, overall: smoke.overall || null, counts: smoke.counts || null, overallVerified: smoke.overallVerified || null,
      cells: (smoke.results || []).map(cellOf),
    } : null,
    authImpact: impactDoc ? {
      generatedAt: impactDoc.endedAt || impactDoc.generatedAt || null, startedAt: impactDoc.startedAt || null, trigger: impactDoc.trigger || '', kind: impactDoc.kind || 'impact',
      overall: impactDoc.overall || null, overallVerified: impactDoc.overallVerified || null, counts: impactDoc.counts || null, gaps: impactDoc.gaps || [],
      changedFiles: (impactDoc.changedFiles || []).slice(0, 60), plan: planOf(impactDoc.plan),
      cells: (impactDoc.results || []).map(cellOf),
    } : null,
    gate1Shadow: (Array.isArray(gate1Shadow) ? gate1Shadow : []).slice(0, 20).map((g) => ({ at: g.at, name: String(g.name || '').slice(0, 100), wouldMove: Boolean(g.wouldMove), blockers: (g.blockers || []).slice(0, 4) })),
    gatewayIntel: intel ? {
      checkedAt: intel.checkedAt || null,
      gateways: Object.fromEntries(['stripe', 'xendit'].map((g) => [g, intel[g] ? { status: intel[g].status, pageUpdatedAt: intel[g].pageUpdatedAt || null, notInDocs: (intel[g].notInDocs || []).length, newInDocs: (intel[g].newInDocs || []).length, error: intel[g].error || '' } : null])),
    } : null,
    siteGateways,
    matrixTrend: readMatrixTrend(authRoot),
    accountsCheck: accountsCheck ? { checkedAt: accountsCheck.checkedAt, missing: accountsCheck.missing || [], sites: accountsCheck.sites || {} } : null,
    commitSmoke: commitSmoke ? {
      head: commitSmoke.head || null, branch: commitSmoke.branch || 'staging', lastCheckedAt: commitSmoke.lastCheckedAt || null, lastError: commitSmoke.lastError || '',
      running: commitSmoke.running || null,
      runs: (commitSmoke.runs || []).slice(0, 12).map((r) => ({
        sha: String(r.sha || '').slice(0, 9), subject: String(r.subject || '').slice(0, 120), author: r.author || '', at: r.at || r.endedAt || r.startedAt || null, cards: r.cards || [],
        commits: r.commitCount || 1, overall: r.overall || null, overallVerified: r.overallVerified || null, counts: r.counts || null, flows: r.flows || '', regression: r.regression || null,
        suite: r.suite || '', impact: planOf(r.impact),
        fails: (r.results || []).filter((x) => x.status !== 'PASS').slice(0, 8).map((x) => ({ site: x.site, flow: x.flow, status: x.status, reason: String(x.reason || '').slice(0, 160) })),
      })),
    } : null,
    // files that changed in the last 14 days but match no row of the PACX regression-map (they only got smoke):
    // the weekly list to add to the map
    traceabilityGaps: (() => {
      const since = Date.now() - 14 * 86400e3, acc = new Map<string, any>();
      const add = (files, at, where) => {
        if (at && Date.parse(at) < since) return;
        for (const g of files || []) {
          const f = typeof g === 'string' ? g : g?.file || ''; if (!f) continue;
          const x = acc.get(f) || { file: f, count: 0, lastAt: null, where: '' };
          x.count += 1; if (!x.lastAt || String(at || '') > x.lastAt) { x.lastAt = at || x.lastAt; x.where = where; }
          acc.set(f, x);
        }
      };
      for (const r of commitSmoke?.runs || []) add(r.impact?.traceabilityGaps, r.at || r.endedAt || r.startedAt, 'commit ' + String(r.sha || '').slice(0, 7));
      if (impactDoc) add(impactDoc.plan?.traceabilityGaps, impactDoc.endedAt || impactDoc.generatedAt, impactDoc.trigger || 'impact');
      return [...acc.values()].sort((a, b) => b.count - a.count || String(b.lastAt).localeCompare(String(a.lastAt))).slice(0, 60);
    })(),
    cardBriefs: (Object.values(briefs || {}) as any[])
      .map((b) => {
        const pri = classifyCardPriority(b.labels);
        return {
          taskId: b.taskId,
          name: String(b.name || '').slice(0, 100),
          list: b.list || '',
          url: b.url || '',
          priority: b.priority || pri.label || '',
          priorityRank: Number.isFinite(b.priorityRank) ? b.priorityRank : pri.rank,
          labels: pri.labels,
          sites: b.sites || [],
          acCount: (b.acceptance || []).length,
          links: (b.links || []).length,
          branch: b.branch || '',
          touchesAuthPayment: Boolean(b.touchesAuthPayment),
          updatedAt: b.updatedAt || null,
        };
      })
      .sort((a, b) => (a.priorityRank - b.priorityRank) || String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
      .slice(0, 30),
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
    chrome: {
      connected: Boolean(getDaemonProbes().chromeCdp?.Browser),
      browser: String(getDaemonProbes().chromeCdp?.Browser || '').slice(0, 60),
      port: 9222,
      sandboxedDesktop: getDaemonProbes().desktopName && !/^default$/i.test(getDaemonProbes().desktopName) ? getDaemonProbes().desktopName : null,
    },
    devWatch: devWatchTelemetry ? {
      available: Boolean(devWatchTelemetry.available), root: devWatchTelemetry.root, projects: devWatchTelemetry.projects || [],
      workflows: devWatchTelemetry.workflows || [], schedule: devWatchTelemetry.schedule || null,
      lastAlertDay: devWatchTelemetry.lastAlertDay || null, stateUpdatedAt: devWatchTelemetry.stateUpdatedAt || null,
    } : null,
  };
}

export function buildState({ HERE: botRoot, RUN: runDir, cfg, listTasks, readPacxLock, pidAlive, profileName, act }: Record<string, any>) {
  const HERE = runDir || botRoot; // runtime data directory (respects PACX_BOT_HOME in isolated self-tests)
  const RUN = HERE;
  const ROOT = botRoot || HERE;
  const now = Date.now();
  const tasks = listTasks();
  const running: any[] = [];
  for (const t of tasks) {
    for (const [key, j] of Object.entries(t.jobs || {}) as [string, any][]) {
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
  const slots: any[] = [];
  const add = (name: string, n: number) => { for (let i = 0; i < n; i++) slots.push({ name: `${name}-${i}`, busy: fs.existsSync(path.join(slotsDir, `${name}-${i}.lock`)) }); };
  add('session', cfg.maxParallelSessions); add('browser', cfg.browserSlots); add('playwright', cfg.playwrightLane?.slots || 1); add('writer', 1);
  for (const s of slots) s.by = running.filter((r) => r.slot.split(',').includes(s.name)).map((r) => `#${r.task} ${r.label}`).join('; ');

  const stateDir = path.join(HERE, 'state');
  const sessionFiles = fs.existsSync(stateDir) ? fs.readdirSync(stateDir).filter((f) => /^task-.+\.lock$/.test(f)) : [];
  const sessions = sessionFiles.map((f) => {
    let o: any = {}; try { o = JSON.parse(fs.readFileSync(path.join(stateDir, f), 'utf8')); } catch {}
    return { task: f.slice(5, -5), pid: o.pid, alive: o.pid ? pidAlive(o.pid) : false, since: o.at ? new Date(o.at).toISOString() : null };
  });

  let watch: any = null;
  try { const w = JSON.parse(fs.readFileSync(path.join(HERE, 'state', 'watch.lock'), 'utf8')); watch = { pid: w.pid, alive: pidAlive(w.pid), lastTick: new Date(w.at).toISOString() }; } catch {}
  const watchPolicyDoc = readJsonSafe(path.join(HERE, 'state', '_watch-policy.json'), null);
  const watchReady = readJsonSafe(path.join(HERE, 'state', '_watch_ready.json'), null);
  const autoResumeAi = typeof watchPolicyDoc?.autoResumeAi === 'boolean'
    ? watchPolicyDoc.autoResumeAi
    : (fs.existsSync(path.join(HERE, 'state', 'WATCH_AUTO_AI_ON')) || cfg?.watch?.autoResumeAi === true);
  const allowInProgress = typeof watchPolicyDoc?.allowInProgress === 'boolean'
    ? watchPolicyDoc.allowInProgress
    : (fs.existsSync(path.join(HERE, 'state', 'ALLOW_IN_PROGRESS_ON')) || cfg?.watch?.allowInProgressTasks === true);
  const watchPolicy = {
    zeroTokenScan: cfg?.playwrightScripts?.enabled !== false,
    autoResumeAi,
    autoRetestAi: cfg?.watch?.autoRetestAi === true,
    allowInProgress,
    ready: watchReady,
  };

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

  const companions = readCompanionDiskInfo(HERE, cfg, authBotTelemetry, trelloBotTelemetry, devWatchTelemetry);
  companions.firebaseDb = readFirebaseDbStatus(HERE, ROOT);
  companions.gitBackup = (() => {
    const bCfg = cfg?.backup || {};
    const saved = readJsonSafe(path.join(HERE, 'state', 'backup.json'), null);
    return {
      enabled: bCfg.enabled !== false,
      intervalHours: Number(bCfg.intervalHours) || 6,
      dir: bCfg.dir || 'S:\\work-space\\pacx-bot-data',
      hasRemote: Boolean(bCfg.remote),
      lastAt: saved?.at || saved?.started || null,
      copied: saved?.copied ?? null,
      commit: saved?.commit || '',
      push: saved?.push || '',
    };
  })();
  companions.reports.automationSuites = readAutomationSuitesSummary(HERE, pidAlive, {
    pacxRoot: isIsolatedTest ? null : (cfg?.pacxRoot || 'S:\\JOB\\PACX\\PACX'),
    cfg,
    tunnelProbe: getDaemonProbes().mongoTunnel || null,
  });
  {
    const pacxForTasks = cfg?.pacxRoot || 'S:\\JOB\\PACX\\PACX';
    const taskSpecs = isIsolatedTest ? [] : listTaskSpecs(pacxForTasks, HERE);
    companions.reports.taskSpecs = taskSpecs;
    const as = companions.reports.automationSuites;
    const tsum: Record<string, any> = summarizeTaskSpecs(taskSpecs);
    tsum.lastAt = taskSpecs.map((t) => t.lastRunAt).filter(Boolean).sort().pop() || null;
    as.rollup = buildAutomationRollup({ unit: as.unit, api: as.api, perf: as.perf, security: as.security, tasks: tsum });
  }
  companions.reports.smokeBaseline = buildSmokeBaselineReport(cfg?.authBot?.root || 'S:\\work-space\\pacx-auth-bot', HERE);
  const miSaved = isIsolatedTest ? null : readJsonSafe(path.join(HERE, 'state', 'automation', 'minor-issue.json'), null);
  companions.reports.minorIssue = miSaved || {
    running: false,
    tabName: formatMinorIssueTabName(),
    counts: { total: 0, high: 0, medium: 0, low: 0 },
    issues: [],
  };
  const briefByTaskId = new Map();
  for (const b of companions.reports?.cardBriefs || []) {
    if (b?.taskId) briefByTaskId.set(String(b.taskId), b);
  }
  const priOfTask = (id) => {
    const b = briefByTaskId.get(String(id || '').replace(/^#/, ''));
    return { priority: b?.priority || '', priorityRank: Number.isFinite(b?.priorityRank) ? b.priorityRank : 7 };
  };
  if (watchPolicy.ready && Array.isArray(watchPolicy.ready.resume)) {
    watchPolicy.ready.resume = watchPolicy.ready.resume
      .map((x) => {
        const p = Number.isFinite(x.priorityRank) ? { priority: x.priority || '', priorityRank: x.priorityRank } : priOfTask(x.id);
        return { ...x, ...p };
      })
      .sort((a, b) => a.priorityRank - b.priorityRank);
  }
  if (watchPolicy.ready && Array.isArray(watchPolicy.ready.retest)) {
    watchPolicy.ready.retest = watchPolicy.ready.retest
      .map((x) => {
        const p = Number.isFinite(x.priorityRank) ? { priority: x.priority || '', priorityRank: x.priorityRank } : priOfTask(x.id);
        return { ...x, ...p };
      })
      .sort((a, b) => a.priorityRank - b.priorityRank);
  }

  const pending: any[] = tasks
    .filter((t) => !dismissedSet.has(String(t.id)) && !['CLOSED', 'DONE'].includes(String(t.stage || '').toUpperCase()) && HUGO[t.stage])
    .map((t) => { const [what, cmd] = HUGO[t.stage](t.id); const pri = priOfTask(t.id); return { task: t.id, stage: t.stage, what, cmd, message: t.message || '', ...pri }; });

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

  const pacxRootDir = cfg?.pacxRoot || 'S:\\JOB\\PACX\\PACX';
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
      const js = (Object.entries(t.jobs || {}) as [string, any][]).map(([key, j]) => ({
        key, role: roleOfJob(key), label: jobLabel(key), status: j.status, ai: j.ai || '-', fallbackFrom: j.fallbackFrom || null, startedAt: j.startedAt, endedAt: j.endedAt,
        durSec: j.startedAt ? Math.round(((j.endedAt ? Date.parse(j.endedAt) : now) - Date.parse(j.startedAt)) / 1000) : null,
      }));
      const last = js.map((j) => j.endedAt || j.startedAt).filter(Boolean).sort().at(-1) || t.startedAt;
      const pri = priOfTask(t.id);
      return {
        id: t.id, site: t.site, profile: t.profile || orchestrator.profileName, round: t.retestRound || 1, stage: t.stage, message: String(t.message || '').split(/\r?\n/)[0],
        priority: pri.priority, priorityRank: pri.priorityRank,
        done: js.filter((j) => j.status === 'DONE').length, total: js.length, running: js.filter((j) => j.status === 'RUNNING').length,
        cost: t.cost?.usd || 0, costByKind: t.cost?.byKind || {}, updatedAt: last, jobs: js,
      };
    }).sort((a, b) => (a.priorityRank - b.priorityRank) || String(b.updatedAt).localeCompare(String(a.updatedAt)));

  // One entry per running/queued subagent with live transcript tail
  const logsDir = path.join(RUN, 'logs');
  const agents = running.map((r) => ({ ...r, activity: r.status === 'RUNNING' ? activityOfJob(logsDir, r.task, r.key, r.ai) : null }));

  // Per-task progress for the 2D floor view (/office.js)
  const hasGate = (id, n) => fs.existsSync(path.join(RUN, 'gates', `${id}.${n}`));
  const avg = stageAverages(tasks, hasGate);
  const rawById = Object.fromEntries(tasks.map((t) => [String(t.id), t]));
  const stepTasks: Record<number, any[]> = {};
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
  const registry = loadRegistry();
  const agentRegistry = buildAgentRegistry({
    registry,
    genericProbes: getDaemonProbes().generic || {},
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
    registry,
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

  let logTail: string[] = [];
  try { logTail = fs.readFileSync(path.join(HERE, 'logs', 'bot.log'), 'utf8').trim().split(/\r?\n/).slice(-40).reverse(); } catch {}
  const aiSnapshot = buildAiRoutingSnapshot(botRoot, runDir, cfg, orchestrator);
  const tokenStats = (() => {
    let zeroTokenJobs = 0, aiJobs = 0, totalCostUsd = 0, totalTokens = 0, taskCount = 0;
    for (const row of taskRows) {
      taskCount++;
      totalCostUsd += Number(row.cost || 0);
      totalTokens += Number(rawById[String(row.id)]?.cost?.tokens || 0);
      for (const j of row.jobs || []) {
        if (/0 tokens|playwright|node \(0|pacx-auth-bot/i.test(String(j.ai || ''))) zeroTokenJobs++;
        else aiJobs++;
      }
    }
    const totalJobs = zeroTokenJobs + aiJobs;
    return {
      pipelineMode: cfg?.pipelineMode === 'full' ? 'full' : 'fast',
      zeroTokenJobs,
      aiJobs,
      zeroTokenPct: totalJobs ? Math.round((zeroTokenJobs / totalJobs) * 100) : 0,
      totalTasks: taskCount,
      totalCostUsd: +totalCostUsd.toFixed(2),
      avgCostUsd: taskCount ? +(totalCostUsd / taskCount).toFixed(2) : 0,
      totalTokens,
      activeFeatures: [
        cfg?.pipelineMode === 'full' ? 'Luồng Đầy đủ (~20 bước)' : 'Luồng Nhanh (5–7 bước)',
        'Prompt-cache reuse (--exclude-dynamic)',
        'Fast Sonnet/Haiku + Max-Budget cap',
        'Context-pack 3 commits + code signatures (0t)',
        'API lane song song x4 + Audit/Lint 0-token',
        'Ngắt sớm vòng lặp Quota 429/503',
      ],
    };
  })();

  const baseState = {
    generatedAt: new Date(now).toISOString(),
    assetV: ASSET_V, // the page reloads itself when the server was restarted with new scripts
    profile: orchestrator.profileName,
    pipelineMode: tokenStats.pipelineMode,
    tokenStats,
    aiConfig: {
      profile: orchestrator.profileName,
      profiles: Object.keys(orchestrator.aiCfg?.profiles || {}),
      localProfile: orchestrator.aiLocal?.profile || null,
      localAssign: orchestrator.aiLocal?.assign || {},
      profileAssign: orchestrator.aiCfg?.profiles?.[orchestrator.profileName]?.assign || {},
      routing: aiSnapshot.routing,
      availableModels: aiSnapshot.availableModels,
      probe: aiSnapshot.probe,
    },
    lock: readPacxLock().line,
    watch,
    watchPolicy,
    running,
    slots,
    sessions,
    pending,
    autoGate: (() => {
      const policy = { ...DEFAULT_AUTO_GATE, ...(cfg?.autoGate || {}) };
      let decisions = [];
      try { decisions = JSON.parse(fs.readFileSync(path.join(RUN, 'decisions.json'), 'utf8')); } catch { /* none yet */ }
      return { mode: policy.mode, off: fs.existsSync(path.join(RUN, 'state', 'AUTO_GATE_OFF')), gates: policy.gates, maxMatrixAgeHours: policy.maxMatrixAgeHours, stats: shadowStats(decisions, (id, f) => fs.existsSync(path.join(RUN, 'gates', `${id}.${f}`))) };
    })(),
    docPlan: (() => {
      const dp = readJsonSafe(path.join(RUN, 'state', 'doc-plan.json'), { scannedAt: null, scanning: false, batchRunning: false, items: [] });
      if (dp.scanning && dp.scanPid && typeof pidAlive === 'function' && !pidAlive(dp.scanPid)) dp.scanning = false;
      if (dp.batchRunning && dp.batchPid && typeof pidAlive === 'function' && !pidAlive(dp.batchPid)) dp.batchRunning = false;
      const docPacxRoot = isIsolatedTest ? null : (cfg?.pacxRoot || 'S:\\JOB\\PACX\\PACX');
      if (docPacxRoot && Array.isArray(dp.items)) {
        dp.items = dp.items.map((it) => {
          const slug = docItemSlug(it);
          const pState = readDocPartialState(docPacxRoot, slug);
          const followups = readDocDraftFollowups(docPacxRoot, slug, it);
          const canRes = Boolean(pState.hasDraft && (pState.hasPartialPublish || it.status === 'FAILED' || it.status === 'STOPPED'));
          return { ...it, hasPartialResume: canRes, partialNote: pState.partialNote || '', followups };
        });
      }
      return dp;
    })(),
    companions,
    reports: companions.reports,
    agents,
    stepTasks,
    stageDefs: STAGES.map((x) => ({ key: x.key, name: x.name, role: x.role })),
    canAct: typeof act === 'function',
    tasks: taskRows,
    weeklyReportAt: readJsonSafe(path.join(RUN, 'state', 'weekly-reports', 'current.json'), null)?.generatedAt || null,
    totalCost: +taskRows.reduce((s, t) => s + t.cost, 0).toFixed(2),
    logTail,
    // Dynamic 3D AI Office & Real-Time Telemetry Payloads
    agentRegistry,
    workflows,
    officeLayout,
    projects: publicRegistry(registry),
    alerts: currentAlerts,
    events: events.slice(0, 120),
    telemetryAudit,
  };
  return {
    ...baseState,
    attention: buildAttention(baseState, now),
    taskViews: buildTaskViews(baseState),
  };
}

/* Inline SVG icons (stroke = currentColor) used by the page shell. No emoji in the UI. */
const SVG = (d, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${extra}>${d}</svg>`;
const IC = {
  logo: SVG('<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 17.5h7M17.5 14v7"/>'),
  overview: SVG('<path d="M3 13h8V3H3zM13 21h8V11h-8zM13 3v6h8V3zM3 21h8v-6H3z"/>'),
  review: SVG('<path d="M9 11l3 3 8-8"/><path d="M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9"/>'),
  doc: SVG('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>'),
  office: SVG('<path d="M12 2 3 7v10l9 5 9-5V7z"/><path d="M3 7l9 5 9-5M12 12v10"/>'),
  tasks: SVG('<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>'),
  report: SVG('<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>'),
  run: SVG('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M10 9l5 3-5 3z"/>'),
  smoke: SVG('<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>'),
  auth: SVG('<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'),
  trello: SVG('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M8 7v8M16 7v4"/>'),
  events: SVG('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  config: SVG('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  bots: SVG('<rect x="5" y="8" width="14" height="11" rx="2"/><path d="M12 4v4M9 13h.01M15 13h.01M2 13v3M22 13v3"/>'),
  menu: SVG('<path d="M4 6h16M4 12h16M4 18h16"/>'),
  play: SVG('<path d="M7 4v16l13-8z"/>'),
  trash: SVG('<path d="M3 6h18M8 6V4h8v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>'),
};
const NAV_CORE = [
  ['overview', 'Tổng quan', IC.overview, 'Chính'],
  ['review', 'Chờ xử lý', IC.review],
  ['tasks', 'Task & pipeline', IC.tasks],
  ['automation', 'Automation', IC.run, 'Kiểm thử'],
  ['report', 'Báo cáo', IC.report],
  ['smoke', 'Smoke / Hồi quy', IC.smoke],
  ['config', 'Cấu hình', IC.config, 'Quản trị'],
];
const NAV_MORE = [
  ['trello', 'Trello', IC.trello],
  ['auth', 'Auth & 2FA', IC.auth],
  ['weekly-report', 'Báo cáo tuần', IC.doc],
  ['doc-plan', 'Xác nhận Doc', IC.doc],
  ['office', 'Văn phòng 3D', IC.office],
  ['bots', 'Bot đồng hành', IC.bots],
  ['events', 'Sự kiện', IC.events],
  ['cleanup', 'Dọn dẹp', IC.trash],
];
const navItemHtml = (item: string[]) => {
  const [id, label, icon, group] = item;
  return `${group ? `<div class="nav-group" role="presentation">${group}</div>` : ''}<a class="nav-item" href="#${id}" data-sec="${id}" title="${label}" role="tab">${icon}<span class="nav-label">${label}</span><span class="nav-badge" id="badge-${id}" hidden></span></a>`;
};

// asset version: a new value on every server start, so a browser never keeps an old app/3D script
const ASSET_V = Date.now().toString(36);
const PAGE = (refresh, uiLocation) => `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>PACX QA - Bảng điều khiển hợp nhất</title>
<script>window.PACX_UI_LOCATION=${JSON.stringify(uiLocation || null).replace(/</g, '\\u003c')};window.PACX_REFRESH_SEC=${Number(refresh) || 3};window.PACX_ASSET_V="${ASSET_V}";</script>
<link rel="stylesheet" href="/tokens.css?v=${ASSET_V}"><link rel="stylesheet" href="/office.css?v=${ASSET_V}"><link rel="stylesheet" href="/app.css?v=${ASSET_V}"><link rel="stylesheet" href="/theme.css?v=${ASSET_V}">
<script src="/daynight.js?v=${ASSET_V}"></script>
<script type="importmap">{"imports":{"three":"/vendor/three/three.module.js","three/addons/":"/vendor/three/addons/"}}</script>
</head><body>
<div class="app" id="app">
  <aside class="nav" id="nav" aria-label="Điều hướng">
    <div class="nav-head">
      <a class="nav-brand" href="#overview" title="PACX QA - Bảng điều khiển hợp nhất">${IC.logo}<span><b>PACX QA</b><small>Bảng điều khiển hợp nhất</small></span></a>
      <button type="button" class="nav-toggle" id="btnNavToggle" title="Thu gọn / Mở rộng thanh điều hướng" aria-label="Thu gọn / Mở rộng thanh điều hướng"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg></button>
    </div>
    <nav class="nav-list" role="tablist">
      ${NAV_CORE.map(navItemHtml).join('\n      ')}
      <details class="nav-more" id="navMore">
        <summary class="nav-more-sum"><span class="nav-more-chev" aria-hidden="true">▸</span><span class="nav-label">Mở rộng (${NAV_MORE.length})</span></summary>
        <div class="nav-more-list">
          ${NAV_MORE.map(navItemHtml).join('\n          ')}
        </div>
      </details>
    </nav>
    <div class="nav-health" id="navHealth" aria-label="Tình trạng 4 bot"></div>
  </aside>
  <div class="main">
    <header class="topbar">
      <h1 id="secTitle">Tổng quan</h1>
      <span class="px-status is-skipped" id="connPill" title="Kết nối dữ liệu trực tiếp (SSE)">Đang kết nối</span>
      <span class="topbar-meta" id="meta">đang tải...</span>
      <span class="topbar-spacer"></span>
      <a class="px-status is-fail" href="#tasks" id="aiWarnBadge" hidden></a>
      <details class="topbar-ai" id="topbarAi">
        <summary class="btn sm ghost" title="Chọn nhanh Profile & Model AI">AI ▾</summary>
        <div class="topbar-ai-pop">
          <label class="ai-select" title="Profile AI đang dùng cho pipeline"><span>Profile</span><select id="selAiProfile"></select></label>
          <label class="ai-select" title="Chỉnh nhanh model AI cho toàn bộ module không cần Chrome hoặc khôi phục mặc định"><span>Model</span><select id="selAiOverride">
            <option value="">Tuỳ chỉnh riêng</option><option value="reset">Theo mặc định profile</option>
            <option value="all:claude:opus">Tất cả: claude:opus</option><option value="all:claude:sonnet">Tất cả: claude:sonnet</option><option value="all:claude:haiku">Tất cả: claude:haiku</option>
            <option value="all:gemini:gemini-4-carbon">Tất cả: gemini-4-carbon</option><option value="all:gemini:gemini-4-argon">Tất cả: gemini-4-argon</option><option value="all:gemini:gemini-4-hydrogen">Tất cả: gemini-4-hydrogen</option>
            <option value="all:gemini:gemini-3.1-pro-preview">Tất cả: gemini-3.1-pro-preview</option><option value="all:gemini:gemini-3-flash-preview">Tất cả: gemini-3-flash-preview</option><option value="all:gemini:gemini-2.5-flash">Tất cả: gemini-2.5-flash</option>
            <option value="all:gemini:pro">Tất cả: gemini:pro</option><option value="all:gemini:flash">Tất cả: gemini:flash</option>
          </select></label>
          <a class="btn sm" href="#tasks" id="btnAiModules" title="Xem & chọn AI chi tiết theo từng module / bước">Module AI →</a>
        </div>
      </details>
      <div id="pxTheme"></div>
    </header>
    <div class="toast" id="toast" role="status" aria-live="polite" hidden></div>
    <main class="content" id="content">
      <section class="sec" id="sec-overview" data-title="Tổng quan"></section>
      <section class="sec" id="sec-review" data-title="Chờ anh xử lý"></section>
      <section class="sec" id="sec-doc-plan" data-title="Xác nhận Doc"></section>
      <section class="sec sec-office" id="sec-office" data-title="Văn phòng 3D">
        <div class="office-bar">
          <div class="seg" role="group" aria-label="Chế độ xem"><button type="button" data-view="3d" aria-pressed="true">3D</button><button type="button" data-view="2d" aria-pressed="false">2D</button></div>
          <label class="ai-select"><span>Bố cục</span><select id="selTopology"><option value="swarm">Theo hoạt động</option><option value="hierarchy">Theo phân cấp</option><option value="ecosystem">Theo dự án</option></select></label>
          <div class="seg" role="group" aria-label="Góc nhìn"><button type="button" data-cam="overview">Toàn cảnh</button><button type="button" data-cam="iso" aria-pressed="true">Iso</button><button type="button" data-cam="front">Trực diện</button></div>
          <button type="button" class="btn" id="btnLabels" aria-pressed="false" title="Mặc định chỉ hiện nhãn agent đang làm / chờ / lỗi; bấm để hiện tất cả">Hiện mọi nhãn</button>
          <button type="button" class="btn" id="btnFullscreen">Toàn màn hình</button>
          <span class="office-note" id="officeNote"></span>
        </div>
        <div class="office-wrap">
          <div class="stage" id="stageWrap">
            <canvas id="officeCanvas" aria-label="Văn phòng 3D: mỗi bot một khu, mỗi agent một bàn"></canvas>
            <div class="stage-msg" id="stageMsg" hidden></div>
            <div class="stage-legend" aria-hidden="true">
              <span><i style="background:var(--px-running)"></i>Đang làm</span><span><i style="background:var(--px-waiting)"></i>Chờ</span><span><i style="background:var(--px-blocked)"></i>Bị chặn</span><span><i style="background:var(--px-fail)"></i>Lỗi</span><span><i style="background:var(--px-pass)"></i>Xong</span><span><i style="background:var(--px-skipped)"></i>Rảnh</span>
            </div>
          </div>
          <aside class="office-side"><div id="officeInspector"></div><div class="side-title">Agent trong văn phòng</div><div id="officeRoster" class="roster"></div></aside>
        </div>
      </section>
      <section class="sec" id="sec-tasks" data-title="Task & pipeline">
        <div class="card">
          <div class="card-h"><h2>Tầng văn phòng 2D: hiển thị trạng thái task</h2></div>
          <form class="floor-run" id="runForm" onsubmit="return false">
            <span class="muted small" style="flex:1">Chế độ Console (Automation · Hiển thị · Cấu hình · Dọn dẹp): giao &amp; chạy test task qua <b>trello-claude-bot (:3000)</b> và <b>Claude CLI</b> (<code>/qa-run</code> tại <code>S:\\JOB\\PACX\\PACX</code>).</span>
            <label class="floor-toggle"><input type="checkbox" id="showClosed"> hiện task đã xong</label>
          </form>
          <div id="floorMsg" class="floor-msg" hidden></div>
          <div id="floor" class="floor"></div>
        </div>
        <div id="tasksExtra"></div>
      </section>
      <section class="sec" id="sec-automation" data-title="Automation (chạy test)"></section>
      <section class="sec" id="sec-report" data-title="Báo cáo test"></section>
      <section class="sec" id="sec-weekly-report" data-title="Báo cáo tuần (T2–T6)"></section>
      <section class="sec" id="sec-smoke" data-title="Smoke / Hồi quy"></section>
      <section class="sec" id="sec-auth" data-title="Auth"></section>
      <section class="sec" id="sec-trello" data-title="Trello"></section>
      <section class="sec" id="sec-events" data-title="Sự kiện"></section>
      <section class="sec" id="sec-bots" data-title="Bot đồng hành"></section>
      <section class="sec" id="sec-cleanup" data-title="Dọn dẹp &amp; Lưu trữ"></section>
      <section class="sec" id="sec-config" data-title="Cấu hình dự án và bot"><div id="cfgRoot"></div></section>
    </main>
  </div>
</div>
<script src="/ui-shared.js?v=${ASSET_V}"></script>
<script src="/office.js?v=${ASSET_V}"></script>
<script src="/app.js?v=${ASSET_V}"></script>
<script src="/config.js?v=${ASSET_V}"></script>
<script type="module">import("/office3d.js?v=${ASSET_V}").catch((e) => { const m = document.getElementById("stageMsg"); if (m) { m.hidden = false; m.textContent = "Không tải được văn phòng 3D: " + (e && e.message || e) + ". Tải lại trang (Ctrl+F5); nếu vẫn lỗi, mở tab 2D."; } console.error("office3d", e); });</script>
</body></html>`;

export function startDashboard(ctx: Record<string, any>, port: number, refreshSeconds = 3) {
  refreshDaemonProbes();
  let lastAlertCheck = 0;
  const timer = setInterval(async () => {
    const probes = await refreshDaemonProbes();
    try {
      const st = buildState(ctx);
      if (Date.now() - lastAlertCheck >= 60000) {
        lastAlertCheck = Date.now();
        // which bots are up: the two built-in daemons + every generic registry bot with a health URL
        const reg = loadRegistry();
        const name = (id: string) => reg.bots.find((b) => b.id === id)?.name || id;
        const enabled = (id: string) => reg.bots.some((b) => b.id === id && b.enabled);
        const bots: any[] = [];
        if (enabled('pacx-auth-bot')) bots.push({ id: 'pacx-auth-bot', name: name('pacx-auth-bot'), online: Boolean(probes?.authBot) });
        if (enabled('trello-claude-bot')) bots.push({ id: 'trello-claude-bot', name: name('trello-claude-bot'), online: Boolean(probes?.trelloBot) });
        for (const [id, p] of Object.entries(probes?.generic || {}) as [string, any][]) bots.push({ id, name: name(id), online: Boolean(p?.online) });
        currentAlerts = processAlerts(ctx.RUN || ctx.HERE, { bots, reports: st.reports }, { ...(ctx.cfg?.alerts || {}), log: (m: string) => console.log(`[alert] ${m}`) });
        st.alerts = currentAlerts;
      }
      broadcastStateSnapshot(st, 'daemon-probe');
    } catch {}
  }, Math.max(2000, refreshSeconds * 1000));
  timer.unref?.();

  // Real-time fs.watch across all discovered project telemetry directories (debounced at 120ms)
  const watchers: fs.FSWatcher[] = [];
  let watchDebounce: ReturnType<typeof setTimeout> | null = null;
  const triggerLivePush = (sourceLabel: string) => {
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
  const authRoot = ctx.cfg?.authBot?.root || 'S:\\work-space\\pacx-auth-bot';
  const trelloRoot = process.env.PACX_BOT_TRELLOBOT || 'S:\\work-space\\trello-claude-bot';
  const pacxRoot = ctx.cfg?.pacxRoot || 'S:\\JOB\\PACX\\PACX';

  const watchTargets: Array<[string, string]> = [
    [path.join(runDir, 'state'), 'state'],
    [path.join(runDir, 'state', 'weekly-reports'), 'state/weekly-reports'],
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

  const JS = 'text/javascript; charset=utf-8';
  const CSS = 'text/css; charset=utf-8';
  // Whitelist of static files (nothing else under lib/web is served). Vendor files are immutable, so they may be cached.
  const STATIC: Record<string, [string, string, boolean?]> = {
    '/ui-shared.js': ['ui-shared.js', JS],
    '/office.js': ['office.js', JS],
    '/office3d.js': ['office3d.js', JS],
    '/office.css': ['office.css', CSS],
    '/app.js': ['app.js', JS],
    '/config.js': ['config.js', JS],
    '/app.css': ['app.css', CSS],
    '/theme.css': ['theme.css', CSS],
    '/tokens.css': ['tokens.css', CSS],
    '/daynight.js': ['daynight.js', JS],
    '/vendor/three/three.module.js': ['vendor/three/three.module.js', JS, true],
    '/vendor/three/three.core.js': ['vendor/three/three.core.js', JS, true],
    '/vendor/three/addons/controls/OrbitControls.js': ['vendor/three/addons/controls/OrbitControls.js', JS, true],
    '/vendor/three/addons/renderers/CSS2DRenderer.js': ['vendor/three/addons/renderers/CSS2DRenderer.js', JS, true],
    '/vendor/three/addons/environments/RoomEnvironment.js': ['vendor/three/addons/environments/RoomEnvironment.js', JS, true],
    '/vendor/three/addons/geometries/RoundedBoxGeometry.js': ['vendor/three/addons/geometries/RoundedBoxGeometry.js', JS, true],
    '/vendor/three/addons/utils/BufferGeometryUtils.js': ['vendor/three/addons/utils/BufferGeometryUtils.js', JS, true],
    '/vendor/three/LICENSE': ['vendor/three/LICENSE', 'text/plain; charset=utf-8', true],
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

  /*
   * /api/hub: live data of the two companion daemons for the unified dashboard, fetched server side (the browser never
   * calls :3888 or :3000). Vault secrets are stripped here. When a daemon is offline, the files it writes are read
   * from disk instead and the section is marked offline.
   */
  const fetchWorkerJson = (port: number, p: string, timeoutMs = 1800): Promise<any> => new Promise((resolve) => {
    const r = http.get({ host: '127.0.0.1', port, path: p, headers: { accept: 'application/json' }, timeout: timeoutMs }, (res) => {
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { b += d; if (b.length > 8e6) r.destroy(); });
      res.on('end', () => { try { resolve({ ok: (res.statusCode ?? 500) < 400, status: res.statusCode, json: JSON.parse(b) }); } catch { resolve({ ok: false, status: res.statusCode, error: 'bad json' }); } });
    });
    r.on('timeout', () => r.destroy(new Error('timeout')));
    r.on('error', (e: any) => resolve({ ok: false, status: 0, error: e.code || e.message }));
  });
  const pickCards = (c: any) => {
    if (!c || typeof c !== 'object') return null;
    const g = (x: any) => (x ? { gateway: x.gateway || '', otpVerified: x.otpVerified, otpNote: x.otpNote || '', cards: Object.fromEntries((Object.entries(x.cards || {}) as [string, any][]).map(([k, v]) => [k, { number: v.number || '', expiry: v.expiry || '', cvc: v.cvc || v.cvv || '', otp: v.otp || '', description: v.description || '', role: v.role || 'success', inDocs: v.inDocs, postalCode: v.postalCode || '' }])) } : null);
    return { checkedAt: c._meta?.checkedAt || c._meta?.verifiedAt || null, stripe: g(c.stripe), xendit: g(c.xendit) };
  };
  const trimCommitSmoke = (c: any) => (c ? {
    branch: c.branch || 'staging', head: c.head || null, lastCheckedAt: c.lastCheckedAt || null, lastError: c.lastError || '', running: c.running || null, mode: c.mode || '',
    runs: (c.runs || []).slice(0, 15).map((r: any) => {
      const bySite: Record<string, any[]> = {};
      for (const x of r.results || []) (bySite[x.site] ||= []).push({ flow: x.flow, status: x.status, reason: String(x.reason || '').slice(0, 200), verified: x.verified !== false });
      const im = r.impact || null;
      const impact = im ? { modules: (im.modules || []).slice(0, 30).map((m: any) => ({ module: m.module || m.name || String(m), files: Array.isArray(m.files) ? m.files.length : Number(m.files) || 0, flows: m.flows || [] })), traceabilityGaps: (im.traceabilityGaps || []).slice(0, 20), fallback: im.fallback ?? null, source: im.source || null } : null;
      return { sha: String(r.sha || '').slice(0, 9), subject: String(r.subject || '').slice(0, 140), author: r.author || '', at: r.at || r.endedAt || r.startedAt || null, cards: r.cards || [], commits: r.commitCount || 1, flows: r.flows || '', mode: r.mode || '', suite: r.suite || '', impact, overall: r.overall || null, overallVerified: r.overallVerified || null, counts: r.counts || null, regression: r.regression || null, failureSheet: r.failureSheet || '', bySite, pr: r.pr || null };
    }),
  } : null);
  const trimTrelloReport = (r: any) => {
    const todayKey = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    const rawMsgs = Array.isArray(r.discordMessages) ? r.discordMessages : [];
    const todayMsgs = rawMsgs.filter((m: any) => m && m.id && (m.dayKey || todayKey) === todayKey).slice(0, 50);
    return {
      poller: r.poller || null, runner: r.runner || '', uptime: r.uptime ?? null,
      cardBriefs: (Array.isArray(r.cardBriefs) ? r.cardBriefs : Object.values(r.cardBriefs || {}))
        .sort((a: any, b: any) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))).slice(0, 60)
        .map((b: any) => ({ taskId: b.taskId || '', cardId: b.cardId || '', name: String(b.name || '').slice(0, 160), url: /^https:\/\/trello\.com\//.test(b.url || '') ? b.url : '', list: b.list || '', sites: b.sites || [], branch: b.branch || '', acCount: (b.acceptance || []).length, links: (b.links || []).length, touchesAuthPayment: Boolean(b.touchesAuthPayment), gaps: (b.gaps || []).slice(0, 6), updatedAt: b.updatedAt || null })),
      pendingUat: r.pendingUat || {},
      prs: (Array.isArray(r.prs) ? r.prs : []).slice(0, 30),
      debounce: r.debounce || {},
      commitSmoke: trimCommitSmoke(r.commitSmoke),
      discordDayKey: r.discordDayKey || todayKey,
      discordMessages: todayMsgs,
      discordAutoEnabled: r.discordAutoEnabled !== undefined ? Boolean(r.discordAutoEnabled) : true,
      discordEnvEnabled: r.discordEnvEnabled !== undefined ? Boolean(r.discordEnvEnabled) : true,
    };
  };
  const hubState: { at: number; data: any; pending: Promise<any> | null } = { at: 0, data: null, pending: null };
  const getHub = () => {
    if (hubState.data && Date.now() - hubState.at < 2000) return Promise.resolve(hubState.data);
    if (hubState.pending) return hubState.pending;
    hubState.pending = (async () => {
      const authRootH = ctx.cfg?.authBot?.root || 'S:\\work-space\\pacx-auth-bot';
      const trelloRootH = process.env.PACX_BOT_TRELLOBOT || 'S:\\work-space\\trello-claude-bot';
      const [st, acc, cards, feats, rep] = await Promise.all([
        fetchWorkerJson(3888, '/api/status'), fetchWorkerJson(3888, '/api/vault/accounts'), fetchWorkerJson(3888, '/api/payment/cards'),
        fetchWorkerJson(3888, '/api/features'), fetchWorkerJson(3000, '/api/report'),
      ]);
      const diskFeatures = readJsonSafe(path.join(authRootH, 'data', 'site-features.json'), null);
      const auth = {
        online: Boolean(st.ok), error: st.ok ? '' : String(st.error || st.status || 'offline'), source: st.ok ? 'live' : 'disk',
        status: st.ok ? st.json : null,
        accounts: acc.ok && Array.isArray(acc.json) ? acc.json.map((a) => ({ name: a.name || '', email: a.email || '', issuer: a.issuer || '', country: a.country || '', userType: a.userType || '', env: a.env || '', digits: a.digits || 6, period: a.period || 30, updatedAt: a.updatedAt || null, hasSecret: Boolean(a.secret) })) : null,
        accountsError: acc.ok ? '' : String(acc.json?.error || acc.error || acc.status || ''),
        cards: pickCards(cards.ok ? cards.json : readJsonSafe(path.join(authRootH, 'data', 'test-cards.json'), null)),
        features: feats.ok ? feats.json : { corporate: { SG: true, MY: false, TH: false, PH: false, ...(diskFeatures?.corporate || {}) }, updatedAt: diskFeatures?.updatedAt || null },
        testAccounts: readJsonSafe(path.join(authRootH, 'data', 'test-accounts.json'), null),
      };
      let trello;
      if (rep.ok && rep.json) trello = { online: true, source: 'live', error: '', report: trimTrelloReport(rep.json) };
      else {
        const dd = path.join(trelloRootH, 'data');
        const sentDoc = readJsonSafe(path.join(dd, 'discord-sent-messages.json'), {});
        const discordSettings = readJsonSafe(path.join(dd, 'discord-settings.json'), {});
        trello = {
          online: false, source: 'disk', error: String(rep.error || rep.status || 'offline'),
          report: trimTrelloReport({ cardBriefs: readJsonSafe(path.join(dd, 'card-briefs.json'), {}), pendingUat: readJsonSafe(path.join(dd, 'pending-uat.json'), {}), prs: readJsonSafe(path.join(dd, 'pr-events.json'), []), debounce: readJsonSafe(path.join(dd, 'pending-failure-debounce.json'), {}), commitSmoke: readJsonSafe(path.join(dd, 'commit-smoke.json'), null), discordDayKey: sentDoc.dayKey, discordMessages: sentDoc.items, discordAutoEnabled: discordSettings?.autoEnabled !== false }),
        };
      }
      const data = { generatedAt: new Date().toISOString(), auth, trello };
      hubState.data = data; hubState.at = Date.now();
      return data;
    })().finally(() => { hubState.pending = null; });
    return hubState.pending;
  };

  const srv = http.createServer((req, res) => {
    const host = String(req.headers.host || '');
    const hasProxyHeaders = Boolean(req.headers['cf-connecting-ip'] || req.headers['cf-ray'] || req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']);
    const isDirectLocal = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) && !hasProxyHeaders;
    const proto = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
    const urlObj = new URL(req.url || '/', `${proto}://${host || '127.0.0.1'}`);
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
    if (pathname === '/api/quality') {
      // test-case quality per task (lib/quality.mjs, same as `bot quality <ID>`): ?id=346&id=353 (read-only)
      const pacxRootQ = ctx.cfg?.pacxRoot || 'S:\\JOB\\PACX\\PACX';
      const ids = [...new Set(urlObj.searchParams.getAll('id').flatMap((x) => String(x).split(',')).map((x) => x.trim().replace(/^#/, '')).filter((x) => /^[\w-]{1,40}$/.test(x)))].slice(0, 40);
      const items: Record<string, any> = {};
      for (const id of ids) { try { items[id] = readTaskQuality(pacxRootQ, id, path.join(pacxRootQ, 'outputs', 'reports', id, 'orchestrator')); } catch { items[id] = null; } }
      return json(200, { items });
    }
    if (pathname === '/api/hub') {
      getHub().then((h) => json(200, h), (e) => json(500, { ok: false, error: String(e?.message || e) }));
      return;
    }
    if (pathname === '/api/weekly-report' && req.method === 'GET') {
      try {
        const pacxRootW = ctx.cfg?.pacxRoot || 'S:\\JOB\\PACX\\PACX';
        const trelloRootW = process.env.TRELLO_BOT_ROOT || 'S:\\work-space\\trello-claude-bot';
        const curFile = path.join(runDir, 'state', 'weekly-reports', 'current.json');
        const forceRefresh = urlObj.searchParams.get('refresh') === '1';
        const currentWeekKey = getReportingWeekWindow(Date.now(), ctx.cfg?.weeklyReport?.utcOffsetHours ?? 7).weekKey;
        let report = !forceRefresh ? readJsonSafe(curFile, null) : null;
        if (!report || report?.week?.weekKey !== currentWeekKey) {
          report = generateAndSaveWeeklyReport({
            pacxRoot: pacxRootW,
            runDir,
            trelloRoot: trelloRootW,
            botCfg: ctx.cfg || {},
          });
        }
        return json(200, { ok: true, report });
      } catch (e: any) {
        return json(500, { ok: false, error: String(e?.message || e) });
      }
    }
    if (pathname === '/api/weekly-report/refresh' && req.method === 'POST') {
      const origin = String(req.headers.origin || '');
      const fwdHost = String(req.headers['x-forwarded-host'] || host);
      const okOrigin = !origin || origin === `http://${host}` || (!isDirectLocal && dashToken && (origin === `https://${fwdHost}` || origin === `https://${host}`));
      if (req.headers['x-pacx-dash'] !== '1' || !okOrigin) return json(403, { ok: false, error: 'forbidden' });
      const pacxRootW = ctx.cfg?.pacxRoot || 'S:\\JOB\\PACX\\PACX';
      const trelloRootW = process.env.TRELLO_BOT_ROOT || 'S:\\work-space\\trello-claude-bot';
      syncDiscordChannelForWeek({ runDir, trelloRoot: trelloRootW })
        .then(async (syncRes) => {
          try { await verifyWeeklyTaskSheets({ runDir, trelloRoot: trelloRootW }); } catch { /* best effort */ }
          const report = generateAndSaveWeeklyReport({
            pacxRoot: pacxRootW,
            runDir,
            trelloRoot: trelloRootW,
            botCfg: ctx.cfg || {},
            discordSyncWarning: syncRes?.ok ? undefined : syncRes?.error,
          });
          return json(200, { ok: true, report });
        })
        .catch((e: any) => json(500, { ok: false, error: String(e?.message || e) }));
      return;
    }
    // the worker proxies: reads pass; anything that changes state needs the same guard as /api/action (custom header,
    // JSON or no body, this dashboard as Origin), so a page on another site cannot drive pacx-auth-bot or trello-bot
    if ((pathname.startsWith('/api/auth/') || pathname.startsWith('/api/trello/')) && !['GET', 'HEAD'].includes(req.method || '')) {
      const origin = String(req.headers.origin || '');
      const fwdHost = String(req.headers['x-forwarded-host'] || host);
      const okOrigin = !origin || origin === `http://${host}` || (!isDirectLocal && dashToken && (origin === `https://${fwdHost}` || origin === `https://${host}`));
      if (req.headers['x-pacx-dash'] !== '1' || !okOrigin) return json(403, { ok: false, error: 'forbidden' });
    }
    if (pathname.startsWith('/api/auth/')) {
      return proxyToWorker(req, res, 3888, '/api/' + pathname.slice('/api/auth/'.length) + urlObj.search);
    }
    if (pathname.startsWith('/api/trello/')) {
      return proxyToWorker(req, res, 3000, '/api/' + pathname.slice('/api/trello/'.length) + urlObj.search);
    }

    const stat = STATIC[pathname];
    if (stat) {
      try {
        const baseDir = (stat[1] === JS && !stat[2] && fs.existsSync(path.join(WEB_JS, stat[0]))) ? WEB_JS : WEB;
        const body = fs.readFileSync(path.join(baseDir, stat[0]));
        res.writeHead(200, { 'content-type': stat[1], 'cache-control': stat[2] ? 'public, max-age=86400' : 'no-store' });
        return res.end(body);
      } catch { res.writeHead(404); return res.end(); }
    }
    /*
     * Actions (run / approve / stop / smoke). Same effect as typing the bot command. Guards against other websites calling it:
     * POST only, JSON only, the custom header x-pacx-dash (a cross-site page cannot send it without a CORS preflight,
     * which this server never answers) and, when the browser sends Origin, it must be this dashboard.
     */
    /*
     * Admin (section "Cấu hình"): only the owner's account may read the full registry or change it. Same cross-site
     * guard as /api/action, plus a session cookie (HttpOnly, SameSite=Strict) from /api/admin/login.
     */
    if (pathname.startsWith('/api/admin/')) {
      const cookies = parseCookie(req.headers.cookie);
      const token = cookies[admin.SESSION_COOKIE];
      const user = admin.sessionUser(token);
      const ip = String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '?');
      const secure = proto === 'https';
      if (pathname === '/api/admin/me' && req.method === 'GET') {
        const acc = admin.readAccount();
        return json(200, { ok: true, hasAccount: Boolean(acc), user, lockedMin: admin.lockedFor(ip) });
      }
      if (pathname === '/api/admin/registry' && req.method === 'GET') {
        if (!user) return json(401, { ok: false, error: 'Cần đăng nhập' });
        const reg = loadRegistry();
        return json(200, { ok: true, registry: { projects: reg.projects, bots: reg.bots }, errors: reg.errors, warnings: reg.warnings, source: reg.source, log: admin.readAuditLog(runDir) });
      }
      if (pathname === '/api/admin/integrations' && req.method === 'GET') {
        if (!user) return json(401, { ok: false, error: 'Cần đăng nhập' });
        return json(200, { ok: true, integrations: integrations.loadIntegrations() });
      }
      if (pathname === '/api/admin/schedules' && req.method === 'GET') {
        if (!user) return json(401, { ok: false, error: 'Cần đăng nhập' });
        fetchLiveAuthScheduler(runDir).then((auth) => {
          const schedules = loadUnifiedSchedules(runDir, ctx.cfg || {});
          return json(200, { ok: true, schedules, auth: { online: auth.online, status: auth.status } });
        }).catch((e) => json(500, { ok: false, error: e?.message || String(e) }));
        return;
      }
      if (pathname === '/api/admin/auth/status' && req.method === 'GET') {
        if (!user) return json(401, { ok: false, error: 'Cần đăng nhập' });
        http.get('http://127.0.0.1:3888/api/status', { timeout: 3000 }, (pRes) => {
          let raw = '';
          pRes.on('data', (c) => { raw += c; });
          pRes.on('end', () => {
            try { return json(200, { ok: true, status: JSON.parse(raw || '{}') }); } catch { return json(502, { ok: false, error: 'Bad auth-bot status' }); }
          });
        }).on('error', (e) => json(502, { ok: false, error: `pacx-auth-bot offline: ${e.message}` }));
        return;
      }
      const origin = String(req.headers.origin || '');
      const fwdHost = String(req.headers['x-forwarded-host'] || host);
      const validOrigin = !origin || origin === `http://${host}` || (!isDirectLocal && dashToken && (origin === `https://${fwdHost}` || origin === `http://${fwdHost}` || origin === `https://${host}`));
      if (req.method !== 'POST' || req.headers['x-pacx-dash'] !== '1' || !/^application\/json/.test(String(req.headers['content-type'] || '')) || !validOrigin) return json(403, { ok: false, error: 'forbidden' });
      let body = '';
      req.on('data', (d) => { body += d; if (body.length > 200000) req.destroy(); });
      req.on('end', () => {
        let o; try { o = JSON.parse(body || '{}'); } catch { return json(400, { ok: false, error: 'bad json' }); }
        try {
          if (pathname === '/api/admin/login') {
            const r = admin.login(o.username, o.password, ip);
            if (!r.ok) { admin.auditLog(runDir, `login-fail ip=${ip}`); return json(401, { ok: false, error: r.error }); }
            admin.auditLog(runDir, `login user=${r.user} ip=${ip}`);
            res.setHeader('Set-Cookie', admin.cookieHeader(r.token, r.maxAgeSec, secure));
            return json(200, { ok: true, user: r.user });
          }
          if (pathname === '/api/admin/logout') {
            admin.logout(token);
            res.setHeader('Set-Cookie', admin.cookieHeader('', 0, secure));
            return json(200, { ok: true });
          }
          if (!user) return json(401, { ok: false, error: 'Cần đăng nhập' });
          if (pathname === '/api/admin/registry') {
            const r = saveRegistry(o.registry || {}, { by: user });
            if (!r.ok) return json(400, { ok: false, errors: r.errors, warnings: r.warnings });
            queueFirestoreSync('qa_config', 'projects', r.registry, { runDir, rootDir: ctx.HERE || runDir });
            admin.auditLog(runDir, `save-registry user=${user} projects=${r.registry.projects.map((p) => p.id).join(',')} bots=${r.registry.bots.map((b) => b.id + (b.enabled ? '' : '(off)')).join(',')}`);
            try { broadcastStateSnapshot(buildState(ctx), 'config/projects.json'); } catch { /* next tick */ }
            return json(200, { ok: true, warnings: r.warnings, registry: { projects: r.registry.projects, bots: r.registry.bots }, log: admin.readAuditLog(runDir) });
          }
          if (pathname === '/api/admin/autogate') {
            // the kill switch of the live auto-gate (same file as `node bot.mjs autogate off`)
            const off = path.join(runDir, 'state', 'AUTO_GATE_OFF');
            if (o.on === false) { fs.mkdirSync(path.dirname(off), { recursive: true }); fs.writeFileSync(off, new Date().toISOString() + ' off by ' + user + ' (dashboard)' + String.fromCharCode(10)); }
            else if (o.on === true) { try { fs.unlinkSync(off); } catch { /* already on */ } }
            admin.auditLog(runDir, `autogate-${fs.existsSync(off) ? 'off' : 'on'} user=${user}`);
            try { broadcastStateSnapshot(buildState(ctx), 'autogate'); } catch { /* next tick */ }
            return json(200, { ok: true, off: fs.existsSync(off) });
          }
          if (pathname === '/api/admin/watch-auto-ai') {
            const enabled = Boolean(o.on ?? o.autoResumeAi);
            const polFile = path.join(runDir, 'state', '_watch-policy.json');
            const prevPol = readJsonSafe(polFile, {}) || {};
            const flagOn = path.join(runDir, 'state', 'WATCH_AUTO_AI_ON');
            fs.mkdirSync(path.dirname(polFile), { recursive: true });
            fs.writeFileSync(polFile, JSON.stringify({ ...prevPol, autoResumeAi: enabled, updatedAt: new Date().toISOString(), by: user }, null, 2));
            if (enabled) fs.writeFileSync(flagOn, new Date().toISOString() + ' by ' + user + String.fromCharCode(10));
            else try { fs.unlinkSync(flagOn); } catch { /* already off */ }
            admin.auditLog(runDir, `watch-auto-ai-${enabled ? 'on' : 'off'} user=${user}`);
            try { broadcastStateSnapshot(buildState(ctx), 'watch-policy'); } catch { /* next tick */ }
            return json(200, { ok: true, autoResumeAi: enabled });
          }
          if (pathname === '/api/admin/in-progress') {
            const enabled = Boolean(o.on ?? o.allowInProgress);
            const polFile = path.join(runDir, 'state', '_watch-policy.json');
            const prevPol = readJsonSafe(polFile, {}) || {};
            const flagOn = path.join(runDir, 'state', 'ALLOW_IN_PROGRESS_ON');
            fs.mkdirSync(path.dirname(polFile), { recursive: true });
            fs.writeFileSync(polFile, JSON.stringify({ ...prevPol, allowInProgress: enabled, updatedAt: new Date().toISOString(), by: user }, null, 2));
            if (enabled) fs.writeFileSync(flagOn, new Date().toISOString() + ' by ' + user + String.fromCharCode(10));
            else try { fs.unlinkSync(flagOn); } catch { /* already off */ }
            admin.auditLog(runDir, `allow-in-progress-${enabled ? 'on' : 'off'} user=${user}`);
            try { broadcastStateSnapshot(buildState(ctx), 'watch-policy'); } catch { /* next tick */ }
            return json(200, { ok: true, allowInProgress: enabled });
          }
          if (pathname === '/api/admin/schedules') {
            saveUnifiedSchedules(runDir, o || {}, ctx.cfg || {}, { updatedBy: user }).then((r) => {
              admin.auditLog(runDir, `save-schedules user=${user} authOnline=${r.authOnline}`);
              try { broadcastStateSnapshot(buildState(ctx), 'schedules'); } catch { /* next tick */ }
              return json(200, r);
            }).catch((e) => json(400, { ok: false, error: e?.message || String(e) }));
            return;
          }
          if (pathname === '/api/admin/probe') {
            // "Kiểm tra kết nối" before saving a bot: only 127.0.0.1, a valid port and a path starting with "/"
            const port = Number(o.port), p = String(o.path || '/');
            if (!(Number.isInteger(port) && port > 0 && port < 65536) || !p.startsWith('/') || /\s/.test(p)) return json(400, { ok: false, error: 'Cổng hoặc đường dẫn không hợp lệ' });
            probeHealth(`http://127.0.0.1:${port}${p}`, 2500).then((r) => json(200, { ok: true, online: r.online, status: r.status, error: r.error || '', sample: r.json ? JSON.stringify(r.json).slice(0, 300) : '' }));
            return;
          }
          if (pathname === '/api/admin/password') {
            admin.changePassword(o.current, o.next);
            admin.auditLog(runDir, `password-changed user=${user}`);
            res.setHeader('Set-Cookie', admin.cookieHeader('', 0, secure));
            return json(200, { ok: true, relogin: true });
          }
          if (pathname === '/api/admin/integrations') {
            const r = integrations.saveIntegrations(o || {});
            if (!r.ok) return json(400, { ok: false, errors: r.errors });
            try {
              const p = integrations.defaultPaths().settingsFile;
              const rawIntg = JSON.parse(fs.readFileSync(p, 'utf8'));
              queueFirestoreSync('qa_config', 'integrations', rawIntg, { runDir, rootDir: ctx.HERE || runDir });
            } catch { /* non-fatal */ }
            const dbList = (r.integrations?.databases || []).map((d) => `${d.id}${d.enabled ? '' : '(off)'}`).join(',');
            admin.auditLog(runDir, `save-integrations user=${user} postman=${r.integrations?.postman?.enabled ? r.integrations.postman.mode : 'off'} db=${dbList}`);
            return json(200, { ok: true, integrations: r.integrations, sync: r.sync, log: admin.readAuditLog(runDir) });
          }
          if (pathname === '/api/admin/integrations/test-postman') {
            integrations.testPostmanConnection({ apiKey: o.apiKey, mode: o.mode })
              .then((r) => json(200, r), (e) => json(400, { ok: false, error: String(e?.message || e) }));
            return;
          }
          if (pathname === '/api/admin/integrations/connect-postman') {
            integrations.connectAndSavePostman({ apiKey: o.apiKey, mode: o.mode, workspaceId: o.workspaceId })
              .then((r: any) => {
                if (r?.ok) {
                  try {
                    const p = integrations.defaultPaths().settingsFile;
                    const rawIntg = JSON.parse(fs.readFileSync(p, 'utf8'));
                    queueFirestoreSync('qa_config', 'integrations', rawIntg, { runDir, rootDir: ctx.HERE || runDir });
                  } catch { /* non-fatal */ }
                  admin.auditLog(runDir, `connect-postman user=${user} account=${r.integrations?.postman?.accountUser || ''} ws=${r.integrations?.postman?.workspaceId || ''}`);
                }
                return json(r?.ok ? 200 : 400, { ...r, log: admin.readAuditLog(runDir) });
              }, (e) => json(400, { ok: false, error: String(e?.message || e) }));
            return;
          }
          if (pathname === '/api/admin/integrations/test-mongo') {
            integrations.testMongoConnection(o.site, { password: o.password, customUri: o.customUri, db: o.db })
              .then((r) => json(200, r), (e) => json(400, { ok: false, error: String(e?.message || e) }));
            return;
          }
          if (pathname === '/api/admin/integrations/sync-compass') {
            integrations.connectAllMongoForCompass()
              .then((r: any) => {
                admin.auditLog(runDir, `sync-compass user=${user} updated=${(r.compassSync?.updated || []).map((u: any) => `${u.id}:${u.hostPort}`).join(',')}`);
                return json(200, { ...r, log: admin.readAuditLog(runDir) });
              }, (e) => json(400, { ok: false, error: String(e?.message || e) }));
            return;
          }
          if (pathname === '/api/admin/auth/firebase-pull' || pathname === '/api/admin/auth/firebase-login' || pathname === '/api/admin/auth/vault-clear' || pathname === '/api/admin/auth/vault-pin') {
            const targetPath = pathname === '/api/admin/auth/firebase-login'
              ? '/api/firebase/login'
              : pathname === '/api/admin/auth/vault-clear'
                ? '/api/vault/clear'
                : pathname === '/api/admin/auth/vault-pin'
                  ? '/api/firebase/pin'
                  : '/api/firebase/pull';
            const bodyObj = pathname === '/api/admin/auth/firebase-login'
              ? { email: String(o.email || '').trim(), password: String(o.password || ''), pin: typeof o.pin === 'string' ? o.pin.trim() : '', remember: o.remember !== false }
              : pathname === '/api/admin/auth/vault-clear'
                ? {}
                : pathname === '/api/admin/auth/vault-pin'
                  ? (o.clear ? { clear: true } : { pin: typeof o.pin === 'string' ? o.pin.trim() : '', persist: true })
                  : { pin: typeof o.pin === 'string' ? o.pin.trim() : '', remember: o.remember !== false, replace: o.replace !== false };
            const payload = JSON.stringify(bodyObj);
            const pReq = http.request({
              host: '127.0.0.1',
              port: 3888,
              path: targetPath,
              method: 'POST',
              headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
              timeout: 20000,
            }, (pRes) => {
              let raw = '';
              pRes.on('data', (c) => { raw += c; });
              pRes.on('end', () => {
                let parsed: Record<string, any> = {};
                try { parsed = JSON.parse(raw || '{}'); } catch {}
                if (pRes.statusCode && pRes.statusCode >= 200 && pRes.statusCode < 300 && parsed.success) {
                  admin.auditLog(runDir, `${pathname.split('/').pop()} user=${user} count=${parsed.pulledAccounts ?? parsed.totalAccounts ?? 0}`);
                  try { refreshDaemonProbes().then(() => broadcastStateSnapshot(buildState(ctx), 'auth-pull')).catch(() => {}); } catch {}
                  return json(200, { ok: true, ...parsed });
                }
                return json(pRes.statusCode || 500, { ok: false, error: parsed.error || `HTTP ${pRes.statusCode}` });
              });
            });
            pReq.on('error', (e) => json(502, { ok: false, error: `Không kết nối được pacx-auth-bot (:3888): ${e.message}` }));
            pReq.on('timeout', () => { pReq.destroy(); json(504, { ok: false, error: 'Hết thời gian chờ pacx-auth-bot' }); });
            pReq.end(payload);
            return;
          }
          return json(404, { ok: false, error: 'not found' });
        } catch (e) { return json(400, { ok: false, error: String(e.message || e) }); }
      });
      return;
    }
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
      return res.end(PAGE(refreshSeconds, ctx.cfg?.ui?.location || null));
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
