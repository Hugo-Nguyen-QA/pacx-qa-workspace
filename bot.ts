#!/usr/bin/env node
/**
 * PACX QA Bot - runs the PACX process (S:\JOB\PACX\PACX, playbooks 02-08, 06 retest) for many tasks, many sessions in parallel.
 * Zero dependencies. Every AI job = one headless CLI process (a sub agent with a fresh context) chosen by the AI module
 * (lib/ai.mjs): claude or gemini per job kind, with fallback chains. Login/2FA/cards go through the pacx-auth-bot extension.
 * Gates that belong to Hugo are never skipped: Gate 1 (card in Internal QA, checked), Gate 2 (case set), Gate 5 (release).
 *
 *   node bot.mjs run <ID> [<ID>...] [--site SG|MY|TH|PH] [--from <stage>] [--profile <name>] [--ai <kind|all>=<spec[,spec]>]
 *   node bot.mjs auto [--site SG]          scan once: resume unfinished tasks, retest cases "Ready for Retest"
 *   node bot.mjs watch [--site SG]         auto every 30 min, Mon-Fri 08:00-18:00 (Asia/Saigon)
 *   node bot.mjs launch <ID> [<ID>...]     one new console window (= one parallel session) per task
 *   node bot.mjs approve <ID> gate2|gap|review|gate5
 *   node bot.mjs quality [ID...]   (per-task quality: results, techniques, API cases, lanes, issues)
 *   node bot.mjs status | stop <ID> | reset <ID> [jobPrefix] | retest <ID> [caseNo,...]
 *   node bot.mjs ai show|profiles|profile <name>|set <kind> <spec[,spec]>|unset [kind]|test
 *   node bot.mjs doctor
 * Main stages: plan(Gate 1) > analyze > cases > review-cases > sheet > [GATE2] > execute > review-results(+auth-smoke) > bugs+audit > state > [GATE5]
 * Retest round N: retest-plan > retest-execute > review-results(+auth-smoke) > bugs+audit > state > [gap cases: sheet-gap > GATE2]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { REPO_ROOT } from './lib/env.js';
import { loadAi, resolveChain, resolveEffort, resolveMaxBudgetUsd, buildCommand, describe, binExists, classifyCliStderrRetry } from './lib/ai.js';
import { refreshDaemonProbes } from './lib/adapters.js';
import { startDashboard, readCompanionDiskInfo } from './lib/dashboard.js';
import { advise, logDecision, readTaskEvidence } from './lib/decide.js';
import { readTaskQuality } from './lib/quality.js';
import { readAccount, createAccount } from './lib/admin.js';
import { loadRegistry } from './lib/projects.js';
import { runBackup, backupDue, recordBackup, DEFAULT_BACKUP } from './lib/backup.js';
import { loadUnifiedSchedules, syncSchedulesFromFirestore } from './lib/schedules.js';
import { notifyWindows } from './lib/alerts.js';
import { generateAndSaveWeeklyReport, loadWeeklyReportConfig, shouldAutoUpdateWeeklyReport, syncDiscordChannelForWeek, verifyWeeklyTaskSheets } from './lib/weekly-report.js';
import { readFirebaseDbStatus, checkFirestoreHealth, syncAllToFirestore, pullAllFromFirestore, previewStaleFirestoreData, pruneStaleFirestoreData, queueFirestoreSync, queueFirestoreDelete } from './lib/firebase-db.js';
import { evaluateAutoGate, DEFAULT_AUTO_GATE } from './lib/auto-gate.js';
import { answerQuestion, pendingAnswers, markAnswersApplied, autoResolveQuestions, FILE_OK as Q_FILE_OK } from './lib/questions.js';
import { loadPlaywright, findChromeCdpEndpoint, closeCachedCdp, getWindowsDesktopName } from './lib/pw/browser.js';
import { runPlaywrightScan } from './lib/pw/scan.js';
import { runPlaywrightPlanIntake } from './lib/pw/plan-intake.js';
import { runPlaywrightSheetWrite, runPlaywrightSheetFail, runPlaywrightSheetGap } from './lib/pw/sheet.js';
import { runMinorIssueScanAndPublish, formatMinorIssueTabName } from './lib/pw/minor-issues.js';
import { runPlaywrightDrivePublish, runPlaywrightClose } from './lib/pw/drive.js';
import {
  hasTaskPlaywrightSpec,
  findScriptedTaskCaseNos,
  runZeroTokenPreRunCheck,
  runPlaywrightStorefrontLane,
} from './lib/pw/execute-sf.js';
import { preMergePartCsvs, autoFixCsvMechanical, lintTaskCases } from './lib/pw/cases-tools.js';
import {
  runPlaywrightDocPrep,
  runPlaywrightRenderMermaid,
  runPlaywrightDocPublish,
  runPlaywrightDocVerify,
  prepareDocPublishBundle,
  docItemSlug,
  readDocPartialState,
  readDocDraftFollowups,
} from './lib/pw/doc-tools.js';
import { classifyCardPriority } from './lib/pw/trello.js';
import { runFullDocScan } from './lib/pw/doc-scanner.js';
import { runTaskSpecSuite, clearTaskSpecReport, deleteTaskSpec, isTaskId } from './lib/task-specs.js';
import {
  runUnitTestSuite,
  runApiAutomationSuite,
  runPerfLoadStressSuite,
  runSecurityStaticAndHeadersSuite,
  validateCloudflareSecurityOutputs,
  setSuiteRunningState,
  saveSmokeBaseline,
  clearSmokeBaseline,
  ensureAllMongoTunnels,
  loadAutomationSchedule,
  saveAutomationSchedule,
  shouldRunScheduledAutomation,
} from './lib/automation-suites.js';
import {
  findGapCaseNosFromCsv,
  findRemainingCaseNosFromCsv,
  runZeroTokenReviewResults,
  runZeroTokenStateMerge,
  runZeroTokenApiLaneParallel,
  runZeroTokenAudit,
  buildAuditDraft,
  buildBugDraft,
  buildRetestPreContext,
} from './lib/pw/post-exec-tools.js';
import {
  hasAuthoredTaskSpec,
  verifyTaskSpecCompiles,
  writeTaskScaffoldFiles,
} from './lib/pw/spec-scaffold.js';

const HERE = REPO_ROOT;
const botEntryArgs = (extraArgs: string[]): string[] => {
  const distEntry = path.join(HERE, 'dist', 'bot.js');
  if (fs.existsSync(distEntry)) return [distEntry, ...extraArgs];
  const tsxCli = path.join(HERE, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  return [tsxCli, path.join(HERE, 'bot.ts'), ...extraArgs];
};
const readJson = (p: string, d: any = null): any => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const writeJson = (p: string, o: any): void => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(o, null, 2)); };
const cfg = readJson(path.join(HERE, 'config', 'bot.json'), null);
if (!cfg) { console.error('config/bot.json missing'); process.exit(1); }
if (process.env.PACX_BOT_ROOT) cfg.pacxRoot = process.env.PACX_BOT_ROOT; // test hook
if (process.env.PACX_BOT_AUTHBOT) cfg.authBot = { ...cfg.authBot, root: process.env.PACX_BOT_AUTHBOT }; // test hook
// --project <id> (config/projects.json): another product whose QA repo has the same layout as the PACX repo. Its tasks,
// gates and logs live in projects/<id>/ so task numbers never collide with PACX; the primary project is the default.
const PROJECT_ID = (() => { const i = process.argv.indexOf('--project'); return i > 1 ? process.argv[i + 1] : null; })();
const PROJ = PROJECT_ID ? loadRegistry().projects.find((p) => p.id === PROJECT_ID) : null;
if (PROJECT_ID && !PROJ) { console.error(`unknown project "${PROJECT_ID}" (config/projects.json)`); process.exit(2); }
const OTHER_PROJECT = Boolean(PROJ && !PROJ.primary);
if (OTHER_PROJECT) {
  if (!PROJ.qaRoot) { console.error(`project "${PROJECT_ID}" has no QA folder (qaRoot): set it on the dashboard, section Cấu hình`); process.exit(2); }
  cfg.pacxRoot = PROJ.qaRoot;
  cfg.defaultSite = PROJ.defaultSite || PROJ.sites[0] || cfg.defaultSite;
}
const PACX = cfg.pacxRoot;
// Runtime data (state, gates, logs, generated prompts) lives in the bot folder; PACX_BOT_HOME moves it (the self-tests
// use a temp folder so they can never wipe the real state of running tasks).
const RUN = process.env.PACX_BOT_HOME ? path.resolve(process.env.PACX_BOT_HOME) : OTHER_PROJECT ? path.join(HERE, 'projects', PROJ.id) : HERE;
const DIRS = {
  state: path.join(RUN, 'state'), slots: path.join(RUN, 'state', 'slots'), gates: path.join(RUN, 'gates'),
  logs: path.join(RUN, 'logs'), gen: path.join(RUN, '.generated'), prompts: path.join(HERE, 'prompts'),
};
for (const d of Object.values(DIRS)) fs.mkdirSync(d, { recursive: true });

const argv = process.argv.slice(2);
const [cmd, ...rest] = argv;
const flag = (n: string): string | undefined => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : undefined; };
const VALUE_FLAGS = new Set(['--site', '--from', '--profile', '--ai', '--project', '--card-json', '--scope', '--target', '--mode', '--pipeline', '--url', '--concurrency', '--duration', '--tab', '--flows-mode']);
const positional = rest.filter((a, i) => !a.startsWith('--') && !VALUE_FLAGS.has(rest[i - 1])).map((a) => a.replace(/^#/, ''));
// Zero-token Playwright scripts replace Claude+Chrome for deterministic browser steps (disabled in fake-claude self-tests).
const usePwScripts = (cfg.playwrightScripts?.enabled !== false) && !process.env.PACX_BOT_CLAUDE && process.env.PACX_PW_DISABLE !== '1' && !rest.includes('--no-pw');
const isFastPipeline = () => usePwScripts && (flag('pipeline') || cfg.pipelineMode || 'fast') !== 'full';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const SESSION = `s${process.pid}`;
const log = (id, msg) => {
  const line = `${now()} [${SESSION}] [${id}] ${msg}`;
  console.log(line);
  try { fs.appendFileSync(path.join(DIRS.logs, 'bot.log'), line + '\n'); } catch {}
};
const saigonParts = (d = new Date()) => {
  const t = new Date(d.getTime() + (cfg.watch?.utcOffsetHours ?? 7) * 3600e3);
  return { iso: t.toISOString(), day: t.getUTCDay(), hour: t.getUTCHours() };
};
const saigon = () => { const s = saigonParts().iso; return `${s.slice(0, 10)} ${s.slice(11, 16)}`; };
const stamp = () => saigonParts().iso.slice(0, 16).replace(/\D/g, '');

let ai: any;
try { ai = loadAi(HERE, argv); } catch (e) { console.error(e.message); process.exit(1); }

/** Job kinds: out = writes exactly one output file (Gemini-capable), browser = needs Claude in Chrome (one shared slot). */
const KIND_META: Record<string, { browser?: boolean; out?: boolean; playwright?: boolean }> = {
  scan: { browser: true }, plan: { browser: true }, analyzeWorker: { out: true }, analyzeMerge: {}, casesWorker: { out: true },
  casesMerge: {}, reviewCases: { out: true }, sheet: { browser: true }, execute: { browser: true }, reviewResults: { out: true },
  bug: { out: true }, audit: { out: true }, retestPlan: {}, stateMerge: {},
  executeSf: { playwright: true }, executeApi: {}, specGen: {}, doc: { browser: true }, docDraft: {}, docPublish: { browser: true }, securityAudit: {}, close: { browser: true },
};
const FINISHED = new Set(['WAITING_GATE5', 'DONE', 'CLOSED']);

/* ---------- file semaphores (shared by every bot process / console window) ---------- */
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
function tryTake(file, staleMs) {
  try { fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' }); return true; }
  catch {
    const o = readJson(file, null);
    if (!o || !pidAlive(o.pid) || Date.now() - o.at > staleMs) {
      try { fs.unlinkSync(file); } catch {}
      try { fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' }); return true; } catch {}
    }
    return false;
  }
}
async function acquire(name, count, staleMs) {
  for (;;) {
    for (let i = 0; i < count; i++) {
      const f = path.join(DIRS.slots, `${name}-${i}.lock`);
      if (tryTake(f, staleMs)) return { file: f, index: i };
    }
    await sleep(cfg.pollSeconds * 1000);
  }
}
const release = (h) => { try { fs.unlinkSync(h.file); } catch {} };

/* ---------- task state ---------- */
const stateFile = (id: string) => path.join(DIRS.state, `${id}.json`);
const loadTask = (id: string): any => readJson(stateFile(id), { id, stage: 'new', jobs: {}, history: [] });
const saveTask = (t: any): void => {
  writeJson(stateFile(t.id), t);
  queueFirestoreSync('qa_tasks', String(t.id), t, { runDir: RUN, rootDir: HERE });
};
const taskDir = (id) => path.join(PACX, 'outputs', 'reports', id, 'orchestrator');
const reportDir = (id) => path.join(PACX, 'outputs', 'reports', id);
const gate = (id, n) => path.join(DIRS.gates, `${id}.${n}`);
const hasGate = (id, n) => fs.existsSync(gate(id, n));
const stopFlag = (id) => path.join(DIRS.gates, `${id}.STOP`);

/* ---------- prompts (prompts/<name>.md; _common first, optional extra sections, optional appended text) ---------- */
function render(name: string, vars: Record<string, any>, extras: string[] = [], append = '') {
  const f = (n) => { const p = path.join(DIRS.prompts, `${n}.md`); if (!fs.existsSync(p)) throw new Error(`prompt missing: ${p}`); return fs.readFileSync(p, 'utf8'); };
  // _autonomy = bot-only rules of the unattended run (D-WS-179); the PACX CLAUDE.md stays untouched
  const text = [f('_common'), f('_autonomy'), f(name), ...extras.map(f), append].filter(Boolean).join('\n\n');
  return text.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? `{{${k}}}`);
}

/* ---------- AI job runner ---------- */
const q = (x) => (/\s/.test(x) && !/^".*"$/.test(x) ? `"${x}"` : x);
const killTree = (pid) => spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
const env4child = () => { const e = { ...process.env, PACX_BOT: '1' }; for (const v of ['DISCORD_WEBHOOK_URL', 'TRELLO_KEY', 'TRELLO_TOKEN', 'GH_TOKEN']) delete e[v]; return e; };

function recordAiProbe(provider, patch) {
  try {
    const file = path.join(DIRS.state, 'ai-probe.json');
    const cur = readJson(file, { providers: {} });
    cur.providers ??= {};
    cur.providers[provider] = { ...(cur.providers[provider] || {}), ...patch };
    cur.updatedAt = now();
    writeJson(file, cur);
  } catch {}
}

async function runAttempt(job, agent, prompt, statusFile, timeoutMs) {
  const { id, key } = job;
  const cmdSpec = buildCommand(agent, job, {
    prompt,
    sessionSettings: path.join(HERE, cfg.sessionSettings),
    mcpEmptyConfig: path.join(HERE, 'config', 'mcp-empty.json'),
    effort: resolveEffort(ai, job),
    maxBudgetUsd: resolveMaxBudgetUsd(ai, job),
  });
  const outDir = path.join(DIRS.logs, id); fs.mkdirSync(outDir, { recursive: true });
  const tag = `${key}.${agent.provider}`;
  const transcript = fs.createWriteStream(path.join(outDir, `${tag}.jsonl`));
  const errLog = fs.createWriteStream(path.join(outDir, `${tag}.err.txt`));
  fs.writeFileSync(path.join(DIRS.gen, `${id}.${tag}.prompt.md`), cmdSpec.prompt);

  // one command string: claude.exe and npm .cmd shims (gemini) both resolve through the shell
  const child = spawn([q(cmdSpec.bin), ...cmdSpec.args].join(' '), { cwd: PACX, env: env4child(), shell: true, windowsHide: true });
  const t1 = loadTask(id); // no await between load and save: parallel jobs share this file
  t1.jobs[key] = { status: 'RUNNING', startedAt: now(), ai: `${agent.provider}:${agent.model}`, pid: child.pid, botPid: process.pid, slot: job.slotLabel || '-' };
  t1.stage = key; saveTask(t1);
  log(id, `start ${key} ai=${agent.provider}:${agent.model} pid=${child.pid} slot=${job.slotLabel || '-'}`);
  let captured = '';
  let stdoutTail = '';
  let quotaHits = 0;
  let overloadHits = 0;
  let quotaAborted = '';
  let lastStderrHitAt = 0;
  child.stdout.on('data', (d) => {
    const chunk = String(d);
    if (cmdSpec.captureStdout) captured += chunk;
    stdoutTail = (stdoutTail + chunk).slice(-2048);
  });
  child.stderr.on('data', (d) => {
    const chunk = String(d);
    const hit = classifyCliStderrRetry(chunk);
    if (!hit) return;
    const nowMs = Date.now();
    if (nowMs - lastStderrHitAt < 2000) return; // coalesce multi-chunk error frames from the same retry attempt
    lastStderrHitAt = nowMs;
    if (hit.kind === 'quota') {
      quotaHits++;
      if (quotaHits >= 2 && !quotaAborted) {
        quotaAborted = hit.detail;
        log(id, `${key}: aborting ${agent.provider}:${agent.model} after ${quotaHits} quota retries (${quotaAborted})`);
        killTree(child.pid);
      }
    } else if (hit.kind === 'overload') {
      overloadHits++;
      if (overloadHits >= 4 && !quotaAborted) {
        quotaAborted = hit.detail;
        log(id, `${key}: aborting ${agent.provider}:${agent.model} after ${overloadHits} 503 retries`);
        killTree(child.pid);
      }
    }
  });
  child.stdout.pipe(transcript); child.stderr.pipe(errLog);
  child.stdin.end(cmdSpec.prompt);
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; killTree(child.pid); }, timeoutMs);
  const watch = setInterval(() => { if (fs.existsSync(stopFlag(id))) killTree(child.pid); }, 2000);
  const code = await new Promise((r) => child.on('close', r));
  clearTimeout(timer); clearInterval(watch); transcript.end(); errLog.end();

  if (quotaAborted) {
    const msg = `${quotaAborted} — đổi model khác hoặc giảm kích thước context`;
    recordAiProbe(agent.provider, { ok: false, exit: code ?? 1, model: agent.model, error: msg.slice(0, 240), at: now() });
    return `BLOCKED: ${agent.provider} ${msg}`;
  }

  if (cmdSpec.captureStdout && code === 0 && !timedOut && !fs.existsSync(stopFlag(id)) && captured.trim()) {
    const body = captured.trim();
    if (/^BLOCKED:/.test(body)) fs.writeFileSync(statusFile, body.split(/\r?\n/)[0] + '\n');
    else { fs.mkdirSync(path.dirname(job.out), { recursive: true }); fs.writeFileSync(job.out, body + '\n'); fs.writeFileSync(statusFile, 'DONE\n'); }
  }
  if (fs.existsSync(statusFile)) {
    const stText = fs.readFileSync(statusFile, 'utf8').trim().split(/\r?\n/)[0];
    if (stText === 'DONE') recordAiProbe(agent.provider, { ok: true, model: agent.model, error: null, at: now() });
    return stText;
  }
  if (timedOut) return `FAILED: timeout ${job.timeoutMin} min`;
  if (fs.existsSync(stopFlag(id))) return 'STOPPED';
  let errHint = '';
  if (code !== 0) {
    const rawErr = (() => { try { return fs.readFileSync(path.join(outDir, `${tag}.err.txt`), 'utf8').trim().split(/\r?\n/).slice(-3).join(' | '); } catch { return ''; } })();
    errHint = agent.provider === 'claude'
      ? extractClaudeFailureDetail(path.join(outDir, `${tag}.jsonl`), rawErr, stdoutTail)
      : (rawErr || stdoutTail.trim().split(/\r?\n/).slice(-3).join(' | '));
    if (errHint) log(id, `${key}: ${agent.provider}:${agent.model} exit ${code}: ${errHint.slice(0, 240)}`);
    recordAiProbe(agent.provider, { ok: false, exit: code, model: agent.model, error: (errHint || `exit ${code}`).slice(0, 240), at: now() });
    if (/rate_limit|hit your .*limit/i.test(errHint || '')) {
      return `BLOCKED: ${agent.provider} rate limit (${errHint.replace(/^rate_limit:\s*/i, '').slice(0, 160)})`;
    }
  }
  return code !== 0 ? `FAILED: ${agent.provider} exit ${code}` : 'FAILED: no status file written';
}

/** Adds the cost/tokens of the last claude attempt (stream-json "result" line) to the task state. Gemini reports none. */

function extractClaudeFailureDetail(transcriptPath, errText, stdoutTail) {
  try {
    const lines = fs.readFileSync(transcriptPath, 'utf8').trim().split(/\r?\n/).reverse();
    for (const ln of lines) {
      try {
        const o = JSON.parse(ln);
        if (o?.type === 'result' && typeof o.result === 'string' && o.result.trim()) return o.result.trim();
        if (o?.error === 'rate_limit' && Array.isArray(o.message?.content)) {
          const txt = o.message.content.map((c) => c?.text || '').join(' ').trim();
          if (txt) return `rate_limit: ${txt}`;
        }
      } catch {}
    }
  } catch {}
  return errText || stdoutTail.trim().split(/\r?\n/).slice(-3).join(' | ');
}
function recordCost(id, key, agent) {
  if (agent.provider !== 'claude') return;
  try {
    const lines = fs.readFileSync(path.join(DIRS.logs, id, `${key}.claude.jsonl`), 'utf8').trim().split(/\r?\n/).reverse();
    const res = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((o) => o && o.type === 'result');
    if (!res) return;
    const usd = Number(res.total_cost_usd ?? res.cost_usd ?? 0) || 0;
    const u = res.usage || {};
    const tokens = (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
    const t = loadTask(id);
    t.cost = t.cost || { usd: 0, tokens: 0, byKind: {} };
    t.cost.usd = +(t.cost.usd + usd).toFixed(4);
    t.cost.tokens += tokens;
    t.cost.byKind[key.replace(/^(r|g)\d+-/, '').replace(/-.+$/, '')] = +(((t.cost.byKind[key.replace(/^(r|g)\d+-/, '').replace(/-.+$/, '')] || 0) + usd).toFixed(4));
    saveTask(t);
  } catch {}
}

function finishJob(id: string, key: string, status: string, extra: Record<string, any> | null = null) {
  const t2 = loadTask(id);
  t2.jobs[key] = { ...t2.jobs[key], status: status.startsWith('DONE') ? 'DONE' : status, ...(extra || {}), endedAt: now() };
  saveTask(t2);
  log(id, `end ${key} -> ${status}`);
  return { status: status.startsWith('DONE') ? 'DONE' : status };
}

/**
 * job = { id, site, key, template, kind, timeoutMin, browser, out?, vars, extras?, append? }
 * Result protocol: <TASK_DIR>/<key>.status = DONE | BLOCKED: .. | NEED_LOGIN: .. | NEED_HUMAN: ..
 * The AI chain is tried in order; only FAILED falls through to the next agent (BLOCKED/NEED_* are real answers).
 */
async function runJob(job: any): Promise<any> {
  const { id, key } = job;
  const sdir = job.statusDir || taskDir(id);
  const statusFile = path.join(sdir, `${key}.status`);
  if (fs.existsSync(statusFile) && fs.readFileSync(statusFile, 'utf8').trim() === 'DONE') { log(id, `skip ${key} (already DONE)`); return { status: 'DONE' }; }
  if (fs.existsSync(stopFlag(id))) return { status: 'STOPPED' };
  fs.mkdirSync(sdir, { recursive: true });

  const timeoutMs = job.timeoutMin * 60e3;
  const t0 = loadTask(id); t0.jobs[key] = { status: 'QUEUED', queuedAt: now() }; saveTask(t0); // visible on the dashboard while waiting for a slot
  const sess = await acquire('session', cfg.maxParallelSessions, timeoutMs + 600e3);
  const browser = job.browser ? await acquire('browser', cfg.browserSlots, timeoutMs + 600e3) : null;
  const pw = job.playwright ? await acquire('playwright', cfg.playwrightLane?.slots || 1, timeoutMs + 600e3) : null;
  job.slotLabel = [`session-${sess.index}`, browser && `browser-${browser.index}`, pw && `playwright-${pw.index}`].filter(Boolean).join(',');
  try {
    const authCliPath = path.join(cfg.authBot?.root || 'S:\\work-space\\pacx-auth-bot', cfg.authBot?.cli || 'dist/cli.js');
    const prompt = render(job.template, { AUTHBOT_CLI: authCliPath, ...job.vars, ID: id, KEY: key, STATUS_FILE: statusFile, TASK_DIR: taskDir(id), SITE: job.site, BOT: HERE }, job.extras, job.append);
    const chain: any[] = resolveChain(ai, job, (m: any) => log(id, m));
    let status = 'FAILED: no agent';
    let authRecovered = false;
    const failedAgents: string[] = [];
    for (const agent of chain) {
      // one retry of the same agent for transient failures (CLI crash, no status file); never for timeouts
      for (let attempt = 1; attempt <= 2; attempt++) {
        if (fs.existsSync(stopFlag(id))) { status = 'STOPPED'; break; }
        try { fs.unlinkSync(statusFile); } catch {}
        status = await runAttempt(job, agent, prompt, statusFile, timeoutMs);
        recordCost(id, key, agent);
        // Auto-delegate NEED_LOGIN limits to pacx-auth-bot CLI once per job when available
        if (status.startsWith('NEED_LOGIN') && !authRecovered && attempt === 1) {
          authRecovered = true;
          const rec = await delegateAuthBotRecovery(job, status);
          if (rec.recovered) {
            log(id, `${key}: pacx-auth-bot recovered login/credentials -> retrying Claude job`);
            try { fs.unlinkSync(statusFile); } catch {}
            status = await runAttempt(job, agent, prompt, statusFile, timeoutMs);
            recordCost(id, key, agent);
          } else if (rec.blockedReason) {
            status = `BLOCKED: ${rec.blockedReason}`;
            fs.writeFileSync(statusFile, status + '\n');
          }
        }
        // retry only the last agent of the chain; earlier agents fall through to the next one immediately
        if (!status.startsWith('FAILED') || /timeout/.test(status) || attempt === 2 || agent !== chain.at(-1)) break;
        log(id, `${key}: ${agent.provider}:${agent.model} -> ${status}, retrying once in 30 s`);
        await sleep(30e3);
      }
      if (!status.startsWith('FAILED')) break;
      if (agent !== chain.at(-1)) failedAgents.push(`${agent.provider}:${agent.model} (${status})`);
      log(id, `${key}: ${agent.provider}:${agent.model} -> ${status}${agent !== chain.at(-1) ? ', trying next agent' : ''}`);
    }
    return finishJob(id, key, status, failedAgents.length ? { fallbackFrom: failedAgents.join('; ') } : null);
  } finally { if (pw) release(pw); if (browser) release(browser); release(sess); }
}

/**
 * Non-AI job: one pacx-auth-bot CLI call (its own Playwright browser). Exit 0 = PASS, 1 = some FAIL (a finding, not a
 * job failure), 2 = BLOCKED (e.g. no VPN), else FAILED. The JSON goes to outFile when given.
 */
async function runCliJob(id: string, key: string, cliArgs: string[], { outFile, timeoutMin = 30, playwright = false }: { outFile?: string; timeoutMin?: number; playwright?: boolean } = {}): Promise<any> {
  const statusFile = path.join(taskDir(id), `${key}.status`);
  if (fs.existsSync(statusFile) && fs.readFileSync(statusFile, 'utf8').trim() === 'DONE') { log(id, `skip ${key} (already DONE)`); return { status: 'DONE' }; }
  fs.mkdirSync(taskDir(id), { recursive: true });
  const A = cfg.authBot || {};
  const cli = path.join(A.root || '', A.cli || 'dist/cli.js');
  if (!fs.existsSync(cli)) { fs.writeFileSync(statusFile, `BLOCKED: pacx-auth-bot CLI not built (${cli})\n`); return finishJob(id, key, 'BLOCKED: pacx-auth-bot CLI not built'); }
  const sess = await acquire('session', cfg.maxParallelSessions, (timeoutMin + 10) * 60e3);
  const pw = playwright ? await acquire('playwright', cfg.playwrightLane?.slots || 1, (timeoutMin + 10) * 60e3) : null;
  try {
    const child = spawn(process.execPath, [cli, ...cliArgs], { cwd: A.root, env: env4child(), windowsHide: true });
    const t1 = loadTask(id);
    t1.jobs[key] = { status: 'RUNNING', startedAt: now(), ai: 'pacx-auth-bot CLI', pid: child.pid, botPid: process.pid, slot: [`session-${sess.index}`, pw && `playwright-${pw.index}`].filter(Boolean).join(',') };
    saveTask(t1);
    log(id, `start ${key} (pacx-auth-bot ${cliArgs.join(' ')}) pid=${child.pid}`);
    let out = '', err = '';
    child.stdout.on('data', (d) => (out += d)); child.stderr.on('data', (d) => (err += d));
    const timer = setTimeout(() => killTree(child.pid), timeoutMin * 60e3);
    const code = await new Promise((r) => child.on('close', r));
    clearTimeout(timer);
    let json: any = {}; try { json = JSON.parse(out); } catch {}
    if (outFile) { fs.mkdirSync(path.dirname(outFile), { recursive: true }); fs.writeFileSync(outFile, out.trim() || JSON.stringify({ error: err.trim().split(/\r?\n/).slice(-3).join(' ') })); }
    const status = code === 0 || code === 1 ? 'DONE' : code === 2 ? `BLOCKED: ${json.reason || 'auth-bot blocked'}` : `FAILED: auth-bot exit ${code}`;
    fs.writeFileSync(statusFile, status + '\n');
    return finishJob(id, key, status);
  } finally { if (pw) release(pw); release(sess); }
}
const runAuthSmoke = (id, site, key) => {
  const targetSites = String(site || cfg.defaultSite).split(/[\s,]+/).filter(Boolean);
  const siteArg = targetSites.length === 4 ? 'all' : targetSites.length === 1 ? targetSites[0] : targetSites.join(',');
  return runCliJob(id, key,
    ['smoke', '--site', siteArg, '--flows', cfg.authBot?.smokeFlows || 'login', '--task', id, '--json'],
    { outFile: path.join(reportDir(id), 'auth-smoke.json'), timeoutMin: cfg.timeoutMinutes.authSmoke * (targetSites.length > 1 ? 2 : 1) });
};

/**
 * Zero-token Playwright job runner: acquires slots, updates state/<ID>.json (0 USD, 0 AI tokens),
 * runs `fn({ statusFile, sdir })`, and records DONE / BLOCKED / NEED_HUMAN cleanly.
 */
async function runZeroTokenJob(id: string, key: string, fn: (ctx: { statusFile: string; sdir: string }) => any, { statusDir, browser = false, playwright = false, timeoutMin = 20, label = 'playwright (0 tokens)' }: { statusDir?: string; browser?: boolean; playwright?: boolean; timeoutMin?: number; label?: string } = {}): Promise<any> {
  const sdir = statusDir || taskDir(id);
  const statusFile = path.join(sdir, `${key}.status`);
  if (fs.existsSync(statusFile) && fs.readFileSync(statusFile, 'utf8').trim() === 'DONE') { log(id, `skip ${key} (already DONE)`); return { status: 'DONE' }; }
  if (fs.existsSync(stopFlag(id))) return { status: 'STOPPED' };
  fs.mkdirSync(sdir, { recursive: true });

  const timeoutMs = timeoutMin * 60e3;
  const t0 = loadTask(id); t0.jobs[key] = { status: 'QUEUED', queuedAt: now() }; saveTask(t0);
  const sess = await acquire('session', cfg.maxParallelSessions, timeoutMs + 600e3);
  const br = browser ? await acquire('browser', cfg.browserSlots, timeoutMs + 600e3) : null;
  const pw = playwright ? await acquire('playwright', cfg.playwrightLane?.slots || 1, timeoutMs + 600e3) : null;
  const slotLabel = [`session-${sess.index}`, br && `browser-${br.index}`, pw && `playwright-${pw.index}`].filter(Boolean).join(',');
  try {
    try { fs.unlinkSync(statusFile); } catch {}
    const t1 = loadTask(id);
    t1.jobs[key] = { status: 'RUNNING', startedAt: now(), ai: label, pid: process.pid, botPid: process.pid, slot: slotLabel };
    t1.stage = key; saveTask(t1);
    log(id, `start ${key} ai=${label} slot=${slotLabel}`);
    const res = await fn({ statusFile, sdir });
    const status = fs.existsSync(statusFile)
      ? fs.readFileSync(statusFile, 'utf8').trim().split(/\r?\n/)[0]
      : (res?.status || 'FAILED: no status file written');
    return { ...res, ...finishJob(id, key, status) };
  } catch (err) {
    const status = `FAILED: ${String(err?.message || err).split(/\r?\n/)[0].slice(0, 220)}`;
    fs.writeFileSync(statusFile, status + '\n');
    return finishJob(id, key, status);
  } finally {
    if (pw) release(pw);
    if (br) release(br);
    release(sess);
  }
}

const STAGING_PROBE_URLS: Record<string, string> = {
  SG: 'https://www.sg.net/pacx/',
  MY: 'https://my-pacx.sg.net/',
  TH: 'https://th-pacx.sg.net/',
  PH: 'http://ph-pacx.sg.net/pacx/',
};

async function probeStagingReachable(siteKey = 'SG') {
  const url = STAGING_PROBE_URLS[String(siteKey || 'SG').toUpperCase()] || STAGING_PROBE_URLS.SG;
  try {
    const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(4500), redirect: 'manual' });
    return res.status !== 401 && res.status !== 403 && res.status < 500;
  } catch {
    return false;
  }
}

