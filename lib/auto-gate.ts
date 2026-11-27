/**
 * Auto-approve policy for Hugo's gates (decision 2026-11-13: Gate 1, Gate 2, gap, Gate 5; trial = shadow first).
 * mode "shadow": only records what WOULD be approved (state/decisions.json + dashboard); nothing is approved.
 * mode "live":   bot.mjs autoApproveGate approves Gate 2 / gap when green (D-WS-179, config/bot.json autoGate.mode).
 *                 Kill switch: `node bot.mjs autogate off` or the dashboard (Cấu hình) writes state/AUTO_GATE_OFF.
 * Gate 1 lives in trello-claude-bot (src/gate-guard.js gate1Shadow).
 *
 * A gate is auto-approvable only when EVERY condition holds; any missing evidence = not approvable.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parsePlaywrightRun } from './decide.js';

export const DEFAULT_AUTO_GATE = { mode: 'shadow', gates: ['gate2', 'gap', 'gate5'], maxMatrixAgeHours: 6, requireTaskSpecForGate5: true };
const STAGE_GATE: Record<string, string> = { WAITING_GATE2: 'gate2', WAITING_GATE2_GAP: 'gap', WAITING_GATE5: 'gate5' };
const GATE_FILE: Record<string, string> = { gate2: 'gate2.approved', gate5: 'gate5.approved' };

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
/** Same rule as bot.mjs verdictOf: the review file must start with "VERDICT: PASS". */
export const reviewVerdict = (txt) => (txt == null ? 'MISSING' : /^\s*VERDICT:\s*PASS\b/i.test(txt) ? 'PASS' : 'FAIL');

/** Release Gate proposal written by the audit job: PASS | PASS WITH KNOWN ISSUES | BLOCK | '' (not found). */
export function releaseProposal(reportMd) {
  if (!reportMd) return '';
  const m = /release\s*gate[^\n]{0,80}?\b(PASS WITH KNOWN ISSUES|PASS|BLOCK)\b/i.exec(reportMd);
  return m ? m[1].toUpperCase() : '';
}

/**
 * @param item   pending row { task, stage }
 * @param advice result of decide.mjs advise()
 * @param o      { reports, reportDir: (id)=>dir, bugsDir: (id)=>dir, policy, nowMs }
 * @returns { gate, eligible, wouldApprove, blockers[] } (eligible=false: this stage is never auto-approved)
 */
export function evaluateAutoGate(item: any, advice: any, o: Record<string, any> = {}) {
  const policy = { ...DEFAULT_AUTO_GATE, ...(o.policy || {}) };
  const gate = STAGE_GATE[item.stage];
  if (!gate || policy.mode === 'off' || !policy.gates.includes(gate)) return { gate: gate || null, eligible: false, wouldApprove: false, blockers: [] as string[] };
  const blockers: string[] = [];
  const id = String(item.task);
  const dir = o.reportDir(id);

  if (advice?.verdict !== 'GO') blockers.push(`đề xuất là ${advice?.summary || 'không có'}`);
  // Gate 5 needs the full matrix (purchase/register); Gate 2/gap may use the newer quick smoke too
  const mAt = Date.parse(o.reports?.authMatrix?.generatedAt || '');
  const sAt = gate === 'gate5' ? NaN : Date.parse(o.reports?.authSmoke?.generatedAt || '');
  const at = Math.max(Number.isFinite(mAt) ? mAt : -Infinity, Number.isFinite(sAt) ? sAt : -Infinity);
  const ageH = Number.isFinite(at) ? ((o.nowMs ?? Date.now()) - at) / 3600000 : Infinity;
  if (!(ageH <= policy.maxMatrixAgeHours)) blockers.push(`bằng chứng smoke cũ hơn ${policy.maxMatrixAgeHours} giờ (${Number.isFinite(ageH) ? ageH.toFixed(1) + ' giờ' : 'không có'})`);

  if (gate === 'gate2' || gate === 'gap') {
    const v = reviewVerdict(read(path.join(dir, 'review-cases.md')));
    if (v !== 'PASS') blockers.push(`Reviewer độc lập chưa PASS (review-cases.md: ${v})`);
  }
  if (gate === 'gate5') {
    const v = reviewVerdict(read(path.join(dir, 'review-results.md')));
    if (v !== 'PASS') blockers.push(`review-results.md: ${v}`);
    const p = releaseProposal(read(path.join(dir, 'report.md')));
    if (p !== 'PASS') blockers.push(p ? `đề xuất Release Gate là ${p}` : 'không đọc được đề xuất Release Gate trong report.md');
    const smoke = read(path.join(dir, 'auth-smoke.json'));
    if (smoke) { try { if (JSON.parse(smoke).overall === 'FAIL') blockers.push('auth-smoke.json của task FAIL'); } catch { blockers.push('auth-smoke.json hỏng'); } }
    if (policy.requireTaskSpecForGate5) {
      const spec = parsePlaywrightRun(read(path.join(dir, 'playwright-run.md')));
      if (!spec) blockers.push('chưa có kết quả spec của task (playwright-run.md)');
      else if (spec.failed || spec.skipped || !spec.passed) blockers.push(`spec của task: ${spec.passed} pass, ${spec.failed} fail, ${spec.skipped} bỏ qua`);
    }
    let bugs: string[] = [];
    try { bugs = fs.readdirSync(o.bugsDir(id)).filter((f) => !f.startsWith('.')); } catch { /* no bug drafts */ }
    if (bugs.length) blockers.push(`còn ${bugs.length} bug draft trong outputs/bugs/${id}`);
  }
  return { gate, eligible: true, wouldApprove: blockers.length === 0, blockers, mode: policy.mode };
}

/**
 * Shadow-week comparison: of the entries that would have been approved, how many did Hugo approve himself.
 * hasGate(id, file) checks the real gate files.
 */
export function shadowStats(decisions: any[] = [], hasGate: (id: any, file: string) => boolean) {
  const seen = new Map();
  for (const d of decisions) {
    if (!d.autoGate?.eligible) continue;
    const k = `${d.task}|${d.autoGate.gate}`;
    if (!seen.has(k)) seen.set(k, d); // newest first
  }
  let would = 0, hugoAlso = 0, hugoOnly = 0;
  for (const d of seen.values()) {
    const file = GATE_FILE[d.autoGate.gate];
    const approved = file ? hasGate(d.task, file) : false;
    if (d.autoGate.wouldApprove) { would++; if (approved) hugoAlso++; } else if (approved) hugoOnly++;
  }
  return { evaluated: seen.size, wouldApprove: would, hugoAlsoApproved: hugoAlso, hugoApprovedBotHeld: hugoOnly };
}
