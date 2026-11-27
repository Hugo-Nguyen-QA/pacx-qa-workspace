/**
 * Nightly backup of the bots' non-secret data to a private git repo (Hugo, 2026-11-15: "pacx-bot-data").
 *
 * What goes in: reports, run history and state (JSON / logs). What never goes in: pacx-auth-bot/data (accounts,
 * passwords, 2FA secrets), config/admin.local.json, the Discord member cache, the source mirror, screenshots.
 * Every file is scanned before it is copied; a file that looks like it holds a secret is skipped and listed in
 * MANIFEST.json. The copy is a mirror (deleted files disappear), git keeps the history.
 *
 * `node bot.mjs backup` runs it now; `bot watch` runs it once a day after cfg.backup.hour (local time).
 * Push needs the empty private repo to exist; until then the commit stays local and the log says so.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const DEFAULT_BACKUP = {
  dir: 'S:\\pacx-bot-data',
  remote: '',
  intervalHours: 6,
  hour: 22,
  utcOffsetHours: 7,
  maxFileMb: 2,
};

/** Sources: [label, root, relative dirs or files, filter]. Only these paths are read. */
export function backupSources({ qaRoot, runDir, authRoot, trelloRoot }) {
  const json = (f) => /\.(json|log|md|csv)$/i.test(f);
  return [
    { to: 'pacx-qa-workspace', root: qaRoot, items: ['config/projects.json', 'config/bot.json', 'config/ai.json', 'config/session-settings.json', 'config/mcp-empty.json'], filter: json },
    { to: 'pacx-qa-workspace', root: runDir, items: ['decisions.json', 'state', 'gates', 'logs/config-changes.log', 'logs/bot.log'], filter: (f) => json(f) || /^gates[\\/]/.test(f) },
    { to: 'pacx-auth-bot', root: authRoot, items: ['reports'], filter: json, skipDirs: ['sandbox-evidence', 'staging-evidence', 'screenshots'] },
    { to: 'trello-claude-bot', root: trelloRoot, items: ['data'], filter: (f) => json(f) && !/discord-members-cache/i.test(f), skipDirs: ['source-mirror.git'] },
  ];
}

const SECRET = [
  // keys that hold secrets (twoFactorSecret, resetPasswordToken, clientSecret, sessionId, ...); short words only as whole keys
  /"(?:[\w-]*(?:password|passwd|secret|token|api_?key|private_?key|cookie|authorization|session_?id)[\w-]*|pin|pass|otp|totp[\w-]*)"\s*:\s*"[^"]{4,}"/i,
  /\b(password|passwd|secret|token|api_?key)\s*=\s*[^\s&"'[][^\s&"']{3,}/i, // key=value lines (a "[redacted]" value is fine)
  /otpauth:\/\//i,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/, // JWT
  /\b(sk|rk)_(live|test)_[A-Za-z0-9]{10,}/, // Stripe keys
  /\bgh[pousr]_[A-Za-z0-9]{20,}/, // GitHub tokens
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/, // Slack
];
export const looksSecret = (text) => SECRET.some((re) => re.test(text));

/**
 * Reports quote URLs the bots opened (e.g. an email-verification link with a one-time token). Those values are masked
 * so the report can still be backed up; anything still secret after masking makes the file skipped.
 */
