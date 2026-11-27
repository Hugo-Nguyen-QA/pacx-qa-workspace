import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  extractCardTaskIds,
  classifyCardPriority,
  parseTaskIndex,
  parseSheetTabsFromHtml,
  findMatchingSheetTab,
  extractSheetRetestCases,
  buildScanPlan,
  fetchCardsFromTrelloBot,
  runPlaywrightScan,
} from '../lib/pw/scan.js';
import { parseLinksMd, resolveFallbackChromeProfileDirs } from '../lib/pw/browser.js';
import { classifyCliStderrRetry } from '../lib/ai.js';
import { formatCardMd, runPlaywrightPlanIntake } from '../lib/pw/plan-intake.js';
import {
  formatTsvForPaste,
  detectSheetLayout,
  parseTestCaseRows,
  sheetTabHasExecutedRows,
  mergeUniqueSheetRows,
  buildFailureRows,
  formatDdMonth,
  classifyGoogleAccessState,
  handleGoogleAutomationError,
} from '../lib/pw/sheet.js';
import {
  formatMinorIssueTabName,
  flattenLocaleKeys,
  extractPlaceholders,
  dedupeMinorIssues,
  issuesToSheetRows,
  scanProjectStaticIssues,
  scanBackendDuplicateRoutes,
  discoverStorefrontRoutesFromSource,
  discoverPortalRoutesFromSource,
  collectRegressionIssuesFromDocs,
} from '../lib/pw/minor-issues.js';
import {
  mergeFailsFiles,
  parseExecutionSummaryMd,
  buildCloseOutArtifacts,
  buildPublishRowUpdates,
} from '../lib/pw/drive.js';
import {
  hasTaskPlaywrightSpec,
  findScriptedTaskCaseNos,
  buildCasesGrep,
  parsePlaywrightJsonReport,
  runZeroTokenPreRunCheck,
} from '../lib/pw/execute-sf.js';
import {
  findGapCaseNosFromCsv,
  findRemainingCaseNosFromCsv,
  runZeroTokenReviewResults,
  updateTaskIndexMarkdown,
  runZeroTokenStateMerge,
  runZeroTokenApiLane,
} from '../lib/pw/post-exec-tools.js';
import {
  extractApiSpecsFromCsv,
  buildPlaywrightDraftSpec,
  matchVerifiedFlowRecipe,
  buildVerifiedSmokeSpec,
  extractSourceUiContract,
  hasAuthoredTaskSpec,
  writeTaskScaffoldFiles,
} from '../lib/pw/spec-scaffold.js';

function makeTmpDir(prefix = 'pacx-pw-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('parseLinksMd reads custom links.md URLs and IDs', () => {
  const dir = makeTmpDir();
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'links.md'), [
    '- Sheet: https://docs.google.com/spreadsheets/d/SHEET12345/edit#gid=0',
    '- Drive: https://drive.google.com/drive/folders/DRIVE67890',
    '- Doc: https://docs.google.com/document/d/DOC99999/edit',
    '- Trello: https://trello.com/b/BOARD11111/pacx-bms',
  ].join('\n'));
  const links = parseLinksMd(dir);
  assert.equal(links.sheetId, 'SHEET12345');
  assert.equal(links.driveFolderId, 'DRIVE67890');
  assert.equal(links.docId, 'DOC99999');
  assert.equal(links.trelloBoardId, 'BOARD11111');
});

test('extractCardTaskIds extracts #ID, PACX-ID, and card idShort', () => {
  assert.deepEqual(
    extractCardTaskIds({ name: '[PACX] #353 Domain Renewal Fix', idShort: 353 }),
    ['353']
  );
  assert.deepEqual(
    extractCardTaskIds({ name: '[PACX] PACX_346 Permissions', idShort: 999 }),
    ['346', '999']
  );
});

test('parseTaskIndex categorizes resume, retest, and skip states accurately', () => {
  const md = [
    '| Task ID | Feature | Site | State | Summary |',
    '|---|---|---|---|---|',
    '| #353 | Domain Renewal | SG | INTERNAL_QA | 0 cases |',
    '| #346 | Org Permissions | SG, MY | WAITING_FOR_FIX (bug 1) | 20 Pass, 1 Fail |',
    '| #350 | Checkout | SG | GATE 5 | 10 Pass |',
    '| #307 | Auth | SG | CLOSED (2026-11-10) | 12 Pass |',
    '| minor-issue | Misc UI | SG | TESTING | 3 cases |',
  ].join('\n');
  const rows: any[] = parseTaskIndex(md);
  assert.equal(rows.length, 5);
  assert.equal(rows.find((r) => r.id === '353')?.kind, 'resume');
  assert.equal(rows.find((r) => r.id === '346')?.kind, 'retest');
  assert.equal(rows.find((r) => r.id === '350')?.kind, 'skip');
  assert.equal(rows.find((r) => r.id === '307')?.kind, 'skip');
  assert.equal(rows.find((r) => r.id === 'minor-issue')?.kind, 'resume');
});

test('parseSheetTabsFromHtml and findMatchingSheetTab match #ID and skip failure tabs', () => {
  const html = String.raw`\\"111\\",[{\\"1\\":[[0,0,\\"Template\\"]}] \\"222\\",[{\\"1\\":[[0,0,\\"#346\\"]}] \\"333\\",[{\\"1\\":[[0,0,\\"#346 - Lỗi R0\\"]}]`;
  const tabs: any[] = parseSheetTabsFromHtml(html);
  assert.deepEqual(tabs, [
    { gid: '111', name: 'Template' },
    { gid: '222', name: '#346' },
    { gid: '333', name: '#346 - Lỗi R0' },
  ]);
  assert.equal(findMatchingSheetTab(tabs, '346')?.gid, '222');
  assert.equal(findMatchingSheetTab([{ gid: '444', name: '#353 - Lỗi R1' }] as any, '353'), null);
});

test('extractSheetRetestCases detects Ready for Retest case numbers only', () => {
  const csv = [
    'Task,#346,,,,,,,,Summary,,',
    'No.,Process Name,Test Description,Test Scenario,Expected Result,Severity,Result Test,Actual Result,Browser/Device,Status,Proof,Note',
    '1,Auth,Valid login,Step,OK,High,Pass,OK,Chrome,Verified,p1,',
    '2,Auth,Locked account,Step,Err,Medium,Fail,Wrong msg,Chrome,Ready for Retest,p2,',
    '3,Auth,Expired token,Step,401,Low,Fail,500,Chrome,Open,p3,',
    '4,Auth,SSO login,Step,OK,High,Fail,Timeout,Chrome,Ready for Retest,p4,',
  ].join('\n');
  assert.deepEqual(extractSheetRetestCases(csv), [2, 4]);
});

test('buildScanPlan respects Gate 1 Internal QA, dismissed tasks, invalid known ids, and retests', async () => {
  const indexRows: any[] = [
    { id: '353', rawState: 'INTERNAL_QA', kind: 'resume' },
    { id: '346', rawState: 'WAITING_FOR_FIX', kind: 'retest' },
    { id: '354', rawState: 'INTERNAL_QA', kind: 'resume' },
    { id: '307', rawState: 'CLOSED', kind: 'skip' },
  ];
  const cards: any[] = [
    { name: '[PACX] #353 Renewal', url: 'https://trello.com/c/a/353-r', listName: 'Internal QA' },
    { name: '[PACX] #346 Perms', url: 'https://trello.com/c/b/346-p', listName: 'Internal QA' },
    { name: '[PACX] #354 SEO', url: 'https://trello.com/c/c/354-s', listName: 'Done Development' },
  ];
  const plan: any = await buildScanPlan({
    indexRows,
    knownTasks: [{ id: undefined, stage: 'BLOCKED' }, { id: '355', stage: 'WAITING_FOR_FIX' }] as any,
    cards,
    dismissedIds: new Set(['355']),
    checkRetestCases: async (id) => (id === '346' ? [5, 8] : []),
  });
  assert.deepEqual(plan.resume.map((x) => x.id), ['353']);
  assert.deepEqual(plan.retest, [{ id: '346', cases: [5, 8], reason: 'Ready for Retest: 5, 8' }]);
  assert.ok(plan.skip.some((s) => s.id === '354' && /Done Development/.test(s.reason)));
  assert.ok(plan.skip.some((s) => s.id === '355' && /dismissed/.test(s.reason)));
  assert.ok(plan.skip.some((s) => s.id === 'undefined' && /no valid id/.test(s.reason)));

  const flexPlan: any = await buildScanPlan({
    indexRows: [
      { id: '360', rawState: 'INTERNAL_QA', kind: 'resume' },
      { id: '361', rawState: 'WAITING_FOR_FIX', kind: 'retest' },
      { id: '354', rawState: 'INTERNAL_QA', kind: 'resume' },
    ] as any,
    cards: [
      { name: '[PACX] #360 Active Dev', url: 'https://trello.com/c/d/360-d', listName: 'In Progress' },
      { name: '[PACX] #361 Fixing', url: 'https://trello.com/c/e/361-f', listName: 'In Progress' },
      { name: '[PACX] #354 SEO', url: 'https://trello.com/c/c/354-s', listName: 'Done Development' },
    ] as any,
    checkRetestCases: async (id) => (id === '361' ? [2] : []),
  });
  assert.deepEqual(flexPlan.resume, []);
  assert.deepEqual(flexPlan.retest, []);
  assert.ok(flexPlan.skip.some((s) => s.id === '360' && /In Progress/.test(s.reason)));

  const flexAllowed: any = await buildScanPlan({
    indexRows: [
      { id: '360', rawState: 'INTERNAL_QA', kind: 'resume' },
      { id: '361', rawState: 'WAITING_FOR_FIX', kind: 'retest' },
      { id: '354', rawState: 'INTERNAL_QA', kind: 'resume' },
    ] as any,
    cards: [
      { name: '[PACX] #360 Active Dev', url: 'https://trello.com/c/d/360-d', listName: 'In Progress' },
      { name: '[PACX] #361 Fixing', url: 'https://trello.com/c/e/361-f', listName: 'In Progress' },
      { name: '[PACX] #354 SEO', url: 'https://trello.com/c/c/354-s', listName: 'Done Development' },
    ] as any,
    checkRetestCases: async (id) => (id === '361' ? [2] : []),
    allowInProgress: true,
  });
  assert.deepEqual(flexAllowed.resume.map((x) => x.id), ['360']);
  assert.deepEqual(flexAllowed.retest, [{ id: '361', cases: [2], reason: 'Ready for Retest: 2' }]);
  assert.ok(flexAllowed.skip.some((s) => s.id === '354' && /Done Development/.test(s.reason)));
});

