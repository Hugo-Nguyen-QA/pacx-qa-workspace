/* global document, window, ClipboardItem */
/**
 * Zero-token Playwright documentation helpers (MODE DOC, playbook 07):
 *  - Gate check: verifies all rows in CSV are Pass (0 AI tokens before starting AI)
 *  - `doc-prep`: fetches live Google Doc outline, target section + neighbours, cover/Version Summary via Chrome session
 *  - `doc-diagrams`: renders Mermaid `.mmd` sources to PNG using default theme in headless Playwright (no helper-tab hack)
 *  - `doc-publish`: converts `doc-draft.md` -> clean Google Docs Rich HTML (`doc-draft.html`) & safely attempts Playwright clipboard append when adding new sections, with `doc-verify` auto-rollback to AI
 *  - `doc-verify`: checks live Doc text after edit (target updated, next heading intact, version row present)
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseLinksMd, withChromeSession, withHeadlessBrowser } from './browser.js';
import { parseTestCaseRows } from './sheet.js';

declare const document: any;
declare const window: any;
declare const ClipboardItem: any;

interface DocHeading {
  num: string;
  title: string;
  full: string;
  lineIdx: number;
}

/** Checks deterministically that every test case row in CSV is Pass before spending Doc tokens. */
export function checkCsvAllPassed(csvText = ''): { ok: boolean; reason: string; nonPass: Array<{ no: string; result: string; status: string }>; total?: number } {
  const { dataRows } = parseTestCaseRows(csvText);
  if (!dataRows.length) return { ok: false, reason: 'CSV has 0 test case rows', nonPass: [] };
  const nonPass: Array<{ no: string; result: string; status: string }> = [];
  for (const r of dataRows) {
    const res = String(r[6] || '').trim();
    if (res.toLowerCase() !== 'pass') {
      nonPass.push({ no: r[0], result: res || '(empty)', status: r[9] || '' });
    }
  }
  return {
    ok: nonPass.length === 0,
    total: dataRows.length,
    nonPass,
    reason: nonPass.length
      ? `${nonPass.length}/${dataRows.length} case(s) not Pass (${nonPass.slice(0, 5).map((x) => `#${x.no}:${x.result}`).join(', ')})`
      : 'All Pass',
  };
}

/**
 * Extracts outline headings, latest Version Summary version, target scope slice,
 * and next sibling heading from plain-text Google Doc export.
 */
