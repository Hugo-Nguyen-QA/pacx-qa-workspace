/**
 * Automation Testing Suites runner for PACX QA Workspace:
 * 1. Unit Test Suite: runs PACX source Jest suites (`backend`, `portal`, `storefront` under `project/source/pi-ecom-system`).
 * 2. API Automation Suite: wraps `pacx-auth-bot api` (`api-core` positive/negative/auth/validation checks).
 * 3. Performance / Load / Stress Suite: zero-dependency bounded HTTP GET runner strictly allowlisted to staging/local URLs.
 * 4. Security Automation Suite: 0-token staging HTTP security header/CORS/cookie + source hygiene checks,
 *    plus Cloudflare `security-audit-skill` output validation (`validate-coverage-ledger.cjs`, `validate-findings.cjs`).
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { queueFirestoreSync } from './firebase-db.js';

export const STAGING_SITE_URLS: Record<string, Record<string, string>> = {
  SG: { storefront: 'https://www.sg.net/pacx/', portal: 'https://portal.sg.net/', api: 'https://www.sg.net/api' },
  MY: { storefront: 'https://my-pacx.sg.net/pacx/', portal: 'https://my-portal.sg.net/', api: 'https://my-pacx.sg.net/api' },
  TH: { storefront: 'https://th-pacx.sg.net/pacx/', portal: 'https://th-portal.sg.net/', api: 'https://th-pacx.sg.net/api' },
  PH: { storefront: 'https://ph-pacx.sg.net/pacx/', portal: 'http://ph-portal.sg.net/dashboard', api: 'https://ph-pacx.sg.net/api' },
};

export const PERF_MODES = ['baseline', 'load', 'stress', 'spike', 'soak'];
export const PERF_TARGETS = ['api-public', 'storefront', 'portal', 'mixed', 'custom'];

const DEFAULT_SLA_BY_TARGET: Record<string, { warnP95Ms: number; failP95Ms: number }> = {
  'api-public': { warnP95Ms: 1500, failP95Ms: 3000 },
  storefront: { warnP95Ms: 4000, failP95Ms: 7000 },
  portal: { warnP95Ms: 4000, failP95Ms: 7000 },
  mixed: { warnP95Ms: 4000, failP95Ms: 7000 },
  custom: { warnP95Ms: 3000, failP95Ms: 6000 },
};

const ALLOWED_STAGING_HOST_RE = /^(www|portal|app|my-pacx|my-portal|my-app|th-pacx|th-portal|th-app|ph-pacx|ph-portal|ph-app)\.sg\.net$/i;
const PRODUCTION_HOST_RE = /(?:^|\.)pacificinternet\.[a-z.]+$/i;

/**
 * Validates that a target URL for Load/Stress or Security header checks points ONLY to an allowlisted
 * PACX staging domain or localhost. Production (`pacificinternet.*`) and arbitrary third-party hosts are rejected.
 */
export function assertSafeStagingUrl(rawUrl) {
  let u;
  try {
    u = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error(`URL không hợp lệ: ${rawUrl}`);
  }
  if (!['http:', 'https:'].includes(u.protocol)) {
    throw new Error(`Chỉ hỗ trợ http/https (nhận ${u.protocol})`);
  }
  const host = u.hostname.toLowerCase();
  if (PRODUCTION_HOST_RE.test(host)) {
    throw new Error(`TỪ CHỐI chạy Load/Stress/Security lên PRODUCTION (${host}) — chỉ cho phép Staging hoặc Local!`);
  }
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (!isLocal && !ALLOWED_STAGING_HOST_RE.test(host)) {
    throw new Error(`Host "${host}" không nằm trong danh sách Staging PACX (.sg.net) hoặc localhost.`);
  }
  return u.toString();
}

export function defaultStagingUrlForSite(site = 'SG', kind = 'storefront') {
  const s = String(site || 'SG').toUpperCase();
  const entry = STAGING_SITE_URLS[s] || STAGING_SITE_URLS.SG;
  return entry[kind] || entry.storefront;
}

const autoDir = (runDir) => path.join(runDir, 'state', 'automation');
const readJsonSafe = (p: string, d: any = null): any => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const writeJsonAtomic = (p, data) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  const body = JSON.stringify(data, null, 2) + '\n';
  fs.writeFileSync(tmp, body);
  try {
    fs.renameSync(tmp, p);
  } catch {
    // Windows: rename can fail (EPERM/EBUSY) while a reader holds the target. Write in place, never leave the .tmp behind.
    try { fs.writeFileSync(p, body); } finally { try { fs.unlinkSync(tmp); } catch { /* already gone */ } }
  }
};

/** Deletes orphaned `*.tmp` files older than maxAgeMs left in a state dir by crashed writers. */
export function sweepStaleTmp(dir, maxAgeMs = 10 * 60 * 1000) {
  let removed = 0;
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.tmp')) continue;
      const full = path.join(dir, f);
      try {
        if (Date.now() - fs.statSync(full).mtimeMs > maxAgeMs) { fs.unlinkSync(full); removed++; }
      } catch { /* raced with another process */ }
    }
  } catch { /* dir missing */ }
  return removed;
}

export function setSuiteRunningState(runDir: string, suiteKey: string, statePatch: Record<string, any>) {
  const f = path.join(autoDir(runDir), 'suites-status.json');
  if (statePatch?.running === true) sweepStaleTmp(autoDir(runDir));
  const cur = readJsonSafe(f, {});
  cur[suiteKey] = { ...(cur[suiteKey] || {}), ...statePatch, updatedAt: new Date().toISOString() };
  writeJsonAtomic(f, cur);
  return cur;
}

function runProcess(bin: string, args: string[], { cwd, env, timeoutMs = 240000 }: { cwd?: string; env?: Record<string, any>; timeoutMs?: number } = {}): Promise<any> {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const child = spawn(bin, args, { cwd, env: { ...process.env, ...env }, windowsHide: true });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout?.on('data', (d) => {
      if (stdout.length < 250000) stdout += String(d);
    });
    child.stderr?.on('data', (d) => {
      if (stderr.length < 150000) stderr += String(d);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid) {
        try {
          spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        } catch {}
      } else {
        try { child.kill('SIGKILL'); } catch {}
      }
    }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ status: code, stdout, stderr, timedOut, durationMs: Date.now() - startedAt });
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ status: null, stdout, stderr: `${stderr}\n${err?.message || ''}`, timedOut, durationMs: Date.now() - startedAt });
    });
  });
}

/** Parses `node --test` TAP output into suite summary counts. */
export function parseNodeTapSummary(tapText = '') {
  const m = (key) => {
    const re = new RegExp(`^#\\s*${key}\\s+(\\d+)`, 'mi');
    const hit = re.exec(tapText);
    return hit ? Number(hit[1]) : null;
  };
  const tests = m('tests');
  const pass = m('pass');
  const fail = m('fail');
  const skipped = (m('skipped') || 0) + (m('todo') || 0);
  const failures: string[] = [];
  for (const line of String(tapText).split(/\r?\n/)) {
    const fm = /^not ok\s+\d+\s+-\s+(.+)$/.exec(line.trim());
    if (fm) failures.push(fm[1].slice(0, 160));
  }
  return { tests, pass, fail, skipped, failures: failures.slice(0, 20) };
}

/** Splits Jest suites in `backend/src` into parallel non-DB specs vs sequential `setupTestDB` specs. */
export function partitionJestTestFiles(backendDir: string, scope = '') {
  const srcDir = path.join(backendDir, 'src');
  const nonDbFiles: string[] = [];
  const dbFiles: string[] = [];
  if (!fs.existsSync(srcDir)) return { nonDbFiles, dbFiles };
  let scopeRe: RegExp | null = null;
  if (scope) {
    try { scopeRe = new RegExp(scope, 'i'); } catch { scopeRe = null; }
  }
  const stack: string[] = [srcDir];
  while (stack.length) {
    const cur = stack.pop()!;
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        if (ent.name !== 'node_modules' && ent.name !== 'dist') stack.push(full);
        continue;
      }
      if (!ent.isFile() || !/\.(test|spec)\.[jt]sx?$/i.test(ent.name)) continue;
      const rel = path.relative(backendDir, full).replace(/\\/g, '/');
      if (scopeRe && !scopeRe.test(rel)) continue;
      const body = fs.readFileSync(full, 'utf8');
      if (/\bsetupTestDB\b/.test(body)) dbFiles.push(rel);
      else nonDbFiles.push(rel);
    }
  }
  nonDbFiles.sort();
  dbFiles.sort();
  return { nonDbFiles, dbFiles };
}

async function runJestBatch(
  jestBin: string,
  projectDir: string,
  tmpJson: string,
  { files = null, scope = '', runInBand = false, hasUsableDb = false, testTimeoutMs = 0, env = {}, timeoutMs = 240000 }: Record<string, any> = {}
) {
  fs.mkdirSync(path.dirname(tmpJson), { recursive: true });
  try { fs.unlinkSync(tmpJson); } catch {}
  const args = [jestBin];
  if (Array.isArray(files) && files.length) {
    args.push('--runTestsByPath', ...files);
  } else if (scope) {
    args.push('--testPathPattern', scope, '--passWithNoTests');
  }
  const perTestTimeout = Number(testTimeoutMs) || (hasUsableDb ? 20000 : 12000);
  args.push(runInBand ? '--runInBand' : '--maxWorkers=4', '--forceExit', `--testTimeout=${perTestTimeout}`, '--json', `--outputFile=${tmpJson}`);
  const res = await runProcess(process.execPath, args, { cwd: projectDir, env, timeoutMs });
  const report = readJsonSafe(tmpJson, null);
  try { fs.unlinkSync(tmpJson); } catch {}
  return { res, report };
}

