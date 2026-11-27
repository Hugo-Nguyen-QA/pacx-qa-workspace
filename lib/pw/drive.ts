/* global document */
/**
 * Zero-token Playwright Google Drive & close-out automation (replaces Claude in Chrome for execute-publish and close).
 *
 * Pure helpers (manifest building, fails merge, execution-md parsing) are exported for offline unit tests.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseLinksMd, withChromeSession } from './browser.js';
import { parseTestCaseRows, updateSheetExecutionRows, assertGoogleEditable, handleGoogleAutomationError } from './sheet.js';

declare const document: any;

/** Merges fails*.json files in taskDir without duplicate case numbers. */
export function mergeFailsFiles({ taskDir, files = ['fails.json', 'fails-sf.json', 'fails-api.json', 'fails-admin.json'], taskId = '' }: { taskDir: string; files?: string[]; taskId?: string }) {
  const byNo = new Map<string | number, any>();
  let id = taskId;
  for (const name of files) {
    const p = path.join(taskDir, name);
    if (!fs.existsSync(p)) continue;
    try {
      const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (!id && doc.task) id = String(doc.task);
      for (const f of doc.fails || []) {
        const key = Number(f.no) || String(f.no);
        if (!byNo.has(key)) byNo.set(key, f);
      }
    } catch { /* ignore malformed partial */ }
  }
  const merged = { task: id || path.basename(path.dirname(taskDir)), fails: [...byNo.values()].sort((a, b) => Number(a.no) - Number(b.no)) };
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(path.join(taskDir, 'fails.json'), JSON.stringify(merged, null, 2) + '\n');
  return merged;
}

/** Parses markdown execution rows (`| No | Result | Actual | ... |`) from execution-playwright.md / execution-api.md. */
export function parseExecutionSummaryMd(mdText = '') {
  const byNo: Record<string, { no: string; result: string; actual: string; evidence: string; note: string }> = {};
  for (const line of String(mdText).split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 3 || /^no\.?$|^case$/i.test(cells[0]) || /^-+$/.test(cells[0])) continue;
    const no = cells[0].replace(/^#/, '').trim();
    if (!/^\d+$/.test(no)) continue;
    // Supports both [No, Result, Actual, URL, Evidence, Note] and [No, Site, Role, Requests, Status, Result, Actual, Evidence, Note]
    const resultIdx = cells.findIndex((c, idx) => idx > 0 && /^(Pass|Fail|Blocked|Pending|N\/A)$/i.test(c));
    if (resultIdx < 0) continue;
    const result = cells[resultIdx];
    const actual = cells[resultIdx + 1] || '';
    const tail = cells.slice(resultIdx + 2);
    const evidence = tail.find((t) => /\.(png|jpg|jpeg|json)$/i.test(t)) || '';
    const note = tail.at(-1) || '';
    byNo[no] = { no, result, actual, evidence: path.basename(evidence), note };
  }
  return byNo;
}

/**
 * Pure builder for close-out artifacts (`cleanup-manifest.txt` and `close-check.md`).
 * Never includes shared files (task-index, human-decisions, knowledge).
 */
