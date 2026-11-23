#!/usr/bin/env node
/**
 * Zero-token Playwright & API spec scaffolder CLI:
 *   node tools/scaffold-spec.mjs <ID> [--site SG]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeTaskScaffoldFiles } from '../lib/pw/spec-scaffold.mjs';

const BOT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(BOT_ROOT, 'config', 'bot.json'), 'utf8'));
const pacxRoot = process.env.PACX_BOT_ROOT || cfg.pacxRoot;

const args = process.argv.slice(2);
const rawId = args.find((a) => !a.startsWith('--'));
const siteIdx = args.indexOf('--site');
const site = siteIdx >= 0 && args[siteIdx + 1] ? args[siteIdx + 1] : cfg.defaultSite || 'SG';
const id = String(rawId || '').replace(/^#/, '').trim();
if (!id) {
  console.error('Usage: node tools/scaffold-spec.mjs <ID> [--site SG]');
  process.exit(2);
}

const taskDir = path.join(pacxRoot, 'outputs', 'reports', id, 'orchestrator');
const res = writeTaskScaffoldFiles({ id, pacxRoot, taskDir, site });
console.log(JSON.stringify(res, null, 2));
