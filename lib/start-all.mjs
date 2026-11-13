/**
 * Unified 3-Bot Supervisor: runs pacx-auth-bot (:3888), trello-claude-bot (:3000),
 * and pacx-qa-workspace dashboard (:3900) concurrently inside ONE single terminal.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const noOpen = args.includes('--no-open');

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

const BOTS = [
  {
    id: 'auth',
    tag: `${C.cyan}[AUTH   :3888]${C.reset}`,
    port: 3888,
    health: 'http://127.0.0.1:3888/api/status',
    dir: 'S:\\pacx-auth-bot',
    cmdArgs: ['dist/server.js'],
    precheck() {
      const dist = path.join(this.dir, 'dist', 'server.js');
      if (!fs.existsSync(dist)) {
        console.log(`${this.tag} Chua co dist/server.js -> dang build TypeScript...`);
        const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
        const r = spawnSync(npmBin, ['run', 'build'], { cwd: this.dir, stdio: 'inherit', shell: true });
        if (r.status !== 0) throw new Error('Build pacx-auth-bot that bai');
      }
    },
  },
  {
    id: 'trello',
    tag: `${C.magenta}[TRELLO :3000]${C.reset}`,
    port: 3000,
    health: 'http://127.0.0.1:3000/health',
    dir: 'S:\\trello-claude-bot',
    cmdArgs: ['src/server.js'],
  },
  {
    id: 'qa',
    tag: `${C.green}[QA-BOT :3900]${C.reset}`,
    port: 3900,
    health: 'http://127.0.0.1:3900/api/state',
    dir: HERE,
    // watch = dashboard :3900 + autoOnce every cfg.watch.intervalMinutes in working hours (daily trigger, D-WS-179)
    cmdArgs: ['bot.mjs', 'watch'],
  },
];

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
  console.log(`\n${C.yellow}[SYSTEM] Dang dung ca 3 bot...${C.reset}`);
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
  bot.precheck?.();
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
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch {
    return false;
  }
}

async function main() {
  console.log(`${C.bold}${C.cyan}==============================================================================${C.reset}`);
  console.log(`${C.bold}  PACX 3-BOT UNIFIED RUNNER (Chay chung trong 1 Terminal - Nhan Ctrl+C de tat)${C.reset}`);
  console.log(`${C.cyan}==============================================================================${C.reset}`);

  for (const bot of BOTS) {
    freePort(bot.port);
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
  console.log(`  ==> DASHBOARD HOP NHAT (CA 3 BOT) : ${C.bold}${C.green}http://127.0.0.1:3900${C.reset}`);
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
