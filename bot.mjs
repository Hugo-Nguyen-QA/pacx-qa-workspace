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
import { startDashboard } from './lib/dashboard.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const writeJson = (p, o) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(o, null, 2)); };
const cfg = readJson(path.join(HERE, 'config', 'bot.json'), null);
if (!cfg) { console.error('config/bot.json missing'); process.exit(1); }
if (process.env.PACX_BOT_ROOT) cfg.pacxRoot = process.env.PACX_BOT_ROOT; // test hook
if (process.env.PACX_BOT_AUTHBOT) cfg.authBot = { ...cfg.authBot, root: process.env.PACX_BOT_AUTHBOT }; // test hook
const PACX = cfg.pacxRoot;
const DIRS = {
  state: path.join(HERE, 'state'), slots: path.join(HERE, 'state', 'slots'), gates: path.join(HERE, 'gates'),
  logs: path.join(HERE, 'logs'), gen: path.join(HERE, '.generated'), prompts: path.join(HERE, 'prompts'),
};
for (const d of Object.values(DIRS)) fs.mkdirSync(d, { recursive: true });

const argv = process.argv.slice(2);
const [cmd, ...rest] = argv;
const flag = (n) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : undefined; };
const VALUE_FLAGS = new Set(['--site', '--from', '--profile', '--ai']);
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
  executeSf: { playwright: true }, doc: { browser: true }, close: { browser: true },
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
  const text = [f('_common'), f(name), ...extras.map(f), append].filter(Boolean).join('\n\n');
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
    const prompt = render(job.template, { ...job.vars, ID: id, KEY: key, STATUS_FILE: statusFile, TASK_DIR: taskDir(id), SITE: job.site, BOT: HERE }, job.extras, job.append);
    const chain = resolveChain(ai, job, (m) => log(id, m));
    let status = 'FAILED: no agent';
    for (const agent of chain) {
      // one retry of the same agent for transient failures (CLI crash, no status file); never for timeouts
      for (let attempt = 1; attempt <= 2; attempt++) {
        if (fs.existsSync(stopFlag(id))) { status = 'STOPPED'; break; }
        try { fs.unlinkSync(statusFile); } catch {}
        status = await runAttempt(job, agent, prompt, statusFile, timeoutMs);
        recordCost(id, key, agent);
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
const runAuthSmoke = (id, site, key) => runCliJob(id, key,
  ['smoke', '--site', site, '--flows', cfg.authBot?.smokeFlows || 'login', '--task', id, '--json'],
  { outFile: path.join(reportDir(id), 'auth-smoke.json'), timeoutMin: cfg.timeoutMinutes.authSmoke });

/**
 * Preflight before a browser execution job: one quick pacx-auth-bot CLI login on the site (~20 s when staging is down).
 * BLOCKED (staging unreachable, e.g. no VPN) stops the task before a 150-minute job starts; a FAIL is only logged
 * (the execute job will meet and report it). Cached per site for 15 minutes across all bot processes.
 */
async function preflight(id, site) {
  const cache = path.join(DIRS.state, 'cache', `preflight-${site}.json`);
  const c = readJson(cache, null);
  if (c && Date.now() - c.at < 15 * 60e3) {
    if (c.overall === 'BLOCKED') throw new Halt('BLOCKED', `preflight ${site}: ${c.reason} (cached ${Math.round((Date.now() - c.at) / 60e3)} min ago)`);
    return;
  }
  const A = cfg.authBot || {};
  const cli = path.join(A.root || '', A.cli || 'dist/cli.js');
  if (!fs.existsSync(cli)) { log(id, `preflight skipped: ${cli} missing`); return; }
  log(id, `preflight ${site}: pacx-auth-bot login-storefront`);
  const r = spawnSync(process.execPath, [cli, 'login-storefront', '--site', site, '--json'], { cwd: A.root, env: env4child(), encoding: 'utf8', timeout: 180e3, windowsHide: true });
  let doc = null; try { doc = JSON.parse(r.stdout); } catch {}
  const res = { at: Date.now(), overall: doc?.overall || (r.status === 2 ? 'BLOCKED' : 'UNKNOWN'), reason: doc?.reason || doc?.results?.[0]?.reason || `exit ${r.status}` };
  writeJson(cache, res);
  log(id, `preflight ${site}: ${res.overall} ${res.reason}`);
  if (res.overall === 'BLOCKED') throw new Halt('BLOCKED', `preflight ${site}: ${res.reason}`);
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
    append: `## Fix round (takes precedence)\nThe independent review failed. Apply every item of \`## Fix list\` in \`outputs/reports/${id}/review-cases-1.md\` to \`project/test-cases/${id}.csv\` and \`cases-notes.md\`. Change nothing the list does not name. Read the CSV back after writing.`,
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
  const fails = readJson(path.join(td, 'fails.json'), { fails: [] }).fails.slice(0, cfg.maxWorkersPerTask - 1);
  const jobs = fails.map((f) => runJob(J(id, site, `${prefix}bug-${f.no}`, 'bug', 'bug', { out: path.join(PACX, 'outputs', 'bugs', id, `bug-${f.no}.md`), vars: { CASE_NO: String(f.no) } })));
  jobs.push(runJob(J(id, site, `${prefix}audit`, 'audit', 'audit', { out: path.join(reportDir(id), 'report.md') })));
  const rs = await Promise.all(jobs);
  if (!allDone(rs)) throw new Halt('FAILED', firstBad(rs));
  need(await withPacxLock(id, 'state-merge', () => runJob(J(id, site, `${prefix}state`, 'state-merge', 'stateMerge'))));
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
  const finished = sf.length ? isDone(id, 'execute-publish') : isDone(id, 'execute');
  if (!finished) await preflight(id, site);
  if (!sf.length) { need(await runJob(J(id, site, 'execute', 'execute', 'execute', { extras: ['_auth'] }))); return; }

  const admin = Array.isArray(lanes.admin) ? lanes.admin : [];
  const profile = path.resolve(HERE, L.profileRoot || 'state/pw-profiles', site);
  const vars = { SF_CASES: sf.join(', '), PW_PROFILE: profile, AUTHBOT_CLI: path.join(cfg.authBot.root, cfg.authBot.cli) };
  log(id, `lanes: Storefront [${sf.join(',')}] in Playwright, Admin [${admin.join(',') || '-'}] in Chrome, in parallel`);
  const sfLane = (async () => {
    await runCliJob(id, 'signin', ['signin', '--site', site, '--profile', profile, '--json'], { timeoutMin: T.signin || 5, playwright: true });
    return runJob(J(id, site, 'execute-sf', 'execute-sf', 'executeSf', { vars }));
  })();
  const chromeLane = admin.length
    ? runJob(J(id, site, 'execute', 'execute', 'execute', {
        extras: ['_auth'],
        append: `## Lane split (takes precedence)\nRun ONLY the Admin-lane cases ${admin.join(', ')}. Cases ${sf.join(', ')} run in the Playwright lane at the same time: do not run them and do not touch their Sheet rows (the publish job does).`,
      }))
    : Promise.resolve({ status: 'DONE' });
  const [sfRes, chromeRes] = await Promise.all([sfLane, chromeLane]);
  need(chromeRes); need(sfRes);
  need(await runJob(J(id, site, 'execute-publish', 'execute-publish', 'execute', { vars })));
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
      { out: path.join(td, `analysis-${m.key}.md`), vars: { MODULE_KEY: m.key, MODULE_JSON: JSON.stringify(m) } }))));
    if (!allDone(rs)) throw new Halt(rs.some((r) => r.status.startsWith('BLOCKED')) ? 'BLOCKED' : 'FAILED', firstBad(rs));
    need(await runJob(J(id, site, 'analyze-merge', 'analyze-merge', 'analyzeMerge', { vars: { MODULE_KEYS: modules.map((m) => m.key).join(', ') } })));
  }

  if (run('cases')) {
    const rs = await Promise.all(cfg.casePartitions.map((p) => runJob(J(id, site, `cases-${p.key}`, 'cases-worker', 'casesWorker',
      { out: path.join(td, `cases-${p.key}.csv`), vars: { PART_KEY: p.key, PART_TITLE: p.title } }))));
    if (!allDone(rs)) throw new Halt('FAILED', firstBad(rs));
    need(await runJob(J(id, site, 'cases-merge', 'cases-merge', 'casesMerge', { vars: { PART_KEYS: cfg.casePartitions.map((p) => p.key).join(', ') } })));
  }

  if (run('review-cases')) await reviewCases(id, site);
  if (run('sheet')) need(await runJob(J(id, site, 'sheet', 'sheet', 'sheet')));

  if (run('gate2') && !hasGate(id, 'gate2.approved'))
    throw new Halt('WAITING_GATE2', `Review tab #${id} (independent review: outputs/reports/${id}/review-cases.md), then: node bot.mjs approve ${id} gate2`);

  if (run('execute')) await executeStage(id, site);
  if (run('review-results')) await reviewResults(id, site, '');
  if (run('bugs-audit')) await bugsAuditState(id, site, '');
  throw endState(id);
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
  if (opts.retest || t.activeRetestRound) await retestPipeline(id, site, opts.cases);
  else if (t.gapRound && t.stage === 'WAITING_GATE2_GAP') {
    if (!hasGate(id, `gap-r${t.gapRound}.approved`)) throw new Halt('WAITING_GATE2_GAP', `Review the gap cases of round ${t.gapRound} in tab #${id}, then: node bot.mjs approve ${id} gap`);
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

async function withTask(id, site, fn) {
  const lock = path.join(DIRS.state, `task-${id}.lock`);
  if (!tryTake(lock, 6 * 3600e3)) { log(id, 'another session already runs this task, skipped'); return { id, state: 'LOCKED' }; }
  try {
    fs.rmSync(stopFlag(id), { force: true });
    const t = loadTask(id); t.site = site; t.startedAt = now(); t.profile = ai.profileName; saveTask(t);
    await fn(t);
  } catch (e) {
    const t = loadTask(id);
    if (e instanceof Halt) {
      t.stage = e.state; t.message = e.message; t.history.push({ at: now(), state: e.state, message: e.message }); saveTask(t);
      log(id, `HALT ${e.state}: ${e.message}`);
      return { id, state: e.state, message: e.message };
    }
    t.stage = 'ERROR'; t.message = String(e.stack || e); saveTask(t);
    log(id, `ERROR ${e.message}`);
    return { id, state: 'ERROR', message: e.message };
  } finally { try { fs.unlinkSync(lock); } catch {} }
  return { id, state: 'DONE' };
}

/* ---------- auto / watch (Q13-Q14: resume unfinished tasks, retest "Ready for Retest") ---------- */
const listTasks = () => fs.readdirSync(DIRS.state).filter((f) => /^[^_].*\.json$/.test(f)).map((f) => readJson(path.join(DIRS.state, f), null)).filter(Boolean);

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
  return Promise.all([
    ...resume.map((id) => runTask(id, site)),
    ...retest.map((x) => runTask(String(x.id), site, null, { retest: true, cases: x.cases })),
  ]);
}

