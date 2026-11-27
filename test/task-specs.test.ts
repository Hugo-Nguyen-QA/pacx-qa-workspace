import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseTaskRunMd, classifyRow, listTaskSpecs, runTaskSpecSuite, summarizeTaskSpecs, clearTaskSpecReport, deleteTaskSpec, isTaskId } from '../lib/task-specs.js';
import { buildAutomationRollup } from '../lib/automation-suites.js';

const MD = `# Playwright run - #77
Updated: 2026-11-20 09:36 (Asia/Saigon) | node tools/run-task-spec.js 77 SG | D-WS-171

PLAYWRIGHT 77: passed=1 failed=1 skipped=2 | sites SG | fresh browser, no login, evidence saved

| Test | Result | Evidence | Note |
|---|---|---|---|
| TC1 SG Validate ok | passed | 1 (1).png | - |
| TC2 SG Validate bad | failed | - | Error: expect(received).toBe(expected) |
| TC3 SG Validate gated | skipped | 3 (1).png | live Place Order gated |
| TC4 SG Validate nodata | skipped | - | BLOCKED: no seeded sub-user |
`;

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taskspec-'));
  const pacx = path.join(root, 'pacx');
  const run = path.join(root, 'run');
  const dir = path.join(pacx, 'tools', 'pipeline', 'qa-repo', 'tests', 'tasks', '77');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(run, { recursive: true });
  fs.writeFileSync(path.join(dir, '77.spec.ts'), "test('TC1 SG Validate ok', async () => {});\ntest('TC2 SG Validate bad', async () => {});\ntest('TC5 SG Validate never ran', async () => {});\n");
  fs.writeFileSync(path.join(dir, '77.draft.spec.ts.txt'), "test('TC9 SG draft', async () => {});");
  return { root, pacx, run };
}

test('classifyRow separates failed, blocked and skipped', () => {
  assert.equal(classifyRow('passed'), 'passed');
  assert.equal(classifyRow('failed'), 'failed');
  assert.equal(classifyRow('timedOut'), 'failed');
  assert.equal(classifyRow('skipped', 'BLOCKED: no data'), 'blocked');
  assert.equal(classifyRow('skipped', 'gated'), 'skipped');
});

test('parseTaskRunMd reads rows, sites and counts', () => {
  const r = parseTaskRunMd(MD);
  assert.deepEqual(r.sites, ['SG']);
  assert.equal(r.updated, '2026-11-20 09:36');
  assert.equal(r.rows.length, 4);
  assert.deepEqual(r.counts, { total: 4, passed: 1, failed: 1, blocked: 1, skipped: 1 });
  assert.equal(r.rows[1].tc, 'TC2');
  assert.equal(r.rows[1].note, 'Error: expect(received).toBe(expected)');
  assert.equal(r.rows[0].evidence, '1 (1).png');
});

