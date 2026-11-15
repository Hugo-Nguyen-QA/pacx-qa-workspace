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
import { fileURLToPath } from 'node:url';
import { loadAi, resolveChain, buildCommand, describe, binExists } from './lib/ai.mjs';
import { startDashboard, readCompanionDiskInfo } from './lib/dashboard.mjs';
import { advise, logDecision, readTaskEvidence } from './lib/decide.mjs';
import { readTaskQuality } from './lib/quality.mjs';
import { readAccount, createAccount } from './lib/admin.mjs';
import { loadRegistry } from './lib/projects.mjs';
import { runBackup, backupDue, recordBackup, DEFAULT_BACKUP } from './lib/backup.mjs';
import { evaluateAutoGate, DEFAULT_AUTO_GATE } from './lib/auto-gate.mjs';
import { answerQuestion, pendingAnswers, markAnswersApplied, FILE_OK as Q_FILE_OK } from './lib/questions.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const writeJson = (p, o) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(o, null, 2)); };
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
const flag = (n) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : undefined; };
const VALUE_FLAGS = new Set(['--site', '--from', '--profile', '--ai', '--project']);
const positional = rest.filter((a, i) => !a.startsWith('--') && !VALUE_FLAGS.has(rest[i - 1])).map((a) => a.replace(/^#/, ''));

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

let ai;
try { ai = loadAi(HERE, argv); } catch (e) { console.error(e.message); process.exit(1); }

/** Job kinds: out = writes exactly one output file (Gemini-capable), browser = needs Claude in Chrome (one shared slot). */
const KIND_META = {
  scan: { browser: true }, plan: { browser: true }, analyzeWorker: { out: true }, analyzeMerge: {}, casesWorker: { out: true },
  casesMerge: {}, reviewCases: { out: true }, sheet: { browser: true }, execute: { browser: true }, reviewResults: { out: true },
  bug: { out: true }, audit: { out: true }, retestPlan: {}, stateMerge: {},
  executeSf: { playwright: true }, executeApi: {}, doc: { browser: true }, close: { browser: true },
};
const FINISHED = new Set(['WAITING_GATE5', 'DONE', 'CLOSED']);

/* ---------- file semaphores (shared by every bot process / console window) ---------- */
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
function tryTake(file, staleMs) {
  try { fs.writeFileSync(file, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' }); return true; }
  catch {
    const o = readJson(file, null);
    if (!o || !pidAlive(o.pid) || Date.now() - o.at > staleMs) { try { fs.unlinkSync(file); } catch {} }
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
const stateFile = (id) => path.join(DIRS.state, `${id}.json`);
const loadTask = (id) => readJson(stateFile(id), { id, stage: 'new', jobs: {}, history: [] });
const saveTask = (t) => writeJson(stateFile(t.id), t);
const taskDir = (id) => path.join(PACX, 'outputs', 'reports', id, 'orchestrator');
const reportDir = (id) => path.join(PACX, 'outputs', 'reports', id);
const gate = (id, n) => path.join(DIRS.gates, `${id}.${n}`);
const hasGate = (id, n) => fs.existsSync(gate(id, n));
const stopFlag = (id) => path.join(DIRS.gates, `${id}.STOP`);

/* ---------- prompts (prompts/<name>.md; _common first, optional extra sections, optional appended text) ---------- */
function render(name, vars, extras = [], append = '') {
  const f = (n) => { const p = path.join(DIRS.prompts, `${n}.md`); if (!fs.existsSync(p)) throw new Error(`prompt missing: ${p}`); return fs.readFileSync(p, 'utf8'); };
  // _autonomy = bot-only rules of the unattended run (D-WS-179); the PACX CLAUDE.md stays untouched
  const text = [f('_common'), f('_autonomy'), f(name), ...extras.map(f), append].filter(Boolean).join('\n\n');
  return text.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? `{{${k}}}`);
}

/* ---------- AI job runner ---------- */
const q = (x) => (/\s/.test(x) && !/^".*"$/.test(x) ? `"${x}"` : x);
const killTree = (pid) => spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
const env4child = () => { const e = { ...process.env, PACX_BOT: '1' }; for (const v of ['DISCORD_WEBHOOK_URL', 'TRELLO_KEY', 'TRELLO_TOKEN', 'GH_TOKEN']) delete e[v]; return e; };

async function runAttempt(job, agent, prompt, statusFile, timeoutMs) {
  const { id, key } = job;
  const cmdSpec = buildCommand(agent, job, { prompt, sessionSettings: path.join(HERE, cfg.sessionSettings) });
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
  child.stdout.on('data', (d) => { if (cmdSpec.captureStdout) captured += d; });
  child.stdout.pipe(transcript); child.stderr.pipe(errLog);
  child.stdin.end(cmdSpec.prompt);
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; killTree(child.pid); }, timeoutMs);
  const watch = setInterval(() => { if (fs.existsSync(stopFlag(id))) killTree(child.pid); }, 2000);
  const code = await new Promise((r) => child.on('close', r));
  clearTimeout(timer); clearInterval(watch); transcript.end(); errLog.end();

  if (cmdSpec.captureStdout && code === 0 && !timedOut && !fs.existsSync(stopFlag(id)) && captured.trim()) {
    const body = captured.trim();
    if (/^BLOCKED:/.test(body)) fs.writeFileSync(statusFile, body.split(/\r?\n/)[0] + '\n');
    else { fs.mkdirSync(path.dirname(job.out), { recursive: true }); fs.writeFileSync(job.out, body + '\n'); fs.writeFileSync(statusFile, 'DONE\n'); }
  }
  if (fs.existsSync(statusFile)) return fs.readFileSync(statusFile, 'utf8').trim().split(/\r?\n/)[0];
  if (timedOut) return `FAILED: timeout ${job.timeoutMin} min`;
  if (fs.existsSync(stopFlag(id))) return 'STOPPED';
  if (code !== 0) {
    let errHint = '';
    try { errHint = fs.readFileSync(path.join(outDir, `${tag}.err.txt`), 'utf8').trim().split(/\r?\n/).slice(-3).join(' | '); } catch {}
    if (errHint) log(id, `${key}: ${agent.provider} exit ${code} stderr: ${errHint.slice(0, 240)}`);
  }
  return code !== 0 ? `FAILED: ${agent.provider} exit ${code}` : 'FAILED: no status file written';
}

/** Adds the cost/tokens of the last claude attempt (stream-json "result" line) to the task state. Gemini reports none. */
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

function finishJob(id, key, status) {
  const t2 = loadTask(id);
  t2.jobs[key] = { ...t2.jobs[key], status: status.startsWith('DONE') ? 'DONE' : status, endedAt: now() };
  saveTask(t2);
  log(id, `end ${key} -> ${status}`);
  return { status: status.startsWith('DONE') ? 'DONE' : status };
}

/**
 * job = { id, site, key, template, kind, timeoutMin, browser, out?, vars, extras?, append? }
 * Result protocol: <TASK_DIR>/<key>.status = DONE | BLOCKED: .. | NEED_LOGIN: .. | NEED_HUMAN: ..
 * The AI chain is tried in order; only FAILED falls through to the next agent (BLOCKED/NEED_* are real answers).
 */
async function runJob(job) {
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
    const authCliPath = path.join(cfg.authBot?.root || 'S:\\pacx-auth-bot', cfg.authBot?.cli || 'dist/cli.js');
    const prompt = render(job.template, { AUTHBOT_CLI: authCliPath, ...job.vars, ID: id, KEY: key, STATUS_FILE: statusFile, TASK_DIR: taskDir(id), SITE: job.site, BOT: HERE }, job.extras, job.append);
    const chain = resolveChain(ai, job, (m) => log(id, m));
    let status = 'FAILED: no agent';
    let authRecovered = false;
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
      log(id, `${key}: ${agent.provider}:${agent.model} -> ${status}${agent !== chain.at(-1) ? ', trying next agent' : ''}`);
    }
    return finishJob(id, key, status);
  } finally { if (pw) release(pw); if (browser) release(browser); release(sess); }
}

/**
 * Non-AI job: one pacx-auth-bot CLI call (its own Playwright browser). Exit 0 = PASS, 1 = some FAIL (a finding, not a
 * job failure), 2 = BLOCKED (e.g. no VPN), else FAILED. The JSON goes to outFile when given.
 */
async function runCliJob(id, key, cliArgs, { outFile, timeoutMin = 30, playwright = false } = {}) {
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
    let json = {}; try { json = JSON.parse(out); } catch {}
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

const STAGING_PROBE_URLS = {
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

function clearPreflightCache(siteKey) {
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
  let doc = null;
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
async function preflight(id, site) {
  const targetSites = String(site || cfg.defaultSite).split(/[\s,]+/).filter(Boolean);
  for (const s of targetSites) {
    const cache = path.join(DIRS.state, 'cache', `preflight-${s}.json`);
    const c = readJson(cache, null);
    if (c && Date.now() - c.at < 15 * 60e3) {
      if (c.overall === 'BLOCKED') {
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
    let doc = null; try { doc = JSON.parse(r.stdout); } catch {}
    const res = { at: Date.now(), overall: doc?.overall || (r.status === 2 ? 'BLOCKED' : 'UNKNOWN'), reason: doc?.reason || doc?.results?.[0]?.reason || `exit ${r.status}`,
      loginFail: (doc?.results || []).some((x) => x.flow === 'login-storefront' && x.status === 'FAIL') };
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
const J = (id, site, key, template, kind, extra = {}) => ({
  id, site, key, template, kind, timeoutMin: T[kind] ?? 30, browser: Boolean(KIND_META[kind]?.browser), playwright: Boolean(KIND_META[kind]?.playwright), vars: {}, ...extra,
});
const allDone = (rs) => rs.every((r) => r.status === 'DONE');
const firstBad = (rs) => rs.find((r) => r.status !== 'DONE')?.status;
class Halt extends Error { constructor(state, why) { super(why); this.state = state; } }
const need = (r, state = 'FAILED') => {
  if (r.status === 'DONE') return;
  const s = r.status;
  throw new Halt(s.startsWith('NEED_LOGIN') ? 'NEED_LOGIN' : s.startsWith('NEED_HUMAN') ? 'NEED_HUMAN' : s.startsWith('BLOCKED') ? 'BLOCKED' : state, s);
};
const verdictOf = (file) => { try { return /^\s*VERDICT:\s*PASS\b/i.test(fs.readFileSync(file, 'utf8')) ? 'PASS' : 'FAIL'; } catch { return 'MISSING'; } };
const planOf = (id) => readJson(path.join(taskDir(id), 'plan.json'), null);
const isDone = (id, key) => { try { return fs.readFileSync(path.join(taskDir(id), `${key}.status`), 'utf8').trim() === 'DONE'; } catch { return false; } };

/** Independent case review with one fix round by the writer (pipeline-rules section 10); a second FAIL halts. */
async function reviewCases(id, site) {
  const out = path.join(reportDir(id), 'review-cases.md');
  need(await runJob(J(id, site, 'review-cases', 'review-cases', 'reviewCases', { out })));
  if (verdictOf(out) === 'PASS' || hasGate(id, 'review.accepted')) return;
  fs.copyFileSync(out, path.join(reportDir(id), 'review-cases-1.md'));
  log(id, 'review-cases FAIL -> one fix round');
  need(await runJob(J(id, site, 'cases-merge-fix', 'cases-merge', 'casesMerge', {
    vars: { PART_KEYS: cfg.casePartitions.map((p) => p.key).join(', ') },
    append: `## Fix round (takes precedence)\nThe independent review failed. Apply every item of \`## Fix list\` in \`outputs/reports/${id}/review-cases-1.md\` to \`project/test-cases/${id}.csv\` and \`outputs/reports/${id}/plan.md\` (and update \`{{TASK_DIR}}/lanes.json\` if case numbers changed). Change nothing the list does not name. Read the CSV back after writing.`,
  })));
  need(await runJob(J(id, site, 'review-cases-2', 'review-cases', 'reviewCases', { out })));
  if (verdictOf(out) !== 'PASS') throw new Halt('REVIEW_FAILED', `Case review failed twice: outputs/reports/${id}/review-cases.md. Fix or accept: node bot.mjs approve ${id} review`);
}

/** Results review (+ auth/payment smoke when the task touches it), in parallel. */
async function reviewResults(id, site, prefix) {
  const out = path.join(reportDir(id), 'review-results.md');
  const jobs = [runJob(J(id, site, `${prefix}review-results`, 'review-results', 'reviewResults', { out }))];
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
  const jobs = fails.map((f) => runJob(J(id, site, `${prefix}bug-${f.no}`, 'bug', 'bug', {
    out: path.join(PACX, 'outputs', 'bugs', id, `BUG_${today}_case${f.no}.md`),
    vars: { CASE_NO: String(f.no), TODAY: today },
  })));
  jobs.push(runJob(J(id, site, `${prefix}audit`, 'audit', 'audit', { out: path.join(reportDir(id), 'report.md') })));
  // Hugo 2026-11-15: failed cases also go to their own tab at the end of the TEST CASE Sheet (same template as #ID).
  // Not a blocker: a Sheet that cannot be reached must not hold the bug drafts and the audit.
  const allFails = readJson(path.join(td, 'fails.json'), { fails: [] }).fails;
  const sheetFail = allFails.length ? runJob(J(id, site, `${prefix}sheet-fail`, 'sheet-fail', 'sheet', { vars: failTabVars(id, prefix, allFails) })) : null;
  const rs = await Promise.all(jobs);
  if (sheetFail) { const r = await sheetFail; if (r.status !== 'DONE') log(id, `failure tab not written (${r.status}); the bug drafts and the audit go on`); }
  if (!allDone(rs)) throw new Halt('FAILED', firstBad(rs));
  need(await withPacxLock(id, 'state-merge', () => runJob(J(id, site, `${prefix}state`, 'state-merge', 'stateMerge'))));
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
  const sf = L.enabled && Array.isArray(lanes?.storefront) ? lanes.storefront : [];
  // API lane (Hugo 2026-11-14): cases checked by request/response alone run through `cli api` with the test account's session token
  const api = cfg.apiLane?.enabled !== false && Array.isArray(lanes?.api) ? lanes.api : [];
  const split = sf.length > 0 || api.length > 0;
  const finished = split ? isDone(id, 'execute-publish') : isDone(id, 'execute');
  if (!finished) await preflight(id, site);
  if (!split) { need(await runJob(J(id, site, 'execute', 'execute', 'execute', { extras: ['_auth'] }))); return; }

  const admin = Array.isArray(lanes.admin) ? lanes.admin : [];
  const targetSites = String(site || cfg.defaultSite).split(/[\s,]+/).filter(Boolean);
  const primarySite = targetSites[0] || 'SG';
  const profile = path.resolve(RUN, L.profileRoot || 'state/pw-profiles', primarySite);
  const vars = { SF_CASES: sf.join(', ') || '-', API_CASES: api.join(', ') || '-', PW_PROFILE: profile, AUTHBOT_CLI: path.join(cfg.authBot.root, cfg.authBot.cli), SITES: targetSites.join(', ') };
  log(id, `lanes: Storefront [${sf.join(',') || '-'}] in Playwright, API [${api.join(',') || '-'}] via cli api, Admin [${admin.join(',') || '-'}] in Chrome, in parallel (sites: ${targetSites.join(', ')})`);
  const sfLane = sf.length
    ? (async () => {
        for (const s of targetSites) {
          const p = path.resolve(RUN, L.profileRoot || 'state/pw-profiles', s);
          await runCliJob(id, `signin-${s}`, ['signin', '--site', s, '--profile', p, '--json'], { timeoutMin: T.signin || 5, playwright: true });
        }
        return runJob(J(id, site, 'execute-sf', 'execute-sf', 'executeSf', { vars }));
      })()
    : Promise.resolve({ status: 'DONE' });
  const apiLane = api.length ? runJob(J(id, site, 'execute-api', 'execute-api', 'executeApi', { vars })) : Promise.resolve({ status: 'DONE' });
  const elsewhere = [...sf, ...api];
  const chromeLane = admin.length
    ? runJob(J(id, site, 'execute', 'execute', 'execute', {
        extras: ['_auth'],
        append: `## Lane split (takes precedence)\nRun ONLY the Admin-lane cases ${admin.join(', ')}. Cases ${elsewhere.join(', ')} run in the Playwright / API lanes at the same time: do not run them and do not touch their Sheet rows (the publish job does).`,
      }))
    : Promise.resolve({ status: 'DONE' });
  const [sfRes, apiRes, chromeRes] = await Promise.all([sfLane, apiLane, chromeLane]);
  need(chromeRes); need(sfRes); need(apiRes);
  need(await runJob(J(id, site, 'execute-publish', 'execute-publish', 'execute', {
    vars,
    append: api.length ? `## API lane (takes precedence where it applies)\nAlso publish API cases ${api.join(', ')} from \`outputs/reports/{{ID}}/execution-api.md\` and \`{{TASK_DIR}}\\fails-api.json\`: upload each \`outputs/evidence/{{ID}}/<No> (<n>) api.json\` to Drive \`#{{ID}}\` as the Proof, Browser/Device \`API (pacx-auth-bot cli api)\`, Note starts \`API lane\`. Merge fails-api into fails.json. When there is no Storefront case, skip every Storefront step.` : undefined,
  })));
}

/* ---------- main pipeline (playbook 11) ---------- */
async function pipeline(id, site, fromStage) {
  const order = ['plan', 'analyze', 'cases', 'review-cases', 'sheet', 'gate2', 'execute', 'review-results', 'bugs-audit', 'gate5'];
  const start = fromStage ? order.indexOf(fromStage) : 0;
  if (start < 0) throw new Halt('FAILED', `unknown stage ${fromStage}; use one of ${order.join(', ')}`);
  const run = (n) => order.indexOf(n) >= start;
  const td = taskDir(id);

  if (run('plan')) need(await runJob(J(id, site, 'plan', 'plan', 'plan')));
  const plan = planOf(id);
  if (!plan?.modules?.length) throw new Halt('FAILED', `plan.json missing or empty in ${td}`);
  const modules = plan.modules.filter((m) => /^[a-z0-9-]+$/.test(m.key)).slice(0, cfg.maxWorkersPerTask);

  if (run('analyze')) {
    const rs = await Promise.all(modules.map((m) => runJob(J(id, site, `analyze-${m.key}`, 'analyze-worker', 'analyzeWorker',
      { out: path.join(reportDir(id), 'parts', `analyze-${m.key}.md`), vars: { MODULE_KEY: m.key, MODULE_JSON: JSON.stringify(m) } }))));
    if (!allDone(rs)) throw new Halt(rs.some((r) => r.status.startsWith('BLOCKED')) ? 'BLOCKED' : 'FAILED', firstBad(rs));
    need(await runJob(J(id, site, 'analyze-merge', 'analyze-merge', 'analyzeMerge', { vars: { MODULE_KEYS: modules.map((m) => m.key).join(', ') } })));
  }

  if (run('cases')) {
    const rs = await Promise.all(cfg.casePartitions.map((p) => runJob(J(id, site, `cases-${p.key}`, 'cases-worker', 'casesWorker',
      { out: path.join(PACX, 'project', 'test-cases', '_parts', `${id}-${p.key}.csv`), vars: { PART_KEY: p.key, PART_TITLE: p.title } }))));
    if (!allDone(rs)) throw new Halt('FAILED', firstBad(rs));
    need(await runJob(J(id, site, 'cases-merge', 'cases-merge', 'casesMerge', { vars: { PART_KEYS: cfg.casePartitions.map((p) => p.key).join(', ') } })));
  }

  if (run('review-cases')) await reviewCases(id, site);
  if (run('sheet')) need(await runJob(J(id, site, 'sheet', 'sheet', 'sheet')));

  if (run('gate2') && !hasGate(id, 'gate2.approved') && !(await autoApproveGate(id, site, 'gate2')))
    throw new Halt('WAITING_GATE2', `Review tab #${id} (independent review: outputs/reports/${id}/review-cases.md), then: node bot.mjs approve ${id} gate2`);

  if (run('execute')) await executeStage(id, site);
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
async function answersPipeline(id, site) {
  const qs = pendingAnswers(reportDir(id));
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

/* ---------- retest round (playbook 06) ---------- */
async function retestPipeline(id, site, cases) {
  const t = loadTask(id);
  let round = t.activeRetestRound;
  if (!round) { round = (t.retestRound || 1) + 1; t.activeRetestRound = round; t.retestRound = round; saveTask(t); }
  const p = `r${round}-`;
  const td = taskDir(id);
  const vars = { ROUND: String(round), RETEST_CASES: cases?.length ? cases.join(', ') : 'see the Sheet (Status "Ready for Retest")' };
  log(id, `retest round ${round} (cases: ${vars.RETEST_CASES})`);

  need(await runJob(J(id, site, `${p}retest-plan`, 'retest-plan', 'retestPlan', { vars })));
  const rp = readJson(path.join(td, `retest-r${round}.json`), null);
  if (!rp) throw new Halt('FAILED', `retest-r${round}.json missing in ${td}`);
  if (!isDone(id, `${p}retest-execute`)) await preflight(id, site);
  need(await runJob(J(id, site, `${p}retest-execute`, 'retest-execute', 'execute', { vars, extras: ['_auth'] })));
  await reviewResults(id, site, p);
  await bugsAuditState(id, site, p);

  if ((rp.gapCases || 0) > 0) {
    need(await runJob(J(id, site, `${p}sheet-gap`, 'sheet-gap', 'sheet', { vars })));
    const t2 = loadTask(id); t2.gapRound = round; delete t2.activeRetestRound; saveTask(t2);
    if (await autoApproveGate(id, site, 'gap')) return gapPipeline(id, site);
    throw new Halt('WAITING_GATE2_GAP', `${rp.gapCases} new gap case(s) from retest round ${round} added to tab #${id}; review, then: node bot.mjs approve ${id} gap`);
  }
  const t3 = loadTask(id); delete t3.activeRetestRound; saveTask(t3);
  throw endState(id);
}

/** Gap cases approved by Hugo: run only them, then the usual review / bugs / audit / state. */
async function gapPipeline(id, site) {
  const round = loadTask(id).gapRound;
  const p = `g${round}-`;
  const vars = { ROUND: String(round), RETEST_CASES: `gap cases of round ${round}` };
  if (!isDone(id, `${p}gap-execute`)) await preflight(id, site);
  need(await runJob(J(id, site, `${p}gap-execute`, 'retest-execute', 'execute', {
    vars, extras: ['_auth'],
    append: `## Gap cases only (takes precedence)\nRun ONLY the rows of tab #${id} whose Note says "Retest round ${round} gap case" (Hugo approved them at Gate 2). Evidence names \`<No> (<n>).png\`. Then write \`outputs/reports/${id}/gap-r${round}.md\` instead of the retest file, and overwrite fails.json with all cases that are Fail now.`,
  })));
  await reviewResults(id, site, p);
  await bugsAuditState(id, site, p);
  const t = loadTask(id); delete t.gapRound; saveTask(t);
  throw endState(id);
}

const runTask = (id, site, from, opts = {}) => withTask(id, site, async (t) => {
  if (opts.answers) await answersPipeline(id, site);
  else if (opts.retest || t.activeRetestRound) await retestPipeline(id, site, opts.cases);
  else if (t.gapRound && t.stage === 'WAITING_GATE2_GAP') {
    if (!hasGate(id, `gap-r${t.gapRound}.approved`) && !(await autoApproveGate(id, site, 'gap'))) throw new Halt('WAITING_GATE2_GAP', `Review the gap cases of round ${t.gapRound} in tab #${id}, then: node bot.mjs approve ${id} gap`);
    await gapPipeline(id, site);
  } else await pipeline(id, site, from);
});

/** Playbook 07, only when Hugo assigns a scope (`bot doc <ID> <section>`) and the feature's cases are all Pass. Task stage is kept. */
const docTask = (id, site, scope) => withTask(id, site, async (t) => {
  const prev = t.stage;
  const fails = readJson(path.join(taskDir(id), 'fails.json'), null);
  if (!fs.existsSync(path.join(reportDir(id), 'report.md')) || !['WAITING_GATE5', 'CLOSED'].includes(prev))
    throw new Halt(prev, `doc refused: #${id} is ${prev}; only a fully tested task (WAITING_GATE5, report.md written) is documented`);
  if (!fails || fails.fails.length) throw new Halt(prev, `doc refused: #${id} has ${fails ? fails.fails.length + ' Fail case(s)' : 'no fails.json'}; untested or failing features are never documented`);
  need(await runJob(J(id, site, `doc-${stamp()}`, 'doc', 'doc', { vars: { DOC_SCOPE: scope } })));
  throw new Halt(prev, `Doc updated for "${scope}": outputs/reports/${id}/doc-report.md - please review the Doc and reply`);
});

/** Close-out (rules/11): Hugo confirmed (`bot close <ID>`). Check + manifest by an agent, move by tools/close-task.cmd, then CLOSED in task-index. */
const closeTask = (id, site, includeLocal) => withTask(id, site, async () => {
  const rep = path.join(reportDir(id), 'report.md');
  if (!fs.existsSync(rep) || !/Release Gate/i.test(fs.readFileSync(rep, 'utf8'))) throw new Halt('BLOCKED', `close-out needs playbook 08 first: ${rep} with Audit and Release Gate`);
  need(await runJob(J(id, site, `close-${stamp()}`, 'close', 'close', { vars: { LOCAL_EVIDENCE_RULE: includeLocal ? '(Hugo asked to include it: add it to the manifest too)' : 'unless Hugo asks (he did not)' } })));
  if (!fs.existsSync(path.join(reportDir(id), 'cleanup-manifest.txt'))) throw new Halt('FAILED', 'cleanup-manifest.txt missing after the close job');
  const preview = spawnSync('cmd', ['/c', 'tools\\close-task.cmd', id, '-WhatIf'], { cwd: PACX, encoding: 'utf8', windowsHide: true, input: '\r\n' });
  log(id, `close-task preview: ${(preview.stdout || '').trim().split(/\r?\n/).slice(-2).join(' | ')}`);
  const mv = spawnSync('cmd', ['/c', 'tools\\close-task.cmd', id], { cwd: PACX, encoding: 'utf8', windowsHide: true, input: '\r\n' });
  log(id, `close-task: ${(mv.stdout || '').trim().split(/\r?\n/).slice(-3).join(' | ')}`);
  if (mv.status !== 0 || !fs.existsSync(path.join(PACX, '_to_delete', id, 'cleanup-log.txt'))) throw new Halt('FAILED', `close-task.cmd failed (exit ${mv.status}): ${(mv.stderr || mv.stdout || '').trim().slice(0, 300)}`);
  need(await withPacxLock(id, 'close-out', () => runJob(J(id, site, `close-state-${stamp()}`, 'state-merge', 'stateMerge', {
    statusDir: path.join(DIRS.state, 'close', id),
    append: `## Close-out (takes precedence)\nHugo confirmed #${id} closed; its files were moved to _to_delete/${id}/ (log: _to_delete/${id}/cleanup-log.txt). Do NOT read outputs/reports/${id}/ (moved). Only: set the #${id} row of project/knowledge/task-index.md to state CLOSED with today's date (keep the summary written at playbook 08), append one activity-log line, refresh briefing and handoff, run node tools/check-workspace.js.`,
  }))));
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

async function withTask(id, site, fn, opts = {}) {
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
  } catch (e) {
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
const listTasks = () => fs.readdirSync(DIRS.state).filter((f) => /^[^_].*\.json$/.test(f)).map((f) => readJson(path.join(DIRS.state, f), null)).filter(Boolean);

/** The sites a task was started with ("SG, MY" -> "SG,MY"); fallback for a task the bot has not run yet. */
function taskSites(id, fallback) {
  try { const s = String(loadTask(id)?.site || '').split(/[s,]+/).filter((x) => /^(SG|MY|TH|PH)$/i.test(x)); return s.length ? s.join(',') : fallback; } catch { return fallback; }
}

async function autoOnce(site) {
  const L = readPacxLock();
  if (L.held && !L.stale && !L.byBot) { log('auto', `PACX LOCK held by another session (${L.line}); skipped this round`); return []; }
  const known = listTasks().filter((t) => !FINISHED.has(t.stage)).map((t) => `#${t.id}:${t.stage}`).join(', ') || '(none)';
  const key = `scan-${stamp()}`;
  const scanFile = path.join(taskDir('_scan'), `${key}.json`);
  const r = await runJob(J('_scan', site, key, 'scan', 'scan', { vars: { KNOWN_TASKS: known, SCAN_FILE: scanFile } }));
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
  const extraResume = [];
  if (vpnBlocked.length && (await probeStagingReachable(site.split(/[\s,]+/)[0] || 'SG'))) {
    clearPreflightCache();
    extraResume.push(...vpnBlocked);
    log('auto', `VPN/staging reachable again -> auto-resuming BLOCKED tasks: ${vpnBlocked.map((x) => '#' + x).join(', ')}`);
  }
  return Promise.all([
    ...[...resume, ...extraResume].map((id) => runTask(id, taskSites(id, site))),
    ...retest.map((x) => runTask(String(x.id), taskSites(String(x.id), site), null, { retest: true, cases: x.cases })),
  ]);
}

function inWatchWindow() {
  const W = cfg.watch || {}; const { day, hour } = saigonParts();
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
    const js = Object.values(t.jobs || {});
    const c = (s) => js.filter((j) => j.status === s).length;
    const msg = String(t.message || '').split(/\r?\n/)[0];
    total += t.cost?.usd || 0;
    console.log(String(t.id).padEnd(8) + String(t.site || '').padEnd(6) + String(t.profile || '').padEnd(12) + String(t.retestRound || 1).padEnd(7) + String(t.stage).padEnd(19) + `${c('DONE')}/${c('RUNNING')}/${js.length - c('DONE') - c('RUNNING')}`.padEnd(21) + (t.cost ? t.cost.usd.toFixed(2) : '-').padEnd(10) + msg);
  }
  if (rows.length) console.log(`Total cost (claude jobs): ${total.toFixed(2)} USD - per task and job kind: state/<ID>.json "cost"`);
}
function showAi() {
  console.log(`profile: ${ai.profileName}   (providers: ${Object.entries(ai.providers).map(([k, p]) => `${k}=${binExists(p.bin) ? 'found' : 'NOT installed'}`).join(', ')})`);
  for (const r of describe(ai, KIND_META)) console.log(r.kind.padEnd(14) + r.chain);
}

/** Records one of Hugo's approvals (same file the CLI writes). Returns the gate file name; throws on a bad request. */
function approveGate(id, what) {
  const t = loadTask(id);
  const map = { gate2: 'gate2.approved', review: 'review.accepted', gate5: 'gate5.approved', gap: t.gapRound ? `gap-r${t.gapRound}.approved` : null };
  if (!map[what]) throw new Error(what === 'gap' ? `no gap cases waiting for #${id}` : `unknown approval '${what}' (gate2|gap|review|gate5)`);
  fs.writeFileSync(gate(id, map[what]), `${now()}
`);
  log(id, `approve ${what} recorded`);
  return map[what];
}

/** Starts `bot <args>` as its own background process (= one more parallel session); output goes to logs/session-<name>.log. */
function spawnSession(name, args) {
  const out = fs.openSync(path.join(DIRS.logs, `session-${name}.log`), 'a');
  const child = spawn(process.execPath, [path.join(HERE, 'bot.mjs'), ...args], { cwd: HERE, env: process.env, detached: true, stdio: ['ignore', out, out], windowsHide: true });
  child.unref(); fs.closeSync(out);
  return child.pid;
}

const dismissedFile = () => path.join(DIRS.state, '_dismissed.json');
function getDismissedIds() {
  const d = readJson(dismissedFile(), { ids: [] });
  return new Set(Array.isArray(d?.ids) ? d.ids.map(String) : []);
}
function undismissTask(id) {
  const cleanId = String(id).replace(/^#/, '');
  const set = getDismissedIds();
  if (set.delete(cleanId)) writeJson(dismissedFile(), { ids: [...set], updatedAt: now() });
}

/** Immediately stops any running jobs/session for `<id>` and marks `state/<id>.json` as CLOSED (mid-way abort). */
function abortTaskNow(id, reason) {
  const cleanId = String(id).replace(/^#/, '');
  fs.writeFileSync(stopFlag(cleanId), now());
  const t = loadTask(cleanId);
  for (const j of Object.values(t.jobs || {})) {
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

/** Stops any running processes for `<id>` and deletes all local bot files (`state/<id>.json`, `logs/<id>`, `gates/<id>.*`, `.generated/<id>.*`) from disk.
 * If `purgePacx` is true, also removes `_to_delete/<id>` and `outputs/reports/<id>` in the PACX repository. */
function deleteTaskFilesNow(id, purgePacx = false) {
  const cleanId = String(id).replace(/^#/, '');
  if (!/^[A-Za-z0-9_-]{1,16}$/.test(cleanId)) throw new Error('ID task không hợp lệ');
  // 1. Kill any running processes for this task first
  if (fs.existsSync(stateFile(cleanId))) {
    const t = loadTask(cleanId);
    for (const j of Object.values(t.jobs || {})) {
      if (j.pid) { try { killTree(j.pid); } catch {} }
      if (j.botPid && j.botPid !== process.pid) { try { killTree(j.botPid); } catch {} }
    }
  }
  const sessLock = path.join(DIRS.state, `task-${cleanId}.lock`);
  const lockInfo = readJson(sessLock, null);
  if (lockInfo?.pid && lockInfo.pid !== process.pid) { try { killTree(lockInfo.pid); } catch {} }

  // 2. Remove state/<id>.json, locks, logs/<id>, gates/<id>.*, .generated/<id>.*
  const removed = [];
  const rmFile = (p, label) => {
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

  // Optional: Purge PACX staged folder if requested
  if (purgePacx && PACX && fs.existsSync(PACX)) {
    rmFile(path.join(PACX, '_to_delete', cleanId), `PACX/_to_delete/${cleanId}`);
    rmFile(path.join(PACX, 'outputs', 'reports', cleanId), `PACX/outputs/reports/${cleanId}`);
    rmFile(path.join(PACX, 'outputs', 'evidence', cleanId), `PACX/outputs/evidence/${cleanId}`);
    rmFile(path.join(PACX, 'outputs', 'bugs', cleanId), `PACX/outputs/bugs/${cleanId}`);
  }

  // 3. Record in state/_dismissed.json so open rows in PACX task-index.md do not re-surface until run again
  const set = getDismissedIds();
  set.add(cleanId);
  writeJson(dismissedFile(), { ids: [...set], updatedAt: now() });

  log(cleanId, `deleted local task files from machine: ${removed.join(', ') || '(dismissed from index)'}`);
  return removed;
}

/** Dashboard buttons (POST /api/action). Each action does exactly what the matching bot command does. */
function dashboardAction(o = {}) {
  const idOk = (x) => /^[A-Za-z0-9_-]{1,16}$/.test(String(x ?? ''));
  const siteOk = (x) => ['SG', 'MY', 'TH', 'PH'].includes(x);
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
      const closedTasks = [];
      for (const id of ids) {
        const row = checkTaskIndexState(id);
        if (row?.isClosed) closedTasks.push(`#${id} (${row.rawState})`);
      }
      if (closedTasks.length) {
        throw new Error(`D-WS-167 Preflight: Task ${closedTasks.join(', ')} đã ở trạng thái CLOSED trong task-index.md. Dừng lại để tránh ghi đè file. Hãy xác nhận re-open nếu muốn chạy lại.`);
      }
    }

    const siteArg = sites.join(',');
    const siteLabel = sites.join(', ');
    for (const id of ids) {
      undismissTask(id);
      const pid = spawnSession(id, ['run', id, '--site', siteArg]);
      log(id, `dashboard: run --site ${siteLabel} (session pid ${pid})`);
    }
    return { message: `Đã mở ${ids.length} phiên: ${ids.map((x) => '#' + x).join(', ')} trên site [${siteLabel}]. Các phiên dùng chung slot.` };
  }
  if (o.action === 'qa-suite') {
    // Smoke / regression of the 4 sites through pacx-auth-bot (same as `npm run qa:smoke` / `qa:regression` there)
    const suite = String(o.suite || '');
    if (!['smoke', 'regression'].includes(suite)) throw new Error('suite phải là smoke hoặc regression');
    const sites = [...new Set((Array.isArray(o.sites) && o.sites.length ? o.sites : ['all']).map((s) => String(s).toUpperCase()))];
    if (!(sites.length === 1 && sites[0] === 'ALL') && !sites.every(siteOk)) throw new Error('Các site phải thuộc SG, MY, TH, PH');
    const cli = path.join(cfg.authBot?.root || 'S:\pacx-auth-bot', cfg.authBot?.cli || 'dist/cli.js');
    if (!fs.existsSync(cli)) throw new Error('auth-bot CLI chưa build: ' + cli);
    const child = spawn(process.execPath, [cli, suite, '--site', sites.join(',').toLowerCase() === 'all' ? 'all' : sites.join(','), '--parallel'], { cwd: path.dirname(path.dirname(cli)), detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    log('-', `dashboard: ${suite} sites=${sites.join(',')} (pid ${child.pid})`);
    return { message: `Đã chạy ${suite} trên [${sites.join(', ')}] (pid ${child.pid}). Regression ghi ma trận vào tab Bot đồng hành; smoke chỉ in ra log của auth-bot, không ghi đè ma trận.` };
  }
  if (o.action === 'answer') {
    if (!idOk(o.id) || !Q_FILE_OK.test(String(o.file || '')) || !Number.isInteger(o.line)) throw new Error('câu hỏi không hợp lệ');
    const q = answerQuestion(reportDir(String(o.id)), String(o.file), o.line, o.text);
    log(String(o.id), `dashboard: answer saved (${o.file}:${o.line})`);
    return { message: `Đã lưu câu trả lời cho #${o.id}: ${q.q.slice(0, 80)}` };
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
    fs.writeFileSync(stopFlag(String(o.id)), now());
    log(String(o.id), 'dashboard: STOP flag set');
    return { message: `Đã đặt cờ dừng cho #${o.id}: các sub agent đang chạy sẽ bị tắt trong vài giây.` };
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
    let totalRemoved = 0;
    for (const id of ids) {
      const removed = deleteTaskFilesNow(id, purgePacx);
      totalRemoved += removed.length;
    }
    return { message: `Đã xóa hoàn toàn dữ liệu của ${ids.length} task (${ids.map((x) => '#' + x).join(', ')}) khỏi máy.` };
  }
  if (o.action === 'delete-closed' || o.action === 'delete-all-closed') {
    const tasks = listTasks();
    const closedIds = tasks.filter((t) => ['CLOSED', 'DONE'].includes(String(t.stage || '').toUpperCase())).map((t) => String(t.id));
    if (!closedIds.length) return { message: 'Không có task nào đang ở trạng thái CLOSED / DONE để xóa.' };
    const purgePacx = Boolean(o.purgePacx);
    for (const id of closedIds) {
      deleteTaskFilesNow(id, purgePacx);
    }
    return { message: `Đã xóa sạch toàn bộ ${closedIds.length} task đã CLOSED (${closedIds.map((x) => '#' + x).join(', ')}) khỏi máy.` };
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
        try { ai = loadAi(HERE, argv); } catch {}
        log('ai', `dashboard: reset AI override (${k})`);
        return { message: `Đã khôi phục cấu hình AI mặc định theo Profile (${ai.profileName}).` };
      }
      local.assign ??= {};
      const parsedSpec = spec.includes(',') ? spec.split(',').map((s) => s.trim()).filter(Boolean) : spec;
      for (const targetKind of k === 'all' ? kinds : [k]) {
        local.assign[targetKind] = parsedSpec;
      }
      writeJson(localFile, local);
      try { ai = loadAi(HERE, argv); } catch {}
      log('ai', `dashboard: set AI ${k} = ${spec}`);
      return { message: `Đã chỉnh model AI cho "${k}" thành "${spec}".` };
    }
    throw new Error('Thiếu tham số profile hoặc kind cho set-ai');
  }
  const dashBgTasks = dashboardAction._bgTasks || (dashboardAction._bgTasks = new Map());
  const isBgBusy = (key, cooldownMs = 15000) => {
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
    const entry = { at: Date.now(), pid: null };
    dashBgTasks.set(o.action, entry);
    fetch(`http://127.0.0.1:3000/api/smoke?mode=${mode}`, { method: 'POST', headers: { 'x-pacx-dash': '1' }, signal: AbortSignal.timeout(2500) })
      .catch(() => {
        const authCli = path.join(cfg.authBot?.root || 'S:\\pacx-auth-bot', cfg.authBot?.cli || 'dist/cli.js');
        if (fs.existsSync(authCli)) {
          const cliArgs = mode === 'full' ? [authCli, 'matrix', '--site', 'all', '--parallel'] : [authCli, 'smoke', '--site', 'all', '--flows', 'login,cart', '--parallel'];
          const child = spawn(process.execPath, cliArgs, { cwd: path.dirname(path.dirname(authCli)), detached: true, stdio: 'ignore', windowsHide: true });
          entry.pid = child.pid;
          child.unref();
        }
      });
    log('smoke', `dashboard: triggered ${mode}`);
    return { message: mode === 'full' ? 'Đã kích hoạt Full Smoke Matrix 4 Sites (Login+Đăng ký+Pay + Regression)...' : 'Đã kích hoạt Smoke Nhanh + Regression Specs cho 4 Sites...' };
  }
  if (o.action === 'accounts-check' || o.action === 'gateway-intel') {
    const busyMsg = isBgBusy(o.action, 15000);
    if (busyMsg) return { message: busyMsg };
    const authRoot = cfg.authBot?.root || 'S:\\pacx-auth-bot';
    const authCli = path.join(authRoot, cfg.authBot?.cli || 'dist/cli.js');
    if (!fs.existsSync(authCli)) throw new Error('Chưa build CLI của pacx-auth-bot');
    const child = spawn(process.execPath, [authCli, o.action], { cwd: authRoot, detached: true, stdio: 'ignore', windowsHide: true });
    dashBgTasks.set(o.action, { at: Date.now(), pid: child.pid });
    child.unref();
    log('auth-bot', `dashboard: triggered ${o.action} (pid ${child.pid})`);
    return { message: o.action === 'accounts-check' ? 'Đang kiểm tra toàn bộ tài khoản Vault 4 site...' : 'Đang đối chiếu thẻ test chính thức Stripe & Xendit...' };
  }
  if (o.action === 'storage-cleanup') {
    return (async () => {
      const authRoot = cfg.authBot?.root || 'S:\\pacx-auth-bot';
      const authCli = path.join(authRoot, cfg.authBot?.cli || 'dist/cli.js');
      const authUrl = (cfg.authBot?.url || 'http://127.0.0.1:3888').replace(/\/+$/, '');
      let res = null;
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
        message: `Đã dọn ${res?.deletedFiles || 0} file ảnh/báo cáo + ${res?.deletedTempEntries || 0} temp (${totalFreedMb} MB${trimmedLogs ? `, cắt ${trimmedLogs} file log` : ''}). Còn ${res?.after?.reportsMb ?? '?'} MB trong reports/ · Prune vault=${res?.prunedVaultAccounts || 0}, MK=${res?.prunedCredentials || 0}.`,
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
  throw new Error('action phải là run, approve, stop, abort, delete, set-ai, smoke-quick, smoke-full, accounts-check, gateway-intel, storage-cleanup, retry-blocked, qa-suite, answer hoặc apply-answers');
}
const dashCtx = () => {
  try { ai = loadAi(HERE, argv); } catch {}
  return { HERE, RUN, cfg, listTasks, readPacxLock, pidAlive, profileName: ai.profileName, act: dashboardAction };
};

const rawSite = flag('site') || cfg.defaultSite;
const parsedSites = String(rawSite).split(/[\s,]+/).filter(Boolean).map((s) => s.toUpperCase());
const validSites = parsedSites.filter((s) => ['SG', 'MY', 'TH', 'PH'].includes(s));
const site = validSites.length ? validSites.join(', ') : cfg.defaultSite;
function backupOpts() { return { ...DEFAULT_BACKUP, ...(cfg.backup || {}) }; }
function backupPaths() {
  return { qaRoot: HERE, runDir: RUN, authRoot: cfg.authBot?.root || 'S:\\pacx-auth-bot', trelloRoot: process.env.PACX_BOT_TRELLOBOT || 'S:\\trello-claude-bot' };
}
function printBackup(r) {
  console.log(`backup ${r.at}: ${r.copied} file -> ${r.dir} | commit ${r.commit || '(không đổi)'} | push ${r.push}`);
  for (const x of r.skipped) console.log(`  bỏ qua ${x.file}: ${x.why}`);
}
/** Once a day after cfg.backup.hour (local), from the watch loop. Never in isolated self-tests (PACX_BOT_HOME). */
function nightlyBackup() {
  const o = backupOpts();
  if (o.enabled === false || process.env.PACX_BOT_HOME) return;
  const day = backupDue(RUN, o);
  if (!day) return;
  // its own process: git (and a slow push) must never freeze the dashboard that runs in this watch process
  recordBackup(RUN, day, { started: new Date().toISOString() }); // once a day even if the child fails
  const child = spawn(process.execPath, [path.join(HERE, 'bot.mjs'), 'backup'], { cwd: HERE, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  child.on('close', (code) => log('backup', (code === 0 ? '' : 'lỗi (exit ' + code + ') ') + (out.trim().split(/\r?\n/)[0] || '')));
}

if (cmd === 'run') {
  if (!positional.length) { console.error('usage: run <ID> [<ID> ...] [--site SG] [--from stage] [--profile p] [--ai kind=spec]'); process.exit(2); }
  summary(await Promise.all(positional.map((id) => runTask(id, site, flag('from')))));
} else if (cmd === 'retest') {
  const [id, list] = positional;
  if (!id) { console.error('usage: retest <ID> [caseNo,caseNo]'); process.exit(2); }
  summary([await runTask(id, site, null, { retest: true, cases: list ? list.split(',').map(Number) : [] })]);
} else if (cmd === 'answers') {
  const [id] = positional;
  if (!id) { console.error('usage: answers <ID>   (apply the answers of Hugo to the open questions, then retest the affected cases)'); process.exit(2); }
  const n = pendingAnswers(reportDir(id)).length;
  if (!n) { console.log(`#${id}: no new answers to apply (answer the questions on the dashboard first)`); process.exit(0); }
  summary([await runTask(id, flag('site') ? site : taskSites(id, site), null, { answers: true })]);
} else if (cmd === 'auto') {
  summary(await autoOnce(site));
} else if (cmd === 'retry-blocked') {
  clearPreflightCache();
  const dismissed = getDismissedIds();
  const blocked = listTasks().filter((t) => !dismissed.has(String(t.id)) && String(t.stage || '').toUpperCase() === 'BLOCKED');
  if (!blocked.length) { console.log('No BLOCKED tasks to resume.'); process.exit(0); }
  summary(await Promise.all(blocked.map((t) => runTask(String(t.id), t.site || site))));
} else if (cmd === 'watch') {
  const wl = path.join(DIRS.state, 'watch.lock');
  if (!tryTake(wl, 24 * 3600e3)) { console.error('another `bot watch` is already running'); process.exit(1); }
  process.on('exit', () => { try { fs.unlinkSync(wl); } catch {} });
  process.on('SIGINT', () => process.exit(0));
  const every = (cfg.watch?.intervalMinutes || 30) * 60e3;
  // the live dashboard runs inside the watch process (skipped quietly if another one already serves the port)
  const dport = cfg.dashboard?.port || 3900;
  startDashboard(dashCtx(), dport, cfg.dashboard?.refreshSeconds || 3)
    .on('listening', () => log('watch', `dashboard: http://127.0.0.1:${dport}/`))
    .on('error', () => log('watch', `dashboard port ${dport} busy, not started here`));
  log('watch', `started: every ${every / 60e3} min, days ${cfg.watch?.days}, ${cfg.watch?.startHour}:00-${cfg.watch?.endHour}:00 (UTC+${cfg.watch?.utcOffsetHours})`);
  for (;;) {
    if (inWatchWindow()) { try { const res = await autoOnce(site); if (res.length) summary(res); } catch (e) { log('watch', `error ${e.message}`); } }
    else log('watch', 'outside working hours, sleeping');
    nightlyBackup();
    fs.writeFileSync(wl, JSON.stringify({ pid: process.pid, at: Date.now() }));
    await sleep(every);
  }
} else if (cmd === 'doc') {
  const [id, ...scope] = positional;
  if (!id || !scope.length) { console.error('usage: doc <ID> <section / scope Hugo assigns>   e.g. bot doc 350 "4.3 Domain renewal"'); process.exit(2); }
  summary([await docTask(id, site, scope.join(' '))]);
} else if (cmd === 'close') {
  const [id, ...reasonParts] = positional;
  if (!id) { console.error('usage: close <ID> [--force] [--include-local-evidence]   (--force closes mid-way without requiring Playbook 08)'); process.exit(2); }
  if (rest.includes('--force') || rest.includes('--abort')) {
    abortTaskNow(id, reasonParts.join(' '));
    console.log(`#${id}: force-closed mid-way -> CLOSED`);
  } else {
    summary([await closeTask(id, site, rest.includes('--include-local-evidence'))]);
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
    .on('error', (e) => { console.error(`dashboard: ${e.code === 'EADDRINUSE' ? `port ${port} is in use (already running? open http://127.0.0.1:${port}/)` : e.message}`); process.exit(1); });
  const url = `http://127.0.0.1:${port}/`;
  console.log(`dashboard: ${url}  (live, Ctrl+C to stop)`);
  if (!rest.includes('--no-open')) spawn('cmd', ['/c', 'start', '""', url], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
} else if (cmd === 'launch') {
  const pass = rest.filter((a, i) => a.startsWith('--') || VALUE_FLAGS.has(rest[i - 1]));
  for (const id of positional) {
    const args = ['/c', 'start', `"PACX #${id}"`, 'cmd', '/k', 'node', `"${path.join(HERE, 'bot.mjs')}"`, 'run', id, ...pass.map((x) => (/\s/.test(x) ? `"${x}"` : x))];
    spawn('cmd', args, { cwd: HERE, shell: false, detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
    console.log(`#${id}: session window opened`);
  }
} else if (cmd === 'approve') {
  const [id, what] = positional;
  if (what === 'login') { console.log('Login is done by the pacx-auth-bot extension now; after fixing a NEED_LOGIN just run the task again.'); process.exit(0); }
  try { if (!id) throw new Error('missing ID'); approveGate(id, what); }
  catch (e) { console.error(`usage: approve <ID> gate2|gap|review|gate5  (${e.message})`); process.exit(2); }
  console.log(`#${id}: ${what} recorded. Continue: node bot.mjs run ${id}`);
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
} else if (cmd === 'admin') {
  // dashboard admin account (section "Cấu hình"): only this account may change projects and bots on the web
  const [sub, name] = positional;
  try {
    if (sub === 'create' || sub === 'reset') {
      const acc = readAccount();
      const user = name || acc?.username;
      if (!user) throw new Error('usage: admin create <ten-dang-nhap>');
      if (sub === 'create' && acc && acc.username.toLowerCase() !== user.toLowerCase()) throw new Error(`da co tai khoan "${acc.username}". Dat lai mat khau: node bot.mjs admin reset`);
      const pw = createAccount(user);
      console.log(`Tai khoan quan tri: ${user}\nMat khau (chi hien 1 lan, hay doi tren web muc Cau hinh): ${pw}\nDang nhap: http://127.0.0.1:${cfg.dashboardPort || 3900}/#config`);
    } else if (sub === 'show' || !sub) {
      const acc = readAccount();
      console.log(acc ? `Tai khoan: ${acc.username} (tao ${acc.createdAt}, doi mat khau ${acc.passwordChangedAt})` : 'Chua co tai khoan. Tao: node bot.mjs admin create <ten>');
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
  else if (sub === 'profiles') for (const [n, p] of Object.entries(ai.base.profiles)) console.log(`${n === ai.profileName ? '*' : ' '} ${n.padEnd(12)} ${p._comment || ''}`);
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
    for (const [name, P] of Object.entries(ai.providers)) {
      if (!binExists(P.bin)) { console.log(`${name}: NOT installed (${P.bin})`); continue; }
      const r = spawnSync(`${q(P.bin)} --version`, { shell: true, encoding: 'utf8', timeout: 30000 });
      console.log(`${name}: ${r.status === 0 ? 'ok ' + (r.stdout || '').trim().split(/\r?\n/)[0] : 'exit ' + r.status}`);
    }
  } else console.error('ai show|profiles|profile <n>|set <kind> <spec>|unset [kind]|test');
} else if (cmd === 'doctor') {
  const ok = (c, m) => console.log(`${c ? 'OK     ' : 'MISSING'} ${m}`);
  ok(fs.existsSync(PACX), `PACX root ${PACX}`);
  for (const f of ['CLAUDE.md', 'CONTEXT.md', 'playbooks/11-run.md', 'rules/06-test-cases.md', 'config/links.md', 'tools/pipeline/reviewer-checklist.md', 'outputs/reports/_workspace/LOCK'])
    ok(fs.existsSync(path.join(PACX, f)), f);
  for (const [n, P] of Object.entries(ai.providers)) ok(binExists(P.bin), `${n} CLI (${P.bin})`);
  ok(fs.existsSync(path.join(cfg.authBot.root, cfg.authBot.cli)), `pacx-auth-bot CLI (${path.join(cfg.authBot.root, cfg.authBot.cli)})`);
  ok(fs.existsSync(path.join(cfg.authBot.root, 'chrome-extension', 'content-script.js')), 'pacx-auth-bot extension build (load it in the PACX-QA Chrome profile)');
  ok(binExists('playwright-cli'), 'playwright-cli (Storefront lane)');
  ok(fs.existsSync(path.join(PACX, 'tools', 'close-task.cmd')), 'tools/close-task.cmd (close-out)');
  for (const k of ['_common', '_autonomy', '_auth', 'scan', 'plan', 'analyze-worker', 'analyze-merge', 'cases-worker', 'cases-merge', 'review-cases', 'sheet', 'execute', 'review-results', 'bug', 'audit', 'state-merge', 'retest-plan', 'retest-execute', 'sheet-gap', 'sheet-fail', 'execute-sf', 'execute-api', 'execute-publish', 'doc', 'close', 'answers-apply'])
    ok(fs.existsSync(path.join(DIRS.prompts, `${k}.md`)), `prompt ${k}`);
  showAi();
} else {
  console.log('commands: run | auto | watch | retest | launch | approve | status | stop | reset | ai | doctor   (header of bot.mjs)');
}