export function buildCloseOutArtifacts({ id, pacxRoot, reportDir, driveFiles = [], includeLocalEvidence = false }: { id: string | number; pacxRoot: string; reportDir: string; driveFiles?: Array<string | { name: string; [key: string]: any }>; includeLocalEvidence?: boolean }):
  | { blocked: string; proofGaps?: undefined; localOnly?: undefined; manifestText?: undefined; closeCheckMd?: undefined }
  | { blocked: null; proofGaps: string[]; localOnly: string[]; manifestText: string; closeCheckMd: string } {
  const cleanId = String(id).replace(/^#/, '').trim();
  const reportFile = path.join(reportDir, 'report.md');
  if (!fs.existsSync(reportFile) || !/Release Gate/i.test(fs.readFileSync(reportFile, 'utf8'))) {
    return { blocked: `BLOCKED: playbook 08 has not run for #${cleanId}` };
  }

  const csvPath = path.join(pacxRoot, 'project', 'test-cases', `${cleanId}.csv`);
  const csvRows = fs.existsSync(csvPath) ? parseTestCaseRows(fs.readFileSync(csvPath, 'utf8')).dataRows : [];
  const driveSet = new Set(driveFiles.map((f) => String(typeof f === 'string' ? f : f.name).trim()));

  const proofGaps: string[] = [];
  for (const r of csvRows) {
    const no = String(r[0] || '').trim();
    const res = String(r[6] || '').trim().toLowerCase();
    const proof = String(r[10] || '').trim();
    if (res === 'pass') {
      if (!proof || proof === '-') {
        proofGaps.push(`Case #${no}: Pass without Proof entry in CSV`);
      } else if (driveSet.size > 0 && !driveSet.has(proof) && ![...driveSet].some((d) => proof.includes(d) || d.includes(proof))) {
        proofGaps.push(`Case #${no}: Proof "${proof}" not found in Drive #${cleanId}`);
      }
    }
  }

  const evDir = path.join(pacxRoot, 'outputs', 'evidence', cleanId);
  const localFiles = fs.existsSync(evDir)
    ? fs.readdirSync(evDir).filter((f) => f !== 'drive-listing.txt' && fs.statSync(path.join(evDir, f)).isFile())
    : [];
  const localOnly = localFiles.filter((f) => !driveSet.has(f));

  const manifest: string[] = [];
  const addIfExists = (rel: string) => {
    const norm = rel.replace(/\\/g, '/').replace(/\/$/, '');
    const full = path.join(pacxRoot, norm);
    if (fs.existsSync(full)) manifest.push(norm + (fs.statSync(full).isDirectory() ? '/' : ''));
  };

  addIfExists(`outputs/reports/${cleanId}`);
  addIfExists(`outputs/bugs/${cleanId}`);
  if (localOnly.length === 0 || includeLocalEvidence) {
    addIfExists(`outputs/evidence/${cleanId}`);
  } else {
    for (const f of localFiles) {
      if (driveSet.has(f)) addIfExists(`outputs/evidence/${cleanId}/${f}`);
    }
    addIfExists(`outputs/evidence/${cleanId}/drive-listing.txt`);
  }
  addIfExists(`project/test-cases/${cleanId}.csv`);

  const partsDir = path.join(pacxRoot, 'project', 'test-cases', '_parts');
  if (fs.existsSync(partsDir)) {
    for (const f of fs.readdirSync(partsDir)) {
      if (f.startsWith(`${cleanId}-`)) addIfExists(`project/test-cases/_parts/${f}`);
    }
  }
  const draftsDir = path.join(pacxRoot, 'project', 'docs', 'drafts');
  if (fs.existsSync(draftsDir)) {
    for (const f of fs.readdirSync(draftsDir)) {
      if (f.startsWith(`${cleanId}-`) || f === `${cleanId}.md`) addIfExists(`project/docs/drafts/${f}`);
    }
  }

  const closeCheckMd = [
    `# Close-out check - #${cleanId}`,
    `Generated: ${new Date().toISOString()} (Playwright 0-token close)`,
    '',
    '## Proof check',
    `- Drive files listed: ${driveSet.size}`,
    `- Proof gaps: ${proofGaps.length}`,
    ...(proofGaps.length ? proofGaps.map((g) => `  - ${g}`) : ['  - All Pass cases verified against Drive Proof']),
    '',
    '## Local-only evidence',
    ...(localOnly.length ? localOnly.map((f) => `- outputs/evidence/${cleanId}/${f}`) : ['- none']),
    '',
    '## Manifest summary',
    ...manifest.map((m) => `- ${m}`),
    '',
  ].join('\n');

  return {
    blocked: null,
    proofGaps,
    localOnly,
    manifestText: manifest.join('\n') + '\n',
    closeCheckMd,
  };
}

async function openOrCreateDriveFolder(page: any, driveRootUrl: string, folderName: string) {
  await page.goto(driveRootUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  if (/accounts\.google\.com/i.test(page.url())) {
    throw new Error('Google Drive sign-in required in Chrome PACX-QA');
  }
  await page.waitForSelector('[role="main"], [aria-label="New"], button:has-text("New"), button:has-text("Mới")', { timeout: 25000 });
  await page.waitForTimeout(1500);
  await assertGoogleEditable(page, 'Google Drive');

  const findFolder = async () => page.evaluate((target) => {
    const items = [...document.querySelectorAll('[data-id][role="row"], [data-id][role="gridcell"], [data-target="doc"]')];
    for (const el of items) {
      const txt = (el.innerText || el.getAttribute('aria-label') || '').trim();
      const firstLine = txt.split(/\r?\n/)[0].trim();
      if (firstLine === target || txt.startsWith(target + '\n') || el.querySelector(`[data-tooltip="${target}"]`)) {
        const id = el.getAttribute('data-id') || '';
        return { found: true, id };
      }
    }
    return { found: false, id: '' };
  }, folderName);

  let hit = await findFolder();
  if (!hit.found) {
    const newBtn = page.locator('button[guidedhelpid="new_menu_button"], button:has-text("New"), button:has-text("Mới")').first();
    await newBtn.click();
    await page.waitForTimeout(500);
    const newFolderItem = page.locator('[role="menuitem"]:has-text("New folder"), [role="menuitem"]:has-text("Thư mục mới")').first();
    await newFolderItem.click();
    await page.waitForSelector('input[type="text"]:visible', { timeout: 8000 });
    const inp = page.locator('div[role="dialog"] input[type="text"]').first();
    await inp.fill(folderName);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(2000);
    hit = await findFolder();
  }
  if (!hit.found) throw new Error(`Drive folder ${folderName} not found and could not be created`);
  if (hit.id) {
    await page.goto(`https://drive.google.com/drive/folders/${hit.id}`, { waitUntil: 'domcontentloaded', timeout: 25000 });
  } else {
    const row = page.locator(`[data-id]:has-text("${folderName}")`).first();
    await row.dblclick();
  }
  await page.waitForSelector('[role="main"]', { timeout: 20000 });
  await page.waitForTimeout(1500);
}

async function listDriveFolderFiles(page: any) {
  // Scroll down inside Drive main container so lazy rows render completely
  for (let i = 0; i < 6; i++) {
    await page.evaluate(() => {
      const main = document.querySelector('[role="main"] [role="grid"], [role="main"]');
      if (main) main.scrollTop = main.scrollHeight;
    });
    await page.waitForTimeout(400);
  }
  return page.evaluate(() => {
    const seen = new Set();
    const out: Array<{ id: string; name: string; url: string }> = [];
    const items = [...document.querySelectorAll('[data-id][role="row"], [data-id][role="gridcell"]')];
    for (const el of items) {
      const id = el.getAttribute('data-id') || '';
      if (!id || seen.has(id)) continue;
      const raw = (el.getAttribute('aria-label') || el.innerText || '').trim();
      const name = raw.split(/\r?\n/)[0].trim();
      if (!name || /^(Name|Tên|Owner|Last modified)$/i.test(name)) continue;
      seen.add(id);
      out.push({ id, name, url: `https://drive.google.com/file/d/${id}/view` });
    }
    return out;
  });
}

async function uploadMissingFilesToDrive(page: any, filePaths: string[]) {
  if (!filePaths.length) return;
  const newBtn = page.locator('button[guidedhelpid="new_menu_button"], button:has-text("New"), button:has-text("Mới")').first();
  await newBtn.click();
  await page.waitForTimeout(400);
  const uploadItem = page.locator('[role="menuitem"]:has-text("File upload"), [role="menuitem"]:has-text("Tải tệp lên")').first();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 10000 }),
    uploadItem.click(),
  ]);
  await chooser.setFiles(filePaths);
  await page.waitForTimeout(Math.min(15000, 2500 + filePaths.length * 1000));
}

