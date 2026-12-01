/**
 * Provider-Independent Integration Adapters (Phase 3 Telemetry Layer).
 *
 * Discovers and reads real telemetry from all available project integrations without modifying
 * any external files or workflows:
 *  1. OrchestratorAdapter       — S:\work-space\pacx-qa-workspace (state/*.json, state/slots/*.lock, gates/*, logs/bot.log, prompts/*.md, config/*.json)
 *  2. TranscriptStreamAdapter   — Claude stream-json (.claude.jsonl) & Gemini (.gemini.jsonl) transcripts
 *  3. PacxWorkspaceAdapter      — S:\JOB\PACX\PACX (CLAUDE.md, playbooks/, rules/, .claude/, task-index.md, outputs/reports/, LOCK, activity-log.md) [READ-ONLY]
 *  4. AuthBotAdapter            — S:\work-space\pacx-auth-bot (:3888 HTTP + reports/latest-matrix.json, gateway-intel.json, accounts.json, site-gateways.json)
 *  5. TrelloBotAdapter          — S:\work-space\trello-claude-bot (:3000 HTTP + data/card-state.json, commit-smoke.json, card-briefs.json, pending-failure-debounce.json)
 *  6. DevWatchAndScheduleAdapter— S:\work-space\dev-watch-bot (projects/<name>/config.yaml & state.json) + Scheduled runners (tools/scheduled/<script>)
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import http from 'node:http';
import { REPO_ROOT } from './env.js';
import { readActivity, activityOfJob, describeTool } from './activity.js';
import { loadRegistry } from './projects.js';
import { getWindowsDesktopName } from './pw/browser.js';
import { readMongoTunnelProfiles } from './automation-suites.js';

const WORKSPACE_ROOT = REPO_ROOT;

function probeTcpLocal(port, host = '127.0.0.1', timeoutMs = 400) {
  return new Promise((resolve) => {
    const s = net.connect(Number(port), host);
    let done = false;
    const end = (v) => { if (!done) { done = true; try { s.destroy(); } catch {} resolve(v); } };
    s.setTimeout(timeoutMs);
    s.on('connect', () => end(true));
    s.on('timeout', () => end(false));
    s.on('error', () => end(false));
  });
}

export const readJsonSafe = (p: string, fallback: any = null): any => {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
};

export const readTextSafe = (p, fallback = '') => {
  try { return fs.readFileSync(p, 'utf8'); } catch { return fallback; }
};

export const statSafe = (p) => {
  try { return fs.statSync(p); } catch { return null; }
};

/** Non-blocking HTTP JSON probe with short timeout. */
export function probeHttpJson(url: string, timeoutMs = 450): Promise<any> {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => {
        if ((res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300) {
          try { resolve(JSON.parse(body)); return; } catch {}
        }
        resolve(null);
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

/** Health probe for a registry bot: online = any 2xx answer; json = the body when it is JSON. */
export function probeHealth(url: string, timeoutMs = 800): Promise<any> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (o: Record<string, any>) => { if (!done) { done = true; resolve({ at: new Date().toISOString(), json: null, ...o }); } };
    const req = http.get(url, { timeout: timeoutMs, headers: { accept: 'application/json' } }, (res) => {
      const online = (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300;
      let body = '';
      res.on('data', (d) => {
        body += d;
        // a huge answer still means the bot is up: stop reading, keep the status (the promise must always settle)
        if (body.length > 65536) { finish({ online, status: res.statusCode, error: 'answer larger than 64 KB' }); req.destroy(); }
      });
      res.on('end', () => { let json = null; try { json = JSON.parse(body); } catch { /* text answer */ } finish({ online, status: res.statusCode, json }); });
      res.on('error', (e: any) => finish({ online, status: res.statusCode, error: e.code || e.message }));
      res.on('close', () => finish({ online, status: res.statusCode }));
    });
    req.on('error', (e: any) => finish({ online: false, status: 0, error: e.code || e.message }));
    req.on('timeout', () => req.destroy(new Error('timeout')));
  });
}

/** Cache for periodic async HTTP probes to companion daemons (:3888, :3000) and to the generic registry bots. */
const daemonProbeCache: Record<string, any> = {
  authBot: null,
  trelloBot: null,
  chromeCdp: null,
  mongoTunnel: null,
  generic: {},
  lastProbedAt: null,
};

export async function refreshDaemonProbes() {
  const genericBots = loadRegistry().bots.filter((b) => b.enabled && b.adapter === 'generic' && b.port && b.health);
  const tunnelProfiles = readMongoTunnelProfiles(WORKSPACE_ROOT);
  const [authStatus, trelloDiag, chromeCdp, desktopName, tunnelResults, ...generic] = await Promise.all([
    probeHttpJson('http://127.0.0.1:3888/api/status'),
    probeHttpJson('http://127.0.0.1:3000/diag'),
    probeHttpJson('http://127.0.0.1:9222/json/version'),
    getWindowsDesktopName(),
    Promise.all(tunnelProfiles.map(async (p) => ({
      id: p.id,
      label: p.label,
      localHost: p.localHost,
      localPort: p.localPort,
      useProxyJump: p.useProxyJump,
      configured: true,
      active: await probeTcpLocal(p.localPort, p.localHost),
    }))),
    ...genericBots.map((b) => probeHealth(`http://127.0.0.1:${b.port}${b.health}`)),
  ]);
  daemonProbeCache.authBot = authStatus;
  daemonProbeCache.trelloBot = trelloDiag;
  daemonProbeCache.chromeCdp = chromeCdp;
  daemonProbeCache.desktopName = desktopName;
  const primary = tunnelResults[0] || null;
  daemonProbeCache.mongoTunnel = tunnelProfiles.length
    ? {
        configured: true,
        active: Boolean(primary?.active),
        localPort: Number(primary?.localPort || 27018),
        tunnels: tunnelResults,
      }
    : null;
  daemonProbeCache.generic = Object.fromEntries(genericBots.map((b, i) => [b.id, generic[i]]));
  daemonProbeCache.lastProbedAt = new Date().toISOString();
  return daemonProbeCache;
}

export function getDaemonProbes() {
  return daemonProbeCache;
}

/**
 * 1. OrchestratorAdapter — reads prompts, AI config, bot config, slots, locks, gates, tasks, and bot.log.
 */
export function readOrchestratorTelemetry({ botRoot, runDir, cfg, listTasks, readPacxLock, pidAlive, profileName }: Record<string, any>) {
  const HERE = botRoot;
  const RUN = runDir || botRoot;
  const aiCfg = readJsonSafe(path.join(HERE, 'config', 'ai.json'), { providers: {}, profiles: {} });
  const aiLocal = readJsonSafe(path.join(RUN, 'config', 'ai.local.json'), readJsonSafe(path.join(HERE, 'config', 'ai.local.json'), {}));

  // Discover prompt templates dynamically from prompts/*.md with semantic content inspection
  const promptsDir = path.join(HERE, 'prompts');
  const promptTemplates: any[] = [];
  if (fs.existsSync(promptsDir)) {
    for (const file of fs.readdirSync(promptsDir).filter((f) => f.endsWith('.md')).sort()) {
      const name = file.slice(0, -3);
      const fullPath = path.join(promptsDir, file);
      const raw = readTextSafe(fullPath);
      const st = statSafe(fullPath);
      const firstHeading = /^#\s+(.+)$/m.exec(raw)?.[1]?.trim() || '';
      const firstLine = raw.split(/\r?\n/).find((l) => l.trim() && !l.startsWith('#'))?.trim() || '';
      const outputs = [...raw.matchAll(/`([^`]*\/(?:outputs|project|orchestrator)[^`]*)`/g)].map((m) => m[1]);
      const inferredTools: string[] = [];
      if (/playwright-cli/i.test(raw)) inferredTools.push('playwright-cli');
      if (/pacx-auth-bot/i.test(raw)) inferredTools.push('pacx-auth-bot');
      if (/chrome|browser|staging/i.test(raw)) inferredTools.push('chrome-devtools');
      if (/sheet|drive|gws/i.test(raw)) inferredTools.push('google-workspace-mcp');
      if (/trello/i.test(raw)) inferredTools.push('trello-mcp');
      if (/LOCK|task-index/i.test(raw)) inferredTools.push('pacx-lock-scribe');
      if (/grep|glob|source|backend|frontend/i.test(raw)) inferredTools.push('source-code-reader');
      promptTemplates.push({
        name,
        file: `prompts/${file}`,
        isSharedPartial: name.startsWith('_'),
        title: firstHeading || name,
        summary: firstLine.slice(0, 180),
        referencedPaths: [...new Set(outputs)].slice(0, 6),
        inferredTools,
        rawTextSample: raw.slice(0, 600),
        updatedAt: st ? new Date(st.mtimeMs).toISOString() : null,
      });
    }
  }

  // Semaphores / Slots
  const slotsDir = path.join(RUN, 'state', 'slots');
  const slots: any[] = [];
  const collectSlot = (prefix, count) => {
    for (let i = 0; i < count; i++) {
      const slotName = `${prefix}-${i}`;
      const lockFile = path.join(slotsDir, `${slotName}.lock`);
      const lockData = readJsonSafe(lockFile, null);
      const busy = Boolean(lockData);
      const holderAlive = lockData?.pid ? pidAlive(lockData.pid) : null;
      slots.push({
        name: slotName,
        kind: prefix,
        busy,
        pid: lockData?.pid || null,
        alive: holderAlive,
        acquiredAt: lockData?.at ? new Date(lockData.at).toISOString() : null,
      });
    }
  };
  collectSlot('session', cfg?.maxParallelSessions || 4);
  collectSlot('browser', cfg?.browserSlots || 1);
  collectSlot('playwright', cfg?.playwrightLane?.slots || 1);
  collectSlot('writer', 1);

  // Active task session locks (state/task-<ID>.lock)
  const stateDir = path.join(RUN, 'state');
  const sessionLocks: any[] = [];
  if (fs.existsSync(stateDir)) {
    for (const f of fs.readdirSync(stateDir).filter((x) => /^task-.+\.lock$/.test(x))) {
      const taskId = f.slice(5, -5);
      const o = readJsonSafe(path.join(stateDir, f), {});
      sessionLocks.push({
        task: taskId,
        pid: o.pid || null,
        alive: o.pid ? pidAlive(o.pid) : false,
        since: o.at ? new Date(o.at).toISOString() : null,
      });
    }
  }

  // Watch lock
  let watch: any = null;
  const watchFile = path.join(RUN, 'state', 'watch.lock');
  const wData = readJsonSafe(watchFile, null);
  if (wData) {
    watch = {
      pid: wData.pid,
      alive: wData.pid ? pidAlive(wData.pid) : false,
      lastTick: wData.at ? new Date(wData.at).toISOString() : null,
    };
  }

  // Gates approved / STOP flags
  const gatesDir = path.join(RUN, 'gates');
  const gates: any[] = [];
  if (fs.existsSync(gatesDir)) {
    for (const f of fs.readdirSync(gatesDir)) {
      const st = statSafe(path.join(gatesDir, f));
      const content = readTextSafe(path.join(gatesDir, f)).trim();
      const dot = f.indexOf('.');
      if (dot > 0) {
        gates.push({
          taskId: f.slice(0, dot),
          gate: f.slice(dot + 1),
          at: content || (st ? new Date(st.mtimeMs).toISOString() : null),
        });
      }
    }
  }

  // Tasks from state/<ID>.json
  const rawTasks = typeof listTasks === 'function' ? listTasks() : [];
  const dismissedData = readJsonSafe(path.join(RUN, 'state', '_dismissed.json'), { ids: [] });
  const dismissedIds = Array.isArray(dismissedData?.ids) ? dismissedData.ids.map(String) : [];

  // Orchestrator bot.log lines
  const botLogPath = path.join(RUN, 'logs', 'bot.log');
  const botLogLines = readTextSafe(botLogPath)
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-120);

  return {
    botRoot: HERE,
    runDir: RUN,
    profileName: aiLocal.profile || profileName || aiCfg.defaultProfile || 'claude',
    aiCfg,
    aiLocal,
    promptTemplates,
    slots,
    sessionLocks,
    watch,
    gates,
    pacxLock: typeof readPacxLock === 'function' ? readPacxLock() : { line: 'UNKNOWN', held: false },
    rawTasks,
    dismissedIds,
    botLogLines,
  };
}

