import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  scanGitBranches,
  buildDocChecklist,
  mergeDocPlanState,
} from '../lib/pw/doc-scanner.js';
import { runPlaywrightDocPrep, parseDocOutlineAndSection, docItemSlug, readDocPartialState, readDocDraftFollowups } from '../lib/pw/doc-tools.js';
import { resolveChain } from '../lib/ai.js';

function makeTempGitRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-doc-git-'));
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  const write = (rel, text) => {
    const p = path.join(repo, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  };

  git('init', '-b', 'main');
  git('config', 'user.email', 'qa@example.com');
  git('config', 'user.name', 'QA');

  write('CHANGELOG.md', '# Changelog\n\n# [2.21.0]\n- Initial release\n');
  write('storefront/src/app/dashboard/settings/page.tsx', 'export default function Settings() {}');
  write('backend/src/routes/v1/orders.ts', 'export const ordersRouter = 1;');
  git('add', '.');
  git('commit', '-m', 'chore: baseline 2.21.0', '--date=2026-10-08T10:00:00Z');

  // Post-baseline commit on main (e.g. merged ticket #299)
  write('CHANGELOG.md', '# Changelog\n\n# [2.25.0]\n- i18n Admin Catalog Translation (#299)\n\n# [2.21.0]\n- Initial release\n');
  write('portal/src/pages/catalog/TranslationPage.tsx', 'export default function TranslationPage() {}');
  git('add', '.');
  git('commit', '-m', 'feat(portal): catalog multi-language translation PACX-299', '--date=2026-11-10T10:00:00Z');

  // Branch staging ahead of main
  git('checkout', '-b', 'staging');
  write('storefront/src/app/dashboard/settings/security/page.tsx', 'export default function SecurityPage() {}');
  write('backend/src/routes/v1/auth.ts', 'export function changePassword() {}');
  git('add', '.');
  git('commit', '-m', 'feat(auth): change password and revoke sessions PACX-353', '--date=2026-11-15T10:00:00Z');

  write('storefront/src/app/dashboard/customer-domains/page.tsx', 'export default function CustomerDomains() {}');
  git('add', '.');
  git('commit', '-m', 'feat(renewal): hide renew date when renewal processing PACX-329', '--date=2026-11-16T10:00:00Z');

  return repo;
}

test('scanGitBranches compares main and staging (read-only) and clusters modules cleanly', () => {
  const repo = makeTempGitRepo();
  const res: any = scanGitBranches({
    sourceRepo: repo,
    mainBranch: 'main',
    stagingBranch: 'staging',
    sinceDate: '2026-10-09',
    fetchRemote: false,
  } as any);

  assert.equal(res.mainRef, 'main');
  assert.equal(res.stagingRef, 'staging');
  assert.equal(res.aheadCount, 2, 'staging must have 2 commits ahead of main');
  assert.ok(res.mainRecentCount >= 1, 'must capture post-doc commits already on main');

  const ids = res.clusters.map((c) => c.clusterKey);
  assert.ok(ids.some((k) => /auth|353/i.test(k)), `Expected auth/#353 cluster, got ${ids.join(', ')}`);
  assert.ok(ids.some((k) => /domain|renewal|329/i.test(k)), `Expected domain/renewal/#329 cluster, got ${ids.join(', ')}`);
  assert.ok(ids.some((k) => /i18n|catalog|299|translation/i.test(k)), `Expected translation/#299 main cluster, got ${ids.join(', ')}`);
  assert.ok(res.inventory.storefrontRoutes.some((r) => r.includes('settings/security')), 'must index storefront route paths');
});

