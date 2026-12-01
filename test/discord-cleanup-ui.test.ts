import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Discord cleanup card appears only once (in sec-cleanup, not sec-trello) and includes Auto Discord toggle', () => {
  const appJs = fs.readFileSync(path.join(ROOT, 'lib', 'web-src', 'app.ts'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'lib', 'web', 'app.css'), 'utf8');

  const defMatches = appJs.match(/function\s+renderDiscordCleanupCard\(/g) || [];
  const callMatches = appJs.match(/(?<!function\s)renderDiscordCleanupCard\(/g) || [];
  assert.equal(defMatches.length, 1);
  assert.equal(callMatches.length, 1, 'renderDiscordCleanupCard must only be called once (inside renderCleanup)');
  assert.ok(appJs.includes("setHTML('sec-cleanup', summaryKpis + renderDiscordCleanupCard(T)"));
  assert.ok(appJs.includes('btnToggleDiscordAuto'));
  assert.ok(appJs.includes('/api/trello/discord/auto'));
  assert.ok(appJs.includes('btnEditDiscordById'));
  assert.ok(appJs.includes('data-edit-discord'));
  assert.ok(appJs.includes('discordEditInput'));
  assert.ok(appJs.includes('btnSaveDiscordEdit'));
  assert.ok(appJs.includes('/api/trello/discord/messages/'));
  assert.ok(css.includes('.dc-list') && css.includes('.dc-item') && css.includes('.dc-preview'));
  assert.ok(css.includes('.dc-actions') && css.includes('.dc-edit-box'));
});
