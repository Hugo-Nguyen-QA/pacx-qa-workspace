import test from 'node:test';
import assert from 'node:assert/strict';
import { advise } from '../lib/decide.js';

const pass = (site, flow) => ({ site, flow, status: 'PASS' });
const base = (): Record<string, any> => ({ authMatrix: { cells: [pass('SG', 'login-storefront'), pass('SG', 'purchase')] }, commitSmoke: { runs: [{ sha: 'a', overall: 'PASS' }] }, gatewayIntel: { gateways: {} }, cardBriefs: [] });

test('all green -> GO but gate stays binding', () => {
  const a = advise({ task: '1', stage: 'WAITING_GATE5' }, base(), { site: 'SG' });
  assert.equal(a.verdict, 'GO'); assert.equal(a.binding, true);
});
test('a FAIL cell for the task site -> HOLD', () => {
  const r = base(); r.authMatrix.cells[1].status = 'FAIL';
  assert.equal(advise({ task: '1', stage: 'WAITING_GATE2' }, r, { site: 'SG' }).verdict, 'HOLD');
});
test('FAIL on another site does not block a SG task', () => {
  const r = base(); r.authMatrix.cells.push({ site: 'TH', flow: 'purchase', status: 'FAIL', reason: 'x' });
  assert.equal(advise({ task: '1', stage: 'WAITING_GATE2' }, r, { site: 'SG' }).verdict, 'GO');
});
test('all BLOCKED (no VPN) -> HOLD, never GO', () => {
  const r = { authMatrix: { cells: [{ site: 'SG', flow: 'purchase', status: 'BLOCKED', reason: 'vpn' }] } };
  assert.equal(advise({ task: '1', stage: 'WAITING_GATE2' }, r, { site: 'SG' }).verdict, 'HOLD');
});
test('no matrix at all -> HOLD', () => assert.equal(advise({ task: '1', stage: 'WAITING_GATE2' }, {}, { site: 'SG' }).verdict, 'HOLD'));
test('gateway changed from expected -> HOLD', () => {
  const r = base(); r.siteGateways = { SG: { expected: 'Stripe', gateway: 'Xendit' } };
  assert.equal(advise({ task: '1', stage: 'WAITING_GATE2' }, r, { site: 'SG' }).verdict, 'HOLD');
});
test('latest commit smoke FAIL -> HOLD', () => {
  const r = base(); r.commitSmoke.runs[0].overall = 'FAIL';
  assert.equal(advise({ task: '1', stage: 'WAITING_GATE5' }, r, { site: 'SG' }).verdict, 'HOLD');
});
test('NEED_LOGIN always asks Hugo', () => assert.equal(advise({ task: '1', stage: 'NEED_LOGIN' }, base(), { site: 'SG' }).verdict, 'ASK'));

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { logDecision } from '../lib/decide.js';

test('logDecision writes once per change', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dec-'));
  const item = { task: '5', stage: 'WAITING_GATE2' };
  const a = advise(item, base(), { site: 'SG' });
  assert.equal(logDecision(d, item, a), true);
  assert.equal(logDecision(d, item, a), false);
  const r = base(); r.authMatrix.cells[1].status = 'FAIL';
  assert.equal(logDecision(d, item, advise(item, r, { site: 'SG' })), true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(d, 'decisions.json'), 'utf8')).length, 2);
});

import { mergedCells, parsePlaywrightRun, readTaskEvidence } from '../lib/decide.js';

