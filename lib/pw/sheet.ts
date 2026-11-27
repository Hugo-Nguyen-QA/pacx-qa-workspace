/* global document */
/**
 * Zero-token Playwright Google Sheets automation (replaces Claude in Chrome for sheet, sheet-fail, sheet-gap, execute-publish).
 *
 * Pure helpers (TSV formatting, row filtering, column mapping) are exported separately for offline unit tests.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseCsv } from '../quality.js';
import { parseLinksMd, withChromeSession } from './browser.js';
import { fetchSheetCsvByTabName, fetchSheetTabCsv, findMatchingSheetTab, parseSheetTabsFromHtml } from './scan.js';

declare const document: any;

export const SHEET_COLUMNS = [
  'No.', 'Process Name', 'Test Description', 'Test Scenario', 'Expected Result',
  'Severity', 'Result Test', 'Actual Result', 'Browser/Device', 'Status', 'Proof', 'Note',
];

/** Formats a 2D array of cell values into Google-Sheets-compatible TSV for clipboard paste. */
export function formatTsvForPaste(rows: any[][] = []) {
  return rows.map((row) =>
    row.map((cell) => {
      const s = String(cell ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      if (/[\t\n"]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
      return s;
    }).join('\t')
  ).join('\n');
}

/** Splits RFC 4180 CSV text keeping empty rows intact so 1-based Google Sheet row numbers stay exact. */
function parseCsvWithEmptyRows(text = '') {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  const s = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') {
      q = true;
    } else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += c;
    }
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/** Detects 1-based header row and first data row in a PACX TEST CASE tab CSV (defaults to #307 layout: row 10/11). */
export function detectSheetLayout(csvText = '') {
  const rows = parseCsvWithEmptyRows(csvText);
  const headerIdx = rows.findIndex((r) => r.some((c) => /^no\.?$/i.test(String(c || '').trim())) && r.some((c) => /process|test\s*description/i.test(String(c || ''))));
  if (headerIdx >= 0) {
    return { headerRow: headerIdx + 1, dataStartRow: headerIdx + 2 };
  }
  return { headerRow: 10, dataStartRow: 11 };
}

/** Parses 12-column test case rows from CSV text (excluding header and accidental duplicate headers). */
export function parseTestCaseRows(csvText = '') {
  const rows: string[][] = parseCsv(csvText);
  if (!rows.length) return { header: [], dataRows: [] as string[][] };
  let headerIdx = rows.findIndex((r) => r.some((c) => /^no\.?$/i.test(c.trim())) && r.some((c) => /process|test\s*description/i.test(c)));
  if (headerIdx < 0) headerIdx = 0;
  const header = rows[headerIdx].map((c) => c.trim());
  const dataRows = rows.slice(headerIdx + 1)
    .filter((r) => r.some((c) => String(c || '').trim() !== ''))
    .filter((r) => !(/^no\.?$/i.test(String(r[0] || '').trim()) && /process|test\s*description/i.test(String(r[1] || ''))))
    .map((r) => {
      const padded = r.slice(0, 12);
      while (padded.length < 12) padded.push('');
      return padded;
    });
  return { header, dataRows };
}

/** Returns true when a Sheet CSV tab already holds executed test rows (Result Test or Actual Result/Proof). */
export function sheetTabHasExecutedRows(csvText = '') {
  const { dataRows } = parseTestCaseRows(csvText);
  return dataRows.some((r) => {
    const result = String(r[6] || '').trim();
    const actual = String(r[7] || '').trim();
    const proof = String(r[10] || '').trim();
    return /^(pass|fail|blocked|n\/a)$/i.test(result)
      || (actual !== '' && actual !== '-')
      || (proof !== '' && proof !== '-');
  });
}

/** Extracts failed rows for a failure tab (`#<ID> - Lỗi <round>`), keeping original No. and prefixing Note. */
export function buildFailureRows({ sourceCsvText = '', failNos = [], roundLabel = 'R0' }: { sourceCsvText?: string; failNos?: Array<string | number>; roundLabel?: string }) {
  const want = new Set(failNos.map((n) => String(n).trim()));
  const { dataRows } = parseTestCaseRows(sourceCsvText);
  return dataRows
    .filter((r) => want.has(String(r[0] || '').trim()))
    .map((r) => {
      const out = [...r];
      out[6] = 'Fail';
      const note = String(out[11] || '').trim();
      const prefix = `Lỗi ${roundLabel} - `;
      out[11] = note.startsWith(prefix) ? note : `${prefix}${note}`;
      return out;
    });
}

/** Formats `DD-Month` date in Asia/Saigon (e.g. `16-Nov`). */
export function formatDdMonth(date = new Date()) {
  const d = new Date(date.getTime() + 7 * 3600e3);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d.getUTCDate()}-${months[d.getUTCMonth()]}`;
}

async function copyAndPasteTsv(page: any, cellRef: string, tsvText: string) {
  await page.bringToFront();
  await jumpToCell(page, cellRef);
  const copied = await page.evaluate(async (txt: string) => {
    try {
      await (navigator as any).clipboard.writeText(txt);
      return true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = txt;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    }
  }, tsvText);
  if (!copied) throw new Error('Clipboard write failed in Google Sheets page');
  await jumpToCell(page, cellRef);
  await page.keyboard.press('Control+v');
  await page.waitForTimeout(800);
}

async function jumpToCell(page: any, cellRef: string) {
  const box = page.locator('#t-name-box');
  await box.waitFor({ state: 'visible', timeout: 15000 });
  await box.click();
  await box.fill(cellRef);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
}

/** Classifies Google Docs/Sheets/Drive access state from DOM signals for offline testing and fast auth failover. */
export function classifyGoogleAccessState({ url = '', hasSignIn = false, hasViewOnly = false, service = 'Google Sheets' }: { url?: string; hasSignIn?: boolean; hasViewOnly?: boolean; service?: string } = {}) {
  if (/accounts\.google\.com/i.test(url)) return `${service} sign-in required in Chrome PACX-QA`;
  if (hasSignIn || hasViewOnly) return `${service} opened in View-Only mode (sign-in required in Chrome :9222 / chrome-qa)`;
  return null;
}

/** Verifies an opened Google Sheets / Drive page has edit access instead of silently hanging in View-Only mode. */
export async function assertGoogleEditable(page: any, service = 'Google Sheets') {
  const sig = await page.evaluate(() => {
    const els = [...document.querySelectorAll('a, button, [role="button"]')];
    let hasSignIn = false;
    let hasViewOnly = false;
    for (const el of els) {
      if (el.offsetParent === null) continue;
      const txt = (el.innerText || el.textContent || el.getAttribute('aria-label') || '').normalize('NFC').trim();
      if (!txt || txt.length > 60) continue;
      if (/^(sign in|đăng nhập)$/i.test(txt)) hasSignIn = true;
      if (/^(view only|chỉ xem|request edit access|yêu cầu quyền chỉnh sửa|comment only|chỉ nhận xét)$/i.test(txt)) hasViewOnly = true;
    }
    return { hasSignIn, hasViewOnly };
  }).catch(() => ({ hasSignIn: false, hasViewOnly: false }));
  const reason = classifyGoogleAccessState({ ...sig, url: page.url(), service });
  if (reason) throw new Error(reason);
}

/** Handles Playwright Google Sheets/Drive failures uniformly, with optional Chrome-AI fallback parity with doc-pw-publish. */
export function handleGoogleAutomationError(err: any, statusFile: string, { prefix = 'Sheet not accessible', service = 'Google Sheets', allowAiFallback = true }: { prefix?: string; service?: string; allowAiFallback?: boolean } = {}) {
  const reason = String(err?.message || err).split(/\r?\n/)[0].slice(0, 220);
  if (allowAiFallback !== false) {
    fs.writeFileSync(statusFile, 'SKIPPED\n');
    return { status: 'SKIPPED', fallbackAi: true, reason };
  }
  const isAuth = /sign-in|login|view-only|chỉ xem|đăng nhập|disabled|accounts\.google\.com/i.test(reason);
  const status = isAuth
    ? `NEED_LOGIN: ${service} chưa đăng nhập ở Chrome :9222 (${reason})`
    : `BLOCKED: ${prefix} (${reason})`;
  fs.writeFileSync(statusFile, status + '\n');
  return { status };
}

async function waitForSheetLoaded(page: any, url: string) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  if (/accounts\.google\.com/i.test(page.url())) {
    throw new Error('Google Sheets sign-in required in Chrome PACX-QA');
  }
  await page.waitForSelector('#t-name-box, .docs-sheet-tab', { timeout: 25000 });
  await page.waitForTimeout(1000);
  await assertGoogleEditable(page, 'Google Sheets');
}

async function waitForSheetSaved(page: any) {
  await page.waitForFunction(() => {
    const el = document.querySelector('.docs-save-indicator-caption');
    const txt = (el?.textContent || '').trim().toLowerCase();
    return !txt || /saved|đã lưu/.test(txt);
  }, { timeout: 12000 }).catch(() => {});
  await page.waitForTimeout(1200);
}

async function listUiTabs(page: any) {
  return page.evaluate(() => {
    return [...document.querySelectorAll('.docs-sheet-tab')].map((el, index) => ({
      index,
      name: (el.querySelector('.docs-sheet-tab-name')?.textContent || el.textContent || '').normalize('NFC').trim(),
      active: el.classList.contains('docs-sheet-active-tab'),
    }));
  });
}

async function activateUiTab(page: any, tabName: string, sheetId = '') {
  const wanted = String(tabName || '').normalize('NFC').trim();
  const readActive = async () => (await page.locator('.docs-sheet-active-tab').first().innerText().catch(() => '')).normalize('NFC').trim();
  if ((await readActive()) === wanted) return true;

  const idx = await page.evaluate((target: string) => {
    const tabs = [...document.querySelectorAll('.docs-sheet-tab')];
    const i = tabs.findIndex((el) => (el.querySelector('.docs-sheet-tab-name')?.textContent || el.textContent || '').normalize('NFC').trim() === target);
    if (i >= 0) tabs[i].scrollIntoView({ inline: 'center', block: 'nearest' });
    return i;
  }, wanted);
  if (idx < 0) return false;

  const tabLoc = page.locator('.docs-sheet-tab').nth(idx);
  await tabLoc.click({ force: true, timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(700);
  if ((await readActive()) === wanted) return true;

  // Fallback 1: Google Sheets "All Sheets" menu (handles horizontally clipped off-screen tabs).
  const allBtn = page.locator('.docs-sheet-all-sheets-button').first();
  if (await allBtn.isVisible().catch(() => false)) {
    await allBtn.click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(350);
    const items = page.locator('.goog-menuitem:visible');
    const count = await items.count();
    for (let i = 0; i < count; i++) {
      const txt = (await items.nth(i).innerText().catch(() => '')).normalize('NFC').trim();
      if (txt === wanted) {
        await items.nth(i).click({ timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(700);
        if ((await readActive()) === wanted) return true;
        break;
      }
    }
    await page.keyboard.press('Escape').catch(() => {});
  }

  // Fallback 2: navigate directly by gid URL when sheetId is available.
  if (sheetId) {
    const htmlRes = await page.request.get(`https://docs.google.com/spreadsheets/d/${sheetId}/edit`).catch(() => null);
    if (htmlRes?.ok()) {
      const hit = parseSheetTabsFromHtml(await htmlRes.text()).find((t) => t.name === wanted);
      if (hit?.gid) {
        const base = page.url().replace(/[?#].*$/, '');
        await page.goto(`${base}?gid=${hit.gid}#gid=${hit.gid}`, { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
        await page.waitForSelector('#t-name-box, .docs-sheet-tab', { timeout: 15000 }).catch(() => {});
        await page.waitForTimeout(800);
      }
    }
  }
  return (await readActive()) === wanted;
}

async function clickActiveTabMenu(page: any, itemRegex: RegExp) {
  const dd = page.locator('.docs-sheet-active-tab .docs-sheet-tab-dropdown').first();
  if (await dd.isVisible().catch(() => false)) {
    await dd.click({ timeout: 10000 });
  } else {
    await page.locator('.docs-sheet-active-tab').first().click({ button: 'right', timeout: 10000 });
  }
  await page.waitForTimeout(350);
  const items = page.locator('.goog-menuitem:visible');
  const count = await items.count();
  for (let i = 0; i < count; i++) {
    const item = items.nth(i);
    const txt = (await item.innerText().catch(() => '')).normalize('NFC').trim();
    if (itemRegex.test(txt)) {
      const disabled = await item.evaluate((el: any) => el.getAttribute('aria-disabled') === 'true' || el.classList.contains('goog-menuitem-disabled')).catch(() => false);
      if (disabled) {
        await page.keyboard.press('Escape');
        throw new Error(`Sheet menu item "${txt}" is disabled (View-Only or protected sheet)`);
      }
      await item.click({ timeout: 10000 });
      await page.waitForTimeout(700);
      return true;
    }
  }
  await page.keyboard.press('Escape');
  return false;
}

async function duplicateAndRenameTab(page: any, sourceTabName: string, newTabName: string) {
  const activated = await activateUiTab(page, sourceTabName);
  if (!activated) throw new Error(`Template tab "${sourceTabName}" not found`);
  const dupOk = await clickActiveTabMenu(page, /^(Duplicate|Nhân bản)$/i);
  if (!dupOk) throw new Error(`Could not click Duplicate on tab "${sourceTabName}"`);
  await page.waitForTimeout(1200);
  const renOk = await clickActiveTabMenu(page, /^(Rename|Đổi tên)$/i);
  if (!renOk) {
    await page.locator('.docs-sheet-active-tab').first().dblclick();
    await page.waitForTimeout(300);
  }
  await page.keyboard.press('Control+a');
  await page.keyboard.type(newTabName);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);
}

async function moveActiveTabToEnd(page: any, tabName: string) {
  const initialTabs = await listUiTabs(page);
  const maxSteps = Math.max(200, initialTabs.length + 10);
  for (let step = 0; step < maxSteps; step++) {
    const tabs = await listUiTabs(page);
    const idx = tabs.findIndex((t: any) => t.name === tabName);
    if (idx < 0 || idx === tabs.length - 1) return;
    await activateUiTab(page, tabName);
    const moved = await clickActiveTabMenu(page, /^(Move right|Chuyển sang phải)$/i);
    if (!moved) break;
  }
}

async function clearRowsBelow(page: any, startRow: number, count = 200) {
  await jumpToCell(page, `A${startRow}:L${startRow + count}`);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(400);
}

function getTabGidFromUrl(url = '') {
  const m = /[?#&]gid=(\d+)/.exec(url);
  return m ? m[1] : null;
}

async function resolveTabGid(page: any, sheetId: string, tabName: string) {
  const curGid = getTabGidFromUrl(page.url());
  if (curGid) return curGid;
  const htmlRes = await page.request.get(`https://docs.google.com/spreadsheets/d/${sheetId}/edit`);
  if (htmlRes.ok()) {
    const tabs = parseSheetTabsFromHtml(await htmlRes.text());
    const hit = tabs.find((t) => t.name === tabName);
    if (hit) return hit.gid;
  }
  return null;
}

function pickTemplateTab(uiTabs: any[] = []) {
  return uiTabs.find((t) => t.name === '#307')?.name
    || uiTabs.find((t) => /template/i.test(t.name))?.name
    || uiTabs.find((t) => /^#\d+/.test(t.name))?.name;
}

/** Merges existing CSV rows with new rows without duplicating Process Name + Test Description, renumbering 1..N. */
export function mergeUniqueSheetRows(existingRows: any[][] = [], incomingRows: any[][] = []) {
  const seen = new Set<string>();
  const normKey = (r: any[]) => `${String(r[1] || '').trim().toLowerCase()}||${String(r[2] || '').trim().toLowerCase()}`;
  const out: any[][] = [];
  for (const r of existingRows) {
    const k = normKey(r);
    if (!seen.has(k)) { seen.add(k); out.push([...r]); }
  }
  let added = 0;
  for (const r of incomingRows) {
    const k = normKey(r);
    if (!seen.has(k)) { seen.add(k); out.push([...r]); added++; }
  }
  return {
    mergedRows: out.map((r, i) => {
      const copy = r.slice(0, 12);
      while (copy.length < 12) copy.push('');
      copy[0] = String(i + 1);
      return copy;
    }),
    added,
  };
}

/**
 * Writes or merges an arbitrary named tab (e.g. `minor issue 20/11`) in PACX TEST CASE Sheet using template layout.
 */
export async function runPlaywrightCustomSheetTab({
  pacxRoot,
  tabName,
  cardTitle,
  dataRows = [],
  passCount = 0,
  failCount = null,
  skipCount = 0,
  reportDir,
  summaryFileName = 'sheet-written.md',
  statusFile = null,
  allowAiFallback = false,
  mergeExisting = true,
  moveToEnd = true,
  ...opts
}: {
  pacxRoot: string;
  tabName: string;
  cardTitle?: string;
  dataRows?: any[][];
  passCount?: number;
  failCount?: number | null;
  skipCount?: number;
  reportDir?: string;
  summaryFileName?: string;
  statusFile?: string | null;
  allowAiFallback?: boolean;
  mergeExisting?: boolean;
  moveToEnd?: boolean;
  [key: string]: any;
}) {
  const cleanTab = String(tabName || '').normalize('NFC').trim();
  if (!cleanTab) throw new Error('tabName is required');
  if (!dataRows.length) {
    if (statusFile) fs.writeFileSync(statusFile, 'DONE\n');
    return { status: 'DONE', tabName: cleanTab, writtenCount: 0, addedCount: 0 };
  }

  const links = parseLinksMd(pacxRoot);
  const todayDm = formatDdMonth();
  try {
    const res = await withChromeSession({ pacxRoot, ...opts }, async (page: any, ctx: any) => {
      await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'https://docs.google.com' }).catch(() => {});
      await waitForSheetLoaded(page, links.sheetUrl);

      const uiTabs = await listUiTabs(page);
      const exists = uiTabs.some((t) => t.name === cleanTab);
      let finalRows = dataRows;
      let addedCount = dataRows.length;

      if (exists) {
        const preCsv = await fetchSheetCsvByTabName({ sheetId: links.sheetId, tabName: cleanTab, page });
        const preRows = preCsv ? parseTestCaseRows(preCsv).dataRows : [];
        if (preRows.length && reportDir) {
          fs.mkdirSync(reportDir, { recursive: true });
          fs.writeFileSync(path.join(reportDir, 'sheet-backup-pre.md'), `# Pre-write snapshot ${cleanTab}\n\n\`\`\`csv\n${preCsv}\n\`\`\`\n`);
        }
        await activateUiTab(page, cleanTab, links.sheetId);
        if (mergeExisting && preRows.length) {
          const merged = mergeUniqueSheetRows(preRows, dataRows);
          finalRows = merged.mergedRows;
          addedCount = merged.added;
        }
      } else {
        const tpl = pickTemplateTab(uiTabs);
        if (!tpl) throw new Error('No template tab (#307 / Template) found on Sheet');
        await duplicateAndRenameTab(page, tpl, cleanTab);
        if (moveToEnd) await moveActiveTabToEnd(page, cleanTab);
      }

      const postNavCsv = await fetchSheetCsvByTabName({ sheetId: links.sheetId, tabName: cleanTab, page });
      const layout = detectSheetLayout(postNavCsv || '');
      const failsFinal = failCount ?? finalRows.filter((r) => /^fail$/i.test(String(r[6] || '').trim())).length;
      const passesFinal = passCount ?? finalRows.filter((r) => /^pass$/i.test(String(r[6] || '').trim())).length;
      await copyAndPasteTsv(page, 'A2', formatTsvForPaste([[cardTitle || cleanTab]]));
      await copyAndPasteTsv(page, 'D2', formatTsvForPaste([[cleanTab, '-']]));
      await copyAndPasteTsv(page, 'B5', formatTsvForPaste([['Hugo', 'Hugo', 'Elliot', 'Elliot'], [todayDm, todayDm, todayDm, todayDm]]));
      await copyAndPasteTsv(page, 'K7', formatTsvForPaste([[String(passesFinal)], [String(failsFinal)], [String(skipCount ?? 0)]]));
      await copyAndPasteTsv(page, `A${layout.headerRow}`, formatTsvForPaste([SHEET_COLUMNS]));
      await clearRowsBelow(page, layout.dataStartRow, Math.max(120, finalRows.length + 20));
      await copyAndPasteTsv(page, `A${layout.dataStartRow}`, formatTsvForPaste(finalRows));
      await waitForSheetSaved(page);

      const gid = await resolveTabGid(page, links.sheetId, cleanTab);
      const tabUrl = gid ? `${links.sheetUrl.replace(/[?#]gid=.*$/, '')}?gid=${gid}#gid=${gid}` : page.url();
      const readbackCsv = await fetchSheetCsvByTabName({ sheetId: links.sheetId, tabName: cleanTab, page });
      const readbackRows = readbackCsv ? parseTestCaseRows(readbackCsv).dataRows : [];
      return { tabUrl, gid, writtenCount: finalRows.length, addedCount, readbackCount: readbackRows.length, existed: exists };
    });

    if (reportDir) {
      fs.mkdirSync(reportDir, { recursive: true });
      fs.writeFileSync(path.join(reportDir, summaryFileName), [
        `# Sheet written - ${cleanTab}`,
        `- **Tab Name**: ${cleanTab}`,
        `- **Tab URL**: ${res.tabUrl}`,
        `- **Total rows in tab**: ${res.writtenCount}`,
        `- **Newly added rows**: ${res.addedCount}`,
        `- **Readback rows**: ${res.readbackCount}`,
        `- **Method**: Playwright 0-token (lib/pw/sheet.mjs)`,
        '',
      ].join('\n'));
    }
    if (statusFile) fs.writeFileSync(statusFile, 'DONE\n');
    return { status: 'DONE', tabName: cleanTab, ...res };
  } catch (err) {
    if (statusFile) return handleGoogleAutomationError(err, statusFile, { allowAiFallback });
    return { status: `ERROR: ${err?.message || err}`, tabName: cleanTab };
  }
}

/**
 * Job `sheet`: writes `project/test-cases/<ID>.csv` into tab `#<ID>` of the PACX TEST CASE Sheet.
 */
export async function runPlaywrightSheetWrite({ id, pacxRoot, reportDir, statusFile, allowAiFallback = true, ...opts }: { id: string | number; pacxRoot: string; reportDir: string; statusFile: string; allowAiFallback?: boolean; [key: string]: any }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const csvPath = path.join(pacxRoot, 'project', 'test-cases', `${cleanId}.csv`);
  if (!fs.existsSync(csvPath)) {
    const msg = `BLOCKED: test case CSV missing (${csvPath})`;
    fs.writeFileSync(statusFile, msg + '\n');
    return { status: msg };
  }
  const csvText = fs.readFileSync(csvPath, 'utf8');
  const { dataRows } = parseTestCaseRows(csvText);
  if (!dataRows.length) {
    const msg = `BLOCKED: test case CSV has 0 rows (${csvPath})`;
    fs.writeFileSync(statusFile, msg + '\n');
    return { status: msg };
  }

  const links = parseLinksMd(pacxRoot);
  const tabName = `#${cleanId}`;
  const cardPath = path.join(reportDir, 'card.md');
  const cardTitle = fs.existsSync(cardPath)
    ? ((/^#\s+Card\s+#\S+:\s*(.+)$/m.exec(fs.readFileSync(cardPath, 'utf8'))?.[1] || '').trim() || `Task #${cleanId}`)
    : `Task #${cleanId}`;
  const todayDm = formatDdMonth();

  try {
    const res = await withChromeSession({ pacxRoot, ...opts }, async (page: any, ctx: any) => {
      await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'https://docs.google.com' }).catch(() => {});
      await waitForSheetLoaded(page, links.sheetUrl);

      const uiTabs = await listUiTabs(page);
      const exists = uiTabs.some((t: any) => t.name === tabName);
      if (exists) {
        const preCsv = await fetchSheetTabCsv({ sheetId: links.sheetId, taskId: cleanId, page });
        const preRows = preCsv ? parseTestCaseRows(preCsv).dataRows : [];
        if (preRows.length > 0) {
          fs.mkdirSync(reportDir, { recursive: true });
          fs.writeFileSync(path.join(reportDir, 'sheet-backup-pre.md'), `# Pre-write snapshot ${tabName}\n\n\`\`\`csv\n${preCsv}\n\`\`\`\n`);
        }
        if (preCsv && sheetTabHasExecutedRows(preCsv) && !opts.overwriteExecuted) {
          const gid = await resolveTabGid(page, links.sheetId, tabName);
          const tabUrl = gid ? `${links.sheetUrl.replace(/[?#]gid=.*$/, '')}?gid=${gid}#gid=${gid}` : page.url();
          return { tabUrl, gid, writtenCount: 0, readbackCount: preRows.length, preservedExecuted: true };
        }
        await activateUiTab(page, tabName, links.sheetId);
      } else {
        const tpl = uiTabs.find((t: any) => t.name === '#307')?.name
          || uiTabs.find((t: any) => /template/i.test(t.name))?.name
          || uiTabs.find((t: any) => /^#\d+/.test(t.name))?.name;
        if (!tpl) throw new Error('No template tab (#307 / Template) found on Sheet');
        await duplicateAndRenameTab(page, tpl, tabName);
      }

      // Populate #307 template layout cleanly: Row 2 metadata, Rows 5-6 Create/Execute/Review/Approved, K7:K9 counts, header & data rows
      const curTabCsv = await fetchSheetTabCsv({ sheetId: links.sheetId, taskId: cleanId, page });
      const layout = detectSheetLayout(curTabCsv || '');
      const devName = opts.developerName || '-';
      await copyAndPasteTsv(page, 'A2', formatTsvForPaste([[cardTitle]]));
      await copyAndPasteTsv(page, 'D2', formatTsvForPaste([[tabName, devName]]));
      await copyAndPasteTsv(page, 'B5', formatTsvForPaste([['Hugo', 'Hugo', 'Elliot', 'Elliot'], [todayDm, '', todayDm, todayDm]]));
      await copyAndPasteTsv(page, 'K7', formatTsvForPaste([['0'], ['0'], ['0']]));
      await copyAndPasteTsv(page, `A${layout.headerRow}`, formatTsvForPaste([SHEET_COLUMNS]));
      await clearRowsBelow(page, layout.dataStartRow, Math.max(120, dataRows.length + 20));
      await copyAndPasteTsv(page, `A${layout.dataStartRow}`, formatTsvForPaste(dataRows));
      await waitForSheetSaved(page);

      const gid = await resolveTabGid(page, links.sheetId, tabName);
      const tabUrl = gid ? `${links.sheetUrl.replace(/[?#]gid=.*$/, '')}?gid=${gid}#gid=${gid}` : page.url();
      const readbackCsv = await fetchSheetTabCsv({ sheetId: links.sheetId, taskId: cleanId, page });
      const readbackRows = readbackCsv ? parseTestCaseRows(readbackCsv).dataRows : [];
      return { tabUrl, gid, writtenCount: dataRows.length, readbackCount: readbackRows.length };
    });

    fs.mkdirSync(reportDir, { recursive: true });
    fs.writeFileSync(path.join(reportDir, 'sheet-written.md'), [
      `# Sheet written - ${tabName}`,
      `- **Tab URL**: ${res.tabUrl}`,
      `- **CSV rows**: ${res.writtenCount}`,
      `- **Readback rows**: ${res.readbackCount}`,
      ...(res.preservedExecuted ? ['- **Preserved**: existing executed tab kept untouched (backup at sheet-backup-pre.md)'] : []),
      `- **Method**: Playwright 0-token (lib/pw/sheet.mjs)`,
      '',
    ].join('\n'));
    fs.writeFileSync(statusFile, 'DONE\n');
    return { status: 'DONE', ...res };
  } catch (err) {
    return handleGoogleAutomationError(err, statusFile, { allowAiFallback });
  }
}

/**
 * Job `sheet-fail`: creates/updates `#<ID> - Lỗi <ROUND>` at the end of the Sheet with only failed rows.
 */
export async function runPlaywrightSheetFail({ id, pacxRoot, taskDir, reportDir, tabName, roundLabel, failCases, todayDm, statusFile, allowAiFallback = true, ...opts }: { id: string | number; pacxRoot: string; taskDir: string; reportDir: string; tabName: string; roundLabel: string; failCases?: any[]; todayDm?: string; statusFile: string; allowAiFallback?: boolean; [key: string]: any }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const fails = failCases?.length
    ? failCases
    : (fs.existsSync(path.join(taskDir, 'fails.json')) ? JSON.parse(fs.readFileSync(path.join(taskDir, 'fails.json'), 'utf8')).fails || [] : []);
  if (!fails.length) {
    fs.writeFileSync(statusFile, 'DONE\n');
    return { status: 'DONE', writtenCount: 0 };
  }

  const links = parseLinksMd(pacxRoot);
  try {
    const res = await withChromeSession({ pacxRoot, ...opts }, async (page: any, ctx: any) => {
      await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'https://docs.google.com' }).catch(() => {});
      await waitForSheetLoaded(page, links.sheetUrl);
      const sourceCsv = (await fetchSheetTabCsv({ sheetId: links.sheetId, taskId: cleanId, page }))
        || (fs.existsSync(path.join(pacxRoot, 'project', 'test-cases', `${cleanId}.csv`))
          ? fs.readFileSync(path.join(pacxRoot, 'project', 'test-cases', `${cleanId}.csv`), 'utf8')
          : '');
      const failRows = buildFailureRows({ sourceCsvText: sourceCsv, failNos: fails.map((f: any) => f.no), roundLabel });
      if (!failRows.length) throw new Error(`No matching rows found for failed cases ${fails.map((f: any) => f.no).join(',')}`);

      const uiTabs = await listUiTabs(page);
      const srcTab = `#${cleanId}`;
      if (uiTabs.some((t: any) => t.name === tabName)) {
        await activateUiTab(page, tabName);
      } else {
        if (!uiTabs.some((t: any) => t.name === srcTab)) throw new Error(`Source tab ${srcTab} missing on Sheet`);
        await duplicateAndRenameTab(page, srcTab, tabName);
      }
      await moveActiveTabToEnd(page, tabName);
      const layout = detectSheetLayout(sourceCsv || '');
      await copyAndPasteTsv(page, 'C6', formatTsvForPaste([[todayDm || formatDdMonth()]]));
      await copyAndPasteTsv(page, 'K7', formatTsvForPaste([['0'], [String(failRows.length)], ['0']]));
      await clearRowsBelow(page, layout.dataStartRow, 200);
      await copyAndPasteTsv(page, `A${layout.dataStartRow}`, formatTsvForPaste(failRows));
      await waitForSheetSaved(page);

      const gid = await resolveTabGid(page, links.sheetId, tabName);
      const tabUrl = gid ? `${links.sheetUrl.replace(/[?#]gid=.*$/, '')}?gid=${gid}#gid=${gid}` : page.url();
      return { tabName, tabUrl, gid, writtenCount: failRows.length };
    });

    fs.mkdirSync(reportDir, { recursive: true });
    fs.writeFileSync(path.join(reportDir, `sheet-fail-${roundLabel}.md`), [
      `# Failure Tab - ${res.tabName}`,
      `- **Tab URL**: ${res.tabUrl}`,
      `- **Cases written**: ${fails.map((f: any) => f.no).join(', ')} (${res.writtenCount} rows)`,
      `- **Method**: Playwright 0-token (lib/pw/sheet.mjs)`,
      '',
    ].join('\n'));
    fs.writeFileSync(statusFile, 'DONE\n');
    return { status: 'DONE', ...res };
  } catch (err) {
    return handleGoogleAutomationError(err, statusFile, { allowAiFallback });
  }
}

/**
 * Job `sheet-gap`: appends gap-r<ROUND>.csv rows at the end of tab `#<ID>` and mirrors to `project/test-cases/<ID>.csv`.
 */
export async function runPlaywrightSheetGap({ id, pacxRoot, taskDir, reportDir, round, statusFile, allowAiFallback = true, ...opts }: { id: string | number; pacxRoot: string; taskDir: string; reportDir?: string; round: number | string; statusFile: string; allowAiFallback?: boolean; [key: string]: any }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const gapFile = path.join(taskDir, `gap-r${round}.csv`);
  if (!fs.existsSync(gapFile)) {
    const status = `BLOCKED: gap CSV missing (${gapFile})`;
    fs.writeFileSync(statusFile, status + '\n');
    return { status };
  }
  const { dataRows: gapRows } = parseTestCaseRows(fs.readFileSync(gapFile, 'utf8'));
  if (!gapRows.length) {
    fs.writeFileSync(statusFile, 'DONE\n');
    return { status: 'DONE', added: 0 };
  }

  const links = parseLinksMd(pacxRoot);
  const csvPath = path.join(pacxRoot, 'project', 'test-cases', `${cleanId}.csv`);
  try {
    const res = await withChromeSession({ pacxRoot, ...opts }, async (page: any, ctx: any) => {
      await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'https://docs.google.com' }).catch(() => {});
      await waitForSheetLoaded(page, links.sheetUrl);
      const tabName = `#${cleanId}`;
      const ok = await activateUiTab(page, tabName);
      if (!ok) throw new Error(`Tab ${tabName} not found`);

      const currentCsv = (await fetchSheetTabCsv({ sheetId: links.sheetId, taskId: cleanId, page })) || '';
      const layout = detectSheetLayout(currentCsv);
      const existingRows = parseTestCaseRows(currentCsv).dataRows;
      const maxNo = existingRows.reduce((m, r) => Math.max(m, Number(r[0]) || 0), 0);
      const numbered = gapRows.map((r, i) => {
        const out = [...r];
        out[0] = String(maxNo + i + 1);
        out[6] = 'Pending';
        out[9] = 'Open';
        if (!/gap case/i.test(out[11] || '')) out[11] = `Retest round ${round} gap case - waiting for Gate 2`;
        return out;
      });
      const targetRow = layout.dataStartRow + existingRows.length;
      await copyAndPasteTsv(page, `A${targetRow}`, formatTsvForPaste(numbered));
      await waitForSheetSaved(page);
      return { added: numbered.length, numbered };
    });

    if (fs.existsSync(csvPath)) {
      const toCsvLine = (r: string[]) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',');
      fs.appendFileSync(csvPath, '\n' + res.numbered.map(toCsvLine).join('\n') + '\n');
    }
    fs.writeFileSync(statusFile, 'DONE\n');
    return { status: 'DONE', added: res.added };
  } catch (err) {
    return handleGoogleAutomationError(err, statusFile, { allowAiFallback });
  }
}

