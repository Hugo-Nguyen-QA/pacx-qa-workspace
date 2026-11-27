/**
 * Decision advisor: proposes what Hugo would most likely decide for each item waiting on him, from live evidence
 * (auth-bot smoke/regression matrix, per-site gateway, test-card drift, commit smoke, card brief).
 * It only PROPOSES. Gates (Gate 1, Gate 2 before the 2 live weeks end, Gate 4, Gate 5) stay Hugo's: `binding` says so.
 * Rules and the business flow behind them: skills/pacx-decision/SKILL.md.
 */

import fs from 'node:fs';
import path from 'node:path';

const BINDING = new Set(['WAITING_GATE5', 'WAITING_FOR_FIX', 'NEED_HUMAN', 'NEED_LOGIN', 'REVIEW_FAILED']);
const CORE_FLOWS = ['login-storefront', 'purchase'];

function sitesOf(site) {
  return String(site || '').split(/[,\s/]+/).map((s) => s.trim().toUpperCase()).filter((s) => /^(SG|MY|TH|PH)$/.test(s));
}

/**
 * Cells of the latest matrix, overridden per site/flow by a NEWER quick smoke (reports/latest-smoke.json):
 * smoke covers login/cart fast, the matrix keeps purchase/register.
 */
export function mergedCells(matrix: any, smoke: any) {
  const by = new Map<string, any>((matrix?.cells || []).map((c: any) => [`${c.site}|${c.flow}`, c]));
  const newer = smoke && Date.parse(smoke.generatedAt || '') > Date.parse(matrix?.generatedAt || '') ;
  if (smoke && (newer || !matrix)) for (const c of smoke.cells || []) by.set(`${c.site}|${c.flow}`, { ...c, fromSmoke: true });
  return [...by.values()];
}

/** Evidence lines about the sites of a task, from the latest matrix (+ newer smoke). */
function matrixFacts(matrix: any, sites: string[], smoke: any) {
  const cells = mergedCells(matrix, smoke).filter((c) => !sites.length || sites.includes(c.site));
  const by = (s: string) => cells.filter((c) => c.status === s);
  // a FAIL of a flow not yet confirmed on staging (verified:false, pacx-auth-bot registry.ts) is shown to Hugo, it does not hold a gate
  const fails = by('FAIL');
  return { cells, fail: fails.filter((c) => c.verified !== false), unverifiedFail: fails.filter((c) => c.verified === false), blocked: by('BLOCKED'), pass: by('PASS'), at: matrix?.generatedAt || smoke?.generatedAt || null };
}

const fmt = (cs: any[]) => cs.slice(0, 4).map((c) => `${c.site} ${c.flow}`).join(', ') + (cs.length > 4 ? ` +${cs.length - 4}` : '');

/**
 * @param {{task:string, stage:string}} item
 * @param {object} reports companions.reports (see dashboard.mjs)
 * @param {{site?:string, evidence?:{spec?:{passed:number,failed:number,skipped:number,updated?:string}|null, authSmoke?:{overall:string}|null}}} [task]
 *        evidence = per-task results (source 6): outputs/reports/<ID>/playwright-run.md and auth-smoke.json
 * @returns {{verdict:'GO'|'HOLD'|'ASK', binding:boolean, summary:string, reasons:string[], evidence:string[]}}
 */