test('buildDocChecklist matches clusters against Google Doc headings and staging crawl snapshot', () => {
  const repo = makeTempGitRepo();
  const gitScan = scanGitBranches({
    sourceRepo: repo,
    mainBranch: 'main',
    stagingBranch: 'staging',
    sinceDate: '2026-10-09',
    fetchRemote: false,
  } as any);

  const docText = [
    'Version Summary',
    '3.5.0 9 October 2026 Hugo Previous update',
    '3.1.4 Multi-Language Support',
    'Supported languages on Storefront and Portal.',
    '3.1.5 Account Settings & Security',
    'Users manage their profile settings.',
    '3.2.3 Order List Visibility',
    'Orders table details.',
    '4.3 Domain Renewal',
    'Domain renewal workflow and auto-renewal rules.',
  ].join('\n');

  const stagingCrawl = {
    site: 'SG',
    checkedAt: '2026-11-17T02:00:00Z',
    reachable: true,
    storefront: {
      url: 'https://www.sg.net/pacx/',
      menus: ['Domains', 'Account Settings', 'Security', 'Orders'],
      pages: [
        { path: '/dashboard/settings/security', title: 'Security - Change Password', ok: true },
        { path: '/dashboard/customer-domains', title: 'Customer Domains', ok: true },
      ],
    },
    portal: {
      url: 'https://portal.sg.net/',
      menus: ['Dashboard', 'Catalog', 'Translations'],
      pages: [{ path: '/catalog', title: 'Admin Catalog Translation', ok: true }],
    },
    notes: [],
  };

  const plan = buildDocChecklist({ gitScan, stagingCrawl: stagingCrawl as any, docText, docUrl: 'https://docs.google.com/document/d/DOC/edit' });
  assert.equal(plan.docMeta.latestVersion, '3.5.0');
  assert.ok(plan.items.length >= 3);

  const secItem = plan.items.find((x) => /353|security|password/i.test(`${x.id} ${x.title}`));
  assert.ok(secItem, 'Security/#353 checklist item should exist');
  assert.equal(secItem.docSection, '3.1.5 Account Settings & Security');
  assert.equal(secItem.nextHeading, '3.2.3 Order List Visibility');
  assert.ok(secItem.stagingEvidence.matchedPages.some((p) => p.path.includes('settings/security')));

  const renItem = plan.items.find((x) => /329|renewal/i.test(`${x.id} ${x.title}`));
  assert.ok(renItem, 'Renewal/#329 checklist item should exist');
  assert.equal(renItem.docSection, '4.3 Domain Renewal');
});

test('mergeDocPlanState preserves Hugo checkbox selections, custom notes, and completed items on rescan', () => {
  const prev = {
    items: [
      { id: 'doc:auth:353', checked: false, docSection: '3.1.5 Custom', note: 'Only update Portal behavior', status: 'DONE', lastReport: 'r.md' },
      { id: 'custom:manual-1', custom: true, checked: true, title: 'Custom note item', docSection: '1.1 Intro', status: 'CONFIRMED' },
    ],
  };
  const next = {
    scanId: 'scan-2',
    items: [
      { id: 'doc:auth:353', checked: true, docSection: '3.1.5 Account Settings & Security', title: 'Auth & Security', status: 'PENDING_CONFIRM' },
      { id: 'doc:renewal:329', checked: true, docSection: '4.3 Domain Renewal', title: 'Domain Renewal', status: 'PENDING_CONFIRM' },
    ],
  };

  const merged = mergeDocPlanState(prev, next);
  const auth = merged.items.find((x) => x.id === 'doc:auth:353');
  assert.equal(auth.checked, false, 'Hugo unticked choice must survive rescan');
  assert.equal(auth.docSection, '3.1.5 Custom', 'Hugo edited target section must survive rescan');
  assert.equal(auth.note, 'Only update Portal behavior');
  assert.equal(auth.status, 'DONE');

  const custom = merged.items.find((x) => x.id === 'custom:manual-1');
  assert.ok(custom, 'Hugo manual doc items must survive rescan');
  assert.ok(merged.items.some((x) => x.id === 'doc:renewal:329'));
});

test('runPlaywrightDocPrep supports scan-based Doc items without requiring closed task CSV when explicitScanContext=true', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-doc-prep-scan-'));
  const pacx = path.join(tmp, 'pacx');
  fs.mkdirSync(path.join(pacx, 'config'), { recursive: true });
  fs.writeFileSync(path.join(pacx, 'config', 'links.md'), '| Platform Documentation - PacX (Google Doc) | https://docs.google.com/document/d/TESTDOC123/edit | TESTDOC123 |\n');
  const taskDir = path.join(pacx, 'outputs', 'reports', 'doc-353', 'orchestrator');
  const reportDir = path.join(pacx, 'outputs', 'reports', 'doc-353');
  const statusFile = path.join(taskDir, 'doc-prep.status');
  fs.mkdirSync(taskDir, { recursive: true });

  const out = await runPlaywrightDocPrep({
    id: 'doc-353',
    scope: '3.1.5 Account Settings & Security',
    pacxRoot: pacx,
    taskDir,
    reportDir,
    statusFile,
    allowMissingCsv: true,
    preloadedDocText: 'Version Summary\n3.5.0\n3.1.5 Account Settings & Security\nOld content\n3.2.3 Next Heading\n',
    scanContext: {
      sourceSummary: 'staging ahead of main: feat(auth): password change & session revocation',
      stagingSummary: 'Verified /dashboard/settings/security visible on https://www.sg.net/pacx/',
      note: 'Highlight session revocation on Storefront',
    },
  } as any);

  assert.equal(out.status, 'DONE');
  const ctx = fs.readFileSync(path.join(taskDir, 'doc-context.md'), 'utf8');
  assert.match(ctx, /staging ahead of main/i);
  assert.match(ctx, /WITHOUT inline \[NEEDS VERIFICATION\] tags/i);
  assert.match(ctx, /Highlight session revocation on Storefront/);
  assert.equal(fs.readFileSync(statusFile, 'utf8').trim(), 'DONE');
});

