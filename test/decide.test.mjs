import test from 'node:test';
import assert from 'node:assert/strict';
import { advise } from '../lib/decide.mjs';

const pass = (site, flow) => ({ site, flow, status: 'PASS' });
const base = () => ({ authMatrix: { cells: [pass('SG', 'login-storefront'), pass('SG', 'purchase')] }, commitSmoke: { runs: [{ sha: 'a', overall: 'PASS' }] }, gatewayIntel: { gateways: {} }, cardBriefs: [] });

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
import { logDecision } from '../lib/decide.mjs';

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
