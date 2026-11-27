import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeAlerts, processAlerts } from '../lib/alerts.js';

test('a bot is reported only after it stays offline for offlineMinutes, and forgotten when it is back', () => {
  const since = new Map(), t0 = Date.UTC(2026, 10, 15, 3, 0);
  const bots = [{ id: 'pacx-auth-bot', name: 'pacx-auth-bot', online: false }];
  assert.equal(computeAlerts({ bots, now: t0, since }).length, 0);
  assert.equal(computeAlerts({ bots, now: t0 + 9 * 60e3, since }).length, 0);
  const a = computeAlerts({ bots, now: t0 + 10 * 60e3, since });
  assert.equal(a.length, 1); assert.match(a[0].text, /10 phút/);
  assert.equal(computeAlerts({ bots: [{ ...bots[0], online: true }], now: t0 + 11 * 60e3, since }).length, 0);
  assert.equal(since.size, 0);
});

test('only verified FAILs alert (an unverified new flow failing is a question, not an alarm)', () => {
  const since = new Map();
  const r = computeAlerts({ since, reports: {
    authMatrix: { overall: 'FAIL', overallVerified: 'PASS', generatedAt: 'x', counts: {} },
    authSmoke: { overall: 'FAIL', generatedAt: '2026-11-15T01:00:00Z', counts: { fail: 1, pass: 3 } },
    commitSmoke: { runs: [{ sha: 'abc1234', subject: 'fix cart', overall: 'FAIL', overallVerified: 'FAIL' }] },
  } });
  assert.deepEqual(r.map((x) => x.key), ['fail:smoke:2026-11-15T01:00:00Z', 'fail:commit:abc1234']);
});

test('processAlerts sends each alert once per repeatHours', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-al-'));
  const sent: any[] = [];
  const input = { reports: { authSmoke: { overall: 'FAIL', generatedAt: 'g1', counts: {} } }, now: Date.UTC(2026, 10, 15) };
  processAlerts(dir, input, { windowsNotification: false, log: (m) => sent.push(m) });
  processAlerts(dir, { ...input, now: input.now + 3600e3 }, { windowsNotification: false, log: (m) => sent.push(m) });
  assert.equal(sent.length, 1);
  processAlerts(dir, { ...input, now: input.now + 7 * 3600e3 }, { windowsNotification: false, log: (m) => sent.push(m) });
  assert.equal(sent.length, 2);
});
