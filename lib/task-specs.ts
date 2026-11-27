/**
 * Per-task scripted test lane (Hugo's own Playwright specs): one folder per card in
 * `<pacxRoot>/tools/pipeline/qa-repo/tests/tasks/<ID>/`, run by `<pacxRoot>/tools/run-task-spec.js`.
 * This module lists those tasks, runs one (0 tokens), parses its report (`outputs/reports/<ID>/playwright-run.md`)
 * into structured rows and keeps a run history in `state/task-specs/<ID>.json` for the dashboard.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { queueFirestoreSync, queueFirestoreDelete } from './firebase-db.js';

const SITES_RE = /^(SG|MY|TH|PH)(,(SG|MY|TH|PH))*$/;
const HISTORY_MAX = 20;

const readJsonSafe = (p, d = null) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const readTextSafe = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
const stateDir = (runDir) => path.join(runDir, 'state', 'task-specs');
const tasksDir = (pacxRoot) => path.join(pacxRoot, 'tools', 'pipeline', 'qa-repo', 'tests', 'tasks');

export const isTaskId = (id) => /^\d{1,6}$/.test(String(id ?? ''));

function writeJsonAtomic(p, data) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  const body = JSON.stringify(data, null, 2) + '\n';
  fs.writeFileSync(tmp, body);
  try { fs.renameSync(tmp, p); } catch {
    try { fs.writeFileSync(p, body); } finally { try { fs.unlinkSync(tmp); } catch { /* gone */ } }
  }
}

/** verdict of one report row: passed | failed | blocked (skipped because staging/data cannot test it) | skipped */
export function classifyRow(status, note = '') {
  const st = String(status || '').toLowerCase();
  if (st === 'passed') return 'passed';
  if (st === 'skipped') return /^\s*BLOCKED\b/i.test(note) ? 'blocked' : 'skipped';
  return 'failed';
}

/** Parses `playwright-run.md` written by run-task-spec.js. Pure. */
export function parseTaskRunMd(text = '') {
  const lines = String(text).split(/\r?\n/);
  const head = lines.find((l) => /^PLAYWRIGHT\s+\S+:/.test(l)) || '';
  const sites = /\|\s*sites\s+([A-Z,]+)/.exec(head)?.[1]?.split(',') || [];
  const mode = head.split('|').slice(2).join('|').trim();
  const updated = /^Updated:\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2})/m.exec(text)?.[1] || '';
  const rows: any[] = [];
  for (const l of lines) {
    if (!l.startsWith('|') || /^\|\s*(Test|---)/.test(l)) continue;
    const c = l.split('|').slice(1, -1).map((x) => x.trim());
    if (c.length < 4) continue;
    const [title, status, evidence, note] = c;
    const m = /^(TC\d+[A-Za-z]?)\s+(SG|MY|TH|PH)\b\s*(.*)$/.exec(title);
    const noteClean = note === '-' ? '' : note;
    rows.push({
      tc: m?.[1] || '', site: m?.[2] || '', title: m ? m[3] : title,
      status, verdict: classifyRow(status, noteClean),
      evidence: evidence === '-' ? '' : evidence, note: noteClean,
    });
  }
  const count = (v) => rows.filter((r) => r.verdict === v).length;
  return {
    updated, sites, mode, rows,
    counts: { total: rows.length, passed: count('passed'), failed: count('failed'), blocked: count('blocked'), skipped: count('skipped') },
  };
}