function summarizeJestReports(
  projectDir: string,
  reports: any[],
  lastRes: any,
  durationTotal: number,
  extra: Record<string, any> = {}
) {
  if (!reports.length) {
    return {
      status: 'FAIL',
      suitesPassed: 0,
      suitesFailed: 1,
      suitesSkipped: 0,
      passed: 0,
      failed: 1,
      skipped: 0,
      failures: [{ file: 'jest', tests: [], message: lastRes.timedOut ? 'Jest timed out' : (lastRes.stderr || `exit ${lastRes.status}`).slice(0, 240) }],
      durationMs: durationTotal,
      timedOut: Boolean(lastRes.timedOut),
      ...extra,
    };
  }
  const merged = {
    testResults: reports.flatMap((r) => r.testResults || []),
    numPassedTestSuites: reports.reduce((s, r) => s + Number(r.numPassedTestSuites || 0), 0),
    numFailedTestSuites: reports.reduce((s, r) => s + Number(r.numFailedTestSuites || 0), 0),
    numPendingTestSuites: reports.reduce((s, r) => s + Number(r.numPendingTestSuites || 0), 0),
    numPassedTests: reports.reduce((s, r) => s + Number(r.numPassedTests || 0), 0),
    numFailedTests: reports.reduce((s, r) => s + Number(r.numFailedTests || 0), 0),
    numPendingTests: reports.reduce((s, r) => s + Number(r.numPendingTests || 0), 0),
  };
  const failures: any[] = [];
  for (const tr of merged.testResults) {
    if (tr.status !== 'failed') continue;
    const failedAsserts = (tr.assertionResults || []).filter((a) => a.status === 'failed').map((a) => a.fullName || a.title);
    failures.push({
      file: path.relative(projectDir, tr.name).replace(/\\/g, '/'),
      tests: failedAsserts.slice(0, 8),
      message: failedAsserts.length ? '' : String(tr.message || '').split(/\r?\n/).find(Boolean) || 'Suite error',
    });
  }
  const passed = merged.numPassedTests;
  const failed = merged.numFailedTests + (failures.length && !merged.numFailedTests ? 1 : 0);
  const skipped = merged.numPendingTests;
  const status = lastRes.status === 0 && failed === 0 ? (passed === 0 && merged.numPassedTestSuites === 0 ? 'SKIPPED' : 'PASS') : 'FAIL';
  return {
    status,
    suitesPassed: merged.numPassedTestSuites,
    suitesFailed: merged.numFailedTestSuites,
    suitesSkipped: merged.numPendingTestSuites,
    passed,
    failed,
    skipped,
    failures: failures.slice(0, 15),
    durationMs: durationTotal,
    timedOut: Boolean(lastRes.timedOut),
    ...extra,
  };
}

async function runJestChunkedWithIsolation(
  jestBin: string,
  projectDir: string,
  runDir: string,
  label: string,
  files: string[],
  {
    runInBand = false,
    hasUsableDb = false,
    testTimeoutMs = 12000,
    env = {},
    chunkSize = 25,
    chunkTimeoutMs = 120000,
    singleTimeoutMs = 35000,
  }: Record<string, any> = {}
) {
  const reports: any[] = [];
  let durationTotal = 0;
  let lastRes: any = { status: 0, timedOut: false, stderr: '' };
  let batchIdx = 0;

  async function runSubset(subset: string[]): Promise<void> {
    if (!subset.length) return;
    batchIdx += 1;
    const tmpJson = path.join(autoDir(runDir), `jest-${label}-${process.pid}-${batchIdx}.json`);
    const budget = subset.length === 1 ? singleTimeoutMs : subset.length <= 5 ? Math.min(chunkTimeoutMs, 75000) : chunkTimeoutMs;
    const b = await runJestBatch(jestBin, projectDir, tmpJson, {
      files: subset,
      runInBand,
      hasUsableDb,
      testTimeoutMs,
      env,
      timeoutMs: budget,
    });
    durationTotal += b.res.durationMs;
    if (b.res.status !== 0 || !lastRes.status) lastRes = b.res;
    if (!b.res.timedOut && b.report) {
      reports.push(b.report);
      return;
    }
    if (subset.length === 1) {
      const absFile = path.join(projectDir, subset[0]);
      reports.push({
        numPassedTestSuites: 0,
        numFailedTestSuites: 1,
        numPendingTestSuites: 0,
        numPassedTests: 0,
        numFailedTests: 1,
        numPendingTests: 0,
        testResults: [
          {
            name: absFile,
            status: 'failed',
            message: b.res.timedOut
              ? `Suite timed out (>${Math.round(singleTimeoutMs / 1000)}s — vòng lặp vô hạn hoặc open handle)`
              : (b.res.stderr || `Jest exit ${b.res.status}`).slice(0, 240),
            assertionResults: [],
          },
        ],
      });
      return;
    }
    const mid = Math.ceil(subset.length / 2);
    await runSubset(subset.slice(0, mid));
    await runSubset(subset.slice(mid));
  }

  for (let i = 0; i < files.length; i += chunkSize) {
    await runSubset(files.slice(i, i + chunkSize));
  }
  return { reports, lastRes, durationTotal };
}

function addUnitResultTotals(out: Record<string, any>, partResult: Record<string, any>) {
  out.summary.passed += Number(partResult.passed || 0);
  out.summary.failed += Number(partResult.failed || 0);
  out.summary.skipped += Number(partResult.skipped || 0);
  out.summary.durationMs += Number(partResult.durationMs || 0);
}

/**
 * Runs Unit Tests for the PACX source project (`pacxRoot/project/source/pi-ecom-system`):
 * - `backend` Jest (partitions non-DB parallel vs DB sequential)
 * - `portal` Jest (Vite + React + Testing Library)
 * - `storefront` Jest (Next.js Jest + Testing Library)
 * (`workspace` is supported only when explicitly requested via `--target workspace`.)
 */
