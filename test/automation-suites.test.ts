import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertSafeStagingUrl,
  computeLatencyStats,
  parseNodeTapSummary,
  resolvePerfTargets,
  buildPerfWaves,
  evaluatePerfOutcome,
  runPerfLoadStressSuite,
  runSecurityStaticAndHeadersSuite,
  validateCloudflareSecurityOutputs,
  classifySmokeCellReason,
  buildSmokeBaselineReport,
  saveSmokeBaseline,
  clearSmokeBaseline,
  inspectBackendMongoTestConfig,
  readMongoTunnelConfig,
  readMongoTunnelProfiles,
  ensureMongoTestTunnel,
  ensureAllMongoTunnels,
  loadAutomationSchedule,
  saveAutomationSchedule,
  shouldRunScheduledAutomation,
  partitionJestTestFiles,
} from '../lib/automation-suites.js';

test('assertSafeStagingUrl permits PACX staging/local URLs and rejects production or unknown origins', () => {
  assert.equal(assertSafeStagingUrl('https://www.sg.net/pacx/'), 'https://www.sg.net/pacx/');
  assert.equal(assertSafeStagingUrl('https://portal.sg.net/'), 'https://portal.sg.net/');
  assert.equal(assertSafeStagingUrl('http://127.0.0.1:3900/api/state'), 'http://127.0.0.1:3900/api/state');
  assert.throws(() => assertSafeStagingUrl('https://pacx.pacificinternet.com'), /PRODUCTION/i);
  assert.throws(() => assertSafeStagingUrl('https://pacx.pacificinternet.co.th'), /PRODUCTION/i);
  assert.throws(() => assertSafeStagingUrl('https://example.com'), /không nằm trong danh sách Staging/i);
});

test('computeLatencyStats & parseNodeTapSummary calculate accurate percentiles and test counts', () => {
  const stats = computeLatencyStats([10, 20, 30, 40, 50, 100] as any);
  assert.equal(stats.minMs, 10);
  assert.equal(stats.maxMs, 100);
  assert.ok(stats.p95Ms >= 50 && stats.p95Ms <= 100);

  const tap = parseNodeTapSummary('# tests 12\n# pass 11\n# fail 1\nnot ok 4 - sample failing test');
  assert.equal(tap.tests, 12);
  assert.equal(tap.pass, 11);
  assert.equal(tap.fail, 1);
  assert.deepEqual(tap.failures, ['sample failing test']);
});

test('runPerfLoadStressSuite runs bounded load & stepped stress ramp against mocked staging fetch', async () => {
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-perf-'));
  let count = 0;
  const mockFetch: any = async () => {
    count++;
    return { status: 200, arrayBuffer: async () => new ArrayBuffer(8) };
  };
  try {
    const out: any = await runPerfLoadStressSuite({
      mode: 'stress',
      site: 'SG',
      targetUrl: 'http://127.0.0.1:3900/health',
      concurrency: 4,
      durationSec: 2,
      runDir,
      fetchImpl: mockFetch,
    } as any);
    assert.equal(out.kind, 'perf');
    assert.equal(out.mode, 'stress');
    assert.ok(out.stages.length >= 2);
    assert.equal(out.summary.errorRatePct, 0);
    assert.ok(count > 0);
    assert.ok(fs.existsSync(path.join(runDir, 'state', 'automation', 'perf-latest.json')));
  } finally {
    fs.rmSync(runDir, { recursive: true, force: true });
  }
});

test('runSecurityStaticAndHeadersSuite detects insecure headers/CORS and verifies Cloudflare security-audit-skill', async () => {
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-sec-'));
  const pacxRoot = 'S:\\JOB\\PACX\\PACX';
  const mockFetch: any = async () => ({
    status: 200,
    headers: {
      get: (k) => ({
        'x-powered-by': 'Express',
        'access-control-allow-origin': '*',
        'access-control-allow-credentials': 'true',
      }[k] || ''),
      getSetCookie: () => ['sid=abc; Path=/'],
    },
  });
  try {
    const out: any = await runSecurityStaticAndHeadersSuite({
      pacxRoot,
      runDir,
      site: 'SG',
      targetUrls: ['https://www.sg.net/pacx/'] as any,
      fetchImpl: mockFetch,
    } as any);
    assert.equal(out.overall, 'FAIL');
    assert.ok(out.findings.some((f) => f.area === 'CORS'));
    assert.ok(out.findings.some((f) => f.area === 'Cookie Security'));
    assert.ok(out.findings.some((f) => f.area === 'Security Headers'));
    assert.equal(out.cloudflareSkillReady, fs.existsSync(path.join(pacxRoot, '.claude', 'skills', 'security-audit', 'SKILL.md')));
  } finally {
    fs.rmSync(runDir, { recursive: true, force: true });
  }
});

