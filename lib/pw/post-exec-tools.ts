/**
 * Deterministic 0-token post-execution & API lane helpers:
 *  - `runZeroTokenReviewResults`: replaces AI `review-results` with tools/check-evidence.js + CSV/fails cross-checks.
 *  - `runZeroTokenStateMerge`: replaces AI `state` / `close-state` with locked task-index.md + activity-log.md + check-workspace.js.
 *  - `runZeroTokenApiLane`: runs pre-authored `api-specs.json` / `api-<No>.json` via pacx-auth-bot CLI without AI tokens.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { parseTestCaseRows } from './sheet.js';
import { mergeFailsFiles } from './drive.js';

const VALID_SEVERITIES = new Set(['critical', 'high', 'medium', 'low']);

function saigonParts(d = new Date()) {
  const t = new Date(d.getTime() + 7 * 3600e3);
  const iso = t.toISOString();
  return { date: iso.slice(0, 10), hm: `${iso.slice(0, 10)} ${iso.slice(11, 16)}` };
}

/** Finds case numbers in CSV whose Note mentions a given gap round. */
export function findGapCaseNosFromCsv(csvText = '', round = 1) {
  const { dataRows } = parseTestCaseRows(csvText);
  const rx = new RegExp(`retest\\s+round\\s+${Number(round)}\\s+gap\\s+case`, 'i');
  return dataRows
    .filter((r) => rx.test(`${String(r[11] || '')} ${String(r[10] || '')}`))
    .map((r) => Number(String(r[0] || '').trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
}

function readCsvSummary(csvPath: string) {
  const counts = { total: 0, pass: 0, fail: 0, pending: 0, blocked: 0 };
  if (!fs.existsSync(csvPath)) return { counts, dataRows: [] as string[][] };
  const { dataRows } = parseTestCaseRows(fs.readFileSync(csvPath, 'utf8'));
  counts.total = dataRows.length;
  for (const r of dataRows) {
    const res = String(r[6] || '').trim().toLowerCase();
    if (res === 'pass') counts.pass++;
    else if (res === 'fail') counts.fail++;
    else if (res === 'blocked') counts.blocked++;
    else counts.pending++;
  }
  return { counts, dataRows };
}

/** Finds all valid case numbers in CSV except those in `excluded`. */
export function findRemainingCaseNosFromCsv(csvText = '', excluded: Array<string | number> = []) {
  const { dataRows } = parseTestCaseRows(csvText);
  const skip = new Set((excluded || []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0));
  const out: number[] = [];
  for (const r of dataRows) {
    const n = Number(String(r[0] || '').trim());
    if (Number.isInteger(n) && n > 0 && !skip.has(n)) out.push(n);
  }
  return out;
}

/**
 * Deterministic `review-results` (0 AI tokens): verifies EV-01..EV-20 rules,
 * CSV <-> fails.json counts, TC-06 Severity rules, and runs `tools/check-evidence.js`.
 */
export function runZeroTokenReviewResults({ id, pacxRoot, taskDir, reportDir, statusFile, roundPrefix = '' }: { id: string | number; pacxRoot: string; taskDir: string; reportDir: string; statusFile: string; roundPrefix?: string }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const csvPath = path.join(pacxRoot, 'project', 'test-cases', `${cleanId}.csv`);
  const execPath = path.join(reportDir, 'execution.md');
  const preRunPath = path.join(reportDir, 'pre-run-check.md');
  const driveListPath = path.join(pacxRoot, 'outputs', 'evidence', cleanId, 'drive-listing.txt');
  const failsPath = path.join(taskDir, 'fails.json');
  const reviewOut = path.join(reportDir, 'review-results.md');

  const findings: string[] = [];
  const items: Array<{ code: string; verdict: string; detail: string }> = [];
  const addItem = (code: string, ok: boolean, detail: string) => {
    items.push({ code, verdict: ok ? 'PASS' : 'FAIL', detail });
    if (!ok) findings.push(`[${code}] ${detail}`);
  };

  const hasExecOrPreRun = fs.existsSync(execPath) || fs.existsSync(preRunPath);
  addItem('EV-01', hasExecOrPreRun, hasExecOrPreRun ? 'Pre-run / execution record present' : 'Missing execution.md and pre-run-check.md');

  const counts = { total: 0, pass: 0, fail: 0, blocked: 0, pending: 0 };
  const csvFailNos: number[] = [];
  const blockedNos: number[] = [];

  if (!fs.existsSync(csvPath)) {
    addItem('TC-06', false, `Missing project/test-cases/${cleanId}.csv`);
  } else {
    const { dataRows } = parseTestCaseRows(fs.readFileSync(csvPath, 'utf8'));
    counts.total = dataRows.length;
    const tc06Errors: string[] = [];
    const ev16Errors: string[] = [];
    for (const r of dataRows) {
      const no = String(r[0] || '').trim();
      const sev = String(r[5] || '').trim();
      const res = String(r[6] || '').trim().toLowerCase();
      const actual = String(r[7] || '').trim();
      const browser = String(r[8] || '').trim();

      if (res === 'pass') {
        counts.pass++;
        if (sev) tc06Errors.push(`#${no}: Pass row has non-blank Severity "${sev}"`);
        if (!browser) ev16Errors.push(`#${no}: Pass row missing Browser/Device`);
      } else if (res === 'fail') {
        counts.fail++;
        csvFailNos.push(Number(no));
        if (!VALID_SEVERITIES.has(sev.toLowerCase())) tc06Errors.push(`#${no}: Fail row has invalid Severity "${sev}"`);
        if (!actual) ev16Errors.push(`#${no}: Fail row missing Actual Result`);
        if (!browser) ev16Errors.push(`#${no}: Fail row missing Browser/Device`);
      } else if (res === 'blocked') {
        counts.blocked++;
        blockedNos.push(Number(no));
      } else {
        counts.pending++;
        if (!VALID_SEVERITIES.has(sev.toLowerCase())) tc06Errors.push(`#${no}: Pending row missing valid Severity "${sev}"`);
      }
    }
    addItem('TC-06', tc06Errors.length === 0, tc06Errors.length ? tc06Errors.slice(0, 5).join('; ') : `Severity rules OK across ${counts.total} rows`);
    addItem('EV-15/16', ev16Errors.length === 0, ev16Errors.length ? ev16Errors.slice(0, 5).join('; ') : 'Executed rows carry Actual Result and Browser/Device');
  }

  let failsDoc: { fails: any[] } = { fails: [] };
  if (fs.existsSync(failsPath)) {
    try { failsDoc = JSON.parse(fs.readFileSync(failsPath, 'utf8')); } catch { failsDoc = { fails: [] }; }
  }
  const failJsonNos = (failsDoc.fails || []).map((f: any) => Number(f.no)).filter(Boolean);
  const blockedInFails = failJsonNos.filter((n) => blockedNos.includes(n));
  const countsMatch = failJsonNos.length === csvFailNos.length && blockedInFails.length === 0;
  addItem(
    'EV-17/18',
    countsMatch,
    countsMatch
      ? `Counts match (Pass ${counts.pass}, Fail ${counts.fail}, Blocked ${counts.blocked}, Pending ${counts.pending})`
      : `Mismatch: CSV fails=${csvFailNos.length}, fails.json=${failJsonNos.length}, blockedInFails=${blockedInFails.length}`,
  );

  const checkEvScript = path.join(pacxRoot, 'tools', 'check-evidence.js');
  if (fs.existsSync(checkEvScript) && fs.existsSync(csvPath)) {
    const args = [checkEvScript, cleanId, '--cases', csvPath];
    if (fs.existsSync(driveListPath)) args.push('--drive', driveListPath);
    const evRes = spawnSync(process.execPath, args, { cwd: pacxRoot, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    const outText = String(evRes.stdout || evRes.stderr || '').trim().split(/\r?\n/).slice(-6).join(' | ');
    addItem('EV-02..12', evRes.status === 0, evRes.status === 0 ? 'check-evidence.js PASSED' : `check-evidence exit ${evRes.status}: ${outText.slice(0, 220)}`);
  }

  const execText = fs.existsSync(execPath) ? fs.readFileSync(execPath, 'utf8') : '';
  if (execText) {
    const hygieneOk = /EV-20|restored|no data changed/i.test(execText);
    addItem('EV-20', hygieneOk, hygieneOk ? 'Test data hygiene recorded in execution.md' : 'Missing EV-20 data hygiene line in execution.md');
  }

  const verdict = findings.length === 0 ? 'PASS' : 'FAIL';
  const lines = [
    `VERDICT: ${verdict}`,
    `Task: #${cleanId}${roundPrefix ? ` (${roundPrefix})` : ''} | Reviewed: ${saigonParts().hm} | Mode: 0-token deterministic review`,
    '',
    '| Check | Verdict | Detail |',
    '|---|---|---|',
    ...items.map((it) => `| ${it.code} | ${it.verdict} | ${String(it.detail).replace(/\|/g, '/')} |`),
    '',
  ];
  if (findings.length) {
    lines.push('## Fix list', ...findings.map((f) => `- ${f}`), '');
  }

  fs.mkdirSync(reportDir, { recursive: true });
  fs.writeFileSync(reviewOut, lines.join('\n'));
  fs.writeFileSync(statusFile, 'DONE\n');
  return { status: 'DONE', verdict, counts, errors: findings, reportFile: reviewOut };
}

/** Pure updater for one row of `project/knowledge/task-index.md`. */
export function updateTaskIndexMarkdown(markdown = '', { id, feature = '', site = 'SG', state, casesSummary, openBugs = 0, updatedDate, reportPath }: { id: string | number; feature?: string; site?: string; state: string; casesSummary?: string | null; openBugs?: number; updatedDate: string; reportPath?: string }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const lines = String(markdown || '').split(/\r?\n/);
  const rowRegex = new RegExp(`^\\|\\s*#?${cleanId.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}(?:\\s*\\([^)]*\\))?\\s*\\|`, 'i');

  const safe = (v: unknown) => String(v ?? '').replace(/\|/g, '/').trim();
  let updated = false;
  const out = lines.map((line) => {
    if (!updated && rowRegex.test(line)) {
      const cells = line.split('|').slice(1, -1).map((c) => c.trim());
      if (cells.length >= 8) {
        cells[3] = safe(state);
        if (casesSummary != null) cells[4] = safe(casesSummary);
        if (openBugs != null) cells[5] = safe(openBugs);
        cells[6] = safe(updatedDate);
        if (reportPath) cells[7] = safe(reportPath);
        updated = true;
        return `| ${cells.join(' | ')} |`;
      }
    }
    return line;
  });

  if (!updated) {
    const newRow = `| #${cleanId} | ${safe(feature || `Task #${cleanId}`)} | ${safe(site || 'SG')} | ${safe(state)} | ${safe(casesSummary || '-')} | ${safe(openBugs)} | ${safe(updatedDate)} | ${safe(reportPath || '-')} |`;
    const lastPipe = out.map((l, i) => (l.trim().startsWith('|') ? i : -1)).filter((i) => i >= 0).pop();
    if (lastPipe != null) out.splice(lastPipe + 1, 0, newRow);
    else out.push(newRow);
  }
  return out.join('\n');
}

/**
 * Deterministic `state` / `close-state` writer (0 AI tokens, called under PACX LOCK):
 * updates `task-index.md`, appends `activity-log.md`, and runs `tools/check-workspace.js`.
 */
export function runZeroTokenStateMerge({ id, site = 'SG', pacxRoot, taskDir, reportDir, statusFile, isCloseOut = false, now = new Date() }: { id: string | number; site?: string; pacxRoot: string; taskDir: string; reportDir: string; statusFile: string; isCloseOut?: boolean; now?: Date }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const { date, hm } = saigonParts(now);
  const csvPath = path.join(pacxRoot, 'project', 'test-cases', `${cleanId}.csv`);
  const failsPath = path.join(taskDir, 'fails.json');
  const bugsDir = path.join(pacxRoot, 'outputs', 'bugs', cleanId);
  const taskIndexPath = path.join(pacxRoot, 'project', 'knowledge', 'task-index.md');
  const actLogPath = path.join(pacxRoot, 'outputs', 'reports', '_workspace', 'activity-log.md');
  const cardPath = path.join(reportDir, 'card.md');

  const { counts } = readCsvSummary(csvPath);
  let failsLen = counts.fail;
  if (fs.existsSync(failsPath)) {
    try {
      const fDoc = JSON.parse(fs.readFileSync(failsPath, 'utf8'));
      if (Array.isArray(fDoc?.fails)) failsLen = fDoc.fails.length;
    } catch { /* ignore parse error */ }
  }
  const openBugs = fs.existsSync(bugsDir)
    ? fs.readdirSync(bugsDir).filter((f) => /^BUG_.*\.md$/i.test(f)).length
    : 0;

  let feature = `Task #${cleanId}`;
  if (fs.existsSync(cardPath)) {
    const m = /^#\s*Card\s+#\d+:\s*(.+)$/m.exec(fs.readFileSync(cardPath, 'utf8'));
    if (m) feature = m[1].trim();
  }

  const nextState = isCloseOut
    ? `CLOSED (${date})`
    : failsLen > 0
      ? `WAITING_FOR_FIX (${failsLen} fail)`
      : 'RELEASE_GATE';
  const casesSummary = fs.existsSync(csvPath)
    ? `${counts.pass}/${counts.fail}/${counts.pending} Pending${counts.blocked ? `/${counts.blocked} Blocked` : ''}`
    : null;
  const repPath = isCloseOut
    ? `closed (files in _to_delete/${cleanId})`
    : `outputs/reports/${cleanId}/report.md`;

  if (fs.existsSync(taskIndexPath)) {
    const cur = fs.readFileSync(taskIndexPath, 'utf8');
    fs.writeFileSync(taskIndexPath, updateTaskIndexMarkdown(cur, {
      id: cleanId,
      feature,
      site,
      state: nextState,
      casesSummary,
      openBugs: isCloseOut ? 0 : openBugs,
      updatedDate: date,
      reportPath: repPath,
    }));
  }

  if (fs.existsSync(path.dirname(actLogPath))) {
    const summaryLine = `| ${hm} | ${isCloseOut ? 'close-out' : 'state-merge'} | #${cleanId} | ${nextState}${casesSummary ? ` (${casesSummary})` : ''} |\n`;
    fs.appendFileSync(actLogPath, summaryLine);
  }

  const wsCheck = path.join(pacxRoot, 'tools', 'check-workspace.js');
  let checkCode = 0;
  if (fs.existsSync(wsCheck)) {
    const r = spawnSync(process.execPath, [wsCheck], { cwd: pacxRoot, encoding: 'utf8', windowsHide: true, timeout: 20000 });
    checkCode = r.status ?? 0;
  }

  fs.writeFileSync(statusFile, 'DONE\n');
  return { status: 'DONE', state: nextState, counts, openBugs, checkCode };
}

/**
 * Zero-token API lane runner: executes `taskDir/api-specs.json` or `taskDir/api-<No>.json`
 * directly with `pacx-auth-bot cli api` instead of invoking Claude.
 */
export function runZeroTokenApiLane({ id, site = 'SG', pacxRoot, authBotRoot, taskDir, reportDir, apiCases = [], statusFile }: { id: string | number; site?: string; pacxRoot: string; authBotRoot?: string; taskDir: string; reportDir: string; apiCases?: Array<string | number>; statusFile: string }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const cli = path.join(authBotRoot || 'S:\\work-space\\pacx-auth-bot', 'dist', 'cli.js');
  if (!fs.existsSync(cli)) return { available: false };

  const specsFile = path.join(taskDir, 'api-specs.json');
  const specs: any[] = [];
  if (fs.existsSync(specsFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(specsFile, 'utf8'));
      if (Array.isArray(parsed)) specs.push(...parsed);
    } catch { /* fall through */ }
  }
  for (const no of apiCases) {
    if (specs.some((s) => Number(s.no) === Number(no))) continue;
    const singleFile = path.join(taskDir, `api-${no}.json`);
    if (fs.existsSync(singleFile)) {
      specs.push({ no: Number(no), role: 'individual', reqFile: singleFile });
    }
  }
  if (!specs.length) return { available: false };

  const targetSite = String(site || 'SG').split(/[\s,]+/).filter(Boolean)[0] || 'SG';
  const evDir = path.join(pacxRoot, 'outputs', 'evidence', cleanId);
  fs.mkdirSync(evDir, { recursive: true });
  fs.mkdirSync(reportDir, { recursive: true });

  const mdRows: string[] = [];
  const fails: any[] = [];
  let idx = 1;
  for (const sp of specs) {
    let reqFile = sp.reqFile;
    if (!reqFile && Array.isArray(sp.requests)) {
      reqFile = path.join(taskDir, `api-${sp.no}.json`);
      fs.writeFileSync(reqFile, JSON.stringify(sp.requests, null, 2));
    }
    if (!reqFile || !fs.existsSync(reqFile)) continue;

    const r = spawnSync(
      process.execPath,
      [cli, 'api', '--site', sp.site || targetSite, '--role', sp.role || 'individual', '--requests', reqFile, '--task', cleanId, '--json'],
      { cwd: authBotRoot || 'S:\\work-space\\pacx-auth-bot', encoding: 'utf8', windowsHide: true, timeout: 60000 },
    );
    const evName = `${sp.no} (${idx++}) api.json`;
    fs.writeFileSync(path.join(evDir, evName), String(r.stdout || r.stderr || '{}'));

    let result = 'Fail';
    if (r.status === 0) result = 'Pass';
    else if (r.status === 2) result = 'Blocked';
    const actual = result === 'Pass'
      ? `API expectations met via pacx-auth-bot cli api (role=${sp.role || 'individual'})`
      : String(r.stderr || r.stdout || `exit ${r.status}`).trim().split(/\r?\n/)[0].slice(0, 180);
    mdRows.push(`| ${sp.no} | ${result} | ${actual.replace(/\|/g, '/')} | ${evName} | API lane (0-token) |`);
    if (result === 'Fail') {
      fails.push({ no: Number(sp.no), title: sp.title || `API case #${sp.no}`, severity: sp.severity || 'High' });
    }
  }
  if (!mdRows.length) return { available: false };

  const md = [
    `# Execution - API Lane (#${cleanId})`,
    `Site: ${targetSite} | Mode: pacx-auth-bot cli api (0-token)`,
    '',
    '| No | Result | Actual Result | Evidence | Note |',
    '|---|---|---|---|---|',
    ...mdRows,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(reportDir, 'execution-api.md'), md);
  fs.writeFileSync(path.join(taskDir, 'fails-api.json'), JSON.stringify({ fails }, null, 2) + '\n');
  mergeFailsFiles({ taskDir, taskId: cleanId });
  fs.writeFileSync(statusFile, 'DONE\n');
  return { available: true, status: 'DONE', fails };
}

function execAsyncCli(cmd: string, args: string[], opts: Record<string, any> = {}): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { ...opts, windowsHide: true });
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (status: number) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    };
    child.stdout?.on('data', (d) => (stdout += String(d)));
    child.stderr?.on('data', (d) => (stderr += String(d)));
    child.on('error', (err) => { stderr += String(err?.message || err); finish(1); });
    child.on('close', (code) => finish(code ?? 1));
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      stderr += '\nAPI request timeout';
      finish(2);
    }, opts.timeout || 60000);
  });
}