export function redact(text) {
  return String(text)
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, '[redacted-jwt]')
    .replace(/([?&#](?:token|access_token|id_token|code|secret|key|signature|sig|otp)=)[^&"'\s<>]+/gi, '$1[redacted]');
}

function walk(root, rel, skipDirs, out) {
  const abs = path.join(root, rel);
  let st; try { st = fs.statSync(abs); } catch { return; }
  if (st.isFile()) { out.push(rel); return; }
  if (!st.isDirectory()) return;
  for (const name of fs.readdirSync(abs)) {
    if (skipDirs.includes(name) || name.startsWith('.')) continue;
    walk(root, path.join(rel, name), skipDirs, out);
  }
}

// never wait for a credential prompt (GCM window or terminal): fail fast and log instead
const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
const git = (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 120000, env: GIT_ENV });

/** Copies, scans, commits and (if a remote is set) pushes. Returns a summary; never throws for a push failure. */
export function runBackup(paths: any, opts: Record<string, any> = {}) {
  const o = { ...DEFAULT_BACKUP, ...opts };
  const dir = o.dir;
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(path.join(dir, '.git'))) {
    const r = git(dir, ['init', '-b', 'main']);
    if (r.status !== 0) throw new Error('git init: ' + (r.stderr || r.stdout));
    fs.writeFileSync(path.join(dir, 'README.md'), '# pacx-bot-data\n\nSao lưu tự động (không có mật khẩu, khóa 2FA hay ảnh) của pacx-qa-workspace, pacx-auth-bot và trello-claude-bot. Tạo bởi `node bot.mjs backup`.\n');
  }
  // mirror: clear the three bot folders, then copy fresh
  for (const sub of ['pacx-qa-workspace', 'pacx-auth-bot', 'trello-claude-bot']) fs.rmSync(path.join(dir, sub), { recursive: true, force: true });
  const copied: string[] = [], skipped: any[] = [];
  for (const src of backupSources(paths)) {
    if (!src.root || !fs.existsSync(src.root)) continue;
    const files: string[] = [];
    for (const it of src.items) walk(src.root, it, src.skipDirs || [], files);
    for (const rel of files) {
      if (!src.filter(rel)) continue;
      const abs = path.join(src.root, rel);
      const size = fs.statSync(abs).size;
      const name = `${src.to}/${rel.split(path.sep).join('/')}`;
      if (size > o.maxFileMb * 1048576) { skipped.push({ file: name, why: `lớn hơn ${o.maxFileMb} MB` }); continue; }
      let text = fs.readFileSync(abs, 'utf8');
      if (rel.endsWith('bot.log')) text = text.split(/\r?\n/).slice(-2000).join('\n'); // the tail is enough
      text = redact(text);
      if (looksSecret(text)) { skipped.push({ file: name, why: 'có thể chứa bí mật' }); continue; }
      const dest = path.join(dir, src.to, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, text);
      copied.push(`${src.to}/${rel.replace(/\\/g, '/')}`);
    }
  }
  const at = new Date().toISOString();
  fs.writeFileSync(path.join(dir, 'MANIFEST.json'), JSON.stringify({ at, files: copied.length, skipped }, null, 2) + '\n');
  git(dir, ['add', '-A']);
  const changed = git(dir, ['status', '--porcelain']).stdout.trim().length > 0;
  let commit: string | null = null;
  if (changed) {
    const r = git(dir, ['-c', 'user.name=pacx-bot', '-c', 'user.email=pacx-bot@localhost', 'commit', '-q', '-m', `backup ${at.slice(0, 16).replace('T', ' ')} (${copied.length} file)`]);
    if (r.status !== 0) throw new Error('git commit: ' + (r.stderr || r.stdout));
    commit = git(dir, ['rev-parse', '--short', 'HEAD']).stdout.trim();
  }
  let push = 'chưa cấu hình remote';
  if (o.remote) {
    const cur = git(dir, ['remote', 'get-url', 'origin']);
    if (cur.status !== 0) git(dir, ['remote', 'add', 'origin', o.remote]);
    else if (cur.stdout.trim() !== o.remote) git(dir, ['remote', 'set-url', 'origin', o.remote]);
    const r = git(dir, ['push', '-q', '-u', 'origin', 'main']);
    push = r.status === 0 ? 'ok' : `lỗi: ${String(r.stderr || r.stdout).trim().split(/\r?\n/).slice(-1)[0]}`;
  }
  return { at, dir, copied: copied.length, skipped, commit, changed, push };
}

/** True when backup is due: every `intervalHours` (e.g. 6h) when set, else once per local day after `hour`. */
export function backupDue(runDir: string, o: Record<string, any> = DEFAULT_BACKUP, now = Date.now()) {
  const local = new Date(now + (o.utcOffsetHours ?? 7) * 3600e3);
  let saved: any = null;
  try { saved = JSON.parse(fs.readFileSync(path.join(runDir, 'state', 'backup.json'), 'utf8')); } catch { /* first run */ }

  const intervalH = Number(o?.intervalHours);
  if (Number.isFinite(intervalH) && intervalH > 0) {
    const intervalMs = Math.max(0.25, intervalH) * 3600e3;
    const lastMs = Date.parse(saved?.at || saved?.started || '') || 0;
    if (!lastMs || (now - lastMs) >= intervalMs) {
      return local.toISOString().slice(0, 16);
    }
    return null;
  }

  const day = local.toISOString().slice(0, 10);
  if (local.getUTCHours() < (o.hour ?? 22)) return null;
  return saved?.day === day ? null : day;
}

export function recordBackup(runDir, day, summary) {
  fs.mkdirSync(path.join(runDir, 'state'), { recursive: true });
  const at = summary?.at || summary?.started || new Date().toISOString();
  fs.writeFileSync(path.join(runDir, 'state', 'backup.json'), JSON.stringify({ day, at, ...summary }, null, 2));
}