function clearPreflightCache(siteKey?: string) {
  const cacheDir = path.join(DIRS.state, 'cache');
  if (!fs.existsSync(cacheDir)) return 0;
  let cleared = 0;
  for (const f of fs.readdirSync(cacheDir)) {
    if (!/^preflight-.*\.json$/.test(f)) continue;
    if (siteKey && f !== `preflight-${siteKey}.json`) continue;
    try { fs.unlinkSync(path.join(cacheDir, f)); cleared++; } catch {}
  }
  return cleared;
}

/**
 * When Claude hits NEED_LOGIN or auth/profile limits, delegates sign-in (with remembered passwords + 2FA vault)
 * directly to pacx-auth-bot CLI so Claude can retry cleanly without waiting for Hugo.
 */
async function delegateAuthBotRecovery(job, statusLine) {
  const A = cfg.authBot || {};
  const cli = path.join(A.root || '', A.cli || 'dist/cli.js');
  if (!fs.existsSync(cli)) return { recovered: false };
  const targetSites = String(job.site || cfg.defaultSite).split(/[\s,]+/).filter(Boolean);
  const s = targetSites[0] || cfg.defaultSite || 'SG';
  const reason = String(statusLine || '').toLowerCase();
  const isPlaywright = Boolean(job.playwright) || /playwright|signin/i.test(job.key);
  let args;
  if (isPlaywright && job.vars?.PW_PROFILE) {
    args = ['signin', '--site', s, '--profile', job.vars.PW_PROFILE, '--json'];
  } else {
    const flows = reason.includes('portal') || reason.includes('admin')
      ? 'login-portal'
      : reason.includes('corp')
        ? 'login-corporate,login-portal'
        : 'login-storefront,login-portal';
    args = ['smoke', '--site', s, '--flows', flows, '--task', String(job.id), '--json'];
  }
  log(job.id, `auto-delegating NEED_LOGIN (${job.key}) to pacx-auth-bot: ${args.join(' ')}`);
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd: A.root,
    env: env4child(),
    encoding: 'utf8',
    timeout: 180e3,
    windowsHide: true,
  });
  let doc: any = null;
  try { doc = JSON.parse(r.stdout || '{}'); } catch {}
  if (r.status === 0 || doc?.overall === 'PASS') return { recovered: true };
  if (r.status === 2 || doc?.overall === 'BLOCKED') {
    return { recovered: false, blockedReason: doc?.reason || doc?.results?.[0]?.reason || 'pacx-auth-bot blocked (VPN?)' };
  }
  return { recovered: false };
}

/**
 * Preflight before a browser execution job: one quick pacx-auth-bot CLI login on the site (~20 s when staging is down).
 * BLOCKED (staging unreachable, e.g. no VPN) stops the task before a 150-minute job starts.
 * Smoke gate (Hugo 2026-11-14): a sign-in FAIL on the site means staging itself is broken, so the task is parked as BLOCKED
 * (resumed by bot auto / watch once the site is green) instead of recording false FAILs. Exception: a task that touches
 * auth / payment, where that failure is what it tests: then the FAIL is only logged and the execute job reports it. Cached per site for 15 minutes across all bot processes — and auto-cleared
 * immediately if a fast HTTPS probe confirms VPN has just come back online.
 */
function authBotDataUpdatedAfter(ts) {
  const root = cfg.authBot?.root;
  if (!root || !ts) return false;
  for (const name of ['test-accounts.json', 'accounts.json', 'account-credentials.json']) {
    try {
      const mtime = fs.statSync(path.join(root, 'data', name)).mtimeMs;
      if (mtime > ts) return true;
    } catch {}
  }
  return false;
}

async function preflight(id, site) {
  const targetSites = String(site || cfg.defaultSite).split(/[\s,]+/).filter(Boolean);
  for (const s of targetSites) {
    const cache = path.join(DIRS.state, 'cache', `preflight-${s}.json`);
    const c = readJson(cache, null);
    if (c && Date.now() - c.at < 15 * 60e3) {
      if ((c.overall === 'BLOCKED' || c.loginFail) && authBotDataUpdatedAfter(c.at)) {
        log(id, `preflight ${s}: auth-bot data updated -> clearing stale preflight cache`);
        clearPreflightCache(s);
      } else if (c.overall === 'BLOCKED') {
        const upNow = await probeStagingReachable(s);
        if (upNow) {
          log(id, `preflight ${s}: VPN/staging reachable now -> clearing stale BLOCKED cache`);
          clearPreflightCache(s);
        } else {
          throw new Halt('BLOCKED', `preflight ${s}: ${c.reason} (cached ${Math.round((Date.now() - c.at) / 60e3)} min ago)`);
        }
      } else if (c.loginFail && !planOf(id)?.touchesAuthPayment) {
        throw new Halt('BLOCKED', `smoke gate ${s}: sign-in FAIL on staging (${c.reason}); the task resumes when the site is green (cached ${Math.round((Date.now() - c.at) / 60e3)} min ago)`);
      } else {
        continue;
      }
    }
    const A = cfg.authBot || {};
    const cli = path.join(A.root || '', A.cli || 'dist/cli.js');
    if (!fs.existsSync(cli)) { log(id, `preflight skipped: ${cli} missing`); continue; }
    log(id, `preflight ${s}: pacx-auth-bot login-storefront`);
    const r = spawnSync(process.execPath, [cli, 'login-storefront', '--site', s, '--json'], { cwd: A.root, env: env4child(), encoding: 'utf8', timeout: 180e3, windowsHide: true });
    let doc: any = null; try { doc = JSON.parse(r.stdout); } catch {}
    const res = { at: Date.now(), overall: doc?.overall || (r.status === 2 ? 'BLOCKED' : 'UNKNOWN'), reason: doc?.reason || doc?.results?.[0]?.reason || `exit ${r.status}`,
      loginFail: (doc?.results || []).some((x: any) => x.flow === 'login-storefront' && x.status === 'FAIL') };
    writeJson(cache, res);
    log(id, `preflight ${s}: ${res.overall} ${res.reason}`);
    if (res.overall === 'BLOCKED') throw new Halt('BLOCKED', `preflight ${s}: ${res.reason}`);
    if (res.loginFail && !planOf(id)?.touchesAuthPayment)
      throw new Halt('BLOCKED', `smoke gate ${s}: sign-in FAIL on staging (${res.reason}); the task resumes when the site is green`);
  }
}

/* ---------- PACX LOCK (CLAUDE.md section 4) around shared-file writes ---------- */
const lockPath = () => path.join(PACX, 'outputs', 'reports', '_workspace', 'LOCK');
function readPacxLock() {
  const line = (fs.existsSync(lockPath()) ? fs.readFileSync(lockPath(), 'utf8') : 'FREE | - | - | -').trim();
  const [st, holder, time, note = ''] = line.split('|').map((s) => s.trim());
  const ageMin = (Date.now() - Date.parse(`${(time || '').replace(' ', 'T')}:00+07:00`)) / 60e3;
  const stale = st === 'HELD' && (Number.isNaN(ageMin) || ageMin > cfg.pacxLockStaleMinutes);
  return { line, held: st === 'HELD', stale, holder, time, byBot: note.startsWith('bot ') };
}
async function withPacxLock(id, note, fn) {
  const w = await acquire('writer', 1, 30 * 60e3);
  const deadline = Date.now() + cfg.pacxLockWaitMinutes * 60e3;
  try {
    for (;;) {
      const L = readPacxLock();
      if (!L.held || L.stale) { if (L.stale) log(id, `PACX LOCK stale (${L.line}), recovering`); break; }
      if (Date.now() > deadline) throw new Error(`PACX LOCK held by ${L.holder} since ${L.time}`);
      await sleep(cfg.pollSeconds * 5000);
    }
    fs.writeFileSync(lockPath(), `HELD | Claude | ${saigon()} | bot ${note} #${id}\n`);
    try { return await fn(); } finally { fs.writeFileSync(lockPath(), `FREE | Claude | ${saigon()} | -\n`); }
  } finally { release(w); }
}

/* ---------- building blocks ---------- */
const T = cfg.timeoutMinutes;
const J = (id: string, site: string, key: string, template: string, kind: string, extra: Record<string, any> = {}): any => ({
  id, site, key, template, kind, fastMode: isFastPipeline(), timeoutMin: T[kind] ?? 30, browser: Boolean(KIND_META[kind]?.browser), playwright: Boolean(KIND_META[kind]?.playwright), vars: {}, ...extra,
});
const allDone = (rs: any[]) => rs.every((r) => r.status === 'DONE');
const firstBad = (rs: any[]) => rs.find((r) => r.status !== 'DONE')?.status;
class Halt extends Error { state: string; constructor(state: string, why: string) { super(why); this.state = state; } }
const need = (r: any, state = 'FAILED'): void => {
  if (r.status === 'DONE') return;
  const s = r.status;
  throw new Halt(s.startsWith('NEED_LOGIN') ? 'NEED_LOGIN' : s.startsWith('NEED_HUMAN') ? 'NEED_HUMAN' : s.startsWith('BLOCKED') ? 'BLOCKED' : state, s);
};
const verdictOf = (file) => { try { return /^\s*VERDICT:\s*PASS\b/i.test(fs.readFileSync(file, 'utf8')) ? 'PASS' : 'FAIL'; } catch { return 'MISSING'; } };
const planOf = (id) => readJson(path.join(taskDir(id), 'plan.json'), null);
const isDone = (id, key) => { try { return fs.readFileSync(path.join(taskDir(id), `${key}.status`), 'utf8').trim() === 'DONE'; } catch { return false; } };

/** Zero-token Playwright Sheet helper with automatic Chrome AI fallback (parity with doc-pw-publish). */
const sheetAiFallbackEnabled = () => cfg.playwrightScripts?.allowSheetAiFallback !== false;

function combineGoogleFallbackFailure(id, key, pwReason, aiRes) {
  if (aiRes.status === 'DONE') return aiRes;
  const authGap = /sign-in|view-only|chỉ xem|đăng nhập/i.test(pwReason || '');
  const msg = authGap
    ? `NEED_LOGIN: Google chưa đăng nhập ở Chrome PACX-QA (:9222) và Chrome AI fallback (${aiRes.status}) — bấm "Mở Chrome PACX-QA (:9222)" đăng nhập Google rồi Chạy lại (0 token)`
    : aiRes.status;
  if (authGap) {
    const sf = path.join(taskDir(id), `${key}.status`);
    try { fs.writeFileSync(sf, msg + '\n'); } catch {}
    return finishJob(id, key, msg);
  }
  return aiRes;
}

async function runSheetStepWithFallback(id: string, site: string, { key, template, vars = {}, pwFn, timeoutMin = T.sheet || 30, throwOnFail = true }: { key: string; template: string; vars?: Record<string, any>; pwFn: (statusFile: string, allowAiFallback: boolean) => Promise<any>; timeoutMin?: number; throwOnFail?: boolean }): Promise<any> {
  if (!usePwScripts) {
    const r = await runJob(J(id, site, key, template, 'sheet', { vars }));
    if (throwOnFail) need(r);
    return r;
  }
  const pwRes = await runZeroTokenJob(id, key, ({ statusFile }) =>
    pwFn(statusFile, sheetAiFallbackEnabled()),
  { browser: true, timeoutMin });
  if (pwRes.fallbackAi) {
    log(id, `${key}: Playwright 0-token unavailable (${pwRes.reason || 'Google login/edit access missing'}) -> falling back to Chrome AI`);
    let aiRes = await runJob(J(id, site, key, template, 'sheet', { vars }));
    aiRes = combineGoogleFallbackFailure(id, key, pwRes.reason, aiRes);
    if (throwOnFail) need(aiRes);
    return aiRes;
  }
  if (throwOnFail) need(pwRes);
  return pwRes;
}

/** Zero-token Playwright Drive/Sheet publish with automatic Chrome AI fallback when Playwright lacks Google edit access. */
async function runDrivePublishWithFallback({
  id, site, td, pubJobKey = 'execute-publish',
  sfCases = [], apiCases = [], adminCases = [],
  sfSummaryFile = 'execution-playwright.md', adminSummaryFile = 'execution-admin.md',
  reportMdName = 'execution.md', defaultNote = 'Playwright lane', adminNote = 'Chrome / Admin lane', vars = {},
}: {
  id: string; site: string; td: string; pubJobKey?: string;
  sfCases?: any[]; apiCases?: any[]; adminCases?: any[];
  sfSummaryFile?: string; adminSummaryFile?: string;
  reportMdName?: string; defaultNote?: string; adminNote?: string; vars?: Record<string, any>;
}): Promise<void> {
  const pwPub = await runZeroTokenJob(id, pubJobKey, ({ statusFile }) =>
    runPlaywrightDrivePublish({
      id, pacxRoot: PACX, taskDir: td, reportDir: reportDir(id), runDir: RUN,
      sfCases, apiCases, adminCases, sfSummaryFile, adminSummaryFile, reportMdName, defaultNote, adminNote,
      statusFile, authBotRoot: cfg.authBot?.root, allowAiFallback: sheetAiFallbackEnabled(),
    }), { browser: true, timeoutMin: T.execute || 30 });
  if (pwPub.fallbackAi) {
    log(id, `${pubJobKey}: Playwright 0-token unavailable (${pwPub.reason || 'Google login/edit access missing'}) -> falling back to Chrome AI`);
    const extraNotes = [
      apiCases.length ? `Also publish API cases ${apiCases.join(', ')} from \`outputs/reports/{{ID}}/execution-api.md\` and \`{{TASK_DIR}}\\fails-api.json\`: upload each \`outputs/evidence/{{ID}}/<No> (<n>) api.json\` to Drive \`#{{ID}}\` as the Proof, Browser/Device \`API (pacx-auth-bot cli api)\`, Note starts \`API lane\`. Merge fails-api into fails.json.` : '',
      adminCases.length ? `Also publish Admin/Chrome cases ${adminCases.join(', ')} from \`outputs/reports/{{ID}}/${adminSummaryFile}\` and \`{{TASK_DIR}}\\fails-admin.json\`: upload captures to Drive \`#{{ID}}\`, create Proof links, update Sheet rows.` : '',
    ].filter(Boolean).join('\n');
    let aiRes = await runJob(J(id, site, pubJobKey, 'execute-publish', 'execute', {
      vars: { SF_CASES: sfCases.join(', ') || '-', API_CASES: apiCases.join(', ') || '-', ...vars },
      append: extraNotes ? `## API / Admin lane publish notes (takes precedence where it applies)\n${extraNotes}\nWhen there is no Storefront case, skip every Storefront step.` : undefined,
    }));
    aiRes = combineGoogleFallbackFailure(id, pubJobKey, pwPub.reason, aiRes);
    need(aiRes);
    return;
  }
  need(pwPub);
}

/** Independent case review with one fix round by the writer (pipeline-rules section 10); a second FAIL halts. */
async function reviewCases(id: string, site: string) {
  const out = path.join(reportDir(id), 'review-cases.md');
  const td = taskDir(id);
  const csvPath = path.join(PACX, 'project', 'test-cases', `${id}.csv`);
  const prepFix: any = !isDone(id, 'review-cases') && !hasGate(id, 'review.accepted') && fs.existsSync(csvPath)
    ? autoFixCsvMechanical({ pacxRoot: PACX, id, taskDir: td, reportDir: reportDir(id) })
    : null;
  if (prepFix?.fixed) log(id, `0-token csv-lint pre-review: ${prepFix.totalRows} rows, ${prepFix.errors.length} err, ${prepFix.warnings.length} warn`);
  need(await runJob(J(id, site, 'review-cases', 'review-cases', 'reviewCases', { out })));
  if (verdictOf(out) === 'PASS' || hasGate(id, 'review.accepted')) return;
  fs.copyFileSync(out, path.join(reportDir(id), 'review-cases-1.md'));
  log(id, 'review-cases FAIL -> one fix round');
  need(await runJob(J(id, site, 'cases-merge-fix', 'cases-merge', 'casesMerge', {
    vars: { PART_KEYS: cfg.casePartitions.map((p: any) => p.key).join(', ') },
    append: `## Fix round (takes precedence)\nThe independent review failed. Apply ONLY the items in \`## Fix list\` of \`outputs/reports/${id}/review-cases-1.md\` to \`project/test-cases/${id}.csv\`, \`outputs/reports/${id}/plan.md\`, and \`{{TASK_DIR}}/lanes.json\`.\nIMPORTANT (token economy): Do NOT edit CSV rows one-by-one with 50 Edit calls. Write ONE compact JSON patch file \`{{TASK_DIR}}/fix-patch.json\` (\`{"remove":[no],"update":{"59":{"expected":"...","note":"..."}},"add":[{"processName":"Backend Function","description":"Validate ...","scenario":"...","expected":"The API should return ...","severity":"High","browser":"API (pacx-auth-bot)","note":"...","lane":"api"}]}\`) and run \`node S:/work-space/pacx-qa-workspace/tools/csv-tool.mjs apply-patch ${id} "{{TASK_DIR}}/fix-patch.json"\` — it updates CSV, re-sorts Backend before Frontend, renumbers 1..N, syncs lanes.json, and runs lint in ONE call.`,
  })));
  const postFix: any = fs.existsSync(csvPath) ? autoFixCsvMechanical({ pacxRoot: PACX, id, taskDir: td, reportDir: reportDir(id) }) : null;
  if (postFix?.fixed) log(id, `0-token csv-lint post-fix: ${postFix.totalRows} rows, ${postFix.errors.length} err`);
  need(await runJob(J(id, site, 'review-cases-2', 'review-cases', 'reviewCases', { out })));
  if (verdictOf(out) !== 'PASS') throw new Halt('REVIEW_FAILED', `Case review failed twice: outputs/reports/${id}/review-cases.md. Fix or accept: node bot.mjs approve ${id} review`);
}

/** Runs state-merge deterministically (0 tokens) when usePwScripts is enabled, else via AI job. */
async function runStateMergeStage(id: string, site: string, { key = '', statusDir, isCloseOut = false, append }: { key?: string; statusDir?: string; isCloseOut?: boolean; append?: string } = {}) {
  const lockNote = isCloseOut ? 'close-out' : 'state-merge';
  return need(await withPacxLock(id, lockNote, () => (
    usePwScripts
      ? runZeroTokenJob(id, key, ({ statusFile }) =>
          runZeroTokenStateMerge({ id, site, pacxRoot: PACX, taskDir: taskDir(id), reportDir: reportDir(id), statusFile, isCloseOut }),
          { statusDir, label: 'node (0 tokens)', timeoutMin: T.stateMerge || 20 })
      : runJob(J(id, site, key, 'state-merge', 'stateMerge', { statusDir, append }))
  )));
}

/** Results review (+ auth/payment smoke when the task touches it), in parallel. */
async function reviewResults(id, site, prefix) {
  const out = path.join(reportDir(id), 'review-results.md');
  const reviewJob = usePwScripts
    ? runZeroTokenJob(id, `${prefix}review-results`, ({ statusFile }) =>
        runZeroTokenReviewResults({ id, pacxRoot: PACX, taskDir: taskDir(id), reportDir: reportDir(id), statusFile, roundPrefix: prefix }),
        { label: 'node (0 tokens)', timeoutMin: T.reviewResults || 20 })
    : runJob(J(id, site, `${prefix}review-results`, 'review-results', 'reviewResults', { out }));
  const jobs = [reviewJob];
  if (planOf(id)?.touchesAuthPayment) jobs.push(runAuthSmoke(id, site, `${prefix}auth-smoke`));
  const [rr] = await Promise.all(jobs);
  need(rr);
  if (verdictOf(out) !== 'PASS' && !hasGate(id, 'review.accepted'))
    throw new Halt('REVIEW_FAILED', `Results review failed: outputs/reports/${id}/review-results.md. Fix or accept: node bot.mjs approve ${id} review`);
}

async function bugsAuditState(id, site, prefix) {
  const td = taskDir(id);
  const today = saigon().slice(0, 10).replace(/-/g, '');
  const fails = readJson(path.join(td, 'fails.json'), { fails: [] }).fails.slice(0, cfg.maxWorkersPerTask - 1);
  if (usePwScripts) {
    buildAuditDraft({ id, pacxRoot: PACX, taskDir: td, reportDir: reportDir(id) });
    for (const f of fails) buildBugDraft({ id, caseNo: f.no, today, site, pacxRoot: PACX, taskDir: td });
  }
  const bugJobs = isFastPipeline()
    ? []
    : fails.map((f) => runJob(J(id, site, `${prefix}bug-${f.no}`, 'bug', 'bug', {
        out: path.join(PACX, 'outputs', 'bugs', id, `BUG_${today}_case${f.no}.md`),
        vars: { CASE_NO: String(f.no), TODAY: today },
        append: usePwScripts ? `## 0-token pre-drafted skeleton\n\`outputs/bugs/${id}/BUG_${today}_case${f.no}.md\` already has CSV Steps/Expected/Actual/Evidence prefilled. Update ONLY Suspected Area & Regression Risk concisely.` : undefined,
      })));
  const jobs = [...bugJobs];
  const auditJob = isFastPipeline() && usePwScripts && fails.length === 0
    ? runZeroTokenJob(id, `${prefix}audit`, ({ statusFile }) =>
        runZeroTokenAudit({ id, pacxRoot: PACX, taskDir: td, reportDir: reportDir(id), statusFile }),
      { label: 'node (0 tokens)', timeoutMin: 5 })
    : runJob(J(id, site, `${prefix}audit`, 'audit', 'audit', {
        out: path.join(reportDir(id), 'report.md'),
        append: usePwScripts ? `## 0-token pre-built summary\nRead \`outputs/reports/${id}/report-draft.md\` first (CSV counts, defects, verdicts, auth-smoke, Depth, Questions already compiled at 0 AI tokens) and refine directly into \`outputs/reports/${id}/report.md\`.` : undefined,
      }));
  jobs.push(auditJob);
  // Hugo 2026-11-15: failed cases also go to their own tab at the end of the TEST CASE Sheet (same template as #ID).
  // Not a blocker: a Sheet that cannot be reached must not hold the bug drafts and the audit.
  const allFails = readJson(path.join(td, 'fails.json'), { fails: [] }).fails;
  const fVars = failTabVars(id, prefix, allFails);
  const sheetFail = allFails.length
    ? runSheetStepWithFallback(id, site, {
        key: `${prefix}sheet-fail`,
        template: 'sheet-fail',
        vars: fVars,
        timeoutMin: T.sheet || 20,
        throwOnFail: false,
        pwFn: (statusFile, allowAiFallback) => runPlaywrightSheetFail({
          id, pacxRoot: PACX, taskDir: td, reportDir: reportDir(id), runDir: RUN,
          tabName: fVars.TAB_NAME, roundLabel: fVars.ROUND_LABEL, failCases: allFails, todayDm: fVars.TODAY_DM,
          statusFile, authBotRoot: cfg.authBot?.root, allowAiFallback,
        }),
      })
    : null;
  const rs = await Promise.all(jobs);
  if (sheetFail) { const r = await sheetFail; if (r.status !== 'DONE') log(id, `failure tab not written (${r.status}); the bug drafts and the audit go on`); }
  if (!allDone(rs)) throw new Halt('FAILED', firstBad(rs));
  await runStateMergeStage(id, site, { key: `${prefix}state` });
}

/** Tab name and variables of the failure tab: "#353 - Lỗi R0" (first run), "R1".. (retest rounds), "G1".. (gap rounds). */
function failTabVars(id, prefix, fails) {
  const m = /^([rg])(\d+)-$/.exec(prefix || '');
  const label = m ? `${m[1].toUpperCase()}${m[2]}` : 'R0';
  const d = new Date(Date.now() + 7 * 3600e3);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return { ROUND_LABEL: label, TAB_NAME: `#${id} - Lỗi ${label}`, FAIL_CASES: fails.map((f) => f.no).join(', '), TODAY_DM: `${d.getUTCDate()}-${months[d.getUTCMonth()]}` };
}

function endState(id) {
  const fails = readJson(path.join(taskDir(id), 'fails.json'), { fails: [] }).fails;
  return fails.length
    ? new Halt('WAITING_FOR_FIX', `Bug drafts in outputs/bugs/${id}/ - Hugo sends them; the bot retests when a case is "Ready for Retest"`)
    : new Halt('WAITING_GATE5', `Release Gate proposal in outputs/reports/${id}/report.md - Hugo decides (Gate 5)`);
}

async function preRunCheckNote(id, site) {
  if (!usePwScripts) return undefined;
  try {
    const chk = await runZeroTokenPreRunCheck({ id, site, pacxRoot: PACX, reportDir: reportDir(id) });
    log(id, `0-token pre-run check: staging=${chk.stagingUp ? 'UP' : 'DOWN'}, head=${chk.headSha || '-'}`);
    return `## 0-token Pre-Run Check (already verified)\nRead \`outputs/reports/${id}/pre-run-check.md\` (Staging reachable=${chk.stagingUp}, HEAD=${chk.headSha || '-'}). Skip manual Step 1 browser/git verification unless staging is down.`;
  } catch (e) {
    log(id, `pre-run check warning: ${e.message}`);
    return undefined;
  }
}

/** Ensures a signed-in persistent Playwright profile exists (Storefront + Portal) when Chrome CDP is not open. */
async function ensurePlaywrightAuthProfile(id, targetSite, profileDir) {
  if (await findChromeCdpEndpoint(PACX)) return;
  if (profileDir && fs.existsSync(profileDir)) return;
  const s = String(targetSite || cfg.defaultSite || 'SG').split(/[\s,]+/).filter(Boolean)[0] || 'SG';
  await runCliJob(id, `signin-${s}`, ['signin', '--site', s, '--role', 'all', '--profile', profileDir, '--json'], { timeoutMin: T.signin || 5, playwright: true });
}

/**
 * Execution with hybrid lanes (pipeline-rules 0b): cases marked Storefront in lanes.json run in the Playwright lane
 * (own persistent profile signed in by pacx-auth-bot) AT THE SAME TIME as the Chrome lane runs the Admin cases;
 * then the Chrome lane publishes the Storefront captures to Drive and fills their Sheet rows. No lanes.json or
 * no Storefront case -> one Chrome execute job as before.
 */