export function advise(item: any, reports: Record<string, any> = {}, task: Record<string, any> = {}) {
  const reasons: string[] = [];
  const evidence: string[] = [];
  const sites = sitesOf(task.site);
  const brief = (reports.cardBriefs || []).find((b: any) => String(b.taskId) === String(item.task));
  const touchesMoney = Boolean(brief?.touchesAuthPayment) || sites.length === 0;
  const m = matrixFacts(reports.authMatrix, sites, reports.authSmoke);
  const intel = reports.gatewayIntel?.gateways || {};
  const lastRun = reports.commitSmoke?.runs?.[0];
  let verdict: 'GO' | 'HOLD' | 'ASK' = 'GO';

  // 1. staging evidence
  if (!reports.authMatrix && !reports.authSmoke) { reasons.push('chưa có ma trận smoke 4 site của auth-bot'); verdict = 'HOLD'; }
  else if (m.fail.length) {
    reasons.push(`smoke FAIL: ${fmt(m.fail)}`); evidence.push(...m.fail.slice(0, 3).map((c) => `${c.site} ${c.flow}: ${c.reason}`));
    verdict = 'HOLD';
  } else if (m.blocked.length && !m.pass.length) {
    reasons.push('staging chưa kiểm được (VPN/mạng?), smoke toàn BLOCKED'); evidence.push(m.blocked[0]?.reason || '');
    verdict = 'HOLD';
  } else if (m.blocked.length) {
    reasons.push(`một phần smoke BLOCKED: ${fmt(m.blocked)}`);
    verdict = 'ASK';
  } else {
    reasons.push(`smoke ${m.pass.length} PASS, 0 FAIL`);
  }
  if (m.unverifiedFail.length) {
    reasons.push(`luồng mới chưa kiểm chứng trên staging FAIL: ${fmt(m.unverifiedFail)} (cần xem lỗi thật hay selector)`);
    if (verdict === 'GO') verdict = 'ASK';
  }
  // latest commit / PR impact run (only the flows related to the change)
  const imp = reports.authImpact;
  const impAt = Date.parse(imp?.endedAt || imp?.generatedAt || imp?.startedAt || 0) || 0;
  const matrixAt = Date.parse(reports.authMatrix?.generatedAt || reports.authMatrix?.endedAt || 0) || 0;
  const impStale = impAt && matrixAt && impAt < matrixAt; // a newer full matrix supersedes the older commit run
  const impFail = impStale ? [] : (imp?.cells || []).filter((c) => c.status === 'FAIL' && c.verified !== false && (!sites.length || sites.includes(c.site)));
  if (impFail.length) { reasons.push(`test theo thay đổi (${imp.trigger || 'impact'}) FAIL: ${fmt(impFail)}`); verdict = 'HOLD'; }
  const missingCore = CORE_FLOWS.filter((f) => sites.length && !m.cells.some((c) => c.flow === f && c.status === 'PASS'));
  if (touchesMoney && reports.authMatrix && missingCore.length && verdict === 'GO') {
    reasons.push(`task đụng đăng nhập/thanh toán nhưng chưa có PASS cho: ${missingCore.join(', ')}`); verdict = 'ASK';
  }

  // 2. gateway facts
  for (const s of sites) {
    const g = reports.siteGateways?.[s];
    if (g?.expected && g?.gateway && g.expected.toLowerCase() !== g.gateway.toLowerCase()) {
      reasons.push(`${s} đổi cổng thanh toán: mong ${g.expected}, thực tế ${g.gateway}`); verdict = 'HOLD';
    }
  }
  for (const [name, v] of Object.entries(intel) as [string, any][]) {
    if (v?.status === 'DRIFT') { reasons.push(`thẻ test ${name} lệch tài liệu chính thức`); if (verdict === 'GO') verdict = 'ASK'; }
  }

  // 2b. per-task evidence (source 6)
  const spec = task.evidence?.spec;
  if (spec) {
    if (spec.failed > 0) { reasons.push(`spec của task FAIL ${spec.failed} case`); verdict = 'HOLD'; }
    else if (spec.skipped > 0) { reasons.push(`spec của task bỏ qua ${spec.skipped} case (chưa test)`); if (verdict === 'GO') verdict = 'ASK'; }
    else reasons.push(`spec của task ${spec.passed} PASS`);
  } else reasons.push('chưa có kết quả spec của task (playwright-run.md)');
  if (task.evidence?.authSmoke?.overall === 'FAIL') { reasons.push('auth-smoke của task FAIL'); verdict = 'HOLD'; }

  // 3. latest commit smoke
  if (lastRun?.overall === 'FAIL') {
    reasons.push(`commit ${lastRun.sha} (staging) smoke FAIL`); evidence.push(...(lastRun.fails || []).slice(0, 2).map((f) => `${f.site} ${f.flow}: ${f.reason}`));
    verdict = 'HOLD';
  }

  // 4. stage specific
  switch (item.stage) {
    case 'WAITING_GATE5':
      if (verdict === 'GO') reasons.push('đủ bằng chứng để ký release nếu report.md không còn case Fail mở');
      break;
    case 'REVIEW_FAILED':
      verdict = verdict === 'HOLD' ? 'HOLD' : 'ASK'; reasons.push('Reviewer đã FAIL 2 lần: cần anh chọn sửa hay chấp nhận');
      break;
    case 'NEED_LOGIN':
      reasons.push('bot không tự gõ mật khẩu/2FA: cần anh đăng nhập hoặc bật extension'); verdict = 'ASK';
      break;
    case 'WAITING_FOR_FIX':
      reasons.push('bug draft chỉ anh gửi dev'); verdict = 'ASK';
      break;
    default:
  }

  const binding = BINDING.has(item.stage) || /GATE/.test(item.stage);
  const summary = { GO: 'Nên duyệt', HOLD: 'Nên giữ lại', ASK: 'Cần anh xem' }[verdict];
  return { verdict, binding, summary, reasons, evidence: evidence.filter(Boolean) };
}