export async function runUnitTestSuite({ qaRoot, pacxRoot, runDir, target = 'all', scope = '' }: Record<string, any> = {}) {
  const tMode = ['all', 'backend', 'portal', 'storefront', 'workspace'].includes(target) ? target : 'all';
  const startedAt = new Date().toISOString();
  setSuiteRunningState(runDir, 'unit', { running: true, pid: process.pid, startedAt, target: tMode, scope });

  const out: Record<string, any> = {
    kind: 'unit',
    startedAt,
    target: tMode,
    scope: String(scope || '').trim(),
    overall: 'PASS',
    workspace: null,
    backend: null,
    portal: null,
    storefront: null,
    summary: { passed: 0, failed: 0, skipped: 0, total: 0, durationMs: 0 },
  };

  try {
    if (tMode === 'workspace') {
      const testFiles = fs.readdirSync(path.join(qaRoot, 'test'))
        .filter((f) => f.endsWith('.test.ts') || f.endsWith('.test.mjs'))
        .filter((f) => !out.scope || f.toLowerCase().includes(out.scope.toLowerCase()))
        .map((f) => path.join('test', f));
      if (testFiles.length) {
        const tsxCli = path.join(qaRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
        const usesTsx = testFiles.some((f) => f.endsWith('.test.ts')) && fs.existsSync(tsxCli);
        const runnerArgs = usesTsx
          ? [tsxCli, '--test', '--test-reporter=tap', ...testFiles]
          : ['--test', '--test-reporter=tap', ...testFiles];
        const res = await runProcess(process.execPath, runnerArgs, {
          cwd: qaRoot,
          timeoutMs: 120000,
        });
        const parsed = parseNodeTapSummary(res.stdout);
        const passed = parsed.pass ?? (res.status === 0 ? testFiles.length : 0);
        const failed = parsed.fail ?? (res.status === 0 ? 0 : 1);
        const skipped = parsed.skipped ?? 0;
        out.workspace = {
          status: res.status === 0 && failed === 0 ? 'PASS' : 'FAIL',
          files: testFiles.length,
          passed,
          failed,
          skipped,
          failures: parsed.failures,
          durationMs: res.durationMs,
        };
        addUnitResultTotals(out, out.workspace);
      } else {
        out.workspace = { status: 'SKIPPED', files: 0, passed: 0, failed: 0, skipped: 0, failures: [], durationMs: 0 };
      }
    }

    const sourceRoot = pacxRoot ? path.join(pacxRoot, 'project', 'source', 'pi-ecom-system') : '';
    const backendDir = sourceRoot ? path.join(sourceRoot, 'backend') : '';

    if ((tMode === 'backend' || tMode === 'all') && backendDir) {
      const jestBin = path.join(backendDir, 'node_modules', 'jest', 'bin', 'jest.js');
      if (fs.existsSync(jestBin)) {
        const mongoCfg = inspectBackendMongoTestConfig(pacxRoot);
        let hasUsableDb = mongoCfg?.status === 'usable';
        let dbSkippedReason = '';
        if (runDir && hasUsableDb) {
          const tun: any = await ensureMongoTestTunnel(runDir, { pacxRoot }).catch((e) => ({ configured: true, active: false, error: String(e?.message || e) }));
          // Tunnel configured for this URL but unreachable: DB mode would hang every DB spec until the 10 min timeout. Skip DB specs instead.
          if (tun && tun.configured && !tun.active && !tun.skipped) {
            hasUsableDb = false;
            dbSkippedReason = `SSH tunnel DB test không mở được (${tun.error || 'port đóng'}): bỏ qua suite DB thay vì treo`;
          }
        }
        const jestEnv = dbSkippedReason
          ? { NODE_ENV: 'test', MONGODB_TEST_URL: '' }
          : process.env.MONGODB_TEST_URL
            ? { NODE_ENV: 'test', MONGODB_TEST_URL: process.env.MONGODB_TEST_URL }
            : { NODE_ENV: 'test' };

        const reports: any[] = [];
        let durationTotal = 0;
        let lastRes: any = { status: 0, timedOut: false, stderr: '' };
        const hasSrcDir = fs.existsSync(path.join(backendDir, 'src'));
        if (hasSrcDir) {
          const { nonDbFiles, dbFiles } = partitionJestTestFiles(backendDir, out.scope);
          if (nonDbFiles.length) {
            const b1 = await runJestChunkedWithIsolation(jestBin, backendDir, runDir, 'backend-nondb', nonDbFiles, {
              runInBand: false,
              hasUsableDb: false,
              testTimeoutMs: 8000,
              env: jestEnv,
              chunkSize: 30,
              chunkTimeoutMs: 120000,
              singleTimeoutMs: 35000,
            });
            durationTotal += b1.durationTotal;
            lastRes = b1.lastRes;
            reports.push(...b1.reports);
          }
          if (hasUsableDb && dbFiles.length) {
            const b2 = await runJestChunkedWithIsolation(jestBin, backendDir, runDir, 'backend-db', dbFiles, {
              runInBand: true,
              hasUsableDb: true,
              testTimeoutMs: 20000,
              env: jestEnv,
              chunkSize: 15,
              chunkTimeoutMs: 180000,
              singleTimeoutMs: 45000,
            });
            durationTotal += b2.durationTotal;
            if (b2.lastRes.status !== 0 || !lastRes.status) lastRes = b2.lastRes;
            reports.push(...b2.reports);
          } else if (!hasUsableDb && dbFiles.length && !nonDbFiles.length) {
            const tmpJson = path.join(autoDir(runDir), `jest-backend-${process.pid}.json`);
            const b = await runJestBatch(jestBin, backendDir, tmpJson, { scope: out.scope, runInBand: false, hasUsableDb: false, testTimeoutMs: 8000, env: jestEnv, timeoutMs: 120000 });
            durationTotal += b.res.durationMs;
            lastRes = b.res;
            if (b.report) reports.push(b.report);
          }
          if (!nonDbFiles.length && !dbFiles.length) {
            out.backend = { status: 'SKIPPED', suitesPassed: 0, suitesFailed: 0, suitesSkipped: 0, passed: 0, failed: 0, skipped: 0, failures: [], durationMs: 0 };
          } else {
            out.backend = summarizeJestReports(backendDir, reports, lastRes, durationTotal, dbSkippedReason ? { dbSkippedReason } : {});
          }
        } else {
          const tmpJson = path.join(autoDir(runDir), `jest-backend-${process.pid}.json`);
          const b = await runJestBatch(jestBin, backendDir, tmpJson, { scope: out.scope, runInBand: hasUsableDb, hasUsableDb, testTimeoutMs: hasUsableDb ? 20000 : 8000, env: jestEnv, timeoutMs: 120000 });
          durationTotal += b.res.durationMs;
          lastRes = b.res;
          if (b.report) reports.push(b.report);
          out.backend = summarizeJestReports(backendDir, reports, lastRes, durationTotal, dbSkippedReason ? { dbSkippedReason } : {});
        }
        addUnitResultTotals(out, out.backend);
      } else {
        out.backend = { status: 'SKIPPED', passed: 0, failed: 0, skipped: 0, failures: [{ file: 'jest', tests: [], message: `Missing ${jestBin}` }], durationMs: 0 };
      }
    }

    const frontendTargets: Array<{ key: 'portal' | 'storefront'; extraEnv: () => Record<string, string> }> = [
      {
        key: 'portal',
        extraEnv: () => {
          const env: Record<string, string> = { NODE_ENV: 'test' };
          const portalTsJest = path.join(sourceRoot, 'portal', 'node_modules', 'ts-jest');
          const backendNodeModules = path.join(backendDir, 'node_modules');
          if (!fs.existsSync(portalTsJest) && fs.existsSync(path.join(backendNodeModules, 'ts-jest'))) {
            env.NODE_PATH = [process.env.NODE_PATH, backendNodeModules].filter(Boolean).join(path.delimiter);
          }
          return env;
        },
      },
      {
        key: 'storefront',
        extraEnv: () => ({
          NODE_ENV: 'test',
          NEXT_PUBLIC_API_ENDPOINT: process.env.NEXT_PUBLIC_API_ENDPOINT || 'https://www.sg.net/api/v1',
        }),
      },
    ];

    for (const ft of frontendTargets) {
      if ((tMode !== ft.key && tMode !== 'all') || !sourceRoot) continue;
      const projDir = path.join(sourceRoot, ft.key);
      const jestBin = path.join(projDir, 'node_modules', 'jest', 'bin', 'jest.js');
      if (!fs.existsSync(jestBin)) {
        out[ft.key] = { status: 'SKIPPED', passed: 0, failed: 0, skipped: 0, failures: [{ file: 'jest', tests: [], message: `Missing ${jestBin}` }], durationMs: 0 };
        continue;
      }
      const hasSrcDir = fs.existsSync(path.join(projDir, 'src'));
      if (hasSrcDir) {
        const { nonDbFiles, dbFiles } = partitionJestTestFiles(projDir, out.scope);
        const allFiles = [...nonDbFiles, ...dbFiles];
        if (!allFiles.length) {
          out[ft.key] = { status: 'SKIPPED', suitesPassed: 0, suitesFailed: 0, suitesSkipped: 0, passed: 0, failed: 0, skipped: 0, failures: [], durationMs: 0 };
          continue;
        }
        const runRes = await runJestChunkedWithIsolation(jestBin, projDir, runDir, ft.key, allFiles, {
          runInBand: false,
          testTimeoutMs: 12000,
          env: ft.extraEnv(),
          chunkSize: 25,
          chunkTimeoutMs: 120000,
          singleTimeoutMs: 35000,
        });
        out[ft.key] = summarizeJestReports(projDir, runRes.reports, runRes.lastRes, runRes.durationTotal);
      } else {
        const tmpJson = path.join(autoDir(runDir), `jest-${ft.key}-${process.pid}.json`);
        const batch = await runJestBatch(jestBin, projDir, tmpJson, {
          scope: out.scope,
          runInBand: false,
          testTimeoutMs: 12000,
          env: ft.extraEnv(),
          timeoutMs: 120000,
        });
        out[ft.key] = summarizeJestReports(projDir, batch.report ? [batch.report] : [], batch.res, batch.res.durationMs);
      }
      addUnitResultTotals(out, out[ft.key]);
    }

    out.summary.total = out.summary.passed + out.summary.failed + out.summary.skipped;
    out.overall = out.summary.failed > 0 ? 'FAIL' : out.summary.passed > 0 ? 'PASS' : 'SKIPPED';
    out.endedAt = new Date().toISOString();
    writeJsonAtomic(path.join(autoDir(runDir), 'unit-latest.json'), out);
    queueFirestoreSync('qa_automation', 'unit-latest', out, { runDir });
    return out;
  } finally {
    setSuiteRunningState(runDir, 'unit', { running: false, pid: null, lastStatus: out.overall, endedAt: out.endedAt || new Date().toISOString() });
  }
}

/**
 * Runs API Automation Suite via `pacx-auth-bot api-core` (`positive`, `negative`, `permission`, `validation` checks)
 * and persists structured check summary to `state/automation/api-latest.json`.
 */
export async function runApiAutomationSuite({ authRoot = 'S:\\work-space\\pacx-auth-bot', site = 'SG', runDir }: Record<string, any> = {}) {
  const startedAt = new Date().toISOString();
  const siteArg = String(site || 'SG').toUpperCase() === 'ALL' ? 'all' : String(site || 'SG').toUpperCase();
  setSuiteRunningState(runDir, 'api', { running: true, pid: process.pid, startedAt, site: siteArg });

  const out: Record<string, any> = { kind: 'api', startedAt, site: siteArg, overall: 'FAIL', sites: [] as any[], summary: { pass: 0, fail: 0, blocked: 0, checksPassed: 0, checksTotal: 0 } };
  try {
    const cli = path.join(authRoot, 'dist', 'cli.js');
    if (!fs.existsSync(cli)) throw new Error(`pacx-auth-bot CLI chưa build: ${cli}`);
    const res = await runProcess(process.execPath, [cli, 'api-core', '--site', siteArg, '--parallel', '--json'], { cwd: authRoot, timeoutMs: 240000 });
    let doc: any = null;
    const jsonStart = res.stdout.lastIndexOf('\n{');
    const jsonCandidate = jsonStart >= 0 ? res.stdout.slice(jsonStart + 1) : res.stdout.trim();
    try { doc = JSON.parse(jsonCandidate); } catch { doc = null; }
    const apiCells = Array.isArray(doc?.results) ? doc.results.filter((r) => r.flow === 'api-core') : [];
    const sites = apiCells.map((c) => {
      const checks = Array.isArray(c.checks) ? c.checks : [];
      const checksPassed = checks.filter((k) => k.ok).length;
      out.summary.checksPassed += checksPassed;
      out.summary.checksTotal += checks.length;
      const st = String(c.status || 'SKIPPED').toUpperCase();
      if (st === 'PASS') out.summary.pass++;
      else if (st === 'FAIL') out.summary.fail++;
      else out.summary.blocked++;
      return {
        site: c.site,
        status: st,
        reason: c.reason || '',
        durationMs: c.durationMs || null,
        checksPassed,
        checksTotal: checks.length,
        failedChecks: checks.filter((k) => k.ok === false).slice(0, 10),
      };
    });
    out.sites = sites;
    out.exitCode = res.status;
    out.durationMs = res.durationMs;
    out.overall = out.summary.fail > 0 ? 'FAIL' : (out.summary.blocked > 0 && out.summary.pass === 0) ? 'BLOCKED' : (out.summary.pass > 0 && res.status === 0) ? 'PASS' : (doc?.overall || 'FAIL');
    if (!sites.length && res.status !== 0) {
      out.error = (res.stderr || res.stdout || `exit ${res.status}`).trim().slice(0, 260);
    }
    out.endedAt = new Date().toISOString();
    writeJsonAtomic(path.join(autoDir(runDir), 'api-latest.json'), out);
    queueFirestoreSync('qa_automation', 'api-latest', out, { runDir });
    return out;
  } finally {
    setSuiteRunningState(runDir, 'api', { running: false, pid: null, lastStatus: out.overall, endedAt: out.endedAt || new Date().toISOString() });
  }
}

/** Computes sorted latency percentiles cleanly (`min`, `avg`, `p50`, `p95`, `p99`, `max`). */
export function computeLatencyStats(samples: number[] = []) {
  if (!samples.length) return { minMs: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const pick = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
  const sum = sorted.reduce((s, x) => s + x, 0);
  return {
    minMs: +sorted[0].toFixed(1),
    avgMs: +(sum / sorted.length).toFixed(1),
    p50Ms: +pick(0.5).toFixed(1),
    p95Ms: +pick(0.95).toFixed(1),
    p99Ms: +pick(0.99).toFixed(1),
    maxMs: +sorted[sorted.length - 1].toFixed(1),
  };
}

/**
 * Resolves allowlisted staging/local target URLs for the requested Perf target preset (`api-public`, `storefront`, `portal`, `mixed`, `custom`).
 */
export function resolvePerfTargets({ site = 'SG', targetKind = 'api-public', targetUrl = '' }: Record<string, any> = {}) {
  const s = String(site || 'SG').toUpperCase();
  const entry = STAGING_SITE_URLS[s] || STAGING_SITE_URLS.SG;
  const rawCustom = String(targetUrl || '').trim();
  if (rawCustom) {
    const urls = rawCustom.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean).slice(0, 8).map(assertSafeStagingUrl);
    return { targetKind: 'custom', urls };
  }
  const kind = PERF_TARGETS.includes(targetKind) ? targetKind : 'api-public';
  const apiBase = String(entry.api || `${new URL(entry.storefront).origin}/api`).replace(/\/+$/, '');
  const apiV1 = apiBase.endsWith('/v1') ? apiBase : `${apiBase}/v1`;
  const publicApiUrls = [
    `${apiV1}/customer/countries`,
    `${apiV1}/countries/default`,
    `${apiV1}/customer/products`,
    `${apiV1}/customer/catalogs`,
  ];
  let urls: string[];
  if (kind === 'storefront') urls = [entry.storefront];
  else if (kind === 'portal') urls = [entry.portal];
  else if (kind === 'mixed') urls = [entry.storefront, publicApiUrls[0], publicApiUrls[2], publicApiUrls[3], entry.portal];
  else urls = publicApiUrls;
  return { targetKind: kind, urls: urls.map(assertSafeStagingUrl) };
}

/** Builds multi-phase execution waves (`baseline`, `load`, `stress`, `spike`, `soak`) within safe bounds. */
export function buildPerfWaves({ mode = 'load', concurrency = 10, durationSec = 15 }: Record<string, any> = {}) {
  const perfMode = PERF_MODES.includes(mode) ? mode : 'load';
  const baseConc = Math.max(1, Math.min(100, Math.round(Number(concurrency) || 10)));
  const durSec = Math.max(2, Math.min(600, Math.round(Number(durationSec) || 15)));
  const totalMs = durSec * 1000;

  if (perfMode === 'baseline') {
    const c = Math.min(baseConc, 4);
    return { perfMode, baseConc, durSec, waves: [{ label: `Baseline (${c} VU)`, concurrency: c, durationMs: totalMs }] };
  }
  if (perfMode === 'stress') {
    const steps = [...new Set([
      Math.max(2, Math.round(baseConc * 0.5)),
      baseConc,
      Math.min(100, Math.round(baseConc * 1.5)),
      Math.min(100, Math.round(baseConc * 2)),
    ])].sort((a, b) => a - b);
    const stepMs = Math.max(500, Math.round(totalMs / steps.length));
    return {
      perfMode,
      baseConc,
      durSec,
      waves: steps.map((c, idx) => ({ label: `Step ${idx + 1} (${c} VU)`, concurrency: c, durationMs: stepMs })),
    };
  }
  if (perfMode === 'spike') {
    const warmConc = Math.max(1, Math.min(baseConc, Math.max(2, Math.round(baseConc * 0.4))));
    const spikeConc = Math.min(100, Math.max(warmConc * 3, Math.round(baseConc * 3)));
    const warmMs = Math.max(500, Math.round(totalMs * 0.25));
    const peakMs = Math.max(600, Math.round(totalMs * 0.35));
    const recMs = Math.max(600, Math.round(totalMs * 0.40));
    return {
      perfMode,
      baseConc,
      durSec,
      waves: [
        { label: `Warmup (${warmConc} VU)`, phase: 'warmup', concurrency: warmConc, durationMs: warmMs },
        { label: `Spike Peak (${spikeConc} VU)`, phase: 'spike', concurrency: spikeConc, durationMs: peakMs },
        { label: `Recovery (${warmConc} VU)`, phase: 'recovery', concurrency: warmConc, durationMs: recMs },
      ],
    };
  }
  if (perfMode === 'soak') {
    const winCount = 4;
    const winMs = Math.max(450, Math.round(totalMs / winCount));
    return {
      perfMode,
      baseConc,
      durSec,
      waves: Array.from({ length: winCount }, (_, i) => ({
        label: `Window ${i + 1}/${winCount} (${baseConc} VU)`,
        windowIndex: i + 1,
        concurrency: baseConc,
        durationMs: winMs,
      })),
    };
  }
  return {
    perfMode: 'load',
    baseConc,
    durSec,
    waves: [{ label: `Sustained Load (${baseConc} VU)`, concurrency: baseConc, durationMs: totalMs }],
  };
}

async function runSingleLoadWave(urlsInput: string | string[], { label = '', phase = '', concurrency, durationMs, fetchImpl, timeoutMs = 8000 }: Record<string, any>) {
  const urls = Array.isArray(urlsInput) && urlsInput.length ? urlsInput : [String(urlsInput)];
  const latencies: number[] = [];
  const statusCounts: Record<string, number> = {};
  const epSamples = new Map<string, any>();
  let okCount = 0;
  let errorCount = 0;
  const endAt = Date.now() + durationMs;
  const wallStart = Date.now();

  const recordEndpoint = (url, dt, ok) => {
    let entry = epSamples.get(url);
    if (!entry) {
      entry = { url, okCount: 0, errorCount: 0, latencies: [] };
      epSamples.set(url, entry);
    }
    if (ok) entry.okCount++;
    else entry.errorCount++;
    entry.latencies.push(dt);
  };

  const worker = async (workerIdx) => {
    let reqIdx = 0;
    while (Date.now() < endAt) {
      const target = urls[(workerIdx + reqIdx) % urls.length];
      reqIdx++;
      const t0 = performance.now();
      try {
        const res = await fetchImpl(target, {
          method: 'GET',
          redirect: 'follow',
          signal: AbortSignal.timeout(timeoutMs),
          headers: { 'user-agent': 'PACX-QA-PerfRunner/2.0' },
        });
        await res.arrayBuffer().catch(() => {});
        const dt = performance.now() - t0;
        latencies.push(dt);
        const code = String(res.status || 0);
        statusCounts[code] = (statusCounts[code] || 0) + 1;
        const ok = res.status >= 200 && res.status < 400;
        if (ok) okCount++;
        else errorCount++;
        recordEndpoint(target, dt, ok);
      } catch {
        const dt = performance.now() - t0;
        latencies.push(dt);
        statusCounts.ERR = (statusCounts.ERR || 0) + 1;
        errorCount++;
        recordEndpoint(target, dt, false);
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)));
  const elapsedMs = Math.max(1, Date.now() - wallStart);
  const totalRequests = okCount + errorCount;
  const endpoints = [...epSamples.values()].map((e) => {
    const tot = e.okCount + e.errorCount;
    const stats = computeLatencyStats(e.latencies);
    return {
      url: e.url,
      totalRequests: tot,
      okCount: e.okCount,
      errorCount: e.errorCount,
      errorRatePct: tot ? +((e.errorCount / tot) * 100).toFixed(2) : 0,
      p50Ms: stats.p50Ms,
      p95Ms: stats.p95Ms,
    };
  });

  return {
    label: label || `${concurrency} VU`,
    ...(phase ? { phase } : {}),
    concurrency,
    elapsedMs,
    totalRequests,
    okCount,
    errorCount,
    errorRatePct: totalRequests ? +((errorCount / totalRequests) * 100).toFixed(2) : 0,
    rps: +((totalRequests / elapsedMs) * 1000).toFixed(2),
    statusCounts,
    endpoints,
    ...computeLatencyStats(latencies),
  };
}

/**
 * Evaluates pass/warn/fail & mode-specific capacity signals (`stress` breaking point, `spike` recovery, `soak` drift/leak).
 */
export function evaluatePerfOutcome({ mode = 'load', baseConc = 10, stages = [], slaWarnMs = 1500, slaFailMs = 3000 }: { mode?: string; baseConc?: number; stages?: any[]; slaWarnMs?: number; slaFailMs?: number } = {}) {
  const totalRequests = stages.reduce((s, x) => s + x.totalRequests, 0);
  const totalOk = stages.reduce((s, x) => s + x.okCount, 0);
  const totalErrors = stages.reduce((s, x) => s + x.errorCount, 0);
  const totalMs = stages.reduce((s, x) => s + x.elapsedMs, 0);
  const worstP95 = stages.length ? Math.max(...stages.map((x) => x.p95Ms)) : 0;
  const worstP99 = stages.length ? Math.max(...stages.map((x) => x.p99Ms)) : 0;
  const errorRatePct = totalRequests ? +((totalErrors / totalRequests) * 100).toFixed(2) : 0;
  const peakRps = stages.length ? Math.max(...stages.map((x) => x.rps)) : 0;
  const avgRps = totalMs ? +((totalRequests / totalMs) * 1000).toFixed(2) : 0;

  let overall = totalRequests === 0 || errorRatePct >= 5 || worstP95 >= slaFailMs ? 'FAIL' : (errorRatePct > 1 || worstP95 >= slaWarnMs ? 'WARN' : 'PASS');
  const insights: Record<string, any> = { slaWarnMs, slaFailMs };

  if (mode === 'stress' && stages.length) {
    const waveFailed = (w) => w.totalRequests === 0 || w.errorRatePct >= 5 || w.p95Ms >= slaFailMs;
    const firstBroken = stages.find(waveFailed) || null;
    const safeWaves = firstBroken ? stages.slice(0, stages.indexOf(firstBroken)) : stages;
    const maxSafe = safeWaves.length ? Math.max(...safeWaves.map((w) => w.concurrency)) : 0;
    insights.maxSafeConcurrency = maxSafe;
    insights.breakingPointConcurrency = firstBroken ? firstBroken.concurrency : null;
    if (totalRequests === 0 || !safeWaves.length || maxSafe < baseConc) overall = 'FAIL';
    else if (firstBroken || stages.some((w) => w.errorRatePct > 1 || w.p95Ms >= slaWarnMs)) overall = 'WARN';
    else overall = 'PASS';
  } else if (mode === 'spike' && stages.length >= 3) {
    const warmup = stages.find((w) => w.phase === 'warmup') || stages[0];
    const peak = stages.find((w) => w.phase === 'spike') || stages[1];
    const recovery = stages.find((w) => w.phase === 'recovery') || stages[stages.length - 1];
    const recP95Limit = Math.max(slaFailMs, Math.max(200, warmup.p95Ms) * 1.6);
    const recoveryOk = recovery.totalRequests > 0 && recovery.errorRatePct < 5 && recovery.p95Ms <= recP95Limit;
    insights.spikePeakConcurrency = peak.concurrency;
    insights.recoveryOk = recoveryOk;
    if (totalRequests === 0 || !recoveryOk || warmup.errorRatePct >= 5) overall = 'FAIL';
    else if (peak.errorRatePct >= 5 || peak.p95Ms >= slaFailMs || recovery.errorRatePct > 1) overall = 'WARN';
    else overall = 'PASS';
  } else if (mode === 'soak' && stages.length >= 2) {
    const first = stages[0];
    const last = stages[stages.length - 1];
    const baseP95 = Math.max(10, first.p95Ms);
    const latencyDriftPct = +(((last.p95Ms - first.p95Ms) / baseP95) * 100).toFixed(1);
    const leakSuspected = latencyDriftPct >= 50 && last.p95Ms >= 500;
    insights.latencyDriftPct = latencyDriftPct;
    insights.leakSuspected = leakSuspected;
    if (totalRequests === 0 || errorRatePct >= 5 || worstP95 >= slaFailMs || (leakSuspected && latencyDriftPct >= 100 && last.p95Ms >= slaWarnMs)) overall = 'FAIL';
    else if (leakSuspected || errorRatePct > 1 || worstP95 >= slaWarnMs) overall = 'WARN';
    else overall = 'PASS';
  }

  return {
    overall,
    insights,
    summary: { totalRequests, okCount: totalOk, errorCount: totalErrors, errorRatePct, avgRps, peakRps, worstP95Ms: worstP95, worstP99Ms: worstP99 },
  };
}

/**
 * Multi-Mode Staging Performance / Capacity Automation Runner (`baseline`, `load`, `stress`, `spike`, `soak`).
 * Strictly allowlisted to PACX staging (.sg.net) or localhost targets.
 */
export async function runPerfLoadStressSuite({
  mode = 'load',
  site = 'SG',
  targetKind = 'api-public',
  targetUrl = '',
  concurrency = 10,
  durationSec = 15,
  slaP95Ms = 0,
  runDir,
  fetchImpl = fetch,
}: Record<string, any> = {}) {
  const { targetKind: resolvedTarget, urls } = resolvePerfTargets({ site, targetKind, targetUrl });
  const { perfMode, baseConc, durSec, waves } = buildPerfWaves({ mode, concurrency, durationSec });
  const slaDefaults = DEFAULT_SLA_BY_TARGET[resolvedTarget] || DEFAULT_SLA_BY_TARGET.custom;
  const customSla = Number(slaP95Ms) > 0 ? Math.max(200, Math.round(Number(slaP95Ms))) : 0;
  const slaFailMs = customSla || slaDefaults.failP95Ms;
  const slaWarnMs = customSla ? Math.round(customSla * 0.65) : slaDefaults.warnP95Ms;

  const primaryUrl = urls.length === 1 ? urls[0] : `${urls[0]} (+${urls.length - 1} endpoints)`;
  const startedAt = new Date().toISOString();
  if (runDir) {
    setSuiteRunningState(runDir, 'perf', { running: true, pid: process.pid, startedAt, mode: perfMode, targetKind: resolvedTarget, url: primaryUrl });
  }

  let out: Record<string, any> = { kind: 'perf', mode: perfMode, targetKind: resolvedTarget, site: String(site || 'SG').toUpperCase(), url: primaryUrl, urls, startedAt, stages: [], overall: 'PASS' };
  try {
    const stages: any[] = [];
    for (let i = 0; i < waves.length; i++) {
      const w = waves[i];
      if (runDir) {
        setSuiteRunningState(runDir, 'perf', { running: true, pid: process.pid, mode: perfMode, phase: `${i + 1}/${waves.length}: ${w.label}` });
      }
      const wave = await runSingleLoadWave(urls, {
        label: w.label,
        phase: (w as any).phase || '',
        concurrency: w.concurrency,
        durationMs: w.durationMs,
        fetchImpl,
      });
      stages.push(wave);
    }

    const epMap = new Map<string, any>();
    for (const st of stages) {
      for (const e of st.endpoints || []) {
        const cur = epMap.get(e.url) || { url: e.url, totalRequests: 0, okCount: 0, errorCount: 0, worstP95Ms: 0 };
        cur.totalRequests += e.totalRequests;
        cur.okCount += e.okCount;
        cur.errorCount += e.errorCount;
        cur.worstP95Ms = Math.max(cur.worstP95Ms, e.p95Ms);
        epMap.set(e.url, cur);
      }
    }
    const byEndpoint = [...epMap.values()].map((e) => ({
      ...e,
      errorRatePct: e.totalRequests ? +((e.errorCount / e.totalRequests) * 100).toFixed(2) : 0,
    }));

    const { overall, insights, summary } = evaluatePerfOutcome({ mode: perfMode, baseConc, stages, slaWarnMs, slaFailMs });
    out = {
      kind: 'perf',
      mode: perfMode,
      targetKind: resolvedTarget,
      site: String(site || 'SG').toUpperCase(),
      url: primaryUrl,
      urls,
      concurrency: baseConc,
      durationSec: durSec,
      startedAt,
      endedAt: new Date().toISOString(),
      stages,
      byEndpoint,
      insights,
      summary,
      overall,
    };
    if (runDir) {
      writeJsonAtomic(path.join(autoDir(runDir), 'perf-latest.json'), out);
      queueFirestoreSync('qa_automation', 'perf-latest', out, { runDir });
    }
    return out;
  } finally {
    if (runDir) setSuiteRunningState(runDir, 'perf', { running: false, pid: null, phase: '', lastStatus: out.overall, endedAt: out.endedAt || new Date().toISOString() });
  }
}

const SEC_HEADERS_CHECK = [
  { header: 'strict-transport-security', label: 'HSTS', severity: 'High', httpsOnly: true },
  { header: 'x-content-type-options', label: 'X-Content-Type-Options', severity: 'Medium' },
  { header: 'x-frame-options', label: 'X-Frame-Options (or CSP frame-ancestors)', severity: 'Medium' },
  { header: 'content-security-policy', label: 'Content-Security-Policy', severity: 'Medium' },
  { header: 'referrer-policy', label: 'Referrer-Policy', severity: 'Low' },
];

/**
 * 0-token Security Automation Baseline:
 * - Audits Staging Storefront & Portal HTTP security headers, CORS, info disclosure (`x-powered-by`), and Set-Cookie flags
 * - Verifies Cloudflare `security-audit-skill` presence & prepares isolated output directory for deep AI Cloudflare audit.
 */
export async function runSecurityStaticAndHeadersSuite({ pacxRoot, runDir, site = 'SG', targetUrls = [], fetchImpl = fetch }: Record<string, any> = {}) {
  const startedAt = new Date().toISOString();
  const siteUp = String(site || 'SG').toUpperCase();
  if (runDir) setSuiteRunningState(runDir, 'security', { running: true, pid: process.pid, startedAt, site: siteUp });

  const candidates = targetUrls.length
    ? targetUrls
    : [defaultStagingUrlForSite(siteUp, 'storefront'), defaultStagingUrlForSite(siteUp, 'portal')];
  const checkedUrls: any[] = [];
  const findings: any[] = [];

  try {
    for (const rawUrl of candidates) {
      let safeUrl;
      try { safeUrl = assertSafeStagingUrl(rawUrl); } catch (e) { findings.push({ severity: 'INFO', area: 'URL Guard', target: rawUrl, title: e.message }); continue; }
      const isHttps = safeUrl.startsWith('https://');
      try {
        const res = await fetchImpl(safeUrl, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(8000) });
        const getH = (n: string) => (typeof res.headers?.get === 'function' ? res.headers.get(n) : res.headers?.[n]) || '';
        const csp = getH('content-security-policy');
        const missing: string[] = [];
        for (const h of SEC_HEADERS_CHECK) {
          if (h.httpsOnly && !isHttps) continue;
          const v = getH(h.header);
          const satisfiedByCsp = h.header === 'x-frame-options' && /frame-ancestors/i.test(csp);
          if (!v && !satisfiedByCsp) missing.push(h.header);
        }
        const xPoweredBy = getH('x-powered-by');
        const serverHdr = getH('server');
        const corsOrigin = getH('access-control-allow-origin');
        const corsCreds = getH('access-control-allow-credentials');
        if (corsOrigin === '*' && /^true$/i.test(corsCreds)) {
          findings.push({ severity: 'High', area: 'CORS', target: safeUrl, title: 'CORS allows wildcard origin (*) with credentials=true' });
        }
        if (xPoweredBy) {
          findings.push({ severity: 'Low', area: 'Info Disclosure', target: safeUrl, title: `Exposes X-Powered-By: ${xPoweredBy}` });
        }
        if (!isHttps) {
          findings.push({ severity: 'Medium', area: 'Transport', target: safeUrl, title: 'Staging Portal/Site URL uses plain HTTP without TLS' });
        }
        if (missing.length) {
          findings.push({ severity: missing.includes('strict-transport-security') ? 'Medium' : 'Low', area: 'Security Headers', target: safeUrl, title: `Missing headers: ${missing.join(', ')}` });
        }
        const rawCookies = typeof res.headers?.getSetCookie === 'function' ? res.headers.getSetCookie() : (getH('set-cookie') ? [getH('set-cookie')] : []);
        for (const ck of rawCookies) {
          if (/session|token|auth|jwt|sid/i.test(ck) && (!/httponly/i.test(ck) || (isHttps && !/secure/i.test(ck)))) {
            findings.push({ severity: 'High', area: 'Cookie Security', target: safeUrl, title: `Auth cookie missing HttpOnly/Secure flags` });
          }
        }
        checkedUrls.push({ url: safeUrl, status: res.status, missingHeaders: missing, server: serverHdr, xPoweredBy });
      } catch (e) {
        checkedUrls.push({ url: safeUrl, status: 0, error: String(e?.message || e).slice(0, 120) });
      }
    }

    const skillDir = pacxRoot ? path.join(pacxRoot, '.claude', 'skills', 'security-audit') : '';
    const cfSkillReady = Boolean(skillDir && fs.existsSync(path.join(skillDir, 'SKILL.md')) && fs.existsSync(path.join(skillDir, 'validate-findings.cjs')));

    const highCount = findings.filter((f) => /high|critical/i.test(f.severity)).length;
    const medCount = findings.filter((f) => /medium/i.test(f.severity)).length;
    const lowCount = findings.filter((f) => /low/i.test(f.severity)).length;
    const overall = highCount > 0 ? 'FAIL' : medCount > 0 ? 'WARN' : 'PASS';

    const out = {
      kind: 'security',
      mode: 'headers+baseline',
      site: siteUp,
      startedAt,
      endedAt: new Date().toISOString(),
      cloudflareSkillReady: cfSkillReady,
      cloudflareSkillPath: cfSkillReady ? skillDir : null,
      checkedUrls,
      findings,
      summary: { total: findings.length, high: highCount, medium: medCount, low: lowCount },
      overall,
    };
    if (runDir) {
      writeJsonAtomic(path.join(autoDir(runDir), 'security-latest.json'), out);
      queueFirestoreSync('qa_automation', 'security-latest', out, { runDir });
    }
    return out;
  } finally {
    if (runDir) setSuiteRunningState(runDir, 'security', { running: false, pid: null, lastStatus: 'DONE', endedAt: new Date().toISOString() });
  }
}

