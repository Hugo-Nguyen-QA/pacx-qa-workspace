import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluateAutoGate, releaseProposal, reviewVerdict, shadowStats } from '../lib/auto-gate.js';

const GO = { verdict: 'GO', summary: 'Nên duyệt' };
const freshReports = () => ({ authMatrix: { generatedAt: new Date().toISOString() } });
function taskDir(files: Record<string, string> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-'));
  const dir = path.join(root, 'reports', '346');
  fs.mkdirSync(dir, { recursive: true });
  for (const [f, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), body);
  return { reportDir: () => dir, bugsDir: () => path.join(root, 'bugs', '346') };
}
const ev = (stage, files, advice: any = GO, reports: any = freshReports(), policy?: any) => evaluateAutoGate({ task: '346', stage }, advice, { reports, ...taskDir(files), policy });

test('Gate 2: GO + fresh matrix + Reviewer PASS -> would approve', () => {
  const r = ev('WAITING_GATE2', { 'review-cases.md': 'VERDICT: PASS\n' });
  assert.equal(r.eligible, true); assert.equal(r.wouldApprove, true); assert.equal(r.mode, 'shadow');
});
test('Gate 2: Reviewer FAIL or missing blocks', () => {
  assert.equal(ev('WAITING_GATE2', { 'review-cases.md': 'VERDICT: FAIL' }).wouldApprove, false);
  assert.equal(ev('WAITING_GATE2', {}).wouldApprove, false);
});
test('stale matrix blocks even when everything else is green', () => {
  const old = { authMatrix: { generatedAt: new Date(Date.now() - 7 * 3600e3).toISOString() } };
  const r = ev('WAITING_GATE2', { 'review-cases.md': 'VERDICT: PASS' }, GO, old);
  assert.equal(r.wouldApprove, false); assert.match(r.blockers.join(), /cũ hơn 6 giờ/);
});
test('advice HOLD blocks', () => assert.equal(ev('WAITING_GATE2', { 'review-cases.md': 'VERDICT: PASS' }, { verdict: 'HOLD', summary: 'Nên giữ lại' }).wouldApprove, false));
test('Gate 5: needs review-results PASS, Release Gate PASS, no bug drafts, smoke not FAIL', () => {
  const ok = { 'review-results.md': 'VERDICT: PASS', 'report.md': '## Release Gate proposal: PASS\n', 'auth-smoke.json': '{"overall":"PASS"}', 'playwright-run.md': 'PLAYWRIGHT 346: passed=7 failed=0 skipped=0 | sites SG\n' };
  assert.equal(ev('WAITING_GATE5', ok).wouldApprove, true);
  assert.equal(ev('WAITING_GATE5', { ...ok, 'report.md': 'Release Gate: PASS WITH KNOWN ISSUES' }).wouldApprove, false);
  assert.equal(ev('WAITING_GATE5', { ...ok, 'report.md': 'no proposal here' }).wouldApprove, false);
  assert.equal(ev('WAITING_GATE5', { ...ok, 'auth-smoke.json': '{"overall":"FAIL"}' }).wouldApprove, false);
});
test('Gate 5: an open bug draft blocks', () => {
  const t = taskDir({ 'review-results.md': 'VERDICT: PASS', 'report.md': 'Release Gate: PASS' });
  fs.mkdirSync(t.bugsDir(), { recursive: true }); fs.writeFileSync(path.join(t.bugsDir(), 'BUG_1.md'), 'x');
  const r = evaluateAutoGate({ task: '346', stage: 'WAITING_GATE5' }, GO, { reports: freshReports(), ...t });
  assert.equal(r.wouldApprove, false); assert.match(r.blockers.join(), /bug draft/);
});
test('stages outside the policy are never eligible', () => {
  for (const st of ['REVIEW_FAILED', 'NEED_LOGIN', 'WAITING_FOR_FIX', 'NEED_HUMAN']) assert.equal(ev(st, {}).eligible, false);
  assert.equal(ev('WAITING_GATE5', {}, GO, freshReports(), { gates: ['gate2'] }).eligible, false);
  assert.equal(ev('WAITING_GATE2', {}, GO, freshReports(), { mode: 'off' }).eligible, false);
});
test('helpers', () => {
  assert.equal(reviewVerdict(null), 'MISSING'); assert.equal(reviewVerdict('VERDICT: PASS'), 'PASS');
  assert.equal(releaseProposal('Release Gate proposal: BLOCK (2 Fail)'), 'BLOCK');
});
test('shadowStats compares with Hugo approvals (newest entry per task/gate)', () => {
  const d = [
    { task: '1', autoGate: { eligible: true, gate: 'gate2', wouldApprove: true } },
    { task: '1', autoGate: { eligible: true, gate: 'gate2', wouldApprove: false } },
    { task: '2', autoGate: { eligible: true, gate: 'gate2', wouldApprove: false } },
  ];
  const s = shadowStats(d, (id) => true);
  assert.deepEqual(s, { evaluated: 2, wouldApprove: 1, hugoAlsoApproved: 1, hugoApprovedBotHeld: 1 });
});

test('Gate 5: task spec results required (missing, FAIL, skipped all block)', () => {
  const base = { 'review-results.md': 'VERDICT: PASS', 'report.md': 'Release Gate: PASS' };
  assert.match(ev('WAITING_GATE5', base).blockers.join(), /chưa có kết quả spec/);
  assert.equal(ev('WAITING_GATE5', { ...base, 'playwright-run.md': 'PLAYWRIGHT 346: passed=6 failed=1 skipped=0' }).wouldApprove, false);
  assert.equal(ev('WAITING_GATE5', { ...base, 'playwright-run.md': 'PLAYWRIGHT 346: passed=6 failed=0 skipped=1' }).wouldApprove, false);
  assert.equal(ev('WAITING_GATE5', { ...base, 'playwright-run.md': 'PLAYWRIGHT 346: passed=7 failed=0 skipped=0' }).wouldApprove, true);
  assert.equal(ev('WAITING_GATE5', base, GO, freshReports(), { requireTaskSpecForGate5: false }).wouldApprove, true);
});

test('Gate 2 may use a fresh quick smoke when the matrix is old; Gate 5 may not', () => {
  const old = new Date(Date.now() - 10 * 3600e3).toISOString();
  const reports = { authMatrix: { generatedAt: old }, authSmoke: { generatedAt: new Date().toISOString() } };
  assert.equal(ev('WAITING_GATE2', { 'review-cases.md': 'VERDICT: PASS' }, GO, reports).wouldApprove, true);
  const g5 = { 'review-results.md': 'VERDICT: PASS', 'report.md': 'Release Gate: PASS', 'playwright-run.md': 'PLAYWRIGHT 1: passed=1 failed=0 skipped=0' };
  assert.equal(ev('WAITING_GATE5', g5, GO, reports).wouldApprove, false);
});
