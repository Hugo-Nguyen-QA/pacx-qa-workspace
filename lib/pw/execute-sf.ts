/**
 * Zero-token Playwright Storefront lane runner (`execute-sf`).
 *
 * When `tools/pipeline/qa-repo/tests/tasks/<ID>/*.spec.ts` exists, runs `node tools/run-task-spec.js <ID> <SITES>`
 * directly with Playwright (0 AI tokens) and generates execution-playwright.md + fails-sf.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { findChromeCdpEndpoint } from './browser.js';

const STAGING_PROBE_URLS: Record<string, string> = {
  SG: 'https://www.sg.net/pacx/',
  MY: 'https://my-pacx.sg.net/',
  TH: 'https://th-pacx.sg.net/',
  PH: 'http://ph-pacx.sg.net/pacx/',
};

/** Checks if a scripted Playwright spec exists for `<id>` in PACX qa-repo. */
export function hasTaskPlaywrightSpec(pacxRoot: string, id: string | number) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const runScript = path.join(pacxRoot, 'tools', 'run-task-spec.js');
  const taskSpecDir = path.join(pacxRoot, 'tools', 'pipeline', 'qa-repo', 'tests', 'tasks', cleanId);
  if (!fs.existsSync(runScript) || !fs.existsSync(taskSpecDir)) return false;
  try {
    return fs.readdirSync(taskSpecDir).some((f) => /\.spec\.(ts|js|mjs)$/i.test(f));
  } catch {
    return false;
  }
}