test('dashboard exposes Xác nhận Doc tab, docPlan state, and action endpoints', () => {
  const ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  const dash = fs.readFileSync(path.join(ROOT, 'lib', 'dashboard.ts'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'lib', 'web-src', 'app.ts'), 'utf8');
  const botMjs = fs.readFileSync(path.join(ROOT, 'bot.ts'), 'utf8');
  assert.match(dash, /\['doc-plan',\s*'Xác nhận Doc'/);
  assert.match(dash, /id="sec-doc-plan"/);
  assert.match(dash, /docPlan:/);
  assert.match(appJs, /var\s+SECTIONS\s*=\s*\[[^\]]*'doc-plan'[^\]]*\]/);
  assert.match(appJs, /'doc-plan':\s*renderDocPlan/);
  assert.match(appJs, /id="btnDocConfirm"/);
  assert.match(botMjs, /o\.action === 'doc-scan'/);
  assert.match(botMjs, /o\.action === 'doc-confirm'/);
});

test('parseDocOutlineAndSection skips space-padded TOC lines and Version Summary duplicates to extract real body', () => {
  const doc = [
    'Version: 3.5.0',
    '3.2.11. Advanced Payment Options & Admin Order Management        133',
    '3.2.12. Promotion Page Management        136',
    'Version Summary',
    '3.2.11. Advanced Payment Options & Admin Order Management',
    '3.2.12. Promotion Page Management',
    '3.2.11. Advanced Payment Options & Admin Order Management',
    'Reviewed payment workflow body paragraph.',
    '3.2.11.1. Payment Option Configuration',
    'Existing rule for Buyer User Types.',
    '3.2.12. Promotion Page Management',
    'Next sibling section body.',
  ].join('\n');

  const out: any = parseDocOutlineAndSection(doc, '3.2.11. Advanced Payment Options & Admin Order Management        133');
  assert.equal(out.targetHeading.full, '3.2.11. Advanced Payment Options & Admin Order Management');
  assert.equal(out.nextHeading.full, '3.2.12. Promotion Page Management');
  assert.match(out.sectionText, /Reviewed payment workflow body paragraph/);
  assert.match(out.sectionText, /Existing rule for Buyer User Types/);
  assert.equal(out.headings.filter((h) => h.num === '3.2.11').length, 1);
});

test('doc-plan exposes AI module controls, merge/replace mode, and resolveChain honors per-item aiSpec', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const appJs = fs.readFileSync(path.join(root, 'lib', 'web-src', 'app.ts'), 'utf8');
  const botMjs = fs.readFileSync(path.join(root, 'bot.ts'), 'utf8');
  const dashMjs = fs.readFileSync(path.join(root, 'lib', 'dashboard.ts'), 'utf8');

  assert.doesNotMatch(appJs, /id="docAiProfile"/);
  assert.doesNotMatch(appJs, /id="docAiDraftSel"/);
  assert.doesNotMatch(appJs, /id="docAiPublishSel"/);
  assert.doesNotMatch(appJs, /class="doc-ai-sel"/);
  assert.match(dashMjs, /kind:\s*'doc'.*legacyOnly:\s*true/);
  assert.match(appJs, /class="doc-mode-sel"/);
  assert.match(appJs, /data-docclr=/);
  assert.match(botMjs, /function buildDocHugoInstructions/);
  assert.match(botMjs, /Edit mode CONFIRMED BY HUGO/);
  assert.match(botMjs, /sub === 'clear-error'/);

  const mockAi = {
    flags: {},
    local: { assign: { docDraft: 'claude:opus', docPublish: 'claude:opus' } },
    profile: { assign: { docDraft: 'claude:sonnet', docPublish: 'claude:opus' } },
    geminiKinds: ['docDraft'],
    providers: {
      claude: { type: 'claude', bin: process.execPath, defaultModel: 'sonnet' },
      gemini: { type: 'gemini', bin: process.execPath, defaultModel: 'gemini-2.5-flash', canWrite: true },
    },
  };
  const draftOverride = resolveChain(mockAi, { key: 'doc-draft-1', kind: 'docDraft', browser: false, aiSpec: 'gemini:gemini-2.5-flash' });
  assert.deepEqual(draftOverride.map((a) => `${a.provider}:${a.model}`), ['gemini:gemini-2.5-flash']);

  const pubBlockedGem = resolveChain(mockAi, { key: 'doc-publish-1', kind: 'docPublish', browser: true, aiSpec: 'gemini:gemini-2.5-flash' });
  assert.equal(pubBlockedGem[0].provider, 'claude');

  const tmpPacx = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-doc-resume-'));
  const slug = docItemSlug({ id: 'doc:orders-checkout' });
  assert.equal(slug, 'doc-orders-checkout');
  const repDir = path.join(tmpPacx, 'outputs', 'reports', slug);
  fs.mkdirSync(repDir, { recursive: true });
  fs.writeFileSync(path.join(repDir, 'doc-draft.md'), '# Draft');
  fs.writeFileSync(path.join(repDir, 'doc-report.md'), [
    '# Report',
    '## Phase 2 live publish',
    '- STATUS: PARTIAL',
    '- Done in the live Doc: Edit 1',
    '- Not done: Edit 2-5, Version Summary, Cover, TOC',
  ].join('\n'));
  const ps = readDocPartialState(tmpPacx, slug);
  assert.equal(ps.hasDraft, true);
  assert.equal(ps.hasPartialPublish, true);
  assert.match(ps.partialNote, /Edit 2-5/);

  const settings = JSON.parse(fs.readFileSync(path.join(root, 'config', 'session-settings.json'), 'utf8'));
  assert.ok(settings.permissions.allow.includes('mcp__claude-in-chrome__browser_batch'));
  assert.match(appJs, /data-docresume=/);
  assert.match(botMjs, /--resume/);
});

