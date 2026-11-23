#!/usr/bin/env node
/**
 * Safe, zero-token CSV tool CLI for agents & orchestrator:
 *   node tools/csv-tool.mjs merge <ID>
 *   node tools/csv-tool.mjs lint <ID>
 *   node tools/csv-tool.mjs fix <ID>
 *   node tools/csv-tool.mjs apply-patch <ID> <patch.json>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { preMergePartCsvs, lintTaskCases, autoFixCsvMechanical, applyCasesPatch } from '../lib/pw/cases-tools.mjs';

const BOT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = JSON.parse(fs.readFileSync(path.join(BOT_ROOT, 'config', 'bot.json'), 'utf8'));
const pacxRoot = process.env.PACX_BOT_ROOT || cfg.pacxRoot;

const [action, rawId, fileArg] = process.argv.slice(2);
const id = String(rawId || '').replace(/^#/, '').trim();
if (!action || !id) {
  console.error('Usage: node tools/csv-tool.mjs <merge|lint|fix|apply-patch> <ID> [patch.json]');
  process.exit(2);
}

const taskDir = path.join(pacxRoot, 'outputs', 'reports', id, 'orchestrator');
const reportDir = path.join(pacxRoot, 'outputs', 'reports', id);

let res;
if (action === 'merge') {
  res = preMergePartCsvs({ pacxRoot, id, taskDir, partKeys: (cfg.casePartitions || []).map((p) => p.key) });
} else if (action === 'lint') {
  res = lintTaskCases({ pacxRoot, id, taskDir, reportDir });
} else if (action === 'fix') {
  res = autoFixCsvMechanical({ pacxRoot, id, taskDir, reportDir });
} else if (action === 'apply-patch') {
  if (!fileArg) { console.error('apply-patch requires <patch.json>'); process.exit(2); }
  const patch = JSON.parse(fs.readFileSync(path.resolve(fileArg), 'utf8'));
  res = applyCasesPatch({ pacxRoot, id, taskDir, reportDir, patch });
} else {
  console.error(`Unknown action: ${action}`);
  process.exit(2);
}

console.log(JSON.stringify(res, null, 2));
if (action === 'lint' && !res.ok) process.exit(1);
