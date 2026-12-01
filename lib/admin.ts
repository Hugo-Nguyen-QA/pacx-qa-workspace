/**
 * Admin account for the dashboard's "Cấu hình" section (only the owner may change projects and bots on the web).
 *
 * The account lives in config/admin.local.json (git-ignored): username + scrypt hash, never the password itself.
 * Create it on the machine that runs the bots: `node bot.mjs admin create <name>` prints a random password once.
 * Sessions are random tokens kept in memory (a server restart logs everyone out), 12 h, HttpOnly SameSite=Strict
 * cookie. 5 wrong passwords from one address lock that address for 15 minutes.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT } from './projects.js';

export const ADMIN_FILE = path.join(ROOT, 'config', 'admin.local.json');
export const SESSION_COOKIE = 'pacx_admin';
const SESSION_MS = 12 * 3600 * 1000;
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
const NAME = /^[a-z0-9][a-z0-9._-]{1,31}$/i;

const adminFile = () => process.env.PACX_ADMIN_FILE || ADMIN_FILE;

export function hashPassword(password, salt = crypto.randomBytes(16)) {
  const key = crypto.scryptSync(String(password), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  const m = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([A-Za-z0-9+/=]+)\$([A-Za-z0-9+/=]+)$/.exec(String(stored || ''));
  if (!m) return false;
  const want = Buffer.from(m[5], 'base64');
  const got = crypto.scryptSync(String(password), Buffer.from(m[4], 'base64'), want.length, { N: Number(m[1]), r: Number(m[2]), p: Number(m[3]) });
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/** A random password that is easy to type: 4 groups of 5 letters/digits (about 100 bits). */
export function randomPassword() {
  const abc = 'abcdefghjkmnpqrstuvwxyzACDEFGHJKLMNPQRTUVWXY346789';
  const groups: string[] = [];
  for (let g = 0; g < 4; g++) {
    let s = '';
    for (let i = 0; i < 5; i++) s += abc[crypto.randomInt(abc.length)];
    groups.push(s);
  }
  return groups.join('-');
}

export function readAccount() {
  try {
    const o = JSON.parse(fs.readFileSync(adminFile(), 'utf8'));
    return o && NAME.test(o.username || '') && o.hash ? o : null;
  } catch { return null; }
}

function writeAccount(o) {
  const f = adminFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f + '.tmp', JSON.stringify(o, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(f + '.tmp', f);
}

/** Creates (or replaces) the single admin account. Returns the password, which is never stored. */
export function createAccount(username, password = randomPassword()) {
  if (!NAME.test(String(username || ''))) throw new Error('Tên đăng nhập 2-32 ký tự: chữ, số, . _ -');
  checkStrength(password);
  writeAccount({ username: String(username), hash: hashPassword(password), createdAt: new Date().toISOString(), passwordChangedAt: new Date().toISOString() });
  sessions.clear();
  return password;
}

function checkStrength(pw) {
  const s = String(pw || '');
  if (s.length < 10) throw new Error('Mật khẩu cần ít nhất 10 ký tự');
  if (/^(.)\1+$/.test(s) || /^(1234567890|password|matkhau)/i.test(s)) throw new Error('Mật khẩu quá dễ đoán');
}

export function changePassword(current, next) {
  const acc = readAccount();
  if (!acc) throw new Error('Chưa có tài khoản');
  if (!verifyPassword(current, acc.hash)) throw new Error('Mật khẩu hiện tại không đúng');
  checkStrength(next);
  writeAccount({ ...acc, hash: hashPassword(next), passwordChangedAt: new Date().toISOString() });
  sessions.clear();
}

/* ---- sessions + lockout (in memory) ---- */
const sessions = new Map(); // token -> { user, exp }
const fails = new Map(); // ip -> { n, first, lockedUntil }

export function lockedFor(ip, now = Date.now()) {
  const f = fails.get(ip);
  return f && f.lockedUntil > now ? Math.ceil((f.lockedUntil - now) / 60000) : 0;
}

/** Checks a login. Returns { ok, token } or { ok:false, error }. */
export function login(username, password, ip = '?', now = Date.now()) {
  const mins = lockedFor(ip, now);
  if (mins) return { ok: false, error: `Sai mật khẩu quá ${MAX_FAILS} lần. Thử lại sau ${mins} phút.` };
  const acc = readAccount();
  if (!acc) return { ok: false, error: 'Chưa có tài khoản quản trị. Trên máy chạy bot, chạy: node dist/bot.js admin create <tên>' };
  // the scrypt check always runs, so the answer time does not tell whether the username exists
  const pwOk = verifyPassword(password, acc.hash);
  const good = String(username || '').toLowerCase() === acc.username.toLowerCase() && pwOk;
  if (!good) {
    const f = fails.get(ip) && now - fails.get(ip).first < LOCK_MS ? fails.get(ip) : { n: 0, first: now, lockedUntil: 0 };
    f.n += 1;
    if (f.n >= MAX_FAILS) f.lockedUntil = now + LOCK_MS;
    fails.set(ip, f);
    return { ok: false, error: 'Sai tên đăng nhập hoặc mật khẩu' };
  }
  fails.delete(ip);
  const token = crypto.randomBytes(32).toString('base64url');
  sessions.set(token, { user: acc.username, exp: now + SESSION_MS, issuedAt: now });
  return { ok: true, token, user: acc.username, maxAgeSec: SESSION_MS / 1000 };
}

export function sessionUser(token, now = Date.now()) {
  const s = token && sessions.get(String(token));
  if (!s) return null;
  if (s.exp <= now) { sessions.delete(String(token)); return null; }
  // `node bot.mjs admin reset` runs in another process: the account file is the shared truth
  const acc = readAccount();
  const changed = acc && Date.parse(acc.passwordChangedAt || 0);
  if (!acc || acc.username !== s.user || (changed && changed > s.issuedAt)) { sessions.delete(String(token)); return null; }
  return s.user;
}

export function logout(token) { sessions.delete(String(token || '')); }

export function cookieHeader(token, maxAgeSec, secure) {
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`;
}

/** Appends one line per config change to logs/config-changes.log (who, when, what). */
export function auditLog(runDir, line) {
  try {
    const dir = path.join(runDir, 'logs');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'config-changes.log'), `${new Date().toISOString()} ${line}\n`);
  } catch { /* logging must not break a save */ }
}

export function readAuditLog(runDir, n = 8) {
  try { return fs.readFileSync(path.join(runDir, 'logs', 'config-changes.log'), 'utf8').trim().split(/\r?\n/).slice(-n).reverse(); } catch { return []; }
}