test('listTaskSpecs counts declared cases (drafts ignored) and flags cases missing from the report', () => {
  const f = fixture();
  try {
    const rep = path.join(f.pacx, 'outputs', 'reports', '77');
    fs.mkdirSync(rep, { recursive: true });
    fs.writeFileSync(path.join(rep, 'playwright-run.md'), MD);
    const [t] = listTaskSpecs(f.pacx, f.run);
    assert.equal(t.id, '77');
    assert.equal(t.caseCount, 3);
    assert.equal(t.notRun, 1);
    assert.equal(t.report.counts.failed, 1);
    const s: any = summarizeTaskSpecs([t]);
    assert.equal(s.failingTasks[0].tcs.join(','), 'TC2 SG,TC4 SG');
    const ru: any = buildAutomationRollup({ tasks: s });
    assert.equal(ru.rows.find((x: any) => x.key === 'tasks')!.verdict, 'FAIL');
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('runTaskSpecSuite runs the task runner, stores report + history and rejects bad input', async () => {
  const f = fixture();
  try {
    const rep = path.join(f.pacx, 'outputs', 'reports', '77');
    fs.mkdirSync(path.join(f.pacx, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(f.pacx, 'tools', 'run-task-spec.js'),
      `const fs=require('fs'),path=require('path');const d=${JSON.stringify(rep)};fs.mkdirSync(d,{recursive:true});fs.writeFileSync(path.join(d,'playwright-run.md'),${JSON.stringify(MD)});console.log('args',process.argv.slice(2).join(' '));process.exit(1);`);
    await assert.rejects(runTaskSpecSuite({ pacxRoot: f.pacx, runDir: f.run, id: '../x' }), /ID task/);
    await assert.rejects(runTaskSpecSuite({ pacxRoot: f.pacx, runDir: f.run, id: '77', sites: 'XX' }), /sites/);
    await assert.rejects(runTaskSpecSuite({ pacxRoot: f.pacx, runDir: f.run, id: '78' }), /chưa có thư mục/);
    const res: any = await runTaskSpecSuite({ pacxRoot: f.pacx, runDir: f.run, id: '77', sites: 'sg,my', retest: true, noEvidence: true });
    assert.equal(res.exit, 1);
    assert.equal(res.counts.failed, 1);
    assert.equal(res.mode, 'retest+no-evidence');
    const saved = JSON.parse(fs.readFileSync(path.join(f.run, 'state', 'task-specs', '77.json'), 'utf8'));
    assert.equal(saved.running, false);
    assert.equal(saved.history.length, 1);
    assert.equal(saved.report.rows.length, 4);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('isTaskId accepts digits only', () => {
  assert.ok(isTaskId('359'));
  assert.ok(!isTaskId('359; rm'));
  assert.ok(!isTaskId(''));
});

test('an outage run (staging unreachable) never overwrites the previous good report', async () => {
  const f = fixture();
  try {
    const rep = path.join(f.pacx, 'outputs', 'reports', '77');
    fs.mkdirSync(rep, { recursive: true });
    fs.writeFileSync(path.join(rep, 'playwright-run.md'), MD);
    const outage = MD.replace('| TC1 SG Validate ok | passed | 1 (1).png | - |', '| TC1 SG Validate ok | failed | - | staging unreachable (company VPN?): page.goto: net::ERR_CONNECTION_TIMED_OUT |')
      .replace(/\| TC2 SG Validate bad \| failed \| - \| .*\|/, '| TC2 SG Validate bad | failed | - | staging unreachable (company VPN?) |');
    fs.mkdirSync(path.join(f.pacx, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(f.pacx, 'tools', 'run-task-spec.js'),
      `const fs=require('fs'),path=require('path');fs.writeFileSync(path.join(${JSON.stringify(rep)},'playwright-run.md'),${JSON.stringify(outage)});process.exit(1);`);
    const res = await runTaskSpecSuite({ pacxRoot: f.pacx, runDir: f.run, id: '77' });
    assert.match(res.error, /VPN/);
    assert.equal(res.counts, null);
    assert.equal(fs.readFileSync(path.join(rep, 'playwright-run.md'), 'utf8'), MD);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

test('clearTaskSpecReport removes only report/history and keeps script folder; deleteTaskSpec removes the script folder', () => {
  const f = fixture();
  try {
    const rep = path.join(f.pacx, 'outputs', 'reports', '77');
    fs.mkdirSync(rep, { recursive: true });
    fs.writeFileSync(path.join(rep, 'playwright-run.md'), MD);
    fs.mkdirSync(path.join(f.run, 'state', 'task-specs'), { recursive: true });
    fs.writeFileSync(path.join(f.run, 'state', 'task-specs', '77.json'), JSON.stringify({ id: '77', running: false, history: [{ at: '2026-11-23T00:00:00Z' }] }));

    clearTaskSpecReport(f.pacx, f.run, '77');
    assert.equal(fs.existsSync(path.join(rep, 'playwright-run.md')), false);
    assert.equal(fs.existsSync(path.join(f.run, 'state', 'task-specs', '77.json')), false);
    // Task script folder MUST stay intact when only clearing report
    assert.equal(fs.existsSync(path.join(f.pacx, 'tools', 'pipeline', 'qa-repo', 'tests', 'tasks', '77', '77.spec.ts')), true);

    const del = deleteTaskSpec(f.pacx, f.run, '77');
    assert.equal(del.deletedScript, true);
    assert.equal(fs.existsSync(path.join(f.pacx, 'tools', 'pipeline', 'qa-repo', 'tests', 'tasks', '77')), false);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