/** Test titles declared by a task's spec files (`test('TC<n> <SITE> ...')`), drafts excluded. */
export function listSpecCases(taskDir: string) {
  const cases: Array<{ file: string; title: string }> = [];
  let files: string[] = [];
  try { files = fs.readdirSync(taskDir).filter((f) => f.endsWith('.spec.ts')); } catch { return { files: [], cases }; }
  for (const f of files) {
    const src = readTextSafe(path.join(taskDir, f));
    for (const m of src.matchAll(/\btest(?:\.\w+)?\(\s*(['"`])(TC\d+[A-Za-z]?\s[^'"`]*)\1/g)) cases.push({ file: f, title: m[2] });
  }
  return { files, cases };
}

let listCache: { key: string; at: number; data: any[] } = { key: '', at: 0, data: [] };

/** Every task that has a spec folder, with its latest report and run history (cached 4 s: buildState polls often). */
export function listTaskSpecs(pacxRoot, runDir) {
  const key = `${pacxRoot}|${runDir}`;
  if (listCache.key === key && Date.now() - listCache.at < 4000) return listCache.data;
  const data = listTaskSpecsUncached(pacxRoot, runDir);
  listCache = { key, at: Date.now(), data };
  return data;
}

function listTaskSpecsUncached(pacxRoot: string, runDir: string) {
  const dir = tasksDir(pacxRoot);
  let ids: string[] = [];
  try {
    ids = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && isTaskId(d.name)).map((d) => d.name);
  } catch { return []; }
  return ids.sort((a, b) => Number(b) - Number(a)).map((id) => {
    const { files, cases } = listSpecCases(path.join(dir, id));
    const saved = readJsonSafe(path.join(stateDir(runDir), `${id}.json`), null);
    const mdPath = path.join(pacxRoot, 'outputs', 'reports', id, 'playwright-run.md');
    let report = saved?.report || null;
    let mdMtime: number | null = null;
    try { mdMtime = fs.statSync(mdPath).mtimeMs; } catch { /* no report yet */ }
    // A report written by a manual `node tools/run-task-spec.js` after our last tracked run wins.
    if (mdMtime && (!saved?.endedAt || mdMtime > Date.parse(saved.endedAt))) {
      report = { ...parseTaskRunMd(readTextSafe(mdPath)), source: 'playwright-run.md' };
    }
    const declared = new Set(cases.map((c) => c.title.split(/\s+/).slice(0, 2).join(' ')));
    const ran = new Set((report?.rows || []).map((r) => `${r.tc} ${r.site}`));
    return {
      id, specFiles: files, caseCount: cases.length,
      notRun: [...declared].filter((k) => !ran.has(k)).length,
      report, history: saved?.history || [],
      running: Boolean(saved?.running),
      reportPath: mdPath, lastRunAt: saved?.endedAt || (mdMtime ? new Date(mdMtime).toISOString() : null),
    };
  });
}

/**
 * Runs `node tools/run-task-spec.js <id> <sites> [flags]`, then stores the parsed report + history.
 * Never throws for a failing test (exit 1 is a result); throws for bad input.
 */
export async function runTaskSpecSuite({ pacxRoot, runDir, id, sites = 'SG', live = false, retest = false, noEvidence = false, grep = '', timeoutMs = 30 * 60 * 1000 }: Record<string, any> = {}) {
  const taskId = String(id || '').replace(/^#/, '');
  if (!isTaskId(taskId)) throw new Error('ID task không hợp lệ');
  const siteArg = String(sites || 'SG').toUpperCase().replace(/\s+/g, '');
  if (!SITES_RE.test(siteArg)) throw new Error('sites phải là danh sách SG,MY,TH,PH');
  if (!fs.existsSync(path.join(tasksDir(pacxRoot), taskId))) throw new Error(`Task #${taskId} chưa có thư mục script tests/tasks/${taskId}/`);
  const runner = path.join(pacxRoot, 'tools', 'run-task-spec.js');
  if (!fs.existsSync(runner)) throw new Error(`Thiếu ${runner}`);

  const file = path.join(stateDir(runDir), `${taskId}.json`);
  const prev = readJsonSafe(file, {} as any);
  const startedAt = new Date().toISOString();
  writeJsonAtomic(file, { ...prev, running: true, pid: process.pid, startedAt });

  const mdPath = path.join(pacxRoot, 'outputs', 'reports', taskId, 'playwright-run.md');
  const prevMd = readTextSafe(mdPath); // run-task-spec.js overwrites it: keep the last report in case this run only hits an outage
  const args = [runner, taskId, siteArg];
  if (live) args.push('--live');
  if (retest) args.push('--retest');
  if (noEvidence) args.push('--no-evidence');
  if (grep) args.push('--grep', String(grep).slice(0, 120));

  const res = await new Promise<any>((resolve) => {
    const t0 = Date.now();
    const child = spawn(process.execPath, args, { cwd: pacxRoot, windowsHide: true });
    let out = ''; let timedOut = false;
    child.stdout?.on('data', (d) => { if (out.length < 200000) out += String(d); });
    child.stderr?.on('data', (d) => { if (out.length < 200000) out += String(d); });
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch { /* gone */ } }, timeoutMs);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, timedOut, durationMs: Date.now() - t0 }); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: 2, out: `${out}\n${e.message}`, timedOut, durationMs: Date.now() - t0 }); });
  });

  const fresh = fs.existsSync(mdPath) && fs.statSync(mdPath).mtimeMs >= Date.parse(startedAt) - 1000;
  let report = fresh ? { ...parseTaskRunMd(readTextSafe(mdPath)), source: 'playwright-run.md' } : null;
  let outage = '';
  if (report && isOutageRun(report)) {
    // Every failure is staging/VPN unreachable: not a test result. Put the previous report back.
    outage = 'Staging không truy cập được (VPN công ty tắt?): lần chạy không có giá trị, giữ nguyên báo cáo trước';
    if (prevMd) { try { fs.writeFileSync(mdPath, prevMd); } catch { /* read-only */ } }
    report = null;
  }
  const endedAt = new Date().toISOString();
  const error = outage || (report ? '' : res.timedOut ? 'Quá thời gian chạy script' : res.out.split(/\r?\n/).filter(Boolean).slice(-6).join(' | ').slice(0, 400));
  const entry = {
    at: endedAt, sites: siteArg.split(','), exit: res.code, durationMs: res.durationMs,
    mode: [live ? 'live' : '', retest ? 'retest' : '', noEvidence ? 'no-evidence' : ''].filter(Boolean).join('+') || 'default',
    counts: report?.counts || null, error,
  };
  const history = [entry, ...(prev.history || [])].slice(0, HISTORY_MAX);
  const saved = { id: taskId, running: false, pid: null, startedAt, endedAt, report: report || prev.report || null, history, lastError: error };
  writeJsonAtomic(file, saved);
  queueFirestoreSync('qa_task_specs', taskId, saved, { runDir });
  return { id: taskId, ...entry, report };
}