test('formatCardMd formats card details cleanly', () => {
  const md = formatCardMd({
    id: '353',
    listName: 'Internal QA',
    card: {
      id: 'c1',
      idShort: 353,
      name: '[PACX] Renewal Notice',
      url: 'https://trello.com/c/xyz/353',
      desc: 'Test domain expiry notices.',
      checklists: [{ name: 'AC', checkItems: [{ name: 'Banner shows', state: 'complete' }, { name: 'Email sent', state: 'incomplete' }] }],
    },
  });
  assert.match(md, /# Card #353: \[PACX\] Renewal Notice/);
  assert.match(md, /\*\*List\*\*: Internal QA/);
  assert.match(md, /- \[x\] Banner shows/);
  assert.match(md, /- \[ \] Email sent/);
});

test('sheet helpers format TSV, parse CSV rows, and build failure tab rows', () => {
  assert.equal(formatTsvForPaste([['1', 'hello\nworld', 'a\tb']] as any), '1\t"hello\nworld"\t"a\tb"');
  const csv = [
    'No.,Process Name,Test Description,Test Scenario,Expected Result,Severity,Result Test,Actual Result,Browser/Device,Status,Proof,Note',
    '1,Cart,Add item,Click add,In cart,High,Pass,OK,Chrome,Done,url1,Good',
    '2,Cart,Remove item,Click remove,Empty,High,Fail,Still there,Chrome,Open,url2,Broken',
  ].join('\n');
  const parsed = parseTestCaseRows(csv);
  assert.equal(parsed.dataRows.length, 2);
  assert.deepEqual(detectSheetLayout([
    'Project Name/Module,,,Trello ID',
    '[PACX] X,,,#307',
    '',
    ',Create',
    'Name,Hugo',
    'Date,29-Sep',
    ',,,,,,,,,Pass,0',
    ',,,,,,,,,Fail,0',
    ',,,,,,,,,N/A,0',
    'No.,Process Name,Test Description,Test Scenario,Expected Result,Severity,Result Test,Actual Result,Browser/Device,Status,Proof,Note',
    'No.,Process Name,Test Description,Test Scenario,Expected Result,Severity,Result Test,Actual Result,Browser/Device,Status,Proof,Note',
    '1,Auth,Validate,Step,OK,High,Pending,-,-,Open,-,',
  ].join('\n')), { headerRow: 10, dataStartRow: 11 });
  const deduped = parseTestCaseRows([
    'Project Name/Module,,,Trello ID',
    ...Array(8).fill(''),
    'No.,Process Name,Test Description,Test Scenario,Expected Result,Severity,Result Test,Actual Result,Browser/Device,Status,Proof,Note',
    'No.,Process Name,Test Description,Test Scenario,Expected Result,Severity,Result Test,Actual Result,Browser/Device,Status,Proof,Note',
    '1,Auth,Validate,Step,OK,High,Pending,-,-,Open,-,',
  ].join('\n'));
  assert.equal(deduped.dataRows.length, 1);
  assert.equal(deduped.dataRows[0][0], '1');
  const fails = buildFailureRows({ sourceCsvText: csv, failNos: [2] as any, roundLabel: 'R0' });
  assert.equal(fails.length, 1);
  assert.equal(fails[0][0], '2');
  assert.equal(fails[0][6], 'Fail');
  assert.equal(fails[0][11], 'Lỗi R0 - Broken');
  assert.match(formatDdMonth(new Date('2026-11-16T05:00:00Z')), /^\d{1,2}-[A-Z][a-z]{2}$/);
});

test('drive helpers merge fails, parse execution summary, and build close-out manifest', () => {
  const pacx = makeTmpDir('pacx-close-');
  const taskDir = path.join(pacx, 'outputs', 'reports', '346', 'orchestrator');
  const reportDir = path.join(pacx, 'outputs', 'reports', '346');
  const evDir = path.join(pacx, 'outputs', 'evidence', '346');
  const csDir = path.join(pacx, 'project', 'test-cases');
  fs.mkdirSync(taskDir, { recursive: true });
  fs.mkdirSync(evDir, { recursive: true });
  fs.mkdirSync(csDir, { recursive: true });

  fs.writeFileSync(path.join(taskDir, 'fails-sf.json'), JSON.stringify({ fails: [{ no: 4, title: 'SF fail' }] }));
  fs.writeFileSync(path.join(taskDir, 'fails-api.json'), JSON.stringify({ fails: [{ no: 2, title: 'API fail' }, { no: 4, title: 'dup' }] }));
  const merged = mergeFailsFiles({ taskDir, taskId: '346' });
  assert.deepEqual(merged.fails.map((f) => f.no), [2, 4]);

  const parsedMd = parseExecutionSummaryMd([
    '| No | Result | Actual Result | URL | Evidence | Note |',
    '|---|---|---|---|---|---|',
    '| 4 | Pass | Rendered OK | /home | 04 (1).png | Playwright lane |',
    '| 5 | Fail | 500 error | /api | 05 (1) api.json | Server fail |',
  ].join('\n'));
  assert.equal(parsedMd['4'].result, 'Pass');
  assert.equal(parsedMd['4'].evidence, '04 (1).png');
  assert.equal(parsedMd['5'].result, 'Fail');

  fs.writeFileSync(path.join(reportDir, 'report.md'), '# Report\n\n## Release Gate: PASS\n');
  fs.writeFileSync(path.join(csDir, '346.csv'), [
    'No.,Process Name,Test Description,Test Scenario,Expected Result,Severity,Result Test,Actual Result,Browser/Device,Status,Proof,Note',
    '1,Auth,Login,Steps,OK,High,Pass,OK,Chrome,Done,01 (1).png,',
  ].join('\n'));
  fs.writeFileSync(path.join(evDir, '01 (1).png'), 'png');
  fs.writeFileSync(path.join(evDir, '02 (local).png'), 'png');

  const artNoLocal = buildCloseOutArtifacts({
    id: '346',
    pacxRoot: pacx,
    reportDir,
    driveFiles: [{ name: '01 (1).png', url: 'https://drive.google.com/file/d/abc/view' }] as any,
    includeLocalEvidence: false,
  });
  assert.deepEqual(artNoLocal.proofGaps, []);
  const lines = artNoLocal.manifestText.trim().split(/\r?\n/);
  assert.ok(lines.includes('outputs/reports/346/'));
  assert.ok(lines.includes('outputs/evidence/346/01 (1).png'));
  assert.ok(!lines.includes('outputs/evidence/346/02 (local).png'));
});

test('execute-sf detects task specs and parses Playwright JSON report', () => {
  const pacx = makeTmpDir('pacx-sf-');
  assert.equal(hasTaskPlaywrightSpec(pacx, '353'), false);
  fs.mkdirSync(path.join(pacx, 'tools', 'pipeline', 'qa-repo', 'tests', 'tasks', '353'), { recursive: true });
  fs.writeFileSync(path.join(pacx, 'tools', 'run-task-spec.js'), '// stub');
  fs.writeFileSync(path.join(pacx, 'tools', 'pipeline', 'qa-repo', 'tests', 'tasks', '353', 'domain.spec.ts'), '// spec');
  assert.equal(hasTaskPlaywrightSpec(pacx, '353'), true);

  const report = {
    suites: [{
      title: 'Renewal',
      specs: [
        {
          title: 'TC #3 checks notice banner',
          tests: [{ status: 'expected', results: [{ status: 'passed', annotations: [{ type: 'evidence', description: '03 (1).png' }] }] }],
        },
        {
          title: 'TC #7 fails on expired card',
          tests: [{ status: 'unexpected', results: [{ status: 'failed', error: { message: '\u001b[31mTimeout\u001b[0m' } }] }],
        },
      ],
    }],
  };
  const parsed: any = parsePlaywrightJsonReport(report, [3, 7] as any);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].result, 'Pass');
  assert.equal(parsed.rows[0].evidence, '03 (1).png');
  assert.equal(parsed.fails.length, 1);
  assert.equal(parsed.fails[0].no, 7);
});