/** Validates Cloudflare `security-audit-skill` JSON outputs (`coverage-ledger.json` and `findings.json`) with 0 AI tokens. */
export async function validateCloudflareSecurityOutputs({ pacxRoot, secOutDir }: Record<string, any> = {}) {
  const skillDir = path.join(pacxRoot, '.claude', 'skills', 'security-audit');
  const ledgerScript = path.join(skillDir, 'validate-coverage-ledger.cjs');
  const findingsScript = path.join(skillDir, 'validate-findings.cjs');
  const ledgerFile = path.join(secOutDir, 'coverage-ledger.json');
  const findingsFile = path.join(secOutDir, 'findings.json');
  const res: { ok: boolean; ledger: any; findings: any; errors: string[] } = { ok: false, ledger: null, findings: null, errors: [] };

  if (fs.existsSync(ledgerScript) && fs.existsSync(ledgerFile)) {
    const r = await runProcess(process.execPath, [ledgerScript, ledgerFile], { cwd: pacxRoot, timeoutMs: 20000 });
    res.ledger = { status: r.status, output: (r.stdout + r.stderr).trim().slice(0, 300) };
    if (r.status !== 0) res.errors.push(`coverage-ledger validation failed: ${res.ledger.output}`);
  } else {
    res.errors.push(`Missing coverage-ledger.json or validator in ${secOutDir}`);
  }

  if (fs.existsSync(findingsScript) && fs.existsSync(findingsFile)) {
    const r = await runProcess(process.execPath, [findingsScript, findingsFile], { cwd: pacxRoot, timeoutMs: 20000 });
    res.findings = { status: r.status, output: (r.stdout + r.stderr).trim().slice(0, 300) };
    if (r.status !== 0) res.errors.push(`findings validation failed: ${res.findings.output}`);
  } else {
    res.errors.push(`Missing findings.json or validator in ${secOutDir}`);
  }

  res.ok = res.errors.length === 0;
  return res;
}