/** Scans `tests/tasks/<ID>/*.spec.*` to discover which numeric case IDs already have Playwright specs. */
export function findScriptedTaskCaseNos(pacxRoot: string, id: string | number) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const taskSpecDir = path.join(pacxRoot, 'tools', 'pipeline', 'qa-repo', 'tests', 'tasks', cleanId);
  if (!fs.existsSync(taskSpecDir)) return [];
  const found = new Set<number>();
  for (const name of fs.readdirSync(taskSpecDir)) {
    if (!/\.spec\.(ts|js|mjs)$/i.test(name)) continue;
    const text = fs.readFileSync(path.join(taskSpecDir, name), 'utf8');
    const rx = /\b(?:test|it)\s*\(\s*[`'"]\s*(?:TC|case)\s*#?(\d+)\b/gi;
    let m;
    while ((m = rx.exec(text)) !== null) {
      const no = Number(m[1]);
      if (no > 0) found.add(no);
    }
  }
  return [...found].sort((a, b) => a - b);
}

/** Builds a safe Playwright `--grep` pattern matching exact `TC<No>` / `case #<No>` titles. */
export function buildCasesGrep(caseNos: Array<string | number> = []) {
  const clean = [...new Set((caseNos || []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0))];
  return clean.length ? `\\b(?:TC|case)\\s*#?(?:${clean.join('|')})\\b` : '';
}

/**
 * Zero-token EV-01 pre-run check: verifies staging HTTP reachability & reads `project/source/pi-ecom-system` HEAD/commits
 * so `execute` / `retest-execute` skip Step 1 browser/git discovery.
 */
export async function runZeroTokenPreRunCheck({ id, site = 'SG', pacxRoot, reportDir }: { id: string | number; site?: string; pacxRoot: string; reportDir: string }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const targetSites = String(site || 'SG').split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter((s) => STAGING_PROBE_URLS[s]);
  if (!targetSites.length) targetSites.push('SG');

  const staging: Record<string, any> = {};
  for (const s of targetSites) {
    try {
      const res = await fetch(STAGING_PROBE_URLS[s], { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(5000) });
      staging[s] = { reachable: res.status < 500, status: res.status, url: STAGING_PROBE_URLS[s] };
    } catch (e) {
      staging[s] = { reachable: false, status: 0, url: STAGING_PROBE_URLS[s], error: String(e?.message || e).slice(0, 120) };
    }
  }

  const sourceDir = path.join(pacxRoot, 'project', 'source', 'pi-ecom-system');
  let headSha = '';
  let recentCommits: string[] = [];
  if (fs.existsSync(path.join(sourceDir, '.git'))) {
    const h = spawnSync('git', ['-C', sourceDir, 'rev-parse', '--short=9', 'HEAD'], { encoding: 'utf8', windowsHide: true });
    if (h.status === 0) headSha = String(h.stdout || '').trim();
    const lg = spawnSync('git', ['-C', sourceDir, 'log', '-n', '5', '--oneline'], { encoding: 'utf8', windowsHide: true });
    if (lg.status === 0) recentCommits = String(lg.stdout || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  }
  const matchedCommits = recentCommits.filter((l) => new RegExp(`(?:#|PACX[-_])${cleanId}\\b`, 'i').test(l));
  const stagingUp = Object.values(staging).some((x: any) => x.reachable);
  const summary = { checkedAt: new Date().toISOString(), taskId: cleanId, stagingUp, staging, headSha, matchedCommits, recentCommits };

  fs.mkdirSync(reportDir, { recursive: true });
  const jsonFile = path.join(reportDir, 'pre-run-check.json');
  const mdFile = path.join(reportDir, 'pre-run-check.md');
  fs.writeFileSync(jsonFile, JSON.stringify(summary, null, 2) + '\n');
  const md = [
    `# Pre-Run Check (0-token) - #${cleanId}`,
    `- Checked at: ${summary.checkedAt}`,
    `- Staging reachable: ${stagingUp ? 'YES' : 'NO'} (${targetSites.map((s) => `${s}=${staging[s].reachable ? staging[s].status : 'DOWN'}`).join(', ')})`,
    `- Source HEAD: ${headSha || '(unknown)'}`,
    `- Commits mentioning #${cleanId}: ${matchedCommits.length ? matchedCommits.join(' | ') : 'none in last 5'}`,
    '',
  ].join('\n');
  fs.writeFileSync(mdFile, md);
  return { ...summary, jsonFile, mdFile, markdown: md };
}

/** Parses Playwright JSON report (`test-results/task-<ID>.json`) into rows + fails-sf entries. */
export function parsePlaywrightJsonReport(report: any, sfCases: Array<string | number> = []) {
  const rows: Array<{ no: number | null; title: string; result: string; actual: string; evidence: string; note: string }> = [];
  function walk(suite: any) {
    for (const s of suite?.suites || []) walk(s);
    for (const spec of suite?.specs || []) {
      for (const t of spec.tests || []) {
        const last = (t.results || []).slice(-1)[0] || {};
        const rawStatus = t.status === 'skipped' ? 'skipped' : (last.status === 'passed' ? 'passed' : (last.status || 'failed'));
        const result = rawStatus === 'passed' ? 'Pass' : rawStatus === 'skipped' ? 'Pending' : 'Fail';
        const err = String(last.error?.message || '').replace(/\u001b\[[0-9;]*m/g, '').split(/\r?\n/)[0] || '';
        const skipNote = ((t.annotations || []).find((a: any) => a.type === 'skip') || {}).description || '';
        const ev = (t.annotations || []).concat(last.annotations || []).filter((a: any) => a.type === 'evidence').map((a: any) => a.description);
        const m = /\b(?:TC|case)\s*#?(\d+)\b/i.exec(spec.title || '');
        const no = m ? Number(m[1]) : null;
        rows.push({
          no,
          title: spec.title || '',
          result,
          actual: result === 'Pass' ? `Verified via Playwright (${spec.title})` : (err || skipNote || result),
          evidence: ev[0] || '',
          note: result === 'Pending' ? (skipNote || 'Skipped in Playwright lane') : 'Playwright lane',
        });
      }
    }
  }
  walk(report);
  const sfSet = new Set(sfCases.map(Number).filter(Boolean));
  const filtered = sfSet.size ? rows.filter((r) => !r.no || sfSet.has(r.no)) : rows;
  const fails = filtered
    .filter((r) => r.result === 'Fail')
    .map((r, i) => ({ no: r.no || i + 1, title: r.title, severity: 'High' }));
  return { rows: filtered, fails };
}

/** Runs `node tools/run-task-spec.js <ID> <SITES>` with 0 AI tokens and writes `outputMdName` + `failsJsonName`. */
export async function runPlaywrightStorefrontLane({
  id,
  site,
  pacxRoot,
  taskDir,
  reportDir,
  sfCases = [],
  targetCases = [],
  retest = false,
  grep = '',
  pwProfile = '',
  outputMdName = 'execution-playwright.md',
  failsJsonName = 'fails-sf.json',
  statusFile,
}: {
  id: string | number;
  site?: string;
  pacxRoot: string;
  taskDir: string;
  reportDir: string;
  sfCases?: Array<string | number>;
  targetCases?: Array<string | number>;
  retest?: boolean;
  grep?: string;
  pwProfile?: string;
  outputMdName?: string;
  failsJsonName?: string;
  statusFile: string;
}) {
  const cleanId = String(id).replace(/^#/, '').trim();
  if (!hasTaskPlaywrightSpec(pacxRoot, cleanId)) {
    return { specAvailable: false };
  }

  const sitesArg = String(site || 'SG').split(/[\s,]+/).filter(Boolean).map((s) => s.toUpperCase()).join(',') || 'SG';
  const ep = await findChromeCdpEndpoint(pacxRoot);
  const args = [path.join(pacxRoot, 'tools', 'run-task-spec.js'), cleanId, sitesArg];
  if (ep) args.push('--live');
  else if (pwProfile && fs.existsSync(pwProfile)) args.push('--profile', pwProfile);
  if (retest) args.push('--retest');
  const grepArg = grep || buildCasesGrep(targetCases);
  if (grepArg) args.push('--grep', grepArg);

  const r = spawnSync(process.execPath, args, {
    cwd: pacxRoot,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 90 * 60e3,
  });

  const jsonPath = path.join(pacxRoot, 'tools', 'pipeline', 'qa-repo', 'test-results', `task-${cleanId}.json`);
  if (!fs.existsSync(jsonPath)) {
    const reason = (r.stderr || r.stdout || `exit ${r.status}`).trim().split(/\r?\n/).slice(-2).join(' | ').slice(0, 220);
    const status = `BLOCKED: Playwright spec did not produce results (${reason})`;
    fs.writeFileSync(statusFile, status + '\n');
    return { specAvailable: true, status };
  }

  const report = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const filterCases = targetCases.length ? targetCases : sfCases;
  const { rows, fails } = parsePlaywrightJsonReport(report, filterCases);

  fs.mkdirSync(reportDir, { recursive: true });
  fs.mkdirSync(taskDir, { recursive: true });
  const md = [
    `# Execution - Playwright Lane (#${cleanId}${retest ? ' - Retest' : ''})`,
    `Sites: ${sitesArg} | Mode: Playwright 0-token (tools/run-task-spec.js${retest ? ' --retest' : ''})`,
    '',
    '| No | Result | Actual Result | Evidence | Note |',
    '|---|---|---|---|---|',
    ...rows.map((row) => `| ${row.no || '-'} | ${row.result} | ${String(row.actual).replace(/\|/g, '/')} | ${row.evidence || '-'} | ${String(row.note).replace(/\|/g, '/')} |`),
    '',
  ].join('\n');
  fs.writeFileSync(path.join(reportDir, outputMdName), md);
  fs.writeFileSync(path.join(taskDir, failsJsonName), JSON.stringify({ fails }, null, 2) + '\n');
  fs.writeFileSync(statusFile, 'DONE\n');
  return { specAvailable: true, status: 'DONE', rows, fails };
}