export function parseDocOutlineAndSection(docText = '', scope = '', maxSectionChars = 20000) {
  const clean = String(docText || '').replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/);

  // Extract numbered headings like "3.2.3 Order List Visibility..." (skipping TOC lines with tab, dots, or 2+ spaces before page number)
  const rawHeadings: DocHeading[] = [];
  const headingRx = /^(\d+(?:\.\d+){0,4})\.?\s+([A-Z0-9][^\t]{2,110})$/;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || /\t\d+$/.test(line) || /\.{4,}\s*\d+$/.test(line) || /\s{2,}\d+$/.test(line)) continue;
    const m = headingRx.exec(line);
    if (m) rawHeadings.push({ num: m[1], title: m[2].trim(), full: line, lineIdx: i });
  }

  // Compute non-empty body size under each raw heading so duplicate entries in Version Summary never shadow the real body
  const bodySizeOf = (idx: number) => {
    const cur = rawHeadings[idx];
    const depth = cur.num.split('.').length;
    let nextLine = Math.min(lines.length, cur.lineIdx + 180);
    for (let j = idx + 1; j < rawHeadings.length; j++) {
      if (rawHeadings[j].num.split('.').length <= depth) {
        nextLine = rawHeadings[j].lineIdx;
        break;
      }
    }
    let nonEmpty = 0;
    for (let k = cur.lineIdx + 1; k < nextLine; k++) {
      if (lines[k].trim()) nonEmpty++;
    }
    return nonEmpty;
  };

  // Deduplicate by heading number, keeping the richest/body occurrence in document order
  const bestIdxByNum = new Map<string, { idx: number; score: number }>();
  rawHeadings.forEach((h, idx) => {
    const score = bodySizeOf(idx);
    const prev = bestIdxByNum.get(h.num);
    if (!prev || score > prev.score || (score === prev.score && idx > prev.idx)) {
      bestIdxByNum.set(h.num, { idx, score });
    }
  });
  const keepIndices = new Set([...bestIdxByNum.values()].map((x) => x.idx));
  const headings = rawHeadings.filter((_, idx) => keepIndices.has(idx));

  // Extract latest semantic version from cover or Version Summary
  const versions = [...clean.matchAll(/\b(\d+\.\d+\.\d+)\b/g)].map((m) => m[1]);
  const latestVersion = versions[0] || '';

  // Find Revision/Version Summary lines
  const verIdx = lines.findIndex((l) => /Version\s+Summary|Revision\s+History/i.test(l));
  const versionExcerpt = verIdx >= 0
    ? lines.slice(Math.max(0, verIdx - 1), verIdx + 30).join('\n').trim()
    : lines.slice(0, 35).join('\n').trim();

  // Locate matching heading(s) for DOC_SCOPE (strip trailing TOC page numbers; by number prefix first, then phrase match)
  const scopeStr = String(scope || '').replace(/\s{2,}\d+$/, '').trim();
  const numMatch = /\b(\d+(?:\.\d+){0,4})\b/.exec(scopeStr);
  let targetIdx = -1;
  if (numMatch) {
    targetIdx = headings.findIndex((h) => h.num === numMatch[1]);
  }
  if (targetIdx < 0 && scopeStr) {
    const words = scopeStr.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(/\s+/).filter((w) => w.length >= 3);
    let bestScore = 0;
    headings.forEach((h, idx) => {
      const low = h.full.toLowerCase();
      const sc = words.filter((w) => low.includes(w)).length;
      if (sc > bestScore) { bestScore = sc; targetIdx = idx; }
    });
  }

  let sectionText = '';
  let targetHeading: DocHeading | null = null;
  let nextHeading: DocHeading | null = null;
  let prevHeading: DocHeading | null = null;

  if (targetIdx >= 0) {
    targetHeading = headings[targetIdx];
    prevHeading = targetIdx > 0 ? headings[targetIdx - 1] : null;
    const targetDepth = targetHeading.num.split('.').length;
    for (let j = targetIdx + 1; j < headings.length; j++) {
      if (headings[j].num.split('.').length <= targetDepth) {
        nextHeading = headings[j];
        break;
      }
    }
    const startLine = Math.max(0, targetHeading.lineIdx - 2);
    const endLine = nextHeading ? Math.min(lines.length, nextHeading.lineIdx + 5) : Math.min(lines.length, startLine + 240);
    sectionText = lines.slice(startLine, endLine).join('\n').slice(0, maxSectionChars);
  }

  return {
    totalLines: lines.length,
    latestVersion,
    headings: headings.slice(0, 120),
    targetHeading,
    prevHeading,
    nextHeading,
    versionExcerpt,
    sectionText,
  };
}

/** Extracts ```mermaid fenced blocks from markdown or draft text. */
export function extractMermaidBlocks(text = '') {
  const blocks: string[] = [];
  const rx = /```mermaid\s*\r?\n([\s\S]*?)```/gi;
  let m;
  while ((m = rx.exec(String(text))) !== null) {
    const code = m[1].trim();
    if (code) blocks.push(code);
  }
  return blocks;
}

/** Post-edit verification on exported Google Doc text (0 AI tokens). */
export function verifyPostEditDocText({ docText = '', targetHeading = '', nextHeading = '', expectedVersion = '' }: { docText?: string; targetHeading?: string; nextHeading?: string; expectedVersion?: string }) {
  const errors: string[] = [];
  if (!docText || docText.length < 200) {
    errors.push('Live Doc export text empty or too short');
    return { ok: false, errors };
  }
  if (targetHeading && !docText.includes(targetHeading)) {
    errors.push(`Target heading missing after edit: "${targetHeading}"`);
  }
  if (nextHeading && !docText.includes(nextHeading)) {
    errors.push(`Next sibling heading missing or overwritten: "${nextHeading}"`);
  }
  if (expectedVersion && !docText.includes(expectedVersion)) {
    errors.push(`Expected version "${expectedVersion}" not found in updated Doc`);
  }
  return { ok: errors.length === 0, errors };
}