const ROLLUP_STALE_MS = 3 * 24 * 3600 * 1000;

/**
 * One-glance health roll-up of the four automation suites for the dashboard report card.
 * Pure function: verdict per suite (PASS/WARN/FAIL/BLOCKED/NONE), headline, actionable problems, staleness.
 */
export function buildAutomationRollup(sum: Record<string, any> = {}, now = Date.now()) {
  const rows: any[] = [];
  const age = (iso: any) => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? now - t : null; };
  const add = (key: string, label: string, verdict: string, headline: string, problems: string[], endedAt: any) => {
    const a = age(endedAt);
    rows.push({ key, label, verdict, headline, problems: problems.slice(0, 6), endedAt: endedAt || null, stale: a != null && a > ROLLUP_STALE_MS });
  };
  const tk = sum.tasks;
  if (tk && tk.tasks) {
    const probs = (tk.failingTasks || []).map((t) => `#${t.id}: ${t.failed} fail, ${t.blocked} blocked (${t.tcs.join(', ')})`);
    const v = !tk.ran ? 'NONE' : tk.failed ? 'FAIL' : tk.blocked ? 'BLOCKED' : 'PASS';
    add('tasks', 'Script theo task', v, tk.ran ? `${tk.passed}/${tk.total} pass, ${tk.failed} fail, ${tk.blocked} blocked, ${tk.skipped} skip (${tk.ran}/${tk.tasks} task đã chạy)` : `${tk.tasks} task có script, chưa chạy`, probs, tk.lastAt || null);
  }
  const u = sum.unit;
  if (u) {
    const probs: string[] = [];
    for (const [k, label] of [['backend', 'Backend Jest'], ['portal', 'Portal Jest'], ['storefront', 'Storefront Jest']] as const) {
      const sub = u[k];
      if (!sub) continue;
      if (sub.status === 'FAIL') {
        probs.push(sub.timedOut ? `${label} quá thời gian` : `${label}: ${sub.failed} test lỗi`);
        for (const f of (sub.failures || []).slice(0, 3)) probs.push(`${k}/${f.file}: ${(f.tests || []).join(', ') || f.message}`);
      }
      if (sub.dbSkippedReason) probs.push(sub.dbSkippedReason);
    }
    const v = u.overall === 'PASS' ? (u.backend?.dbSkippedReason ? 'WARN' : 'PASS') : u.overall === 'FAIL' ? 'FAIL' : 'NONE';
    add('unit', 'Unit Test', v, `${u.summary?.passed || 0} pass, ${u.summary?.failed || 0} fail, ${u.summary?.skipped || 0} skip`, probs, u.endedAt);
  } else add('unit', 'Unit Test', 'NONE', 'Chưa chạy', [], null);
  const a = sum.api;
  if (a) {
    const probs = (a.sites || []).filter((s) => s.status !== 'PASS').map((s) => `${s.site}: ${s.status} - ${s.reason || (s.failedChecks || []).join(', ')}`);
    const v = a.overall === 'PASS' ? 'PASS' : a.summary?.fail ? 'FAIL' : a.summary?.blocked ? 'BLOCKED' : 'NONE';
    add('api', 'API Test', v, `${a.summary?.checksPassed || 0}/${a.summary?.checksTotal || 0} check`, probs, a.endedAt);
  } else add('api', 'API Test', 'NONE', 'Chưa chạy', [], null);
  const p = sum.perf;
  if (p) {
    const v = p.overall === 'PASS' ? 'PASS' : p.overall === 'WARN' ? 'WARN' : p.overall ? 'FAIL' : 'NONE';
    add('perf', 'Chịu tải', v, p.summary ? `p95 ${p.summary.worstP95Ms}ms, lỗi ${p.summary.errorRatePct}%` : String(p.overall || '-'), v === 'PASS' ? [] : [`Overall ${p.overall}`], p.endedAt);
  } else add('perf', 'Chịu tải', 'NONE', 'Chưa chạy', [], null);
  const s = sum.security;
  if (s) {
    const probs = (s.findings || []).filter((f) => f.severity !== 'Low').map((f) => `[${f.severity}] ${f.title}`);
    const v = s.summary?.high ? 'FAIL' : s.overall === 'PASS' ? 'PASS' : s.overall === 'WARN' ? 'WARN' : s.overall ? 'FAIL' : 'NONE';
    add('security', 'Security', v, `${s.summary?.total || 0} phát hiện (H:${s.summary?.high || 0} M:${s.summary?.medium || 0} L:${s.summary?.low || 0})`, probs, s.endedAt);
  } else add('security', 'Security', 'NONE', 'Chưa chạy', [], null);
  const rank: Record<string, number> = { FAIL: 4, BLOCKED: 3, WARN: 2, PASS: 1, NONE: 0 };
  const worst = rows.reduce((m, r) => (rank[r.verdict] > rank[m] ? r.verdict : m), 'NONE');
  return {
    overall: worst,
    counts: { pass: rows.filter((r) => r.verdict === 'PASS').length, warn: rows.filter((r) => r.verdict === 'WARN').length, fail: rows.filter((r) => r.verdict === 'FAIL').length, blocked: rows.filter((r) => r.verdict === 'BLOCKED').length, none: rows.filter((r) => r.verdict === 'NONE').length, stale: rows.filter((r) => r.stale).length },
    rows,
  };
}