/**
 * 2. TranscriptStreamAdapter — reads subagent transcripts in logs/<ID>/<job>.<provider>.jsonl.
 */
export function readSubagentTranscripts(logsDir, taskId, jobKey, aiSpec) {
  const act = activityOfJob(logsDir, taskId, jobKey, aiSpec);
  const provider = /^gemini/i.test(String(aiSpec)) ? 'gemini' : /^claude/i.test(String(aiSpec)) ? 'claude' : 'cli';
  const jsonlFile = provider === 'gemini' || provider === 'claude'
    ? path.join(logsDir, String(taskId), `${jobKey}.${provider}.jsonl`)
    : null;
  const errFile = provider === 'gemini' || provider === 'claude'
    ? path.join(logsDir, String(taskId), `${jobKey}.${provider}.err.txt`)
    : null;
  const errTail = errFile && fs.existsSync(errFile)
    ? readTextSafe(errFile).trim().split(/\r?\n/).filter(Boolean).slice(-5).join(' | ')
    : '';

  // Also extract structured tool events from the tail of .claude.jsonl if present
  const toolEvents: any[] = [];
  if (provider === 'claude' && jsonlFile && fs.existsSync(jsonlFile)) {
    const st = statSafe(jsonlFile);
    const tailText = readTextSafe(jsonlFile);
    const lines = tailText.split(/\r?\n/).slice(-80);
    let idx = 0;
    for (const line of lines) {
      if (!line || line[0] !== '{') continue;
      let o;
      try { o = JSON.parse(line); } catch { continue; }
      if (o.type === 'assistant' && Array.isArray(o.message?.content)) {
        for (const c of o.message.content) {
          if (c.type === 'tool_use') {
            idx++;
            toolEvents.push({
              id: c.id || `${taskId}-${jobKey}-tool-${idx}`,
              toolName: c.name || 'unknown',
              summary: describeTool(c.name, c.input),
              timestamp: st ? new Date(st.mtimeMs).toISOString() : new Date().toISOString(),
            });
          }
        }
      }
    }
  }

  return {
    provider,
    activity: act,
    jsonlFile: jsonlFile && fs.existsSync(jsonlFile) ? jsonlFile : null,
    errTail,
    toolEvents: toolEvents.slice(-10),
    telemetryLevel: provider === 'claude' ? 'FULL_STREAM_JSON' : provider === 'gemini' ? 'PARTIAL_STDOUT_ONLY' : 'CLI_EXIT_CODE',
  };
}