function inWatchWindow() {
  const W = cfg.watch || {}; const { day, hour } = saigonParts();
  return (W.days || [1, 2, 3, 4, 5]).includes(day) && hour >= (W.startHour ?? 8) && hour < (W.endHour ?? 18);
}

/* ---------- CLI ---------- */
const localFile = path.join(HERE, 'config', 'ai.local.json');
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

const site = flag('site') || cfg.defaultSite;
if (cmd === 'run') {
  if (!positional.length) { console.error('usage: run <ID> [<ID> ...] [--site SG] [--from stage] [--profile p] [--ai kind=spec]'); process.exit(2); }
  summary(await Promise.all(positional.map((id) => runTask(id, site, flag('from')))));
} else if (cmd === 'retest') {
  const [id, list] = positional;
  if (!id) { console.error('usage: retest <ID> [caseNo,caseNo]'); process.exit(2); }
  summary([await runTask(id, site, null, { retest: true, cases: list ? list.split(',').map(Number) : [] })]);
} else if (cmd === 'auto') {
  summary(await autoOnce(site));
} else if (cmd === 'watch') {
  const wl = path.join(DIRS.state, 'watch.lock');
  if (!tryTake(wl, 24 * 3600e3)) { console.error('another `bot watch` is already running'); process.exit(1); }
  process.on('exit', () => { try { fs.unlinkSync(wl); } catch {} });
  process.on('SIGINT', () => process.exit(0));
  const every = (cfg.watch?.intervalMinutes || 30) * 60e3;
  // the live dashboard runs inside the watch process (skipped quietly if another one already serves the port)
  const dport = cfg.dashboard?.port || 3900;
  startDashboard({ HERE, cfg, listTasks, readPacxLock, pidAlive, profileName: ai.profileName }, dport, cfg.dashboard?.refreshSeconds || 3)
    .on('listening', () => log('watch', `dashboard: http://127.0.0.1:${dport}/`))
    .on('error', () => log('watch', `dashboard port ${dport} busy, not started here`));
  log('watch', `started: every ${every / 60e3} min, days ${cfg.watch?.days}, ${cfg.watch?.startHour}:00-${cfg.watch?.endHour}:00 (UTC+${cfg.watch?.utcOffsetHours})`);
  for (;;) {
    if (inWatchWindow()) { try { const res = await autoOnce(site); if (res.length) summary(res); } catch (e) { log('watch', `error ${e.message}`); } }
    else log('watch', 'outside working hours, sleeping');
    fs.writeFileSync(wl, JSON.stringify({ pid: process.pid, at: Date.now() }));
    await sleep(every);
  }
} else if (cmd === 'doc') {
  const [id, ...scope] = positional;
  if (!id || !scope.length) { console.error('usage: doc <ID> <section / scope Hugo assigns>   e.g. bot doc 350 "4.3 Domain renewal"'); process.exit(2); }
  summary([await docTask(id, site, scope.join(' '))]);
} else if (cmd === 'close') {
  const [id] = positional;
  if (!id) { console.error('usage: close <ID> [--include-local-evidence]   (only after Hugo confirms the task is closed)'); process.exit(2); }
  summary([await closeTask(id, site, rest.includes('--include-local-evidence'))]);
} else if (cmd === 'dashboard') {
  const port = Number(flag('port')) || cfg.dashboard?.port || 3900;
  startDashboard({ HERE, cfg, listTasks, readPacxLock, pidAlive, profileName: ai.profileName }, port, cfg.dashboard?.refreshSeconds || 3)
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
  const t = id ? loadTask(id) : {};
  const map = { gate2: 'gate2.approved', review: 'review.accepted', gate5: 'gate5.approved', gap: t.gapRound ? `gap-r${t.gapRound}.approved` : null };
  if (what === 'login') { console.log('Login is done by the pacx-auth-bot extension now; after fixing a NEED_LOGIN just run the task again.'); process.exit(0); }
  if (!id || !map[what]) { console.error(`usage: approve <ID> gate2|gap|review|gate5${what === 'gap' ? '  (no gap cases waiting for this task)' : ''}`); process.exit(2); }
  fs.writeFileSync(gate(id, map[what]), `${now()}\n`);
  console.log(`#${id}: ${what} recorded. Continue: node bot.mjs run ${id}`);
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
  for (const k of ['_common', '_auth', 'scan', 'plan', 'analyze-worker', 'analyze-merge', 'cases-worker', 'cases-merge', 'review-cases', 'sheet', 'execute', 'review-results', 'bug', 'audit', 'state-merge', 'retest-plan', 'retest-execute', 'sheet-gap', 'execute-sf', 'execute-publish', 'doc', 'close'])
    ok(fs.existsSync(path.join(DIRS.prompts, `${k}.md`)), `prompt ${k}`);
  showAi();
} else {
  console.log('commands: run | auto | watch | retest | launch | approve | status | stop | reset | ai | doctor   (header of bot.mjs)');
}