/**
 * Updates individual case rows (`Severity..Note`) on Sheet tab `#<ID>` during `execute-publish`.
 * `rowUpdates`: Map or object keyed by case number string -> `{ severity, result, actual, browser, status, proofUrl, note }`.
 */
export async function updateSheetExecutionRows({ id, pacxRoot, rowUpdates, page, ctx }: { id: string | number; pacxRoot: string; rowUpdates: Record<string, any>; page: any; ctx: any }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const links = parseLinksMd(pacxRoot);
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'https://docs.google.com' }).catch(() => {});
  await waitForSheetLoaded(page, links.sheetUrl);
  const tabName = `#${cleanId}`;
  const ok = await activateUiTab(page, tabName);
  if (!ok) throw new Error(`Tab ${tabName} not found`);

  const curCsv = await fetchSheetTabCsv({ sheetId: links.sheetId, taskId: cleanId, page });
  const layout = detectSheetLayout(curCsv || '');
  const { dataRows } = parseTestCaseRows(curCsv || '');
  let updated = 0;
  let pass = 0, fail = 0, na = 0;

  for (let i = 0; i < dataRows.length; i++) {
    const rowNo = String(dataRows[i][0] || '').trim();
    const sheetRow = layout.dataStartRow + i;
    const upd = rowUpdates[rowNo];
    if (upd) {
      const proofCell = upd.proofUrl || dataRows[i][10] || '';
      const vals = [[
        upd.severity ?? dataRows[i][5] ?? '',
        upd.result ?? dataRows[i][6] ?? '',
        upd.actual ?? dataRows[i][7] ?? '',
        upd.browser ?? dataRows[i][8] ?? '',
        upd.status ?? dataRows[i][9] ?? '',
        proofCell,
        upd.note ?? dataRows[i][11] ?? '',
      ]];
      await copyAndPasteTsv(page, `F${sheetRow}`, formatTsvForPaste(vals));
      if (upd.proofUrl) {
        await jumpToCell(page, `K${sheetRow}`);
        await page.keyboard.press('Tab').catch(() => {});
        await page.waitForTimeout(250);
      }
      dataRows[i][6] = vals[0][1];
      updated++;
    }
    const rLow = String(dataRows[i][6] || '').trim().toLowerCase();
    if (rLow === 'pass') pass++;
    else if (rLow === 'fail') fail++;
    else if (rLow === 'n/a' || rLow === 'na') na++;
  }
  await copyAndPasteTsv(page, 'K7', formatTsvForPaste([[String(pass)], [String(fail)], [String(na)]]));
  await waitForSheetSaved(page);
  return { updated, pass, fail, na };
}

export { parseSheetTabsFromHtml, findMatchingSheetTab };