/**
 * 3. PacxWorkspaceAdapter — strictly read-only discovery of S:\JOB\PACX\PACX.
 */
export function readPacxWorkspaceTelemetry(pacxRoot, isIsolatedTest = false) {
  if (!pacxRoot || !fs.existsSync(pacxRoot)) {
    return { available: false, root: pacxRoot, playbooks: [], rules: [], commands: [], skills: [], hooks: [], mcpTools: [], indexTasks: [], workspaceActivity: [], reportDirs: [], scheduledScripts: [] };
  }

  // Playbooks
  const playbooksDir = path.join(pacxRoot, 'playbooks');
  const playbooks = fs.existsSync(playbooksDir)
    ? fs.readdirSync(playbooksDir).filter((f) => f.endsWith('.md')).sort().map((f) => {
        const raw = readTextSafe(path.join(playbooksDir, f));
        const title = /^#\s+(.+)$/m.exec(raw)?.[1]?.trim() || f.replace(/\.md$/, '');
        return { id: f.replace(/\.md$/, ''), file: `playbooks/${f}`, title };
      })
    : [];

  // Rules
  const rulesDir = path.join(pacxRoot, 'rules');
  const rules = fs.existsSync(rulesDir)
    ? fs.readdirSync(rulesDir).filter((f) => f.endsWith('.md')).sort().map((f) => ({
        id: f.replace(/\.md$/, ''),
        file: `rules/${f}`,
      }))
    : [];

  // .claude settings, commands, skills
  const claudeSettings = readJsonSafe(path.join(pacxRoot, '.claude', 'settings.json'), {});
  const allowList = claudeSettings?.permissions?.allow || [];
  const mcpTools = allowList.filter((x) => /^mcp__/.test(x));
  const hooks: any[] = [];
  for (const [hookEvent, list] of Object.entries(claudeSettings?.hooks || {})) {
    for (const entry of Array.isArray(list) ? list : []) {
      for (const h of entry.hooks || []) {
        hooks.push({ event: hookEvent, matcher: entry.matcher || '*', command: h.command || '', timeout: h.timeout || null });
      }
    }
  }

  const commandsDir = path.join(pacxRoot, '.claude', 'commands');
  const commands = fs.existsSync(commandsDir)
    ? fs.readdirSync(commandsDir).filter((f) => f.endsWith('.md')).sort().map((f) => f.replace(/\.md$/, ''))
    : [];

  const skillsDir = path.join(pacxRoot, '.claude', 'skills');
  const skills = fs.existsSync(skillsDir)
    ? fs.readdirSync(skillsDir).filter((f) => statSafe(path.join(skillsDir, f))?.isDirectory()).sort()
    : [];

  // Scheduled scripts in tools/scheduled
  const schedDir = path.join(pacxRoot, 'tools', 'scheduled');
  const scheduledScripts = fs.existsSync(schedDir)
    ? fs.readdirSync(schedDir).filter((f) => /\.(ps1|cmd|js|md)$/.test(f)).sort()
    : [];

  // Parse project/knowledge/task-index.md (only when not in isolated unit-test temp home, or if present in pacxRoot)
  const indexTasks: any[] = [];
  const taskIndexFile = path.join(pacxRoot, 'project', 'knowledge', 'task-index.md');
  if (!isIsolatedTest && fs.existsSync(taskIndexFile)) {
    const lines = readTextSafe(taskIndexFile).split(/\r?\n/);
    for (const line of lines) {
      if (!line.startsWith('|')) continue;
      const cells = line.split('|').slice(1, -1).map((c) => c.trim());
      if (cells.length < 7 || /^Task ID$/i.test(cells[0]) || /^-+$/.test(cells[0])) continue;
      const rawId = cells[0].replace(/^#/, '').trim();
      if (!rawId) continue;
      const stateCol = cells[3] || '';
      const isClosed = /^CLOSED\b/i.test(stateCol);
      const isWaitingFix = /WAITING_FOR_FIX/i.test(stateCol);
      const isTestCaseReady = /TEST_CASE_READY/i.test(stateCol);
      indexTasks.push({
        id: rawId,
        feature: cells[1] || '',
        sites: cells[2] || 'SG',
        rawState: stateCol,
        normalizedStage: isClosed ? 'CLOSED' : isWaitingFix ? 'WAITING_FOR_FIX' : isTestCaseReady ? 'WAITING_GATE2' : 'ANALYZING',
        casesSummary: cells[4] || '',
        openBugs: cells[5] || '0',
        updatedAt: cells[6] || '',
        reportRef: cells[7] || '',
      });
    }
  }

  // Parse recent lines from outputs/reports/_workspace/activity-log.md
  const workspaceActivity: any[] = [];
  const actLogFile = path.join(pacxRoot, 'outputs', 'reports', '_workspace', 'activity-log.md');
  if (!isIsolatedTest && fs.existsSync(actLogFile)) {
    const lines = readTextSafe(actLogFile).trim().split(/\r?\n/).filter(Boolean).slice(-25);
    for (const line of lines) {
      const cleaned = line.replace(/^\|/, '').replace(/\|$/, '').trim();
      const parts = cleaned.split('|').map((s) => s.trim());
      if (parts.length >= 4 && /^\d{4}-\d{2}-\d{2}/.test(parts[0])) {
        workspaceActivity.push({
          timestamp: parts[0].replace(' ', 'T') + ':00+07:00',
          actor: parts[1] || 'Claude',
          mode: parts[2] || 'LEAD',
          taskId: parts[3]?.replace(/^#/, '') || '-',
          summary: parts[4] || '',
          nextAction: parts[5] || '',
          files: parts[6] || '',
        });
      }
    }
  }

  // Scan outputs/reports/<ID> directories for real artifacts (plan.json, lanes.json, fails.json, *.status)
  const reportsRoot = path.join(pacxRoot, 'outputs', 'reports');
  const reportDirs: any[] = [];
  if (fs.existsSync(reportsRoot)) {
    for (const name of fs.readdirSync(reportsRoot)) {
      const full = path.join(reportsRoot, name);
      if (!statSafe(full)?.isDirectory()) continue;
      if (isIsolatedTest && name.startsWith('_')) continue;
      const orchDir = path.join(full, 'orchestrator');
      const statusFiles: Record<string, string> = {};
      if (fs.existsSync(orchDir)) {
        for (const sf of fs.readdirSync(orchDir).filter((x) => x.endsWith('.status'))) {
          statusFiles[sf.slice(0, -7)] = readTextSafe(path.join(orchDir, sf)).trim().split(/\r?\n/)[0] || 'DONE';
        }
      }
      const plan = readJsonSafe(path.join(orchDir, 'plan.json'), null);
      const lanes = readJsonSafe(path.join(orchDir, 'lanes.json'), null);
      const fails = readJsonSafe(path.join(orchDir, 'fails.json'), null);
      const files = fs.readdirSync(full).filter((x) => !statSafe(path.join(full, x))?.isDirectory());
      reportDirs.push({
        id: name,
        files,
        statusFiles,
        plan,
        lanes,
        fails,
      });
    }
  }

  // Check scheduled morning & pipeline transcripts in _workspace
  const wsDir = path.join(pacxRoot, 'outputs', 'reports', '_workspace');
  const scheduledRuns: any[] = [];
  if (!isIsolatedTest && fs.existsSync(wsDir)) {
    for (const [id, label, trFile, outFile] of [
      ['morning-run', 'PACX Morning Health & Triage', 'morning-last-transcript.jsonl', 'morning-lastrun.txt'],
      ['pipeline-run', 'PACX Unattended Pipeline', 'pipeline-last-transcript.jsonl', 'pipeline-last-output.txt'],
      ['email-fallback', 'PACX Daily Email Fallback', 'email-fallback-last-transcript.jsonl', 'email-sent-20261111.txt'],
    ]) {
      const trPath = path.join(wsDir, trFile);
      const st = statSafe(trPath);
      if (st) {
        const act = readActivity(trPath);
        scheduledRuns.push({
          id,
          label,
          transcriptFile: trFile,
          lastRunAt: new Date(st.mtimeMs).toISOString(),
          sizeBytes: st.size,
          activity: act,
          note: readTextSafe(path.join(wsDir, outFile)).trim().slice(0, 180),
        });
      }
    }
  }

  return {
    available: true,
    root: pacxRoot,
    playbooks,
    rules,
    commands,
    skills,
    hooks,
    mcpTools,
    scheduledScripts,
    indexTasks,
    workspaceActivity,
    reportDirs,
    scheduledRuns,
  };
}

/**
 * 4. AuthBotAdapter — reads S:\work-space\pacx-auth-bot telemetry & HTTP :3888 status.
 */
export function readAuthBotTelemetry(HERE, cfg) {
  const authRoot = cfg?.authBot?.root || 'S:\\work-space\\pacx-auth-bot';
  const exists = fs.existsSync(authRoot);
  const pkg = exists ? readJsonSafe(path.join(authRoot, 'package.json'), {}) : {};
  const accountsRaw = exists ? readJsonSafe(path.join(authRoot, 'data', 'accounts.json'), []) : [];
  const accountsCount = Array.isArray(accountsRaw) ? accountsRaw.length : Object.keys(accountsRaw || {}).length;

  // Preflight cache from S:\work-space\pacx-qa-workspace\state\cache
  const preflights: any[] = [];
  const cacheDir = path.join(HERE, 'state', 'cache');
  if (fs.existsSync(cacheDir)) {
    for (const f of fs.readdirSync(cacheDir)) {
      const m = /^preflight-(.+)\.json$/.exec(f);
      if (m) {
        const p = readJsonSafe(path.join(cacheDir, f));
        if (p) preflights.push({ site: m[1], ...p });
      }
    }
  }

  // Matrix report: check reports/latest-matrix.json first, then newest in reports/matrix/
  let matrix = exists ? readJsonSafe(path.join(authRoot, 'reports', 'latest-matrix.json')) : null;
  if (!matrix && exists && fs.existsSync(path.join(authRoot, 'reports', 'matrix'))) {
    const mFiles = fs.readdirSync(path.join(authRoot, 'reports', 'matrix')).filter((f) => f.endsWith('.json')).sort();
    if (mFiles.length) matrix = readJsonSafe(path.join(authRoot, 'reports', 'matrix', mFiles.at(-1)!));
  }

  const intel = exists ? readJsonSafe(path.join(authRoot, 'reports', 'gateway-intel.json')) : null;
  const siteGateways = exists ? readJsonSafe(path.join(authRoot, 'data', 'site-gateways.json'), {}) : {};
  const accountsCheck = exists ? readJsonSafe(path.join(authRoot, 'reports', 'accounts-check.json')) : null;
  const daemon = daemonProbeCache.authBot;
  const credsDisk = exists ? readJsonSafe(path.join(authRoot, 'data', 'account-credentials.json'), {}) : {};
  const rememberedCredentials = daemon?.rememberedCredentials ?? Object.keys(credsDisk?.records || {}).length;
  const hasCliBuild = exists && fs.existsSync(path.join(authRoot, cfg?.authBot?.cli || 'dist/cli.js'));
  const hasExtension = exists && fs.existsSync(path.join(authRoot, 'chrome-extension', 'manifest.json'));
  return {
    available: exists,
    root: authRoot,
    name: pkg?.name || 'pacx-auth-bot',
    version: pkg?.version || '1.0.0',
    vaultUrl: 'https://2fa-cloud-vault.vercel.app/',
    daemonOnline: Boolean(daemon?.status === 'ONLINE'),
    uptimeSec: daemon?.uptimeSeconds ?? null,
    accountsCount: daemon?.totalAccounts || accountsCount,
    rememberedCredentials,
    hasCliBuild,
    hasExtension,
    preflights,
    matrix: matrix ? {
      generatedAt: matrix.endedAt || matrix.generatedAt || null,
      overall: matrix.overall || null,
      counts: matrix.counts || null,
      cells: (matrix.results || []).map((r) => ({
        site: r.site,
        flow: r.flow,
        status: r.status,
        reason: String(r.reason || '').slice(0, 200),
        gateway: r.gateway || '',
        account: r.account || '',
        sec: Math.round((r.durationMs || 0) / 1000),
      })),
    } : null,
    gatewayIntel: intel ? {
      checkedAt: intel.checkedAt || null,
      gateways: Object.fromEntries(['stripe', 'xendit'].map((g) => [
        g,
        intel[g] ? {
          status: intel[g].status,
          pageUpdatedAt: intel[g].pageUpdatedAt || null,
          notInDocs: (intel[g].notInDocs || []).length,
          newInDocs: (intel[g].newInDocs || []).length,
          error: intel[g].error || '',
        } : null,
      ])),
    } : null,
    siteGateways,
    accountsCheck: accountsCheck ? {
      checkedAt: accountsCheck.checkedAt,
      missing: accountsCheck.missing || [],
      sites: accountsCheck.sites || {},
    } : null,
  };
}

/**
 * 5. TrelloBotAdapter — reads S:\work-space\trello-claude-bot telemetry & HTTP :3000/diag status.
 */
export function readTrelloBotTelemetry() {
  const trelloRoot = process.env.PACX_BOT_TRELLOBOT || 'S:\\work-space\\trello-claude-bot';
  const exists = fs.existsSync(trelloRoot);
  const pkg = exists ? readJsonSafe(path.join(trelloRoot, 'package.json'), {}) : {};
  const isFixtureKey = (k) => /^(test_card_|card_A_|card_B_|card_retest_batch_)/.test(String(k));

  let trackedCards = 0, totalRuns = 0, debounceCards: any[] = [];
  if (exists) {
    const cs = readJsonSafe(path.join(trelloRoot, 'data', 'card-state.json'), {});
    const entries = Object.entries(cs || {}).filter(([k]) => !isFixtureKey(k)).map(([, v]: [string, any]) => v);
    trackedCards = entries.length;
    totalRuns = entries.reduce((s: number, x: any) => s + (Number(x.testRuns) || 0), 0);

    const db = readJsonSafe(path.join(trelloRoot, 'data', 'pending-failure-debounce.json'), {});
    const nowMs = Date.now();
    debounceCards = (Object.entries(db || {}) as [string, any][])
      .filter(([k, v]) => !isFixtureKey(k) && (!v.dueAt || v.dueAt > nowMs - 3600e3))
      .map(([, v]) => v);
  }

  const commitSmoke = exists ? readJsonSafe(path.join(trelloRoot, 'data', 'commit-smoke.json')) : null;
  const briefs = exists ? readJsonSafe(path.join(trelloRoot, 'data', 'card-briefs.json'), {}) : {};
  const daemon = daemonProbeCache.trelloBot;

  return {
    available: exists,
    root: trelloRoot,
    name: pkg?.name || 'trello-claude-bot',
    version: daemon?.version || pkg?.version || '1.2.0',
    daemonOnline: Boolean(daemon?.status === 'ok'),
    uptimeSec: daemon?.uptimeSeconds ?? null,
    scanning: Boolean(daemon?.poller?.scanning),
    inFlightCount: daemon?.poller?.inFlightCount || 0,
    pendingUatCount: daemon?.poller?.pendingUatCount || 0,
    trackedCards,
    totalRuns,
    debounceCount: debounceCards.length,
    debounceCards,
    commitSmoke: commitSmoke ? {
      head: commitSmoke.head || null,
      branch: commitSmoke.branch || 'staging',
      lastCheckedAt: commitSmoke.lastCheckedAt || null,
      lastError: commitSmoke.lastError || '',
      running: commitSmoke.running || null,
      runs: (commitSmoke.runs || []).slice(0, 12).map((r) => ({
        sha: String(r.sha || '').slice(0, 9),
        subject: String(r.subject || '').slice(0, 120),
        author: r.author || '',
        at: r.at || r.endedAt || null,
        cards: r.cards || [],
        commits: r.commitCount || 1,
        overall: r.overall || null,
        counts: r.counts || null,
        flows: r.flows || '',
        regression: r.regression || null,
        bySite: Object.fromEntries(['SG', 'MY', 'TH', 'PH'].map((s) => [
          s,
          (r.results || []).filter((x) => x.site === s).map((x) => ({
            flow: x.flow,
            status: x.status,
            reason: String(x.reason || '').slice(0, 160),
            sec: x.sec || 0
          }))
        ])),
        fails: (r.results || []).filter((x) => x.status !== 'PASS').slice(0, 8).map((x) => ({
          site: x.site,
          flow: x.flow,
          status: x.status,
          reason: String(x.reason || '').slice(0, 160),
        })),
      })),
    } : null,
    cardBriefs: (Object.values(briefs || {}) as any[])
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
      .slice(0, 20)
      .map((b) => ({
        taskId: b.taskId,
        name: String(b.name || '').slice(0, 100),
        list: b.list || '',
        sites: b.sites || [],
        acCount: (b.acceptance || []).length,
        links: (b.links || []).length,
        branch: b.branch || '',
        touchesAuthPayment: Boolean(b.touchesAuthPayment),
        updatedAt: b.updatedAt || null,
      })),
  };
}

/**
 * 6. DevWatchAndScheduleAdapter — reads S:\work-space\dev-watch-bot projects & scheduled task metadata.
 */
export function readDevWatchTelemetry() {
  const devWatchRoot = process.env.PACX_BOT_DEVWATCH || 'S:\\work-space\\dev-watch-bot';
  const exists = fs.existsSync(devWatchRoot);
  const projects: any[] = [];
  if (exists && fs.existsSync(path.join(devWatchRoot, 'projects'))) {
    for (const pName of fs.readdirSync(path.join(devWatchRoot, 'projects'))) {
      if (pName === 'project-template') continue;
      const pDir = path.join(devWatchRoot, 'projects', pName);
      if (!statSafe(pDir)?.isDirectory()) continue;
      const cfgRaw = readTextSafe(path.join(pDir, 'config.yaml'));
      const stateObj = readJsonSafe(path.join(pDir, 'state.json'), {});
      const stateStat = statSafe(path.join(pDir, 'state.json'));
      const items = [...cfgRaw.matchAll(/^\s*-\s*name:\s*["']?(.+?)["']?\s*$/gm)].map((m) => m[1].trim());
      // state.json is the bot's dedup list of alerts already sent to Discord: "<item>:<mode>:<YYYY_MM_DD>:<hash>"
      const keys = Array.isArray(stateObj) ? stateObj.map(String) : Object.keys(stateObj || {});
      const lastByItem: Record<string, string> = {};
      for (const k of keys) {
        const m = /^(.+?):([a-z_]+):(\d{4})_(\d{2})_(\d{2}):/.exec(k);
        if (!m) continue;
        const day = `${m[3]}-${m[4]}-${m[5]}`;
        if (!lastByItem[m[1]] || lastByItem[m[1]] < day) lastByItem[m[1]] = day;
      }
      const lastAlertDay = Object.values(lastByItem).sort().at(-1) || null;
      projects.push({
        id: pName,
        items,
        stateKeys: keys.length,
        updatedAt: stateStat ? new Date(stateStat.mtimeMs).toISOString() : null,
        lastAlertDay,
        lastAlertItems: lastAlertDay ? Object.keys(lastByItem).filter((i) => lastByItem[i] === lastAlertDay) : [],
        alertDays: [...new Set(keys.map((k) => /:(\d{4})_(\d{2})_(\d{2}):/.exec(k)).filter(Boolean).map((m) => `${m![1]}-${m![2]}-${m![3]}`))].sort().slice(-12),
      });
    }
  }
  // Real schedule: the GitHub workflows are started by cron-job.org (workflow_dispatch); the cron lines kept as comments
  // in .github/workflows/*.yml document the intended time (UTC). The first one found is the main run.
  const workflows: any[] = [];
  const wfDir = path.join(devWatchRoot, '.github', 'workflows');
  if (exists && statSafe(wfDir)?.isDirectory()) {
    for (const f of fs.readdirSync(wfDir).filter((x) => /\.ya?ml$/.test(x))) {
      const raw = readTextSafe(path.join(wfDir, f));
      const name = /^name:\s*(.+)$/m.exec(raw)?.[1]?.trim() || f;
      const cron = /cron:\s*["']([^"']+)["']/.exec(raw)?.[1] || null;
      const project = /--project\s+([\w-]+)/.exec(raw)?.[1] || null;
      workflows.push({ file: f, name, cron, project, dispatchOnly: /workflow_dispatch/.test(raw) && !/^\s*schedule:/m.test(raw) });
    }
  }
  const nextRunAt = (cron, nowMs = Date.now()) => {
    const m = /^(\d+)\s+(\d+)\s+\*\s+\*\s+([\d,]+)$/.exec(String(cron || '').trim());
    if (!m) return null;
    const days = m[3].split(',').map(Number);
    for (let i = 0; i < 8; i++) {
      const d = new Date(nowMs + i * 86400000);
      const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), Number(m[2]), Number(m[1]));
      if (t > nowMs && days.includes(new Date(t).getUTCDay())) return new Date(t).toISOString();
    }
    return null;
  };
  const mainCron = workflows.find((w) => w.cron)?.cron || null;
  return {
    available: exists,
    root: devWatchRoot,
    projects,
    workflows,
    schedule: mainCron ? { cron: mainCron, timezone: 'UTC', trigger: workflows.some((w) => w.dispatchOnly) ? 'cron-job.org -> workflow_dispatch' : 'GitHub schedule', nextRunAt: nextRunAt(mainCron) } : null,
    lastAlertDay: projects.map((p) => p.lastAlertDay).filter(Boolean).sort().at(-1) || null,
    stateUpdatedAt: projects.map((p) => p.updatedAt).filter(Boolean).sort().at(-1) || null,
  };
}

/**
 * Transparently reports telemetry coverage & any missing integration points (Acceptance Criterion #11).
 */
export function buildTelemetryAudit({ orchestrator, pacxWorkspace, authBot, trelloBot, devWatch }) {
  const sources = [
    {
      id: 'orchestrator-state',
      name: 'PACX Orchestrator State & File Semaphores',
      path: orchestrator.runDir,
      status: 'CONNECTED',
      coverage: 'FULL',
      detail: `${orchestrator.rawTasks.length} state file(s), ${orchestrator.slots.length} semaphore slot(s), ${orchestrator.promptTemplates.length} prompt template(s)`,
    },
    {
      id: 'claude-stream-jsonl',
      name: 'Claude Code Subagent Stream Transcripts (.claude.jsonl)',
      path: path.join(orchestrator.runDir, 'logs'),
      status: 'CONNECTED',
      coverage: 'FULL',
      detail: 'Real-time stream-json turns, tool_use invocations, token usage, and USD cost',
    },
    {
      id: 'gemini-cli-stdout',
      name: 'Gemini CLI Read-Only Subagent Transcripts (.gemini.jsonl)',
      path: path.join(orchestrator.runDir, 'logs'),
      status: 'PARTIAL',
      coverage: 'PARTIAL',
      missingReason: 'Gemini CLI runs in --approval-mode plan (stdout capture only); intermediate tool_use steps and token costs are not emitted by Gemini CLI.',
      detail: 'Tracks process PID liveness, start/end timestamps, and output file mtime/size',
    },
    {
      id: 'pacx-canonical-workspace',
      name: 'PACX Master Rulebook & Workspace Artifacts',
      path: pacxWorkspace.root,
      status: pacxWorkspace.available ? 'CONNECTED' : 'DISCONNECTED',
      coverage: pacxWorkspace.available ? 'FULL' : 'MISSING',
      detail: pacxWorkspace.available
        ? `${pacxWorkspace.playbooks.length} playbooks, ${pacxWorkspace.rules.length} rules, ${pacxWorkspace.skills.length} skills, ${pacxWorkspace.indexTasks.length} indexed tasks`
        : 'PACX root directory not found',
    },
    {
      id: 'pacx-auth-bot',
      name: 'PACX Auth & Payment Bot (:3888 + Disk Reports)',
      path: authBot.root,
      status: authBot.daemonOnline ? 'ONLINE_DAEMON' : authBot.available ? 'DISK_AND_CLI_ONLY' : 'DISCONNECTED',
      coverage: authBot.available ? (authBot.daemonOnline ? 'FULL' : 'PARTIAL') : 'MISSING',
      missingReason: !authBot.daemonOnline && authBot.available
        ? 'HTTP daemon :3888 is currently offline; reading 2FA vault count, smoke matrix, and gateway-intel from disk artifacts.'
        : undefined,
      detail: `${authBot.accountsCount} 2FA accounts, matrix=${authBot.matrix?.overall || 'none'}, CLI build=${authBot.hasCliBuild}`,
    },
    {
      id: 'trello-claude-bot',
      name: 'Trello-Claude Bot (:3000 + Disk State)',
      path: trelloBot.root,
      status: trelloBot.daemonOnline ? 'ONLINE_DAEMON' : trelloBot.available ? 'DISK_STATE_ONLY' : 'DISCONNECTED',
      coverage: trelloBot.available ? (trelloBot.daemonOnline ? 'FULL' : 'PARTIAL') : 'MISSING',
      missingReason: !trelloBot.daemonOnline && trelloBot.available
        ? 'HTTP server :3000 is currently offline; reading tracked cards, briefs, debounce queue, and commit-smoke history from data/*.json.'
        : undefined,
      detail: `${trelloBot.trackedCards} tracked cards, ${trelloBot.cardBriefs.length} briefs, commit HEAD=${trelloBot.commitSmoke?.head?.slice(0, 7) || '-'}`,
    },
    {
      id: 'dev-watch-bot',
      name: 'Dev Watch Security Monitor (PacX & Pi-BMS)',
      path: devWatch.root,
      status: devWatch.available ? 'CONNECTED_DISK' : 'DISCONNECTED',
      coverage: devWatch.available ? 'PARTIAL' : 'MISSING',
      missingReason: devWatch.available
        ? 'Runs on GitHub Actions cron (Mon/Wed/Fri 08:00 ICT) or manual CLI; local state.json & config.yaml are inspected read-only.'
        : 'S:\\work-space\\dev-watch-bot not found',
      detail: `${devWatch.projects.length} monitored project(s): ${devWatch.projects.map((p) => p.id).join(', ')}`,
    },
  ];

  return {
    checkedAt: new Date().toISOString(),
    sources,
    missingPoints: sources.filter((s) => s.missingReason).map((s) => ({
      sourceId: s.id,
      name: s.name,
      coverage: s.coverage,
      reason: s.missingReason,
    })),
  };
}
