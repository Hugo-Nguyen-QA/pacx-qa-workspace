import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAi, resolveChain, buildCommand } from '../lib/ai.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function makeTempBotRoot(localObj) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-ai-sel-'));
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'config', 'ai.json'), path.join(dir, 'config', 'ai.json'));
  if (localObj) {
    fs.writeFileSync(path.join(dir, 'config', 'ai.local.json'), JSON.stringify(localObj, null, 2));
  }
  return dir;
}

test('resolveChain and buildCommand pass the exact selected Claude/Gemini model', () => {
  const dir = makeTempBotRoot({
    profile: 'claude-max',
    assign: {
      analyzeWorker: 'claude:haiku',
      casesMerge: 'claude:opus',
    },
  });
  const fakeCmd = path.join(ROOT, 'test', 'fake-claude.cmd');
  const prevC = process.env.PACX_BOT_CLAUDE;
  const prevG = process.env.PACX_BOT_GEMINI;
  process.env.PACX_BOT_CLAUDE = fakeCmd;
  process.env.PACX_BOT_GEMINI = path.join(ROOT, 'test', 'fake-gemini.cmd');
  try {
    const ai = loadAi(dir, []);
    assert.equal(ai.profileName, 'claude-max');

    const wChain = resolveChain(ai, { key: 'analyze-a', kind: 'analyzeWorker', out: 'a.md', browser: false });
    assert.equal(`${wChain[0].provider}:${wChain[0].model}`, 'claude:haiku');
    const wCmd = buildCommand(wChain[0], { key: 'analyze-a', kind: 'analyzeWorker', out: 'a.md', browser: false }, { prompt: 'x', sessionSettings: 's.json' });
    assert.equal(wCmd.args[wCmd.args.indexOf('--model') + 1], 'haiku');

    const mChain = resolveChain(ai, { key: 'cases-merge', kind: 'casesMerge', browser: false });
    assert.equal(`${mChain[0].provider}:${mChain[0].model}`, 'claude:opus');
    const mCmd = buildCommand(mChain[0], { key: 'cases-merge', kind: 'casesMerge', browser: false }, { prompt: 'x', sessionSettings: 's.json' });
    assert.equal(mCmd.args[mCmd.args.indexOf('--model') + 1], 'opus');

    // gemini-max uses gemini:pro on out-only allowed kinds and claude for browser/merge (selftest contract)
    const gDir = makeTempBotRoot({ profile: 'gemini-max' });
    const gAi = loadAi(gDir, []);
    const gWorker = resolveChain(gAi, { key: 'analyze-a', kind: 'analyzeWorker', out: 'a.md', browser: false });
    assert.equal(`${gWorker[0].provider}:${gWorker[0].model}`, 'gemini:pro');
    assert.equal(`${gWorker[1].provider}:${gWorker[1].model}`, 'claude:opus');
    const gCmd = buildCommand(gWorker[0], { key: 'analyze-a', kind: 'analyzeWorker', out: 'a.md', browser: false }, { prompt: 'x' });
    assert.equal(gCmd.args[gCmd.args.indexOf('-m') + 1], 'pro');
    assert.equal(gCmd.args[gCmd.args.indexOf('--approval-mode') + 1], 'plan');
    assert.equal(gCmd.captureStdout, true);

    const gPlan = resolveChain(gAi, { key: 'plan', kind: 'plan', browser: false });
    assert.equal(`${gPlan[0].provider}:${gPlan[0].model}`, 'claude:opus');

    // strict gemini profile + explicit module overrides use Gemini (yolo mode) on all non-browser write jobs with NO silent Claude fallback
    const strictDir = makeTempBotRoot({ profile: 'gemini' });
    const strictAi = loadAi(strictDir, []);
    for (const kind of ['plan', 'analyzeMerge', 'casesMerge', 'retestPlan', 'executeApi', 'specGen', 'docDraft']) {
      const ch = resolveChain(strictAi, { key: kind, kind, browser: false });
      assert.equal(ch.length, 1, `${kind} should not silently add Claude fallback in strict gemini profile`);
      assert.equal(`${ch[0].provider}:${ch[0].model}`, 'gemini:gemini-3-flash-preview');
      const cmd = buildCommand(ch[0], { key: kind, kind, browser: false }, { prompt: 'run job' });
      assert.equal(cmd.args[cmd.args.indexOf('-m') + 1], 'gemini-3-flash-preview');
      assert.equal(cmd.args[cmd.args.indexOf('--approval-mode') + 1], 'yolo');
      assert.equal(cmd.captureStdout, false);
    }
    const execCh = resolveChain(strictAi, { key: 'execute', kind: 'execute', browser: true });
    assert.equal(`${execCh[0].provider}:${execCh[0].model}`, 'claude:sonnet');

    // gemini-4 profile maps tiers cleanly across gemini-4-carbon / gemini-4-argon / gemini-4-hydrogen
    const g4Dir = makeTempBotRoot({ profile: 'gemini-4' });
    const g4Ai = loadAi(g4Dir, []);
    const expectedG4 = {
      plan: ['gemini-4-carbon', false, 'yolo'],
      analyzeWorker: ['gemini-4-argon', true, 'plan'],
      casesMerge: ['gemini-4-carbon', false, 'yolo'],
      reviewCases: ['gemini-4-argon', true, 'plan'],
      bug: ['gemini-4-hydrogen', true, 'plan'],
      docDraft: ['gemini-4-carbon', false, 'yolo'],
    };
    for (const [k, [mdl, hasOut, expMode]] of Object.entries(expectedG4)) {
      const ch = resolveChain(g4Ai, { key: k, kind: k, browser: false, out: hasOut ? 'x.md' : null });
      assert.equal(ch.length, 1);
      assert.equal(`${ch[0].provider}:${ch[0].model}`, `gemini:${mdl}`);
      const cmd = buildCommand(ch[0], { key: k, kind: k, browser: false, out: hasOut ? 'x.md' : null }, { prompt: 'run' });
      assert.equal(cmd.args[cmd.args.indexOf('-m') + 1], mdl);
      assert.equal(cmd.args[cmd.args.indexOf('--approval-mode') + 1], expMode);
    }
  } finally {
    if (prevC === undefined) delete process.env.PACX_BOT_CLAUDE;
    else process.env.PACX_BOT_CLAUDE = prevC;
    if (prevG === undefined) delete process.env.PACX_BOT_GEMINI;
    else process.env.PACX_BOT_GEMINI = prevG;
  }
});

test('dashboard app.js clears localAssign on profile switch and syncs selAiOverride display', () => {
  const appJs = fs.readFileSync(path.join(ROOT, 'lib', 'web-src', 'app.ts'), 'utf8');
  assert.match(appJs, /set-ai',\s*profile:\s*t\.value,\s*clearAssign:\s*true/);
  assert.match(appJs, /var selOv = \$\('selAiOverride'\)/);
});