test('config/bot.json disables automatic AI resume on watch startup by default', () => {
  const cfg = JSON.parse(fs.readFileSync(new URL('../config/bot.json', import.meta.url), 'utf8'));
  assert.equal(cfg.watch.autoResumeAi, false);
  assert.equal(cfg.watch.autoRetestAi, false);
  assert.equal(cfg.playwrightScripts.enabled, true);
});

test('runPlaywrightPlanIntake writes 0-token artifacts when cardData is preloaded without browser', async () => {
  const dir = makeTmpDir('pacx-intake-');
  const taskDir = path.join(dir, 'state', '346');
  const reportDir = path.join(dir, 'outputs', 'reports', '346');
  const statusFile = path.join(taskDir, 'plan-intake.status');
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'links.md'), '- Trello: https://trello.com/b/BOARD1/pacx-bms\n');
  const res: any = await runPlaywrightPlanIntake({
    id: '346',
    pacxRoot: dir,
    taskDir,
    reportDir,
    statusFile,
    cardData: {
      id: 'c346',
      idShort: 20,
      name: '[PACX] #346 Read customer permissions per organization',
      url: 'https://trello.com/c/abc/20-pacx-346',
      desc: 'Test org permissions',
      checklists: [{ name: 'To Do', checkItems: [{ name: 'API ready', state: 'complete' }] }],
    },
  });
  assert.equal(res.status, 'DONE');
  assert.equal(res.gate1Passed, true);
  assert.equal(fs.readFileSync(statusFile, 'utf8').trim(), 'DONE');
  assert.match(fs.readFileSync(res.cardFile, 'utf8'), /# Card #346: \[PACX\] #346/);
  assert.ok(fs.existsSync(res.gitContextFile));
  assert.ok(fs.existsSync(res.contextPackFile));
});

