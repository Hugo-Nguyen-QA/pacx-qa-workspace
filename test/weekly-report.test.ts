import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  getReportingWeekWindow,
  collectWeeklyTasks,
  generateAndSaveWeeklyReport,
  shouldAutoUpdateWeeklyReport,
  parseSheetCsvSummary,
  verifyWeeklyTaskSheets,
  DEFAULT_WEEKLY_REPORT_CONFIG,
} from '../lib/weekly-report.js';

function makeFixtureRoot() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-weekly-'));
  const pacxRoot = path.join(tmp, 'pacx');
  const runDir = path.join(tmp, 'run');
  const trelloRoot = path.join(tmp, 'trello');

  fs.mkdirSync(path.join(pacxRoot, 'project', 'knowledge'), { recursive: true });
  fs.mkdirSync(path.join(pacxRoot, 'outputs', 'reports', '_workspace'), { recursive: true });
  fs.mkdirSync(path.join(runDir, 'state'), { recursive: true });
  fs.mkdirSync(path.join(trelloRoot, 'data'), { recursive: true });

  // Non-Discord files should be ignored by Discord-only collector
  fs.writeFileSync(
    path.join(pacxRoot, 'project', 'knowledge', 'task-index.md'),
    '| #999 | [PACX] Non-Discord Task | SG | CLOSED | 10/0/0 | 0 | 2026-12-16 | - |\n',
    'utf8',
  );

  fs.writeFileSync(
    path.join(trelloRoot, 'data', 'discord-sent-messages.json'),
    JSON.stringify({
      dayKey: '2026-12-18',
      items: [
        {
          id: 'd-done-1',
          sentAt: '2026-12-15T08:00:00.000Z',
          authorName: 'Hugo Nguyen',
          preview: 'All test cases have passed for [PACX] Update API from D365. Ready for UAT.',
        },
        {
          id: 'd-done-2',
          sentAt: '2026-12-16T09:00:00.000Z',
          cardName: '[PACX] Card checkout loses Stripe subscription items',
          status: 'passed',
          senderRole: 'primary',
          preview: 'All test cases have passed for [PACX] Card checkout loses Stripe subscription items.',
        },
        {
          id: 'd-fail-1',
          sentAt: '2026-12-18T03:11:27.787Z',
          cardName: '[PacXinvoice] Integrate XInvoice into PacX',
          status: 'failed',
          senderRole: 'backup',
          preview: 'I have completed testing the test cases for [PACX] [PacXinvoice] Integrate XInvoice into PacX. Found 2 failed test case(s). Moved card back to In Progress for bug fixing.',
        },
      ],
    }),
    'utf8',
  );

  return { tmp, pacxRoot, runDir, trelloRoot };
}

test('getReportingWeekWindow computes Mon-Fri label and Friday flag in UTC+7', () => {
  const friMs = Date.parse('2026-12-18T16:30:00+07:00');
  const w = getReportingWeekWindow(friMs, 7);
  assert.equal(w.weekKey, '2026-12-14_2026-12-18');
  assert.equal(w.label, '14/12-18/12');
  assert.equal(w.isFriday, true);
  assert.equal(w.localHour, 16);
});

