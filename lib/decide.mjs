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

/** Evidence lines about the sites of a task, from the latest matrix. */
function matrixFacts(matrix, sites) {
  const cells = (matrix?.cells || []).filter((c) => !sites.length || sites.includes(c.site));
  const by = (s) => cells.filter((c) => c.status === s);
  return { cells, fail: by('FAIL'), blocked: by('BLOCKED'), pass: by('PASS'), at: matrix?.generatedAt || null };
}

const fmt = (cs) => cs.slice(0, 4).map((c) => `${c.site} ${c.flow}`).join(', ') + (cs.length > 4 ? ` +${cs.length - 4}` : '');

/**
 * @param {{task:string, stage:string}} item
 * @param {object} reports companions.reports (see dashboard.mjs)
 * @param {{site?:string}} [task]
 * @returns {{verdict:'GO'|'HOLD'|'ASK', binding:boolean, summary:string, reasons:string[], evidence:string[]}}
 */
export function advise(item, reports = {}, task = {}) {
  const reasons = [];
  const evidence = [];
  const sites = sitesOf(task.site);
  const brief = (reports.cardBriefs || []).find((b) => String(b.taskId) === String(item.task));
  const touchesMoney = Boolean(brief?.touchesAuthPayment) || sites.length === 0;
  const m = matrixFacts(reports.authMatrix, sites);
  const intel = reports.gatewayIntel?.gateways || {};
  const lastRun = reports.commitSmoke?.runs?.[0];
  let verdict = 'GO';

  // 1. staging evidence
  if (!reports.authMatrix) { reasons.push('chưa có ma trận smoke 4 site của auth-bot'); verdict = 'HOLD'; }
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
  for (const [name, v] of Object.entries(intel)) {
    if (v?.status === 'DRIFT') { reasons.push(`thẻ test ${name} lệch tài liệu chính thức`); if (verdict === 'GO') verdict = 'ASK'; }
  }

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
export function logDecision(runDir, item, advice, now = new Date().toISOString(), autoGate = null) {
  try {
    const file = path.join(runDir, 'decisions.json');
    let all = [];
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