/** Reads compact summary of all 4 automation test suites + schedule + MONGODB_TEST_URL state for `/api/state`. */
export function readAutomationSuitesSummary(runDir: string, pidAliveFn: any = null, { pacxRoot = null, cfg = null, tunnelProbe = null }: Record<string, any> = {}) {
  const dir = autoDir(runDir);
  const status = readJsonSafe(path.join(dir, 'suites-status.json'), {});
  for (const k of Object.keys(status)) {
    if (status[k]?.running && status[k]?.pid && typeof pidAliveFn === 'function' && !pidAliveFn(status[k].pid)) {
      status[k].running = false;
    }
  }
  const schedule = cfg ? loadAutomationSchedule(cfg, runDir) : readJsonSafe(path.join(runDir, 'state', 'automation-schedule.json'), null);
  const scheduleState = readJsonSafe(path.join(dir, 'schedule-state.json'), null);
  const mongoTest = pacxRoot ? inspectBackendMongoTestConfig(pacxRoot, { runDir, tunnelProbe }) : null;
  const latest = {
    unit: readJsonSafe(path.join(dir, 'unit-latest.json'), null),
    api: readJsonSafe(path.join(dir, 'api-latest.json'), null),
    perf: readJsonSafe(path.join(dir, 'perf-latest.json'), null),
    security: readJsonSafe(path.join(dir, 'security-latest.json'), null),
  };
  return {
    status,
    ...latest,
    securityAi: readJsonSafe(path.join(dir, 'security-ai-latest.json'), null),
    schedule,
    scheduleState,
    mongoTest,
    rollup: buildAutomationRollup(latest),
  };
}

/** Classifies a non-PASS Smoke/Regression matrix cell reason into an actionable root-cause bucket. */
export function classifySmokeCellReason(cell: Record<string, any> = {}) {
  const reason = String(cell.reason || '');
  const status = String(cell.status || '').toUpperCase();
  if (/Corporate is switched off/i.test(reason) || status === 'SKIPPED') {
    return { code: 'corporate_off', label: 'Tính năng Corporate đang tắt có chủ đích (MY/TH/PH)' };
  }
  if (/isolation needs 2|no orders or invoices/i.test(reason)) {
    return { code: 'org_data', label: 'Thiếu dữ liệu tài khoản test Multi-Org (cần Organization thứ 2 + đơn hàng)' };
  }
  if (/no enabled "Add to cart"|no domain results/i.test(reason)) {
    return { code: 'domain_registrar', label: 'Tìm kiếm tên miền / nút Add to cart không trả kết quả trên cả 4 Staging' };
  }
  if (/EHOSTUNREACH|ECONNREFUSED|EAI_AGAIN|sign-up error:\s*connect/i.test(reason)) {
    return { code: 'staging_infra', label: 'Hạ tầng Staging lỗi kết nối WHMCS / dịch vụ ngoài khi đăng ký' };
  }
  if (/GET \/customer\/orders -> 404|GET \/customer\/invoices -> 404|Customer not found/i.test(reason)) {
    return { code: 'missing_customer', label: 'Tài khoản test Individual SG chưa gắn bản ghi Customer trong DB Staging' };
  }
  if (/phone dial stuck/i.test(reason)) {
    return { code: 'tel_selector', label: 'Assertion SĐT của bot không khớp component TelInput tách mã vùng (+60/+66/+63)' };
  }
  if (/catalogue page shows no price/i.test(reason)) {
    return { code: 'catalog_selector', label: 'Flow Catalog mới viết (unverified) chưa khớp cách hiển thị giá trên Staging' };
  }
  if (/HTTP 503/i.test(reason)) {
    return { code: 'deploy_503', label: 'Staging phản hồi HTTP 503 tạm thời trong lúc deploy' };
  }
  return { code: 'other', label: 'Lỗi khác cần kiểm tra trực tiếp' };
}

/**
 * Compiles grouped root-cause breakdown for current Smoke/Regression Matrix (`latest-matrix.json` / `latest-smoke.json`)
 * and compares against Hugo's confirmed baseline (`state/smoke-baseline.json`) so known env gaps stay separated from new regressions.
 */
export function buildSmokeBaselineReport(authRoot = 'S:\\work-space\\pacx-auth-bot', runDir?: string) {
  const matrix = readJsonSafe(path.join(authRoot, 'reports', 'latest-matrix.json'), null);
  const smoke = readJsonSafe(path.join(authRoot, 'reports', 'latest-smoke.json'), null);
  const baselineFile = runDir ? path.join(runDir, 'state', 'smoke-baseline.json') : '';
  const saved = baselineFile ? readJsonSafe(baselineFile, null) : null;

  const doc = matrix || smoke;
  if (!doc || !Array.isArray(doc.results)) {
    return { hasData: false, confirmedAt: saved?.confirmedAt || null, note: saved?.note || '', groups: [], newRegressions: [], resolvedCount: 0, withinBaseline: false };
  }

  const savedByKey = new Map<string, any>((saved?.items || []).map((x: any) => [`${x.site}:${x.flow}`, x]));
  const currentNonPassKeys = new Set<string>();
  const groupMap = new Map<string, any>();
  const newRegressions: any[] = [];
  let confirmedCount = 0;

  for (const r of doc.results) {
    const status = String(r.status || '').toUpperCase();
    if (status === 'PASS') continue;
    const key = `${r.site}:${r.flow}`;
    currentNonPassKeys.add(key);
    const cat = classifySmokeCellReason(r);
    const prev = savedByKey.get(key);
    const isBaselined = Boolean(prev && prev.category === cat.code);
    if (isBaselined) confirmedCount++;
    else if (saved && status !== 'SKIPPED') {
      newRegressions.push({
        site: r.site,
        flow: r.flow,
        status,
        verified: r.verified !== false,
        category: cat.code,
        categoryLabel: cat.label,
        reason: String(r.reason || '').slice(0, 180),
      });
    }

    if (!groupMap.has(cat.code)) {
      groupMap.set(cat.code, {
        code: cat.code,
        label: cat.label,
        count: 0,
        baselinedCount: 0,
        verifiedFailCount: 0,
        cells: [],
        sampleReason: String(r.reason || '').slice(0, 160),
      });
    }
    const grp = groupMap.get(cat.code);
    grp.count++;
    if (isBaselined) grp.baselinedCount++;
    if (status === 'FAIL' && r.verified !== false) grp.verifiedFailCount++;
    grp.cells.push({ site: r.site, flow: r.flow, status, verified: r.verified !== false, baselined: isBaselined });
  }

  const resolvedCount = saved
    ? (saved.items || []).filter((it) => !currentNonPassKeys.has(`${it.site}:${it.flow}`) && doc.results.some((r) => `${r.site}:${r.flow}` === `${it.site}:${it.flow}` && String(r.status).toUpperCase() === 'PASS')).length
    : 0;

  const groups = [...groupMap.values()].sort((a, b) => b.verifiedFailCount - a.verifiedFailCount || b.count - a.count);
  return {
    hasData: true,
    sourceKind: matrix ? 'matrix' : 'smoke',
    generatedAt: doc.endedAt || doc.generatedAt || null,
    confirmedAt: saved?.confirmedAt || null,
    note: saved?.note || '',
    totalNonPass: currentNonPassKeys.size,
    confirmedCount,
    newRegressions,
    resolvedCount,
    withinBaseline: Boolean(saved && newRegressions.length === 0),
    groups,
  };
}

