import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadAi, buildCommand, resolveEffort, resolveChain, resolveMaxBudgetUsd } from '../lib/ai.js';
import { extractSearchTerms, buildGitAndSourceContext, extractCodeSignatures } from '../lib/pw/source-context.js';
import {
  preMergePartCsvs,
  lintTaskCases,
  autoFixCsvMechanical,
  applyCasesPatch,
  CSV_HEADER,
} from '../lib/pw/cases-tools.js';
import {
  checkCsvAllPassed,
  parseDocOutlineAndSection,
  extractMermaidBlocks,
  verifyPostEditDocText,
  markdownToDocHtml,
  prepareDocPublishBundle,
} from '../lib/pw/doc-tools.js';
import { pathToFileURL } from 'node:url';
import {
  buildAuditDraft,
  buildBugDraft,
  buildRetestPreContext,
  runZeroTokenApiLaneParallel,
  runZeroTokenAudit,
} from '../lib/pw/post-exec-tools.js';

const BOT_ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

function tmpDir(prefix = 'pacx-opt-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('ai.mjs adds strict MCP, disables slash commands, sets effort and scopes non-browser tools', () => {
  const ai = loadAi(BOT_ROOT, ['--effort', 'low']);
  assert.equal(resolveEffort(ai, { kind: 'analyzeWorker' }), 'low');

  const baseAi = loadAi(BOT_ROOT, []);
  assert.equal(resolveEffort(baseAi, { kind: 'plan' }), 'medium');
  assert.equal(resolveEffort(baseAi, { kind: 'bug' }), 'low');
  assert.equal(resolveEffort(baseAi, { kind: 'doc' }), 'high');

  const mcpEmpty = path.join(BOT_ROOT, 'config', 'mcp-empty.json');
  const settings = path.join(BOT_ROOT, 'config', 'session-settings.json');
  const nonBrowser = buildCommand(
    { type: 'claude', model: 'sonnet', cfg: { bin: 'claude' } },
    { kind: 'casesWorker', browser: false },
    { prompt: 'hi', sessionSettings: settings, mcpEmptyConfig: mcpEmpty, effort: 'medium' }
  );
  assert.ok(nonBrowser.args.includes('--strict-mcp-config'));
  assert.ok(nonBrowser.args.includes('--disable-slash-commands'));
  assert.ok(nonBrowser.args.includes('--no-session-persistence'));
  assert.ok(nonBrowser.args.includes('--tools'));
  assert.ok(nonBrowser.args.includes('--no-chrome'));
  assert.ok(nonBrowser.args.includes('medium'));

  const browserJob = buildCommand(
    { type: 'claude', model: 'sonnet', cfg: { bin: 'claude' } },
    { kind: 'execute', browser: true },
    { prompt: 'hi', sessionSettings: settings, mcpEmptyConfig: mcpEmpty, effort: 'medium' }
  );
  assert.ok(browserJob.args.includes('--chrome'));
  assert.ok(browserJob.args.includes('--strict-mcp-config'));
  assert.ok(!browserJob.args.includes('--tools'));
});

