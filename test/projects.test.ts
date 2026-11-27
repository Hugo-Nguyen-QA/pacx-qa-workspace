import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeRegistry, DEFAULT_REGISTRY, saveRegistry, loadRegistry, publicRegistry, genericStatus } from '../lib/projects.js';
import * as admin from '../lib/admin.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-reg-'));

test('default registry is valid and keeps the four existing bots', () => {
  const r = normalizeRegistry(DEFAULT_REGISTRY);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.bots.map((b) => b.id), ['pacx-qa-workspace', 'pacx-auth-bot', 'trello-claude-bot', 'dev-watch-bot']);
  assert.equal(r.projects[0].primary, true);
  assert.deepEqual(r.projects[0].sites, ['SG', 'MY', 'TH', 'PH']);
});

test('bad entries are errors: id, duplicate port, unknown project, second built-in adapter, shell in buildScript', () => {
  const r = normalizeRegistry({
    projects: [{ id: 'pacx' }, { id: 'Bad Id' }],
    bots: [
      { id: 'a', port: 3100, health: '/h', project: 'pacx' },
      { id: 'b', port: 3100, health: '/h' },
      { id: 'c', project: 'nope' },
      { id: 'd', adapter: 'auth' }, { id: 'e', adapter: 'auth' },
      { id: 'f', buildScript: 'build && rm -rf /' },
    ],
  });
  const all = r.errors.join(' | ');
  assert.match(all, /Bad Id/); assert.match(all, /port 3100 trùng/); assert.match(all, /"nope" chưa khai báo/);
  assert.match(all, /adapter "auth" chỉ dùng cho một bot/); assert.match(all, /buildScript/);
  assert.ok(!r.bots.some((b) => b.id === 'e' || b.id === 'f'));
});

test('generic bot without health is a warning; start without dir is dropped', () => {
  const r = normalizeRegistry({ projects: [{ id: 'x' }], bots: [{ id: 'g', port: 3200 }, { id: 'h', start: ['s.js'] }] });
  assert.match(r.warnings.join(' '), /thiếu "health"/);
  assert.equal(r.bots.find((b) => b.id === 'h').start, null);
});

test('save refuses invalid input, writes valid input with a backup, and reloads on change', () => {
  const file = path.join(tmp, 'projects.json');
  assert.equal(saveRegistry({ projects: [], bots: [] }, { file }).ok, false);
  const ok = saveRegistry(DEFAULT_REGISTRY, { file, by: 'test' });
  assert.equal(ok.ok, true);
  const more = JSON.parse(JSON.stringify(DEFAULT_REGISTRY));
  more.projects.push({ id: 'shop-x', name: 'Shop X', color: '#ff8800', sites: ['vn'] });
  more.bots.push({ id: 'shop-x-bot', project: 'shop-x', name: 'shop-x-bot', port: 3101, health: '/health', dir: 'S:/shop-x-bot', start: ['server.js'] });
  const r2 = saveRegistry(more, { file, by: 'test' });
  assert.equal(r2.ok, true);
  assert.equal(fs.readdirSync(path.join(tmp, 'projects.history')).length, 1);
  const reg = loadRegistry(file);
  assert.equal(reg.projects[1].sites[0], 'VN');
  const pub = publicRegistry(reg);
  assert.ok(!('start' in pub.bots[0]) && !('dir' in pub.bots[0]), 'browser never sees start commands or folders');
  assert.equal(pub.bots.find((b) => b.id === 'shop-x-bot').managed, true);
});

test('broken file falls back to the default list with a warning', () => {
  const file = path.join(tmp, 'broken.json');
  fs.writeFileSync(file, '{ not json');
  const reg = loadRegistry(file);
  assert.equal(reg.source, 'default');
  assert.match(reg.warnings[0], /Không đọc được/);
});

test('generic status from a health answer', () => {
  assert.equal(genericStatus(null).state, 'DISCONNECTED');
  assert.equal(genericStatus({ online: true, json: { status: 'running', activity: 'scan #12' } }).state, 'PROCESSING');
  assert.equal(genericStatus({ online: true, json: { status: 'ok' } }).state, 'IDLE');
  assert.equal(genericStatus({ online: true, json: { status: 'error' } }).state, 'FAILED');
  assert.equal(genericStatus({ online: true, json: { activity: 'scan #12' } }).activity, 'scan #12');
});