test('collectWeeklyTasks reads ONLY Discord messages (Hugo & bot) into Done vs In Progress', () => {
  const { tmp, pacxRoot, runDir, trelloRoot } = makeFixtureRoot();
  try {
    const friMs = Date.parse('2026-12-18T16:30:00+07:00');
    const data = collectWeeklyTasks({ pacxRoot, runDir, trelloRoot, nowMs: friMs });

    const doneTitles = data.doneTasks.map((t) => t.displayTitle);
    assert.deepEqual(doneTitles, [
      '[PACX] Update API from D365',
      '[PACX] Card checkout loses Stripe subscription items',
    ]);
    assert.equal(doneTitles.includes('[PACX] Non-Discord Task'), false);

    assert.equal(data.inProgressTasks.length, 1);
    assert.equal(data.inProgressTasks[0].displayTitle, '[PACX] [PacXinvoice] Integrate XInvoice into PacX');
    assert.equal(data.inProgressTasks[0].failCount, 2);
    assert.ok(data.inProgressTasks[0].notes.some((n) => n.includes('2 failed test cases')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('generateAndSaveWeeklyReport produces exact template from Discord-only tasks and saves files', () => {
  const { tmp, pacxRoot, runDir, trelloRoot } = makeFixtureRoot();
  try {
    const friMs = Date.parse('2026-12-18T16:30:00+07:00');
    const out = generateAndSaveWeeklyReport({ pacxRoot, runDir, trelloRoot, nowMs: friMs });

    assert.equal(out.subject, 'Weekly QA Report (14/12-18/12)');
    assert.equal(out.isFridayFinal, true);
    assert.match(out.bodyText, /Dear Elliot Phan,/);
    assert.match(out.bodyText, /Project: PACX/);
    assert.match(out.bodyText, /\[PACX\] Update API from D365/);
    assert.match(out.bodyText, /\[PACX\] \[PacXinvoice\] Integrate XInvoice into PacX:/);
    assert.match(out.bodyText, /identified 2 failed test cases\./);
    assert.match(out.bodyText, /Best regards,/);
    assert.doesNotMatch(out.bodyText, /Head Quarter:/);

    assert.equal(out.savedPaths.length, 4);
    for (const p of out.savedPaths) {
      assert.equal(fs.existsSync(p), true);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('shouldAutoUpdateWeeklyReport runs Mon-Fri, triggers Friday final tick once, skips weekend', () => {
  const cfg = { ...DEFAULT_WEEKLY_REPORT_CONFIG, updateIntervalMinutes: 30, fridayHour: 16 };
  const fri16 = Date.parse('2026-12-18T16:05:00+07:00');
  const check1 = shouldAutoUpdateWeeklyReport(cfg, null, fri16);
  assert.equal(check1.due, true);
  assert.equal(check1.isFridayFinalTick, true);

  const check2 = shouldAutoUpdateWeeklyReport(
    cfg,
    {
      week: check1.week,
      generatedAt: new Date(fri16).toISOString(),
      fridayNotifiedAt: new Date(fri16).toISOString(),
    },
    fri16 + 5 * 60_000,
  );
  assert.equal(check2.due, false);

  const sat = Date.parse('2026-12-19T10:00:00+07:00');
  assert.equal(shouldAutoUpdateWeeklyReport(cfg, null, sat).due, false);
});

test('collectWeeklyTasks splits multi-task Discord messages, strips trailing Found..., and merges filed/field', () => {
  const { tmp, pacxRoot, runDir, trelloRoot } = makeFixtureRoot();
  try {
    fs.writeFileSync(
      path.join(trelloRoot, 'data', 'discord-sent-messages.json'),
      JSON.stringify({
        dayKey: '2026-12-18',
        items: [
          {
            id: 'm-1',
            sentAt: '2026-12-14T10:43:34.319Z',
            authorName: 'Hugo Nguyen',
            content:
              "I have updated the test cases for :\n- [PACX] Add filed 'crmProductID' for Product. All test cases have passed. Ready for UAT.\nhttps://docs.google.com/spreadsheets/d/x\n- [PACX] About us and Domain pages. Found 1 failed test case(s). Moved card back to In Progress.",
          },
          {
            id: 'm-2',
            sentAt: '2026-12-15T08:48:57.549Z',
            authorName: 'PACX QA Bot',
            content:
              'I have completed testing the test cases for:\n[PacX] Sync data to new CRM. All test cases have passed. Ready for UAT.\n[PACX] About us and Domain pages. All test cases have passed. Ready for UAT.\n[PACX] Card checkout loses Stripe subscription items (#390). Found 2 failed test case(s). Moved card back to In Progress.',
          },
          {
            id: 'm-3',
            sentAt: '2026-12-16T02:41:41.185Z',
            authorName: 'Hugo Nguyen',
            content:
              'I have completed testing the test cases for the [PACX] Enhance SEO feedbacks Found 3 failed and 6 block test case(s). Moved card back to In Progress.',
          },
          {
            id: 'm-4',
            sentAt: '2026-12-16T09:59:42.330Z',
            authorName: 'PACX QA Bot',
            content:
              'I have completed writing and testing the test cases for [PACX] Enhance SEO feedbacks. All test cases have passed. Ready for UAT.',
          },
          {
            id: 'm-5',
            sentAt: '2026-12-16T09:59:47.237Z',
            authorName: 'PACX QA Bot',
            content:
              'I have updated the test cases for [PACX] Card checkout loses Stripe subscription items. All test cases have passed. Ready for UAT.',
          },
        ],
      }),
      'utf8',
    );

    const friMs = Date.parse('2026-12-18T16:30:00+07:00');
    const data = collectWeeklyTasks({ pacxRoot, runDir, trelloRoot, nowMs: friMs });
    const doneTitles = data.doneTasks.map((t) => t.displayTitle);

    assert.ok(doneTitles.includes("[PACX] Add filed 'crmProductID' for Product"));
    assert.ok(doneTitles.includes('[PACX] Sync data to new CRM'));
    assert.ok(doneTitles.includes('[PACX] About us and Domain pages'));
    assert.ok(doneTitles.includes('[PACX] Enhance SEO feedbacks'));
    assert.ok(doneTitles.includes('[PACX] Card checkout loses Stripe subscription items'));
    assert.equal(data.inProgressTasks.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('verifyWeeklyTaskSheets reads task Sheet CSV and flags tasks with Fail/Pending even if Discord said Pass', async () => {
  const { tmp, pacxRoot, runDir, trelloRoot } = makeFixtureRoot();
  try {
    fs.writeFileSync(
      path.join(trelloRoot, 'data', 'discord-sent-messages.json'),
      JSON.stringify({
        dayKey: '2026-12-18',
        items: [
          {
            id: 's-1',
            sentAt: '2026-12-16T09:59:00.000Z',
            authorName: 'PACX QA Bot',
            content:
              'I have completed testing the test cases for [PACX] Task A. All test cases have passed. Ready for UAT.\nhttps://docs.google.com/spreadsheets/d/SHEET1/edit?gid=111#gid=111',
          },
          {
            id: 's-2',
            sentAt: '2026-12-16T10:00:00.000Z',
            authorName: 'PACX QA Bot',
            content:
              'I have completed testing the test cases for [PACX] Task B. All test cases have passed. Ready for UAT.\nhttps://docs.google.com/spreadsheets/d/SHEET1/edit?gid=222#gid=222',
          },
        ],
      }),
      'utf8',
    );

    const csvPass = 'Project,,,Trello ID\n[PACX] Task A,,,#329\nNo.,Test Description,Result Test,Status\n1,Case 1,Pass,Closed\n2,Case 2,Pass,Closed\n';
    const csvIncomplete = 'No.,Test Description,Result Test,Status\n1,Case 1,Pass,Closed\n2,Case 2,Fail,Open\n3,Case 3,,Open\n';

    const mockFetch: any = async (url: string) => ({
      ok: true,
      status: 200,
      text: async () => (url.includes('gid=111') ? csvPass : csvIncomplete),
    });

    const friMs = Date.parse('2026-12-18T16:30:00+07:00');
    const vr = await verifyWeeklyTaskSheets({ runDir, trelloRoot, nowMs: friMs, fetchImpl: mockFetch });
    assert.equal(vr.checkedCount, 2);

    const parsed = parseSheetCsvSummary(csvIncomplete, { sheetUrl: 'u', sheetId: 'SHEET1', gid: '222' });
    assert.equal(parsed.totalCases, 3);
    assert.equal(parsed.passCount, 1);
    assert.equal(parsed.failCount, 1);
    assert.equal(parsed.pendingCount, 1);
    assert.equal(parsed.allPassed, false);

    const data = collectWeeklyTasks({ pacxRoot, runDir, trelloRoot, nowMs: friMs });
    assert.deepEqual(data.doneTasks.map((t) => t.displayTitle), ['[PACX] Task A']);
    assert.equal(data.doneTasks[0].taskId, '329');
    assert.equal(data.doneTasks[0].sheetCheck?.allPassed, true);
    assert.deepEqual(data.inProgressTasks.map((t) => t.displayTitle), ['[PACX] Task B']);
    assert.equal(data.inProgressTasks[0].failCount, 1);
    assert.equal(data.inProgressTasks[0].pendingCount, 1);

    const report = generateAndSaveWeeklyReport({ pacxRoot, runDir, trelloRoot, nowMs: friMs });
    assert.match(report.bodyText, /\[PACX\] Task A \(#329\)/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('collectWeeklyTasks parses [PACX-CRM] and other [PACX-*] prefixes without duplicating [PACX]', () => {
  const { tmp, pacxRoot, runDir, trelloRoot } = makeFixtureRoot();
  try {
    fs.writeFileSync(
      path.join(trelloRoot, 'data', 'discord-sent-messages.json'),
      JSON.stringify({
        dayKey: '2026-12-28',
        items: [
          {
            id: 'crm-1',
            sentAt: '2026-12-28T10:22:28.346Z',
            authorName: 'PACX QA Bot',
            content:
              'I have completed testing the test cases for [PACX-CRM] Sync data CRM -> PacX. Found 4 failed test case(s). Moved card back to In Progress for bug fixing.\nhttps://docs.google.com/spreadsheets/d/SHEET1/edit?gid=206993597#gid=206993597',
          },
        ],
      }),
      'utf8',
    );

    const monMs = Date.parse('2026-12-28T17:50:00+07:00');
    const data = collectWeeklyTasks({ pacxRoot, runDir, trelloRoot, nowMs: monMs });
    assert.equal(data.inProgressTasks.length, 1);
    assert.equal(data.inProgressTasks[0].displayTitle, '[PACX-CRM] Sync data CRM -> PacX');
    assert.equal(data.inProgressTasks[0].failCount, 4);
    assert.equal(data.inProgressTasks[0].sheetUrl, 'https://docs.google.com/spreadsheets/d/SHEET1/edit?gid=206993597#gid=206993597');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('parseSheetCsvSummary ignores blank numbered template rows with no description and no result', () => {
  const csv = [
    'No.,Process Name,Test Description,Test Scenario,Expected Result,Severity,Result Test,Actual Result',
    '1,,Verify login works,Open login,Logged in,,Pass,OK',
    '2,,,,,,,',
    '3,,,,,,,',
  ].join('\n');
  const parsed = parseSheetCsvSummary(csv, { sheetUrl: 'u', sheetId: 'S1', gid: '1' });
  assert.equal(parsed.totalCases, 1);
  assert.equal(parsed.passCount, 1);
  assert.equal(parsed.pendingCount, 0);
  assert.equal(parsed.allPassed, true);
});