export function saveSmokeBaseline(authRoot, runDir, note = '') {
  const matrix = readJsonSafe(path.join(authRoot, 'reports', 'latest-matrix.json'), null);
  const smoke = readJsonSafe(path.join(authRoot, 'reports', 'latest-smoke.json'), null);
  const doc = matrix || smoke;
  if (!doc || !Array.isArray(doc.results)) throw new Error('Chưa có kết quả Matrix hoặc Smoke để lưu Baseline');

  const items = doc.results
    .filter((r) => String(r.status || '').toUpperCase() !== 'PASS')
    .map((r) => {
      const cat = classifySmokeCellReason(r);
      return {
        site: r.site,
        flow: r.flow,
        status: String(r.status || '').toUpperCase(),
        category: cat.code,
        reason: String(r.reason || '').slice(0, 200),
      };
    });
  const out = {
    confirmedAt: new Date().toISOString(),
    sourceKind: matrix ? 'matrix' : 'smoke',
    sourceEndedAt: doc.endedAt || doc.generatedAt || null,
    note: String(note || '').trim().slice(0, 240),
    items,
  };
  writeJsonAtomic(path.join(runDir, 'state', 'smoke-baseline.json'), out);
  return buildSmokeBaselineReport(authRoot, runDir);
}

export function clearSmokeBaseline(runDir) {
  try { fs.unlinkSync(path.join(runDir, 'state', 'smoke-baseline.json')); } catch {}
}