export async function fetchDocPlainText(page: any, docId: string, docUrl: string) {
  const exportUrl = `https://docs.google.com/document/d/${docId}/export?format=txt`;
  const r = await page.request.get(exportUrl, { timeout: 25000 }).catch(() => null);
  if (r && r.ok()) {
    const body = await r.text();
    if (body && !/<!doctype html|<html/i.test(body.slice(0, 300))) {
      return { source: 'docs-export-txt', text: body, outlineDom: [] };
    }
  }
  // Fallback: open Doc in browser and extract left navigation outline items
  await page.goto(docUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  if (/accounts\.google\.com/i.test(page.url())) {
    throw new Error('Google Docs not logged in in Chrome PACX-QA');
  }
  await page.waitForSelector('.kix-appview-editor, .docs-title-input', { timeout: 20000 });
  await page.waitForTimeout(2500);
  const domOutline = await page.evaluate(() => {
    const items = [...document.querySelectorAll('.navigation-item-content, [role="treeitem"]')];
    return items.map((el) => (el.textContent || '').trim()).filter(Boolean);
  });
  return { source: 'docs-dom-outline', text: domOutline.join('\n'), outlineDom: domOutline };
}

/**
 * Job `doc-prep` (0 AI tokens): verifies CSV Pass-only precondition + fetches live Google Doc
 * outline, Version Summary, and target section into `orchestrator/doc-context.md`.
 */
export async function runPlaywrightDocPrep({
  id,
  scope,
  pacxRoot,
  taskDir,
  reportDir,
  statusFile,
  allowMissingCsv = false,
  targetTaskId = null,
  preloadedDocText = null,
  scanContext = null,
  ...opts
}: {
  id: string | number;
  scope: string;
  pacxRoot: string;
  taskDir: string;
  reportDir: string;
  statusFile: string;
  allowMissingCsv?: boolean;
  targetTaskId?: string | null;
  preloadedDocText?: string | null;
  scanContext?: Record<string, any> | null;
  [key: string]: any;
}) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const csvTaskId = String(targetTaskId || cleanId).replace(/^#/, '').trim();
  const csvPath = path.join(pacxRoot, 'project', 'test-cases', `${csvTaskId}.csv`);
  let passCheck: { ok: boolean; total?: number; nonPass: any[]; reason: string } = { ok: false, total: 0, nonPass: [], reason: 'No task CSV' };
  if (!fs.existsSync(csvPath)) {
    if (!allowMissingCsv) {
      const msg = `BLOCKED: project/test-cases/${csvTaskId}.csv missing (cannot verify all-Pass precondition)`;
      fs.writeFileSync(statusFile, msg + '\n');
      return { status: msg };
    }
    passCheck = { ok: false, total: 0, nonPass: [], reason: `No CSV for #${csvTaskId}; Hugo confirmed scan-based Doc update` };
  } else {
    passCheck = checkCsvAllPassed(fs.readFileSync(csvPath, 'utf8'));
    if (!passCheck.ok && !allowMissingCsv) {
      const msg = `BLOCKED: feature not fully Pass, not documented (${passCheck.reason})`;
      fs.writeFileSync(statusFile, msg + '\n');
      return { status: msg };
    }
  }

  const links = parseLinksMd(pacxRoot);
  if (!links.docId) {
    const msg = 'BLOCKED: Official Google Doc URL missing in config/links.md';
    fs.writeFileSync(statusFile, msg + '\n');
    return { status: msg };
  }

  try {
    const docData = preloadedDocText
      ? { source: 'preloaded-doc', text: preloadedDocText, outlineDom: [] }
      : await withChromeSession({ pacxRoot, ...opts }, async (page: any) => {
          return fetchDocPlainText(page, links.docId, links.docUrl);
        });

    const parsed = parseDocOutlineAndSection(docData.text, scope);
    fs.mkdirSync(taskDir, { recursive: true });
    fs.mkdirSync(reportDir, { recursive: true });

    const csvLine = passCheck.ok
      ? `CSV Precondition: ${passCheck.total}/${passCheck.total} Pass verified`
      : `CSV Precondition: ${passCheck.reason} — Write clean confident prose grounded in staging source/context WITHOUT inline [NEEDS VERIFICATION] tags; record any needed live staging checks in doc-draft.json "pendingChecks" for Dashboard checkboxes`;

    const scanBlock = scanContext ? [
      '',
      '## Source Code (staging & main) + Live Staging Scan Context (0-token pre-collected)',
      scanContext.sourceSummary ? `### Source Diff / Modules\n${scanContext.sourceSummary}` : '',
      scanContext.stagingSummary ? `### Live Staging Web Observations\n${scanContext.stagingSummary}` : '',
      scanContext.note ? `### Hugo Instructions / Notes\n${scanContext.note}` : '',
    ].filter(Boolean) : [];

    const contextMd = [
      `# Live Google Doc Context (#${cleanId}, scope: "${scope}")`,
      `Fetched: ${new Date().toISOString()} via Playwright 0-token (${docData.source})`,
      `Doc URL: ${links.docUrl}`,
      csvLine,
      `Latest Version detected: ${parsed.latestVersion || '(check Version Summary below)'}`,
      `Target Heading: ${parsed.targetHeading ? parsed.targetHeading.full : '(not exact match — confirm from outline below)'}`,
      `Previous Heading: ${parsed.prevHeading ? parsed.prevHeading.full : '-'}`,
      `Next Boundary Heading (STOP BEFORE THIS): ${parsed.nextHeading ? parsed.nextHeading.full : '(end of doc)'}`,
      ...scanBlock,
      '',
      '## Live Document Outline (first 120 headings)',
      ...(parsed.headings.length ? parsed.headings.map((h) => `- ${h.full}`) : ['- (outline parsed from DOM/text; inspect below)']),
      '',
      '## Cover & Version Summary Excerpt',
      '```text',
      parsed.versionExcerpt || '(not found)',
      '```',
      '',
      '## Target Section Current Text (plus boundary)',
      '```text',
      parsed.sectionText || '(no matching section text extracted; check live outline above)',
      '```',
      '',
    ].join('\n');

    fs.writeFileSync(path.join(taskDir, 'doc-context.md'), contextMd);
    fs.writeFileSync(path.join(taskDir, 'doc-meta.json'), JSON.stringify({
      docId: links.docId,
      docUrl: links.docUrl,
      scope,
      latestVersion: parsed.latestVersion,
      targetHeading: parsed.targetHeading?.full || '',
      nextHeading: parsed.nextHeading?.full || '',
      csvTotalPass: passCheck.total,
    }, null, 2) + '\n');
    fs.writeFileSync(statusFile, 'DONE\n');
    return { status: 'DONE', passCheck, latestVersion: parsed.latestVersion };
  } catch (err) {
    const reason = String(err?.message || err).split(/\r?\n/)[0].slice(0, 220);
    const msg = `BLOCKED: Google Doc not readable (${reason})`;
    fs.writeFileSync(statusFile, msg + '\n');
    return { status: msg };
  }
}

/**
 * Job `doc-diagrams` (0 AI tokens): renders Mermaid diagrams from `doc-draft.json` / `doc-change-record.md`
 * to crisp PNGs (`outputs/reports/<ID>/doc-diagram-<n>.png`) using headless Playwright + Mermaid default theme.
 */
export async function runPlaywrightRenderMermaid({ id, pacxRoot, taskDir, reportDir, statusFile, ...opts }: { id: string | number; pacxRoot: string; taskDir: string; reportDir: string; statusFile: string; [key: string]: any }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const sources: string[] = [];
  const draftJsonPath = path.join(taskDir, 'doc-draft.json');
  if (fs.existsSync(draftJsonPath)) {
    try {
      const d = JSON.parse(fs.readFileSync(draftJsonPath, 'utf8'));
      for (const mmd of d.diagrams || []) {
        if (typeof mmd === 'string' && mmd.trim()) sources.push(mmd.trim());
        else if (mmd?.source) sources.push(String(mmd.source).trim());
      }
    } catch { /* ignore malformed json */ }
  }
  if (!sources.length) {
    const recPath = path.join(pacxRoot, 'project', 'docs', 'drafts', `${cleanId}-doc-change-record.md`);
    if (fs.existsSync(recPath)) sources.push(...extractMermaidBlocks(fs.readFileSync(recPath, 'utf8')));
  }
  if (!sources.length) {
    fs.writeFileSync(statusFile, 'DONE\n');
    return { status: 'DONE', rendered: [] };
  }

  fs.mkdirSync(reportDir, { recursive: true });
  const rendered: string[] = [];
  try {
    await withHeadlessBrowser({ pacxRoot, ...opts }, async (page: any) => {
      for (let i = 0; i < sources.length; i++) {
        const mmdCode = sources[i];
        const mmdPath = path.join(reportDir, `doc-diagram-${i + 1}.mmd`);
        const pngPath = path.join(reportDir, `doc-diagram-${i + 1}.png`);
        fs.writeFileSync(mmdPath, mmdCode + '\n');

        const html = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;padding:16px;background:#ffffff;display:inline-block;}</style></head><body><div id="d"></div><script src="https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js"></script><script>window.renderChart=async(src)=>{mermaid.initialize({startOnLoad:false,theme:'default',flowchart:{curve:'basis',htmlLabels:false}});const {svg}=await mermaid.render('msvg',src);document.getElementById('d').innerHTML=svg;};</script></body></html>`;
        await page.setContent(html, { waitUntil: 'load', timeout: 25000 });
        await page.evaluate((src: string) => window.renderChart(src), mmdCode);
        const svgLoc = page.locator('#d svg').first();
        await svgLoc.waitFor({ state: 'visible', timeout: 10000 });
        await svgLoc.screenshot({ path: pngPath });
        rendered.push(pngPath);
      }
    });
    fs.writeFileSync(statusFile, 'DONE\n');
    return { status: 'DONE', rendered };
  } catch (err) {
    // Non-fatal: report warning path if CDN blocked offline so AI fallback or text notes handle it
    const reason = String(err?.message || err).split(/\r?\n/)[0].slice(0, 180);
    const msg = `DONE (diagram render skipped: ${reason})`;
    fs.writeFileSync(statusFile, 'DONE\n');
    return { status: 'DONE', warning: msg, rendered };
  }
}

/** Post-edit verification (0 AI tokens) confirming live Doc retained headings and received version update. */
export async function runPlaywrightDocVerify({ pacxRoot, taskDir, expectedVersion = '', ...opts }: { pacxRoot: string; taskDir: string; expectedVersion?: string; [key: string]: any }) {
  const metaPath = path.join(taskDir, 'doc-meta.json');
  const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : null;
  if (!meta?.docId) return { ok: true, skipped: true };

  try {
    const docData = await withChromeSession({ pacxRoot, ...opts }, (page: any) => fetchDocPlainText(page, meta.docId, meta.docUrl));
    const check = verifyPostEditDocText({
      docText: docData.text,
      targetHeading: meta.targetHeading,
      nextHeading: meta.nextHeading,
      expectedVersion,
    });
    fs.writeFileSync(path.join(taskDir, 'doc-verify.json'), JSON.stringify({ checkedAt: new Date().toISOString(), ...check }, null, 2) + '\n');
    return check;
  } catch (err) {
    return { ok: false, errors: [String(err?.message || err)] };
  }
}

function escapeHtml(s: unknown) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function inlineMdToHtml(s: unknown) {
  return escapeHtml(s)
    .replace(/`([^`]+)`/g, '<code style="background:#f1f3f4;padding:1px 4px;border-radius:3px;">$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

/**
 * Converts Markdown doc draft to Google-Docs-compatible Rich HTML (horizontal-rule tables without vertical borders).
 */
export function markdownToDocHtml(mdText = '') {
  const lines = String(mdText || '').split(/\r?\n/);
  const out: string[] = [];
  let inList = false;
  let inCode = false;
  let tableRows: string[][] = [];

  const flushList = () => { if (inList) { out.push('</ul>'); inList = false; } };
  const flushTable = () => {
    if (!tableRows.length) return;
    const rows = tableRows.filter((r) => !r.every((c) => /^:?-+:?$/.test(c.trim())));
    if (rows.length) {
      out.push('<table style="border-collapse:collapse;width:100%;margin:8px 0;">');
      rows.forEach((r, idx) => {
        const tag = idx === 0 ? 'th' : 'td';
        const bg = idx === 0 ? 'background:#f1f3f4;font-weight:600;' : '';
        const border = 'border-top:none;border-left:none;border-right:none;border-bottom:1px solid #d0d7de;padding:6px 8px;text-align:left;';
        out.push(`<tr>${r.map((c) => `<${tag} style="${bg}${border}">${inlineMdToHtml(c.trim())}</${tag}>`).join('')}</tr>`);
      });
      out.push('</table>');
    }
    tableRows = [];
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (/^```/.test(line.trim())) {
      flushList(); flushTable();
      out.push(inCode ? '</pre>' : '<pre style="background:#f6f8fa;padding:8px;border:1px solid #d0d7de;font-size:12px;">');
      inCode = !inCode;
      continue;
    }
    if (inCode) { out.push(escapeHtml(raw)); continue; }
    if (line.trim().startsWith('|') && line.includes('|', 1)) {
      flushList();
      tableRows.push(line.trim().split('|').slice(1, -1));
      continue;
    }
    flushTable();
    if (!line.trim()) { flushList(); continue; }
    const hm = /^(#{1,4})\s+(.+)$/.exec(line.trim());
    if (hm) {
      flushList();
      const lvl = Math.min(4, hm[1].length);
      out.push(`<h${lvl}>${inlineMdToHtml(hm[2])}</h${lvl}>`);
      continue;
    }
    const lm = /^[-*]\s+(.+)$/.exec(line.trim());
    if (lm) {
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push(`<li>${inlineMdToHtml(lm[1])}</li>`);
      continue;
    }
    flushList();
    out.push(`<p>${inlineMdToHtml(line.trim())}</p>`);
  }
  flushList();
  flushTable();
  return out.join('\n');
}