test('doc-plan hides DONE items from default active tab, removes inline [NEEDS VERIFICATION], and exposes followup checkboxes', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const appJs = fs.readFileSync(path.join(root, 'lib', 'web-src', 'app.ts'), 'utf8');
  const botMjs = fs.readFileSync(path.join(root, 'bot.ts'), 'utf8');
  const docDraftPrompt = fs.readFileSync(path.join(root, 'prompts', 'doc-draft.md'), 'utf8');

  // Prompt instructs clean prose without [NEEDS VERIFICATION] tags inside Google Doc copy
  assert.match(docDraftPrompt, /NEVER insert `\[NEEDS VERIFICATION\]`/i);
  assert.match(docDraftPrompt, /pendingChecks/);

  // Dashboard defaults to pending (excludes DONE) and separates DONE into Đã xong tab with accurate counts
  assert.match(appJs, /var\s+docFilter\s*=\s*\{\s*tab:\s*'pending'/);
  assert.match(appJs, /data-docflt="done"/);
  assert.match(appJs, /var\s+activeItems\s*=\s*items\.filter/);
  assert.doesNotMatch(appJs, /đánh dấu \[NEEDS VERIFICATION\]/);
  assert.match(appJs, /class="doc-fchk"/);
  assert.match(appJs, /data-docfgo=/);
  assert.match(botMjs, /sub === 'toggle-followup'/);
  assert.match(botMjs, /--followup/);

  const tmpPacx = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-doc-followups-'));
  try {
    const slug = 'doc-orders-checkout';
    const orchDir = path.join(tmpPacx, 'outputs', 'reports', slug, 'orchestrator');
    const repDir = path.join(tmpPacx, 'outputs', 'reports', slug);
    fs.mkdirSync(orchDir, { recursive: true });
    fs.writeFileSync(path.join(orchDir, 'doc-draft.json'), JSON.stringify({
      newVersion: '3.6.0',
      pendingChecks: [
        { id: 'chk-billing', title: 'Confirm XInvoice billing table UI labels', detail: 'Check Portal Settings', source: 'xinvoice.route.ts' },
      ],
    }));
    fs.writeFileSync(path.join(repDir, 'doc-report.md'), [
      '## Open Checks for QA',
      '- Verify webhook retry backoff on staging',
      '',
      '## Staging checks needed (SG)',
      '1. Confirm Admin Portal User Type payment save refusal',
    ].join('\n'));

    const first: any[] = readDocDraftFollowups(tmpPacx, slug, { followups: [{ id: 'chk-billing', checked: true }] } as any);
    assert.equal(first.length, 3);
    assert.equal(first[0].id, 'chk-billing');
    assert.equal(first[0].checked, true);
    assert.equal(first[1].title, 'Verify webhook retry backoff on staging');
    assert.equal(first[1].checked, false);
    assert.equal(first[2].title, 'Confirm Admin Portal User Type payment save refusal');
  } finally {
    fs.rmSync(tmpPacx, { recursive: true, force: true });
  }
});