test('findScriptedTaskCaseNos and buildCasesGrep discover scripted Playwright cases for retest', () => {
  const dir = makeTmpDir('pacx-specscan-');
  const specDir = path.join(dir, 'tools', 'pipeline', 'qa-repo', 'tests', 'tasks', '353');
  fs.mkdirSync(specDir, { recursive: true });
  fs.mkdirSync(path.join(dir, 'tools'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tools', 'run-task-spec.js'), '// stub\n');
  fs.writeFileSync(
    path.join(specDir, '353.spec.ts'),
    [
      'test(`TC23 SG Dialog check`, async () => {});',
      'test("TC #7 MY Reset password", async () => {});',
      'test(\'case #15 MY Wrong old pw\', async () => {});',
    ].join('\n')
  );
  assert.equal(hasTaskPlaywrightSpec(dir, '353'), true);
  assert.deepEqual(findScriptedTaskCaseNos(dir, '353'), [7, 15, 23]);
  assert.equal(buildCasesGrep([23, 7, 23] as any), '\\b(?:TC|case)\\s*#?(?:23|7)\\b');
});

test('runZeroTokenPreRunCheck writes pre-run-check report with 0 tokens', async () => {
  const dir = makeTmpDir('pacx-prerun-');
  const reportDir = path.join(dir, 'outputs', 'reports', '353');
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({ status: 200 })) as any;
  try {
    const res: any = await runZeroTokenPreRunCheck({ id: '353', site: 'SG', pacxRoot: dir, reportDir });
    assert.equal(res.stagingUp, true);
    assert.equal(res.staging.SG.status, 200);
    assert.ok(fs.existsSync(res.jsonFile));
    assert.ok(fs.existsSync(res.mdFile));
    assert.match(fs.readFileSync(res.mdFile, 'utf8'), /Staging reachable: YES/);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('dashboard UI consolidates Smoke and Regression inside #smoke without repeating in #auth or #trello', () => {
  const appJs = fs.readFileSync(new URL('../lib/web-src/app.ts', import.meta.url), 'utf8');
  assert.match(appJs, /kpi\('Smoke & Hồi quy'/);
  assert.doesNotMatch(appJs, /card\('Smoke theo commit gần nhất'/);
  const authSec = appJs.slice(appJs.indexOf('function renderAuth()'), appJs.indexOf('function renderTrello()'));
  assert.doesNotMatch(authSec, /'Smoke 4 site'|'Hồi quy 4 site'/);
  const trelloSec = appJs.slice(appJs.indexOf('function renderTrello()'), appJs.indexOf('function renderEvents()'));
  assert.doesNotMatch(trelloSec, /commitRuns\(|'Smoke theo commit'|'Smoke nhanh \+ regression/);
});

function csvLine(cells) {
  return cells.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',');
}

test('findGapCaseNosFromCsv and findRemainingCaseNosFromCsv parse CSV case numbers cleanly', () => {
  const csv = [
    csvLine(['No', 'Process', 'Description', 'Steps', 'Expected Result', 'Severity', 'Result', 'Actual Result', 'Browser/Device', 'Status', 'Note']),
    csvLine(['1', 'Cart', 'Add', '1', 'OK', '', 'Pending', '', '', '', 'Retest round 2 gap case']),
    csvLine(['2', 'Cart', 'Remove', '1', 'OK', '', 'Pass', 'OK', 'Chrome', 'Tested', 'Normal']),
    csvLine(['3', 'Cart', 'Pay', '1', 'OK', '', 'Pending', '', '', '', 'Approved Retest round 2 gap case']),
  ].join('\n');
  assert.deepEqual(findGapCaseNosFromCsv(csv, 2), [1, 3]);
  assert.deepEqual(findRemainingCaseNosFromCsv(csv, [1, 3] as any), [2]);
});

test('runZeroTokenReviewResults returns PASS on compliant CSV/fails/evidence and FAIL on mismatches', () => {
  const dir = makeTmpDir('pacx-rev-');
  const td = path.join(dir, 'task');
  const rep = path.join(dir, 'outputs', 'reports', '501');
  const csvDir = path.join(dir, 'project', 'test-cases');
  const toolsDir = path.join(dir, 'tools');
  fs.mkdirSync(td, { recursive: true });
  fs.mkdirSync(rep, { recursive: true });
  fs.mkdirSync(csvDir, { recursive: true });
  fs.mkdirSync(toolsDir, { recursive: true });

  fs.writeFileSync(path.join(toolsDir, 'check-evidence.js'), 'process.exit(0);\n');
  fs.writeFileSync(path.join(rep, 'execution.md'), '# Exec\nEV-20: test data restored cleanly.\n');
  const header = csvLine(['No', 'Process', 'Description', 'Steps', 'Expected Result', 'Severity', 'Result', 'Actual Result', 'Browser/Device', 'Status', 'Note']);
  fs.writeFileSync(path.join(csvDir, '501.csv'), [
    header,
    csvLine(['1', 'Login', 'OK', '1', 'OK', '', 'Pass', 'Logged in', 'Playwright', 'Done', '']),
    csvLine(['2', 'Pay', 'Bad', '1', 'Fail cleanly', 'High', 'Fail', '500 error', 'Chrome', 'Open', '']),
  ].join('\n'));
  fs.writeFileSync(path.join(td, 'fails.json'), JSON.stringify({ fails: [{ no: 2, title: '500', severity: 'High' }] }));

  const st1 = path.join(td, 'review-results.status');
  const passRes = runZeroTokenReviewResults({ id: '501', pacxRoot: dir, taskDir: td, reportDir: rep, statusFile: st1 });
  assert.equal(passRes.verdict, 'PASS');
  assert.equal(fs.readFileSync(st1, 'utf8').trim(), 'DONE');
  assert.match(fs.readFileSync(path.join(rep, 'review-results.md'), 'utf8'), /^\s*VERDICT:\s*PASS/i);

  // Pass row incorrectly given Severity + fails.json mismatch -> FAIL
  fs.writeFileSync(path.join(csvDir, '501.csv'), [
    header,
    csvLine(['1', 'Login', 'OK', '1', 'OK', 'Low', 'Pass', 'Logged in', 'Playwright', 'Done', '']),
  ].join('\n'));
  const failRes = runZeroTokenReviewResults({ id: '501', pacxRoot: dir, taskDir: td, reportDir: rep, statusFile: st1 });
  assert.equal(failRes.verdict, 'FAIL');
  assert.match(fs.readFileSync(path.join(rep, 'review-results.md'), 'utf8'), /^\s*VERDICT:\s*FAIL/i);
});

test('updateTaskIndexMarkdown and runZeroTokenStateMerge update index, activity log, and close-out cleanly', () => {
  const md = [
    '| ID | Feature | Site | State | Cases | Bugs | Updated | Report |',
    '|---|---|---|---|---|---|---|---|',
    '| #353 | Password | SG, MY | EXECUTING | 0/0/10 Pending | 0 | 2026-11-15 | - |',
  ].join('\n');
  const updated = updateTaskIndexMarkdown(md, {
    id: '353',
    state: 'RELEASE_GATE',
    casesSummary: '10/0/0 Pending',
    openBugs: 0,
    updatedDate: '2026-11-16',
    reportPath: 'outputs/reports/353/report.md',
  });
  assert.match(updated, /\| #353 \| Password \| SG, MY \| RELEASE_GATE \| 10\/0\/0 Pending \| 0 \| 2026-11-16 \| outputs\/reports\/353\/report\.md \|/);

  const inserted = updateTaskIndexMarkdown(updated, {
    id: '999',
    feature: 'Checkout',
    site: 'SG',
    state: 'WAITING_FOR_FIX (1 fail)',
    casesSummary: '2/1/0 Pending',
    openBugs: 1,
    updatedDate: '2026-11-16',
    reportPath: 'outputs/reports/999/report.md',
  });
  assert.match(inserted, /\| #999 \| Checkout \| SG \| WAITING_FOR_FIX \(1 fail\) \|/);

  const dir = makeTmpDir('pacx-state-');
  const td = path.join(dir, 'task');
  const rep = path.join(dir, 'outputs', 'reports', '353');
  const kb = path.join(dir, 'project', 'knowledge');
  const ws = path.join(dir, 'outputs', 'reports', '_workspace');
  const csvDir = path.join(dir, 'project', 'test-cases');
  fs.mkdirSync(td, { recursive: true });
  fs.mkdirSync(rep, { recursive: true });
  fs.mkdirSync(kb, { recursive: true });
  fs.mkdirSync(ws, { recursive: true });
  fs.mkdirSync(csvDir, { recursive: true });
  fs.writeFileSync(path.join(kb, 'task-index.md'), md + '\n');
  fs.writeFileSync(path.join(ws, 'activity-log.md'), '# Log\n');
  fs.writeFileSync(path.join(csvDir, '353.csv'), [
    csvLine(['No', 'Process', 'Description', 'Steps', 'Expected Result', 'Severity', 'Result', 'Actual Result', 'Browser/Device', 'Status', 'Note']),
    csvLine(['1', 'Pw', 'Fail case', '1', 'OK', 'High', 'Fail', 'Err', 'Chrome', 'Open', '']),
  ].join('\n'));
  fs.writeFileSync(path.join(td, 'fails.json'), JSON.stringify({ fails: [{ no: 1 }] }));

  const stFile = path.join(td, 'state.status');
  const r1 = runZeroTokenStateMerge({ id: '353', site: 'SG', pacxRoot: dir, taskDir: td, reportDir: rep, statusFile: stFile });
  assert.equal(r1.state, 'WAITING_FOR_FIX (1 fail)');
  assert.equal(fs.readFileSync(stFile, 'utf8').trim(), 'DONE');

  fs.writeFileSync(path.join(td, 'fails.json'), JSON.stringify({ fails: [] }));
  const r2 = runZeroTokenStateMerge({ id: '353', site: 'SG', pacxRoot: dir, taskDir: td, reportDir: rep, statusFile: stFile });
  assert.equal(r2.state, 'RELEASE_GATE');

  const r3 = runZeroTokenStateMerge({ id: '353', site: 'SG', pacxRoot: dir, taskDir: rep, reportDir: rep, statusFile: stFile, isCloseOut: true });
  assert.match(r3.state, /^CLOSED \(\d{4}-\d{2}-\d{2}\)$/);
  assert.equal(r3.openBugs, 0);
  assert.match(fs.readFileSync(path.join(ws, 'activity-log.md'), 'utf8'), /close-out \| #353 \| CLOSED/);
});

test('runZeroTokenApiLane returns available=false when no cli or api specs exist', () => {
  const dir = makeTmpDir('pacx-api-');
  const res = runZeroTokenApiLane({
    id: '353',
    site: 'SG',
    pacxRoot: dir,
    authBotRoot: path.join(dir, 'no-auth-bot'),
    taskDir: dir,
    reportDir: dir,
    apiCases: [10] as any,
    statusFile: path.join(dir, 'api.status'),
  });
  assert.deepEqual(res, { available: false });
});

test('spec-scaffold extracts runnable vs draft API specs and builds Admin/Storefront Playwright draft skeleton', () => {
  const header = csvLine(['No', 'Process', 'Description', 'Steps', 'Expected Result', 'Severity', 'Result', 'Actual Result', 'Browser/Device', 'Status', 'Note']);
  const csv = [
    header,
    csvLine(['1', 'Backend Function', 'Validate list orders for corporate user', 'Call GET /v1/customer/orders as corporate role', 'The API should return 200 with org orders only.', 'High', 'Pending', '', 'API (pacx-auth-bot)', 'Open', 'API']),
    csvLine(['2', 'Backend Function', 'Validate unauthenticated invoices GET', 'Call GET /customer/invoices with no token', 'The API should return 401 unauthorized.', 'Critical', 'Pending', '', 'API', 'Open', '']),
    csvLine(['3', 'Backend Function', 'Validate update password POST without inline body', 'Submit POST /v1/auth/change-password with mismatched password', 'The API should return 400 validation error.', 'High', 'Pending', '', 'API', 'Open', '']),
    csvLine(['4', 'Frontend', 'Validate Storefront profile page title', 'Customer opens /account/profile on Storefront after login', 'The system should display Profile heading.', 'Medium', 'Pending', '', 'Chrome', 'Open', 'EP']),
    csvLine(['5', 'Frontend', 'Validate Admin users list page', 'Admin opens /users on Admin Portal', 'The system should render active users table.', 'High', 'Pending', '', 'Chrome', 'Open', 'EP']),
  ].join('\n');

  const extracted: any = extractApiSpecsFromCsv({
    csvText: csv,
    apiCases: [1, 2, 3] as any,
    site: 'SG',
    existingSpecs: [{ no: 99, role: 'admin', requests: [{ name: 'keep', method: 'GET', path: '/health', expect: '200', auth: false }] }] as any,
  });
  assert.equal(extracted.runnable.length, 3); // 99 preserved + 1 + 2
  const c1 = extracted.runnable.find((x) => x.no === 1);
  assert.equal(c1.role, 'corporate');
  assert.equal(c1.requests[0].method, 'GET');
  assert.equal(c1.requests[0].path, '/customer/orders');
  assert.equal(c1.requests[0].expect, '200');
  const c2 = extracted.runnable.find((x) => x.no === 2);
  assert.equal(c2.requests[0].auth, false);
  assert.equal(c2.requests[0].expect, '401');
  assert.equal(extracted.draftOnly.length, 1);
  assert.equal(extracted.draftOnly[0].no, 3);

  const dir = makeTmpDir('pacx-scaffold-');
  const td = path.join(dir, 'outputs', 'reports', '410', 'orchestrator');
  fs.mkdirSync(path.join(dir, 'project', 'test-cases'), { recursive: true });
  fs.mkdirSync(td, { recursive: true });
  fs.writeFileSync(path.join(dir, 'project', 'test-cases', '410.csv'), csv);
  fs.writeFileSync(path.join(td, 'lanes.json'), JSON.stringify({ api: [1, 2, 3], storefront: [4], admin: [5] }));

  const out: any = writeTaskScaffoldFiles({ id: '410', pacxRoot: dir, taskDir: td, site: 'SG' });
  assert.equal(out.runnableApiCount, 2);
  assert.equal(out.draftApiCount, 3);
  assert.ok(fs.existsSync(out.apiSpecsFile));
  assert.ok(fs.existsSync(out.apiDraftFile));
  assert.ok(fs.existsSync(out.draftSpecFile));
  assert.match(out.draftSpecFile, /410\.draft\.spec\.ts\.txt$/);
  const specText = fs.readFileSync(out.draftSpecFile, 'utf8');
  assert.match(specText, /TC4[\s\S]*openStorefront\(page, site/);
  assert.match(specText, /TC5[\s\S]*PORTAL\[site\][\s\S]*openPortal\(page, site/);
  assert.doesNotThrow(() => buildPlaywrightDraftSpec({ id: '410', csvText: csv, lanes: { storefront: [4], admin: [5] } }));
});

test('drive buildPublishRowUpdates and mergeFailsFiles support Admin lane alongside Storefront and API lanes', () => {
  const dir = makeTmpDir('pacx-drive-admin-');
  fs.writeFileSync(path.join(dir, 'fails-sf.json'), JSON.stringify({ fails: [{ no: 1, title: 'SF bug' }] }));
  fs.writeFileSync(path.join(dir, 'fails-api.json'), JSON.stringify({ fails: [{ no: 2, title: 'API bug' }] }));
  fs.writeFileSync(path.join(dir, 'fails-admin.json'), JSON.stringify({ fails: [{ no: 5, title: 'Admin bug' }] }));
  const merged = mergeFailsFiles({ taskDir: dir, taskId: '410' });
  assert.deepEqual(merged.fails.map((f) => f.no), [1, 2, 5]);

  const rowUpdates = buildPublishRowUpdates({
    sfCases: [1] as any,
    apiCases: [2] as any,
    adminCases: [5] as any,
    sfParsed: { '1': { no: '1', result: 'Pass', actual: 'OK', evidence: '1 (1).png' } },
    apiParsed: { '2': { no: '2', result: 'Fail', actual: '500', evidence: '2 (1) api.json' } },
    adminParsed: { '5': { no: '5', result: 'Pass', actual: 'Saved', evidence: '5 (1).png' } },
    byFile: {
      '1 (1).png': 'https://drive.google.com/file/d/sf1/view',
      '2 (1) api.json': 'https://drive.google.com/file/d/api2/view',
      '5 (1).png': 'https://drive.google.com/file/d/adm5/view',
    },
  });
  assert.equal(rowUpdates['1'].browser, 'Playwright Chromium (Desktop)');
  assert.equal(rowUpdates['2'].browser, 'API (pacx-auth-bot cli api)');
  assert.equal(rowUpdates['5'].browser, 'Chrome (Desktop)');
  assert.equal(rowUpdates['5'].proofUrl, 'https://drive.google.com/file/d/adm5/view');
  assert.equal(rowUpdates['5'].status, 'Closed');
});

test('spec-scaffold matches unambiguous verified regression flows cleanly without faking custom cases', () => {
  const header = csvLine(['No', 'Process', 'Description', 'Steps', 'Expected Result', 'Severity', 'Result', 'Actual Result', 'Browser/Device', 'Status', 'Proof', 'Note']);
  const csv = [
    header,
    csvLine(['1', 'Frontend', 'Validate Multi-Organization corporate isolation across orders', 'Sign in corporate account with 2 organizations and verify orders stay isolated per org.', 'The system should show only active organization orders.', 'High', 'Pending', '', 'Chrome', 'Open', '-', 'Multi-Organization regression']),
    csvLine(['2', 'Frontend', 'Validate Admin Portal login succeeds cleanly', 'Open Admin Portal and sign in with staff account + 2FA.', 'The system should sign in to Portal dashboard.', 'High', 'Pending', '', 'Chrome', 'Open', '-', 'Adjacent smoke']),
    csvLine(['3', 'Frontend', 'Validate custom promo banner tooltip text on PDP', 'Hover over summer promo badge on PDP.', 'The system should show Summer 2026 tooltip.', 'Medium', 'Pending', '', 'Chrome', 'Open', '-', 'EP']),
  ].join('\n');

  assert.equal(matchVerifiedFlowRecipe({ desc: 'Validate Multi-Organization corporate isolation', note: 'regression' }), 'org-switch');
  assert.equal(matchVerifiedFlowRecipe({ desc: 'Validate Admin Portal login succeeds cleanly', note: 'Adjacent smoke' }), 'login-portal');
  assert.equal(matchVerifiedFlowRecipe({ desc: 'Validate custom promo banner tooltip text on PDP', note: 'EP' }), null);

  const built = buildVerifiedSmokeSpec({ id: '411', csvText: csv });
  assert.deepEqual(built.matchedCases, [1, 2]);
  assert.match(built.code, /TC1.*org-switch/);
  assert.match(built.code, /TC2.*login-portal/);
  assert.doesNotMatch(built.code, /TC3/);
});

test('spec-scaffold extractSourceUiContract extracts routes, inputs, testids, and distinguishes verified-smoke vs authored spec', () => {
  const pacx = makeTmpDir('pacx-uicontract-');
  const td = path.join(pacx, 'outputs', 'reports', '430', 'orchestrator');
  const srcMod = path.join(pacx, 'project', 'source', 'pi-ecom-system', 'frontend', 'src', 'app', 'settings', 'security');
  const specDir = path.join(pacx, 'tools', 'pipeline', 'qa-repo', 'tests', 'tasks', '430');
  fs.mkdirSync(td, { recursive: true });
  fs.mkdirSync(srcMod, { recursive: true });
  fs.mkdirSync(specDir, { recursive: true });

  fs.writeFileSync(path.join(srcMod, 'page.tsx'), [
    'export default function SecurityPage() {',
    '  return <form data-testid="security-form"><input name="oldPassword" /><button>Update password</button></form>;',
    '}',
    'const msg = "Password changed successfully";',
  ].join('\n'));
  fs.writeFileSync(path.join(td, 'plan.json'), JSON.stringify({
    modules: [{ key: 'sec', paths: ['frontend/src/app/settings/security/page.tsx'] }],
  }));

  const ui = extractSourceUiContract({ id: '430', pacxRoot: pacx, taskDir: td });
  assert.ok(fs.existsSync(ui.contractFile));
  const txt = fs.readFileSync(ui.contractFile, 'utf8');
  assert.match(txt, /\/settings\/security/);
  assert.match(txt, /oldPassword/);
  assert.match(txt, /security-form/);
  assert.match(txt, /Password changed successfully/);

  fs.writeFileSync(path.join(specDir, '430.verified-smoke.spec.ts'), '// smoke');
  fs.writeFileSync(path.join(specDir, '430.draft.spec.ts.txt'), '// draft');
  assert.equal(hasAuthoredTaskSpec(pacx, '430'), false);

  fs.writeFileSync(path.join(specDir, '430.spec.ts'), '// full authored spec');
  assert.equal(hasAuthoredTaskSpec(pacx, '430'), true);
});

test('runPlaywrightScan uses trello-claude-bot REST API report when Chrome CDP is closed instead of stalling', async () => {
  const pacx = makeTmpDir('pacx-scan-fallback-');
  fs.mkdirSync(path.join(pacx, 'project', 'knowledge'), { recursive: true });
  fs.mkdirSync(path.join(pacx, 'config'), { recursive: true });
  fs.writeFileSync(path.join(pacx, 'project', 'knowledge', 'task-index.md'), [
    '| Task ID | Feature | Site | State | Test cases |',
    '|---|---|---|---|---|',
    '| #346 | Customer permissions | SG | INTERNAL_QA | 17 |',
    '| #306 | Sub-user permissions | SG | ANALYZING | 0 |',
  ].join('\n'));
  fs.writeFileSync(path.join(pacx, 'config', 'links.md'), '| Board | https://trello.com/b/TESTBOARD123 |');

  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      cardBriefs: [
        { taskId: '346', name: '[PACX] #346 Permissions', list: 'Internal QA', url: 'https://trello.com/c/aaa' },
        { taskId: '306', name: '[PACX] #306 Multi-lang', list: 'Done Development', url: 'https://trello.com/c/bbb' },
      ],
    }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address() as any;
  const reportUrl = `http://127.0.0.1:${port}/api/report`;
  const prevLocal = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = pacx;

  try {
    const cards: any = await fetchCardsFromTrelloBot(reportUrl);
    assert.equal(cards.length, 2);

    const scanFile = path.join(pacx, 'scan.json');
    const statusFile = path.join(pacx, 'scan.status');
    const out = await runPlaywrightScan({
      pacxRoot: pacx,
      knownTasks: [{ id: '346', stage: 'INTAKE_READY' }] as any,
      scanFile,
      statusFile,
      trelloReportUrl: reportUrl,
    });
    assert.equal(out.status, 'DONE');
    assert.equal(out.scan.trelloSource, 'trello-claude-bot-api');
    assert.deepEqual(out.scan.resume.map((x) => x.id), ['346']);
    assert.equal(fs.readFileSync(statusFile, 'utf8').trim(), 'DONE');
  } finally {
    process.env.LOCALAPPDATA = prevLocal;
    await new Promise((r) => srv.close(r));
  }
});

test('classifyCardPriority and buildScanPlan prioritize Trello tickets by severity label', async () => {
  const order = ['Critical', 'High', 'Medium', 'Low', 'TBC/TBD', 'Trivial', '', 'On Hold', 'Postpone'];
  const ranks = order.map((lbl) => classifyCardPriority(lbl ? [{ name: lbl }] : []).rank);
  assert.deepEqual(ranks, [1, 2, 3, 4, 5, 6, 7, 8, 9]);

  const cards = [
    { id: 'c1', name: '[PACX] #310 Low Task', listName: 'Internal QA', labels: [{ name: 'Low' }] },
    { id: 'c2', name: '[PACX] #311 Critical Task', listName: 'Internal QA', labels: [{ name: 'Critical' }] },
    { id: 'c3', name: '[PACX] #312 High Task', listName: 'Internal QA', labels: [{ name: 'High' }] },
    { id: 'c4', name: '[PACX] #313 Postponed Task', listName: 'Internal QA', labels: [{ name: 'Postpone' }] },
    { id: 'c5', name: '[PACX] #314 Medium Task', listName: 'Internal QA', labels: [{ name: 'Medium' }] },
  ];
  const indexRows = ['310', '311', '312', '313', '314'].map((id) => ({
    id, rawState: 'INTERNAL_QA', normalized: 'INTERNAL_QA', kind: 'resume',
  }));
  const plan: any = await buildScanPlan({ indexRows: indexRows as any, cards: cards as any });
  assert.deepEqual(plan.resume.map((x) => x.id), ['311', '312', '314', '310', '313']);
  assert.equal(plan.resume[0].priority, 'Critical');
  assert.equal(plan.resume[1].priority, 'High');
});

test('runPlaywrightPlanIntake and fetchCardsFromTrelloBot use live trello-claude-bot REST API routes without Chrome', async () => {
  const pacx = makeTmpDir('pacx-trello-api-');
  const taskDir = path.join(pacx, 'outputs', 'reports', '356', 'orchestrator');
  const reportDir = path.join(pacx, 'outputs', 'reports', '356');
  const statusFile = path.join(taskDir, 'plan-intake.status');
  fs.mkdirSync(path.join(pacx, 'config'), { recursive: true });
  fs.writeFileSync(path.join(pacx, 'config', 'links.md'), '| Board | https://trello.com/b/TESTBOARD123 |');

  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    if ((req.url || '').startsWith('/api/trello/cards')) {
      res.end(JSON.stringify({
        ok: true,
        cards: [
          { id: 'c356', idShort: 356, name: '[PACX] Enhance Portal', listName: 'Internal QA', url: 'https://trello.com/c/gDXUYRTv', labels: [{ name: 'High' }] },
        ],
      }));
      return;
    }
    if ((req.url || '').startsWith('/api/trello/card/356')) {
      res.end(JSON.stringify({
        ok: true,
        found: true,
        listName: 'Internal QA',
        card: {
          id: 'c356',
          idShort: 356,
          name: '[PACX] Enhance Portal',
          desc: 'Portal enhancement AC',
          url: 'https://trello.com/c/gDXUYRTv',
          listName: 'Internal QA',
          checklists: [{ name: 'Dev', checkItems: [{ name: 'Merged', state: 'complete' }] }],
        },
      }));
      return;
    }
    if ((req.url || '').startsWith('/api/trello/card/358')) {
      res.end(JSON.stringify({
        ok: true,
        found: true,
        listName: 'In Progress',
        card: { id: 'c358', idShort: 358, name: '[PACX] #358 Flex In Progress', listName: 'In Progress', desc: 'AC in progress' },
      }));
      return;
    }
    res.end(JSON.stringify({
      ok: true,
      found: true,
      listName: 'Done Development',
      card: { id: 'c357', idShort: 357, name: '[PACX] #357 Not Ready', listName: 'Done Development' },
    }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const { port } = srv.address() as any;
  try {
    const cards: any = await fetchCardsFromTrelloBot(`http://127.0.0.1:${port}/api/report`);
    assert.equal(cards.length, 1);
    assert.equal(cards[0].idShort, 356);
    assert.equal(cards[0].priority, 'High');

    const okIntake: any = await runPlaywrightPlanIntake({
      id: '356',
      pacxRoot: pacx,
      taskDir,
      reportDir,
      statusFile,
      trelloCardApiUrl: `http://127.0.0.1:${port}/api/trello/card`,
    });
    assert.equal(okIntake.status, 'DONE');
    assert.equal(okIntake.gate1Passed, true);
    assert.equal(okIntake.source, 'trello-claude-bot-api');
    assert.match(fs.readFileSync(okIntake.cardFile, 'utf8'), /Enhance Portal/);

    const status357 = path.join(pacx, 'outputs', 'reports', '357', 'orchestrator', 'plan-intake.status');
    const holdIntake = await runPlaywrightPlanIntake({
      id: '357',
      pacxRoot: pacx,
      taskDir: path.dirname(status357),
      reportDir: path.join(pacx, 'outputs', 'reports', '357'),
      statusFile: status357,
      trelloCardApiUrl: `http://127.0.0.1:${port}/api/trello/card`,
      allowInProgress: true,
    });
    assert.equal(holdIntake.gate1Passed, false);
    assert.match(holdIntake.status, /Done Development/);

    const status358 = path.join(pacx, 'outputs', 'reports', '358', 'orchestrator', 'plan-intake.status');
    const strict358 = await runPlaywrightPlanIntake({
      id: '358',
      pacxRoot: pacx,
      taskDir: path.dirname(status358),
      reportDir: path.join(pacx, 'outputs', 'reports', '358'),
      statusFile: status358,
      trelloCardApiUrl: `http://127.0.0.1:${port}/api/trello/card`,
    });
    assert.equal(strict358.gate1Passed, false);
    assert.match(strict358.status, /In Progress/);

    const flex358: any = await runPlaywrightPlanIntake({
      id: '358',
      pacxRoot: pacx,
      taskDir: path.dirname(status358),
      reportDir: path.join(pacx, 'outputs', 'reports', '358'),
      statusFile: status358,
      trelloCardApiUrl: `http://127.0.0.1:${port}/api/trello/card`,
      allowInProgress: true,
    });
    assert.equal(flex358.gate1Passed, true);
    assert.equal(flex358.status, 'DONE');
    assert.match(fs.readFileSync(flex358.cardFile, 'utf8'), /\*\*List\*\*: In Progress/);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('classifyGoogleAccessState and handleGoogleAutomationError handle View-Only mode and fallback cleanly', () => {
  assert.equal(classifyGoogleAccessState({ url: 'https://accounts.google.com/v3/signin', service: 'Google Sheets' }), 'Google Sheets sign-in required in Chrome PACX-QA');
  assert.match(classifyGoogleAccessState({ url: 'https://docs.google.com/spreadsheets/d/x/edit', hasSignIn: true, hasViewOnly: true }) || '', /View-Only mode/);
  assert.equal(classifyGoogleAccessState({ url: 'https://docs.google.com/spreadsheets/d/x/edit', hasSignIn: false, hasViewOnly: false }), null);

  const dir = makeTmpDir('pacx-sheet-err-');
  const statusFile = path.join(dir, 'sheet.status');
  const viewErr = new Error('Google Sheets opened in View-Only mode (sign-in required in Chrome :9222 / chrome-qa)');

  const fb = handleGoogleAutomationError(viewErr, statusFile, { allowAiFallback: true });
  assert.equal(fb.status, 'SKIPPED');
  assert.equal(fb.fallbackAi, true);
  assert.match(fb.reason, /View-Only mode/);
  assert.equal(fs.readFileSync(statusFile, 'utf8').trim(), 'SKIPPED');

  const noFbAuth = handleGoogleAutomationError(viewErr, statusFile, { allowAiFallback: false });
  assert.match(noFbAuth.status, /^NEED_LOGIN:/);
  assert.equal(fs.readFileSync(statusFile, 'utf8').trim(), noFbAuth.status);

  const noFbOther = handleGoogleAutomationError(new Error('No template tab found on Sheet'), statusFile, { allowAiFallback: false });
  assert.match(noFbOther.status, /^BLOCKED: Sheet not accessible/);

  const dirs = resolveFallbackChromeProfileDirs({ runDir: dir });
  assert.ok(dirs.some((d) => d.endsWith('chrome-qa')));
  const customDirs = resolveFallbackChromeProfileDirs({ runDir: dir, profileDir: path.join(dir, 'custom') });
  assert.deepEqual(customDirs, [path.join(dir, 'custom')]);

  const qHit = classifyCliStderrRetry('* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 250000, model: gemini-4-hydrogen');
  assert.equal(qHit?.kind, 'quota');
  assert.match(qHit?.detail || '', /gemini-4-hydrogen/);
  assert.equal(classifyCliStderrRetry('Attempt 2 failed with status 503. Retrying with backoff...')?.kind, 'overload');
  assert.equal(classifyCliStderrRetry('normal log output'), null);

  const botCfg = JSON.parse(fs.readFileSync(new URL('../config/bot.json', import.meta.url), 'utf8'));
  assert.equal(botCfg.pipelineMode, 'fast');
  assert.equal(fs.existsSync(new URL('../prompts/analyze-fast.md', import.meta.url)), true);
  assert.equal(fs.existsSync(new URL('../prompts/cases-fast.md', import.meta.url)), true);
});

test('sheetTabHasExecutedRows preserves executed tabs and dashboard supports retest and NEED_HUMAN recovery', () => {
  const executedCsv = [
    csvLine(['No.', 'Process Name', 'Test Description', 'Test Scenario', 'Expected Result', 'Severity', 'Result Test', 'Actual Result', 'Browser/Device', 'Status', 'Proof', 'Note']),
    csvLine(['1', 'Portal', 'Check list', '1. Open', 'List loads', '-', 'Pass', 'Loaded 200 OK', 'Chrome', '-', 'https://drive.google.com/file/1', '']),
    csvLine(['2', 'Portal', 'Check filter', '1. Filter', 'Filtered', '-', 'Pending', '-', '-', '-', '-', '']),
  ].join('\n');
  assert.equal(sheetTabHasExecutedRows(executedCsv), true);

  const freshCsv = [
    csvLine(['No.', 'Process Name', 'Test Description', 'Test Scenario', 'Expected Result', 'Severity', 'Result Test', 'Actual Result', 'Browser/Device', 'Status', 'Proof', 'Note']),
    csvLine(['1', 'Portal', 'Check list', '1. Open', 'List loads', '-', 'Pending', '-', '-', '-', '-', '']),
    csvLine(['2', 'Portal', 'Check filter', '1. Filter', 'Filtered', '-', '', '', '', '', '', '']),
  ].join('\n');
  assert.equal(sheetTabHasExecutedRows(freshCsv), false);

  const botSrc = fs.readFileSync(new URL('../bot.ts', import.meta.url), 'utf8');
  assert.match(botSrc, /TASK_DISPATCH_ACTIONS/);
  assert.match(botSrc, /if \(o\.action === 'retest'\)/);
  assert.match(botSrc, /function authBotDataUpdatedAfter\(/);

  const officeSrc = fs.readFileSync(new URL('../lib/web-src/office.ts', import.meta.url), 'utf8');
  assert.match(officeSrc, /retestBtn/);
  assert.match(officeSrc, /trello-claude-bot/);

  const appSrc = fs.readFileSync(new URL('../lib/web-src/app.ts', import.meta.url), 'utf8');
  assert.match(appSrc, /Chế độ Console/);
  assert.match(appSrc, /btnMinorIssueScan/);
});

test('minor-issues scanner formats dd/mm tab name, audits locales/code/backend, discovers routes and merges Sheet rows', () => {
  // 2026-11-20T18:00:00Z = 2026-11-21T01:00:00+07:00 in Asia/Saigon -> 21/11
  assert.equal(formatMinorIssueTabName(new Date('2026-11-20T18:00:00Z')), 'minor issue 21/11');
  assert.equal(formatMinorIssueTabName(new Date('2026-11-20T10:15:00Z')), 'minor issue 20/11');
  assert.deepEqual(extractPlaceholders('Hello {{name}}, {count} left'), ['{{name}}', '{count}'].sort());

  const tmpRepo = makeTmpDir('pacx-mi-repo-');
  fs.mkdirSync(path.join(tmpRepo, 'portal', 'public', 'locales', 'en'), { recursive: true });
  fs.mkdirSync(path.join(tmpRepo, 'portal', 'public', 'locales', 'ms'), { recursive: true });
  fs.mkdirSync(path.join(tmpRepo, 'portal', 'src', 'components'), { recursive: true });
  fs.mkdirSync(path.join(tmpRepo, 'backend', 'src', 'orders'), { recursive: true });
  fs.writeFileSync(path.join(tmpRepo, 'portal', 'public', 'locales', 'en', 'common.json'), JSON.stringify({
    save: 'Save',
    greet: 'Hi {{name}}',
    nested: { a: 'A', b: 'B' },
  }));
  fs.writeFileSync(path.join(tmpRepo, 'portal', 'public', 'locales', 'ms', 'common.json'), JSON.stringify({
    save: '',
    greet: 'Hai',
    nested: { a: 'A' },
  }));
  fs.writeFileSync(path.join(tmpRepo, 'portal', 'src', 'components', 'widget.tsx'), 'export const X = () => <a href="http://127.0.0.1:4000/api">Lorem ipsum</a>;\n');
  fs.writeFileSync(path.join(tmpRepo, 'backend', 'src', 'orders', 'order.controller.ts'), [
    "@Controller('orders')",
    'export class OrderController {',
    "  @Get('summary')",
    '  one() {}',
    "  @Get('/summary/')",
    '  two() {}',
    '}',
  ].join('\n'));

  assert.deepEqual(flattenLocaleKeys({ save: 'Save', nested: { a: 'A' } }), ['save', 'nested.a']);
  const staticIssues = scanProjectStaticIssues({ repoRoot: tmpRepo });
  assert.ok(staticIssues.some((i) => i.site === 'MS' && /nested\.b/.test(i.actual)));
  assert.ok(staticIssues.some((i) => i.site === 'MS' && /empty translation/i.test(i.title)));
  assert.ok(staticIssues.some((i) => i.site === 'MS' && /interpolation variable mismatch/i.test(i.title)));
  assert.ok(staticIssues.some((i) => /hardcoded staging\/localhost URL/i.test(i.title)));
  assert.ok(staticIssues.some((i) => /Lorem ipsum/i.test(i.title)));
  assert.ok(staticIssues.some((i) => /Duplicate NestJS route GET \/orders\/summary/i.test(i.title)));
  assert.equal(scanBackendDuplicateRoutes(path.join(tmpRepo, 'backend', 'src')).length, 1);

  const regIssues = collectRegressionIssuesFromDocs({
    smokeDoc: {
      endedAt: '2026-11-20T08:00:00Z',
      results: [{ site: 'SG', flow: 'api-core', status: 'FAIL', reason: 'stale smoke 503' }],
    },
    matrixDoc: {
      endedAt: '2026-11-20T10:00:00Z',
      results: [
        {
          site: 'SG',
          flow: 'api-core',
          status: 'FAIL',
          reason: '1 API check failed',
          checks: [{ name: 'my orders', method: 'GET', path: '/customer/orders', expect: '200', status: 404, ms: 59, ok: false }],
        },
        { site: 'MY', flow: 'login-corporate', status: 'SKIPPED', reason: 'Corporate is switched off' },
      ],
    },
    unitDoc: { backend: { failures: [{ file: 'order.spec.ts', tests: ['renews cleanly'] }] } },
    sites: ['SG', 'MY'],
  } as any);
  assert.equal(regIssues.length, 2);
  assert.match(regIssues[0].title, /\/customer\/orders returned 404/);
  assert.match(regIssues[1].title, /Failed test suite: order\.spec\.ts/);

  const sfRoutes = discoverStorefrontRoutesFromSource('');
  const ptRoutes = discoverPortalRoutesFromSource('');
  assert.ok(sfRoutes.includes('/domain/register-domain') && sfRoutes.includes('/terms-of-service'));
  assert.ok(ptRoutes.includes('/dashboard/orders/create') && ptRoutes.includes('/dashboard/general-settings'));

  const deduped: any[] = dedupeMinorIssues([
    { dedupeKey: 'k1', process: 'Frontend', site: 'SG', severity: 'Low', title: 'Overflow on /cart', actual: 'x' },
    { dedupeKey: 'k1', process: 'Frontend', site: 'SG', severity: 'Medium', title: 'Overflow on /cart', actual: 'x' },
    { dedupeKey: 'k2', process: 'Backend Function', site: 'MY', severity: 'High', title: '500 on /orders', actual: 'y' },
  ] as any);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].severity, 'Medium');

  const rows: any[] = issuesToSheetRows(deduped as any);
  assert.equal(rows[0][0], '1');
  assert.equal(rows[0][6], 'Fail');
  assert.equal(rows[0][9], 'Open');

  const existing = [['1', 'Frontend', 'Overflow on /cart', '', '', 'Low', 'Fail', '', '', 'Open', '', '']];
  const merged = mergeUniqueSheetRows(existing as any, rows as any);
  assert.equal(merged.added, 1);
  assert.equal(merged.mergedRows.length, 2);
  assert.equal(merged.mergedRows[1][0], '2');
});

test('firebase-db: sanitize, Firestore typed fields round-trip, JWT auth, push & pull with mock REST API', async () => {
  const { generateKeyPairSync } = await import('node:crypto');
  const {
    loadFirebaseServiceAccount,
    sanitizeForDb,
    toFirestoreFields,
    fromFirestoreFields,
    upsertFirestoreDoc,
    getFirestoreDoc,
    syncAllToFirestore,
    pullAllFromFirestore,
  } = await import('../lib/firebase-db.js');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-fbdb-'));
  try {
    assert.equal(loadFirebaseServiceAccount({ runDir: tmpRoot, rootDir: tmpRoot, env: { PACX_BOT_HOME: tmpRoot } }), null);

    const sanitized = sanitizeForDb({
      taskId: '123',
      password: 'secret-value',
      apiToken: 'tok-999',
      nested: { cookieHeader: 'sid=abc', ok: true, count: 4 },
    });
    assert.equal(sanitized.taskId, '123');
    assert.equal(sanitized.password, '[redacted]');
    assert.equal(sanitized.apiToken, '[redacted]');
    assert.equal(sanitized.nested.cookieHeader, '[redacted]');
    assert.equal(sanitized.nested.ok, true);

    const fields = toFirestoreFields({ a: 7, b: 3.5, c: 'hi', d: true, e: null, arr: [1, 'x'], map: { k: 'v' } });
    const back = fromFirestoreFields(fields);
    assert.deepEqual(back, { a: 7, b: 3.5, c: 'hi', d: true, e: null, arr: [1, 'x'], map: { k: 'v' } });

    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    const sa = { project_id: 'pacx-qa-test-db', client_email: 'qa-bot@pacx-qa-test-db.iam.gserviceaccount.com', private_key: privateKey };

    const store = new Map();
    const mockFetch: any = async (url: any, init: any = {}) => {
      const u = String(url);
      if (u.startsWith('https://oauth2.googleapis.com/token')) {
        assert.ok(String(init.body || '').includes('jwt-bearer'));
        return new Response(JSON.stringify({ access_token: 'mock-tok-1', expires_in: 3600 }), { status: 200 });
      }
      if (u.includes('/documents/')) {
        const docPart = u.split('/documents/')[1].split('?')[0];
        if ((init.method || 'GET') === 'PATCH') {
          const parsed = JSON.parse(init.body);
          store.set(docPart, parsed.fields);
          return new Response(JSON.stringify({ name: docPart, fields: parsed.fields }), { status: 200 });
        }
        if ((init.method || 'GET') === 'GET') {
          const parts = docPart.split('/');
          if (parts.length === 1) {
            const prefix = `${parts[0]}/`;
            const documents = [...store.entries()]
              .filter(([k]) => k.startsWith(prefix))
              .map(([k, f]) => ({ name: `projects/pacx-qa-test-db/databases/(default)/documents/${k}`, fields: f }));
            return new Response(JSON.stringify({ documents }), { status: 200 });
          }
          if (!store.has(docPart)) return new Response('{}', { status: 404 });
          return new Response(JSON.stringify({ name: docPart, fields: store.get(docPart) }), { status: 200 });
        }
      }
      return new Response('not found', { status: 404 });
    };

    const up = await upsertFirestoreDoc('qa_tasks', '355', { id: '355', stage: 'done', botToken: 'hide-me' }, { serviceAccount: sa, fetchImpl: mockFetch });
    assert.equal(up.ok, true);
    const fetched: any = await getFirestoreDoc('qa_tasks', '355', { serviceAccount: sa, fetchImpl: mockFetch });
    assert.equal(fetched.id, '355');
    assert.equal(fetched.botToken, '[redacted]');

    fs.mkdirSync(path.join(tmpRoot, 'state', 'automation'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'config'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'state', '360.json'), JSON.stringify({ id: '360', stage: 'cases', password: 'abc' }));
    fs.writeFileSync(path.join(tmpRoot, 'state', 'automation', 'unit-latest.json'), JSON.stringify({ overall: 'PASS', summary: { passed: 10, failed: 0 } }));
    fs.writeFileSync(path.join(tmpRoot, 'config', 'projects.json'), JSON.stringify({ projects: [{ id: 'pacx' }], bots: [{ id: 'auth' }] }));
    fs.writeFileSync(path.join(tmpRoot, 'config', 'bot.json'), JSON.stringify({ pipelineMode: 'fast', backup: { enabled: true, intervalHours: 6 } }));
    fs.writeFileSync(path.join(tmpRoot, 'config', 'ai-local.json').replace('ai-local.json', 'ai.local.json'), JSON.stringify({ profile: 'claude' }));
    const tmpIntg = path.join(tmpRoot, 'integrations.json');
    fs.writeFileSync(tmpIntg, JSON.stringify({ postman: { enabled: true, mode: 'remote-minimal' }, databases: [{ id: 'my', port: 27017, ssh: { localPort: 27019 } }] }));

    const pushRes = await syncAllToFirestore({ qaRoot: tmpRoot, runDir: tmpRoot, authRoot: '', trelloRoot: '', pacxRoot: '', integrationsFile: tmpIntg, serviceAccount: sa, fetchImpl: mockFetch } as any);
    assert.equal(pushRes.errors.length, 0);
    assert.ok(pushRes.synced >= 6);
    assert.ok(store.has('qa_tasks/360'));
    assert.ok(store.has('qa_config/projects'));
    assert.ok(store.has('qa_config/bot'));
    assert.ok(store.has('qa_config/ai-local'));
    assert.ok(store.has('qa_config/integrations'));
    assert.equal((fromFirestoreFields(store.get('qa_tasks/360')) as any).password, '[redacted]');

    const pullRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-fbpull-'));
    const pullIntg = path.join(pullRoot, 'integrations.json');
    try {
      const pullRes = await pullAllFromFirestore({ qaRoot: pullRoot, runDir: pullRoot, authRoot: '', trelloRoot: '', integrationsFile: pullIntg, serviceAccount: sa, fetchImpl: mockFetch } as any);
      assert.ok(pullRes.restored >= 6);
      const restored = JSON.parse(fs.readFileSync(path.join(pullRoot, 'state', '360.json'), 'utf8'));
      const restoredBot = JSON.parse(fs.readFileSync(path.join(pullRoot, 'config', 'bot.json'), 'utf8'));
      const restoredAiLocal = JSON.parse(fs.readFileSync(path.join(pullRoot, 'config', 'ai.local.json'), 'utf8'));
      const restoredIntg = JSON.parse(fs.readFileSync(pullIntg, 'utf8'));
      assert.equal(restored.stage, 'cases');
      assert.equal(restoredBot.pipelineMode, 'fast');
      assert.equal(restoredAiLocal.profile, 'claude');
      assert.equal(restoredIntg.databases[0].ssh.localPort, 27019);
    } finally {
      fs.rmSync(pullRoot, { recursive: true, force: true });
    }

    // Mode 2: Web Config + Firebase Auth (Email/Password fallback when Org Policy blocks SA keys)
    const webCreds = { projectId: 'qa-workspace-69911', apiKey: 'AIzaTestKey', botEmail: 'qa-bot@pacx.local', botPassword: 'StrongBotPassword1!' };
    let sawApiKeyHdr = '';
    const mockWebFetch: any = async (url: any, init: any = {}) => {
      const u = String(url);
      if (u.includes('identitytoolkit.googleapis.com/v1/accounts:signInWithPassword')) {
        return new Response(JSON.stringify({ idToken: 'web-id-tok-1', refreshToken: 'ref-1', expiresIn: '3600' }), { status: 200 });
      }
      if (u.includes('/documents/qa_tasks/777')) {
        sawApiKeyHdr = init.headers?.['X-Goog-Api-Key'] || '';
        return new Response(JSON.stringify({ name: 'qa_tasks/777' }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };
    const webRes = await upsertFirestoreDoc('qa_tasks', '777', { id: '777', stage: 'done' }, { webConfig: webCreds, fetchImpl: mockWebFetch });
    assert.equal(webRes.ok, true);
    assert.equal(webRes.projectId, 'qa-workspace-69911');
    assert.equal(sawApiKeyHdr, 'AIzaTestKey');

    // deleteFirestoreDoc deletes cleanly and treats 404 as already absent
    const { deleteFirestoreDoc } = await import('../lib/firebase-db.js');
    let deletedUrl = '';
    const mockDelFetch: any = async (url: any, init: any = {}) => {
      if (String(url).includes('accounts:signInWithPassword')) {
        return new Response(JSON.stringify({ idToken: 'web-id-tok-1', refreshToken: 'ref-1', expiresIn: '3600' }), { status: 200 });
      }
      if (init.method === 'DELETE') {
        deletedUrl = String(url);
        return deletedUrl.endsWith('/999') ? new Response('{}', { status: 404 }) : new Response('{}', { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };
    const delOk = await deleteFirestoreDoc('qa_tasks', '777', { webConfig: webCreds, fetchImpl: mockDelFetch });
    assert.equal(delOk.ok, true);
    assert.ok(deletedUrl.endsWith('/documents/qa_tasks/777'));
    const del404 = await deleteFirestoreDoc('qa_tasks', '999', { webConfig: webCreds, fetchImpl: mockDelFetch });
    assert.equal(del404.ok, true);
    assert.equal(del404.notFound, true);

    // previewStaleFirestoreData lists stale docs without invoking DELETE
    const { previewStaleFirestoreData, pruneStaleFirestoreData } = await import('../lib/firebase-db.js');
    const histStore = new Map([
      ['auth_matrix_history/matrix-20261120000000', { fields: { kind: { stringValue: 'matrix' } } }],
      ['auth_matrix_history/matrix-20261123000000', { fields: { kind: { stringValue: 'matrix' } } }],
    ]);
    const authTmp = path.join(tmpRoot, 'auth-prune');
    fs.mkdirSync(path.join(authTmp, 'reports', 'matrix'), { recursive: true });
    fs.writeFileSync(path.join(authTmp, 'reports', 'matrix', 'matrix-20261123000000.json'), '{}');
    let delCalls = 0;
    const mockPruneFetch: any = async (url: any, init: any = {}) => {
      const u = String(url);
      if (u.includes('accounts:signInWithPassword')) {
        return new Response(JSON.stringify({ idToken: 'web-id-tok-1', refreshToken: 'ref-1', expiresIn: '3600' }), { status: 200 });
      }
      const docPart = u.split('/documents/')[1]?.split('?')[0] || '';
      if ((init.method || 'GET') === 'GET' && docPart === 'auth_matrix_history') {
        const documents = [...histStore.entries()].map(([k, v]) => ({ name: `projects/qa-workspace-69911/databases/(default)/documents/${k}`, fields: v.fields }));
        return new Response(JSON.stringify({ documents }), { status: 200 });
      }
      if ((init.method || 'GET') === 'GET') return new Response(JSON.stringify({ documents: [] }), { status: 200 });
      if (init.method === 'DELETE') {
        delCalls++;
        histStore.delete(docPart);
        return new Response('{}', { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };
    const prevRes: any = await previewStaleFirestoreData({ qaRoot: '', runDir: '', authRoot: authTmp, pacxRoot: '', webConfig: webCreds, fetchImpl: mockPruneFetch } as any);
    assert.equal(prevRes.total, 1);
    assert.deepEqual(prevRes.byCollection.auth_matrix_history, ['matrix-20261120000000']);
    assert.equal(delCalls, 0);
    // pruneStaleFirestoreData deletes Firestore matrix history docs whose local files were pruned
    const prRes = await pruneStaleFirestoreData({ qaRoot: '', runDir: '', authRoot: authTmp, pacxRoot: '', webConfig: webCreds, fetchImpl: mockPruneFetch } as any);
    assert.equal(prRes.deleted, 1);
    assert.equal(delCalls, 1);
    assert.equal(histStore.has('auth_matrix_history/matrix-20261120000000'), false);
    assert.equal(histStore.has('auth_matrix_history/matrix-20261123000000'), true);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