/** Clears only the run report/history for a task spec while keeping its `tests/tasks/<ID>` scripts intact. */
export function clearTaskSpecReport(pacxRoot, runDir, id) {
  const taskId = String(id ?? '').replace(/^#/, '');
  if (!isTaskId(taskId)) throw new Error('ID task không hợp lệ');
  let cleared = false;
  const stateFile = path.join(stateDir(runDir), `${taskId}.json`);
  if (fs.existsSync(stateFile)) {
    try { fs.unlinkSync(stateFile); cleared = true; } catch { /* ignore */ }
  }
  const mdPath = pacxRoot ? path.join(pacxRoot, 'outputs', 'reports', taskId, 'playwright-run.md') : '';
  if (mdPath && fs.existsSync(mdPath)) {
    try { fs.unlinkSync(mdPath); cleared = true; } catch { /* ignore */ }
  }
  listCache = { key: '', at: 0, data: [] };
  queueFirestoreDelete('qa_task_specs', taskId, { runDir });
  return { id: taskId, cleared };
}

/** Deletes a task's dedicated Playwright script folder (`tests/tasks/<ID>`) plus its spec run history. */
export function deleteTaskSpec(pacxRoot, runDir, id) {
  const taskId = String(id ?? '').replace(/^#/, '');
  if (!isTaskId(taskId)) throw new Error('ID task không hợp lệ');
  const saved = readJsonSafe(path.join(stateDir(runDir), `${taskId}.json`), null);
  if (saved?.running) throw new Error(`Script #${taskId} đang chạy, hãy đợi chạy xong trước khi xóa.`);

  const specFolder = pacxRoot ? path.join(tasksDir(pacxRoot), taskId) : '';
  let deletedScript = false;
  if (specFolder && fs.existsSync(specFolder)) {
    fs.rmSync(specFolder, { recursive: true, force: true });
    deletedScript = true;
  }
  const rep = clearTaskSpecReport(pacxRoot, runDir, taskId);
  listCache = { key: '', at: 0, data: [] };
  return { id: taskId, deletedScript, clearedReport: rep.cleared };
}

/** True when the run produced no verdict: no pass and every failure is a staging connectivity error. */
export function isOutageRun(report) {
  const failed = (report?.rows || []).filter((r) => r.verdict === 'failed');
  if (!failed.length || (report.counts?.passed || 0) > 0) return false;
  return failed.every((r) => /staging unreachable|VPN|ERR_CONNECTION|ERR_NAME_NOT_RESOLVED|ECONNREFUSED|ETIMEDOUT/i.test(r.note));
}

/** Compact verdict of all task specs for the report roll-up. */
export function summarizeTaskSpecs(tasks: any[] = []) {
  const withRun = tasks.filter((t) => t.report?.counts);
  const sum = { tasks: tasks.length, ran: withRun.length, passed: 0, failed: 0, blocked: 0, skipped: 0, total: 0, failingTasks: [] as any[] };
  for (const t of withRun) {
    const c = t.report.counts;
    sum.passed += c.passed; sum.failed += c.failed; sum.blocked += c.blocked; sum.skipped += c.skipped; sum.total += c.total;
    if (c.failed || c.blocked) sum.failingTasks.push({ id: t.id, failed: c.failed, blocked: c.blocked, tcs: t.report.rows.filter((r) => r.verdict === 'failed' || r.verdict === 'blocked').map((r) => `${r.tc} ${r.site}`).slice(0, 12) });
  }
  return sum;
}