async function executeStage(id, site) {
  const td = taskDir(id);
  const lanes = readJson(path.join(td, 'lanes.json'), null);
  const L = cfg.playwrightLane || {};
  const lanesSf: number[] = L.enabled && Array.isArray(lanes?.storefront) ? lanes.storefront.map(Number).filter(Boolean) : [];
  // API lane (Hugo 2026-11-14): cases checked by request/response alone run through `cli api` with the test account's session token
  const api: number[] = cfg.apiLane?.enabled !== false && Array.isArray(lanes?.api) ? lanes.api.map(Number).filter(Boolean) : [];
  const apiSet = new Set(api);
  const scriptedCases: number[] = usePwScripts && L.enabled !== false && hasTaskPlaywrightSpec(PACX, id)
    ? findScriptedTaskCaseNos(PACX, id)
    : [];
  const sf: number[] = [...new Set([...lanesSf, ...scriptedCases.filter((n) => !apiSet.has(n))])].sort((a, b) => a - b);
  const sfSet = new Set(sf);
  let admin: number[] = Array.isArray(lanes?.admin)
    ? lanes.admin.map(Number).filter((n: number) => n && !sfSet.has(n) && !apiSet.has(n))
    : [];
  if (!Array.isArray(lanes?.admin)) {
    const csvFile = path.join(PACX, 'project', 'test-cases', `${id}.csv`);
    if (fs.existsSync(csvFile)) {
      admin = findRemainingCaseNosFromCsv(fs.readFileSync(csvFile, 'utf8'), [...sfSet, ...apiSet]);
    }
  }
  const split = sf.length > 0 || api.length > 0 || (usePwScripts && admin.length > 0);
  const finished = split ? isDone(id, 'execute-publish') : isDone(id, 'execute');
  const needsBrowserPreflight = !finished && (sf.length > 0 || admin.length > 0 || !split);
  let preAppend;
  if (!finished) {
    const [note] = await Promise.all([
      preRunCheckNote(id, site),
      needsBrowserPreflight ? preflight(id, site) : Promise.resolve(),
    ]);
    preAppend = note;
  }
  if (!split) { need(await runJob(J(id, site, 'execute', 'execute', 'execute', { extras: ['_auth'], append: preAppend }))); return; }
  const targetSites = String(site || cfg.defaultSite).split(/[\s,]+/).filter(Boolean);
  const primarySite = targetSites[0] || 'SG';
  const profile = path.resolve(RUN, L.profileRoot || 'state/pw-profiles', primarySite);
  const vars = { SF_CASES: sf.join(', ') || '-', API_CASES: api.join(', ') || '-', PW_PROFILE: profile, AUTHBOT_CLI: path.join(cfg.authBot.root, cfg.authBot.cli), SITES: targetSites.join(', ') };
  log(id, `lanes: Storefront/PW [${sf.join(',') || '-'}] in Playwright, API [${api.join(',') || '-'}] via cli api, Admin/AI [${admin.join(',') || '-'}] in Chrome, in parallel (sites: ${targetSites.join(', ')})`);

  const sfLane = sf.length
    ? (async () => {
        if (usePwScripts && hasTaskPlaywrightSpec(PACX, id)) {
          await ensurePlaywrightAuthProfile(id, primarySite, profile);
          return runZeroTokenJob(id, 'execute-sf', ({ statusFile }) =>
            runPlaywrightStorefrontLane({
              id, site, pacxRoot: PACX, taskDir: td, reportDir: reportDir(id), sfCases: sf, pwProfile: profile, statusFile,
            }), { playwright: true, timeoutMin: T.executeSf || 90 });
        }
        if (usePwScripts && cfg.playwrightScripts?.allowExecuteSfAiFallback === false) {
          const sfStatus = path.join(td, 'execute-sf.status');
          const msg = `BLOCKED: no Playwright spec for #${id} in tools/pipeline/qa-repo/tests/tasks/${id}/`;
          fs.writeFileSync(sfStatus, msg + '\n');
          return finishJob(id, 'execute-sf', msg);
        }
        for (const s of targetSites) {
          const p = path.resolve(RUN, L.profileRoot || 'state/pw-profiles', s);
          await runCliJob(id, `signin-${s}`, ['signin', '--site', s, '--profile', p, '--json'], { timeoutMin: T.signin || 5, playwright: true });
        }
        return runJob(J(id, site, 'execute-sf', 'execute-sf', 'executeSf', { vars }));
      })()
    : Promise.resolve({ status: 'DONE' });
  const apiLane = api.length
    ? (async () => {
        if (usePwScripts) {
          const hasSpecs = fs.existsSync(path.join(td, 'api-specs.json'))
            || api.some((n) => fs.existsSync(path.join(td, `api-${n}.json`)));
          if (hasSpecs) {
            let avail = true;
            const r = await runZeroTokenJob(id, 'execute-api', async ({ statusFile }) => {
              const out = await runZeroTokenApiLaneParallel({
                id, site, pacxRoot: PACX, authBotRoot: cfg.authBot?.root, taskDir: td, reportDir: reportDir(id), apiCases: api, statusFile,
                concurrency: cfg.apiLane?.concurrency || 4,
              });
              avail = out.available !== false;
              return avail ? out : { status: 'SKIPPED: no runnable api-specs' };
            }, { label: 'node (0 tokens)', timeoutMin: T.executeApi || 30 });
            if (avail) return r;
          }
        }
        return runJob(J(id, site, 'execute-api', 'execute-api', 'executeApi', { vars }));
      })()
    : Promise.resolve({ status: 'DONE' });
  const elsewhere = [...sf, ...api];
  const chromeLane = admin.length
    ? runJob(J(id, site, 'execute', 'execute', 'execute', {
        extras: ['_auth'],
        append: [
          preAppend,
          `## Lane split (takes precedence)\nRun ONLY cases ${admin.join(', ')}.${elsewhere.length ? ` Cases ${elsewhere.join(', ')} run in the Playwright / API lanes in parallel.` : ''}${usePwScripts ? ` Do NOT open Google Drive or Google Sheet (execute-publish uploads all evidence and writes the Sheet at 0 tokens afterward). Save local screenshots to \`outputs/evidence/${id}/<No> (<n>).png\`, write \`outputs/reports/${id}/execution-admin.md\` table (\`| No | Result | Actual Result | Evidence | Note |\`), and write \`{{TASK_DIR}}/fails-admin.json\`.` : ' Do not touch Playwright/API cases Sheet rows (publish job handles them).'}`,
        ].filter(Boolean).join('\n\n'),
      }))
    : Promise.resolve({ status: 'DONE' });
  const [sfRes, apiRes, chromeRes] = await Promise.all([sfLane, apiLane, chromeLane]);
  need(chromeRes); need(sfRes); need(apiRes);
  if (usePwScripts) {
    await runDrivePublishWithFallback({
      id, site, td, pubJobKey: 'execute-publish', sfCases: sf, apiCases: api, adminCases: admin, vars,
    });
  } else {
    need(await runJob(J(id, site, 'execute-publish', 'execute-publish', 'execute', {
      vars,
      append: api.length ? `## API lane (takes precedence where it applies)\nAlso publish API cases ${api.length ? api.join(', ') : '-'} from \`outputs/reports/{{ID}}/execution-api.md\` and \`{{TASK_DIR}}\\fails-api.json\`: upload each \`outputs/evidence/{{ID}}/<No> (<n>) api.json\` to Drive \`#{{ID}}\` as the Proof, Browser/Device \`API (pacx-auth-bot cli api)\`, Note starts \`API lane\`. Merge fails-api into fails.json. When there is no Storefront case, skip every Storefront step.` : undefined,
    })));
  }
}

/* ---------- main pipeline (playbook 11) ---------- */
async function pipeline(id: string, site: string, fromStage?: string | null, opts: Record<string, any> = {}) {
  const order = ['plan', 'analyze', 'cases', 'review-cases', 'sheet', 'gate2', 'execute', 'review-results', 'bugs-audit', 'gate5'];
  const start = fromStage ? order.indexOf(fromStage) : 0;
  if (start < 0) throw new Halt('FAILED', `unknown stage ${fromStage}; use one of ${order.join(', ')}`);
  const run = (n) => order.indexOf(n) >= start;
  const td = taskDir(id);
  const allowInProgress = Boolean(opts.allowInProgress || argv.includes('--allow-in-progress') || isAllowInProgressEnabled());

  const fastMode = isFastPipeline();
  if (run('plan') && !isDone(id, 'plan')) {
    if (usePwScripts) {
      const intake = await runZeroTokenJob(id, 'plan-intake', ({ statusFile }) =>
        runPlaywrightPlanIntake({
          id, pacxRoot: PACX, taskDir: td, reportDir: reportDir(id), runDir: RUN, statusFile,
          authBotRoot: cfg.authBot?.root, allowInProgress,
        }), { browser: true, timeoutMin: 5 });
      if (intake.status !== 'DONE') need(intake);
      if (fastMode) {
        if (!isDone(id, 'analyze-merge')) {
          need(await runJob(J(id, site, 'analyze-merge', 'analyze-fast', 'analyzeMerge', {
            vars: { MODULE_KEYS: 'fast-single-pass' },
          })));
          autoResolveTaskQuestions(id, { reason: 'analyze' });
        }
        try { fs.writeFileSync(path.join(td, 'plan.status'), 'DONE\n'); } catch {}
      } else {
        need(await runJob(J(id, site, 'plan', 'plan', 'plan', {
          browser: false,
          extras: [],
          append: `## Playwright intake & 0-token context pack (takes precedence over Chrome/git discovery)\nPlaywright already verified Gate 1 and pre-extracted \`outputs/reports/${id}/card.md\`, \`{{TASK_DIR}}/git-context.txt\` (HEAD SHA, commitCount, log, diffs), and \`{{TASK_DIR}}/context-pack.md\` (matched source paths + task-index/regression hits). Read those files directly; do NOT open Chrome/Trello and do NOT repeat full-repo greps. Keep \`plan.modules\` cohesive (2-3 modules, max ${cfg.maxAnalyzeModules || 3}).`,
        })));
      }
    } else {
      need(await runJob(J(id, site, 'plan', 'plan', 'plan')));
    }
  }
  const plan = planOf(id);
  if (!plan?.modules?.length) throw new Halt('FAILED', `plan.json missing or empty in ${td}`);
  const modules = plan.modules.filter((m) => /^[a-z0-9-]+$/.test(m.key)).slice(0, cfg.maxAnalyzeModules || cfg.maxWorkersPerTask || 3);

  if (run('analyze') && !(fastMode && isDone(id, 'analyze-merge'))) {
    const rs = await Promise.all(modules.map((m) => runJob(J(id, site, `analyze-${m.key}`, 'analyze-worker', 'analyzeWorker',
      { out: path.join(reportDir(id), 'parts', `analyze-${m.key}.md`), vars: { MODULE_KEY: m.key, MODULE_JSON: JSON.stringify(m) } }))));
    if (!allDone(rs)) throw new Halt(rs.some((r) => r.status.startsWith('BLOCKED')) ? 'BLOCKED' : 'FAILED', firstBad(rs));
    need(await runJob(J(id, site, 'analyze-merge', 'analyze-merge', 'analyzeMerge', { vars: { MODULE_KEYS: modules.map((m) => m.key).join(', ') } })));
    autoResolveTaskQuestions(id, { reason: 'analyze' });
  }

  if (run('cases')) {
    const csvPath = path.join(PACX, 'project', 'test-cases', `${id}.csv`);
    if (fastMode) {
      if (!isDone(id, 'cases-merge') || !fs.existsSync(csvPath)) {
        need(await runJob(J(id, site, 'cases-merge', 'cases-fast', 'casesMerge', {
          vars: { PART_KEYS: 'fast' },
        })));
      }
      autoResolveTaskQuestions(id, { reason: 'cases' });
      const lint: any = fs.existsSync(csvPath) ? autoFixCsvMechanical({ pacxRoot: PACX, id, taskDir: td, reportDir: reportDir(id) }) : { ok: false, errors: ['CSV missing'] };
      if (!lint.ok && !isDone(id, 'cases-merge-fix')) {
        log(id, `fast csv-lint failed (${lint.errors.length} err) -> running 1 repair round`);
        need(await runJob(J(id, site, 'cases-merge-fix', 'cases-merge', 'casesMerge', {
          vars: { PART_KEYS: 'fast' },
          append: `## Fast lint repair (takes precedence)\nFix the errors in \`{{TASK_DIR}}/csv-lint.md\` using \`node S:/work-space/pacx-qa-workspace/tools/csv-tool.mjs apply-patch ${id} "{{TASK_DIR}}/fix-patch.json"\` and verify \`lint ${id}\` passes.`,
        })));
      }
      const postLint = fs.existsSync(csvPath) ? lintTaskCases({ pacxRoot: PACX, id, taskDir: td, reportDir: reportDir(id) }) : { ok: false, totalRows: 0, errors: ['CSV missing'], warnings: [] };
      const revFile = path.join(reportDir(id), 'review-cases.md');
      if (!isDone(id, 'review-cases') && !fs.existsSync(revFile)) {
        fs.writeFileSync(revFile, [
          postLint.ok ? 'VERDICT: PASS' : 'VERDICT: FAIL',
          '',
          `# Fast Deterministic Review (#${id})`,
          `Mode: fast pipeline · 0-token CSV & Lane Lint`,
          `- Total rows: ${postLint.totalRows}`,
          `- Lint errors: ${postLint.errors.length}`,
          `- Lint warnings: ${postLint.warnings.length}`,
          ...(postLint.errors.length ? ['', '## Fix list', ...postLint.errors] : []),
          '',
        ].join('\n'));
      }
      if (postLint.ok) {
        try { fs.writeFileSync(path.join(td, 'review-cases.status'), 'DONE\n'); } catch {}
      }
      if (usePwScripts && !isDone(id, 'sheet')) {
        const sc: any = writeTaskScaffoldFiles({ id, pacxRoot: PACX, taskDir: td, site });
        if (!sc.skipped) log(id, `0-token scaffold: runnableApi=${sc.totalRunnableApiCount}, draftApi=${sc.draftApiCount}, specDraft=${path.basename(sc.draftSpecFile)}`);
      }
    } else {
      const rs = await Promise.all(cfg.casePartitions.map((p: any) => runJob(J(id, site, `cases-${p.key}`, 'cases-worker', 'casesWorker',
        { out: path.join(PACX, 'project', 'test-cases', '_parts', `${id}-${p.key}.csv`), vars: { PART_KEY: p.key, PART_TITLE: p.title } }))));
      if (!allDone(rs)) throw new Halt('FAILED', firstBad(rs));
      const needPreMerge = !isDone(id, 'cases-merge') || !fs.existsSync(csvPath);
      const pre: any = needPreMerge ? preMergePartCsvs({ pacxRoot: PACX, id, taskDir: td, partKeys: cfg.casePartitions.map((p: any) => p.key) }) : { merged: false };
      if (pre.merged) log(id, `0-token csv pre-merge: ${pre.totalRows} unique rows (api=${pre.lanesDraft.api.length}, sf=${pre.lanesDraft.storefront.length}, admin=${pre.lanesDraft.admin.length}, reuse=${pre.reuse.length})`);
      need(await runJob(J(id, site, 'cases-merge', 'cases-merge', 'casesMerge', {
        vars: { PART_KEYS: cfg.casePartitions.map((p: any) => p.key).join(', ') },
        append: pre.merged
          ? `## 0-token pre-merge completed (read first)\nNode already merged _parts CSVs, sorted Backend Function first, deduplicated, and renumbered 1..${pre.totalRows} into \`project/test-cases/${id}.csv\`, and generated \`{{TASK_DIR}}/reuse-candidates.md\` and \`{{TASK_DIR}}/lanes-draft.json\`. Inspect those files instead of scanning all CSVs with Grep. If you add/update/remove cases for AC/Depth gaps, use \`node S:/work-space/pacx-qa-workspace/tools/csv-tool.mjs apply-patch ${id} "{{TASK_DIR}}/merge-patch.json"\` and verify with \`node S:/work-space/pacx-qa-workspace/tools/csv-tool.mjs lint ${id}\`.`
          : undefined,
      })));
      autoResolveTaskQuestions(id, { reason: 'cases' });
      if (usePwScripts && !isDone(id, 'sheet')) {
        const sc: any = writeTaskScaffoldFiles({ id, pacxRoot: PACX, taskDir: td, site });
        if (!sc.skipped) log(id, `0-token scaffold: runnableApi=${sc.totalRunnableApiCount}, draftApi=${sc.draftApiCount}, specDraft=${path.basename(sc.draftSpecFile)}`);
      }
    }
  }

  if (run('review-cases') && !(fastMode && isDone(id, 'review-cases'))) await reviewCases(id, site);
  if (run('sheet')) {
    await runSheetStepWithFallback(id, site, {
      key: 'sheet',
      template: 'sheet',
      timeoutMin: T.sheet || 30,
      pwFn: (statusFile, allowAiFallback) => runPlaywrightSheetWrite({
        id, pacxRoot: PACX, reportDir: reportDir(id), runDir: RUN, statusFile,
        authBotRoot: cfg.authBot?.root, allowAiFallback,
      }),
    });
  }

  if (run('gate2') && !hasGate(id, 'gate2.approved') && !(await autoApproveGate(id, site, 'gate2')))
    throw new Halt('WAITING_GATE2', `Review tab #${id} (independent review: outputs/reports/${id}/review-cases.md), then: node bot.mjs approve ${id} gate2`);

  if (run('execute')) {
    const lanesNow = readJson(path.join(td, 'lanes.json'), null);
    const hasSfCases = Array.isArray(lanesNow?.storefront) && lanesNow.storefront.length > 0;
    const shouldSpecGen = usePwScripts && cfg.playwrightScripts?.autoGenerateSpec !== false
      && hasSfCases && (!fastMode || cfg.playwrightScripts?.autoGenerateSpecInFast === true)
      && !hasAuthoredTaskSpec(PACX, id);
    if (shouldSpecGen) {
      const uiContractFile = path.join(td, 'ui-contract.md');
      if (!fs.existsSync(uiContractFile)) writeTaskScaffoldFiles({ id, pacxRoot: PACX, taskDir: td, site });
      const specPath = path.join(PACX, 'tools', 'pipeline', 'qa-repo', 'tests', 'tasks', id, `${id}.spec.ts`);
      const hadSpecBefore = fs.existsSync(specPath);
      const sg = await runJob(J(id, site, 'spec-gen', 'spec-gen', 'specGen', { browser: false }));
      if (sg.status === 'DONE' && fs.existsSync(specPath)) {
        const tscRes: any = verifyTaskSpecCompiles(PACX);
        if (!tscRes.ok) {
          log(id, `spec-gen compile error (falling back safely to Chrome AI): ${tscRes.output.split(/\r?\n/)[0]}`);
          if (!hadSpecBefore) try { fs.unlinkSync(specPath); } catch {}
        } else {
          log(id, `spec-gen ready: tests/tasks/${id}/${id}.spec.ts (tsc verified)`);
        }
      }
    }
    await executeStage(id, site);
  }
  if (run('review-results')) await reviewResults(id, site, '');
  if (run('bugs-audit')) await bugsAuditState(id, site, '');
  throw endState(id);
}

/**
 * Live auto-approve (D-WS-179): Gate 2 / gap pass by themselves when lib/auto-gate.mjs finds every condition green.
 * Stale smoke evidence -> one quick smoke on the task sites, then evaluate again. Not green -> false (the task stays
 * at the gate and shows up in Hugo's review list). Every evaluation is logged in decisions.json with applied=true|false.
 */
async function autoApproveGate(id, site, what) {
  const policy = { ...DEFAULT_AUTO_GATE, ...(cfg.autoGate || {}) };
  if (policy.mode !== 'live' || !policy.gates.includes(what)) return false;
  // kill switch: `node bot.mjs autogate off` (or the file state/AUTO_GATE_OFF) stops every automatic approval at once
  if (fs.existsSync(path.join(DIRS.state, 'AUTO_GATE_OFF'))) { log(id, `auto-gate ${what}: OFF (state/AUTO_GATE_OFF), waiting for Hugo`); return false; }
  const stage = what === 'gap' ? 'WAITING_GATE2_GAP' : 'WAITING_GATE2';
  const item = { task: String(id), stage };
  const evalNow = () => {
    const reports = readCompanionDiskInfo(HERE, cfg).reports;
    const advice = advise(item, reports, { site, evidence: readTaskEvidence(reportDir(id)) });
    const ag = evaluateAutoGate(item, advice, { reports, reportDir, bugsDir: (x) => path.join(PACX, 'outputs', 'bugs', x), policy });
    return { advice, ag };
  };
  let { advice, ag } = evalNow();
  if (!ag.wouldApprove && ag.blockers.some((b) => /cũ hơn/.test(b))) {
    log(id, `auto-gate ${what}: smoke evidence stale -> quick smoke on [${site}]`);
    await runCliJob(id, `autogate-smoke-${what}-${stamp()}`, ['smoke', '--site', site, '--json'], { timeoutMin: cfg.timeoutMinutes?.authSmoke || 30, playwright: true });
    ({ advice, ag } = evalNow());
  }
  logDecision(RUN, item, advice, undefined, { ...ag, applied: ag.wouldApprove });
  if (!ag.wouldApprove) { log(id, `auto-gate ${what}: held for Hugo (${ag.blockers.join('; ')})`); return false; }
  approveGate(id, what);
  log(id, `auto-gate ${what}: APPROVED automatically (D-WS-179): ${advice.reasons.join('; ')}`);
  return true;
}

/**
 * Hugo answered open questions at review time (D-WS-179): fix or add the affected cases (job answers-apply), then
 * retest exactly those cases in the next retest round (new cases go through the gap gate, auto-approved when green).
 */
async function answersPipeline(id: string, site: string) {
  const qs: any[] = pendingAnswers(reportDir(id));
  if (!qs.length) throw new Halt(loadTask(id).stage || 'WAITING_GATE5', `#${id}: no new answers to apply (answer the questions on the dashboard first)`);
  const round = (loadTask(id).retestRound || 1) + 1;
  const answers = qs.map((q) => ({ file: q.file, question: q.q, assumption: q.assumption, cases: q.cases, answer: q.answer }));
  need(await runJob(J(id, site, `a${round}-answers-apply`, 'answers-apply', 'casesMerge', { vars: { ROUND: String(round), ANSWERS_JSON: JSON.stringify(answers) } })));
  const res = readJson(path.join(taskDir(id), `answers-r${round}.json`), null);
  if (!res) throw new Halt('FAILED', `answers-r${round}.json missing in ${taskDir(id)}`);
  markAnswersApplied(reportDir(id), qs);
  const cases = [...new Set([...(res.retest || []), ...(res.newCases || [])].map(Number).filter(Boolean))];
  log(id, `answers applied (${qs.length}); cases to test again: ${cases.join(', ') || 'none'}`);
  if (!cases.length) throw endState(id);
  await retestPipeline(id, site, cases);
}

/** Runs scripted Playwright cases first (0 AI tokens) and only sends unscripted cases to Claude Chrome, then publishes to Drive + Sheet. */
async function runScriptedCaseSplitAndPublish({
  id, site, td, label, pwJobKey, pubJobKey, aiJobKey, targetCases, vars,
  summaryMdName, reportMdName, defaultNote, baseAiAppend = '',
}: {
  id: string; site: string; td: string; label: string; pwJobKey: string; pubJobKey: string; aiJobKey: string;
  targetCases: number[]; vars: Record<string, any>; summaryMdName: string; reportMdName: string; defaultNote: string; baseAiAppend?: string;
}) {
  const finished = isDone(id, aiJobKey) || isDone(id, pubJobKey);
  const preAppend = !finished ? await preRunCheckNote(id, site) : undefined;
  if (!isDone(id, aiJobKey) && !isDone(id, pwJobKey)) await preflight(id, site);

  const scriptedSet = usePwScripts && hasTaskPlaywrightSpec(PACX, id) ? new Set(findScriptedTaskCaseNos(PACX, id)) : new Set();
  const pwCases = targetCases.filter((n) => scriptedSet.has(n));
  const aiCases = targetCases.filter((n) => !scriptedSet.has(n));
  const primarySite = String(site || cfg.defaultSite).split(/[\s,]+/).filter(Boolean)[0] || 'SG';
  const pwProfile = path.resolve(RUN, cfg.playwrightLane?.profileRoot || 'state/pw-profiles', primarySite);

  if (pwCases.length || (usePwScripts && aiCases.length)) {
    const adminSummaryFile = `execution-admin-${reportMdName}`;
    log(id, `${label}: Playwright 0-token [${pwCases.join(',') || '-'}]${aiCases.length ? ` + AI [${aiCases.join(',')}]` : ' (0 AI execute)'}`);
    const pwJob = pwCases.length
      ? (async () => {
          await ensurePlaywrightAuthProfile(id, primarySite, pwProfile);
          return runZeroTokenJob(id, pwJobKey, ({ statusFile }) =>
            runPlaywrightStorefrontLane({
              id, site, pacxRoot: PACX, taskDir: td, reportDir: reportDir(id),
              sfCases: pwCases, targetCases: pwCases, retest: true, pwProfile, outputMdName: summaryMdName, statusFile,
            }), { playwright: true, timeoutMin: T.executeSf || 90 });
        })()
      : Promise.resolve({ status: 'DONE' });
    const aiJob = aiCases.length
      ? runJob(J(id, site, aiJobKey, 'retest-execute', 'execute', {
          vars: { ...vars, RETEST_CASES: aiCases.join(', ') },
          extras: ['_auth'],
          append: [
            preAppend,
            baseAiAppend,
            [
              pwCases.length ? `## Playwright split (takes precedence)\nPlaywright already runs cases ${pwCases.join(', ')} into \`outputs/reports/${id}/${summaryMdName}\`. Run ONLY the remaining cases ${aiCases.join(', ')}.` : `## Publish split (takes precedence)\nRun ONLY cases ${aiCases.join(', ')}.`,
              usePwScripts ? `${pubJobKey} handles Drive uploads & Google Sheet row updates at 0 AI tokens: skip Drive/Sheet in Chrome, save local evidence PNGs, write \`outputs/reports/${id}/${adminSummaryFile}\` (\`| No | Result | Actual Result | Evidence | Note |\`), and write \`{{TASK_DIR}}/fails-admin.json\`.` : '',
            ].filter(Boolean).join('\n'),
          ].filter(Boolean).join('\n\n'),
        }))
      : Promise.resolve({ status: 'DONE' });
    const [pwRes, aiRes] = await Promise.all([pwJob, aiJob]);
    need(pwRes); need(aiRes);
    await runDrivePublishWithFallback({
      id, site, td, pubJobKey,
      sfCases: pwCases, adminCases: usePwScripts ? aiCases : [], sfSummaryFile: summaryMdName, adminSummaryFile,
      reportMdName, defaultNote, adminNote: defaultNote, vars,
    });
    return;
  }
  need(await runJob(J(id, site, aiJobKey, 'retest-execute', 'execute', {
    vars, extras: ['_auth'],
    append: [preAppend, baseAiAppend].filter(Boolean).join('\n\n') || undefined,
  })));
}

/* ---------- retest round (playbook 06) ---------- */
async function retestPipeline(id: string, site: string, cases?: any[]) {
  const t = loadTask(id);
  let round = t.activeRetestRound;
  if (!round) { round = (t.retestRound || 1) + 1; t.activeRetestRound = round; t.retestRound = round; saveTask(t); }
  const p = `r${round}-`;
  const td = taskDir(id);
  const vars = { ROUND: String(round), RETEST_CASES: cases?.length ? cases.join(', ') : 'see the Sheet (Status "Ready for Retest")' };
  log(id, `retest round ${round} (cases: ${vars.RETEST_CASES})`);

  if (usePwScripts) {
    buildRetestPreContext({ id, round, requestedCases: cases || [], pacxRoot: PACX, taskDir: td, reportDir: reportDir(id) });
  }
  need(await runJob(J(id, site, `${p}retest-plan`, 'retest-plan', 'retestPlan', {
    vars,
    append: usePwScripts ? `## 0-token pre-built retest context\nRead \`outputs/reports/${id}/retest-context-r${round}.md\` first (contains fails, Ready-for-Retest rows, recent git commits/stat, and regression-map hits) before running extra git/CSV lookups.` : undefined,
  })));
  const rp = readJson(path.join(td, `retest-r${round}.json`), null);
  if (!rp) throw new Halt('FAILED', `retest-r${round}.json missing in ${td}`);

  const requested = [...new Set([...(rp.rerun || []), ...(rp.neighbours || []), ...(rp.regression || []), ...(cases || [])].map(Number).filter(Boolean))];
  await runScriptedCaseSplitAndPublish({
    id, site, td, label: `retest round ${round}`,
    pwJobKey: `${p}retest-sf`, pubJobKey: `${p}retest-publish`, aiJobKey: `${p}retest-execute`,
    targetCases: requested, vars,
    summaryMdName: `execution-retest-playwright-r${round}.md`,
    reportMdName: `retest-r${round}.md`,
    defaultNote: `Retest round ${round}`,
  });
  await reviewResults(id, site, p);
  await bugsAuditState(id, site, p);

  if ((rp.gapCases || 0) > 0) {
    await runSheetStepWithFallback(id, site, {
      key: `${p}sheet-gap`,
      template: 'sheet-gap',
      vars,
      timeoutMin: T.sheet || 20,
      pwFn: (statusFile, allowAiFallback) => runPlaywrightSheetGap({
        id, pacxRoot: PACX, taskDir: td, reportDir: reportDir(id), runDir: RUN, round, statusFile,
        authBotRoot: cfg.authBot?.root, allowAiFallback,
      }),
    });
    const t2 = loadTask(id); t2.gapRound = round; delete t2.activeRetestRound; saveTask(t2);
    if (await autoApproveGate(id, site, 'gap')) return gapPipeline(id, site);
    throw new Halt('WAITING_GATE2_GAP', `${rp.gapCases} new gap case(s) from retest round ${round} added to tab #${id}; review, then: node bot.mjs approve ${id} gap`);
  }
  const t3 = loadTask(id); delete t3.activeRetestRound; saveTask(t3);
  throw endState(id);
}

