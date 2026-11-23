/**
 * Unified bot supervisor: starts every bot of config/projects.json that has a `start` command (today pacx-auth-bot
 * :3888, trello-claude-bot :3000 and the pacx-qa-workspace dashboard :3900) inside ONE terminal, restarts a bot that
 * exits. A bot added on the dashboard ("Cấu hình") is started on the next run of this script.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadRegistry, botDir } from './projects.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const noOpen = args.includes('--no-open');
const ifIdle = args.includes('--if-idle');
const lockFile = path.join(HERE, 'state', 'start-all.lock');

function pidAlive(pid) {
  if (!pid || pid <= 0 || pid === process.pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function listOtherSupervisorPids() {
  const pids = new Set();
  try {
    const raw = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    if (pidAlive(Number(raw?.pid))) pids.add(Number(raw.pid));
  } catch {}
  if (process.platform === 'win32') {
    const r = spawnSync('powershell.exe', [
      '-NoProfile', '-Command',
      `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.ProcessId -ne ${process.pid} -and $_.CommandLine -match 'start-all\\.mjs' } | Select-Object -ExpandProperty ProcessId`,
    ], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    for (const ln of String(r.stdout || '').split(/\r?\n/)) {
      const n = Number(ln.trim());
      if (n > 0 && n !== process.pid) pids.add(n);
    }
  }
  return [...pids];
}

function claimSingleSupervisor() {
  const others = listOtherSupervisorPids();
  if (ifIdle && others.length) {
    console.log(`${C.yellow}[SYSTEM] start-all dang chay san (PID ${others.join(', ')}) -> bo qua (--if-idle).${C.reset}`);
    process.exit(0);
  }
  for (const oldPid of others) {
    console.log(`${C.yellow}[SYSTEM] Dung start-all cu (PID ${oldPid}) de tranh xung dot port/watch.lock...${C.reset}`);
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(oldPid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      try { process.kill(oldPid, 'SIGTERM'); } catch {}
    }
  }
  if (others.length && process.platform === 'win32') {
    spawnSync('cmd', ['/c', 'ping', '-n', '2', '127.0.0.1'], { stdio: 'ignore', windowsHide: true });
  }
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }) + '\n');
}

const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  magenta: '\x1b[35m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
};

// The bots come from config/projects.json (see lib/projects.mjs). The dashboard bot (adapter "self") starts last.
const REG = loadRegistry();
for (const e of [...REG.errors, ...REG.warnings]) console.log(`${C.yellow}[CONFIG] ${e}${C.reset}`);
const TAG_COLORS = [C.cyan, C.magenta, C.green, C.yellow, '\x1b[34m', '\x1b[36;1m', '\x1b[35;1m'];
const BOTS = REG.bots
  .filter((b) => b.enabled && b.start && b.dir)
  .sort((a, b) => (a.adapter === 'self') - (b.adapter === 'self'))
  .map((b, i) => ({
    id: b.id,
    // watch = dashboard :3900 + autoOnce every cfg.watch.intervalMinutes in working hours (daily trigger, D-WS-179)
    tag: `${TAG_COLORS[i % TAG_COLORS.length]}[${b.id.slice(0, 14).toUpperCase().padEnd(14)}${b.port ? ' :' + b.port : ''}]${C.reset}`,
    port: b.port,
    freePort: b.freePort,
    health: b.port && b.health ? `http://127.0.0.1:${b.port}${b.health}` : null,
    dir: botDir(b),
    cmdArgs: b.start,
    precheck() {
      if (!b.buildScript || !b.buildCheck || fs.existsSync(path.join(this.dir, b.buildCheck))) return;
      console.log(`${this.tag} Chua co ${b.buildCheck} -> dang chay npm run ${b.buildScript}...`);
      const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      // buildScript is validated as a bare npm script name (lib/projects.mjs), so the shell sees no user text
      const r = spawnSync(npmBin, ['run', b.buildScript], { cwd: this.dir, stdio: 'inherit', shell: true });
      if (r.status !== 0) throw new Error(`Build ${b.id} that bai`);
    },
  }));

function freePort(port) {
  if (process.platform !== 'win32') return;
  const r = spawnSync('netstat', ['-ano'], { encoding: 'utf8', windowsHide: true });
  const pids = new Set();
  for (const line of String(r.stdout || '').split(/\r?\n/)) {
    if (!line.includes(`:${port} `) || !line.includes('LISTENING')) continue;
    const parts = line.trim().split(/\s+/);
    const pid = Number(parts.at(-1));
    if (pid > 0 && pid !== process.pid) pids.add(pid);
  }
  for (const pid of pids) {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  }
}

function pipePrefixed(stream, tag, isErr = false) {
  let buf = '';
  stream.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      const out = isErr ? `${tag} ${C.red}${line}${C.reset}` : `${tag} ${line}`;
      console.log(out);
    }
  });
  stream.on('end', () => {
    if (buf.trim()) console.log(`${tag} ${buf}`);
  });
}

let shuttingDown = false;
const children = new Map();

function killChild(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  } else {
    try { child.kill('SIGTERM'); } catch {}
  }
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${C.yellow}[SYSTEM] Dang dung tat ca bot...${C.reset}`);
  try {
    const raw = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    if (Number(raw?.pid) === process.pid) fs.unlinkSync(lockFile);
  } catch {}
  for (const child of children.values()) killChild(child);
  setTimeout(() => process.exit(code), 300);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

function startBot(bot) {
  if (shuttingDown) return;
  if (!fs.existsSync(bot.dir)) {
    console.error(`${bot.tag} ${C.red}Khong tim thay thu muc: ${bot.dir}${C.reset}`);
    return;
  }
  try { bot.precheck?.(); } catch (e) {
    console.error(`${bot.tag} ${C.red}${e.message}. Bo qua bot nay, cac bot khac van chay.${C.reset}`);
    return;
  }
  const child = spawn(process.execPath, bot.cmdArgs, {
    cwd: bot.dir,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  children.set(bot.id, child);
  pipePrefixed(child.stdout, bot.tag, false);
  pipePrefixed(child.stderr, bot.tag, true);

  child.on('exit', (code) => {
    children.delete(bot.id);
    if (shuttingDown) return;
    console.log(`${bot.tag} ${C.yellow}Tien trinh vua dung (exit ${code}). Khoi dong lai sau 2s...${C.reset}`);
    setTimeout(() => startBot(bot), 2000);
  });
}

async function waitHealth(url) {
  if (!url) return children.size > 0; // no health URL: started is the best we know
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

async function main() {
  claimSingleSupervisor();
  console.log(`${C.bold}${C.cyan}==============================================================================${C.reset}`);
  console.log(`${C.bold}  PACX BOT RUNNER: ${BOTS.length} bot tu config/projects.json (Ctrl+C de tat)${C.reset}`);
  console.log(`${C.cyan}==============================================================================${C.reset}`);

  for (const bot of BOTS) {
    if (bot.freePort && bot.port) freePort(bot.port);
    startBot(bot);
  }

  const deadline = Date.now() + 20000;
  const ready = new Set();
  while (Date.now() < deadline && ready.size < BOTS.length && !shuttingDown) {
    for (const bot of BOTS) {
      if (!ready.has(bot.id) && (await waitHealth(bot.health))) {
        ready.add(bot.id);
      }
    }
    if (ready.size === BOTS.length) break;
    await new Promise((r) => setTimeout(r, 400));
  }

  console.log(`${C.cyan}==============================================================================${C.reset}`);
  for (const bot of BOTS) {
    const st = ready.has(bot.id) ? `${C.green}[READY]${C.reset}` : `${C.yellow}[WAIT] ${C.reset}`;
    console.log(`  ${st} ${bot.tag} (internal worker)`);
  }
  console.log(`  ==> DASHBOARD HOP NHAT (TAT CA BOT) : ${C.bold}${C.green}http://127.0.0.1:3900${C.reset}`);
  console.log(`      (Trello/GitHub webhooks & Auth APIs deu di qua port 3900)`);
  console.log(`${C.cyan}==============================================================================${C.reset}\n`);

  if (!noOpen && !shuttingDown) {
    spawn('cmd', ['/c', 'start', '""', 'http://127.0.0.1:3900'], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
  }
}

main().catch((e) => {
  console.error(`${C.red}[FATAL] ${e.message}${C.reset}`);
  shutdown(1);
});