/**
 * Parallel 0-token API lane runner: executes up to `concurrency` `pacx-auth-bot cli api`
 * cases concurrently (~3-4x faster than sequential spawnSync).
 */
export async function runZeroTokenApiLaneParallel({
  id, site = 'SG', pacxRoot, authBotRoot, taskDir, reportDir, apiCases = [], statusFile, concurrency = 4,
}: {
  id: string | number;
  site?: string;
  pacxRoot: string;
  authBotRoot?: string;
  taskDir: string;
  reportDir: string;
  apiCases?: Array<string | number>;
  statusFile: string;
  concurrency?: number;
}) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const cli = path.join(authBotRoot || 'S:\\work-space\\pacx-auth-bot', 'dist', 'cli.js');
  if (!fs.existsSync(cli)) return { available: false };

  const specsFile = path.join(taskDir, 'api-specs.json');
  const specs: any[] = [];
  if (fs.existsSync(specsFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(specsFile, 'utf8'));
      if (Array.isArray(parsed)) specs.push(...parsed);
    } catch { /* fall through */ }
  }
  for (const no of apiCases) {
    if (specs.some((s) => Number(s.no) === Number(no))) continue;
    const singleFile = path.join(taskDir, `api-${no}.json`);
    if (fs.existsSync(singleFile)) specs.push({ no: Number(no), role: 'individual', reqFile: singleFile });
  }
  if (!specs.length) return { available: false };

  const targetSite = String(site || 'SG').split(/[\s,]+/).filter(Boolean)[0] || 'SG';
  const evDir = path.join(pacxRoot, 'outputs', 'evidence', cleanId);
  fs.mkdirSync(evDir, { recursive: true });
  fs.mkdirSync(reportDir, { recursive: true });

  const prepared: Array<{ sp: any; reqFile: string; idx: number }> = [];
  for (const sp of specs) {
    let reqFile = sp.reqFile;
    if (!reqFile && Array.isArray(sp.requests)) {
      reqFile = path.join(taskDir, `api-${sp.no}.json`);
      fs.writeFileSync(reqFile, JSON.stringify(sp.requests, null, 2));
    }
    if (reqFile && fs.existsSync(reqFile)) prepared.push({ sp, reqFile, idx: prepared.length + 1 });
  }
  if (!prepared.length) return { available: false };

  const results: any[] = new Array(prepared.length);
  let cursor = 0;
  const limit = Math.max(1, Math.min(Number(concurrency) || 4, prepared.length));
  await Promise.all(Array.from({ length: limit }, async () => {
    for (;;) {
      const pos = cursor++;
      if (pos >= prepared.length) break;
      const { sp, reqFile, idx } = prepared[pos];
      const rawRole = String(sp.role || 'individual').toLowerCase();
      const cliRole = ['individual', 'corporate', 'admin', 'anonymous'].includes(rawRole) ? rawRole : 'individual';
      const r = await execAsyncCli(
        process.execPath,
        [cli, 'api', '--site', sp.site || targetSite, '--role', cliRole, '--requests', reqFile, '--task', cleanId, '--json'],
        { cwd: authBotRoot || 'S:\\work-space\\pacx-auth-bot', timeout: 60000 },
      );
      const evName = `${sp.no} (${idx}) api.json`;
      fs.writeFileSync(path.join(evDir, evName), String(r.stdout || r.stderr || '{}'));
      let result = 'Fail';
      if (r.status === 0) result = 'Pass';
      else if (r.status === 2) result = 'Blocked';
      const actual = result === 'Pass'
        ? `API expectations met via pacx-auth-bot cli api (role=${sp.role || 'individual'})`
        : String(r.stderr || r.stdout || `exit ${r.status}`).trim().split(/\r?\n/)[0].slice(0, 180);
      results[pos] = {
        row: `| ${sp.no} | ${result} | ${actual.replace(/\|/g, '/')} | ${evName} | API lane (0-token parallel) |`,
        fail: result === 'Fail' ? { no: Number(sp.no), title: sp.title || `API case #${sp.no}`, severity: sp.severity || 'High' } : null,
      };
    }
  }));

  const mdRows = results.filter(Boolean).map((x) => x.row);
  const fails = results.filter((x) => x?.fail).map((x) => x.fail);
  const md = [
    `# Execution - API Lane (#${cleanId})`,
    `Site: ${targetSite} | Mode: pacx-auth-bot cli api (0-token parallel x${limit})`,
    '',
    '| No | Result | Actual Result | Evidence | Note |',
    '|---|---|---|---|---|',
    ...mdRows,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(reportDir, 'execution-api.md'), md);
  fs.writeFileSync(path.join(taskDir, 'fails-api.json'), JSON.stringify({ fails }, null, 2) + '\n');
  mergeFailsFiles({ taskDir, taskId: cleanId });
  fs.writeFileSync(statusFile, 'DONE\n');
  return { available: true, status: 'DONE', fails, concurrency: limit };
}