test('Cloudflare validateCloudflareSecurityOutputs validates schemas & dashboard wires all 4 automation suites', async () => {
  const root = path.resolve(import.meta.dirname, '..');
  const appJs = fs.readFileSync(path.join(root, 'lib', 'web-src', 'app.ts'), 'utf8');
  const botMjs = fs.readFileSync(path.join(root, 'bot.ts'), 'utf8');
  const aiJson = JSON.parse(fs.readFileSync(path.join(root, 'config', 'ai.json'), 'utf8'));

  assert.match(appJs, /function automationSuitesHtml/);
  assert.match(appJs, /data-autostart="unit"/);
  assert.match(appJs, /data-autostart="api"/);
  assert.match(appJs, /data-autostart="perf"/);
  assert.match(appJs, /data-autostart="security-ai"/);
  assert.match(botMjs, /cmd === 'auto-test'/);
  assert.ok(aiJson.geminiAllowedKinds.includes('securityAudit'));

  const pacxRoot = 'S:\\JOB\\PACX\\PACX';
  if (fs.existsSync(path.join(pacxRoot, '.claude', 'skills', 'security-audit', 'validate-coverage-ledger.cjs'))) {
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-cf-val-'));
    try {
      fs.writeFileSync(path.join(tmpOut, 'coverage-ledger.json'), JSON.stringify({
        surface: 'api',
        files_read: ['backend/src/app.ts'],
        classes_checked: ['auth'],
      }));
      fs.writeFileSync(path.join(tmpOut, 'findings.json'), JSON.stringify([]));
      const val = await validateCloudflareSecurityOutputs({ pacxRoot, secOutDir: tmpOut });
      assert.equal(typeof val.ok, 'boolean');
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  }
});

test('smoke baseline categorizes matrix failure reasons, confirms baseline, and flags only new regressions', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-smoke-base-'));
  const authRoot = path.join(tmp, 'auth');
  const runDir = path.join(tmp, 'run');
  fs.mkdirSync(path.join(authRoot, 'reports'), { recursive: true });
  fs.mkdirSync(path.join(runDir, 'state'), { recursive: true });
  try {
    assert.equal(classifySmokeCellReason({ status: 'FAIL', reason: 'no enabled "Add to cart" for keyword qax' }).code, 'domain_registrar');
    assert.equal(classifySmokeCellReason({ status: 'FAIL', reason: 'sign-up error: connect EHOSTUNREACH 121.200.240.182:80' }).code, 'staging_infra');

    const matrixPath = path.join(authRoot, 'reports', 'latest-matrix.json');
    fs.writeFileSync(matrixPath, JSON.stringify({
      endedAt: '2026-11-17T08:00:00Z',
      results: [
        { site: 'SG', flow: 'login-storefront', status: 'PASS', reason: 'ok' },
        { site: 'SG', flow: 'cart', status: 'FAIL', verified: true, reason: 'no enabled "Add to cart" for keyword qa123' },
        { site: 'MY', flow: 'login-corporate', status: 'SKIPPED', verified: true, reason: 'Corporate is switched off' },
      ],
    }));

    const before = buildSmokeBaselineReport(authRoot, runDir);
    assert.equal(before.confirmedAt, null);
    assert.equal(before.withinBaseline, false);
    assert.equal(before.totalNonPass, 2);

    const saved = saveSmokeBaseline(authRoot, runDir, 'Known domain/corp baseline');
    assert.equal(saved.withinBaseline, true);
    assert.equal(saved.newRegressions.length, 0);

    // Inject a brand new failure -> must be flagged outside baseline
    fs.writeFileSync(matrixPath, JSON.stringify({
      endedAt: '2026-11-17T09:00:00Z',
      results: [
        { site: 'SG', flow: 'login-storefront', status: 'FAIL', verified: true, reason: 'HTTP 500 login crash' },
        { site: 'SG', flow: 'cart', status: 'FAIL', verified: true, reason: 'no enabled "Add to cart" for keyword qa456' },
        { site: 'MY', flow: 'login-corporate', status: 'SKIPPED', verified: true, reason: 'Corporate is switched off' },
      ],
    }));
    const after: any = buildSmokeBaselineReport(authRoot, runDir);
    assert.equal(after.withinBaseline, false);
    assert.equal(after.newRegressions.length, 1);
    assert.equal(after.newRegressions[0].flow, 'login-storefront');

    clearSmokeBaseline(runDir);
    assert.equal(buildSmokeBaselineReport(authRoot, runDir).confirmedAt, null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('bot.mjs accepts long doc-* task IDs (up to 48 chars) for stop/abort/delete', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const botMjs = fs.readFileSync(path.join(root, 'bot.ts'), 'utf8');
  assert.match(botMjs, /\^\[A-Za-z0-9_-\]\{1,48\}\$/);
  assert.match(botMjs, /save-smoke-baseline/);
  assert.match(botMjs, /cleanedOrphans/);
  assert.match(botMjs, /action === 'auto-schedule'/);
});

test('inspectBackendMongoTestConfig validates MONGODB_TEST_URL safety rules without leaking credentials', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-mongo-cfg-'));
  const backendDir = path.join(tmp, 'project', 'source', 'pi-ecom-system', 'backend');
  fs.mkdirSync(backendDir, { recursive: true });
  const prev = process.env.MONGODB_TEST_URL;
  delete process.env.MONGODB_TEST_URL;
  try {
    fs.writeFileSync(path.join(backendDir, '.env'), 'MONGODB_URL=mongodb+srv://user:secret@cluster.example/prod\n');
    const absent: any = inspectBackendMongoTestConfig(tmp);
    assert.equal(absent.status, 'absent');

    fs.writeFileSync(path.join(backendDir, '.env'), 'MONGODB_TEST_URL=mongodb+srv://alice:supersecret@cluster.example/pi-ecom\n');
    const refused: any = inspectBackendMongoTestConfig(tmp);
    assert.equal(refused.status, 'refused');
    assert.ok(!refused.maskedUrl.includes('supersecret'));

    fs.writeFileSync(path.join(backendDir, '.env'), 'MONGODB_TEST_URL=mongodb://127.0.0.1:27017/pi-ecom-test\n');
    const usable: any = inspectBackendMongoTestConfig(tmp);
    assert.equal(usable.status, 'usable');
    assert.equal(usable.database, 'pi-ecom-test');
  } finally {
    if (prev !== undefined) process.env.MONGODB_TEST_URL = prev;
    else delete process.env.MONGODB_TEST_URL;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('automation schedule honors configured days, hours, UTC offset, and cooldown interval', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-sched-'));
  try {
    const cfg = { watch: { days: [1, 2, 3, 4, 5], startHour: 8, endHour: 18, utcOffsetHours: 7 } };
    const saved = saveAutomationSchedule(tmp, { enabled: true, days: [1, 3, 5], startHour: 9, endHour: 17, intervalMinutes: 120, suites: ['unit', 'api'] }, cfg);
    assert.equal(saved.enabled, true);
    assert.deepEqual(saved.days, [1, 3, 5]);
    const loaded = loadAutomationSchedule(cfg, tmp);
    assert.deepEqual(loaded.suites, ['unit', 'api']);

    // Monday 2026-11-16 10:00 UTC+7 = 03:00Z (day=1, hour=10 -> inside)
    const mon10am = Date.parse('2026-11-16T03:00:00Z');
    assert.equal(shouldRunScheduledAutomation(loaded, null, mon10am).due, true);
    // Still within 120m cooldown -> false
    assert.equal(shouldRunScheduledAutomation(loaded, { lastRunAt: '2026-11-16T02:00:00Z' } as any, mon10am).due, false);
    // Past 120m cooldown -> true
    assert.equal(shouldRunScheduledAutomation(loaded, { lastRunAt: '2026-11-16T00:30:00Z' } as any, mon10am).due, true);
    // Tuesday 2026-11-17 10:00 UTC+7 (day=2 not in [1,3,5]) -> false
    const tue10am = Date.parse('2026-11-17T03:00:00Z');
    assert.equal(shouldRunScheduledAutomation(loaded, null, tue10am).due, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Perf runner resolves multi-endpoint staging targets and evaluates Baseline/Stress/Spike/Soak capacities', async () => {
  const apiRes = resolvePerfTargets({ site: 'SG', targetKind: 'api-public' });
  assert.equal(apiRes.targetKind, 'api-public');
  assert.equal(apiRes.urls.length, 4);
  assert.ok(apiRes.urls.some((u) => u.endsWith('/api/v1/customer/products')));

  const mixedRes = resolvePerfTargets({ site: 'SG', targetKind: 'mixed' });
  assert.equal(mixedRes.urls.length, 5);

  const customRes = resolvePerfTargets({ site: 'SG', targetUrl: 'http://127.0.0.1:3900/health, https://www.sg.net/api/v1/customer/countries' });
  assert.equal(customRes.targetKind, 'custom');
  assert.equal(customRes.urls.length, 2);
  assert.throws(() => resolvePerfTargets({ targetUrl: 'https://pacx.pacificinternet.com/api/v1/customer/countries' }), /PRODUCTION/i);

  const spikePlan = buildPerfWaves({ mode: 'spike', concurrency: 10, durationSec: 120 });
  assert.equal(spikePlan.waves.length, 3);
  assert.equal(spikePlan.waves[1].concurrency, 30);

  const soakPlan = buildPerfWaves({ mode: 'soak', concurrency: 15, durationSec: 300 });
  assert.equal(soakPlan.durSec, 300);
  assert.equal(soakPlan.waves.length, 4);

  const stressEval: any = evaluatePerfOutcome({
    mode: 'stress',
    baseConc: 10,
    slaWarnMs: 1500,
    slaFailMs: 3000,
    stages: [
      { concurrency: 5, totalRequests: 100, okCount: 100, errorCount: 0, elapsedMs: 1000, rps: 100, p95Ms: 200, p99Ms: 300, errorRatePct: 0 },
      { concurrency: 10, totalRequests: 150, okCount: 150, errorCount: 0, elapsedMs: 1000, rps: 150, p95Ms: 450, p99Ms: 600, errorRatePct: 0 },
      { concurrency: 20, totalRequests: 120, okCount: 90, errorCount: 30, elapsedMs: 1000, rps: 120, p95Ms: 3800, p99Ms: 4200, errorRatePct: 25 },
    ] as any,
  });
  assert.equal(stressEval.overall, 'WARN');
  assert.equal(stressEval.insights.maxSafeConcurrency, 10);
  assert.equal(stressEval.insights.breakingPointConcurrency, 20);

  const brokenRecovery: any = evaluatePerfOutcome({
    mode: 'spike',
    baseConc: 10,
    slaWarnMs: 1500,
    slaFailMs: 3000,
    stages: [
      { phase: 'warmup', concurrency: 4, totalRequests: 40, okCount: 40, errorCount: 0, elapsedMs: 1000, rps: 40, p95Ms: 150, p99Ms: 200, errorRatePct: 0 },
      { phase: 'spike', concurrency: 30, totalRequests: 80, okCount: 50, errorCount: 30, elapsedMs: 1000, rps: 80, p95Ms: 3500, p99Ms: 4000, errorRatePct: 37.5 },
      { phase: 'recovery', concurrency: 4, totalRequests: 20, okCount: 14, errorCount: 6, elapsedMs: 1000, rps: 20, p95Ms: 2200, p99Ms: 2500, errorRatePct: 30 },
    ] as any,
  });
  assert.equal(brokenRecovery.overall, 'FAIL');
  assert.equal(brokenRecovery.insights.recoveryOk, false);

  const leakSoak: any = evaluatePerfOutcome({
    mode: 'soak',
    baseConc: 10,
    slaWarnMs: 1500,
    slaFailMs: 3000,
    stages: [
      { concurrency: 10, totalRequests: 100, okCount: 100, errorCount: 0, elapsedMs: 1000, rps: 100, p95Ms: 300, p99Ms: 400, errorRatePct: 0 },
      { concurrency: 10, totalRequests: 100, okCount: 100, errorCount: 0, elapsedMs: 1000, rps: 100, p95Ms: 450, p99Ms: 600, errorRatePct: 0 },
      { concurrency: 10, totalRequests: 100, okCount: 100, errorCount: 0, elapsedMs: 1000, rps: 100, p95Ms: 700, p99Ms: 850, errorRatePct: 0 },
      { concurrency: 10, totalRequests: 100, okCount: 100, errorCount: 0, elapsedMs: 1000, rps: 100, p95Ms: 950, p99Ms: 1100, errorRatePct: 0 },
    ] as any,
  });
  assert.equal(leakSoak.overall, 'WARN');
  assert.equal(leakSoak.insights.leakSuspected, true);
  assert.ok(leakSoak.insights.latencyDriftPct > 200);

  const seenUrls = new Set<any>();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-multi-ep-'));
  try {
    const out: any = await runPerfLoadStressSuite({
      mode: 'spike',
      site: 'SG',
      targetUrl: 'http://127.0.0.1:3900/health, http://127.0.0.1:3900/api/state',
      concurrency: 3,
      durationSec: 2,
      runDir: tmpDir,
      fetchImpl: (async (u: any) => { seenUrls.add(u); return { status: 200, arrayBuffer: async () => new ArrayBuffer(4) }; }) as any,
    } as any);
    assert.equal(out.overall, 'PASS');
    assert.equal(out.stages.length, 3);
    assert.equal(seenUrls.size, 2);
    assert.equal(out.byEndpoint.length, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('inspectBackendMongoTestConfig detects state/mongo-tunnel.json and masks credentials cleanly', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-tun-cfg-'));
  const backendDir = path.join(tmp, 'project', 'source', 'pi-ecom-system', 'backend');
  const runDir = path.join(tmp, 'run');
  fs.mkdirSync(backendDir, { recursive: true });
  fs.mkdirSync(path.join(runDir, 'state'), { recursive: true });
  const prev = process.env.MONGODB_TEST_URL;
  delete process.env.MONGODB_TEST_URL;
  try {
    fs.writeFileSync(path.join(backendDir, '.env'), 'MONGODB_TEST_URL=mongodb://u1:s3cr3t@127.0.0.1:27018/pacx-qa-test?authSource=admin&directConnection=true\n');
    fs.writeFileSync(path.join(runDir, 'state', 'mongo-tunnel.json'), JSON.stringify({
      localPort: 27018, remoteHost: '10.2.12.2', remotePort: 27017, sshHost: '10.1.30.2', sshPort: 23356, sshUser: 'heysheep01', identityFile: 'C:/key',
    }));
    const tcfg: any = readMongoTunnelConfig(runDir);
    assert.equal(tcfg.localPort, 27018);
    const info: any = inspectBackendMongoTestConfig(tmp, { runDir, tunnelProbe: { active: true } } as any);
    assert.equal(info.status, 'usable');
    assert.equal(info.database, 'pacx-qa-test');
    assert.ok(!info.maskedUrl.includes('s3cr3t'));
    assert.ok(!info.maskedUrl.includes('127.0.0.1'));
    assert.ok(!info.maskedUrl.includes('27018'));
    assert.equal(info.tunnel.configured, true);
    assert.equal(info.tunnel.active, true);
    assert.equal(info.tunnel.sshTarget, undefined);
  } finally {
    if (prev !== undefined) process.env.MONGODB_TEST_URL = prev;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildAutomationRollup ranks worst verdict, flags stale and DB-skip warnings, and sweepStaleTmp removes old tmp files', async () => {
  const { buildAutomationRollup, sweepStaleTmp } = await import('../lib/automation-suites.js');
  const fsm = await import('node:fs');
  const osm = await import('node:os');
  const pathm = await import('node:path');
  const now = Date.parse('2026-11-22T00:00:00Z');
  const r: any = buildAutomationRollup({
    unit: { overall: 'PASS', endedAt: '2026-11-21T00:00:00Z', summary: { passed: 5, failed: 0, skipped: 0 }, backend: { status: 'PASS', dbSkippedReason: 'tunnel down' } },
    api: { overall: 'FAIL', endedAt: '2026-11-10T00:00:00Z', summary: { fail: 1, blocked: 0, checksPassed: 1, checksTotal: 2 }, sites: [{ site: 'SG', status: 'FAIL', reason: 'boom' }] },
    perf: null,
    security: { overall: 'WARN', endedAt: '2026-11-21T00:00:00Z', summary: { total: 1, high: 0, medium: 1, low: 0 }, findings: [{ severity: 'Medium', title: 'hdr' }] },
  }, now);
  assert.equal(r.overall, 'FAIL');
  assert.equal(r.rows.find((x: any) => x.key === 'unit').verdict, 'WARN');
  assert.equal(r.rows.find((x: any) => x.key === 'api').stale, true);
  assert.equal(r.rows.find((x: any) => x.key === 'perf').verdict, 'NONE');
  assert.equal(r.counts.fail, 1);
  const dir = fsm.mkdtempSync(pathm.join(osm.tmpdir(), 'sweep-'));
  const old = pathm.join(dir, 'a.json.1.tmp');
  const fresh = pathm.join(dir, 'b.json.2.tmp');
  fsm.writeFileSync(old, '{}');
  fsm.writeFileSync(fresh, '{}');
  const past = new Date(Date.now() - 3600 * 1000);
  fsm.utimesSync(old, past, past);
  assert.equal(sweepStaleTmp(dir), 1);
  assert.equal(fsm.existsSync(old), false);
  assert.equal(fsm.existsSync(fresh), true);
  fsm.rmSync(dir, { recursive: true, force: true });
});

test('runUnitTestSuite target=all runs PACX backend+portal+storefront Jest and skips QA workspace tests', async () => {
  const { runUnitTestSuite, buildAutomationRollup } = await import('../lib/automation-suites.js');
  const tmpPacx = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-src-unit-'));
  const tmpRun = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-run-unit-'));
  try {
    const srcRoot = path.join(tmpPacx, 'project', 'source', 'pi-ecom-system');
    for (const [sub, passed, failed, skipped] of [['backend', 3, 0, 0], ['portal', 2, 0, 0], ['storefront', 4, 1, 0]] as const) {
      const jestDir = path.join(srcRoot, sub, 'node_modules', 'jest', 'bin');
      fs.mkdirSync(jestDir, { recursive: true });
      fs.writeFileSync(
        path.join(jestDir, 'jest.js'),
        `const fs = require('fs');
const outArg = process.argv.find((a) => a.startsWith('--outputFile='));
const outFile = outArg.slice('--outputFile='.length);
const payload = {
  numPassedTestSuites: ${failed ? 0 : 1},
  numFailedTestSuites: ${failed ? 1 : 0},
  numPendingTestSuites: 0,
  numPassedTests: ${passed},
  numFailedTests: ${failed},
  numPendingTests: ${skipped},
  testResults: ${failed ? `[{ name: ${JSON.stringify(path.join(srcRoot, sub, 'src', 'sample.test.ts'))}, status: 'failed', assertionResults: [{ status: 'failed', fullName: 'broken unit spec' }] }]` : '[]'}
};
fs.writeFileSync(outFile, JSON.stringify(payload));
process.exit(${failed ? 1 : 0});
`
      );
    }

    const res: any = await runUnitTestSuite({
      qaRoot: path.join(tmpPacx, 'nonexistent-qa-root'),
      pacxRoot: tmpPacx,
      runDir: tmpRun,
      target: 'all',
    });

    assert.equal(res.workspace, null, 'target=all must run PACX project only, never QA workspace tests');
    assert.equal(res.backend.passed, 3);
    assert.equal(res.portal.passed, 2);
    assert.equal(res.storefront.passed, 4);
    assert.equal(res.storefront.failed, 1);
    assert.equal(res.summary.passed, 9);
    assert.equal(res.summary.failed, 1);
    assert.equal(res.overall, 'FAIL');

    const rollup: any = buildAutomationRollup({ unit: res });
    const unitRow = rollup.rows.find((r: any) => r.key === 'unit');
    assert.equal(unitRow.verdict, 'FAIL');
    assert.ok(unitRow.problems.some((p: string) => /Storefront Jest: 1 test lỗi/.test(p)));
  } finally {
    fs.rmSync(tmpPacx, { recursive: true, force: true });
    fs.rmSync(tmpRun, { recursive: true, force: true });
  }
});

test('partitionJestTestFiles separates parallel non-DB specs from sequential setupTestDB specs', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-jestpart-'));
  try {
    fs.mkdirSync(path.join(tmp, 'src', 'modules', 'order'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'src', 'modules', 'auth'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'src', 'modules', 'order', 'order.service.test.ts'), 'it("works", () => {});');
    fs.writeFileSync(path.join(tmp, 'src', 'modules', 'auth', 'auth.integration.test.ts'), 'import { setupTestDB } from "../jest/test-database"; setupTestDB();');
    const p = partitionJestTestFiles(tmp);
    assert.deepEqual(p.nonDbFiles, ['src/modules/order/order.service.test.ts']);
    assert.deepEqual(p.dbFiles, ['src/modules/auth/auth.integration.test.ts']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('readMongoTunnelProfiles merges non-secret SG/MY/TH SSH configs and ensureMongoTestTunnel honors masked URL port', async () => {
  const net = await import('node:net');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-multitun-'));
  const backendDir = path.join(tmp, 'project', 'source', 'pi-ecom-system', 'backend');
  const runDir = path.join(tmp, 'run');
  fs.mkdirSync(backendDir, { recursive: true });
  fs.mkdirSync(path.join(runDir, 'state'), { recursive: true });
  const srv1 = net.createServer();
  const srv2 = net.createServer();
  await new Promise<void>((r) => srv1.listen(0, '127.0.0.1', () => r()));
  await new Promise<void>((r) => srv2.listen(0, '127.0.0.1', () => r()));
  const p1 = (srv1.address() as any).port;
  const p2 = (srv2.address() as any).port;
  const prevUrl = process.env.MONGODB_TEST_URL;
  delete process.env.MONGODB_TEST_URL;
  try {
    const integFile = path.join(tmp, 'integrations.json');
    fs.writeFileSync(path.join(runDir, 'state', 'mongo-tunnel.json'), JSON.stringify({
      localPort: p1, remoteHost: '10.2.12.2', remotePort: 27017, sshHost: '10.1.30.2', sshPort: 23356, sshUser: 'heysheep01', identityFile: 'C:/key',
    }));
    fs.writeFileSync(integFile, JSON.stringify({
      databases: [
        { id: 'sg', favorite: 'DB SG', username: 'secret_u1', password: 'secret_p1', ssh: { enabled: true, useProxyJump: false, jumpHost: '10.1.30.2', jumpPort: 23356, jumpUser: 'heysheep01', targetHost: '10.2.12.2', targetPort: 27017, localPort: p1, keyFile: 'C:/key' } },
        { id: 'my', favorite: 'DB MY', username: 'secret_u2', password: 'secret_p2', ssh: { enabled: true, useProxyJump: true, jumpHost: '10.1.30.2', jumpPort: 23356, jumpUser: 'heysheep01', targetHost: '10.1.61.18', targetPort: 2222, targetUser: 'adminos', localPort: p2, keyFile: 'C:/key' } },
      ],
    }));

    const profiles = readMongoTunnelProfiles(runDir, { integrationsFile: integFile });
    assert.deepEqual(profiles.map((p) => [p.id, p.localPort, p.useProxyJump]), [
      ['sg', p1, false],
      ['my', p2, true],
    ]);
    assert.ok(!JSON.stringify(profiles).includes('secret_u2'));
    assert.ok(!JSON.stringify(profiles).includes('secret_p2'));

    fs.writeFileSync(path.join(backendDir, '.env'), `MONGODB_TEST_URL=mongodb://u1:s3cr3t@127.0.0.1:${p1}/pacx-qa-test?directConnection=true\n`);
    const tunMatch: any = await ensureMongoTestTunnel(runDir, { pacxRoot: tmp, integrationsFile: integFile });
    assert.equal(tunMatch.active, true);
    assert.notEqual(tunMatch.skipped, true, 'must check raw port instead of redacted maskedUrl');

    fs.writeFileSync(path.join(backendDir, '.env'), 'MONGODB_TEST_URL=mongodb://u1:s3cr3t@127.0.0.1:27017/pacx-qa-test\n');
    const tunDiff: any = await ensureMongoTestTunnel(runDir, { pacxRoot: tmp, integrationsFile: integFile });
    assert.equal(tunDiff.skipped, true);

    const allRes = await ensureAllMongoTunnels(runDir, { integrationsFile: integFile });
    assert.equal(allRes.ok, true);
    assert.equal(allRes.activeCount, 2);
  } finally {
    if (prevUrl !== undefined) process.env.MONGODB_TEST_URL = prevUrl;
    else delete process.env.MONGODB_TEST_URL;
    await new Promise<void>((r) => srv1.close(() => r()));
    await new Promise<void>((r) => srv2.close(() => r()));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