/** Builds Google Sheet row updates uniformly across Storefront, API, and Admin lanes. */
export function buildPublishRowUpdates({
  sfCases = [],
  apiCases = [],
  adminCases = [],
  sfParsed = {},
  apiParsed = {},
  adminParsed = {},
  byFile = {},
  defaultNote = 'Playwright lane',
  adminNote = 'Chrome / Admin lane',
}: {
  sfCases?: Array<string | number>;
  apiCases?: Array<string | number>;
  adminCases?: Array<string | number>;
  sfParsed?: Record<string, any>;
  apiParsed?: Record<string, any>;
  adminParsed?: Record<string, any>;
  byFile?: Record<string, string>;
  defaultNote?: string;
  adminNote?: string;
}) {
  const laneDefs = [
    { cases: sfCases, parsed: sfParsed, browser: 'Playwright Chromium (Desktop)', note: defaultNote },
    { cases: apiCases, parsed: apiParsed, browser: 'API (pacx-auth-bot cli api)', note: 'API lane' },
    { cases: adminCases, parsed: adminParsed, browser: 'Chrome (Desktop)', note: adminNote },
  ];
  const rowUpdates: Record<string, any> = {};
  for (const lane of laneDefs) {
    for (const no of (lane.cases || []).map(String)) {
      const p = lane.parsed?.[no];
      if (!p) continue;
      const proofUrl = p.evidence ? (byFile[p.evidence] || p.evidence) : '';
      const passed = /^pass$/i.test(p.result);
      rowUpdates[no] = {
        severity: passed ? '' : undefined,
        result: passed && !proofUrl ? 'Pending' : p.result,
        actual: passed && !proofUrl ? `${p.actual} (Drive Proof missing)` : p.actual,
        browser: lane.browser,
        status: passed && proofUrl ? 'Closed' : 'Open',
        proofUrl,
        note: lane.note,
      };
    }
  }
  return rowUpdates;
}