/**
 * Deterministic 0-token audit finalizer (fast mode): compiles `report.md` directly from
 * `buildAuditDraft` with Release Gate proposal when execution is clean (0 fails), saving an AI turn.
 */
export function runZeroTokenAudit({ id, pacxRoot, taskDir, reportDir, statusFile }: { id: string | number; pacxRoot: string; taskDir: string; reportDir: string; statusFile?: string }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const draft = buildAuditDraft({ id: cleanId, pacxRoot, taskDir, reportDir });
  const reviewRes = readFirstLine(path.join(reportDir, 'review-results.md'));
  const authSmokePath = path.join(reportDir, 'auth-smoke.json');
  let smokeFail = false;
  if (fs.existsSync(authSmokePath)) {
    try { smokeFail = JSON.parse(fs.readFileSync(authSmokePath, 'utf8'))?.overall === 'FAIL'; } catch {}
  }
  const hasFails = draft.failCount > 0 || draft.counts.fail > 0 || smokeFail;
  const hasGaps = draft.counts.blocked > 0 || draft.counts.pending > 0 || !/VERDICT:\s*PASS/i.test(reviewRes);
  const proposal = hasFails ? 'BLOCK' : hasGaps ? 'PASS WITH KNOWN ISSUES' : 'PASS';
  const reason = hasFails
    ? `${draft.failCount || draft.counts.fail} Fail case(s)${smokeFail ? ' + auth-smoke FAIL' : ''}`
    : hasGaps
      ? `0 Fail (${draft.counts.pass}/${draft.counts.total} Pass, ${draft.counts.blocked} Blocked, ${draft.counts.pending} Pending)`
      : `All ${draft.counts.pass}/${draft.counts.total} executed cases Pass with deterministic review PASS`;

  const draftBody = fs.readFileSync(draft.draftFile, 'utf8');
  const reportText = [
    draftBody.replace(/^# Release Audit Draft\b/, '# Release Audit Report'),
    '## Release Gate Proposal (Gate 5 — Hugo decides)',
    `- **Release Gate**: ${proposal}`,
    `- **Basis**: ${reason}`,
    `- **Mode**: 0-token deterministic audit (fast pipeline)`,
    '',
  ].join('\n');
  const reportFile = path.join(reportDir, 'report.md');
  fs.writeFileSync(reportFile, reportText);
  if (statusFile) fs.writeFileSync(statusFile, 'DONE\n');
  return { status: 'DONE', reportFile, proposal, counts: draft.counts, failCount: draft.failCount };
}

function readFirstLine(filePath: string) {
  try { return fs.readFileSync(filePath, 'utf8').split(/\r?\n/)[0].trim(); } catch { return 'MISSING'; }
}

/**
 * Deterministic 0-token pre-builder for `audit`: summarizes CSV metrics, fails, verdicts,
 * auth-smoke flows, Depth table, and open/answered Questions into `report-draft.md`.
 */
export function buildAuditDraft({ id, pacxRoot, taskDir, reportDir }: { id: string | number; pacxRoot: string; taskDir: string; reportDir: string }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const csvPath = path.join(pacxRoot, 'project', 'test-cases', `${cleanId}.csv`);
  const failsPath = path.join(taskDir, 'fails.json');
  const planPath = path.join(reportDir, 'plan.md');
  const authSmokePath = path.join(reportDir, 'auth-smoke.json');
  const qDir = path.join(reportDir, 'questions');
  const draftFile = path.join(reportDir, 'report-draft.md');

  const { counts, dataRows } = readCsvSummary(csvPath);
  const failsDoc = (() => { try { return JSON.parse(fs.readFileSync(failsPath, 'utf8')); } catch { return { fails: [] }; } })();
  const byNo = new Map(dataRows.map((r) => [Number(r[0]), r]));

  const failLines = (failsDoc.fails || []).map((f: any) => {
    const r = byNo.get(Number(f.no)) || [];
    const actual = String(r[7] || '-').replace(/\|/g, '/').trim();
    const proof = String(r[10] || '-').replace(/\|/g, '/').trim();
    return `| ${f.no} | ${String(f.title || r[2] || '').replace(/\|/g, '/')} | ${f.severity || r[5] || '-'} | ${actual} | ${proof} |`;
  });

  const nonPassRows = dataRows
    .filter((r) => /^(blocked|pending)$/i.test(String(r[6] || '').trim()))
    .map((r) => `| ${r[0]} | ${r[6]} | ${String(r[2] || '').replace(/\|/g, '/')} | ${String(r[7] || r[11] || '-').replace(/\|/g, '/')} |`);

  let authSection = ['- auth-smoke.json: not present'];
  if (fs.existsSync(authSmokePath)) {
    try {
      const smoke = JSON.parse(fs.readFileSync(authSmokePath, 'utf8'));
      const rows = (smoke.results || []).map((x: any) => `| ${x.site || '-'} | ${x.flow || '-'} | ${x.status || '-'} | ${String(x.reason || '-').replace(/\|/g, '/')} |`);
      authSection = [
        `Overall: ${smoke.overall || 'UNKNOWN'}`,
        '',
        '| Site | Flow | Status | Note |',
        '|---|---|---|---|',
        ...rows,
      ];
    } catch { /* ignore malformed smoke */ }
  }

  let depthSection = ['- Check `plan.md` Depth table'];
  if (fs.existsSync(planPath)) {
    const planText = fs.readFileSync(planPath, 'utf8');
    const dm = /##\s+Depth[\s\S]*?(?=\n##\s+|$)/i.exec(planText);
    if (dm) depthSection = [dm[0].trim()];
  }

  const unanswered: string[] = [];
  const answered: string[] = [];
  if (fs.existsSync(qDir)) {
    for (const f of fs.readdirSync(qDir).filter((n) => n.endsWith('.md')).sort()) {
      for (const line of fs.readFileSync(path.join(qDir, f), 'utf8').split(/\r?\n/)) {
        const t = line.trim();
        if (!t || t.startsWith('#')) continue;
        if (/\[ANSWERED\]|Answer:/i.test(t)) answered.push(`- (${f}) ${t}`);
        else if (t.startsWith('-') || /\[OPEN\]/i.test(t)) unanswered.push(`- (${f}) ${t}`);
      }
    }
  }

  const lines = [
    `# Release Audit Draft - #${cleanId} (0-token pre-summary)`,
    `Generated: ${saigonParts().hm} (Asia/Saigon)`,
    '',
    '## Execution Summary',
    `- Cases total: ${counts.total} (Pass: ${counts.pass} | Fail: ${counts.fail} | Blocked: ${counts.blocked} | Pending: ${counts.pending})`,
    `- Independent case review: ${readFirstLine(path.join(reportDir, 'review-cases.md'))}`,
    `- Deterministic results review: ${readFirstLine(path.join(reportDir, 'review-results.md'))}`,
    '',
    '## Defects (`fails.json`)',
    ...(failLines.length ? ['| No | Title | Severity | Actual Result | Proof |', '|---|---|---|---|---|', ...failLines] : ['- None']),
    '',
    '## Blocked / Pending Cases',
    ...(nonPassRows.length ? ['| No | Result | Description | Reason |', '|---|---|---|---|', ...nonPassRows] : ['- None']),
    '',
    '## Regression (`auth-smoke.json`)',
    ...authSection,
    '',
    '## Depth',
    ...depthSection,
    '',
    '## Questions for Hugo',
    ...(unanswered.length || answered.length ? [...unanswered, ...answered] : ['- None']),
    '',
  ];

  fs.mkdirSync(reportDir, { recursive: true });
  fs.writeFileSync(draftFile, lines.join('\n'));
  return { draftFile, counts, failCount: (failsDoc.fails || []).length };
}

/**
 * Deterministic 0-token pre-builder for `bug-<No>`: creates `BUG_<TODAY>_case<No>.md`
 * prefilled with environment, steps, expected, actual, severity and evidence filename if absent.
 */
export function buildBugDraft({ id, caseNo, today, site = 'SG', pacxRoot, taskDir }: { id: string | number; caseNo: string | number; today: string; site?: string; pacxRoot: string; taskDir: string; [key: string]: any }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const num = Number(caseNo);
  const bugsDir = path.join(pacxRoot, 'outputs', 'bugs', cleanId);
  const bugFile = path.join(bugsDir, `BUG_${today}_case${num}.md`);
  if (fs.existsSync(bugFile)) return { bugFile, existed: true };

  const csvPath = path.join(pacxRoot, 'project', 'test-cases', `${cleanId}.csv`);
  const failsPath = path.join(taskDir, 'fails.json');
  const evDir = path.join(pacxRoot, 'outputs', 'evidence', cleanId);

  const { dataRows } = readCsvSummary(csvPath);
  const row = dataRows.find((r) => Number(r[0]) === num) || [];
  const failsDoc = (() => { try { return JSON.parse(fs.readFileSync(failsPath, 'utf8')); } catch { return { fails: [] }; } })();
  const failItem = (failsDoc.fails || []).find((f: any) => Number(f.no) === num) || {};

  let evFile = String(row[10] || '').trim();
  if ((!evFile || evFile === '-') && fs.existsSync(evDir)) {
    const match = fs.readdirSync(evDir).find((f) => new RegExp(`^${num}\\s*\\(`).test(f));
    if (match) evFile = match;
  }

  const lines = [
    `# Bug Draft - Task #${cleanId} Case #${num}`,
    `- Title: ${failItem.title || row[2] || `Case #${num} failure`}`,
    `- Environment / Site: Staging (${site})`,
    `- Severity: ${failItem.severity || row[5] || 'High'}`,
    `- Browser / Device: ${row[8] || 'Unknown'}`,
    '',
    '## Reproduction Steps (from CSV)',
    String(row[3] || '-'),
    '',
    '## Expected Result',
    String(row[4] || '-'),
    '',
    '## Actual Result',
    String(row[7] || failItem.actual || '-'),
    '',
    '## Evidence',
    `- ${evFile || `outputs/evidence/${cleanId}/${num} (1).png`}`,
    '',
    '## Suspected Area & Regression Risk (AI to verify from read-only source)',
    '- Pending quick source lookup',
    '',
  ];

  fs.mkdirSync(bugsDir, { recursive: true });
  fs.writeFileSync(bugFile, lines.join('\n'));
  return { bugFile, existed: false };
}

/**
 * Deterministic 0-token pre-builder for `retest-plan`: aggregates `fails.json`, CSV rows
 * marked Ready for Retest / requested, recent fix commits since execution.md, and regression hits.
 */
export function buildRetestPreContext({ id, round = 1, requestedCases = [], pacxRoot, taskDir, reportDir }: { id: string | number; round?: number; requestedCases?: Array<string | number>; pacxRoot: string; taskDir: string; reportDir: string }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const csvPath = path.join(pacxRoot, 'project', 'test-cases', `${cleanId}.csv`);
  const failsPath = path.join(taskDir, 'fails.json');
  const execPath = path.join(reportDir, 'execution.md');
  const regMapPath = path.join(pacxRoot, 'project', 'knowledge', 'regression-map.md');
  const contextFile = path.join(reportDir, `retest-context-r${round}.md`);

  const failsDoc = (() => { try { return JSON.parse(fs.readFileSync(failsPath, 'utf8')); } catch { return { fails: [] }; } })();
  const { dataRows } = readCsvSummary(csvPath);
  const reqSet = new Set((requestedCases || []).map(Number).filter(Boolean));
  const failRows = (failsDoc.fails || []).map((f: any) => `- Case #${f.no} (${f.severity || 'High'}): ${f.title || '-'}`);

  const retestRows: string[] = [];
  for (const r of dataRows) {
    const no = Number(r[0]);
    const res = String(r[6] || '').trim();
    const st = String(r[9] || '').trim();
    if (reqSet.has(no) || /ready\s*for\s*retest/i.test(st) || /^fail$/i.test(res)) {
      retestRows.push(`| ${no} | ${res} | ${st} | ${String(r[2] || '').replace(/\|/g, '/')} |`);
    }
  }

  let execSha = '';
  if (fs.existsSync(execPath)) {
    const m = /\b([0-9a-f]{7,40})\b/i.exec(fs.readFileSync(execPath, 'utf8'));
    if (m) execSha = m[1];
  }

  const srcDir = path.join(pacxRoot, 'project', 'source', 'pi-ecom-system');
  let recentCommits: string[] = [];
  if (fs.existsSync(path.join(srcDir, '.git'))) {
    const range = execSha ? `${execSha}..HEAD` : '-n';
    const args = execSha ? ['-C', srcDir, 'log', '--oneline', '--stat', '-n', '6', range] : ['-C', srcDir, 'log', '--oneline', '-n', '6'];
    const lg = spawnSync('git', args, { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    if (lg.status === 0) recentCommits = String(lg.stdout || '').trim().split(/\r?\n/).slice(0, 30);
  }

  const regHits: string[] = [];
  if (fs.existsSync(regMapPath)) {
    const keywords = retestRows.join(' ').toLowerCase().split(/[^a-z0-9-]+/).filter((w) => w.length >= 4);
    for (const line of fs.readFileSync(regMapPath, 'utf8').split(/\r?\n/)) {
      if (!line.trim().startsWith('|') || /^\|---/.test(line)) continue;
      if (keywords.some((kw) => line.toLowerCase().includes(kw))) regHits.push(line.trim());
    }
  }

  const md = [
    `# Retest Pre-Context (#${cleanId}, Round ${round}, 0 AI tokens)`,
    `Recorded execution SHA: ${execSha || '(not found)'}`,
    '',
    '## Current `fails.json`',
    ...(failRows.length ? failRows : ['- None']),
    '',
    '## Candidate / Ready-for-Retest CSV Rows',
    ...(retestRows.length ? ['| No | Result | Status | Description |', '|---|---|---|---|', ...retestRows] : ['- None']),
    '',
    '## Recent Fix Commits / Diff Stat',
    ...(recentCommits.length ? ['```text', ...recentCommits, '```'] : ['- No new git commits found']),
    '',
    '## Regression Map Matches',
    ...(regHits.length ? regHits.slice(0, 12) : ['- No direct keyword matches']),
    '',
  ].join('\n');

  fs.mkdirSync(reportDir, { recursive: true });
  fs.writeFileSync(contextFile, md);
  return { contextFile, failCount: failRows.length, retestCount: retestRows.length };
}