const MONGO_URL_RE = /^(mongodb(?:\+srv)?):\/\/[^/?#]*(?:\/([^?#]*))?/i;
const TEST_DB_SUFFIX_RE = /[-_]test$/i;

export function tcpPortReachable(port, host = '127.0.0.1', timeoutMs = 450) {
  return new Promise((resolve) => {
    const s = net.connect(Number(port), host);
    let done = false;
    const finish = (v) => { if (!done) { done = true; try { s.destroy(); } catch {} resolve(v); } };
    s.setTimeout(timeoutMs);
    s.on('connect', () => finish(true));
    s.on('timeout', () => finish(false));
    s.on('error', () => finish(false));
  });
}

export interface MongoTunnelProfile {
  id: string;
  label: string;
  localHost: string;
  localPort: number;
  remoteHost: string;
  remotePort: number;
  mongoPort: number;
  useProxyJump: boolean;
  sshHost: string;
  sshPort: number;
  sshUser: string;
  targetUser: string;
  identityFile: string;
}

const DEFAULT_INTEGRATIONS_FILE = path.join(os.homedir(), '.gemini', 'config', 'mcp', 'integrations.json');

function normalizeTunnelProfile(raw: any, fallbackId = 'sg'): MongoTunnelProfile | null {
  if (!raw) return null;
  const s = raw.ssh || raw;
  const id = String(raw.id || s.id || fallbackId).trim().toLowerCase();
  const identityFile = String(s.identityFile || s.keyFile || '').trim();
  const sshHost = String(s.sshHost || s.jumpHost || '').trim();
  const sshUser = String(s.sshUser || s.jumpUser || '').trim();
  if (!id || !sshHost || !sshUser || !identityFile) return null;
  const useProxyJump = Boolean(s.useProxyJump);
  return {
    id,
    label: String(raw.label || raw.favorite || id.toUpperCase()),
    localHost: String(s.localHost || '127.0.0.1'),
    localPort: Number(s.localPort || 27018),
    remoteHost: String(s.remoteHost || s.targetHost || '10.2.12.2'),
    remotePort: Number(s.remotePort || s.targetPort || (useProxyJump ? 2222 : 27017)),
    mongoPort: Number(s.mongoPort || 27017),
    useProxyJump,
    sshHost,
    sshPort: Number(s.sshPort || s.jumpPort || 22),
    sshUser,
    targetUser: String(s.targetUser || ''),
    identityFile: identityFile.replace(/\\/g, '/'),
  };
}

/** Reads all non-secret MongoDB SSH tunnel profiles (`state/mongo-tunnel.json`, `state/mongo-tunnels.json`, and `ssh` blocks from `integrations.json`). */
export function readMongoTunnelProfiles(
  runDir?: string | null,
  { integrationsFile = DEFAULT_INTEGRATIONS_FILE }: { integrationsFile?: string | null } = {},
): MongoTunnelProfile[] {
  if (!runDir && !integrationsFile) return [];
  const byId = new Map<string, MongoTunnelProfile>();
  const usedPorts = new Set<number>();
  const add = (p: MongoTunnelProfile | null) => {
    if (!p || byId.has(p.id) || usedPorts.has(p.localPort)) return;
    byId.set(p.id, p);
    usedPorts.add(p.localPort);
  };

  if (runDir) {
    add(normalizeTunnelProfile(readJsonSafe(path.join(runDir, 'state', 'mongo-tunnel.json'), null), 'sg'));
    const extraRaw = readJsonSafe(path.join(runDir, 'state', 'mongo-tunnels.json'), null);
    const extraList = Array.isArray(extraRaw) ? extraRaw : (Array.isArray(extraRaw?.tunnels) ? extraRaw.tunnels : []);
    for (const item of extraList) add(normalizeTunnelProfile(item, item?.id || 'custom'));
  }

  if (integrationsFile && fs.existsSync(integrationsFile)) {
    const integ = readJsonSafe(integrationsFile, null);
    const dbs = Array.isArray(integ?.databases) ? integ.databases : [];
    for (const db of dbs) {
      if (!db?.ssh?.enabled) continue;
      // Only read non-secret id / favorite / ssh fields; never copy DB usernames or passwords.
      add(normalizeTunnelProfile({ id: db.id, favorite: db.favorite, ssh: db.ssh }, String(db.id || 'sg')));
    }
  }
  return Array.from(byId.values());
}

export function readMongoTunnelConfig(runDir?: string | null, site = 'sg') {
  if (!runDir) return null;
  const profiles = readMongoTunnelProfiles(runDir);
  const want = String(site || 'sg').toLowerCase();
  return profiles.find((p) => p.id === want) || profiles[0] || null;
}

function readRawMongoTestUrl(pacxRoot: string): string {
  if (!pacxRoot) return '';
  let rawUrl = String(process.env.MONGODB_TEST_URL || '').trim();
  const envFile = path.join(pacxRoot, 'project', 'source', 'pi-ecom-system', 'backend', '.env');
  if (!rawUrl && fs.existsSync(envFile)) {
    try {
      const txt = fs.readFileSync(envFile, 'utf8');
      const m = /^\s*MONGODB_TEST_URL\s*=\s*(.+)$/m.exec(txt);
      if (m) rawUrl = m[1].trim().replace(/^(['"])(.*)\1$/, '$2').trim();
    } catch { /* unreadable env */ }
  }
  return rawUrl;
}

function extractMongoUrlPort(rawUrl: string): number | null {
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl.replace(/^mongodb\+srv:/i, 'mongodb:'));
    if (u.port) return Number(u.port);
  } catch { /* multi-host URI fallback below */ }
  const m = /^mongodb(?:\+srv)?:\/\/(?:[^@/?#]*@)?[^:/?#]+:(\d+)/i.exec(rawUrl);
  return m ? Number(m[1]) : null;
}

function buildSshTunnelArgs(cfg: MongoTunnelProfile): string[] {
  const keyFile = cfg.identityFile.replace(/\\/g, '/');
  const keyArg = /\s/.test(keyFile) ? `"${keyFile}"` : keyFile;
  const base = [
    '-i', keyFile,
    '-o', 'BatchMode=yes',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ConnectTimeout=7',
    '-o', 'ServerAliveInterval=30',
    '-o', 'ServerAliveCountMax=3',
    '-N',
  ];
  if (cfg.useProxyJump) {
    const proxyCmd = `ssh -i ${keyArg} -o BatchMode=yes -o StrictHostKeyChecking=accept-new -W %h:%p -p ${cfg.sshPort} ${cfg.sshUser}@${cfg.sshHost}`;
    const targetDest = cfg.targetUser ? `${cfg.targetUser}@${cfg.remoteHost}` : cfg.remoteHost;
    return [
      ...base,
      '-o', `ProxyCommand=${proxyCmd}`,
      '-L', `${cfg.localHost}:${cfg.localPort}:127.0.0.1:${cfg.mongoPort || 27017}`,
      '-p', String(cfg.remotePort || 2222),
      targetDest,
    ];
  }
  return [
    ...base,
    '-L', `${cfg.localHost}:${cfg.localPort}:${cfg.remoteHost}:${cfg.remotePort}`,
    '-p', String(cfg.sshPort),
    `${cfg.sshUser}@${cfg.sshHost}`,
  ];
}

async function openSshTunnelProfile(cfg: MongoTunnelProfile) {
  if (await tcpPortReachable(cfg.localPort, cfg.localHost)) {
    return { id: cfg.id, label: cfg.label, configured: true, active: true, started: false, localHost: cfg.localHost, localPort: cfg.localPort };
  }
  if (!fs.existsSync(cfg.identityFile)) {
    throw new Error(`Không thấy SSH key file: ${cfg.identityFile}`);
  }
  const sshBin = process.platform === 'win32'
    ? path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe')
    : 'ssh';
  const args = buildSshTunnelArgs(cfg);
  const child = spawn(fs.existsSync(sshBin) ? sshBin : 'ssh', args, { detached: true, stdio: 'ignore', windowsHide: true });
  let exitedEarly = false;
  let exitCode: number | null = null;
  child.once('exit', (code) => { exitedEarly = true; exitCode = code; });
  child.unref();
  const deadline = Date.now() + 9000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 300));
    if (await tcpPortReachable(cfg.localPort, cfg.localHost, 400)) {
      return { id: cfg.id, label: cfg.label, configured: true, active: true, started: true, pid: child.pid, localHost: cfg.localHost, localPort: cfg.localPort };
    }
    if (exitedEarly) break;
  }
  throw new Error(`Không mở được SSH tunnel ${cfg.label} (${cfg.localHost}:${cfg.localPort})${exitCode != null ? ` [exit ${exitCode}]` : ''} — kiểm tra VPN.`);
}

/** Ensures the SSH local port-forward for `site` (default `'sg'`) is listening. */
export async function ensureMongoTestTunnel(
  runDir: string,
  { pacxRoot = null, site = 'sg', force = false, integrationsFile = DEFAULT_INTEGRATIONS_FILE }: Record<string, any> = {},
) {
  const profiles = readMongoTunnelProfiles(runDir, { integrationsFile });
  const want = String(site || 'sg').toLowerCase();
  const cfg = profiles.find((p) => p.id === want) || profiles[0] || null;
  if (!cfg) return { configured: false, active: false, started: false };
  if (!force && pacxRoot) {
    const rawUrl = readRawMongoTestUrl(pacxRoot);
    const targetPort = extractMongoUrlPort(rawUrl);
    if (!rawUrl || targetPort !== cfg.localPort) {
      return { id: cfg.id, label: cfg.label, configured: true, active: await tcpPortReachable(cfg.localPort, cfg.localHost), started: false, skipped: true, localPort: cfg.localPort };
    }
  }
  return openSshTunnelProfile(cfg);
}

/** Opens and verifies SSH tunnels for all (or requested) MongoDB sites concurrently so Compass/tests/MCP can share ports cleanly. */
export async function ensureAllMongoTunnels(
  runDir: string,
  { sites = null, integrationsFile = DEFAULT_INTEGRATIONS_FILE }: { sites?: string[] | null; integrationsFile?: string | null } = {},
) {
  const profiles = readMongoTunnelProfiles(runDir, { integrationsFile });
  const wantedSet = Array.isArray(sites) && sites.length
    ? new Set(sites.map((s) => String(s).trim().toLowerCase()).filter(Boolean))
    : null;
  const targets = wantedSet ? profiles.filter((p) => wantedSet.has(p.id)) : profiles;
  if (!targets.length) {
    return { ok: false, configured: false, startedCount: 0, activeCount: 0, tunnels: [] as any[] };
  }
  const tunnels = await Promise.all(targets.map(async (cfg) => {
    try {
      return await openSshTunnelProfile(cfg);
    } catch (e: any) {
      return {
        id: cfg.id,
        label: cfg.label,
        configured: true,
        active: false,
        started: false,
        localHost: cfg.localHost,
        localPort: cfg.localPort,
        error: String(e?.message || e),
      };
    }
  }));
  const activeCount = tunnels.filter((t) => t.active).length;
  const startedCount = tunnels.filter((t) => t.started).length;
  return {
    ok: activeCount === targets.length,
    configured: true,
    startedCount,
    activeCount,
    tunnels,
  };
}

function summarizeTunnelFields(profiles: MongoTunnelProfile[], tunnelProbe: any) {
  const probeList = Array.isArray(tunnelProbe?.tunnels) ? tunnelProbe.tunnels : [];
  const primary = profiles[0] || null;
  const primaryProbe = probeList.find((x: any) => primary && (x.id === primary.id || Number(x.localPort) === primary.localPort)) || tunnelProbe;
  const tunnels = profiles.map((p) => {
    const matched = probeList.find((x: any) => x.id === p.id || Number(x.localPort) === p.localPort);
    return {
      id: p.id,
      label: p.label,
      localHost: p.localHost,
      localPort: p.localPort,
      useProxyJump: p.useProxyJump,
      configured: true,
      active: matched ? Boolean(matched.active) : Boolean(primary && p.id === primary.id && primaryProbe?.active),
    };
  });
  const tunnel = primary ? {
    configured: true,
    active: Boolean(primaryProbe?.active),
    localPort: primary.localPort,
  } : (tunnelProbe ? { configured: Boolean(tunnelProbe.configured), active: Boolean(tunnelProbe.active), localPort: tunnelProbe.localPort } : null);
  return { tunnel, tunnels };
}

/**
 * Inspects backend `.env` (or `process.env.MONGODB_TEST_URL`) without ever returning raw DB credentials.
 * Mirrors the exact safety guard in `backend/src/modules/jest/test-database.ts`.
 */
export function inspectBackendMongoTestConfig(pacxRoot: string, { tunnelProbe = null, runDir = null }: Record<string, any> = {}) {
  if (!pacxRoot) return null;
  const profiles = runDir ? readMongoTunnelProfiles(runDir) : [];
  const { tunnel, tunnels } = summarizeTunnelFields(profiles, tunnelProbe);
  const rawUrl = readRawMongoTestUrl(pacxRoot);
  if (!rawUrl) {
    return {
      status: 'absent',
      database: '',
      maskedUrl: '',
      source: '',
      tunnel,
      tunnels,
      envFile: 'project/source/pi-ecom-system/backend/.env',
      reason: 'Chưa khai báo MONGODB_TEST_URL (25 suite DB trong backend Jest tự skip an toàn, không chạm DB Production).',
    };
  }
  const parsed = MONGO_URL_RE.exec(rawUrl);
  const redaction = (proto, dbName) => `${proto || 'mongodb'}://<hidden>${dbName ? `/${dbName}` : ''}`;
  if (!parsed) {
    return { status: 'refused', database: '', maskedUrl: '<hidden>', source: 'configured', tunnel, tunnels, reason: 'MONGODB_TEST_URL không phải chuỗi kết nối MongoDB hợp lệ.' };
  }
  const database = decodeURIComponent(parsed[2] ?? '').trim();
  const maskedUrl = redaction(parsed[1].toLowerCase(), database);
  if (!database) {
    return { status: 'refused', database: '', maskedUrl, source: 'configured', tunnel, tunnels, reason: 'MONGODB_TEST_URL chưa chỉ định tên database (phải kết thúc bằng -test hoặc _test).' };
  }
  if (!TEST_DB_SUFFIX_RE.test(database)) {
    return { status: 'refused', database, maskedUrl, source: 'configured', tunnel, tunnels, reason: `Tên database "${database}" phải kết thúc bằng "-test" hoặc "_test" để không xóa nhầm dữ liệu.` };
  }
  return { status: 'usable', database, maskedUrl, source: 'configured', tunnel, tunnels, reason: `Sẵn sàng chạy đủ DB unit tests trên database "${database}".` };
}

export const DEFAULT_AUTOMATION_SCHEDULE = {
  enabled: false,
  days: [1, 2, 3, 4, 5],
  startHour: 8,
  endHour: 18,
  utcOffsetHours: 7,
  intervalMinutes: 240,
  site: 'SG',
  suites: ['unit', 'api', 'security'],
};

/** Merges `config/bot.json` (`automationSchedule` / `watch` fallback) with `state/automation-schedule.json` UI overrides. */
export function loadAutomationSchedule(cfg: Record<string, any> = {}, runDir?: string | null) {
  const baseWatch = cfg?.watch || {};
  const baseSched = cfg?.automationSchedule || {};
  const override = runDir ? readJsonSafe(path.join(runDir, 'state', 'automation-schedule.json'), null) : null;
  const merged = {
    ...DEFAULT_AUTOMATION_SCHEDULE,
    days: Array.isArray(baseSched.days) ? baseSched.days : (Array.isArray(baseWatch.days) ? baseWatch.days : DEFAULT_AUTOMATION_SCHEDULE.days),
    startHour: Number.isFinite(baseSched.startHour) ? baseSched.startHour : (baseWatch.startHour ?? 8),
    endHour: Number.isFinite(baseSched.endHour) ? baseSched.endHour : (baseWatch.endHour ?? 18),
    utcOffsetHours: Number.isFinite(baseSched.utcOffsetHours) ? baseSched.utcOffsetHours : (baseWatch.utcOffsetHours ?? 7),
    ...baseSched,
    ...(override || {}),
  };
  const validDays = [...new Set((Array.isArray(merged.days) ? merged.days : []).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
  const validSuites = [...new Set((Array.isArray(merged.suites) ? merged.suites : []).map(String).filter((s) => ['unit', 'api', 'security', 'perf'].includes(s)))];
  return {
    enabled: Boolean(merged.enabled),
    days: validDays.length ? validDays : [1, 2, 3, 4, 5],
    startHour: Math.max(0, Math.min(23, Number(merged.startHour) || 0)),
    endHour: Math.max(1, Math.min(24, Number(merged.endHour) || 24)),
    utcOffsetHours: Number.isFinite(Number(merged.utcOffsetHours)) ? Number(merged.utcOffsetHours) : 7,
    intervalMinutes: Math.max(15, Math.min(1440, Math.round(Number(merged.intervalMinutes) || 240))),
    site: ['SG', 'MY', 'TH', 'PH', 'ALL'].includes(String(merged.site || '').toUpperCase()) ? String(merged.site).toUpperCase() : 'SG',
    suites: validSuites.length ? validSuites : ['unit', 'api', 'security'],
  };
}

export function saveAutomationSchedule(runDir: string, patch: Record<string, any> = {}, cfg: Record<string, any> = {}) {
  const next = loadAutomationSchedule({ ...cfg, automationSchedule: { ...loadAutomationSchedule(cfg, runDir), ...patch } }, null);
  const payload = { ...next, updatedAt: new Date().toISOString() };
  writeJsonAtomic(path.join(runDir, 'state', 'automation-schedule.json'), payload);
  queueFirestoreSync('qa_config', 'automation-schedule', payload, { runDir });
  return next;
}

/** Evaluates whether scheduled automation should trigger at `nowMs` according to configured days, working hours & interval. */
export function shouldRunScheduledAutomation(sched: any, stateDoc: any = null, nowMs = Date.now()) {
  if (!sched?.enabled) return { due: false, reason: 'disabled' };
  const shifted = new Date(nowMs + (Number(sched.utcOffsetHours) || 7) * 3600e3);
  const day = shifted.getUTCDay();
  const hour = shifted.getUTCHours();
  if (!(sched.days || []).includes(day)) return { due: false, reason: `outside configured days (day=${day})` };
  const start = Number(sched.startHour ?? 8);
  const end = Number(sched.endHour ?? 18);
  const inHours = start <= end ? (hour >= start && hour < end) : (hour >= start || hour < end);
  if (!inHours) return { due: false, reason: `outside configured hours (${hour}h not in ${start}-${end})` };
  const lastAt = stateDoc?.lastRunAt ? Date.parse(stateDoc.lastRunAt) : 0;
  const intervalMs = Math.max(15, Number(sched.intervalMinutes) || 240) * 60e3;
  if (lastAt && (nowMs - lastAt) < intervalMs) {
    return { due: false, reason: `cooldown (${Math.ceil((intervalMs - (nowMs - lastAt)) / 60e3)}m left)` };
  }
  return { due: true, reason: 'in-window-and-due', localIso: shifted.toISOString().slice(0, 16) };
}