test('source-context extracts API/identifier terms and pre-matches source & knowledge', () => {
  const terms = extractSearchTerms('Card #353 POST /v1/auth/refresh-tokens revokeAllUserTokens session-revocation');
  assert.ok(terms.includes('refresh-tokens') || terms.includes('refresh'));
  assert.ok(terms.includes('revoke') || terms.includes('revocation'));

  const pacx = tmpDir('pacx-src-');
  fs.mkdirSync(path.join(pacx, 'project', 'source', 'pi-ecom-system', 'backend', 'src', 'auth'), { recursive: true });
  fs.mkdirSync(path.join(pacx, 'project', 'knowledge'), { recursive: true });
  fs.writeFileSync(path.join(pacx, 'project', 'source', 'pi-ecom-system', 'backend', 'src', 'auth', 'refresh-token.service.ts'), '');
  fs.writeFileSync(path.join(pacx, 'project', 'source', 'pi-ecom-system', 'backend', 'src', 'auth', 'unrelated.ts'), '');
  fs.writeFileSync(path.join(pacx, 'project', 'knowledge', 'task-index.md'), '| Task ID | Feature | Site | State | Cases |\n| #320 | Auth refresh token rotation | SG | CLOSED | 10 Pass |\n');
  fs.writeFileSync(path.join(pacx, 'project', 'knowledge', 'regression-map.md'), '| Area | Cases |\n| auth refresh-token | login, refresh |\n');

  const ctx = buildGitAndSourceContext({ pacxRoot: pacx, cardText: 'POST /v1/auth/refresh-tokens revokeAllUserTokens' } as any);
  assert.match(ctx.contextPackText, /refresh-token\.service\.ts/);
  assert.match(ctx.contextPackText, /#320/);
  assert.match(ctx.contextPackText, /auth refresh-token/);
});

test('source-context fast-forwards origin/staging updates and matches task commits', () => {
  const root = tmpDir('pacx-git-sync-');
  const bare = path.join(root, 'remote.git');
  const work = path.join(root, 'work');
  const pacx = path.join(root, 'pacx');
  const srcDir = path.join(pacx, 'project', 'source', 'pi-ecom-system');
  fs.mkdirSync(path.join(pacx, 'project', 'source'), { recursive: true });
  execFileSync('git', ['init', '--bare', bare], { windowsHide: true });
  execFileSync('git', ['clone', bare, work], { windowsHide: true });
  execFileSync('git', ['-C', work, 'checkout', '-b', 'staging'], { windowsHide: true });
  execFileSync('git', ['-C', work, 'config', 'user.email', 'qa@example.com'], { windowsHide: true });
  execFileSync('git', ['-C', work, 'config', 'user.name', 'QA'], { windowsHide: true });
  fs.writeFileSync(path.join(work, 'a.txt'), 'v1\n');
  execFileSync('git', ['-C', work, 'add', '.'], { windowsHide: true });
  execFileSync('git', ['-C', work, 'commit', '-m', 'init'], { windowsHide: true });
  execFileSync('git', ['-C', work, 'push', '-u', 'origin', 'staging'], { windowsHide: true });

  execFileSync('git', ['clone', '-b', 'staging', bare, srcDir], { windowsHide: true });

  fs.writeFileSync(path.join(work, 'b.txt'), 'fix 359\n');
  execFileSync('git', ['-C', work, 'add', '.'], { windowsHide: true });
  execFileSync('git', ['-C', work, 'commit', '-m', 'Merge branch PACX-359 into staging'], { windowsHide: true });
  execFileSync('git', ['-C', work, 'push', 'origin', 'staging'], { windowsHide: true });

  const ctx = buildGitAndSourceContext({ pacxRoot: pacx, cardText: '# Card #359: Company details\n' } as any);
  assert.match(ctx.gitContextText, /PACX-359/);
  assert.match(ctx.gitContextText, /ffMerged=true/);
  assert.ok(fs.existsSync(path.join(srcDir, 'b.txt')));
});

test('cases-tools merges parts, deduplicates, sorts Backend before Frontend, finds reuse, lints & patches', () => {
  const pacx = tmpDir('pacx-cases-');
  const partsDir = path.join(pacx, 'project', 'test-cases', '_parts');
  const reportDir = path.join(pacx, 'outputs', 'reports', '353');
  const taskDir = path.join(reportDir, 'orchestrator');
  fs.mkdirSync(partsDir, { recursive: true });
  fs.mkdirSync(taskDir, { recursive: true });

  // Existing CSV for REUSE match
  const hdr = CSV_HEADER.join(',');
  fs.writeFileSync(path.join(pacx, 'project', 'test-cases', '307.csv'), [
    hdr,
    '1,Backend Function,Validate customer sign in with locked account triggers 403,Customer submits locked email on Storefront sign in endpoint.,The API should return 403 account locked.,High,Pass,-,-,Closed,p1,EP',
  ].join('\n'));

  // Partition CSVs out of order, with duplicate, missing '-', and internal tag leak
  fs.writeFileSync(path.join(partsDir, '353-core.csv'), [
    hdr,
    '1,Frontend,Validate portal password form shows error toast,Staff visits Portal > Settings > Change Password and enters wrong old password.,The system should show invalid current password toast.,High,Pending,,,,Open,EP (R1)',
    '2,Backend Function,Validate customer sign in with locked account triggers 403,Customer submits locked email on Storefront sign in endpoint.,The API should return 403 account locked.,High,Pending,-,-,Open,-,API',
  ].join('\n'));
  fs.writeFileSync(path.join(partsDir, '353-hard.csv'), [
    hdr,
    '1,Backend Function,Validate refresh token replay fails cleanly,Client replays rotated token against POST /v1/auth/refresh-tokens.,The API should return 401 token invalid.,Critical,Pending,-,API (pacx-auth-bot),Open,-,Error Guessing; asked in questions',
    '2,Backend Function,Validate customer sign in with locked account triggers 403,Customer submits locked email on Storefront sign in endpoint.,The API should return 403 account locked.,High,Pending,-,-,Open,-,API',
  ].join('\n'));

  const merged: any = preMergePartCsvs({ pacxRoot: pacx, id: '353', taskDir, partKeys: ['core', 'hard', 'related'] as any });
  assert.equal(merged.merged, true);
  assert.equal(merged.totalRows, 3); // 1 duplicate dropped
  assert.equal(merged.lanesDraft.api.length, 2);
  assert.equal(merged.lanesDraft.admin.length, 1);
  assert.ok(merged.reuse.some((m) => m.file === '307.csv'));

  // Copy draft lanes as lanes.json and create analysis.md with 7+ hex SHA + plan.md
  fs.copyFileSync(path.join(taskDir, 'lanes-draft.json'), path.join(taskDir, 'lanes.json'));
  fs.writeFileSync(path.join(reportDir, 'analysis.md'), '# Analysis\nCommit SHA: 88a385595e04\n');
  fs.writeFileSync(path.join(reportDir, 'plan.md'), '# Plan\n');

  const lint1 = lintTaskCases({ pacxRoot: pacx, id: '353', taskDir, reportDir });
  assert.equal(lint1.ok, true, `Expected lint pass, got errors: ${lint1.errors.join('; ')}`);

  // Batch patch: update case 2 + add 1 Storefront case + keep Backend strictly before Frontend
  const patched: any = applyCasesPatch({
    pacxRoot: pacx,
    id: '353',
    taskDir,
    reportDir,
    patch: {
      update: { 2: { expected: 'The API should return 401 with reason sessionsRevoked.' } },
      add: [{
        processName: 'Frontend',
        description: 'Validate storefront redirects after password change',
        scenario: 'Logged-in customer visits Storefront > Profile > Security and saves a new password.',
        expected: 'The system should sign out and redirect to login.',
        severity: 'High',
        note: 'State Transition',
        lane: 'storefront',
      }],
    },
  });
  assert.equal(patched.ok, true, `Expected patch lint pass, got: ${patched.errors.join('; ')}`);
  assert.equal(patched.totalRows, 4);

  const lanesAfter = JSON.parse(fs.readFileSync(path.join(taskDir, 'lanes.json'), 'utf8'));
  assert.deepEqual(lanesAfter.api, [1, 2]);
  assert.ok(lanesAfter.storefront.includes(4) || lanesAfter.storefront.includes(3));

  const fixCli = JSON.parse(execFileSync(process.execPath, [path.join(BOT_ROOT, 'dist', 'tools', 'csv-tool.js'), 'lint', '353'], {
    env: { ...process.env, PACX_BOT_ROOT: pacx },
    encoding: 'utf8',
  }));
  assert.equal(fixCli.ok, true);

  const fixedRes: any = autoFixCsvMechanical({ pacxRoot: pacx, id: '353', taskDir, reportDir });
  assert.equal(fixedRes.ok, true);
});

test('config optimization caps module/partition fan-out and allows csv-tool in session settings', () => {
  const botCfg = JSON.parse(fs.readFileSync(path.join(BOT_ROOT, 'config', 'bot.json'), 'utf8'));
  assert.ok(botCfg.maxAnalyzeModules <= 3);
  assert.deepEqual(botCfg.casePartitions.map((p) => p.key), ['core', 'hard', 'related']);

  const aiCfg = JSON.parse(fs.readFileSync(path.join(BOT_ROOT, 'config', 'ai.json'), 'utf8'));
  assert.equal(aiCfg.profiles.claude.assign.analyzeWorker, 'claude:sonnet');
  assert.equal(aiCfg.profiles.claude.assign.casesWorker, 'claude:sonnet');
  assert.equal(aiCfg.profiles.claude.assign.casesMerge, 'claude:opus');
  assert.equal(aiCfg.profiles['claude-max'].assign.analyzeWorker, 'claude:opus');

  const sess = JSON.parse(fs.readFileSync(path.join(BOT_ROOT, 'config', 'session-settings.json'), 'utf8'));
  assert.ok(sess.permissions.allow.some((r) => r.includes('csv-tool.js')));
  assert.ok(sess.permissions.allow.some((r) => r.includes('git -C project/source/pi-ecom-system')));
  assert.ok(sess.permissions.allow.includes('Bash(playwright-cli:*)'));
  assert.ok(sess.permissions.allow.includes('Bash(node tools/save-evidence.js:*)'));
  assert.ok(!sess.permissions.allow.concat(sess.permissions.deny).some((r) => r.startsWith('Write(')));
});

test('doc-tools verifies Pass-only CSV, parses Doc outline & boundaries, extracts Mermaid & verifies post-edit', () => {
  const hdr = CSV_HEADER.join(',');
  const failCsv = [
    hdr,
    '1,Backend Function,Validate login,Step,OK,High,Pass,-,-,Closed,p1,EP',
    '2,Frontend,Validate fail,Step,OK,High,Fail,Err,Chrome,Open,p2,EP',
  ].join('\n');
  const chkFail = checkCsvAllPassed(failCsv);
  assert.equal(chkFail.ok, false);
  assert.equal(chkFail.nonPass.length, 1);

  const okCsv = [
    hdr,
    '1,Backend Function,Validate login,Step,OK,High,Pass,-,-,Closed,p1,EP',
  ].join('\n');
  assert.equal(checkCsvAllPassed(okCsv).ok, true);

  const sampleDoc = [
    'Platform Documentation - PacX',
    'Version: 3.5.0 | Last Updated: 9 October 2026',
    'Version Summary',
    '9 October 2026 | 3.5.0 | Hugo | Updated 3.2.15',
    '4.2 Subscriptions',
    'Subscription rules body.',
    '4.3 Domain renewal',
    'Current renewal workflow.',
    '4.4 Invoices',
    'Invoices section body.',
  ].join('\n');

  const parsed: any = parseDocOutlineAndSection(sampleDoc, '4.3 Domain renewal');
  assert.equal(parsed.latestVersion, '3.5.0');
  assert.equal(parsed.targetHeading?.full, '4.3 Domain renewal');
  assert.equal(parsed.nextHeading?.full, '4.4 Invoices');
  assert.match(parsed.sectionText, /Current renewal workflow/);

  const blocks = extractMermaidBlocks('# Rec\n```mermaid\nflowchart TD\nA-->B\n```\n');
  assert.deepEqual(blocks, ['flowchart TD\nA-->B']);

  const verifiedOk = verifyPostEditDocText({
    docText: sampleDoc.replace('3.5.0', '3.5.1') + 'x'.repeat(200),
    targetHeading: '4.3 Domain renewal',
    nextHeading: '4.4 Invoices',
    expectedVersion: '3.5.1',
  });
  assert.equal(verifiedOk.ok, true);

  const verifiedBroken = verifyPostEditDocText({
    docText: '4.3 Domain renewal\n' + 'x'.repeat(220),
    targetHeading: '4.3 Domain renewal',
    nextHeading: '4.4 Invoices',
    expectedVersion: '3.5.1',
  });
  assert.equal(verifiedBroken.ok, false);
  assert.equal(verifiedBroken.errors.length, 2);
});

test('post-exec-tools builds 0-token report-draft.md and BUG draft skeleton cleanly', () => {
  const pacx = tmpDir('pacx-audit-bug-');
  const rep = path.join(pacx, 'outputs', 'reports', '420');
  const td = path.join(rep, 'orchestrator');
  const qDir = path.join(rep, 'questions');
  const csvDir = path.join(pacx, 'project', 'test-cases');
  fs.mkdirSync(td, { recursive: true });
  fs.mkdirSync(qDir, { recursive: true });
  fs.mkdirSync(csvDir, { recursive: true });

  const hdr = CSV_HEADER.join(',');
  fs.writeFileSync(path.join(csvDir, '420.csv'), [
    hdr,
    '1,Backend Function,Validate login OK,Call GET /v1/auth/me,The API should return 200.,High,Pass,200 OK,API,Closed,1 (1) api.json,API',
    '2,Frontend,Validate checkout error,Submit invalid coupon on checkout,The system should display error banner.,High,Fail,Crash 500 on apply,Chrome (Desktop),Open,2 (1).png,EP',
  ].join('\n'));
  fs.writeFileSync(path.join(td, 'fails.json'), JSON.stringify({ fails: [{ no: 2, title: 'Checkout 500 on coupon', severity: 'High' }] }));
  fs.writeFileSync(path.join(rep, 'review-cases.md'), 'VERDICT: PASS\n');
  fs.writeFileSync(path.join(rep, 'review-results.md'), 'VERDICT: PASS\n');
  fs.writeFileSync(path.join(rep, 'plan.md'), '# Plan\n\n## Depth\n| AC | Valid | Hard |\n| AC1 | 1 | 2 |\n');
  fs.writeFileSync(path.join(rep, 'auth-smoke.json'), JSON.stringify({ overall: 'PASS', results: [{ flow: 'login', site: 'SG', status: 'PASS' }] }));
  fs.writeFileSync(path.join(qDir, 'q1.md'), '- [OPEN] Cases [2]: Confirm coupon error wording\n');

  const auditRes = buildAuditDraft({ id: '420', pacxRoot: pacx, taskDir: td, reportDir: rep });
  assert.ok(fs.existsSync(auditRes.draftFile));
  const auditTxt = fs.readFileSync(auditRes.draftFile, 'utf8');
  assert.match(auditTxt, /Pass: 1 \| Fail: 1/);
  assert.match(auditTxt, /Checkout 500 on coupon/);
  assert.match(auditTxt, /login.*PASS/);
  assert.match(auditTxt, /Confirm coupon error wording/);

  const bugRes = buildBugDraft({ id: '420', caseNo: 2, today: '20261116', site: 'SG', pacxRoot: pacx, taskDir: td, reportDir: rep } as any);
  assert.ok(fs.existsSync(bugRes.bugFile));
  const bugTxt = fs.readFileSync(bugRes.bugFile, 'utf8');
  assert.match(bugTxt, /Case #2/);
  assert.match(bugTxt, /Crash 500 on apply/);
  assert.match(bugTxt, /2 \(1\)\.png/);
});

test('doc-tools markdownToDocHtml & prepareDocPublishBundle render clean Google Docs Rich HTML', () => {
  const pacx = tmpDir('pacx-dochtml-');
  const rep = path.join(pacx, 'outputs', 'reports', '353');
  const td = path.join(rep, 'orchestrator');
  fs.mkdirSync(td, { recursive: true });
  const md = [
    '## 4.5 Security & Password Reset',
    '',
    'Password changes revoke all active refresh tokens.',
    '',
    '| Role | Action | Expected |',
    '|---|---|---|',
    '| Individual | Change password | Other devices signed out |',
    '',
    '- Revokes active tokens cleanly',
  ].join('\n');
  fs.writeFileSync(path.join(rep, 'doc-draft.md'), md);

  const html = markdownToDocHtml(md);
  assert.match(html, /<h2>4\.5 Security &amp; Password Reset<\/h2>/);
  assert.match(html, /<table[^>]*border-collapse:collapse/);
  assert.match(html, /<th[^>]*>Role<\/th>/);
  assert.match(html, /<li>Revokes active tokens cleanly<\/li>/);

  const bundle: any = prepareDocPublishBundle({ id: '353', pacxRoot: pacx, taskDir: td, reportDir: rep } as any);
  assert.ok(fs.existsSync(bundle.htmlFile));
  assert.match(fs.readFileSync(bundle.htmlFile, 'utf8'), /Other devices signed out/);
});

test('morning-playwright parseCrawlTxt extracts PW-SPA Playwright crawl summary rows cleanly', async (t) => {
  const morningPath = 'S:\\JOB\\PACX\\PACX\\tools\\scheduled\\morning-playwright.mjs';
  if (!fs.existsSync(morningPath)) {
    t.skip('Local S:\\JOB\\PACX\\PACX not available on CI runner');
    return;
  }
  const morningUrl = pathToFileURL(morningPath).href;
  const { parseCrawlTxt } = await import(morningUrl);
  const sample = [
    'SITE CRAWL (Staging) generated 2026-11-16 08:30.',
    '## Crawl summary',
    'SG-Storefront | 25 | 25 | 0 | 0 | 0 | 0 | ',
    '',
    '## SPA Playwright check (0 AI tokens, Staging read-only)',
    'Site | Pages rendered | JS/HTTP issues',
    'PW-SPA | SG-Storefront | 15 | 2',
  ].join('\n');
  const parsed = parseCrawlTxt(sample);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.spaRows.length, 1);
  assert.deepEqual(parsed.spaRows[0], { site: 'SG-Storefront', pages: 15, issues: 2 });
});

test('post-exec-tools buildRetestPreContext summarizes fails, CSV retest rows, and regression hits at 0 tokens', () => {
  const pacx = tmpDir('pacx-retestctx-');
  const rep = path.join(pacx, 'outputs', 'reports', '421');
  const td = path.join(rep, 'orchestrator');
  const csvDir = path.join(pacx, 'project', 'test-cases');
  const kbDir = path.join(pacx, 'project', 'knowledge');
  fs.mkdirSync(td, { recursive: true });
  fs.mkdirSync(csvDir, { recursive: true });
  fs.mkdirSync(kbDir, { recursive: true });

  const hdr = CSV_HEADER.join(',');
  fs.writeFileSync(path.join(csvDir, '421.csv'), [
    hdr,
    '1,Frontend,Validate checkout total,Check cart,The system should match.,High,Pass,OK,Chrome,Closed,1.png,EP',
    '2,Frontend,Validate promo coupon,Apply code,The system should deduct.,High,Fail,500 err,Chrome,Ready for Retest,2.png,EP',
  ].join('\n'));
  fs.writeFileSync(path.join(td, 'fails.json'), JSON.stringify({ fails: [{ no: 2, title: 'Promo 500', severity: 'High' }] }));
  fs.writeFileSync(path.join(rep, 'execution.md'), '# Execution\nSource commit: abc1234\n');
  fs.writeFileSync(path.join(kbDir, 'regression-map.md'), '| Area | Flows |\n| promo coupon checkout | cart, purchase |\n');

  const res = buildRetestPreContext({ id: '421', round: 2, requestedCases: [2] as any, pacxRoot: pacx, taskDir: td, reportDir: rep });
  assert.ok(fs.existsSync(res.contextFile));
  const txt = fs.readFileSync(res.contextFile, 'utf8');
  assert.match(txt, /Promo 500/);
  assert.match(txt, /Ready for Retest/);
  assert.match(txt, /Case #2/);
});

test('fastMode routes Claude merge/audit to Sonnet/Haiku, adds cache-reuse + budget flags, and keeps Gemini profiles untouched', () => {
  const prevC = process.env.PACX_BOT_CLAUDE;
  const prevG = process.env.PACX_BOT_GEMINI;
  const prevHome = process.env.PACX_BOT_HOME;
  const isoHome = tmpDir('pacx-ai-home-');
  process.env.PACX_BOT_HOME = isoHome;
  process.env.PACX_BOT_CLAUDE = path.join(BOT_ROOT, 'test', 'fake-claude.cmd');
  process.env.PACX_BOT_GEMINI = path.join(BOT_ROOT, 'test', 'fake-gemini.cmd');
  try {
    const claudeAi = loadAi(BOT_ROOT, ['--profile', 'claude']);
    const fullChain = resolveChain(claudeAi, { key: 'cases-merge', kind: 'casesMerge', browser: false, fastMode: false });
    assert.equal(`${fullChain[0].provider}:${fullChain[0].model}`, 'claude:opus');

    const fastChain = resolveChain(claudeAi, { key: 'cases-merge', kind: 'casesMerge', browser: false, fastMode: true });
    assert.equal(`${fastChain[0].provider}:${fastChain[0].model}`, 'claude:sonnet');

    const fastAudit = resolveChain(claudeAi, { key: 'audit', kind: 'audit', out: 'report.md', browser: false, fastMode: true });
    assert.equal(`${fastAudit[0].provider}:${fastAudit[0].model}`, 'claude:haiku');
    assert.equal(resolveEffort(claudeAi, { kind: 'audit', fastMode: true }), 'low');
    assert.equal(resolveMaxBudgetUsd(claudeAi, { kind: 'casesMerge', fastMode: true }), 2.5);

    const cmd = buildCommand(fastChain[0], { key: 'cases-merge', kind: 'casesMerge', browser: false, fastMode: true }, {
      prompt: 'test',
      sessionSettings: path.join(BOT_ROOT, 'config', 'session-settings.json'),
      mcpEmptyConfig: path.join(BOT_ROOT, 'config', 'mcp-empty.json'),
      effort: resolveEffort(claudeAi, { kind: 'casesMerge', fastMode: true }),
      maxBudgetUsd: resolveMaxBudgetUsd(claudeAi, { kind: 'casesMerge', fastMode: true }),
    });
    assert.ok(cmd.args.includes('--exclude-dynamic-system-prompt-sections'));
    assert.ok(cmd.args.includes('--max-budget-usd'));
    assert.equal(cmd.args[cmd.args.indexOf('--max-budget-usd') + 1], '2.5');

    // Gemini profile stays strictly on Gemini even when fastMode is enabled
    const gemAi = loadAi(BOT_ROOT, ['--profile', 'gemini']);
    const gemFast = resolveChain(gemAi, { key: 'cases-merge', kind: 'casesMerge', browser: false, fastMode: true });
    assert.equal(gemFast[0].provider, 'gemini');
  } finally {
    if (prevHome === undefined) delete process.env.PACX_BOT_HOME; else process.env.PACX_BOT_HOME = prevHome;
    if (prevC === undefined) delete process.env.PACX_BOT_CLAUDE; else process.env.PACX_BOT_CLAUDE = prevC;
    if (prevG === undefined) delete process.env.PACX_BOT_GEMINI; else process.env.PACX_BOT_GEMINI = prevG;
  }
});

test('extractCodeSignatures, runZeroTokenAudit, and runZeroTokenApiLaneParallel run deterministically at 0 tokens', async () => {
  const pacx = tmpDir('pacx-fastexec-');
  const srcDir = path.join(pacx, 'project', 'source', 'pi-ecom-system');
  const rep = path.join(pacx, 'outputs', 'reports', '422');
  const td = path.join(rep, 'orchestrator');
  const csvDir = path.join(pacx, 'project', 'test-cases');
  fs.mkdirSync(path.join(srcDir, 'backend', 'src'), { recursive: true });
  fs.mkdirSync(td, { recursive: true });
  fs.mkdirSync(csvDir, { recursive: true });

  fs.writeFileSync(path.join(srcDir, 'backend', 'src', 'org.routes.ts'), [
    "router.patch('/organizations', checkPermission('customer/setting/edit'), updateOrg);",
    'export async function updateOrg(req, res) { return res.json({ ok: true }); }',
  ].join('\n'));
  const sigs = extractCodeSignatures(srcDir, ['backend/src/org.routes.ts'] as any);
  assert.equal(sigs.length, 1);
  assert.match(sigs[0], /customer\/setting\/edit/);
  assert.match(sigs[0], /export async function updateOrg/);

  fs.writeFileSync(path.join(csvDir, '422.csv'), [
    CSV_HEADER.join(','),
    '1,Backend Function,Validate org patch,Call PATCH /organizations,The API should return 200.,High,Pass,200 OK,API,Closed,1.json,API',
  ].join('\n'));
  fs.writeFileSync(path.join(td, 'fails.json'), JSON.stringify({ fails: [] }));
  fs.writeFileSync(path.join(rep, 'review-results.md'), 'VERDICT: PASS\n');
  const auditRes = runZeroTokenAudit({ id: '422', pacxRoot: pacx, taskDir: td, reportDir: rep, statusFile: path.join(td, 'audit.status') });
  assert.equal(auditRes.status, 'DONE');
  assert.equal(auditRes.proposal, 'PASS');
  assert.match(fs.readFileSync(path.join(rep, 'report.md'), 'utf8'), /Release Gate\*\*: PASS/);

  // Parallel API lane with tiny fake auth-bot CLI
  const fakeAuth = path.join(pacx, 'fake-auth');
  fs.mkdirSync(path.join(fakeAuth, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(fakeAuth, 'dist', 'cli.js'), 'console.log(JSON.stringify({ ok: true })); process.exit(0);\n');
  fs.writeFileSync(path.join(td, 'api-specs.json'), JSON.stringify([
    { no: 1, role: 'corporate', requests: [{ method: 'GET', path: '/v1/a', expect: '200' }] },
    { no: 2, role: 'corporate', requests: [{ method: 'GET', path: '/v1/b', expect: '200' }] },
    { no: 3, role: 'corporate', requests: [{ method: 'GET', path: '/v1/c', expect: '200' }] },
  ]));
  const apiRes = await runZeroTokenApiLaneParallel({
    id: '422', site: 'SG', pacxRoot: pacx, authBotRoot: fakeAuth, taskDir: td, reportDir: rep, apiCases: [1, 2, 3] as any,
    statusFile: path.join(td, 'execute-api.status'), concurrency: 3,
  });
  assert.equal(apiRes.status, 'DONE');
  assert.equal(apiRes.fails.length, 0);
  assert.equal(apiRes.concurrency, 3);
  assert.match(fs.readFileSync(path.join(rep, 'execution-api.md'), 'utf8'), /0-token parallel x3/);
});