/** Gap cases approved by Hugo: run only them, then the usual review / bugs / audit / state. */
async function gapPipeline(id, site) {
  const td = taskDir(id);
  const round = loadTask(id).gapRound;
  const p = `g${round}-`;
  const vars = { ROUND: String(round), RETEST_CASES: `gap cases of round ${round}` };
  const csvPath = path.join(PACX, 'project', 'test-cases', `${id}.csv`);
  const gapCases = usePwScripts && fs.existsSync(csvPath)
    ? findGapCaseNosFromCsv(fs.readFileSync(csvPath, 'utf8'), round)
    : [];
  await runScriptedCaseSplitAndPublish({
    id, site, td, label: `gap round ${round}`,
    pwJobKey: `${p}gap-sf`, pubJobKey: `${p}gap-publish`, aiJobKey: `${p}gap-execute`,
    targetCases: gapCases, vars,
    summaryMdName: `execution-gap-playwright-r${round}.md`,
    reportMdName: `gap-r${round}.md`,
    defaultNote: `Retest round ${round} gap case`,
    baseAiAppend: `## Gap cases only (takes precedence)\nRun ONLY the rows of tab #${id} whose Note says "Retest round ${round} gap case" (Hugo approved them at Gate 2). Evidence names \`<No> (<n>).png\`. Then write \`outputs/reports/${id}/gap-r${round}.md\` instead of the retest file, and overwrite fails.json with all cases that are Fail now.`,
  });
  await reviewResults(id, site, p);
  await bugsAuditState(id, site, p);
  const t = loadTask(id); delete t.gapRound; saveTask(t);
  throw endState(id);
}

const runTask = (id: string, site: string, from?: string | null, opts: Record<string, any> = {}) => withTask(id, site, async (t: any) => {
  if (opts.answers) await answersPipeline(id, site);
  else if (opts.retest || t.activeRetestRound) await retestPipeline(id, site, opts.cases);
  else if (t.gapRound && t.stage === 'WAITING_GATE2_GAP') {
    if (!hasGate(id, `gap-r${t.gapRound}.approved`) && !(await autoApproveGate(id, site, 'gap'))) throw new Halt('WAITING_GATE2_GAP', `Review the gap cases of round ${t.gapRound} in tab #${id}, then: node bot.mjs approve ${id} gap`);
    await gapPipeline(id, site);
  } else await pipeline(id, site, from, opts);
});

/** Playbook 07, only when Hugo assigns a scope (`bot doc <ID> <section>`) and the feature's cases are all Pass. Task stage is kept. */
const docTask = (id, site, scope) => withTask(id, site, async (t) => {
  const prev = t.stage;
  const fails = readJson(path.join(taskDir(id), 'fails.json'), null);
  if (!fs.existsSync(path.join(reportDir(id), 'report.md')) || !['WAITING_GATE5', 'CLOSED'].includes(prev))
    throw new Halt(prev, `doc refused: #${id} is ${prev}; only a fully tested task (WAITING_GATE5, report.md written) is documented`);
  if (!fails || fails.fails.length) throw new Halt(prev, `doc refused: #${id} has ${fails ? fails.fails.length + ' Fail case(s)' : 'no fails.json'}; untested or failing features are never documented`);

  const ts = stamp();
  if (usePwScripts) {
    const td = taskDir(id);
    const rd = reportDir(id);
    need(await runZeroTokenJob(id, `doc-prep-${ts}`, ({ statusFile }) =>
      runPlaywrightDocPrep({ id, scope, pacxRoot: PACX, taskDir: td, reportDir: rd, runDir: RUN, statusFile, authBotRoot: cfg.authBot?.root }),
    { browser: true, timeoutMin: 10 }));
    need(await runJob(J(id, site, `doc-draft-${ts}`, 'doc-draft', 'docDraft', { browser: false, vars: { DOC_SCOPE: scope } })));
    await runZeroTokenJob(id, `doc-diagrams-${ts}`, ({ statusFile }) =>
      runPlaywrightRenderMermaid({ id, pacxRoot: PACX, taskDir: td, reportDir: rd, runDir: RUN, statusFile }),
    { playwright: true, timeoutMin: 5 });
    const draftMeta = readJson(path.join(td, 'doc-draft.json'), null);
    const pwPub = await runZeroTokenJob(id, `doc-pw-publish-${ts}`, ({ statusFile }) =>
      runPlaywrightDocPublish({
        id, scope, pacxRoot: PACX, taskDir: td, reportDir: rd, runDir: RUN,
        expectedVersion: draftMeta?.newVersion || '', statusFile, authBotRoot: cfg.authBot?.root,
      }), { browser: true, timeoutMin: T.docPublish || 20 });
    if (pwPub.fallbackAi) {
      need(await runJob(J(id, site, `doc-publish-${ts}`, 'doc-publish', 'docPublish', { browser: true, vars: { DOC_SCOPE: scope } })));
      const ver: any = await runPlaywrightDocVerify({ pacxRoot: PACX, taskDir: td, runDir: RUN, expectedVersion: draftMeta?.newVersion || '', authBotRoot: cfg.authBot?.root });
      if (ver && !ver.ok && !ver.skipped) log(id, `doc post-verify warnings: ${(ver.errors || []).join('; ')}`);
    }
  } else {
    need(await runJob(J(id, site, `doc-${ts}`, 'doc', 'doc', { vars: { DOC_SCOPE: scope } })));
  }
  throw new Halt(prev, `Doc updated for "${scope}": outputs/reports/${id}/doc-report.md - please review the Doc and reply`);
});

const docPlanFile = () => path.join(DIRS.state, 'doc-plan.json');
const docBatchStopFile = () => path.join(DIRS.gates, '_docbatch.STOP');
const docSourceRepo = () => path.join(PACX, 'project', 'source', 'pi-ecom-system');
const cleanDocHeading = (s) => String(s || '').replace(/\s{2,}\d+$/, '').trim();
const normalizeDocEditMode = (m) => (m === 'replace' ? 'replace' : 'merge');

function buildDocHugoInstructions(item, scope) {
  const mode = normalizeDocEditMode(item?.editMode);
  const lines = [
    '## Hugo Confirmed Instructions (takes precedence over open questions)',
    `- Target section: \`${scope}\``,
    mode === 'replace'
      ? '- Edit mode CONFIRMED BY HUGO: REPLACE — Hugo explicitly authorized replacing outdated body text, workflow steps, and diagrams for this section where appropriate. Do NOT stop with NEED_HUMAN asking confirm replace-vs-merge.'
      : '- Edit mode CONFIRMED BY HUGO: MERGE (keep existing content & diagram) — Hugo explicitly authorized merging new changes into the existing section: keep valid existing body text and existing diagram images unless clearly broken or contradictory, and update/insert only the changed parts. Do NOT stop with NEED_HUMAN asking confirm replace-vs-merge.',
  ];
  const extra = String(item?.note || '').trim();
  if (extra) lines.push(`- Hugo extra note: ${extra}`);
  return lines.join('\n');
}

function loadDocPlan() {
  return readJson(docPlanFile(), { scannedAt: null, scanning: false, batchRunning: false, items: [] });
}
function saveDocPlan(plan) {
  writeJson(docPlanFile(), plan);
}

async function runDocScanCommand(targetSite = cfg.defaultSite) {
  const cur = loadDocPlan();
  saveDocPlan({ ...cur, scanning: true, scanPid: process.pid, scanStartedAt: now() });
  try {
    const plan = await runFullDocScan({
      pacxRoot: PACX,
      runDir: RUN,
      sourceRepo: docSourceRepo(),
      site: targetSite,
      authBotRoot: cfg.authBot?.root,
    });
    log('doc-scan', `completed: stagingAhead=${plan.scanMeta?.aheadCount || 0}, mainRecent=${plan.scanMeta?.mainRecentCount || 0}, items=${(plan.items || []).length}, stagingReachable=${plan.scanMeta?.stagingReachable}`);
    return plan;
  } catch (err) {
    const failed = loadDocPlan();
    failed.scanning = false;
    failed.scanError = String(err?.message || err).slice(0, 220);
    saveDocPlan(failed);
    log('doc-scan', `FAILED: ${failed.scanError}`);
    throw err;
  } finally {
    const fin = loadDocPlan();
    if (fin.scanning) {
      fin.scanning = false;
      fin.scanPid = null;
      saveDocPlan(fin);
    }
  }
}

async function runDocPlanItem(item: any, { targetSite = cfg.defaultSite, applyMode = 'live', resume = false, followup = false }: { targetSite?: string; applyMode?: string; resume?: boolean; followup?: boolean } = {}) {
  const id = docItemSlug(item);
  const td = taskDir(id);
  const rd = reportDir(id);
  const ts = stamp();
  const scope = cleanDocHeading(String(item.docSection || item.title || '').replace(/^\[MỤC MỚI ĐỀ XUẤT\]\s*/i, ''));
  const sdir = td;
  const partialBefore = readDocPartialState(PACX, id);
  const allFollowups: any[] = readDocDraftFollowups(PACX, id, item);
  const checkedFollowups = allFollowups.filter((f) => f.checked && !f.done);
  const isFollowupRun = Boolean(followup && checkedFollowups.length);
  const canResumePublish = Boolean(!isFollowupRun && resume && partialBefore.hasDraft && applyMode !== 'draft-only');

  // Clear previous completion flags; keep existing doc-draft when resuming partial publish
  for (const oldKey of [`doc-prep`, `doc-pw-publish`, `doc-publish`, ...(canResumePublish ? [] : [`doc-draft`, `doc-diagrams`])]) {
    try { fs.unlinkSync(path.join(sdir, `${oldKey}.status`)); } catch {}
  }
  if (!canResumePublish && !isFollowupRun) {
    try { fs.unlinkSync(path.join(sdir, 'doc-draft.json')); } catch {}
    const qDir = path.join(rd, 'questions');
    if (fs.existsSync(qDir)) {
      for (const qf of fs.readdirSync(qDir)) {
        if (/^doc-/.test(qf)) try { fs.unlinkSync(path.join(qDir, qf)); } catch {}
      }
    }
  }

  const followupBlock = isFollowupRun
    ? [
        '',
        '## QA Follow-up Verification Checklist Confirmed by Hugo (COMPLETE THESE NOW)',
        ...checkedFollowups.map((f, i) => `- [${i + 1}] ${f.title}${f.detail ? ` — ${f.detail}` : ''}${f.source ? ` (ref: ${f.source})` : ''}`),
        '- Inspect the exact staging branch source files & live Staging scan evidence in `doc-context.md` to verify each item above cleanly.',
        '- Update `doc-draft.md` cleanly with final confirmed rules/behaviors (ZERO `[NEEDS VERIFICATION]` tags) and apply the confirmed deltas to the live Google Doc.',
      ].join('\n')
    : '';
  const hugoAppend = [buildDocHugoInstructions(item, scope), followupBlock].filter(Boolean).join('\n');

  need(await runZeroTokenJob(id, `doc-prep-${ts}`, ({ statusFile }) =>
    runPlaywrightDocPrep({
      id,
      scope,
      pacxRoot: PACX,
      taskDir: td,
      reportDir: rd,
      runDir: RUN,
      statusFile,
      allowMissingCsv: true,
      targetTaskId: item.linkedTaskId || null,
      scanContext: {
        sourceSummary: item.sourceSummary || '',
        stagingSummary: item.stagingSummary || '',
        note: [item.note || '', `Hugo editMode: ${normalizeDocEditMode(item.editMode).toUpperCase()}`].filter(Boolean).join('\n'),
      },
      authBotRoot: cfg.authBot?.root,
    }),
  { browser: true, timeoutMin: 10 }));

  if (canResumePublish) {
    log('doc-batch', `${id}: resuming Phase 2 publish from existing doc-draft.md (skipping doc-draft & doc-diagrams)`);
  } else {
    const draftRes = await runJob(J(id, targetSite, `doc-draft-${ts}`, 'doc-draft', 'docDraft', {
      browser: false,
      aiSpec: item.aiSpec || undefined,
      vars: { DOC_SCOPE: scope },
      append: hugoAppend,
    }));
    need(draftRes);

    await runZeroTokenJob(id, `doc-diagrams-${ts}`, ({ statusFile }) =>
      runPlaywrightRenderMermaid({ id, pacxRoot: PACX, taskDir: td, reportDir: rd, runDir: RUN, statusFile }),
    { playwright: true, timeoutMin: 5 });
  }

  const draftMeta = readJson(path.join(td, 'doc-draft.json'), null);
  prepareDocPublishBundle({ id, taskDir: td, reportDir: rd });

  if (applyMode !== 'draft-only') {
    const resumeNotes = partialBefore.hasPartialPublish || canResumePublish
      ? [
          '',
          '## Resume Partial Publish (CRITICAL — do NOT repeat already-applied edits)',
          '- Inspect live Google Doc and `orchestrator/doc-context.md` first: any edit already present in the Doc MUST be skipped cleanly (do NOT duplicate).',
          '- Complete ALL remaining unapplied edits (`Not done`), `Version Summary`, `Cover`, and `TOC`.',
          '- If `browser_batch` is denied or unavailable, NEVER stop — proceed step-by-step with `computer` (`left_click`, `type`, `key`, Google Docs `Insert > Table`).',
          partialBefore.phase2Section ? `\n### Previous Phase 2 State\n${partialBefore.phase2Section}` : '',
        ].filter(Boolean).join('\n')
      : '';
    const publishAppend = [hugoAppend, resumeNotes].filter(Boolean).join('\n');
    const pwPub = await runZeroTokenJob(id, `doc-pw-publish-${ts}`, ({ statusFile }) =>
      runPlaywrightDocPublish({
        id, scope, pacxRoot: PACX, taskDir: td, reportDir: rd, runDir: RUN,
        expectedVersion: draftMeta?.newVersion || '', statusFile, authBotRoot: cfg.authBot?.root,
      }), { browser: true, timeoutMin: T.docPublish || 20 });
    if (pwPub.fallbackAi) {
      need(await runJob(J(id, targetSite, `doc-publish-${ts}`, 'doc-publish', 'docPublish', {
        browser: true,
        vars: { DOC_SCOPE: scope },
        append: publishAppend,
      })));
      const ver: any = await runPlaywrightDocVerify({ pacxRoot: PACX, taskDir: td, runDir: RUN, expectedVersion: draftMeta?.newVersion || '', authBotRoot: cfg.authBot?.root });
      if (ver && !ver.ok && !ver.skipped) log(id, `doc post-verify warnings: ${(ver.errors || []).join('; ')}`);
    }
  }

  return {
    slug: id,
    newVersion: draftMeta?.newVersion || null,
    checkedFollowupIds: checkedFollowups.map((f) => f.id),
    lastReport: fs.existsSync(path.join(rd, 'doc-report.md')) ? `outputs/reports/${id}/doc-report.md` : null,
    lastDraft: fs.existsSync(path.join(rd, 'doc-draft.md')) ? `outputs/reports/${id}/doc-draft.md` : null,
    lastChangeRecord: fs.existsSync(path.join(PACX, 'project', 'docs', 'drafts', `${id}-doc-change-record.md`))
      ? `project/docs/drafts/${id}-doc-change-record.md`
      : null,
  };
}

async function runDocBatchCommand(itemIds: string[], { targetSite = cfg.defaultSite, applyMode = 'live', resume = false, followup = false }: { targetSite?: string; applyMode?: string; resume?: boolean; followup?: boolean } = {}) {
  try { fs.unlinkSync(docBatchStopFile()); } catch {}
  const initPlan = loadDocPlan();
  initPlan.batchRunning = true;
  initPlan.batchPid = process.pid;
  initPlan.batchStartedAt = now();
  initPlan.applyMode = applyMode;
  saveDocPlan(initPlan);

  const selectedChain: any[] = resolveChain(ai, { key: 'doc-draft', kind: 'docDraft', browser: false });
  const aiModelLabel = selectedChain.map((a) => `${a.provider}:${a.model}`).join(' → ');

  try {
    for (const itemId of itemIds) {
      if (fs.existsSync(docBatchStopFile())) {
        const stoppedPlan = loadDocPlan();
        for (const it of stoppedPlan.items || []) {
          if (itemIds.includes(it.id) && (it.status === 'QUEUED' || it.status === 'RUNNING')) it.status = 'STOPPED';
        }
        saveDocPlan(stoppedPlan);
        log('doc-batch', 'stopped by Hugo');
        break;
      }

      const planNow = loadDocPlan();
      const target = (planNow.items || []).find((x: any) => x.id === itemId);
      if (!target) continue;
      if (target.docSection) target.docSection = cleanDocHeading(target.docSection);
      const itemDraftChain: any[] = resolveChain(ai, { key: 'doc-draft', kind: 'docDraft', browser: false, aiSpec: target.aiSpec || undefined });
      const itemPublishChain: any[] = applyMode === 'draft-only' ? [] : resolveChain(ai, { key: 'doc-publish', kind: 'docPublish', browser: true });
      const itemAiLabel = [itemDraftChain.map((a) => `${a.provider}:${a.model}`).join(' → '), itemPublishChain.length ? `pub:${itemPublishChain[0].provider}:${itemPublishChain[0].model}` : ''].filter(Boolean).join(' | ');
      target.status = 'RUNNING';
      target.aiModel = itemAiLabel || aiModelLabel;
      target.lastError = null;
      target.updatedAt = now();
      saveDocPlan(planNow);
      log('doc-batch', `start "${target.title}" -> Doc section "${target.docSection}" (${target.aiModel}, editMode=${normalizeDocEditMode(target.editMode)}, apply=${applyMode}, resume=${resume}, followup=${followup})`);

      try {
        const out = await runDocPlanItem(target, { targetSite, applyMode, resume, followup });
        const afterPlan = loadDocPlan();
        const doneItem = (afterPlan.items || []).find((x) => x.id === itemId);
        if (doneItem) {
          doneItem.status = 'DONE';
          doneItem.lastReport = out.lastReport;
          doneItem.lastDraft = out.lastDraft;
          doneItem.lastChangeRecord = out.lastChangeRecord;
          doneItem.newVersion = out.newVersion;
          doneItem.lastError = null;
          const allF: any[] = readDocDraftFollowups(PACX, docItemSlug(doneItem), doneItem);
          const doneIds = new Set(out.checkedFollowupIds || []);
          if (allF.length) {
            doneItem.followups = allF.map((f) => (doneIds.has(f.id) ? { ...f, done: true, checked: false } : f));
          }
          doneItem.updatedAt = now();
          saveDocPlan(afterPlan);
        }
        // Keep state/<docSlug>.json synchronized so finished Doc items never leave fake orphan RUNNING desks on the 2D floor.
        const stPath = stateFile(out.slug);
        if (fs.existsSync(stPath)) {
          const stDoc = loadTask(out.slug);
          stDoc.stage = 'DONE';
          stDoc.message = `Doc hoàn tất (${target.docSection || out.slug}${out.newVersion ? ' v' + out.newVersion : ''})`;
          for (const j of Object.values(stDoc.jobs || {}) as any[]) {
            if (j.status === 'RUNNING' || j.status === 'QUEUED') {
              j.status = 'STOPPED (superseded)';
              j.endedAt = j.endedAt || now();
            }
          }
          saveTask(stDoc);
        }
        log('doc-batch', `DONE "${target.title}" -> ${out.lastReport || out.lastDraft}`);
      } catch (err) {
        const slug = docItemSlug(target);
        const stPath = stateFile(slug);
        const msg = String(err?.message || err).split(/\r?\n/)[0].slice(0, 240);
        if (fs.existsSync(stPath)) {
          const stDoc = loadTask(slug);
          stDoc.stage = 'FAILED';
          stDoc.message = msg;
          for (const j of Object.values(stDoc.jobs || {}) as any[]) {
            if ((j.status === 'RUNNING' || j.status === 'QUEUED') && (!j.pid || !pidAlive(j.pid))) {
              j.status = 'STOPPED';
              j.endedAt = j.endedAt || now();
            }
          }
          saveTask(stDoc);
        }
        const errPlan = loadDocPlan();
        const failItem = (errPlan.items || []).find((x) => x.id === itemId);
        if (failItem) {
          failItem.status = 'FAILED';
          failItem.lastError = msg;
          failItem.updatedAt = now();
          saveDocPlan(errPlan);
        }
        log('doc-batch', `FAILED "${target.title}": ${msg}`);
      }
    }
  } finally {
    const fin = loadDocPlan();
    if (!fin.batchPid || fin.batchPid === process.pid || !pidAlive(fin.batchPid)) {
      fin.batchRunning = false;
      fin.batchPid = null;
      fin.batchEndedAt = now();
      saveDocPlan(fin);
      try { fs.unlinkSync(docBatchStopFile()); } catch {}
    }
  }
}

/** Close-out (rules/11): Hugo confirmed (`bot close <ID>`). Check + manifest by an agent, move by tools/close-task.cmd, then CLOSED in task-index. */
const closeTask = (id, site, includeLocal) => withTask(id, site, async () => {
  const rep = path.join(reportDir(id), 'report.md');
  if (!fs.existsSync(rep) || !/Release Gate/i.test(fs.readFileSync(rep, 'utf8'))) throw new Halt('BLOCKED', `close-out needs playbook 08 first: ${rep} with Audit and Release Gate`);
  if (usePwScripts) {
    need(await runZeroTokenJob(id, `close-${stamp()}`, ({ statusFile }) =>
      runPlaywrightClose({
        id, pacxRoot: PACX, reportDir: reportDir(id), runDir: RUN,
        includeLocalEvidence: includeLocal, statusFile, authBotRoot: cfg.authBot?.root,
      }), { browser: true, timeoutMin: T.close || 20 }));
  } else {
    need(await runJob(J(id, site, `close-${stamp()}`, 'close', 'close', { vars: { LOCAL_EVIDENCE_RULE: includeLocal ? '(Hugo asked to include it: add it to the manifest too)' : 'unless Hugo asks (he did not)' } })));
  }
  if (!fs.existsSync(path.join(reportDir(id), 'cleanup-manifest.txt'))) throw new Halt('FAILED', 'cleanup-manifest.txt missing after the close job');
  const preview = spawnSync('cmd', ['/c', 'tools\\close-task.cmd', id, '-WhatIf'], { cwd: PACX, encoding: 'utf8', windowsHide: true, input: '\r\n' });
  log(id, `close-task preview: ${(preview.stdout || '').trim().split(/\r?\n/).slice(-2).join(' | ')}`);
  const mv = spawnSync('cmd', ['/c', 'tools\\close-task.cmd', id], { cwd: PACX, encoding: 'utf8', windowsHide: true, input: '\r\n' });
  log(id, `close-task: ${(mv.stdout || '').trim().split(/\r?\n/).slice(-3).join(' | ')}`);
  if (mv.status !== 0 || !fs.existsSync(path.join(PACX, '_to_delete', id, 'cleanup-log.txt'))) throw new Halt('FAILED', `close-task.cmd failed (exit ${mv.status}): ${(mv.stderr || mv.stdout || '').trim().slice(0, 300)}`);
  await runStateMergeStage(id, site, {
    key: `close-state-${stamp()}`,
    statusDir: path.join(DIRS.state, 'close', id),
    isCloseOut: true,
    append: `## Close-out (takes precedence)\nHugo confirmed #${id} closed; its files were moved to _to_delete/${id}/ (log: _to_delete/${id}/cleanup-log.txt). Do NOT read outputs/reports/${id}/ (moved). Only: set the #${id} row of project/knowledge/task-index.md to state CLOSED with today's date (keep the summary written at playbook 08), append one activity-log line, refresh briefing and handoff, run node tools/check-workspace.js.`,
  });
  throw new Halt('CLOSED', `#${id} closed: files moved to _to_delete/${id}/ (Hugo deletes that folder himself)`);
});

/** D-WS-167 Preflight: checks task-index.md before any action/session. */
function checkTaskIndexState(id) {
  const taskIndexFile = path.join(PACX, 'project', 'knowledge', 'task-index.md');
  if (!fs.existsSync(taskIndexFile)) return null;
  const lines = fs.readFileSync(taskIndexFile, 'utf8').split(/\r?\n/);
  const cleanId = String(id).replace(/^#/, '').trim();
  for (const line of lines) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 4 || /^Task ID$/i.test(cells[0]) || /^-+$/.test(cells[0])) continue;
    const rowId = cells[0].replace(/^#/, '').trim();
    if (rowId === cleanId) {
      const rawState = cells[3] || '';
      const isClosed = /^CLOSED\b/i.test(rawState);
      return { id: cleanId, feature: cells[1], rawState, isClosed };
    }
  }
  return null;
}