/** Writes `doc-draft.html` from `doc-draft.md` for zero-token Playwright clipboard / clean Rich-HTML Doc paste. */
export function prepareDocPublishBundle({ id, taskDir, reportDir }: { id: string | number; taskDir: string; reportDir: string; [key: string]: any }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const draftMdPath = path.join(reportDir, 'doc-draft.md');
  if (!fs.existsSync(draftMdPath)) return { ok: false, reason: `Missing outputs/reports/${cleanId}/doc-draft.md` };

  const mdText = fs.readFileSync(draftMdPath, 'utf8');
  const htmlBody = markdownToDocHtml(mdText);
  const htmlDoc = `<!doctype html><html><head><meta charset="utf-8"><title>Task #${cleanId} Doc Draft</title></head><body style="font-family:Arial,sans-serif;font-size:11pt;line-height:1.45;">\n${htmlBody}\n</body></html>\n`;
  const htmlFile = path.join(reportDir, 'doc-draft.html');
  fs.mkdirSync(reportDir, { recursive: true });
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(htmlFile, htmlDoc);
  return { ok: true, htmlFile, htmlBody, plainText: mdText };
}

/**
 * Playwright Google Docs Rich-HTML publisher hybrid (`0 AI tokens` when appending a new section cleanly):
 * prepares `doc-draft.html`, verifies no active co-editors, copies Rich HTML onto clipboard inside Chrome PACX-QA,
 * safely appends ONLY when adding a brand-new section before `nextHeading` (never deletes existing canvas ranges),
 * and automatically rolls back & falls back to AI `doc-publish` if post-edit verification or boundaries do not qualify.
 */