test('admin: hash never stores the password, login, lockout after 5 fails, password change ends sessions', () => {
  process.env.PACX_ADMIN_FILE = path.join(tmp, 'admin.local.json');
  const pw = admin.createAccount('hugo');
  assert.match(pw, /^[\w]{5}(-[\w]{5}){3}$/);
  const raw = fs.readFileSync(process.env.PACX_ADMIN_FILE, 'utf8');
  assert.ok(!raw.includes(pw) && /scrypt\$/.test(raw));
  const ok = admin.login('HUGO', pw, '1.1.1.1');
  assert.equal(ok.ok, true);
  assert.equal(admin.sessionUser(ok.token), 'hugo');
  assert.equal(admin.sessionUser(ok.token, Date.now() + 13 * 3600e3), null, 'session expires after 12 h');
  for (let i = 0; i < 5; i++) assert.equal(admin.login('hugo', 'wrong-password', '2.2.2.2').ok, false);
  const locked = admin.login('hugo', pw, '2.2.2.2');
  assert.equal(locked.ok, false); assert.match(locked.error || '', /Thử lại sau/);
  assert.equal(admin.login('hugo', pw, '3.3.3.3').ok, true, 'lockout is per address');
  const s = admin.login('hugo', pw, '4.4.4.4');
  assert.throws(() => admin.changePassword('bad', 'new-password-123'), /không đúng/);
  assert.throws(() => admin.changePassword(pw, 'short'), /10 ký tự/);
  admin.changePassword(pw, 'new-password-123');
  assert.equal(admin.sessionUser(s.token), null);
  assert.equal(admin.login('hugo', 'new-password-123', '5.5.5.5').ok, true);
  delete process.env.PACX_ADMIN_FILE;
});

test('the dashboard bot (adapter self) cannot be turned off or lose its start command', () => {
  const reg = JSON.parse(JSON.stringify(DEFAULT_REGISTRY));
  reg.bots[0].enabled = false;
  assert.match(normalizeRegistry(reg).errors.join(' '), /không được tắt/);
  const reg2 = JSON.parse(JSON.stringify(DEFAULT_REGISTRY));
  reg2.bots[0].start = null;
  assert.match(normalizeRegistry(reg2).errors.join(' '), /không được tắt/);
});

test('start must be a script inside the bot folder, never a node flag or an outside path; a dashboard bot must exist', () => {
  const withStart = (start) => { const r = JSON.parse(JSON.stringify(DEFAULT_REGISTRY)); r.bots.push({ id: 'x-bot', dir: 'S:/x', start, port: 3301, health: '/h' }); return normalizeRegistry(r).errors.join(' '); };
  assert.match(withStart(['-e', 'require("child_process").execSync("calc")']), /file script/);
  assert.match(withStart(['--require', 'evil.js']), /file script/);
  assert.match(withStart(['C:/Windows/evil.js']), /file script/);
  assert.match(withStart(['../../evil.js']), /file script/);
  assert.equal(withStart(['src/server.js', '--port', '3301']), '');
  const noSelf = JSON.parse(JSON.stringify(DEFAULT_REGISTRY)); noSelf.bots = noSelf.bots.filter((b) => b.adapter !== 'self');
  assert.match(normalizeRegistry(noSelf).errors.join(' '), /Thiếu bot điều phối/);
});

test('admin: a password reset from another process ends existing web sessions', () => {
  process.env.PACX_ADMIN_FILE = path.join(tmp, 'admin2.local.json');
  const pw = admin.createAccount('hugo');
  const s = admin.login('hugo', pw, '9.9.9.9');
  assert.equal(admin.sessionUser(s.token), 'hugo');
  // what `node bot.mjs admin reset` does in its own process: rewrite the file with a newer passwordChangedAt
  const acc = JSON.parse(fs.readFileSync(process.env.PACX_ADMIN_FILE, 'utf8'));
  fs.writeFileSync(process.env.PACX_ADMIN_FILE, JSON.stringify({ ...acc, passwordChangedAt: new Date(Date.now() + 1000).toISOString() }));
  assert.equal(admin.sessionUser(s.token), null);
  delete process.env.PACX_ADMIN_FILE;
});

test('another project can carry its own QA folder and default site', () => {
  const r = JSON.parse(JSON.stringify(DEFAULT_REGISTRY));
  r.projects.push({ id: 'shop-x', name: 'Shop X', sites: ['VN', 'SG'], qaRoot: 'S:/JOB/ShopX', defaultSite: 'vn' });
  const n = normalizeRegistry(r);
  assert.deepEqual(n.errors, []);
  const p = n.projects.find((x) => x.id === 'shop-x');
  assert.equal(p.qaRoot, 'S:/JOB/ShopX'); assert.equal(p.defaultSite, 'VN');
  r.projects[1].qaRoot = 'relative/folder';
  assert.match(normalizeRegistry(r).errors.join(' '), /đường dẫn đầy đủ/);
  r.projects[1].qaRoot = 'S:/JOB/ShopX'; r.projects[1].defaultSite = 'TH';
  assert.match(normalizeRegistry(r).warnings.join(' '), /không nằm trong danh sách site/);
});
