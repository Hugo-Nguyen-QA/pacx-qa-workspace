import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runBackup, looksSecret, backupDue, recordBackup, redact } from '../lib/backup.mjs';

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-bk-'));
const put = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghij';

test('one-time tokens in report URLs are masked, not leaked', () => {
  const r = redact(`open https://x.sg/?mode=verify-email&token=${JWT}&x=1 and ?code=12345`);
  assert.ok(!looksSecret(r) && !/eyJ|12345/.test(r), r);
  assert.match(r, /token=\[redacted/);
});

test('secret patterns', () => {
  assert.ok(looksSecret('{"password": "hunter22"}'));
  assert.ok(looksSecret('otpauth://totp/x?secret=ABC'));
  assert.ok(looksSecret('Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghij'));
  assert.ok(!looksSecret('{"overall":"PASS","counts":{"pass":4}}'));
});

test('backup copies reports and state, never vault data, secrets or the git mirror; push without remote is skipped', () => {
  const qa = path.join(T, 'qa'), auth = path.join(T, 'auth'), trello = path.join(T, 'trello'), dir = path.join(T, 'out');
  put(path.join(qa, 'config', 'projects.json'), '{"projects":[]}');
  put(path.join(qa, 'config', 'admin.local.json'), '{"hash":"scrypt$x"}');
  put(path.join(qa, 'state', 'D1.json'), '{"id":"D1"}');
  put(path.join(auth, 'reports', 'latest-matrix.json'), '{"overall":"PASS"}');
  put(path.join(auth, 'reports', 'staging-evidence', 'a.json'), '{}');
  put(path.join(auth, 'reports', 'leak.json'), '{"token":"abcdefgh"}');
  put(path.join(auth, 'reports', 'matrix', 'm1.json'), `{"steps":["open https://x.sg/?token=${JWT}"]}`);
  put(path.join(auth, 'data', 'accounts.json'), '{"secret":"JBSWY3DP"}');
  put(path.join(trello, 'data', 'card-briefs.json'), '{}');
  put(path.join(trello, 'data', 'discord-members-cache.json'), '{}');
  put(path.join(trello, 'data', 'source-mirror.git', 'HEAD'), 'ref');
  const r = runBackup({ qaRoot: qa, runDir: qa, authRoot: auth, trelloRoot: trello }, { dir });
  const has = (p) => fs.existsSync(path.join(dir, p));
  assert.ok(has('pacx-qa-workspace/config/projects.json') && has('pacx-qa-workspace/state/D1.json'));
  assert.ok(has('pacx-auth-bot/reports/latest-matrix.json') && has('trello-claude-bot/data/card-briefs.json'));
  assert.ok(!has('pacx-qa-workspace/config/admin.local.json'), 'admin hash never copied');
  assert.ok(!has('pacx-auth-bot/data'), 'vault data never copied');
  assert.ok(!has('pacx-auth-bot/reports/staging-evidence') && !has('trello-claude-bot/data/discord-members-cache.json') && !has('trello-claude-bot/data/source-mirror.git'));
  assert.ok(!has('pacx-auth-bot/reports/leak.json'));
  assert.ok(has('pacx-auth-bot/reports/matrix/m1.json'), 'report kept');
  assert.ok(!fs.readFileSync(path.join(dir, 'pacx-auth-bot/reports/matrix/m1.json'), 'utf8').includes('eyJ'), 'token masked');
  assert.deepEqual(r.skipped.map((x) => x.file), ['pacx-auth-bot/reports/leak.json']);
  assert.ok(r.commit && r.push === 'chưa cấu hình remote');
  const again = runBackup({ qaRoot: qa, runDir: qa, authRoot: auth, trelloRoot: trello }, { dir });
  assert.equal(again.changed, true, 'MANIFEST time changes every run');
});

test('backupDue once per local day after the hour', () => {
  const run = path.join(T, 'run');
  const at = (h) => Date.UTC(2026, 10, 15, h - 7, 5); // local UTC+7
  assert.equal(backupDue(run, { hour: 22, utcOffsetHours: 7 }, at(21)), null);
  assert.equal(backupDue(run, { hour: 22, utcOffsetHours: 7 }, at(22)), '2026-11-15');
  recordBackup(run, '2026-11-15', { copied: 1 });
  assert.equal(backupDue(run, { hour: 22, utcOffsetHours: 7 }, at(23)), null);
});

test('backupDue supports intervalHours (6h cadence) regardless of time of day', () => {
  const run = path.join(T, 'run-6h');
  const t0 = Date.UTC(2026, 10, 23, 2, 0, 0); // 09:00 UTC+7
  assert.ok(backupDue(run, { intervalHours: 6, utcOffsetHours: 7 }, t0), 'due immediately when never backed up');
  recordBackup(run, '2026-11-23', { at: new Date(t0).toISOString(), copied: 5 });
  assert.equal(backupDue(run, { intervalHours: 6, utcOffsetHours: 7 }, t0 + 2 * 3600e3), null, 'not due after 2h');
  assert.equal(backupDue(run, { intervalHours: 6, utcOffsetHours: 7 }, t0 + 5.9 * 3600e3), null, 'not due before 6h');
  assert.ok(backupDue(run, { intervalHours: 6, utcOffsetHours: 7 }, t0 + 6 * 3600e3 + 1000), 'due again at 6h+');
});