export async function runPlaywrightDocPublish({ id, scope, pacxRoot, taskDir, reportDir, expectedVersion = '', statusFile, ...opts }: { id: string | number; scope: string; pacxRoot: string; taskDir: string; reportDir: string; expectedVersion?: string; statusFile: string; [key: string]: any }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const bundle = prepareDocPublishBundle({ id: cleanId, taskDir, reportDir });
  if (!bundle.ok) {
    fs.writeFileSync(statusFile, 'SKIPPED\n');
    return { status: 'SKIPPED', fallbackAi: true, reason: bundle.reason };
  }

  const metaPath = path.join(taskDir, 'doc-meta.json');
  const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : null;
  if (!meta?.docId || !meta?.docUrl) {
    fs.writeFileSync(statusFile, 'SKIPPED\n');
    return { status: 'SKIPPED', fallbackAi: true, reason: 'doc-meta.json missing' };
  }

  try {
    const edited = await withChromeSession({ pacxRoot, ...opts }, async (page: any, ctx: any) => {
      await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'https://docs.google.com' }).catch(() => {});
      await page.goto(meta.docUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      if (/accounts\.google\.com/i.test(page.url())) throw new Error('Google Docs login required in Chrome PACX-QA');
      await page.waitForSelector('.kix-appview-editor', { timeout: 20000 });
      await page.waitForTimeout(2000);

      const otherEditors = await page.locator('.docs-presence-plus-widget, [aria-label*="collaborator" i], [data-tooltip*="collaborator" i]').count().catch(() => 0);
      if (otherEditors > 0) return { pasted: false, reason: 'Active co-editors detected in Doc' };

      const copied = await page.evaluate(async ({ html, plain }: { html: string; plain: string }) => {
        try {
          await (navigator as any).clipboard.write([new ClipboardItem({
            'text/html': new Blob([html], { type: 'text/html' }),
            'text/plain': new Blob([plain], { type: 'text/plain' }),
          })]);
          return true;
        } catch {
          return false;
        }
      }, { html: bundle.htmlBody, plain: bundle.plainText });

      // When targetHeading ALREADY exists in live Doc: leave Doc positioned on targetHeading + Rich-HTML in clipboard for AI (never blindly delete canvas ranges).
      if (meta.targetHeading) {
        await page.keyboard.press('Control+f');
        const findInp = page.locator('.docs-findinput-input').first();
        if (await findInp.isVisible({ timeout: 4000 }).catch(() => false)) {
          await findInp.fill(meta.targetHeading);
          await findInp.press('Enter');
          await page.waitForTimeout(400);
          await findInp.press('Escape');
        }
        return { pasted: false, reason: `Pre-positioned Chrome on "${meta.targetHeading}" with doc-draft.html on clipboard; deferring canvas merge to Chrome AI` };
      }

      if (!copied) return { pasted: false, reason: 'Clipboard HTML write blocked by browser policy' };

      const anchor = meta.nextHeading || scope;
      if (meta.nextHeading) {
        await page.keyboard.press('Control+f');
        const findInp = page.locator('.docs-findinput-input').first();
        await findInp.waitFor({ state: 'visible', timeout: 5000 });
        await findInp.fill(anchor);
        await findInp.press('Enter');
        await page.waitForTimeout(500);
        await findInp.press('Escape');
        await page.keyboard.press('Home');
        await page.keyboard.press('ArrowUp');
      } else {
        await page.locator('.kix-appview-editor').first().click({ timeout: 5000 });
        await page.keyboard.press('Control+End');
      }

      await page.keyboard.press('Enter');
      await page.keyboard.press('Control+v');
      await page.waitForTimeout(2500);

      // Update Table of Contents when present in live Doc
      const tocEl = page.locator('.kix-toc-renderer, [aria-label*="Table of contents" i]').first();
      if (await tocEl.isVisible().catch(() => false)) {
        await tocEl.click({ button: 'right' }).catch(() => {});
        const updItem = page.locator('[role="menuitem"]:has-text("Update table of contents")').first();
        if (await updItem.isVisible({ timeout: 2500 }).catch(() => false)) {
          await updItem.click().catch(() => {});
          await page.waitForTimeout(1000);
        } else {
          await page.keyboard.press('Escape').catch(() => {});
        }
      }

      const verifyData = await fetchDocPlainText(page, meta.docId, meta.docUrl);
      const check = verifyPostEditDocText({
        docText: verifyData.text,
        targetHeading: scope,
        nextHeading: meta.nextHeading,
        expectedVersion,
      });
      if (!check.ok) {
        await page.keyboard.press('Control+z');
        await page.waitForTimeout(1000);
        return { pasted: false, reason: `Post-paste verify failed (rolled back): ${check.errors.join('; ')}` };
      }
      return { pasted: true };
    });

    if (!edited.pasted) {
      fs.writeFileSync(statusFile, 'SKIPPED\n');
      return { status: 'SKIPPED', fallbackAi: true, reason: edited.reason, htmlFile: bundle.htmlFile };
    }

    fs.writeFileSync(path.join(reportDir, 'doc-report.md'), [
      `# Doc Report - #${cleanId}`,
      `STATUS: COMPLETED`,
      `Mode: Playwright Rich-HTML clipboard publish (0 AI tokens)`,
      `Scope: ${scope}`,
      `Verified: ${meta.docUrl}`,
      '',
      'please review the Doc and reply',
      '',
    ].join('\n'));
    fs.writeFileSync(statusFile, 'DONE\n');
    return { status: 'DONE', fallbackAi: false, htmlFile: bundle.htmlFile };
  } catch (err) {
    fs.writeFileSync(statusFile, 'SKIPPED\n');
    return { status: 'SKIPPED', fallbackAi: true, reason: String(err?.message || err).split(/\r?\n/)[0], htmlFile: bundle.htmlFile };
  }
}