/**
 * Appends to <runDir>/decisions.json when the proposal for (task, stage) changed since the last entry (max 200 kept).
 * Returns true when written. Never throws: the log is a convenience.
 */
export function logDecision(runDir: string, item: any, advice: any, now = new Date().toISOString(), autoGate: any = null) {
  try {
    const file = path.join(runDir, 'decisions.json');
    let all: any[] = [];
    try { all = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first entry */ }
    const last = all.find((d) => d.task === String(item.task) && d.stage === item.stage);
    const agKey = (a) => (a ? `${a.wouldApprove}|${(a.blockers || []).join('|')}` : '');
    if (last && last.verdict === advice.verdict && last.reasons.join('|') === advice.reasons.join('|') && agKey(last.autoGate) === agKey(autoGate)) return false;
    all.unshift({ at: now, task: String(item.task), stage: item.stage, verdict: advice.verdict, binding: advice.binding, reasons: advice.reasons, evidence: advice.evidence, ...(autoGate ? { autoGate } : {}) });
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(all.slice(0, 200), null, 2));
    return true;
  } catch { return false; }
}

/** "PLAYWRIGHT <id>: passed=N failed=N skipped=N" from tools/run-task-spec.js output, or null. */
export function parsePlaywrightRun(md: any) {
  if (!md) return null;
  const m = /PLAYWRIGHT\s+\S+:\s*passed=(\d+)\s+failed=(\d+)\s+skipped=(\d+)/.exec(md);
  if (!m) return null;
  const u = /Updated:\s*([0-9-]+ [0-9:]+)/.exec(md);
  return { passed: +m[1], failed: +m[2], skipped: +m[3], updated: u ? u[1] : null };
}

/** Source 6: per-task results under <PACX>/outputs/reports/<ID>/. Never throws. */
export function readTaskEvidence(reportDir: string) {
  const rd = (f: string) => { try { return fs.readFileSync(path.join(reportDir, f), 'utf8'); } catch { return null; } };
  let authSmoke: { overall: any } | null = null;
  try { const j = JSON.parse(rd('auth-smoke.json') || 'null'); if (j) authSmoke = { overall: j.overall || null }; } catch { authSmoke = { overall: 'FAIL' }; }
  return { spec: parsePlaywrightRun(rd('playwright-run.md')), authSmoke };
}