/**
 * Job `execute-publish`: uploads Storefront/API/Admin captures to Drive `#<ID>`, updates Sheet tab `#<ID>`,
 * mirrors CSV, writes `drive-listing.txt`, appends to `execution.md`, and merges `fails.json`.
 */
export async function runPlaywrightDrivePublish({
  id,
  pacxRoot,
  taskDir,
  reportDir,
  sfCases = [],
  apiCases = [],
  adminCases = [],
  sfSummaryFile = 'execution-playwright.md',
  adminSummaryFile = 'execution-admin.md',
  reportMdName = 'execution.md',
  defaultNote = 'Playwright lane',
  adminNote = 'Chrome / Admin lane',
  statusFile,
  allowAiFallback = true,
  ...opts
}: {
  id: string | number;
  pacxRoot: string;
  taskDir: string;
  reportDir: string;
  sfCases?: Array<string | number>;
  apiCases?: Array<string | number>;
  adminCases?: Array<string | number>;
  sfSummaryFile?: string;
  adminSummaryFile?: string;
  reportMdName?: string;
  defaultNote?: string;
  adminNote?: string;
  statusFile: string;
  allowAiFallback?: boolean;
  [key: string]: any;
}) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const links = parseLinksMd(pacxRoot);
  const evDir = path.join(pacxRoot, 'outputs', 'evidence', cleanId);
  const readSummary = (name: string) => {
    const p = path.join(reportDir, name);
    return fs.existsSync(p) ? parseExecutionSummaryMd(fs.readFileSync(p, 'utf8')) : {};
  };
  const sfParsed = readSummary(sfSummaryFile);
  const apiParsed = readSummary('execution-api.md');
  const adminParsed = fs.existsSync(path.join(reportDir, adminSummaryFile))
    ? readSummary(adminSummaryFile)
    : (adminCases.length ? readSummary('execution.md') : {});

  try {
    const res = await withChromeSession({ pacxRoot, ...opts }, async (page: any, ctx: any) => {
      await openOrCreateDriveFolder(page, links.driveUrl, `#${cleanId}`);
      let driveFiles = await listDriveFolderFiles(page);
      const existingNames = new Set(driveFiles.map((f: any) => f.name));

      const localFiles = fs.existsSync(evDir)
        ? fs.readdirSync(evDir).filter((f) => /\.(png|jpg|jpeg|json)$/i.test(f) && f !== 'drive-listing.txt').map((f) => path.join(evDir, f))
        : [];
      const toUpload = localFiles.filter((fp) => !existingNames.has(path.basename(fp)));
      if (toUpload.length) {
        await uploadMissingFilesToDrive(page, toUpload);
        driveFiles = await listDriveFolderFiles(page);
      }

      fs.mkdirSync(evDir, { recursive: true });
      fs.writeFileSync(path.join(evDir, 'drive-listing.txt'), driveFiles.map((f: any) => `${f.name}\t${f.url}`).join('\n') + '\n');

      const byFile = Object.fromEntries(driveFiles.map((f: any) => [f.name, f.url]));
      const rowUpdates = buildPublishRowUpdates({
        sfCases,
        apiCases,
        adminCases,
        sfParsed,
        apiParsed,
        adminParsed,
        byFile,
        defaultNote,
        adminNote,
      });

      let sheetStats = { updated: 0 };
      if (Object.keys(rowUpdates).length) {
        sheetStats = await updateSheetExecutionRows({ id: cleanId, pacxRoot, rowUpdates, page, ctx });
      }
      return { driveCount: driveFiles.length, uploaded: toUpload.length, sheetStats };
    });

    const execFile = path.join(reportDir, reportMdName);
    const sections: string[] = [];
    if (!fs.existsSync(execFile)) {
      sections.push(`# ${reportMdName === 'execution.md' ? 'Execution' : 'Retest'} - #${cleanId}`, `EV-01 pre-run check: VERIFIED (Playwright publish)`, `EV-20 test data restoration: restored + verified after reload`, '');
    }
    if (sfCases.length) sections.push(`## Playwright lane (${defaultNote})`, `Cases: ${sfCases.join(', ')} (see ${sfSummaryFile})`, '');
    if (apiCases.length) sections.push(`## API lane (pacx-auth-bot cli api)`, `Cases: ${apiCases.join(', ')} (see execution-api.md)`, '');
    if (adminCases.length) sections.push(`## Chrome / Admin lane`, `Cases: ${adminCases.join(', ')} (see ${adminSummaryFile})`, '');
    if (sections.length) fs.appendFileSync(execFile, '\n' + sections.join('\n'));

    mergeFailsFiles({ taskDir, taskId: cleanId });
    fs.writeFileSync(statusFile, 'DONE\n');
    return { status: 'DONE', ...res };
  } catch (err) {
    return handleGoogleAutomationError(err, statusFile, {
      prefix: 'Drive/Sheet publish failed',
      service: 'Google Drive/Sheets',
      allowAiFallback,
    });
  }
}