/** Deterministic report folder slug for one #doc-plan checklist item (`doc-...`, <= 32 chars). */
export function docItemSlug(item: Record<string, any> = {}) {
  const rawSlug = item.linkedTaskId
    ? `doc-${item.linkedTaskId}-${String(item.clusterKey || 'item').slice(0, 12)}`
    : `doc-${String(item.id || 'item').replace(/^doc:/, '').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 22)}`;
  return rawSlug.replace(/-+$/g, '').slice(0, 32);
}

/** Reads whether a Doc item already has a completed Draft and partial/remaining Phase 2 publish progress. */
export function readDocPartialState(pacxRoot: string, slug: string) {
  if (!pacxRoot || !slug) return { hasDraft: false, hasPartialPublish: false, partialNote: '', phase2Section: '' };
  const rd = path.join(pacxRoot, 'outputs', 'reports', slug);
  const draftMd = path.join(rd, 'doc-draft.md');
  const reportMd = path.join(rd, 'doc-report.md');
  const hasDraft = fs.existsSync(draftMd);
  if (!fs.existsSync(reportMd)) {
    return { hasDraft, hasPartialPublish: false, partialNote: '', phase2Section: '' };
  }
  const txt = fs.readFileSync(reportMd, 'utf8');
  const matches = [...txt.matchAll(/^##\s+Phase 2 live publish\b/gim)];
  const lastMatch = matches.at(-1);
  const phase2Section = lastMatch ? txt.slice(lastMatch.index).trim() : '';
  const isCompleted = /STATUS:\s*COMPLETED\b/i.test(phase2Section);
  const hasPartialPublish = !isCompleted && (/STATUS:\s*PARTIAL\b/i.test(phase2Section) || /^-\s*Not done:/im.test(phase2Section));
  const notDoneMatch = /^-\s*Not done:\s*(.+)$/im.exec(phase2Section);
  const partialNote = !isCompleted && notDoneMatch ? notDoneMatch[1].trim().slice(0, 180) : '';
  return { hasDraft, hasPartialPublish, partialNote, phase2Section };
}

/**
 * Compiles interactive QA follow-up verification checkboxes for one `#doc-plan` item from
 * `orchestrator/doc-draft.json` (`pendingChecks`), `doc-report.md` open checks, or saved `item.followups`.
 */
export function readDocDraftFollowups(pacxRoot: string, slug: string, savedItem: Record<string, any> | null = null) {
  const savedList = Array.isArray(savedItem?.followups) ? savedItem.followups : [];
  const savedById = new Map(savedList.map((f: any) => [String(f.id || ''), f]));
  const raw: any[] = [];
  const seenTitle = new Set<string>();
  const pushCheck = (entry: any) => {
    const title = String(entry?.title || '').replace(/^[-*]\s+/, '').trim();
    if (!title || seenTitle.has(title.toLowerCase())) return;
    seenTitle.add(title.toLowerCase());
    const id = String(entry?.id || `chk-${raw.length + 1}`).replace(/[^a-zA-Z0-9_-]/g, '-');
    const prev = savedById.get(id) || savedList.find((x: any) => String(x.title || '').toLowerCase() === title.toLowerCase());
    raw.push({
      id,
      title: title.slice(0, 220),
      detail: String(entry?.detail || '').trim().slice(0, 320),
      source: String(entry?.source || '').trim().slice(0, 120),
      checked: typeof prev?.checked === 'boolean' ? prev.checked : Boolean(entry?.checked),
      done: typeof prev?.done === 'boolean' ? prev.done : Boolean(entry?.done),
    });
  };

  if (pacxRoot && slug) {
    const rd = path.join(pacxRoot, 'outputs', 'reports', slug);
    try {
      const draftJson = JSON.parse(fs.readFileSync(path.join(rd, 'orchestrator', 'doc-draft.json'), 'utf8'));
      for (const c of draftJson?.pendingChecks || []) {
        pushCheck(typeof c === 'string' ? { title: c } : c);
      }
    } catch { /* no structured doc-draft.json */ }

    try {
      const rep = fs.readFileSync(path.join(rd, 'doc-report.md'), 'utf8');
      const secRe = /^##\s+(?:Open Checks for QA|Open [Pp]oints?(?:\s+for\s+Hugo)?|Staging checks(?:\s+needed[^\r\n]*)?)\b[^\r\n]*/gim;
      for (const secMatch of rep.matchAll(secRe)) {
        const afterHdr = rep.slice(secMatch.index + secMatch[0].length);
        const nextSec = afterHdr.search(/\r?\n##\s/);
        const block = nextSec >= 0 ? afterHdr.slice(0, nextSec) : afterHdr;
        for (const line of block.split(/\r?\n/)) {
          const b = /^\s*(?:[-*]|\d+[.)])\s+(.+)$/.exec(line);
          if (b && !/^none$/i.test(b[1].trim())) pushCheck({ title: b[1] });
        }
      }
    } catch { /* no doc-report.md */ }
  }

  for (const prev of savedList) pushCheck(prev);
  return raw;
}
