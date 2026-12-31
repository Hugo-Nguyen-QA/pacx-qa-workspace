import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAttention } from '../lib/attention.js';
import { buildTaskViews } from '../lib/task-view.js';

test('buildAttention returns allClear when bots online, staging PASS, and no pending items', () => {
  const now = Date.now();
  const res = buildAttention({
    companions: { authBot: { daemonOnline: true }, trelloBot: { daemonOnline: true } },
    reports: {
      authMatrix: {
        generatedAt: new Date(now - 10 * 60e3).toISOString(),
        cells: [
          { site: 'SG', flow: 'login', status: 'PASS', verified: true },
          { site: 'MY', flow: 'login', status: 'PASS', verified: true },
        ],
      },
    },
    pending: [],
    alerts: [],
  }, now);
  assert.equal(res.allClear, true);
  assert.equal(res.counts.block, 0);
  assert.equal(res.counts.need, 0);
  assert.equal(res.items.length, 0);
});

test('buildAttention groups VPN-blocked staging sites into one block item and flags stale matrix', () => {
  const now = Date.now();
  const res = buildAttention({
    companions: { authBot: { daemonOnline: false }, trelloBot: { daemonOnline: true } },
    reports: {
      authMatrix: {
        generatedAt: new Date(now - 8 * 3600e3).toISOString(),
        cells: [
          { site: 'SG', flow: 'login', status: 'BLOCKED', reason: 'staging unreachable (VPN?)' },
          { site: 'SG', flow: 'cart', status: 'BLOCKED', reason: 'staging unreachable (VPN?)' },
          { site: 'MY', flow: 'login', status: 'FAIL', verified: true, reason: '500 Internal Error' },
        ],
      },
    },
    pending: [{ task: '350', stage: 'GATE_5', what: 'Chờ duyệt Gate 5' }],
  }, now);
  assert.equal(res.allClear, false);
  assert.ok(res.items.some((i) => i.id === 'bot:auth-offline' && i.severity === 'block'));
  assert.ok(res.items.some((i) => i.id === 'staging:vpn-blocked' && i.severity === 'block'));
  assert.ok(res.items.some((i) => i.id === 'staging:fail:MY' && i.severity === 'block'));
  assert.ok(res.items.some((i) => i.id === 'pending:350:GATE_5' && i.severity === 'need'));
  assert.ok(res.items.some((i) => i.id === 'staging:stale-matrix' && i.severity === 'watch'));
  // Block items must come before need items, which come before watch items
  assert.equal(res.items[0].severity, 'block');
  assert.equal(res.items[res.items.length - 1].severity, 'watch');
});

test('buildTaskViews merges Trello card briefs with live QA tasks and sorts by bucket priority', () => {
  const views = buildTaskViews({
    cardBriefs: [
      { taskId: '346', name: '[PACX] #346 Org permissions', list: 'Deployed to Staging - Ready for UAT', sites: ['SG'], priorityRank: 3, updatedAt: '2026-12-31T08:00:00Z' },
      { taskId: '350', name: '[PACX] #350 Checkout 3DS', list: 'Internal QA', sites: ['MY'], priorityRank: 2, updatedAt: '2026-12-31T09:00:00Z' },
    ],
    tasks: [
      { id: '350', site: 'MY', stage: 'GATE_5', done: 6, total: 7, running: 0, updatedAt: '2026-12-31T09:30:00Z' },
    ],
    pending: [{ task: '350', stage: 'GATE_5', what: 'Review Gate 5' }],
  });
  assert.equal(views.length, 2);
  assert.equal(views[0].id, '350');
  assert.equal(views[0].bucket, 'need');
  assert.equal(views[0].title, 'Checkout 3DS');
  assert.equal(views[0].stepIndex, 5);
  assert.equal(views[1].id, '346');
  assert.equal(views[1].bucket, 'done');
});