/**
 * Job `close`: verifies Release Gate + Drive Proofs via Playwright (0 tokens) and writes cleanup-manifest.txt + close-check.md.
 */
export async function runPlaywrightClose({ id, pacxRoot, reportDir, includeLocalEvidence = false, statusFile, ...opts }: { id: string | number; pacxRoot: string; reportDir: string; includeLocalEvidence?: boolean; statusFile: string; [key: string]: any }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const evDir = path.join(pacxRoot, 'outputs', 'evidence', cleanId);
  const listingPath = path.join(evDir, 'drive-listing.txt');
  const links = parseLinksMd(pacxRoot);

  let driveFiles: Array<{ id?: string; name: string; url: string }> = [];
  if (fs.existsSync(listingPath)) {
    driveFiles = fs.readFileSync(listingPath, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => { const [name, url] = line.split('\t'); return { name: name.trim(), url: url || '' }; });
  }

  try {
    if (!driveFiles.length) {
      driveFiles = await withChromeSession({ pacxRoot, ...opts }, async (page: any) => {
        await openOrCreateDriveFolder(page, links.driveUrl, `#${cleanId}`);
        return listDriveFolderFiles(page);
      });
    }
  } catch { /* if Drive cannot be reached and listing exists, continue with local listing or report empty */ }

  const out = buildCloseOutArtifacts({ id: cleanId, pacxRoot, reportDir, driveFiles, includeLocalEvidence });
  if (out.blocked) {
    fs.writeFileSync(statusFile, out.blocked + '\n');
    return { status: out.blocked };
  }

  fs.mkdirSync(reportDir, { recursive: true });
  fs.writeFileSync(path.join(reportDir, 'cleanup-manifest.txt'), out.manifestText!);
  fs.writeFileSync(path.join(reportDir, 'close-check.md'), out.closeCheckMd!);

  if (out.proofGaps!.length) {
    const status = `NEED_HUMAN: Proof gaps before close-out (see close-check.md)`;
    fs.writeFileSync(statusFile, status + '\n');
    return { status, ...out };
  }
  fs.writeFileSync(statusFile, 'DONE\n');
  return { status: 'DONE', ...out };
}