function autoResolveTaskQuestions(id, { reason = '', markApplied = true } = {}) {
  const aqCfg = readJson(path.join(HERE, 'config', 'bot.json'), cfg)?.autoQuestions || cfg.autoQuestions;
  if (aqCfg && aqCfg.enabled === false) return { resolvedCount: 0, items: [] };
  const cleanId = String(id).replace(/^#/, '').trim();
  const res = autoResolveQuestions(reportDir(cleanId), { pacxRoot: PACX, id: cleanId, markApplied });
  if (res.resolvedCount > 0) {
    log(cleanId, `auto-decided ${res.resolvedCount} open question(s)${reason ? ` (${reason})` : ''} using QA assumptions`);
  }
  return res;
}

async function withTask(id: string, site: string, fn: (t: any) => Promise<any>, opts: Record<string, any> = {}) {
  const cleanId = String(id).replace(/^#/, '').trim();
  // Preflight D-WS-167: check task-index.md before running
  if (!opts.reopen && !flag('reopen') && !flag('force')) {
    const row = checkTaskIndexState(cleanId);
    if (row?.isClosed) {
      log(cleanId, `HALT D-WS-167 Preflight: Task #${cleanId} đã ở trạng thái CLOSED trong task-index.md (${row.rawState}). Không tự ý chạy lại.`);
      return { id: cleanId, state: 'CLOSED', message: `D-WS-167 Preflight: Task #${cleanId} đã CLOSED trong task-index.md (${row.rawState}). Dùng --reopen nếu muốn chạy lại.` };
    }
  }
  const lock = path.join(DIRS.state, `task-${cleanId}.lock`);
  if (!tryTake(lock, 6 * 3600e3)) { log(cleanId, 'another session already runs this task, skipped'); return { id: cleanId, state: 'LOCKED' }; }
  try {
    fs.rmSync(stopFlag(cleanId), { force: true });
    undismissTask(cleanId);
    const t = loadTask(cleanId);
    const targetSites = String(site || cfg.defaultSite).split(/[\s,]+/).filter(Boolean);
    t.site = targetSites.join(', ') || cfg.defaultSite;
    t.startedAt = now();
    t.profile = ai.profileName;
    saveTask(t);
    await fn(t);
    autoResolveTaskQuestions(cleanId, { reason: 'done' });
  } catch (e) {
    autoResolveTaskQuestions(cleanId, { reason: e instanceof Halt ? e.state : 'error' });
    const t = loadTask(cleanId);
    if (e instanceof Halt) {
      t.stage = e.state; t.message = e.message; t.history.push({ at: now(), state: e.state, message: e.message }); saveTask(t);
      log(cleanId, `HALT ${e.state}: ${e.message}`);
      return { id: cleanId, state: e.state, message: e.message };
    }
    t.stage = 'ERROR'; t.message = String(e.stack || e); saveTask(t);
    log(cleanId, `ERROR ${e.message}`);
    return { id: cleanId, state: 'ERROR', message: e.message };
  } finally { try { fs.unlinkSync(lock); } catch {} }
  return { id: cleanId, state: 'DONE' };
}

/* ---------- auto / watch (Q13-Q14: resume unfinished tasks, retest "Ready for Retest") ---------- */
const listTasks = () =>
  fs.readdirSync(DIRS.state)
    .filter((f) => /^[^_].*\.json$/.test(f) && f !== 'alerts.json' && f !== 'backup.json')
    .map((f) => readJson(path.join(DIRS.state, f), null))
    .filter((t) => t && t.id != null && t.jobs && typeof t.jobs === 'object');

/** The sites a task was started with ("SG, MY" -> "SG,MY"); fallback for a task the bot has not run yet. */
function taskSites(id, fallback) {
  try { const s = String(loadTask(id)?.site || '').split(/[s,]+/).filter((x) => /^(SG|MY|TH|PH)$/i.test(x)); return s.length ? s.join(',') : fallback; } catch { return fallback; }
}

const watchPolicyFile = () => path.join(DIRS.state, '_watch-policy.json');
function isWatchAutoAiEnabled() {
  const liveCfg = readJson(path.join(HERE, 'config', 'bot.json'), cfg);
  const policy = readJson(watchPolicyFile(), null);
  if (policy && typeof policy.autoResumeAi === 'boolean') return policy.autoResumeAi;
  if (fs.existsSync(path.join(DIRS.state, 'WATCH_AUTO_AI_ON'))) return true;
  return liveCfg?.watch?.autoResumeAi === true;
}

function isAllowInProgressEnabled() {
  const liveCfg = readJson(path.join(HERE, 'config', 'bot.json'), cfg);
  const policy = readJson(watchPolicyFile(), null);
  if (policy && typeof policy.allowInProgress === 'boolean') return policy.allowInProgress;
  if (fs.existsSync(path.join(DIRS.state, 'ALLOW_IN_PROGRESS_ON'))) return true;
  return liveCfg?.watch?.allowInProgressTasks === true;
}

function loadTaskPriorityMap() {
  const map = new Map();
  const trelloRoot = process.env.PACX_BOT_TRELLOBOT || 'S:\\work-space\\trello-claude-bot';
  const briefs = readJson(path.join(trelloRoot, 'data', 'card-briefs.json'), {});
  for (const b of Object.values(briefs || {}) as any[]) {
    const tid = String(b?.taskId || '').replace(/^#/, '').trim();
    if (!tid) continue;
    const pri = classifyCardPriority(b.labels);
    map.set(tid, {
      priority: b.priority || pri.label || '',
      priorityRank: Number.isFinite(b.priorityRank) ? b.priorityRank : pri.rank,
    });
  }
  const watchReady = readJson(path.join(DIRS.state, '_watch_ready.json'), null);
  for (const entry of [...(watchReady?.resume || []), ...(watchReady?.retest || [])]) {
    const tid = String(entry?.id || '').replace(/^#/, '').trim();
    if (!tid) continue;
    const rank = Number.isFinite(entry.priorityRank) ? entry.priorityRank : classifyCardPriority(entry.labels).rank;
    const prev = map.get(tid);
    if (!prev || rank < prev.priorityRank) {
      map.set(tid, { priority: entry.priority || prev?.priority || '', priorityRank: rank });
    }
  }
  return map;
}

function sortTaskIdsByPriority(ids, priMap = loadTaskPriorityMap()) {
  return [...ids]
    .map((id, idx) => {
      const clean = String(id).replace(/^#/, '').trim();
      const hit = priMap.get(clean);
      return { id: clean, idx, priority: hit?.priority || '', rank: Number.isFinite(hit?.priorityRank) ? hit.priorityRank : 7 };
    })
    .sort((a, b) => (a.rank - b.rank) || (a.idx - b.idx));
}

async function runSecurityAuditAiJob({ targetSite = cfg.defaultSite, scope = '' } = {}) {
  const startedAt = now();
  const secRunId = `sec-${stamp()}`;
  const secOutRel = `outputs/security-runs/${secRunId}`;
  const secOutDir = path.join(PACX, secOutRel);
  setSuiteRunningState(RUN, 'securityAi', { running: true, pid: process.pid, startedAt, site: targetSite, secRunId });
  try {
    const baseline = await runSecurityStaticAndHeadersSuite({ pacxRoot: PACX, runDir: RUN, site: targetSite });
    fs.mkdirSync(secOutDir, { recursive: true });
    const ctxRel = `${secOutRel}/context.json`;
    fs.writeFileSync(path.join(PACX, ctxRel), JSON.stringify({
      generatedAt: startedAt,
      site: targetSite,
      scope: scope || 'Backend Express API, Auth/Session, Multi-Org Isolation, Payment Webhooks, Storefront & Portal',
      baseline,
      skillDir: '.claude/skills/security-audit',
    }, null, 2) + '\n');

    const res = await runJob(J('_security', targetSite, secRunId, 'security-audit', 'securityAudit', {
      browser: false,
      vars: {
        SEC_OUT_DIR: secOutRel,
        SEC_CONTEXT_FILE: ctxRel,
        SEC_SCOPE: scope || 'Backend Express API, Auth/Session, Multi-Org BOLA/IDOR, Stripe/Xendit Webhooks, Storefront & Portal',
      },
    }));
    const validation = await validateCloudflareSecurityOutputs({ pacxRoot: PACX, secOutDir });
    const findingsDoc = readJson(path.join(secOutDir, 'findings.json'), null);
    const findingsList = Array.isArray(findingsDoc) ? findingsDoc : (findingsDoc?.findings || []);
    const counts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
    for (const f of findingsList) {
      const sv = String(f?.severity || '').toLowerCase();
      if (sv === 'critical') counts.critical++;
      else if (sv === 'high') counts.high++;
      else if (sv === 'medium') counts.medium++;
      else if (sv === 'low') counts.low++;
      else counts.info++;
    }
    const out = {
      kind: 'securityAi',
      secRunId,
      site: targetSite,
      startedAt,
      endedAt: now(),
      jobStatus: res.status,
      validatorOk: validation.ok,
      validatorErrors: validation.errors,
      outDir: secOutRel,
      findingsCount: findingsList.length,
      counts,
      topFindings: findingsList.slice(0, 8).map((f) => ({
        id: f.id || '',
        severity: f.severity || '',
        title: f.title || f.summary || '',
        location: f.file || f.location || '',
      })),
      overall: res.status !== 'DONE' ? 'FAIL' : (counts.critical + counts.high > 0) ? 'FAIL' : (counts.medium > 0 ? 'WARN' : 'PASS'),
    };
    const autoJson = path.join(RUN, 'state', 'automation', 'security-ai-latest.json');
    writeJson(autoJson, out);
    return out;
  } finally {
    setSuiteRunningState(RUN, 'securityAi', { running: false, pid: null, endedAt: now() });
  }
}

async function autoOnce(site: string, opts: Record<string, any> = {}) {
  const L = readPacxLock();
  if (L.held && !L.stale && !L.byBot) { log('auto', `PACX LOCK held by another session (${L.line}); skipped this round`); return []; }
  const knownTasks = listTasks().filter((t) => !FINISHED.has(t.stage));
  const known = knownTasks.map((t) => `#${t.id}:${t.stage}`).join(', ') || '(none)';
  const allowInProgress = Boolean(opts.allowInProgress ?? (argv.includes('--allow-in-progress') || isAllowInProgressEnabled()));
  const key = `scan-${stamp()}`;
  const scanFile = path.join(taskDir('_scan'), `${key}.json`);
  const r = usePwScripts
    ? await runZeroTokenJob('_scan', key, ({ statusFile }) =>
        runPlaywrightScan({
          pacxRoot: PACX, knownTasks, scanFile, statusFile,
          dismissedIds: getDismissedIds(), runDir: RUN, authBotRoot: cfg.authBot?.root, allowInProgress,
        }), { browser: true, timeoutMin: T.scan || 15 })
    : await runJob(J('_scan', site, key, 'scan', 'scan', { vars: { KNOWN_TASKS: known, SCAN_FILE: scanFile } }));
  if (r.status !== 'DONE') { log('auto', `scan -> ${r.status}`); return []; }
  const scan = readJson(scanFile, null);
  if (!scan) { log('auto', `scan file missing: ${scanFile}`); return []; }
  for (const s of scan.skip || []) log('auto', `skip #${s.id}: ${s.reason}`);
  const resume = (scan.resume || []).map((x) => String(x.id));
  const retest = (scan.retest || []).filter((x) => !resume.includes(String(x.id)));
  log('auto', `resume: ${resume.join(', ') || '-'} | retest: ${retest.map((x) => `#${x.id}[${(x.cases || []).join(',')}]`).join(' ') || '-'}`);
  // Also auto-recover tasks previously paused in BLOCKED (VPN/staging unreachable) once VPN connects
  const dismissed = getDismissedIds();
  const vpnBlocked = listTasks()
    .filter((t) => !dismissed.has(String(t.id)) && t.stage === 'BLOCKED' && /staging unreachable|vpn|preflight|smoke gate/i.test(String(t.message || '')))
    .map((t) => String(t.id))
    .filter((tid) => !resume.includes(tid));
  const extraResume: string[] = [];
  if (vpnBlocked.length && (await probeStagingReachable(site.split(/[\s,]+/)[0] || 'SG'))) {
    clearPreflightCache();
    extraResume.push(...vpnBlocked);
    log('auto', `VPN/staging reachable again -> recovery ready for BLOCKED tasks: ${vpnBlocked.map((x) => '#' + x).join(', ')}`);
  }

  const liveCfg = readJson(path.join(HERE, 'config', 'bot.json'), cfg);
  const watchAutoAi = opts.autoAi ?? (!opts.fromWatch || isWatchAutoAiEnabled() || argv.includes('--auto-ai'));
  const autoRetestAi = opts.autoRetest ?? (liveCfg?.watch?.autoRetestAi === true);
  writeJson(path.join(DIRS.state, '_watch_ready.json'), {
    generatedAt: scan.generatedAt || now(),
    zeroTokenScan: usePwScripts,
    autoResumeAi: watchAutoAi,
    autoRetestAi,
    allowInProgress,
    resume: scan.resume || [],
    retest,
    skipCount: (scan.skip || []).length,
    vpnRecovered: extraResume,
  });

  if (!watchAutoAi) {
    const readyList = [...resume, ...extraResume].map((x) => '#' + x).join(', ') || '-';
    const retestList = retest.map((x) => '#' + x.id).join(', ') || '-';
    log('auto', `0-token watch guard: autoResumeAi=false -> skipping automatic AI runs (ready: ${readyList} | retest: ${retestList})`);
    return [];
  }

  const priMap = loadTaskPriorityMap();
  const orderedResume = sortTaskIdsByPriority([...resume, ...extraResume], priMap);
  const activeRetest = opts.fromWatch && !autoRetestAi
    ? []
    : [...retest].sort((a, b) => (a.priorityRank ?? priMap.get(String(a.id))?.priorityRank ?? 7) - (b.priorityRank ?? priMap.get(String(b.id))?.priorityRank ?? 7));
  if (orderedResume.length > 1) {
    log('auto', `priority order: ${orderedResume.map((x) => `#${x.id}${x.priority ? `[${x.priority}]` : ''}`).join(' -> ')}`);
  }
  return Promise.all([
    ...orderedResume.map((x) => runTask(x.id, taskSites(x.id, site), null, { allowInProgress })),
    ...activeRetest.map((x) => runTask(String(x.id), taskSites(String(x.id), site), null, { retest: true, cases: x.cases, allowInProgress })),
  ]);
}

function inWatchWindow(override?: { days?: number[]; startHour?: number; endHour?: number }) {
  const W = override || cfg.watch || {}; const { day, hour } = saigonParts();
  return (W.days || [1, 2, 3, 4, 5]).includes(day) && hour >= (W.startHour ?? 8) && hour < (W.endHour ?? 18);
}

/* ---------- CLI ---------- */
const localFile = path.join(RUN, 'config', 'ai.local.json');
const summary = (res) => { console.log('\n=== SUMMARY ==='); for (const r of res) console.log(`#${r.id}: ${r.state}${r.message ? ' - ' + r.message : ''}`); };

function printStatus() {
  const rows = listTasks();
  const slots = fs.readdirSync(DIRS.slots).filter((f) => /\.lock$/.test(f)).map((f) => f.replace('.lock', ''));
  console.log(`Active slots: ${slots.join(', ') || '(none)'}   default profile: ${ai.profileName}   PACX LOCK: ${readPacxLock().line}`);
  console.log('ID'.padEnd(8) + 'Site'.padEnd(6) + 'Profile'.padEnd(12) + 'Round'.padEnd(7) + 'State'.padEnd(19) + 'Jobs done/run/other'.padEnd(21) + 'Cost USD'.padEnd(10) + 'Message');
  let total = 0;
  for (const t of rows) {
    const js: any[] = Object.values(t.jobs || {});
    const c = (s: string) => js.filter((j) => j.status === s).length;
    const msg = String(t.message || '').split(/\r?\n/)[0];
    total += t.cost?.usd || 0;
    console.log(String(t.id).padEnd(8) + String(t.site || '').padEnd(6) + String(t.profile || '').padEnd(12) + String(t.retestRound || 1).padEnd(7) + String(t.stage).padEnd(19) + `${c('DONE')}/${c('RUNNING')}/${js.length - c('DONE') - c('RUNNING')}`.padEnd(21) + (t.cost ? t.cost.usd.toFixed(2) : '-').padEnd(10) + msg);
  }
  if (rows.length) console.log(`Total cost (claude jobs): ${total.toFixed(2)} USD - per task and job kind: state/<ID>.json "cost"`);
}
function showAi() {
  console.log(`profile: ${ai.profileName}   (providers: ${Object.entries(ai.providers).map(([k, p]: [string, any]) => `${k}=${binExists(p.bin) ? 'found' : 'NOT installed'}`).join(', ')})`);
  for (const r of describe(ai, KIND_META) as any[]) console.log(r.kind.padEnd(14) + r.chain);
}

/** Records one of Hugo's approvals (same file the CLI writes). Returns the gate file name; throws on a bad request. */
function approveGate(id: string, what: string) {
  const t = loadTask(id);
  const map: Record<string, string | null> = { gate2: 'gate2.approved', review: 'review.accepted', gate5: 'gate5.approved', gap: t.gapRound ? `gap-r${t.gapRound}.approved` : null };
  if (!map[what]) throw new Error(what === 'gap' ? `no gap cases waiting for #${id}` : `unknown approval '${what}' (gate2|gap|review|gate5)`);
  fs.writeFileSync(gate(id, map[what]), `${now()}
`);
  log(id, `approve ${what} recorded`);
  return map[what];
}

/** Starts `bot <args>` as its own background process (= one more parallel session); output goes to logs/session-<name>.log. */
function spawnSession(name, args) {
  const out = fs.openSync(path.join(DIRS.logs, `session-${name}.log`), 'a');
  const child = spawn(process.execPath, botEntryArgs(args), { cwd: HERE, env: process.env, detached: true, stdio: ['ignore', out, out], windowsHide: true });
  child.unref(); fs.closeSync(out);
  return child.pid;
}

const dismissedFile = () => path.join(DIRS.state, '_dismissed.json');
function getDismissedIds(): Set<string> {
  const d = readJson(dismissedFile(), { ids: [] });
  return new Set<string>(Array.isArray(d?.ids) ? d.ids.map(String) : []);
}
function undismissTask(id) {
  const cleanId = String(id).replace(/^#/, '');
  const set = getDismissedIds();
  if (set.delete(cleanId)) writeJson(dismissedFile(), { ids: [...set], updatedAt: now() });
}

/** Immediately stops any running jobs/session for `<id>` and marks `state/<id>.json` as CLOSED (mid-way abort). */
function abortTaskNow(id: string, reason?: string) {
  const cleanId = String(id).replace(/^#/, '');
  fs.writeFileSync(stopFlag(cleanId), now());
  const t = loadTask(cleanId);
  for (const j of Object.values(t.jobs || {}) as any[]) {
    if (j.status === 'RUNNING' || j.status === 'QUEUED') {
      if (j.pid) { try { killTree(j.pid); } catch {} }
      if (j.botPid && j.botPid !== process.pid) { try { killTree(j.botPid); } catch {} }
      j.status = 'STOPPED';
      j.endedAt = now();
    }
  }
  const sessLock = path.join(DIRS.state, `task-${cleanId}.lock`);
  const lockInfo = readJson(sessLock, null);
  if (lockInfo?.pid && lockInfo.pid !== process.pid) { try { killTree(lockInfo.pid); } catch {} }
  try { fs.unlinkSync(sessLock); } catch {}

  const msg = String(reason || 'Đã đóng ngang (huỷ giữa chừng bởi Hugo)').trim();
  t.stage = 'CLOSED';
  t.message = msg;
  t.history = Array.isArray(t.history) ? t.history : [];
  t.history.push({ at: now(), state: 'CLOSED', message: msg });
  saveTask(t);
  log(cleanId, `abort/force-close mid-way -> CLOSED (${msg})`);
  return t;
}

/** Stops any running processes for `<id>`, removes bot state/log/gate files + PACX report outputs
 * (`outputs/reports/<id>`, `outputs/evidence/<id>`, `outputs/bugs/<id>`, `_to_delete/<id>`),
 * and deletes `qa_tasks/<id>` from Cloud Firestore — NEVER touches `tests/tasks/<id>` task scripts. */
function deleteTaskFilesNow(id: string, opts: boolean | Record<string, any> = false) {
  const cleanId = String(id).replace(/^#/, '');
  if (!/^[A-Za-z0-9_-]{1,48}$/.test(cleanId)) throw new Error('ID task không hợp lệ');
  const purgePacx = typeof opts === 'boolean' ? opts : Boolean(opts?.purgePacx);
  const purgeReports = typeof opts === 'object' && opts !== null && opts.purgeReports === false ? false : true;
  const targetPacx = typeof opts === 'object' && opts?.pacxRoot ? opts.pacxRoot : PACX;
  const allowPacxDelete = Boolean(targetPacx && fs.existsSync(targetPacx) && (!process.env.PACX_BOT_HOME || path.resolve(RUN) === path.resolve(HERE) || typeof opts === 'object' && opts?.pacxRoot || purgePacx));

  // 1. Kill any running processes for this task first
  if (fs.existsSync(stateFile(cleanId))) {
    const t = loadTask(cleanId);
    for (const j of Object.values(t.jobs || {}) as any[]) {
      if (j.pid) { try { killTree(j.pid); } catch {} }
      if (j.botPid && j.botPid !== process.pid) { try { killTree(j.botPid); } catch {} }
    }
  }
  const sessLock = path.join(DIRS.state, `task-${cleanId}.lock`);
  const lockInfo = readJson(sessLock, null);
  if (lockInfo?.pid && lockInfo.pid !== process.pid) { try { killTree(lockInfo.pid); } catch {} }

  // 2. Remove state/<id>.json, locks, logs/<id>, gates/<id>.*, .generated/<id>.*
  const removed: string[] = [];
  const rmFile = (p: string, label: string) => {
    if (fs.existsSync(p)) {
      try { fs.rmSync(p, { recursive: true, force: true }); removed.push(label); } catch {}
    }
  };
  rmFile(stateFile(cleanId), `state/${cleanId}.json`);
  rmFile(sessLock, `state/task-${cleanId}.lock`);
  rmFile(path.join(DIRS.state, 'close', cleanId), `state/close/${cleanId}`);
  rmFile(path.join(DIRS.logs, cleanId), `logs/${cleanId}/`);
  rmFile(path.join(DIRS.logs, `session-${cleanId}.log`), `logs/session-${cleanId}.log`);

  if (fs.existsSync(DIRS.gates)) {
    for (const f of fs.readdirSync(DIRS.gates)) {
      if (f.startsWith(`${cleanId}.`)) rmFile(path.join(DIRS.gates, f), `gates/${f}`);
    }
  }
  if (fs.existsSync(DIRS.gen)) {
    for (const f of fs.readdirSync(DIRS.gen)) {
      if (f.startsWith(`${cleanId}.`)) rmFile(path.join(DIRS.gen, f), `.generated/${f}`);
    }
  }

  // Clean task reports & evidence only; NEVER touch tools/pipeline/qa-repo/tests/tasks/<id> scripts
  if (allowPacxDelete && (purgeReports || purgePacx)) {
    rmFile(path.join(targetPacx, '_to_delete', cleanId), `PACX/_to_delete/${cleanId}`);
    rmFile(path.join(targetPacx, 'outputs', 'reports', cleanId), `PACX/outputs/reports/${cleanId}`);
    rmFile(path.join(targetPacx, 'outputs', 'evidence', cleanId), `PACX/outputs/evidence/${cleanId}`);
    rmFile(path.join(targetPacx, 'outputs', 'bugs', cleanId), `PACX/outputs/bugs/${cleanId}`);
  }

  // 3. Remove task document from Cloud Firestore if configured
  queueFirestoreDelete('qa_tasks', cleanId, { runDir: RUN, rootDir: HERE });

  // 4. Record in state/_dismissed.json so open rows in PACX task-index.md do not re-surface until run again
  const set = getDismissedIds();
  set.add(cleanId);
  writeJson(dismissedFile(), { ids: [...set], updatedAt: now() });

  log(cleanId, `deleted task reports & local files (scripts kept if any): ${removed.join(', ') || '(dismissed from index)'}`);
  return removed;
}

/** Dashboard buttons (POST /api/action). Each action does exactly what the matching bot command does. */
function dashboardAction(o: Record<string, any> = {}): any {
  const idOk = (x: any) => /^[A-Za-z0-9_-]{1,48}$/.test(String(x ?? ''));
  const siteOk = (x: string) => ['SG', 'MY', 'TH', 'PH'].includes(x);
  const TASK_DISPATCH_ACTIONS = new Set(['run', 'retest', 'approve', 'apply-answers', 'watch-auto-ai', 'allow-in-progress', 'scan-now', 'retry-blocked']);
  if (cfg.watch?.taskOrchestration === false && TASK_DISPATCH_ACTIONS.has(String(o.action || ''))) {
    throw new Error('Giao và chạy test task đã tắt ở pacx-qa-workspace — dùng trello-claude-bot (:3000) + Claude CLI (/qa-run tại S:\\JOB\\PACX\\PACX).');
  }
  if (o.action === 'run') {
    const ids = [...new Set((Array.isArray(o.ids) ? o.ids : []).map(String))];
    const rawSites = Array.isArray(o.sites) && o.sites.length
      ? o.sites
      : String(o.site || cfg.defaultSite).split(/[\s,]+/).filter(Boolean);
    const sites = [...new Set(rawSites.map((s) => String(s).toUpperCase()))];
    if (!ids.length || ids.length > 8 || !ids.every(idOk)) throw new Error('ID task không hợp lệ (tối đa 8 ID, chỉ chữ và số)');
    if (!sites.length || !sites.every(siteOk)) throw new Error('Các site phải thuộc SG, MY, TH, PH');

    // Preflight D-WS-167: check if any requested task is already CLOSED in task-index.md
    if (!o.reopen && !o.force) {
      const closedTasks: string[] = [];
      for (const id of ids) {
        const row = checkTaskIndexState(id);
        if (row?.isClosed) closedTasks.push(`#${id} (${row.rawState})`);
      }
      if (closedTasks.length) {
        throw new Error(`D-WS-167 Preflight: Task ${closedTasks.join(', ')} đã ở trạng thái CLOSED trong task-index.md. Dừng lại để tránh ghi đè file. Hãy xác nhận re-open nếu muốn chạy lại.`);
      }
    }

    const ordered = sortTaskIdsByPriority(ids);
    const siteArg = sites.join(',');
    const siteLabel = sites.join(', ');
    const validFrom = new Set(['plan', 'analyze', 'cases', 'review-cases', 'sheet', 'gate2', 'execute', 'review-results', 'bugs-audit', 'gate5']);
    const fromStage = o.from ? String(o.from) : '';
    if (fromStage && !validFrom.has(fromStage)) throw new Error(`Stage '${fromStage}' không hợp lệ`);
    for (const item of ordered) {
      undismissTask(item.id);
      if (o.skipSheet && !isDone(item.id, 'sheet')) {
        try {
          fs.mkdirSync(taskDir(item.id), { recursive: true });
          fs.writeFileSync(path.join(taskDir(item.id), 'sheet.status'), 'DONE\n');
          const t = loadTask(item.id);
          if (t.jobs?.sheet) { t.jobs.sheet.status = 'DONE'; saveTask(t); }
        } catch {}
      }
      if (fromStage === 'execute' && !hasGate(item.id, 'gate2.approved')) {
        try { approveGate(item.id, 'gate2'); } catch {}
      }
      const allowInProgress = o.allowInProgress !== false;
      const args = ['run', item.id, '--site', siteArg, ...(fromStage ? ['--from', fromStage] : []), ...(allowInProgress ? ['--allow-in-progress'] : [])];
      const pid = spawnSession(item.id, args);
      log(item.id, `dashboard: run --site ${siteLabel}${fromStage ? ` --from ${fromStage}` : ''}${allowInProgress ? ' [allow-in-progress]' : ''}${item.priority ? ` [${item.priority}]` : ''} (session pid ${pid})`);
    }
    const labelList = ordered.map((x) => `#${x.id}${x.priority ? ` (${x.priority})` : ''}`).join(' → ');
    return { message: `Đã mở ${ordered.length} phiên${fromStage ? ` (từ ${fromStage})` : ''} theo thứ tự ưu tiên [${labelList}] trên site [${siteLabel}].` };
  }
  if (o.action === 'retest') {
    const rawIds = Array.isArray(o.ids) ? o.ids : o.id ? [o.id] : [];
    const ids = [...new Set(rawIds.map((x) => String(x ?? '').replace(/^#/, '').trim()).filter(Boolean))];
    const rawSites = Array.isArray(o.sites) && o.sites.length
      ? o.sites
      : String(o.site || cfg.defaultSite).split(/[\s,]+/).filter(Boolean);
    const sites = [...new Set(rawSites.map((s) => String(s).toUpperCase()))];
    if (!ids.length || ids.length > 8 || !ids.every(idOk)) throw new Error('ID task không hợp lệ (tối đa 8 ID, chỉ chữ và số)');
    if (!sites.length || !sites.every(siteOk)) throw new Error('Các site phải thuộc SG, MY, TH, PH');
    const rawCases = Array.isArray(o.cases) ? o.cases : String(o.cases || '').split(/[\s,]+/).filter(Boolean);
    const casesList = rawCases.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0);
    const casesArg = casesList.length ? casesList.join(',') : '';
    const ordered = sortTaskIdsByPriority(ids);
    const siteArg = sites.join(',');
    const siteLabel = sites.join(', ');
    for (const item of ordered) {
      undismissTask(item.id);
      const allowInProgress = o.allowInProgress !== false;
      const args = ['retest', item.id, ...(casesArg && ordered.length === 1 ? [casesArg] : []), '--site', siteArg, ...(allowInProgress ? ['--allow-in-progress'] : [])];
      const pid = spawnSession(item.id, args);
      log(item.id, `dashboard: retest${casesArg && ordered.length === 1 ? ` cases=[${casesArg}]` : ''} --site ${siteLabel}${allowInProgress ? ' [allow-in-progress]' : ''} (session pid ${pid})`);
    }
    const labelList = ordered.map((x) => `#${x.id}`).join(', ');
    return { message: `Đã mở phiên retest cho [${labelList}]${casesArg && ordered.length === 1 ? ` (case ${casesArg})` : ''} trên site [${siteLabel}].` };
  }
  if (o.action === 'qa-suite') {
    // Smoke / regression of the 4 sites through pacx-auth-bot (same as `npm run qa:smoke` / `qa:regression` there)
    const suite = String(o.suite || '');
    if (!['smoke', 'regression'].includes(suite)) throw new Error('suite phải là smoke hoặc regression');
    const sites = [...new Set((Array.isArray(o.sites) && o.sites.length ? o.sites : ['all']).map((s) => String(s).toUpperCase()))];
    if (!(sites.length === 1 && sites[0] === 'ALL') && !sites.every(siteOk)) throw new Error('Các site phải thuộc SG, MY, TH, PH');
    const cli = path.join(cfg.authBot?.root || 'S:\\work-space\\pacx-auth-bot', cfg.authBot?.cli || 'dist/cli.js');
    if (!fs.existsSync(cli)) throw new Error('auth-bot CLI chưa build: ' + cli);
    const child = spawn(process.execPath, [cli, suite, '--site', sites.join(',').toLowerCase() === 'all' ? 'all' : sites.join(','), '--parallel'], { cwd: path.dirname(path.dirname(cli)), detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    log('-', `dashboard: ${suite} sites=${sites.join(',')} (pid ${child.pid})`);
    return { message: `Đã chạy ${suite} trên [${sites.join(', ')}] (pid ${child.pid}). Regression ghi ma trận vào tab Bot đồng hành; smoke chỉ in ra log của auth-bot, không ghi đè ma trận.` };
  }
  if (o.action === 'answer') {
    if (!idOk(o.id) || !Q_FILE_OK.test(String(o.file || '')) || !Number.isInteger(o.line)) throw new Error('câu hỏi không hợp lệ');
    const q: any = answerQuestion(reportDir(String(o.id)), String(o.file), o.line, o.text);
    log(String(o.id), `dashboard: answer saved (${o.file}:${o.line})`);
    return { message: `Đã lưu câu trả lời cho #${o.id}: ${q.q.slice(0, 80)}` };
  }
  if (o.action === 'auto-decide-questions') {
    if (!idOk(o.id)) throw new Error('ID task không hợp lệ');
    const cleanId = String(o.id).replace(/^#/, '');
    const res = autoResolveQuestions(reportDir(cleanId), { pacxRoot: PACX, id: cleanId, markApplied: true });
    log(cleanId, `dashboard: auto-decided ${res.resolvedCount} open question(s)`);
    return {
      resolvedCount: res.resolvedCount,
      message: res.resolvedCount
        ? `Bot đã tự quyết xong ${res.resolvedCount} câu hỏi của #${cleanId} theo giả định chuẩn QA.`
        : `#${cleanId} không còn câu hỏi mở nào cần chốt.`,
    };
  }
  if (o.action === 'apply-answers') {
    if (!idOk(o.id)) throw new Error('ID task không hợp lệ');
    const n = pendingAnswers(reportDir(String(o.id))).length;
    if (!n) throw new Error('chưa có câu trả lời mới để áp dụng');
    const pid = spawnSession(String(o.id), ['answers', String(o.id), '--site', taskSites(String(o.id), cfg.defaultSite)]);
    log(String(o.id), `dashboard: apply ${n} answer(s) and retest (session pid ${pid})`);
    return { message: `Đang áp dụng ${n} câu trả lời cho #${o.id} và test lại các case liên quan (pid ${pid}).` };
  }
  if (o.action === 'approve') {
    if (!idOk(o.id)) throw new Error('ID task không hợp lệ');
    const id = String(o.id), t = loadTask(id);
    approveGate(id, String(o.what));
    const targetSites = String(t.site || cfg.defaultSite).split(/[\s,]+/).filter(Boolean);
    const validSites = targetSites.filter(siteOk);
    const s = validSites.length ? validSites.join(',') : cfg.defaultSite;
    const pid = spawnSession(id, ['run', id, '--site', s]);
    log(id, `dashboard: approve ${o.what}, continue (session pid ${pid})`);
    return { message: `Đã ghi duyệt ${o.what} cho #${id} và chạy tiếp (site [${validSites.join(', ') || s}]).` };
  }
  if (o.action === 'stop') {
    if (!idOk(o.id)) throw new Error('ID task không hợp lệ');
    const cleanId = String(o.id).replace(/^#/, '');
    fs.writeFileSync(stopFlag(cleanId), now());
    let cleanedOrphans = 0;
    if (fs.existsSync(stateFile(cleanId))) {
      const t = loadTask(cleanId);
      for (const j of Object.values(t.jobs || {}) as any[]) {
        if ((j.status === 'RUNNING' || j.status === 'QUEUED') && (!j.pid || !pidAlive(j.pid))) {
          j.status = 'STOPPED';
          j.endedAt = now();
          cleanedOrphans++;
        }
      }
      if (cleanedOrphans) saveTask(t);
    }
    log(cleanId, `dashboard: STOP flag set${cleanedOrphans ? ` (cleaned ${cleanedOrphans} orphan job)` : ''}`);
    return { message: cleanedOrphans ? `Đã đặt cờ dừng và dọn ${cleanedOrphans} tiến trình mồ côi của #${cleanId}.` : `Đã đặt cờ dừng cho #${cleanId}: các sub agent đang chạy sẽ bị tắt trong vài giây.` };
  }
  if (o.action === 'abort') {
    if (!idOk(o.id)) throw new Error('ID task không hợp lệ');
    abortTaskNow(String(o.id), o.reason);
    return { message: `Đã đóng ngang #${o.id}: dừng toàn bộ sub-agent và chuyển trạng thái sang CLOSED.` };
  }
  if (o.action === 'delete') {
    const rawIds = Array.isArray(o.ids) ? o.ids : o.id ? [o.id] : [];
    const ids = [...new Set(rawIds.map((x) => String(x ?? '').replace(/^#/, '')))].filter(idOk);
    if (!ids.length) throw new Error('Cần cung cấp ít nhất một ID task hợp lệ');
    const purgePacx = Boolean(o.purgePacx);
    for (const id of ids) deleteTaskFilesNow(id, { purgePacx, purgeReports: true });
    return { message: `Đã dọn report, state và log của ${ids.length} task (${ids.map((x) => '#' + x).join(', ')}) khỏi máy & Firestore (script task nếu có vẫn được giữ nguyên).` };
  }
  if (o.action === 'delete-closed' || o.action === 'delete-all-closed') {
    const tasks = listTasks();
    const closedIds = tasks.filter((t) => ['CLOSED', 'DONE'].includes(String(t.stage || '').toUpperCase())).map((t) => String(t.id));
    if (!closedIds.length) return { message: 'Không có task nào đang ở trạng thái CLOSED / DONE để xóa.' };
    const purgePacx = Boolean(o.purgePacx);
    for (const id of closedIds) {
      deleteTaskFilesNow(id, { purgePacx, purgeReports: true });
    }
    return { message: `Đã dọn report, state và log của ${closedIds.length} task đã CLOSED (${closedIds.map((x) => '#' + x).join(', ')}) khỏi máy & Firestore (script task nếu có vẫn được giữ nguyên).` };
  }
  if (o.action === 'delete-report') {
    const target = String(o.target || '').toLowerCase();
    const suiteFileMap: Record<string, string> = {
      unit: 'unit-latest',
      api: 'api-latest',
      perf: 'perf-latest',
      security: 'security-latest',
      'minor-issue': 'minor-issue',
    };
    if (suiteFileMap[target]) {
      const docId = suiteFileMap[target];
      const f = path.join(RUN, 'state', 'automation', `${docId}.json`);
      if (fs.existsSync(f)) { try { fs.unlinkSync(f); } catch {} }
      if (target === 'minor-issue' && PACX) {
        const miDir = path.join(PACX, 'outputs', 'reports', 'minor-issue');
        if (fs.existsSync(miDir)) {
          for (const item of fs.readdirSync(miDir)) {
            if (/^minor-issue-.*\.(md|json)$/i.test(item)) { try { fs.unlinkSync(path.join(miDir, item)); } catch {} }
          }
        }
      }
      queueFirestoreDelete('qa_automation', docId, { runDir: RUN, rootDir: HERE });
      log('report', `dashboard: deleted report ${docId}`);
      return { message: `Đã xóa báo cáo "${target}" khỏi dashboard và Cloud Firestore.` };
    }
    if (target === 'task-spec') {
      const cleanId = String(o.id || '').replace(/^#/, '');
      if (!isTaskId(cleanId)) throw new Error('ID task không hợp lệ');
      clearTaskSpecReport(PACX, RUN, cleanId);
      log(cleanId, 'dashboard: cleared task-spec report (script kept)');
      return { message: `Đã xóa báo cáo chạy script của task #${cleanId} (thư mục script tests/tasks/${cleanId} vẫn giữ nguyên).` };
    }
    throw new Error('target báo cáo phải là unit, api, perf, security, minor-issue hoặc task-spec');
  }
  if (o.action === 'delete-task-spec') {
    const cleanId = String(o.id || '').replace(/^#/, '');
    if (!isTaskId(cleanId)) throw new Error('ID task không hợp lệ');
    const res = deleteTaskSpec(PACX, RUN, cleanId);
    log(cleanId, `dashboard: deleted task-spec folder (${res.deletedScript ? 'removed' : 'missing'})`);
    return {
      ...res,
      message: res.deletedScript
        ? `Đã xóa vĩnh viễn thư mục script tests/tasks/${cleanId} và lịch sử chạy của task #${cleanId}.`
        : `Đã dọn lịch sử script của task #${cleanId} (không thấy thư mục tests/tasks/${cleanId}).`,
    };
  }
  if (o.action === 'set-ai') {
    const local = readJson(localFile, {});
    const kinds = [...new Set([
      ...Object.keys(KIND_META),
      ...Object.keys(ai.base?.profiles?.claude?.assign || {}),
      'analyzeWorker', 'casesWorker', 'retestPlan', 'doc', 'state', 'close',
    ])];
    if (o.profile) {
      const pName = String(o.profile).trim();
      if (!ai.base.profiles[pName]) throw new Error(`Profile không hợp lệ: ${pName}`);
      local.profile = pName;
      if (o.clearAssign) delete local.assign;
      writeJson(localFile, local);
      queueFirestoreSync('qa_config', 'ai-local', local, { runDir: RUN, rootDir: HERE });
      try { ai = loadAi(HERE, argv); } catch {}
      log('ai', `dashboard: switched AI profile -> ${pName}`);
      return { message: `Đã chuyển AI Profile hoạt động sang "${pName}"${o.clearAssign ? ' (xoá override riêng)' : ''}.` };
    }
    if (o.kind) {
      const k = String(o.kind).trim();
      const spec = String(o.spec || '').trim();
      if (k !== 'all' && k !== 'reset' && !kinds.includes(k)) throw new Error(`Job kind không hợp lệ: ${k}`);
      if (k === 'reset' || spec === 'reset' || spec === '') {
        if (k === 'all' || k === 'reset') delete local.assign;
        else if (local.assign) delete local.assign[k];
        writeJson(localFile, local);
        queueFirestoreSync('qa_config', 'ai-local', local, { runDir: RUN, rootDir: HERE });
        try { ai = loadAi(HERE, argv); } catch {}
        log('ai', `dashboard: reset AI override (${k})`);
        return { message: `Đã khôi phục cấu hình AI mặc định theo Profile (${ai.profileName}).` };
      }
      local.assign ??= {};
      const parsedSpec = spec.includes(',') ? spec.split(',').map((s) => s.trim()).filter(Boolean) : spec;
      const primarySpec = Array.isArray(parsedSpec) ? parsedSpec[0] : parsedSpec;
      const geminiAllowed = new Set(ai.geminiKinds || []);
      if (k === 'all' && /^gemini:/i.test(primarySpec || '')) {
        let gemCount = 0;
        for (const targetKind of kinds) {
          if (geminiAllowed.has(targetKind)) {
            local.assign[targetKind] = parsedSpec;
            gemCount++;
          } else {
            delete local.assign[targetKind];
          }
        }
        writeJson(localFile, local);
        queueFirestoreSync('qa_config', 'ai-local', local, { runDir: RUN, rootDir: HERE });
        try { ai = loadAi(HERE, argv); } catch {}
        log('ai', `dashboard: set AI all non-browser Gemini-capable (${gemCount}) = ${spec}; kept Chrome kinds on profile`);
        return { message: `Đã đặt ${gemCount} module/bước không cần Chrome sang "${spec}" (các bước trình duyệt Chrome giữ Claude theo profile "${ai.profileName}").` };
      }
      for (const targetKind of k === 'all' ? kinds : [k]) {
        local.assign[targetKind] = parsedSpec;
      }
      writeJson(localFile, local);
      queueFirestoreSync('qa_config', 'ai-local', local, { runDir: RUN, rootDir: HERE });
      try { ai = loadAi(HERE, argv); } catch {}
      log('ai', `dashboard: set AI ${k} = ${spec}`);
      return { message: `Đã chỉnh model AI cho "${k}" thành "${spec}".` };
    }
    throw new Error('Thiếu tham số profile hoặc kind cho set-ai');
  }
  const dashBgTasks: Map<string, any> = (dashboardAction as any)._bgTasks || ((dashboardAction as any)._bgTasks = new Map());
  const isBgBusy = (key: string, cooldownMs = 15000) => {
    const prev = dashBgTasks.get(key);
    if (!prev) return null;
    if (prev.pid && pidAlive(prev.pid)) return `Tác vụ "${key}" đang chạy (PID ${prev.pid}) — bỏ qua kích hoạt trùng.`;
    if (Date.now() - prev.at < cooldownMs) return `Lệnh "${key}" vừa được kích hoạt cách đây ${Math.ceil((Date.now() - prev.at) / 1000)}s — vui lòng chờ giây lát.`;
    return null;
  };
  if (o.action === 'smoke-quick' || o.action === 'smoke-full') {
    const mode = o.action === 'smoke-full' ? 'full' : 'quick';
    const busyMsg = isBgBusy(o.action, 20000);
    if (busyMsg) return { message: busyMsg };
    const entry: { at: number; pid: number | undefined | null } = { at: Date.now(), pid: null };
    dashBgTasks.set(o.action, entry);
    return (async () => {
      try {
        const res = await fetch(`http://127.0.0.1:3000/api/smoke?mode=${mode}`, {
          method: 'POST',
          headers: { 'x-pacx-dash': '1' },
          signal: AbortSignal.timeout(2500),
        });
        const body: any = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body?.error || `HTTP ${res.status}`);
        if (body?.status === 'busy') {
          return { message: body.message || 'Một lượt Smoke/Impact đang chạy trên trello-claude-bot (:3000)...' };
        }
        log('smoke', `dashboard: triggered ${mode} via :3000`);
        return {
          message: body?.message || (mode === 'full' ? 'Đã kích hoạt Full Smoke Matrix 4 Sites (Login+Đăng ký+Pay + Regression)...' : 'Đã kích hoạt Smoke Nhanh + Regression Specs cho 4 Sites...'),
        };
      } catch {
        const authCli = path.join(cfg.authBot?.root || 'S:\\work-space\\pacx-auth-bot', cfg.authBot?.cli || 'dist/cli.js');
        if (!fs.existsSync(authCli)) throw new Error('auth-bot CLI chưa build: ' + authCli);
        const cliArgs = mode === 'full' ? [authCli, 'matrix', '--site', 'all', '--parallel'] : [authCli, 'smoke', '--site', 'all', '--flows', 'login-all,cart', '--parallel'];
        const child = spawn(process.execPath, cliArgs, { cwd: path.dirname(path.dirname(authCli)), detached: true, stdio: 'ignore', windowsHide: true });
        entry.pid = child.pid;
        child.unref();
        log('smoke', `dashboard: triggered ${mode} via auth-bot fallback (pid ${child.pid})`);
        return {
          message: mode === 'full'
            ? `Đã kích hoạt Full Matrix 4 Sites trực tiếp qua pacx-auth-bot (pid ${child.pid})...`
            : `Đã kích hoạt Smoke Nhanh 4 Sites trực tiếp qua pacx-auth-bot (pid ${child.pid})...`,
        };
      }
    })();
  }
  if (o.action === 'open-pacx-chrome') {
    const busyMsg = isBgBusy('open-pacx-chrome', 4000);
    if (busyMsg) return { message: busyMsg };
    return (async () => {
      const desk = await getWindowsDesktopName();
      if (desk && !/^default$/i.test(desk)) {
        return {
          sandboxed: true,
          message: `⚠️ Bot dashboard đang chạy trong desktop ẩn (${desk}), nên cửa sổ Chrome mở từ nút này sẽ không hiện ra màn hình thật. Hãy nhấn Win+R (hoặc mở CMD) chạy: S:\\work-space\\pacx-qa-workspace\\start-all-bots.cmd (để chuyển bot ra màn hình thật), hoặc mở thẳng S:\\JOB\\PACX\\PACX\\tools\\pacx-chrome.cmd`,
        };
      }
      let sheetUrl = 'https://www.sg.net/pacx/';
      try {
        const lm = fs.readFileSync(path.join(PACX, 'config', 'links.md'), 'utf8');
        const m = /https:\/\/docs\.google\.com\/spreadsheets\/d\/[^\s)]+/.exec(lm);
        if (m) sheetUrl = m[0];
      } catch {}
      try {
        const r = await fetch('http://127.0.0.1:9222/json/list', { signal: AbortSignal.timeout(1200) });
        if (r.ok) {
          await fetch(`http://127.0.0.1:9222/json/new?${encodeURIComponent(sheetUrl)}`, { method: 'PUT', signal: AbortSignal.timeout(1500) }).catch(() => {});
          log('chrome', `dashboard: opened Sheet tab in existing Chrome :9222`);
          return { message: 'Chrome PACX-QA (:9222) đang mở sẵn — đã mở thêm tab Google Sheet để đăng nhập.' };
        }
      } catch {}

      const chromeExe = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
      const userDataDir = path.join(process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Local'), 'PACX-QA-Chrome');
      let child;
      if (fs.existsSync(chromeExe)) {
        child = spawn(chromeExe, [
          `--user-data-dir=${userDataDir}`,
          '--remote-debugging-port=9222',
          '--no-first-run',
          '--no-default-browser-check',
          '--new-window',
          sheetUrl,
          'https://www.sg.net/pacx/',
        ], { cwd: PACX, detached: true, stdio: 'ignore', windowsHide: false });
      } else {
        const cmdPath = path.join(PACX, 'tools', 'pacx-chrome.cmd');
        if (!fs.existsSync(cmdPath)) throw new Error('Không thấy chrome.exe hoặc tools\\pacx-chrome.cmd trong ' + PACX);
        child = spawn(process.env.ComSpec || 'cmd.exe', ['/c', cmdPath], { cwd: PACX, detached: true, stdio: 'ignore', windowsHide: false });
      }
      dashBgTasks.set('open-pacx-chrome', { at: Date.now(), pid: child.pid });
      child.unref();
      log('chrome', `dashboard: launched visible Chrome :9222 (${sheetUrl})`);
      return { message: 'Đang mở cửa sổ Chrome PACX-QA (:9222) tới thẳng Google Sheet. Đăng nhập Google xong bấm Chạy lại (0 token).' };
    })();
  }
  if (o.action === 'accounts-check' || o.action === 'gateway-intel') {
    const busyMsg = isBgBusy(o.action, 15000);
    if (busyMsg) return { message: busyMsg };
    const authRoot = cfg.authBot?.root || 'S:\\work-space\\pacx-auth-bot';
    const authCli = path.join(authRoot, cfg.authBot?.cli || 'dist/cli.js');
    if (!fs.existsSync(authCli)) throw new Error('Chưa build CLI của pacx-auth-bot');
    const child = spawn(process.execPath, [authCli, o.action], { cwd: authRoot, detached: true, stdio: 'ignore', windowsHide: true });
    dashBgTasks.set(o.action, { at: Date.now(), pid: child.pid });
    child.unref();
    log('auth-bot', `dashboard: triggered ${o.action} (pid ${child.pid})`);
    return { message: o.action === 'accounts-check' ? 'Đang kiểm tra toàn bộ tài khoản Vault 4 site...' : 'Đang đối chiếu thẻ test chính thức Stripe & Xendit...' };
  }
  if (o.action === 'cleanup-preview') {
    return (async () => {
      const authRoot = cfg.authBot?.root || 'S:\\work-space\\pacx-auth-bot';
      const authCli = path.join(authRoot, cfg.authBot?.cli || 'dist/cli.js');
      const authUrl = (cfg.authBot?.url || 'http://127.0.0.1:3888').replace(/\/+$/, '');
      let preview: any = null;
      let googleProvider: any = null;
      try {
        const r = await fetch(`${authUrl}/api/storage/cleanup-preview`, { signal: AbortSignal.timeout(8000) });
        if (r.ok) preview = await r.json();
      } catch { /* fallback to CLI when daemon offline */ }
      try {
        const gr = await fetch(`${authUrl}/api/google-provider`, { signal: AbortSignal.timeout(4000) });
        if (gr.ok) googleProvider = await gr.json();
      } catch { /* non-fatal */ }
      if (!preview) {
        if (!fs.existsSync(authCli)) throw new Error('Chưa build CLI của pacx-auth-bot');
        const out = spawnSync(process.execPath, [authCli, 'cleanup', '--preview', '--json'], {
          cwd: authRoot,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 15000,
        });
        if (out.status !== 0) throw new Error(out.stderr?.trim() || `cleanup --preview CLI exit ${out.status}`);
        preview = JSON.parse(String(out.stdout || '{}').trim());
      }
      const staleFirestore = await previewStaleFirestoreData({ qaRoot: HERE, runDir: RUN, authRoot, pacxRoot: PACX }).catch(() => ({ skipped: true, total: 0, byCollection: {} }));
      const candCount = preview?.candidates?.length || 0;
      const staleCount = staleFirestore?.total || 0;
      return {
        preview,
        googleProvider,
        staleFirestore,
        message: `Preview: ${candCount} tài khoản test có thể dọn (${preview?.keptProtected?.length || 0} tài khoản được bảo vệ) · ${staleCount} doc Firestore cũ.`,
      };
    })();
  }
  if (o.action === 'cleanup-keep') {
    return (async () => {
      const authRoot = cfg.authBot?.root || 'S:\\work-space\\pacx-auth-bot';
      const authCli = path.join(authRoot, cfg.authBot?.cli || 'dist/cli.js');
      const authUrl = (cfg.authBot?.url || 'http://127.0.0.1:3888').replace(/\/+$/, '');
      const normList = (arr) => Array.isArray(arr) ? arr.map((s) => String(s || '').trim().toLowerCase()).filter(Boolean) : [];
      const keepEmails = normList(o.keepEmails);
      const releaseEmails = normList(o.releaseEmails);
      if (!keepEmails.length && !releaseEmails.length) {
        throw new Error('Cần truyền keepEmails hoặc releaseEmails.');
      }
      let preview: any = null;
      let googleProvider: any = null;
      try {
        const r = await fetch(`${authUrl}/api/storage/kept-accounts`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ keepEmails, releaseEmails }),
          signal: AbortSignal.timeout(8000),
        });
        if (r.ok) preview = await r.json();
      } catch { /* fallback to CLI */ }
      try {
        const gr = await fetch(`${authUrl}/api/google-provider`, { signal: AbortSignal.timeout(4000) });
        if (gr.ok) googleProvider = await gr.json();
      } catch { /* non-fatal */ }
      if (!preview) {
        if (!fs.existsSync(authCli)) throw new Error('Chưa build CLI của pacx-auth-bot');
        const cliArgs = [authCli, 'cleanup', '--json'];
        if (keepEmails.length) cliArgs.push('--keep-emails', keepEmails.join(','));
        if (releaseEmails.length) cliArgs.push('--unkeep-emails', releaseEmails.join(','));
        const out = spawnSync(process.execPath, cliArgs, { cwd: authRoot, encoding: 'utf8', windowsHide: true, timeout: 15000 });
        if (out.status !== 0) throw new Error(out.stderr?.trim() || `cleanup kept CLI exit ${out.status}`);
        preview = JSON.parse(String(out.stdout || '{}').trim());
      }
      const staleFirestore = await previewStaleFirestoreData({ qaRoot: HERE, runDir: RUN, authRoot, pacxRoot: PACX }).catch(() => ({ skipped: true, total: 0, byCollection: {} }));
      const msgText = keepEmails.length
        ? `Đã đánh dấu Giữ lại dùng cho ${keepEmails.length} tài khoản (không tự xóa khi dọn dẹp).`
        : `Đã bỏ giữ ${releaseEmails.length} tài khoản (có thể chọn xóa nếu không cần nữa).`;
      return { preview, googleProvider, staleFirestore, message: msgText };
    })();
  }
  if (o.action === 'storage-cleanup-confirm') {
    return (async () => {
      const authRoot = cfg.authBot?.root || 'S:\\work-space\\pacx-auth-bot';
      const authCli = path.join(authRoot, cfg.authBot?.cli || 'dist/cli.js');
      const authUrl = (cfg.authBot?.url || 'http://127.0.0.1:3888').replace(/\/+$/, '');
      const selectedEmails = Array.isArray(o.selectedEmails)
        ? o.selectedEmails.map((s) => String(s || '').trim().toLowerCase()).filter(Boolean)
        : [];
      const includeStaleFirestore = o.includeStaleFirestore !== false;
      if (!selectedEmails.length && !includeStaleFirestore) {
        throw new Error('Hãy tích chọn ít nhất 1 tài khoản test hoặc bật dọn Firestore cũ trước khi xác nhận.');
      }

      let res: any = null;
      if (selectedEmails.length > 0) {
        try {
          const r = await fetch(`${authUrl}/api/storage/cleanup`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ manualAccountClean: true, selectedEmails }),
            signal: AbortSignal.timeout(10000),
          });
          if (r.ok) res = await r.json();
        } catch { /* fallback to CLI */ }
        if (!res) {
          if (!fs.existsSync(authCli)) throw new Error('Chưa build CLI của pacx-auth-bot');
          const out = spawnSync(
            process.execPath,
            [authCli, 'cleanup', '--manual', '--emails', selectedEmails.join(','), '--json'],
            { cwd: authRoot, encoding: 'utf8', windowsHide: true, timeout: 20000 }
          );
          if (out.status !== 0) throw new Error(out.stderr?.trim() || `cleanup --manual CLI exit ${out.status}`);
          res = JSON.parse(String(out.stdout || '{}').trim());
        }
      }

      const fbPrune = includeStaleFirestore
        ? await pruneStaleFirestoreData({ qaRoot: HERE, runDir: RUN, authRoot, pacxRoot: PACX }).catch(() => ({ deleted: 0 }))
        : { deleted: 0 };
      const fbSync = await syncAllToFirestore({ qaRoot: HERE, runDir: RUN, authRoot, pacxRoot: PACX }).catch(() => ({ synced: 0, errors: [] }));
      let bkp: any = null;
      try {
        bkp = runBackup(backupPaths(), backupOpts());
        recordBackup(RUN, new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10), bkp);
      } catch { /* non-fatal backup */ }

      log(
        'auth-bot',
        `dashboard: storage-cleanup-confirm emails=${selectedEmails.length} vault=${res?.prunedVaultAccounts || 0} fbPruned=${fbPrune?.deleted || 0} fbSynced=${fbSync?.synced || 0} git=${bkp?.commit || bkp?.push || 'skip'}`
      );
      return {
        cleanup: res,
        firestorePruned: fbPrune?.deleted || 0,
        firestoreSynced: fbSync?.synced || 0,
        backup: bkp ? { commit: bkp.commit || '', push: bkp.push } : null,
        message: `Đã dọn ${selectedEmails.length} tài khoản test (vault=${res?.prunedVaultAccounts || 0}, MK=${res?.prunedCredentials || 0}, mail=${res?.prunedMailinatorRegistry || 0}) · đồng bộ 2FA DB (fa-job-2283d), QA Firestore (${fbPrune?.deleted || 0} doc xóa / ${fbSync?.synced || 0} sync) & pacx-bot-data (${bkp?.push || 'skip'}).`,
      };
    })();
  }
  if (o.action === 'storage-cleanup') {
    return (async () => {
      const authRoot = cfg.authBot?.root || 'S:\\work-space\\pacx-auth-bot';
      const authCli = path.join(authRoot, cfg.authBot?.cli || 'dist/cli.js');
      const authUrl = (cfg.authBot?.url || 'http://127.0.0.1:3888').replace(/\/+$/, '');
      let res: any = null;
      try {
        const r = await fetch(`${authUrl}/api/storage/cleanup`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({}),
          signal: AbortSignal.timeout(8000),
        });
        if (r.ok) res = await r.json();
      } catch { /* fallback to CLI when daemon is restarting or offline */ }
      if (!res) {
        if (!fs.existsSync(authCli)) throw new Error('Chưa build CLI của pacx-auth-bot');
        const out = spawnSync(process.execPath, [authCli, 'cleanup', '--json'], {
          cwd: authRoot,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 15000,
        });
        if (out.status !== 0) throw new Error(out.stderr?.trim() || `cleanup CLI exit ${out.status}`);
        res = JSON.parse(String(out.stdout || '{}').trim());
      }
      let trimmedLogs = 0;
      let freedLogBytes = 0;
      try {
        const maxBytes = 5 * 1024 * 1024;
        const keepBytes = 2 * 1024 * 1024;
        for (const ent of fs.readdirSync(DIRS.logs, { withFileTypes: true })) {
          if (!ent.isFile() || !ent.name.endsWith('.log')) continue;
          const p = path.join(DIRS.logs, ent.name);
          try {
            const st = fs.statSync(p);
            if (st.size <= maxBytes) continue;
            const buf = Buffer.alloc(keepBytes);
            const fd = fs.openSync(p, 'r');
            fs.readSync(fd, buf, 0, keepBytes, st.size - keepBytes);
            fs.closeSync(fd);
            const nl = buf.indexOf(10);
            const slice = nl >= 0 ? buf.subarray(nl + 1) : buf;
            fs.writeFileSync(p, slice);
            trimmedLogs++;
            freedLogBytes += Math.max(0, st.size - slice.length);
          } catch { /* ignore locked log files */ }
        }
      } catch { /* ignore */ }
      const totalFreedMb = ((Number(res?.freedBytes || 0) + freedLogBytes) / (1024 * 1024)).toFixed(2);
      log('auth-bot', `dashboard: storage-cleanup deletedFiles=${res?.deletedFiles || 0} freedMb=${totalFreedMb}`);
      return {
        message: `Đã dọn ${res?.deletedFiles || 0} file ảnh/báo cáo + ${res?.deletedTempEntries || 0} temp (${totalFreedMb} MB${trimmedLogs ? `, cắt ${trimmedLogs} file log` : ''}). Account test được giữ nguyên (dùng "Xem DS & Dọn account test" để xem & xóa thủ công).`,
        cleanup: res,
      };
    })();
  }
  if (o.action === 'retry-blocked') {
    const cleared = clearPreflightCache();
    const dismissed = getDismissedIds();
    const blocked = listTasks().filter((t) => !dismissed.has(String(t.id)) && String(t.stage || '').toUpperCase() === 'BLOCKED');
    if (!blocked.length) {
      return { message: `Đã xoá ${cleared} cache preflight cũ; hiện không có task nào bị BLOCKED.` };
    }
    for (const bt of blocked) {
      const targetSite = String(bt.site || cfg.defaultSite).split(/[\s,]+/).filter(siteOk).join(',') || cfg.defaultSite;
      const pid = spawnSession(String(bt.id), ['run', String(bt.id), '--site', targetSite]);
      log(String(bt.id), `dashboard: retry-blocked -> session pid ${pid} (site [${targetSite}])`);
    }
    return { message: `Đã xoá cache preflight (${cleared}) và chạy lại ${blocked.length} task đang BLOCKED: ${blocked.map((x) => '#' + x.id).join(', ')}.` };
  }
  if (o.action === 'watch-auto-ai') {
    const cur = isWatchAutoAiEnabled();
    const enabled = typeof o.enabled === 'boolean' ? o.enabled : !cur;
    const prevPol = readJson(watchPolicyFile(), {}) || {};
    writeJson(watchPolicyFile(), { ...prevPol, autoResumeAi: enabled, updatedAt: now() });
    const flagOn = path.join(DIRS.state, 'WATCH_AUTO_AI_ON');
    if (enabled) fs.writeFileSync(flagOn, now() + '\n');
    else try { fs.unlinkSync(flagOn); } catch {}
    const ready = readJson(path.join(DIRS.state, '_watch_ready.json'), null);
    if (ready) writeJson(path.join(DIRS.state, '_watch_ready.json'), { ...ready, autoResumeAi: enabled });
    log('watch', `dashboard: watch autoResumeAi -> ${enabled}`);
    return {
      autoResumeAi: enabled,
      message: enabled
        ? 'Đã BẬT tự động chạy AI (Opus/Sonnet) khi Watch phát hiện task sẵn sàng.'
        : 'Đã TẮT tự động chạy AI trong Watch — chỉ quét Playwright 0 token và chờ bạn bấm Chạy.',
    };
  }
  if (o.action === 'allow-in-progress') {
    const cur = isAllowInProgressEnabled();
    const enabled = typeof o.enabled === 'boolean' ? o.enabled : !cur;
    const prevPol = readJson(watchPolicyFile(), {}) || {};
    writeJson(watchPolicyFile(), { ...prevPol, allowInProgress: enabled, updatedAt: now() });
    const flagOn = path.join(DIRS.state, 'ALLOW_IN_PROGRESS_ON');
    if (enabled) fs.writeFileSync(flagOn, now() + '\n');
    else try { fs.unlinkSync(flagOn); } catch {}
    const ready = readJson(path.join(DIRS.state, '_watch_ready.json'), null);
    if (ready) writeJson(path.join(DIRS.state, '_watch_ready.json'), { ...ready, allowInProgress: enabled });
    log('watch', `dashboard: allowInProgress -> ${enabled}`);
    return {
      allowInProgress: enabled,
      message: enabled
        ? 'Đã BẬT linh động: Watch/Scan sẽ quét và test cả task đang nằm ở cột In Progress.'
        : 'Đã TẮT tự động scan In Progress (vẫn chạy thủ công được khi bấm Chạy trên task hoặc --allow-in-progress).',
    };
  }
  if (o.action === 'test-ai') {
    return (async () => {
      const out: Record<string, any> = {};
      const runProbeTree = (cmdLine: string, stdinText: string, timeoutMs: number): Promise<any> => new Promise((resolve) => {
        const child = spawn(cmdLine, { shell: true, windowsHide: true });
        let stdout = '';
        let stderr = '';
        let timedOut = false;
        child.stdout?.on('data', (d) => { stdout += String(d); });
        child.stderr?.on('data', (d) => { stderr += String(d); });
        try { child.stdin?.end(stdinText); } catch {}
        const tm = setTimeout(() => { timedOut = true; killTree(child.pid); }, timeoutMs);
        child.on('close', (status) => { clearTimeout(tm); resolve({ status, stdout, stderr, timedOut }); });
        child.on('error', (err) => { clearTimeout(tm); resolve({ status: null, stdout, stderr: `${stderr}\n${err?.message || ''}`, timedOut }); });
      });
      for (const [name, P] of Object.entries(ai.providers || {}) as [string, any][]) {
        const vr = spawnSync(`${q(P.bin)} --version`, { shell: true, encoding: 'utf8', timeout: 15000, windowsHide: true });
        const ver = (vr.stdout || '').trim() || (vr.stderr || '').trim().split(/\r?\n/)[0] || '';
        if (vr.status !== 0) {
          const patch = { ok: false, version: ver, error: `CLI chưa sẵn sàng (exit ${vr.status})`, at: now() };
          out[name] = patch;
          recordAiProbe(name, patch);
          continue;
        }
        if (P.type === 'gemini' && o.probeAuth !== false) {
          const localVals = Object.values(ai.local?.assign || {}).flat().map(String);
          const profVals = Object.values(ai.profile?.assign || {}).flat().map(String);
          const foundGem = [...localVals, ...profVals].find((s) => /^gemini:[a-zA-Z0-9._-]+$/.test(s));
          const probeModel = /^[a-zA-Z0-9._-]+$/.test(String(o.model || '')) ? String(o.model) : (foundGem ? foundGem.slice(7) : (P.defaultModel || 'pro'));
          const pr = await runProbeTree(`${q(P.bin)} -m ${probeModel} --approval-mode plan ${(P.extraArgs || []).join(' ')} -p "Reply OK"`, 'ping\n', 30000);
          const combined = `${pr.stderr || ''}\n${pr.stdout || ''}`;
          const keyErrLine = combined.split(/\r?\n/).find((l) => /TerminalQuotaError:|ModelNotFoundError:|Please set an Auth method|API key not valid|Quota exceeded|limit:\s*0/i.test(l));
          const isTimeout = pr.timedOut || (pr.status == null && !keyErrLine);
          const rawMsg = (keyErrLine || combined.split(/\r?\n/).filter((l) => l.trim() && !/Warning: 256-color|Ripgrep is not available|Skill ".*is overriding/i.test(l)).slice(-2).join(' | ')).trim();
          const msg = isTimeout
            ? `Quá thời gian 30s (${probeModel} không phản hồi — thường do dính 429 hết quota Free Tier đang tự retry)`
            : rawMsg;
          const ok = pr.status === 0 && !pr.timedOut;
          const patch = { ok, model: probeModel, version: ver, exit: pr.status, error: ok ? null : (msg || `exit ${pr.status}`).slice(0, 240), at: now() };
          out[name] = patch;
          recordAiProbe(name, patch);
        } else {
          const patch = { ok: true, version: ver, error: null, at: now() };
          out[name] = patch;
          recordAiProbe(name, patch);
        }
      }
      const summary = Object.entries(out).map(([n, s]: [string, any]) => `${n}: ${s.ok ? 'OK (' + s.version + ')' : 'LỖI - ' + s.error}`).join(' | ');
      log('ai', `dashboard: test-ai -> ${summary}`);
      return { providers: out, message: summary };
    })();
  }
  if (o.action === 'scan-now') {
    const busyMsg = isBgBusy('scan-now', 10000);
    if (busyMsg) return { message: busyMsg };
    dashBgTasks.set('scan-now', { at: Date.now(), pid: process.pid });
    return (async () => {
      await autoOnce(cfg.defaultSite, { fromWatch: true, autoAi: false });
      const ready = readJson(path.join(DIRS.state, '_watch_ready.json'), {});
      const rCount = (ready.resume || []).length;
      const rtCount = (ready.retest || []).length;
      return {
        ready,
        message: `Quét Playwright (0 token AI) hoàn tất: ${rCount} task sẵn sàng chạy, ${rtCount} task chờ retest.`,
      };
    })();
  }
  if (o.action === 'doc-scan') {
    const cur = loadDocPlan();
    if (cur.scanning && cur.scanPid && pidAlive(cur.scanPid)) {
      return { message: `Đang quét code & Staging (PID ${cur.scanPid}) — vui lòng chờ giây lát.` };
    }
    const targetSite = siteOk(String(o.site || '').toUpperCase()) ? String(o.site).toUpperCase() : cfg.defaultSite;
    saveDocPlan({ ...cur, scanning: true, scanError: null, scanStartedAt: now() });
    const pid = spawnSession('_docscan', ['doc-scan', '--site', targetSite]);
    log('doc-scan', `dashboard: started doc-scan on ${targetSite} (pid ${pid})`);
    return { message: `Đang chạy quét code (staging & main) + Trang Staging (${targetSite}) + Google Doc (PID ${pid})...` };
  }
  if (o.action === 'doc-toggle') {
    const cur = loadDocPlan();
    cur.items = Array.isArray(cur.items) ? cur.items : [];
    const sub = String(o.subaction || 'update-item');
    if (sub === 'select-all') {
      const ck = Boolean(o.checked);
      for (const it of cur.items) {
        if (it.status !== 'DONE' && it.status !== 'RUNNING') it.checked = ck;
      }
      saveDocPlan(cur);
      return { message: ck ? 'Đã tích chọn toàn bộ mục Doc.' : 'Đã bỏ chọn toàn bộ mục Doc.' };
    }
    if (sub === 'add-item') {
      const title = String(o.title || '').trim();
      const docSection = cleanDocHeading(o.docSection);
      if (!title) throw new Error('Cần nhập tiêu đề việc làm Doc');
      const cid = `custom:${Date.now().toString(36)}`;
      cur.items.unshift({
        id: cid,
        clusterKey: cid,
        custom: true,
        checked: true,
        title,
        changeType: 'UPDATE_SECTION',
        docSection: docSection || `[MỤC MỚI ĐỀ XUẤT] ${title}`,
        nextHeading: '',
        docExcerpt: 'Mục Doc do Hugo thêm thủ công từ Dashboard.',
        branchScope: 'manual (Hugo)',
        areas: ['Manual'],
        taskIds: [],
        linkedTaskId: null,
        csvSummary: 'Xác nhận thủ công bởi Hugo',
        commitsStaging: [],
        commitsMain: [],
        routes: [],
        files: [],
        totalFiles: 0,
        sourceSummary: String(o.sourceSummary || `Hugo requested Doc update: ${title}`),
        stagingSummary: '',
        editMode: o.editMode === 'replace' ? 'replace' : 'merge',
        aiSpec: typeof o.aiSpec === 'string' ? o.aiSpec.trim() : '',
        note: String(o.note || '').trim(),
        status: 'PENDING_CONFIRM',
        updatedAt: now(),
      });
      saveDocPlan(cur);
      return { message: `Đã thêm mục Doc "${title}".` };
    }
    if (sub === 'remove-item') {
      const idStr = String(o.id || '');
      cur.items = cur.items.filter((x) => x.id !== idStr);
      saveDocPlan(cur);
      return { message: 'Đã xóa mục khỏi danh sách chờ xác nhận.' };
    }
    const target = cur.items.find((x) => x.id === String(o.id || ''));
    if (!target) throw new Error('Không tìm thấy mục Doc trong danh sách');
    if (sub === 'clear-error') {
      if (target.status !== 'RUNNING' && target.status !== 'QUEUED') target.status = 'PENDING_CONFIRM';
      target.lastError = null;
      target.updatedAt = now();
      saveDocPlan(cur);
      return { message: `Đã đặt lại trạng thái chờ chạy cho "${target.title}".` };
    }
    if (sub === 'toggle-followup') {
      const fid = String(o.fid || '').trim();
      if (!fid) throw new Error('Thiếu mã điểm cần xác nhận (fid)');
      const merged: any[] = readDocDraftFollowups(PACX, docItemSlug(target), target);
      target.followups = merged.map((f) => (f.id === fid ? { ...f, checked: Boolean(o.checked) } : f));
      target.updatedAt = now();
      saveDocPlan(cur);
      return { message: `Đã lưu xác nhận kiểm tra thêm cho "${target.title}".` };
    }
    if (typeof o.checked === 'boolean') target.checked = o.checked;
    if (typeof o.docSection === 'string') target.docSection = cleanDocHeading(o.docSection);
    if (o.editMode === 'merge' || o.editMode === 'replace') target.editMode = o.editMode;
    if (typeof o.aiSpec === 'string') target.aiSpec = o.aiSpec.trim();
    if (typeof o.note === 'string') target.note = o.note;
    if (target.status === 'FAILED' && (o.editMode || o.aiSpec !== undefined || typeof o.docSection === 'string')) {
      target.status = 'PENDING_CONFIRM';
      target.lastError = null;
    }
    target.updatedAt = now();
    saveDocPlan(cur);
    return { message: `Đã lưu lựa chọn cho "${target.title}".` };
  }
  if (o.action === 'doc-confirm') {
    const cur = loadDocPlan();
    if (cur.batchRunning && cur.batchPid && pidAlive(cur.batchPid)) {
      return { message: `Bot AI đang chạy viết Doc (PID ${cur.batchPid}) — vui lòng chờ hoàn tất hoặc bấm Dừng.` };
    }
    cur.items = Array.isArray(cur.items) ? cur.items : [];
    const updates = o.updates && typeof o.updates === 'object' ? o.updates : {};
    for (const [uid, u] of Object.entries(updates) as [string, any][]) {
      const it = cur.items.find((x: any) => x.id === uid);
      if (!it || !u || typeof u !== 'object') continue;
      if (typeof u.checked === 'boolean') it.checked = u.checked;
      if (typeof u.docSection === 'string') it.docSection = cleanDocHeading(u.docSection);
      if (u.editMode === 'merge' || u.editMode === 'replace') it.editMode = u.editMode;
      if (typeof u.aiSpec === 'string') it.aiSpec = u.aiSpec.trim();
      if (typeof u.note === 'string') it.note = u.note;
      if (u.followups && typeof u.followups === 'object') {
        const merged: any[] = readDocDraftFollowups(PACX, docItemSlug(it), it);
        it.followups = merged.map((f) => (Object.prototype.hasOwnProperty.call(u.followups, f.id) ? { ...f, checked: Boolean(u.followups[f.id]) } : f));
      }
    }
    const reqIds = Array.isArray(o.ids) && o.ids.length
      ? o.ids.map(String)
      : cur.items.filter((x) => x.checked).map((x) => x.id);
    const validIds = reqIds.filter((idStr) => cur.items.some((x) => x.id === idStr));
    if (!validIds.length) throw new Error('Chưa tích chọn mục Doc nào để AI chạy');
    const applyMode = o.applyMode === 'draft-only' ? 'draft-only' : 'live';
    const resumeMode = Boolean(o.resume);
    const followupMode = Boolean(o.followup);
    const targetSite = siteOk(String(o.site || '').toUpperCase()) ? String(o.site).toUpperCase() : cfg.defaultSite;
    for (const vid of validIds) {
      const it = cur.items.find((x) => x.id === vid);
      if (it) {
        it.checked = true;
        it.status = 'QUEUED';
        it.lastError = null;
        it.updatedAt = now();
      }
    }
    cur.batchRunning = true;
    cur.applyMode = applyMode;
    try { fs.unlinkSync(docBatchStopFile()); } catch {}
    saveDocPlan(cur);
    const pid = spawnSession('_docbatch', [
      'doc-batch',
      ...(applyMode === 'draft-only' ? ['--draft-only'] : []),
      ...(resumeMode ? ['--resume'] : []),
      ...(followupMode ? ['--followup'] : []),
      '--site',
      targetSite,
      ...validIds,
    ]);
    log('doc-batch', `hugo confirmed ${validIds.length} doc item(s), mode=${applyMode}, resume=${resumeMode}, followup=${followupMode}, site=${targetSite}, pid=${pid}`);
    return {
      message: followupMode
        ? `AI đang kiểm tra & hoàn thiện các điểm đã tích trên Doc cho ${validIds.length} mục (PID ${pid}).`
        : resumeMode
          ? `Đang chạy tiếp phần chưa đăng lên Google Doc cho ${validIds.length} mục đã chọn (PID ${pid}).`
          : `Hugo đã xác nhận ${validIds.length} mục làm Doc (${applyMode === 'draft-only' ? 'chỉ soạn Draft' : 'cập nhật thẳng Google Doc'}). Bot AI đang tự động chạy (PID ${pid}).`,
    };
  }
  if (o.action === 'doc-stop') {
    fs.writeFileSync(docBatchStopFile(), now());
    const cur = loadDocPlan();
    if (cur.batchPid && pidAlive(cur.batchPid)) { try { killTree(cur.batchPid); } catch {} }
    cur.batchRunning = false;
    cur.batchPid = null;
    for (const it of cur.items || []) {
      if (it.status === 'QUEUED' || it.status === 'RUNNING') it.status = 'STOPPED';
      const slug = docItemSlug(it);
      if (fs.existsSync(stateFile(slug))) {
        const stDoc = loadTask(slug);
        for (const j of Object.values(stDoc.jobs || {}) as any[]) {
          if (j.status === 'RUNNING' || j.status === 'QUEUED') {
            if (j.pid) { try { killTree(j.pid); } catch {} }
            j.status = 'STOPPED';
            j.endedAt = j.endedAt || now();
          }
        }
        if (stDoc.stage && !/^(DONE|CLOSED)$/i.test(stDoc.stage)) stDoc.stage = 'STOPPED';
        saveTask(stDoc);
      }
    }
    saveDocPlan(cur);
    log('doc-batch', 'dashboard: Hugo stopped doc-batch');
    return { message: 'Đã dừng hàng đợi viết Doc của AI.' };
  }
  if (o.action === 'run-task-spec') {
    const tid = String(o.id || '').replace(/^#/, '');
    if (!isTaskId(tid)) throw new Error('ID task không hợp lệ');
    const busyKey = `auto-test:task:${tid}`;
    const busyMsg = isBgBusy(busyKey, 8000);
    if (busyMsg) return { message: busyMsg };
    const args = ['auto-test', 'task', '--id', tid, '--site', String(o.sites || 'SG').toUpperCase().replace(/[^A-Z,]/g, '')];
    if (o.live) args.push('--live');
    if (o.retest) args.push('--retest');
    if (o.noEvidence) args.push('--no-evidence');
    if (o.grep) args.push('--grep', String(o.grep).trim().slice(0, 120));
    const pid = spawnSession(`_task_${tid}`, args);
    dashBgTasks.set(busyKey, { at: Date.now(), pid });
    log('auto-test', `dashboard: started task script #${tid} (pid ${pid})`);
    return { message: `Đang chạy script test riêng của task #${tid} (PID ${pid})...` };
  }
  if (o.action === 'auto-test') {
    const suite = String(o.suite || '').toLowerCase();
    if (!['unit', 'api', 'perf', 'security', 'security-ai'].includes(suite)) {
      throw new Error('suite phải là unit, api, perf, security hoặc security-ai');
    }
    const statusKey = suite === 'security-ai' ? 'securityAi' : suite;
    const busyMsg = isBgBusy(`auto-test:${suite}`, 8000);
    if (busyMsg) return { message: busyMsg };
    const args = ['auto-test', suite];
    const targetSite = String(o.site || cfg.defaultSite).toUpperCase();
    if (targetSite === 'ALL' || siteOk(targetSite)) args.push('--site', targetSite);
    if (o.target && /^(all|workspace|backend|api-public|storefront|portal|mixed|custom)$/.test(String(o.target))) args.push('--target', String(o.target));
    if (o.scope) args.push('--scope', String(o.scope).trim().slice(0, 120));
    if (o.mode && /^(baseline|load|stress|spike|soak)$/.test(String(o.mode))) args.push('--mode', String(o.mode));
    if (o.url) args.push('--url', String(o.url).trim().slice(0, 480));
    if (o.concurrency) args.push('--concurrency', String(Math.max(1, Math.min(100, Number(o.concurrency) || 10))));
    if (o.duration) args.push('--duration', String(Math.max(2, Math.min(600, Number(o.duration) || 15))));
    if (o.sla) args.push('--sla', String(Math.max(200, Math.min(30000, Number(o.sla) || 0))));
    setSuiteRunningState(RUN, statusKey, { running: true, pid: process.pid, startedAt: now(), mode: o.mode || o.target || '' });
    const pid = spawnSession(`_auto_${suite}`, args);
    dashBgTasks.set(`auto-test:${suite}`, { at: Date.now(), pid });
    log('auto-test', `dashboard: started ${suite} (pid ${pid})`);
    const names: Record<string, string> = { unit: 'Unit Test (Workspace + Backend Jest)', api: 'API Automation (pacx-auth-bot api-core)', perf: 'Performance / Load / Stress (Staging)', security: 'Security Baseline (Headers & CORS · 0 token)', 'security-ai': 'Cloudflare Security Skill Audit (AI)' };
    return { message: `Đang chạy ${names[suite]} (PID ${pid})...` };
  }
  if (o.action === 'save-smoke-baseline') {
    const authRoot = cfg.authBot?.root || 'S:\\work-space\\pacx-auth-bot';
    const rep = saveSmokeBaseline(authRoot, RUN, o.note || '');
    queueFirestoreSync('qa_config', 'smoke-baseline', rep, { runDir: RUN, rootDir: HERE });
    log('smoke', `dashboard: saved smoke baseline (${rep.totalNonPass} known items)`);
    return { message: `Đã xác nhận ${rep.totalNonPass} ô chưa PASS làm Baseline Chuẩn (các lần chạy sau sẽ tách riêng lỗi mới phát sinh).` };
  }
  if (o.action === 'clear-smoke-baseline') {
    clearSmokeBaseline(RUN);
    queueFirestoreDelete('qa_config', 'smoke-baseline', { runDir: RUN, rootDir: HERE });
    log('smoke', 'dashboard: cleared smoke baseline');
    return { message: 'Đã xóa Baseline Chuẩn đã lưu.' };
  }
  if (o.action === 'open-mongo-tunnel') {
    return (async () => {
      const siteFilter = o.site && String(o.site).toUpperCase() !== 'ALL' ? [String(o.site).toLowerCase()] : null;
      const res = await ensureAllMongoTunnels(RUN, { sites: siteFilter });
      await refreshDaemonProbes().catch(() => {});
      const summary = (res.tunnels || [])
        .map((t: any) => `${String(t.id || '').toUpperCase()} :${t.localPort}=${t.active ? (t.started ? 'OPENED' : 'ONLINE') : `ERR(${t.error || 'down'})`}`)
        .join(', ');
      log('auto-test', `dashboard: mongo ssh tunnels ${summary || 'none'}`);
      const activeList = (res.tunnels || []).filter((t: any) => t.active).map((t: any) => `${String(t.id || '').toUpperCase()} 127.0.0.1:${t.localPort}`);
      const errList = (res.tunnels || []).filter((t: any) => !t.active).map((t: any) => `${String(t.id || '').toUpperCase()}: ${t.error || 'không mở được'}`);
      if (!res.configured) {
        return { tunnel: res, message: 'Chưa cấu hình SSH tunnel nào trong state/ hoặc integrations.json.' };
      }
      if (!activeList.length && errList.length) {
        throw new Error(`Chưa mở được SSH tunnel (${errList.join('; ')}).`);
      }
      const msg = errList.length
        ? `Đang mở: ${activeList.join(', ')} · Chưa mở được: ${errList.join('; ')}.`
        : (res.startedCount > 0
            ? `Đã mở SSH tunnel (${activeList.join(', ')}). Trong Compass chỉ cần trỏ thẳng host:port local và tắt SSH.`
            : `SSH tunnel đang sẵn sàng (${activeList.join(', ')}). Trong Compass trỏ thẳng host:port local và tắt SSH.`);
      return { tunnel: res, message: msg };
    })();
  }
  if (o.action === 'set-pipeline') {
    const mode = String(o.mode || '').toLowerCase();
    if (!['fast', 'full'].includes(mode)) throw new Error('pipeline mode phải là fast hoặc full');
    const cfgPath = path.join(HERE, 'config', 'bot.json');
    const liveCfg = readJson(cfgPath, cfg);
    liveCfg.pipelineMode = mode;
    writeJson(cfgPath, liveCfg);
    cfg.pipelineMode = mode;
    queueFirestoreSync('qa_config', 'bot', liveCfg, { runDir: RUN, rootDir: HERE });
    log('pipeline', `dashboard: switched pipelineMode -> ${mode}`);
    return {
      pipelineMode: mode,
      message: mode === 'fast'
        ? 'Đã chuyển luồng chạy task sang NHANH (5–7 bước gọn, gộp phân tích & viết case 1 lượt, bỏ review AI thừa).'
        : 'Đã chuyển luồng chạy task sang ĐẦY ĐỦ (~20 bước, tách 3 analyze + 3 cases + review AI độc lập).',
    };
  }
  if (o.action === 'auto-schedule') {
    const liveCfg = readJson(path.join(HERE, 'config', 'bot.json'), cfg);
    const saved = saveAutomationSchedule(RUN, {
      enabled: Boolean(o.enabled),
      days: Array.isArray(o.days) ? o.days : undefined,
      startHour: o.startHour,
      endHour: o.endHour,
      intervalMinutes: o.intervalMinutes,
      site: o.site,
      suites: Array.isArray(o.suites) ? o.suites : undefined,
    }, liveCfg);
    log('auto-test', `dashboard: schedule updated (enabled=${saved.enabled}, days=${saved.days.join(',')}, ${saved.startHour}-${saved.endHour}h, every ${saved.intervalMinutes}m, suites=${saved.suites.join(',')})`);
    return {
      schedule: saved,
      message: saved.enabled
        ? `Đã BẬT lịch tự chạy [${saved.suites.join(', ')}] mỗi ${saved.intervalMinutes} phút (${saved.startHour}:00-${saved.endHour}:00 UTC+${saved.utcOffsetHours}).`
        : 'Đã lưu cấu hình lịch chạy (đang TẮT tự chạy định kỳ).',
    };
  }
  if (o.action === 'minor-issue-scan') {
    const rawSites = Array.isArray(o.sites) && o.sites.length
      ? o.sites
      : String(o.site || 'SG,MY,TH,PH').split(/[\s,]+/).filter(Boolean);
    const sites = [...new Set(rawSites.map((s) => String(s).toUpperCase()))];
    if (!sites.length || !sites.every(siteOk)) throw new Error('Các site phải thuộc SG, MY, TH, PH');
    const busyMsg = isBgBusy('minor-issue-scan', 15000);
    if (busyMsg) return { message: busyMsg };
    const writeSheet = o.writeSheet !== false;
    const scanMode = String(o.scanMode || 'deep-safe');
    const tabName = String(o.tabName || formatMinorIssueTabName()).trim();
    const args = botEntryArgs(['minor-issue', '--site', sites.join(',')]);
    if (!writeSheet) args.push('--no-sheet');
    if (o.includeStatic === false) args.push('--no-static');
    if (o.includeWeb === false || scanMode === 'static-only') args.push('--no-web');
    if (scanMode === 'static-only') {
      args.push('--no-security', '--no-flows');
    } else if (scanMode === 'crawl-only') {
      args.push('--flows-mode', 'latest');
    } else if (scanMode === 'deep-full') {
      args.push('--full-e2e');
    } else {
      args.push('--flows-mode', String(o.flowsMode || 'safe'));
    }
    const child = spawn(process.execPath, args, { cwd: HERE, env: process.env, detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    dashBgTasks.set('minor-issue-scan', { at: Date.now(), pid: child.pid });
    log('minor-issue', `dashboard: scan [${sites.join(',')}] mode=${scanMode} tab="${tabName}" sheet=${writeSheet} (pid ${child.pid})`);
    return {
      tabName,
      message: `Đang quét sâu toàn dự án (${scanMode}) trên [${sites.join(', ')}]${writeSheet ? ` và xuất ra tab "${tabName}" trên Google Sheet` : ''} (pid ${child.pid}).`,
    };
  }
  if (o.action === 'db-sync') {
    return (async () => {
      const res = await syncAllToFirestore({ qaRoot: HERE, runDir: RUN, pacxRoot: PACX });
      log('firebase-db', `dashboard: sync synced=${res.synced} errors=${res.errors.length} project=${res.projectId}`);
      return {
        ...res,
        message: `Đã đồng bộ ${res.synced} document lên Firebase Firestore (${res.projectId})${res.errors.length ? ` · ${res.errors.length} lỗi` : ''}.`,
      };
    })();
  }
  if (o.action === 'run-backup') {
    const r = runBackup(backupPaths(), backupOpts());
    recordBackup(RUN, new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10), r);
    log('backup', `dashboard: ${r.copied} file -> ${r.dir} | commit=${r.commit || 'no-change'} | push=${r.push}`);
    return {
      ...r,
      message: `Backup pacx-bot-data: ${r.copied} file${r.commit ? ` · commit ${r.commit}` : ' (không đổi)'} · push ${r.push}.`,
    };
  }
  throw new Error('action phải là run, retest, approve, stop, abort, delete, delete-closed, delete-report, delete-task-spec, set-ai, test-ai, doc-scan, doc-toggle, doc-confirm, doc-stop, watch-auto-ai, allow-in-progress, scan-now, smoke-quick, smoke-full, auto-test, minor-issue-scan, auto-schedule, save-smoke-baseline, clear-smoke-baseline, accounts-check, gateway-intel, storage-cleanup, cleanup-preview, cleanup-keep, storage-cleanup-confirm, retry-blocked, qa-suite, db-sync, run-backup, answer hoặc apply-answers');
}
const dashCtx = () => {
  try { ai = loadAi(HERE, argv); } catch {}
  return { HERE, RUN, cfg, listTasks, readPacxLock, pidAlive, profileName: ai.profileName, isWatchAutoAiEnabled, act: dashboardAction };
};

const rawSite = flag('site') || cfg.defaultSite;
const parsedSites = String(rawSite).split(/[\s,]+/).filter(Boolean).map((s) => s.toUpperCase());
const validSites = parsedSites.filter((s) => ['SG', 'MY', 'TH', 'PH'].includes(s));
const site = validSites.length ? validSites.join(', ') : cfg.defaultSite;
function backupOpts() {
  const liveCfg = readJson(path.join(HERE, 'config', 'bot.json'), cfg);
  const ov = loadUnifiedSchedules(RUN, liveCfg).backup;
  return { ...DEFAULT_BACKUP, ...(liveCfg.backup || {}), ...ov };
}
function backupPaths() {
  return { qaRoot: HERE, runDir: RUN, authRoot: cfg.authBot?.root || 'S:\\work-space\\pacx-auth-bot', trelloRoot: process.env.PACX_BOT_TRELLOBOT || 'S:\\work-space\\trello-claude-bot' };
}
function printBackup(r) {
  console.log(`backup ${r.at}: ${r.copied} file -> ${r.dir} | commit ${r.commit || '(không đổi)'} | push ${r.push}`);
  for (const x of r.skipped) console.log(`  bỏ qua ${x.file}: ${x.why}`);
}
/** Runs automatic git backup to `pacx-bot-data` every `cfg.backup.intervalHours` (6h default). Never in PACX_BOT_HOME tests. */
function nightlyBackup() {
  const o = backupOpts();
  if (o.enabled === false || process.env.PACX_BOT_HOME) return;
  const day = backupDue(RUN, o);
  if (!day) return;
  const ts = new Date().toISOString();
  // its own process: git (and a slow push) must never freeze the dashboard that runs in this watch/dashboard process
  recordBackup(RUN, day.slice(0, 10), { started: ts, at: ts }); // prevent duplicate spawn while child runs
  const child = spawn(process.execPath, botEntryArgs(['backup']), { cwd: HERE, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  child.on('close', (code) => log('backup', (code === 0 ? '' : 'lỗi (exit ' + code + ') ') + (out.trim().split(/\r?\n/)[0] || '')));
}

/** Runs due 0-token Automation suites inside the watch loop according to `config/bot.json` & UI overrides. */
function runScheduledAutomationTick() {
  if (process.env.PACX_BOT_HOME) return;
  const liveCfg = readJson(path.join(HERE, 'config', 'bot.json'), cfg);
  const sched = loadAutomationSchedule(liveCfg, RUN);
  const stPath = path.join(DIRS.state, 'automation', 'schedule-state.json');
  const prevState = readJson(stPath, null);
  const dueCheck = shouldRunScheduledAutomation(sched, prevState, Date.now());
  if (!dueCheck.due) return;

  const suites = (sched.suites || []).filter((s: any) => ['unit', 'api', 'security', 'perf'].includes(s));
  if (!suites.length) return;
  writeJson(stPath, { lastRunAt: now(), localIso: dueCheck.localIso, suites, site: sched.site });
  log('auto-test', `scheduled run due (${dueCheck.localIso}): launching [${suites.join(', ')}] on site=${sched.site}`);
  for (const s of suites) {
    const args = ['auto-test', s, '--site', sched.site];
    if (s === 'perf') args.push('--mode', 'load', '--concurrency', '5', '--duration', '4');
    spawnSession(`_sched_${s}`, args);
  }
}

let weeklyTickBusy = false;
async function runWeeklyReportTick(opts: { liveSyncOnNewMsg?: boolean } = {}) {
  if (process.env.PACX_BOT_HOME || weeklyTickBusy) return;
  weeklyTickBusy = true;
  try {
    const liveCfg = readJson(path.join(HERE, 'config', 'bot.json'), cfg);
    const wOv = loadUnifiedSchedules(RUN, liveCfg).weeklyReport;
    const wCfg = loadWeeklyReportConfig({ ...liveCfg, weeklyReport: { ...(liveCfg.weeklyReport || {}), ...wOv } });
    if (!wCfg.enabled) return;
    const currentPath = path.join(DIRS.state, 'weekly-reports', 'current.json');
    const prev = readJson(currentPath, null);
    const check = shouldAutoUpdateWeeklyReport(wCfg, prev, Date.now());
    const trelloRoot = process.env.TRELLO_BOT_ROOT || 'S:\\work-space\\trello-claude-bot';

    let importedCount = 0;
    try {
      const syncRes = await syncDiscordChannelForWeek({ runDir: RUN, trelloRoot, offsetHours: wCfg.utcOffsetHours });
      importedCount = syncRes?.importedCount || 0;
    } catch {}

    if (opts.liveSyncOnNewMsg && importedCount === 0 && !check.due) return;
    if (!opts.liveSyncOnNewMsg && !check.due && importedCount === 0) return;

    try { await verifyWeeklyTaskSheets({ runDir: RUN, trelloRoot, offsetHours: wCfg.utcOffsetHours }); } catch {}
    const notifiedAt = check.isFridayFinalTick ? now() : undefined;
    const report = generateAndSaveWeeklyReport({
      pacxRoot: PACX,
      runDir: RUN,
      trelloRoot,
      botCfg: liveCfg,
      fridayNotifiedAt: notifiedAt ?? null,
    });
    log(
      'weekly-report',
      `updated ${report.subject}: Done=${report.doneTasks.length}, InProgress=${report.inProgressTasks.length}${importedCount > 0 ? ` (+${importedCount} Discord)` : ''}${check.isFridayFinalTick ? ' [FRIDAY FINAL]' : ''}`,
    );
    if (check.isFridayFinalTick && wCfg.notifyWindowsOnFriday) {
      notifyWindows(
        `Weekly QA Report (${report.week.label})`,
        `Đã chốt báo cáo Thứ 6: ${report.doneTasks.length} Done, ${report.inProgressTasks.length} In Progress. Mở Dashboard mục Báo cáo tuần để copy gửi mail.`,
      );
    }
  } finally {
    weeklyTickBusy = false;
  }
}

function isNodeProcessAlive(pid: number): boolean {
  if (!pidAlive(pid)) return false;
  if (process.platform !== 'win32') return true;
  try {
    const r = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
    });
    const out = String(r.stdout || '').toLowerCase();
    if (!out || out.includes('no tasks are running')) return false;
    return out.includes('node.exe');
  } catch {
    return true;
  }
}

if (cmd === 'run') {
  if (!positional.length) { console.error('usage: run <ID> [<ID> ...] [--site SG] [--from stage] [--profile p] [--ai kind=spec] [--allow-in-progress]'); process.exit(2); }
  try { summary(await Promise.all(positional.map((id) => runTask(id, site, flag('from'))))); }
  finally { await closeCachedCdp(); }
} else if (cmd === 'intake') {
  const [id] = positional;
  if (!id) { console.error('usage: intake <ID> [--site SG] [--card-json <path>] [--allow-in-progress]'); process.exit(2); }
  const cardJsonPath = flag('card-json');
  const allowInProgress = argv.includes('--allow-in-progress') || isAllowInProgressEnabled();
  const s = flag('site') ? site : taskSites(id, site);
  const t0 = loadTask(id);
  if (!t0.site) { t0.site = s; saveTask(t0); }
  try {
    const r = await runZeroTokenJob(id, 'plan-intake', ({ statusFile }) =>
      runPlaywrightPlanIntake({
        id, pacxRoot: PACX, taskDir: taskDir(id), reportDir: reportDir(id), runDir: RUN, statusFile,
        cardJsonPath, authBotRoot: cfg.authBot?.root, allowInProgress,
      }), { browser: !cardJsonPath, timeoutMin: 5 });
    const t = loadTask(id);
    const prev = String(t.stage || '').toUpperCase();
    if (r.status === 'DONE' && (!prev || ['NEW', 'PENDING', 'PLAN-INTAKE'].includes(prev) || prev.startsWith('BLOCKED'))) {
      t.stage = 'INTAKE_READY';
      t.message = 'Prepared 0-token intake (waiting for manual Run)';
      saveTask(t);
    }
    summary([{ id, state: r.status, message: r.status === 'DONE' ? '0-token intake ready' : r.status }]);
    if (r.status !== 'DONE') process.exitCode = 1;
  } finally {
    await closeCachedCdp();
  }
} else if (cmd === 'retest') {
  const [id, list] = positional;
  if (!id) { console.error('usage: retest <ID> [caseNo,caseNo]'); process.exit(2); }
  try { summary([await runTask(id, site, null, { retest: true, cases: list ? list.split(',').map(Number) : [] })]); }
  finally { await closeCachedCdp(); }
} else if (cmd === 'answers') {
  const [id] = positional;
  if (!id) { console.error('usage: answers <ID>   (apply the answers of Hugo to the open questions, then retest the affected cases)'); process.exit(2); }
  const n = pendingAnswers(reportDir(id)).length;
  if (!n) { console.log(`#${id}: no new answers to apply (answer the questions on the dashboard first)`); process.exit(0); }
  try { summary([await runTask(id, flag('site') ? site : taskSites(id, site), null, { answers: true })]); }
  finally { await closeCachedCdp(); }
} else if (cmd === 'auto') {
  try { summary(await autoOnce(site, { autoAi: rest.includes('--scan-only') ? false : undefined })); }
  finally { await closeCachedCdp(); }
} else if (cmd === 'retry-blocked') {
  clearPreflightCache();
  const dismissed = getDismissedIds();
  const blocked = listTasks().filter((t) => !dismissed.has(String(t.id)) && String(t.stage || '').toUpperCase() === 'BLOCKED');
  if (!blocked.length) { console.log('No BLOCKED tasks to resume.'); process.exit(0); }
  try { summary(await Promise.all(blocked.map((t) => runTask(String(t.id), t.site || site)))); }
  finally { await closeCachedCdp(); }
} else if (cmd === 'watch') {
  const wl = path.join(DIRS.state, 'watch.lock');
  if (fs.existsSync(wl)) {
    const existing = readJson(wl, null);
    if (existing && existing.pid && !isNodeProcessAlive(Number(existing.pid))) {
      try { fs.unlinkSync(wl); } catch {}
    }
  }
  if (!tryTake(wl, 24 * 3600e3)) { console.error('another `bot watch` is already running'); process.exit(1); }
  process.on('exit', () => { try { fs.unlinkSync(wl); } catch {} });
  process.on('SIGINT', async () => { await closeCachedCdp(); process.exit(0); });
  const every = (cfg.watch?.intervalMinutes || 30) * 60e3;
  // the live dashboard runs inside the watch process (skipped quietly if another one already serves the port)
  const dport = cfg.dashboard?.port || 3900;
  startDashboard(dashCtx(), dport, cfg.dashboard?.refreshSeconds || 3)
    .on('listening', () => log('watch', `dashboard: http://127.0.0.1:${dport}/`))
    .on('error', () => log('watch', `dashboard port ${dport} busy, not started here`));
  // Warm configured MongoDB SSH tunnels in background so Compass/tests/MCP can share ports without manual SSH.
  ensureAllMongoTunnels(RUN)
    .then((r) => {
      const summary = (r.tunnels || []).map((t: any) => `${String(t.id || '').toUpperCase()}:${t.localPort}=${t.active ? 'ON' : 'OFF'}`).join(' ');
      if (summary) log('watch', `mongo ssh tunnels: ${summary}`);
      return refreshDaemonProbes().catch(() => {});
    })
    .catch(() => {});
  log('watch', `started: every ${every / 60e3} min, days ${cfg.watch?.days}, ${cfg.watch?.startHour}:00-${cfg.watch?.endHour}:00 (UTC+${cfg.watch?.utcOffsetHours}) | taskOrchestration=${cfg.watch?.taskOrchestration !== false} | automationSchedule=${cfg.automationSchedule?.enabled === true} | backup every ${backupOpts().intervalHours || 24}h | weeklyDiscordSync=45s`);
  // Fast live listener for new Discord messages from Bot or Hugo Nguyen (every 45s)
  const weeklyTimer = setInterval(() => {
    runWeeklyReportTick({ liveSyncOnNewMsg: true }).catch(() => {});
  }, 45_000);
  weeklyTimer.unref?.();
  for (;;) {
    await syncSchedulesFromFirestore(RUN, cfg).catch(() => {});
    const liveSched = loadUnifiedSchedules(RUN, cfg);
    nightlyBackup();
    if (liveSched.watch.taskOrchestration === true) {
      if (inWatchWindow(liveSched.watch)) {
        try {
          const res = await autoOnce(site, {
            fromWatch: true,
            autoAi: liveSched.watch.autoResumeAi,
            autoRetest: liveSched.watch.autoRetestAi,
          });
          if (res.length) summary(res);
        } catch (e) { log('watch', `error ${e.message}`); }
      }
      else log('watch', 'outside working hours, sleeping');
    }
    runScheduledAutomationTick();
    await runWeeklyReportTick().catch(() => {});
    fs.writeFileSync(wl, JSON.stringify({ pid: process.pid, at: Date.now() }));
    await sleep(Math.max(5, liveSched.watch.intervalMinutes || 30) * 60e3);
  }
} else if (cmd === 'doc-scan') {
  try {
    const plan = await runDocScanCommand(site);
    console.log(`doc-scan: ${(plan.items || []).length} items (staging ahead=${plan.scanMeta?.aheadCount}, main recent=${plan.scanMeta?.mainRecentCount}, stagingWeb=${plan.scanMeta?.stagingReachable})`);
  } finally { await closeCachedCdp(); }
} else if (cmd === 'doc-batch') {
  if (!positional.length) { console.error('usage: doc-batch [--draft-only] [--resume] [--followup] [--site SG] <itemId...>'); process.exit(2); }
  try { await runDocBatchCommand(positional, { targetSite: site, applyMode: rest.includes('--draft-only') ? 'draft-only' : 'live', resume: rest.includes('--resume'), followup: rest.includes('--followup') }); }
  finally { await closeCachedCdp(); }
} else if (cmd === 'auto-test') {
  const [suite] = positional;
  if (!['unit', 'api', 'perf', 'security', 'security-ai', 'task'].includes(String(suite || '').toLowerCase())) {
    console.error('usage: auto-test <unit|api|perf|security|security-ai|task --id <taskId> [--live] [--retest] [--no-evidence] [--grep text]> [--site SG|ALL] [--target ...] [--scope regex] [--mode baseline|load|stress|spike|soak] [--url https://...] [--concurrency 10] [--duration 15] [--sla ms]');
    process.exit(2);
  }
  const s = String(suite).toLowerCase();
  const siteFlag = flag('site');
  const targetSite = siteFlag ? siteFlag.toUpperCase() : cfg.defaultSite;
  if (s === 'task') {
    const res: any = await runTaskSpecSuite({ pacxRoot: PACX, runDir: RUN, id: flag('id'), sites: flag('site') || 'SG', live: rest.includes('--live'), retest: rest.includes('--retest'), noEvidence: rest.includes('--no-evidence'), grep: flag('grep') || '' });
    const c: any = res.counts || {};
    console.log(`auto-test task #${res.id}: passed=${c.passed ?? '?'} failed=${c.failed ?? '?'} blocked=${c.blocked ?? '?'} skipped=${c.skipped ?? '?'}${res.error ? ' | ' + res.error : ''}`);
    if (res.exit) process.exitCode = 1;
  } else if (s === 'unit') {
    const res = await runUnitTestSuite({ qaRoot: HERE, pacxRoot: PACX, runDir: RUN, target: flag('target') || 'all', scope: flag('scope') || '' });
    console.log(`auto-test unit: ${res.overall} | pass=${res.summary.passed} fail=${res.summary.failed} skip=${res.summary.skipped}`);
    if (res.overall === 'FAIL') process.exitCode = 1;
  } else if (s === 'api') {
    const res = await runApiAutomationSuite({ authRoot: cfg.authBot?.root || 'S:\\work-space\\pacx-auth-bot', site: targetSite, runDir: RUN });
    console.log(`auto-test api: ${res.overall} | checks=${res.summary.checksPassed}/${res.summary.checksTotal}`);
    if (res.overall === 'FAIL') process.exitCode = 1;
  } else if (s === 'perf') {
    const res: any = await runPerfLoadStressSuite({
      mode: flag('mode') || 'load',
      site: targetSite,
      targetKind: flag('target') || 'api-public',
      targetUrl: flag('url') || '',
      concurrency: Number(flag('concurrency')) || 10,
      durationSec: Number(flag('duration')) || 15,
      slaP95Ms: Number(flag('sla')) || 0,
      runDir: RUN,
    });
    console.log(`auto-test perf (${res.mode}/${res.targetKind}): ${res.overall} | reqs=${res.summary.totalRequests} avgRps=${res.summary.avgRps} p95=${res.summary.worstP95Ms}ms err=${res.summary.errorRatePct}%`);
    if (res.overall === 'FAIL') process.exitCode = 1;
  } else if (s === 'security') {
    const urlFlag = flag('url');
    const res = await runSecurityStaticAndHeadersSuite({ pacxRoot: PACX, runDir: RUN, site: targetSite, targetUrls: urlFlag ? [urlFlag] : [] });
    console.log(`auto-test security: ${res.overall} | findings=${res.summary.total} (H:${res.summary.high} M:${res.summary.medium} L:${res.summary.low}) | cfSkill=${res.cloudflareSkillReady}`);
  } else if (s === 'security-ai') {
    const res = await runSecurityAuditAiJob({ targetSite, scope: flag('scope') || '' });
    console.log(`auto-test security-ai: ${res.overall} | findings=${res.findingsCount} validatorOk=${res.validatorOk} dir=${res.outDir}`);
    if (!res.validatorOk || res.jobStatus !== 'DONE') process.exitCode = 1;
  }
} else if (cmd === 'auto-decide') {
  const [id] = positional;
  if (!id) { console.error('usage: auto-decide <ID>'); process.exit(2); }
  const cleanId = String(id).replace(/^#/, '');
  const res = autoResolveQuestions(reportDir(cleanId), { pacxRoot: PACX, id: cleanId, markApplied: true });
  console.log(`#${cleanId}: auto-decided ${res.resolvedCount} question(s).`);
} else if (cmd === 'doc') {
  const [id, ...scope] = positional;
  if (!id || !scope.length) { console.error('usage: doc <ID> <section / scope Hugo assigns>   e.g. bot doc 350 "4.3 Domain renewal"'); process.exit(2); }
  try { summary([await docTask(id, site, scope.join(' '))]); }
  finally { await closeCachedCdp(); }
} else if (cmd === 'close') {
  const [id, ...reasonParts] = positional;
  if (!id) { console.error('usage: close <ID> [--force] [--include-local-evidence]   (--force closes mid-way without requiring Playbook 08)'); process.exit(2); }
  if (rest.includes('--force') || rest.includes('--abort')) {
    abortTaskNow(id, reasonParts.join(' '));
    console.log(`#${id}: force-closed mid-way -> CLOSED`);
  } else {
    try { summary([await closeTask(id, site, rest.includes('--include-local-evidence'))]); }
    finally { await closeCachedCdp(); }
  }
} else if (cmd === 'abort') {
  const [id, ...reasonParts] = positional;
  if (!id) { console.error('usage: abort <ID> [reason]   (stop running jobs and mark task as CLOSED mid-way)'); process.exit(2); }
  abortTaskNow(id, reasonParts.join(' '));
  console.log(`#${id}: aborted mid-way -> CLOSED`);
} else if (cmd === 'delete' || cmd === 'rm') {
  const purgePacx = rest.includes('--purge-pacx');
  const allClosed = rest.includes('--closed') || rest.includes('--all-closed');
  if (allClosed) {
    const tasks = listTasks();
    const closedIds = tasks.filter((t) => ['CLOSED', 'DONE'].includes(String(t.stage || '').toUpperCase())).map((t) => String(t.id));
    if (!closedIds.length) { console.log('Không có task nào đang ở trạng thái CLOSED / DONE.'); process.exit(0); }
    for (const id of closedIds) {
      const removed = deleteTaskFilesNow(id, purgePacx);
      console.log(`#${id}: deleted (${removed.join(', ') || 'dismissed'})${purgePacx ? ' (PACX purged)' : ''}`);
    }
    console.log(`Đã xóa hoàn tất ${closedIds.length} task đã CLOSED.`);
  } else {
    if (!positional.length) { console.error('usage: delete <ID> [<ID> ...] [--closed] [--purge-pacx]'); process.exit(2); }
    for (const id of positional) {
      const removed = deleteTaskFilesNow(id, purgePacx);
      console.log(`#${id}: deleted (${removed.join(', ') || 'dismissed'})${purgePacx ? ' (PACX purged)' : ''}`);
    }
  }
} else if (cmd === 'dashboard') {
  const port = Number(flag('port')) || cfg.dashboard?.port || 3900;
  startDashboard(dashCtx(), port, cfg.dashboard?.refreshSeconds || 3)
    .on('error', (e: any) => { console.error(`dashboard: ${e.code === 'EADDRINUSE' ? `port ${port} is in use (already running? open http://127.0.0.1:${port}/)` : e.message}`); process.exit(1); });
  const url = `http://127.0.0.1:${port}/`;
  console.log(`dashboard: ${url}  (live, Ctrl+C to stop)`);
  if (!rest.includes('--no-open')) spawn('cmd', ['/c', 'start', '""', url], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
  setTimeout(nightlyBackup, 5000).unref();
  setInterval(nightlyBackup, 15 * 60e3).unref();
} else if (cmd === 'launch') {
  const pass = rest.filter((a, i) => a.startsWith('--') || VALUE_FLAGS.has(rest[i - 1]));
  for (const id of positional) {
    const args = ['/c', 'start', `"PACX #${id}"`, 'cmd', '/k', 'node', ...botEntryArgs(['run', id]).map((x) => (/\s/.test(x) ? `"${x}"` : x)), ...pass.map((x) => (/\s/.test(x) ? `"${x}"` : x))];
    spawn('cmd', args, { cwd: HERE, shell: false, detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
    console.log(`#${id}: session window opened`);
  }
} else if (cmd === 'approve') {
  const [id, what] = positional;
  if (what === 'login') { console.log('Login is done by the pacx-auth-bot extension now; after fixing a NEED_LOGIN just run the task again.'); process.exit(0); }
  try { if (!id) throw new Error('missing ID'); approveGate(id, what); }
  catch (e) { console.error(`usage: approve <ID> gate2|gap|review|gate5  (${e.message})`); process.exit(2); }
  console.log(`#${id}: ${what} recorded. Continue: node bot.mjs run ${id}`);
} else if (cmd === 'minor-issue') {
  const sitesArg = String(flag('site') || 'SG,MY,TH,PH').split(/[\s,]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
  const flowsMode = rest.includes('--full-e2e')
    ? 'full'
    : (rest.includes('--no-flows') ? 'skip' : (flag('flows-mode') || flag('mode') || 'safe'));
  const minorIssueOpts: Record<string, any> = {
    pacxRoot: PACX,
    authBotRoot: cfg.authBot?.root,
    runDir: RUN,
    sites: sitesArg,
    includeStatic: !rest.includes('--no-static'),
    includeWeb: !rest.includes('--no-web'),
    includeSecurity: !rest.includes('--no-security'),
    includeFlows: !rest.includes('--no-flows'),
    includeMobile: !rest.includes('--no-mobile'),
    flowsMode,
    writeSheet: !rest.includes('--no-sheet'),
    tabName: flag('tab') || formatMinorIssueTabName(),
  };
  const res = await runMinorIssueScanAndPublish(minorIssueOpts);
  console.log(`minor-issue [${res.tabName}]: total=${res.counts.total} (H:${res.counts.high} M:${res.counts.medium} L:${res.counts.low}) | sheet=${res.sheetStatus}${res.tabUrl ? ` | ${res.tabUrl}` : ''}`);
  if (res.error) console.log(`  note: ${res.error}`);
  await closeCachedCdp();
} else if (cmd === 'quality') {
  // per-task quality report: results, techniques, API cases, lanes, AC x technique matrix, issues (lib/quality.mjs)
  const ids = positional.length ? positional : listTasks().map((t) => String(t.id));
  for (const id of ids) {
    const q = readTaskQuality(PACX, id, taskDir(id));
    if (!q) { console.log(`#${id}: no project/test-cases/${id}.csv`); continue; }
    const tech = Object.entries(q.byTechnique).filter(([, n]) => n).map(([t, n]) => `${t} ${n}`).join(', ') || '-';
    console.log(`#${id}: ${q.total} cases | Pass ${q.byResult.Pass} Fail ${q.byResult.Fail} Pending ${q.byResult.Pending} Blocked ${q.byResult.Blocked}${q.passRate != null ? ` (${q.passRate}% pass)` : ''} | API ${q.apiCases} | ${tech}${q.unlabelled ? ` | no technique ${q.unlabelled}` : ''}${q.lanes ? ` | lanes SF ${q.lanes.storefront} Admin ${q.lanes.admin} API ${q.lanes.api}` : ''}`);
    for (const i of q.issues) console.log(`   - ${i}`);
  }
} else if (cmd === 'autogate') {
  // kill switch for the live auto-gate (D-WS-179): off = every gate waits for Hugo again, on = back to the policy
  const off = path.join(DIRS.state, 'AUTO_GATE_OFF');
  const [sub] = positional;
  if (sub === 'off') { fs.mkdirSync(DIRS.state, { recursive: true }); fs.writeFileSync(off, new Date().toISOString() + ' turned off by bot autogate off\n'); }
  else if (sub === 'on') { try { fs.unlinkSync(off); } catch { /* already on */ } }
  else if (sub && sub !== 'status') { console.error('usage: autogate on|off|status'); process.exit(2); }
  const pol = { ...DEFAULT_AUTO_GATE, ...(cfg.autoGate || {}) };
  console.log(`auto-gate: ${fs.existsSync(off) ? 'OFF (kill switch)' : pol.mode} | gates ${pol.gates.join(', ')}`);
} else if (cmd === 'backup') {
  // nightly backup of non-secret data to the private repo (lib/backup.mjs); runs now
  try { const r = runBackup(backupPaths(), backupOpts()); recordBackup(RUN, new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10), r); printBackup(r); }
  catch (e) { console.error('backup: ' + e.message); process.exit(1); }
} else if (cmd === 'db') {
  const [sub = 'status'] = positional;
  try {
    if (sub === 'status') {
      const st = await checkFirestoreHealth({ rootDir: HERE, runDir: RUN });
      const info = readFirebaseDbStatus(RUN, HERE);
      console.log(`Firebase DB: ${st.configured ? `configured (${st.projectId})` : 'NOT configured'} | connected=${Boolean(st.connected)}`);
      console.log(`  ${st.message}`);
      if (info.lastSyncAt) console.log(`  Last sync: ${info.lastSyncAt} (collection=${info.lastCollection || 'all'}, docs=${info.totalSyncedDocs || 0})${info.lastError ? ` | err=${info.lastError}` : ''}`);
    } else if (sub === 'push' || sub === 'sync') {
      const r = await syncAllToFirestore({ qaRoot: HERE, runDir: RUN, pacxRoot: PACX });
      console.log(`Firebase DB push (${r.projectId}): synced=${r.synced} errors=${r.errors.length}`);
      for (const e of r.errors) console.log(`  ! ${e}`);
      if (r.errors.length) process.exitCode = 1;
    } else if (sub === 'pull') {
      const r = await pullAllFromFirestore({ qaRoot: HERE, runDir: RUN });
      console.log(`Firebase DB pull (${r.projectId}): restored=${r.restored} documents from Firestore`);
    } else if (sub === 'prune') {
      const r = await pruneStaleFirestoreData({ qaRoot: HERE, runDir: RUN, pacxRoot: PACX });
      console.log(`Firebase DB prune (${r.projectId || '-'}): deleted=${r.deleted} stale docs from Firestore`);
    } else {
      console.error('usage: node bot.mjs db [status|push|pull|prune]');
      process.exit(2);
    }
  } catch (e) { console.error('db: ' + e.message); process.exit(1); }
} else if (cmd === 'admin') {
  // dashboard admin account (section "Cấu hình"): only this account may change projects and bots on the web
  const [sub, name] = positional;
  try {
    if (sub === 'create' || sub === 'reset') {
      const acc = readAccount();
      const user = name || acc?.username;
      if (!user) throw new Error('usage: admin create <ten-dang-nhap>');
      if (sub === 'create' && acc && acc.username.toLowerCase() !== user.toLowerCase()) throw new Error(`da co tai khoan "${acc.username}". Dat lai mat khau: node dist/bot.js admin reset`);
      const pw = createAccount(user);
      console.log(`Tai khoan quan tri: ${user}\nMat khau (chi hien 1 lan, hay doi tren web muc Cau hinh): ${pw}\nDang nhap: http://127.0.0.1:${cfg.dashboardPort || 3900}/#config`);
    } else if (sub === 'show' || !sub) {
      const acc = readAccount();
      console.log(acc ? `Tai khoan: ${acc.username} (tao ${acc.createdAt}, doi mat khau ${acc.passwordChangedAt})` : 'Chua co tai khoan. Tao: node dist/bot.js admin create <ten>');
      const reg = loadRegistry();
      console.log(`Du an: ${reg.projects.map((p) => p.id + (p.primary ? '*' : '')).join(', ')} | Bot: ${reg.bots.map((b) => b.id + (b.enabled ? '' : '(tat)')).join(', ')}`);
      for (const e of [...reg.errors, ...reg.warnings]) console.log(`  ! ${e}`);
    } else throw new Error('usage: admin create <ten> | admin reset | admin show');
  } catch (e) { console.error(e.message); process.exit(2); }
} else if (cmd === 'status') {
  printStatus();
} else if (cmd === 'stop') {
  for (const id of positional) { fs.writeFileSync(stopFlag(id), now()); console.log(`#${id}: STOP flag set, running jobs will be killed`); }
} else if (cmd === 'reset') {
  const [id, stage] = positional;
  const t = loadTask(id);
  for (const k of Object.keys(t.jobs)) if (!stage || k.startsWith(stage)) { delete t.jobs[k]; fs.rmSync(path.join(taskDir(id), `${k}.status`), { force: true }); }
  saveTask(t); console.log(`#${id}: jobs reset${stage ? ` (${stage}*)` : ''}`);
} else if (cmd === 'ai') {
  const [sub, a, b] = rest;
  const local = readJson(localFile, {});
  const kinds = Object.keys(KIND_META);
  if (!sub || sub === 'show') showAi();
  else if (sub === 'profiles') for (const [n, p] of Object.entries(ai.base.profiles) as [string, any][]) console.log(`${n === ai.profileName ? '*' : ' '} ${n.padEnd(12)} ${p._comment || ''}`);
  else if (sub === 'profile') {
    if (!ai.base.profiles[a]) { console.error(`unknown profile; have ${Object.keys(ai.base.profiles).join(', ')}`); process.exit(2); }
    local.profile = a; writeJson(localFile, local); console.log(`profile = ${a}`);
  } else if (sub === 'set') {
    if ((!kinds.includes(a) && a !== 'all') || !b) { console.error(`usage: ai set <${kinds.join('|')}|all> <spec[,spec]>   e.g. ai set casesWorker gemini:pro,claude:opus`); process.exit(2); }
    local.assign ??= {};
    for (const k of a === 'all' ? kinds : [a]) local.assign[k] = b.includes(',') ? b.split(',') : b;
    writeJson(localFile, local); console.log(`${a} = ${b}  (saved to config/ai.local.json)`);
  } else if (sub === 'unset') {
    if (a && local.assign) delete local.assign[a]; else { delete local.assign; delete local.profile; }
    writeJson(localFile, local); console.log('override removed');
  } else if (sub === 'test') {
    for (const [name, P] of Object.entries(ai.providers) as [string, any][]) {
      if (!binExists(P.bin)) { console.log(`${name}: NOT installed (${P.bin})`); continue; }
      const r = spawnSync(`${q(P.bin)} --version`, { shell: true, encoding: 'utf8', timeout: 30000, windowsHide: true });
      console.log(`${name}: ${r.status === 0 ? 'ok ' + (r.stdout || '').trim().split(/\r?\n/)[0] : 'exit ' + r.status}`);
    }
  } else console.error('ai show|profiles|profile <n>|set <kind> <spec>|unset [kind]|test');
} else if (cmd === 'doctor') {
  const ok = (c, m) => console.log(`${c ? 'OK     ' : 'MISSING'} ${m}`);
  ok(fs.existsSync(PACX), `PACX root ${PACX}`);
  for (const f of ['CLAUDE.md', 'CONTEXT.md', 'playbooks/11-run.md', 'rules/06-test-cases.md', 'config/links.md', 'tools/pipeline/reviewer-checklist.md', 'outputs/reports/_workspace/LOCK'])
    ok(fs.existsSync(path.join(PACX, f)), f);
  for (const [n, P] of Object.entries(ai.providers) as [string, any][]) ok(binExists(P.bin), `${n} CLI (${P.bin})`);
  ok(fs.existsSync(path.join(cfg.authBot.root, cfg.authBot.cli)), `pacx-auth-bot CLI (${path.join(cfg.authBot.root, cfg.authBot.cli)})`);
  ok(fs.existsSync(path.join(cfg.authBot.root, 'chrome-extension', 'content-script.js')), 'pacx-auth-bot extension build (load it in the PACX-QA Chrome profile)');
  let pwOk = false, cdpInfo: any = null;
  try { await loadPlaywright({ pacxRoot: PACX, authBotRoot: cfg.authBot?.root }); pwOk = true; } catch {}
  try { cdpInfo = await findChromeCdpEndpoint(PACX); } catch {}
  ok(pwOk, 'Playwright runtime (0-token scripts: scan, plan-intake, sheet, drive, close, sf lane)');
  ok(Boolean(cdpInfo), `Chrome CDP endpoint (${cdpInfo ? `${cdpInfo.type}: ${cdpInfo.url}` : 'not open; headless/profile fallback'})`);
  ok(binExists('playwright-cli'), 'playwright-cli (Storefront lane fallback)');
  ok(fs.existsSync(path.join(PACX, 'tools', 'close-task.cmd')), 'tools/close-task.cmd (close-out)');
  for (const k of ['_common', '_autonomy', '_auth', 'scan', 'plan', 'analyze-worker', 'analyze-merge', 'cases-worker', 'cases-merge', 'review-cases', 'sheet', 'spec-gen', 'execute', 'review-results', 'bug', 'audit', 'state-merge', 'retest-plan', 'retest-execute', 'sheet-gap', 'sheet-fail', 'execute-sf', 'execute-api', 'execute-publish', 'doc', 'doc-draft', 'doc-publish', 'security-audit', 'close', 'answers-apply'])
    ok(fs.existsSync(path.join(DIRS.prompts, `${k}.md`)), `prompt ${k}`);
  showAi();
} else if (cmd === 'weekly-report') {
  const dateArg = flag('date');
  const nowMs = dateArg ? Date.parse(`${dateArg}T12:00:00+07:00`) : Date.now();
  if (!Number.isFinite(nowMs)) { console.error('invalid --date (expected YYYY-MM-DD)'); process.exit(2); }
  const liveCfg = readJson(path.join(HERE, 'config', 'bot.json'), cfg);
  const trelloRoot = process.env.TRELLO_BOT_ROOT || 'S:\\work-space\\trello-claude-bot';
  await syncDiscordChannelForWeek({ runDir: RUN, trelloRoot, nowMs }).catch(() => {});
  const report = generateAndSaveWeeklyReport({
    pacxRoot: PACX,
    runDir: RUN,
    trelloRoot,
    botCfg: liveCfg,
    nowMs,
  });
  if (rest.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(report.fullEmailText);
    if (!rest.includes('--stdout')) {
      console.log('\n---');
      console.log(`Saved (${report.doneTasks.length} Done, ${report.inProgressTasks.length} In Progress):`);
      for (const p of report.savedPaths) console.log(`  - ${p}`);
    }
  }
} else {
  console.log('commands: run | auto | watch | retest | launch | approve | status | stop | reset | ai | weekly-report | doctor | db   (header of bot.mjs)');
}