test('newer quick smoke overrides matrix cells per site/flow, keeps the rest', () => {
  const matrix = { generatedAt: '2026-11-13T01:00:00Z', cells: [{ site: 'SG', flow: 'login-storefront', status: 'BLOCKED' }, { site: 'SG', flow: 'purchase', status: 'PASS' }] };
  const smoke = { generatedAt: '2026-11-13T05:00:00Z', cells: [{ site: 'SG', flow: 'login-storefront', status: 'PASS' }] };
  const c: any[] = mergedCells(matrix, smoke);
  assert.equal(c.find((x) => x.flow === 'login-storefront').status, 'PASS');
  assert.equal(c.find((x) => x.flow === 'purchase').status, 'PASS');
  const older = { ...smoke, generatedAt: '2026-11-12T00:00:00Z' };
  assert.equal((mergedCells(matrix, older) as any[]).find((x) => x.flow === 'login-storefront').status, 'BLOCKED');
});
test('task spec FAIL -> HOLD; skipped -> ASK; missing is reported', () => {
  const sp = (failed, skipped) => ({ evidence: { spec: { passed: 5, failed, skipped } }, site: 'SG' });
  assert.equal(advise({ task: '1', stage: 'WAITING_GATE5' }, base(), sp(1, 0)).verdict, 'HOLD');
  assert.equal(advise({ task: '1', stage: 'WAITING_GATE5' }, base(), sp(0, 2)).verdict, 'ASK');
  assert.equal(advise({ task: '1', stage: 'WAITING_GATE5' }, base(), sp(0, 0)).verdict, 'GO');
  assert.match(advise({ task: '1', stage: 'WAITING_GATE5' }, base(), { site: 'SG' }).reasons.join(), /chưa có kết quả spec/);
});
test('task auth-smoke FAIL -> HOLD', () => assert.equal(advise({ task: '1', stage: 'WAITING_GATE2' }, base(), { site: 'SG', evidence: { authSmoke: { overall: 'FAIL' } } }).verdict, 'HOLD'));
test('parsePlaywrightRun and readTaskEvidence', () => {
  assert.deepEqual(parsePlaywrightRun('Updated: 2026-11-13 10:00 (x)\n\nPLAYWRIGHT 346: passed=3 failed=1 skipped=2 | sites SG'), { passed: 3, failed: 1, skipped: 2, updated: '2026-11-13 10:00' });
  assert.equal(parsePlaywrightRun('nothing'), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'te-'));
  fs.writeFileSync(path.join(dir, 'auth-smoke.json'), '{"overall":"PASS"}');
  const e: any = readTaskEvidence(dir);
  assert.equal(e.spec, null); assert.equal(e.authSmoke.overall, 'PASS');
});
test('FAIL of a flow not yet verified on staging -> ASK, not HOLD', () => {
  const r = base(); r.authMatrix.cells.push({ site: 'SG', flow: 'data-import', status: 'FAIL', reason: 'selector', verified: false });
  const a = advise({ task: '1', stage: 'WAITING_GATE2' }, r, { site: 'SG' });
  assert.equal(a.verdict, 'ASK'); assert.ok(a.reasons.some((x) => /chưa kiểm chứng/.test(x)));
});
test('impact run FAIL on a verified flow of the task site -> HOLD', () => {
  const r = base(); r.authImpact = { trigger: 'commit abc', cells: [{ site: 'SG', flow: 'purchase', status: 'FAIL', reason: 'x' }] };
  assert.equal(advise({ task: '1', stage: 'WAITING_GATE2' }, r, { site: 'SG' }).verdict, 'HOLD');
});

test('an impact FAIL older than the latest full matrix does not hold the gate', () => {
  const r = base();
  r.authMatrix.generatedAt = '2026-11-15T10:00:00Z';
  r.authImpact = { trigger: 'commit old', endedAt: '2026-11-15T08:00:00Z', cells: [{ site: 'SG', flow: 'purchase', status: 'FAIL', reason: 'x' }] };
  assert.equal(advise({ task: '1', stage: 'WAITING_GATE5' }, r, { site: 'SG' }).verdict, 'GO');
  r.authImpact.endedAt = '2026-11-15T11:00:00Z';
  assert.equal(advise({ task: '1', stage: 'WAITING_GATE5' }, r, { site: 'SG' }).verdict, 'HOLD');
});
