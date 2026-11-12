/**
 * AI module: decides WHICH CLI/model runs each job and HOW it is invoked.
 * The engine (bot.mjs) knows nothing about claude or gemini; it only calls resolveChain() and buildCommand().
 *
 * Spec forms: "claude:opus" | "opus" (legacy = claude:opus) | "gemini:pro"; a job kind may map to an array = fallback chain.
 * Selection order (highest wins): CLI --ai kind=spec (or all=spec) > config/ai.local.json assign > profile assign.
 * Profile: CLI --profile > ai.local.json profile > ai.json defaultProfile.
 *
 * Capability rules (safety, never overridden):
 *  - browser jobs (Claude in Chrome) run on claude only.
 *  - jobs that write more than one file run on claude only.
 *  - gemini runs read-only (--approval-mode plan); its stdout becomes the job's single output file.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const binCache = {};
export const binExists = (bin) => (binCache[bin] ??= path.isAbsolute(bin)
  ? fs.existsSync(bin)
  : spawnSync('where', [bin], { stdio: 'ignore' }).status === 0);

export function parseSpec(spec, providers) {
  const s = String(spec).trim();
  const i = s.indexOf(':');
  if (i > 0 && providers[s.slice(0, i)]) return { provider: s.slice(0, i), model: s.slice(i + 1) || undefined };
  return { provider: 'claude', model: s }; // legacy bare model name
}

export function loadAi(botRoot, argv = process.argv.slice(2)) {
  const base = readJson(path.join(botRoot, 'config', 'ai.json'), null);
  if (!base) throw new Error('config/ai.json missing');
  const localRoot = process.env.PACX_BOT_HOME ? path.resolve(process.env.PACX_BOT_HOME) : botRoot;
  const local = readJson(path.join(localRoot, 'config', 'ai.local.json'), {});
  const flags = {};
  let profileFlag;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--ai') { const m = /^([A-Za-z]+)=(.+)$/.exec(argv[i + 1] || ''); if (m) flags[m[1]] = m[2].includes(',') ? m[2].split(',') : m[2]; }
    if (argv[i] === '--profile') profileFlag = argv[i + 1];
  }
  const profileName = profileFlag || local.profile || base.defaultProfile;
  const profile = base.profiles[profileName];
  if (!profile) throw new Error(`unknown profile '${profileName}' (have: ${Object.keys(base.profiles).join(', ')})`);
  const providers = { ...base.providers, ...(local.providers || {}) };
  if (process.env.PACX_BOT_CLAUDE) providers.claude = { ...providers.claude, bin: process.env.PACX_BOT_CLAUDE };
  if (process.env.PACX_BOT_GEMINI) providers.gemini = { ...providers.gemini, bin: process.env.PACX_BOT_GEMINI };
  return { providers, profileName, profile, local, flags, geminiKinds: base.geminiAllowedKinds || [], base };
}

const asChain = (v) => (Array.isArray(v) ? v : [v]);

/** Returns the ordered list of usable agents for a job, plus the reasons skipped ones were dropped. */
export function resolveChain(ai, job, log) {
  const raw = ai.flags[job.kind] ?? ai.flags.all ?? ai.local.assign?.[job.kind] ?? ai.profile.assign[job.kind] ?? 'claude:sonnet';
  const chain = [];
  for (const spec of asChain(raw)) {
    const a = parseSpec(spec, ai.providers);
    const P = ai.providers[a.provider];
    let why = '';
    if (!P) why = `provider ${a.provider} not configured`;
    else if (a.provider !== 'claude') {
      if (job.browser && !P.canBrowser) why = 'browser job (Claude in Chrome only)';
      else if (!job.out && !P.canWrite) why = 'job writes more than one file';
      else if (P.type === 'gemini' && !ai.geminiKinds.includes(job.kind)) why = `kind ${job.kind} not in geminiAllowedKinds`;
    }
    if (!why && !binExists(P.bin)) why = `${P.bin} not installed`;
    if (why) { log?.(`${job.key}: skip ${a.provider}:${a.model ?? '-'} (${why})`); continue; }
    chain.push({ provider: a.provider, type: P.type, model: a.model || P.defaultModel, cfg: P });
  }
  if (!chain.length) { // last resort so a job never has nowhere to run
    const C = ai.providers.claude;
    log?.(`${job.key}: no usable agent in chain, using claude:${C.defaultModel}`);
    chain.push({ provider: 'claude', type: 'claude', model: C.defaultModel, cfg: C });
  }
  return chain;
}

const q = (x) => (/\s/.test(x) ? `"${x}"` : x);

/** Returns { bin, args, prompt, captureStdout } for one agent. */
export function buildCommand(agent, job, ctx) {
  if (agent.type === 'gemini') {
    const args = ['-m', agent.model, '--approval-mode', agent.cfg.approvalMode || 'plan', ...(agent.cfg.extraArgs || []), '-p', 'Execute the job given on stdin.'];
    const prompt = ctx.prompt + `\n\n## Read-only mode override (takes precedence)\nYou have NO write access. Do not write files and ignore the status-file step. Your entire reply is saved verbatim by the orchestrator as "${job.out}": reply with that file's content only (no preamble, no code fences, no summary). If you cannot complete the job, reply with one line starting with BLOCKED: and the reason.`;
    return { bin: agent.cfg.bin, args: args.map(q), prompt, captureStdout: true };
  }
  const args = ['-p', '--model', agent.model, '--output-format', 'stream-json', '--verbose',
    '--settings', ctx.sessionSettings, '--permission-mode', 'dontAsk', job.browser ? '--chrome' : '--no-chrome'];
  return { bin: agent.cfg.bin, args: args.map(q), prompt: ctx.prompt, captureStdout: false };
}

/** kindMeta = { kind: { out: boolean (single output file), browser: boolean } } */
export function describe(ai, kindMeta) {
  const rows = [];
  for (const [k, m] of Object.entries(kindMeta)) {
    const job = { key: k, kind: k, out: m.out ? 'x' : null, browser: Boolean(m.browser) };
    rows.push({ kind: k, chain: resolveChain(ai, job).map((a) => `${a.provider}:${a.model}`).join(' > ') });
  }
  return rows;
}
