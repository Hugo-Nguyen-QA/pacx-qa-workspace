/**
 * Zero-token Playwright workspace scanner (replaces Claude `scan` job in bot.mjs autoOnce / watch).
 *
 * 1. Reads project/knowledge/task-index.md + known unfinished bot tasks.
 * 2. Reads PACX-BMS Trello board (Internal QA list) via Chrome PACX-QA CDP / Playwright (read-only, 0 AI tokens).
 * 3. For WAITING_FOR_FIX / RETEST tasks in Internal QA, reads Sheet tab #<ID> CSV to detect "Ready for Retest" cases.
 * 4. Writes scan-<stamp>.json and scan-<stamp>.status in the exact protocol expected by bot.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseCsv } from '../quality.js';
import { findChromeCdpEndpoint, parseLinksMd, withChromeSession } from './browser.js';
import { isIntakeListAllowed } from './plan-intake.js';
import { extractCardTaskIds, classifyCardPriority, readTrelloBoard } from './trello.js';

export { extractCardTaskIds, classifyCardPriority };

const RESUME_STATES = new Set(['INTERNAL_QA', 'ANALYZING', 'TEST_CASE_READY', 'TESTING']);
const RETEST_STATES = new Set(['WAITING_FOR_FIX', 'RETEST']);
const SKIP_TASK_INDEX_STATES = new Set(['CLOSED', 'GATE_5', 'GATE 5', 'RELEASE_GATE', 'QA_COMPLETE', 'AUDIT', 'DONE']);

export const isFailureTabName = (name = '') => /\s-\s*lỗi\b|\s-\s*loi\s+[rg]\d+\s*$/i.test(String(name));

/** Parses project/knowledge/task-index.md markdown table rows into categorized task candidates. */
export function parseTaskIndex(markdown = '') {
  const rows: Array<{ id: string; feature: string; site: string; rawState: string; normalized: string; casesSummary: string; kind: string }> = [];
  for (const line of String(markdown).split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 4) continue;
    if (/^Task ID$/i.test(cells[0]) || /^-+$/.test(cells[0])) continue;
    const rawId = cells[0].replace(/^#/, '').trim();
    const idMatch = /^(\d+|minor-issue|i18n-scan-\d+|DOC-GAP)$/i.exec(rawId) || /^(\d+)\s*\(/.exec(rawId);
    const id = idMatch ? idMatch[1] : rawId.replace(/\s*\(.*$/, '').trim();
    if (!id || !/^[A-Za-z0-9_-]{1,32}$/.test(id)) continue;
    const feature = cells[1] || '';
    const site = cells[2] || '';
    const rawState = cells[3] || '';
    const casesSummary = cells[4] || '';
    const tokenMatch = /^(INTERNAL_QA|ANALYZING|TEST_CASE_READY|TESTING|WAITING_FOR_FIX|RETEST|GATE\s*5|RELEASE_GATE|QA_COMPLETE|AUDIT|CLOSED|DONE)\b/i.exec(rawState);
    const normalized = tokenMatch ? tokenMatch[1].toUpperCase().replace(/\s+/g, '_') : rawState.split(/\s+/)[0].toUpperCase();
    let kind = 'skip';
    if (RESUME_STATES.has(normalized)) kind = 'resume';
    else if (RETEST_STATES.has(normalized)) kind = 'retest';
    else if (SKIP_TASK_INDEX_STATES.has(normalized) || /^GATE\s*5/i.test(rawState)) kind = 'skip';
    rows.push({ id, feature, site, rawState, normalized, casesSummary, kind });
  }
  return rows;
}

/** Parses sheet tab metadata from Google Sheets `/edit` HTML. */
export function parseSheetTabsFromHtml(html = '') {
  const tabs: Array<{ gid: string; name: string }> = [];
  const rx = /\\+"(\d+)\\+",\[\{\\+"1\\+":\[\[0,0,\\+"([^\\"]+)\\+"/g;
  let m;
  while ((m = rx.exec(html)) !== null) {
    tabs.push({ gid: m[1], name: m[2].trim() });
  }
  return tabs;
}

/** Finds the canonical tab matching `#<taskId>` (ignoring `- Lỗi` failure tabs). */
export function findMatchingSheetTab(tabs: any[] = [], taskId: string | number) {
  const clean = String(taskId || '').replace(/^#/, '').trim();
  if (!clean) return null;
  const candidates = tabs.filter((t) => !isFailureTabName(t?.name));
  const rxHash = new RegExp(`(?:^|[^0-9])#${clean}(?:[^0-9]|$)`, 'i');
  const rxStart = new RegExp(`^${clean}(?:[^0-9]|$)`, 'i');
  return candidates.find((t) => {
    const n = String(t.name || '').trim();
    return n.toLowerCase() === `#${clean.toLowerCase()}` || n.toLowerCase() === clean.toLowerCase() || rxHash.test(n) || rxStart.test(n);
  }) || null;
}

/** Extracts case numbers whose Status column equals "Ready for Retest" from Sheet CSV text. */
export function extractSheetRetestCases(csvText = '') {
  const rows = parseCsv(csvText);
  if (rows.length < 2) return [];
  let headerIdx = rows.findIndex((r: string[]) => r.some((c) => /^result\s*test$/i.test(c.trim()) || /^status$/i.test(c.trim())));
  if (headerIdx < 0) headerIdx = rows.findIndex((r: string[]) => r.some((c) => /expected\s*result/i.test(c)));
  if (headerIdx < 0) headerIdx = 0;
  const header = rows[headerIdx].map((c: string) => c.trim().toLowerCase());
  const noCol = header.findIndex((c: string) => c === 'no.' || c === 'no');
  const statusCol = header.findIndex((c: string) => c === 'status');
  if (statusCol < 0) return [];
  const out: Array<number | string> = [];
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i];
    const st = String(r[statusCol] || '').trim().toLowerCase();
    if (st !== 'ready for retest') continue;
    const rawNo = noCol >= 0 ? String(r[noCol] || '').trim() : String(i - headerIdx);
    const num = Number(rawNo);
    out.push(Number.isFinite(num) && num > 0 ? num : rawNo);
  }
  return out;
}

/** Fetches CSV for any named Google Sheet tab (public HTTP first, then authenticated Playwright context). */
export async function fetchSheetCsvByTabName({ sheetId, tabName, page = null }: { sheetId: string; tabName: string; page?: any }) {
  if (!sheetId || !tabName) return null;
  const cleanTab = String(tabName).normalize('NFC').trim();
  const tryFetchText = async (url: string) => {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return null;
    const txt = await res.text();
    if (!txt || /<!doctype html|<html/i.test(txt.slice(0, 300))) return null;
    return txt;
  };
  let gid: string | null = null;
  try {
    const editRes = await fetch(`https://docs.google.com/spreadsheets/d/${sheetId}/edit`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(10000),
    });
    if (editRes.ok) {
      const tabs = parseSheetTabsFromHtml(await editRes.text());
      const exact = tabs.find((t) => t.name === cleanTab)
        || tabs.find((t) => t.name.toLowerCase() === cleanTab.toLowerCase())
        || (/^#\d+$/.test(cleanTab) ? findMatchingSheetTab(tabs, cleanTab.slice(1)) : null);
      if (exact) gid = exact.gid;
    }
  } catch { /* fallback to sheet name query */ }

  const urls = gid
    ? [
        `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${gid}`,
        `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv&gid=${gid}`,
      ]
    : [`https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(cleanTab)}`];

  for (const url of urls) {
    try {
      const csv = await tryFetchText(url);
      if (csv) return csv;
    } catch { /* try next */ }
  }

  if (page) {
    for (const url of urls) {
      try {
        const res = await page.request.get(url, { timeout: 12000 });
        if (res.ok()) {
          const txt = await res.text();
          if (txt && !/<!doctype html|<html/i.test(txt.slice(0, 300))) return txt;
        }
      } catch { /* ignore */ }
    }
  }
  return null;
}

/** Fetches CSV for tab `#<taskId>` via public HTTP first, then authenticated Playwright context if needed. */
export async function fetchSheetTabCsv({ sheetId, taskId, page = null }: { sheetId: string; taskId: string | number; page?: any }) {
  if (!sheetId || !taskId) return null;
  const cleanId = String(taskId).replace(/^#/, '').trim();
  return fetchSheetCsvByTabName({ sheetId, tabName: `#${cleanId}`, page });
}

/**
 * Pure classification builder combining task-index rows, knownTasks, Trello cards, and Sheet retest results.
 * Extracted for offline unit testing.
 */
export async function buildScanPlan({ indexRows = [], knownTasks = [], cards = [], dismissedIds = new Set(), checkRetestCases, allowInProgress = false }: { indexRows?: any[]; knownTasks?: any[]; cards?: any[]; dismissedIds?: Set<string>; checkRetestCases?: (id: string) => Promise<any[]>; allowInProgress?: boolean }) {
  const resume: any[] = [];
  const retest: any[] = [];
  const skip: any[] = [];
  const seen = new Set<string>();

  const findCardForId = (id: string) => cards.find((c) => extractCardTaskIds(c).includes(String(id)));
  const candidates: any[] = [];

  for (const r of indexRows) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    candidates.push(r);
  }
  for (const kt of knownTasks) {
    const id = String(kt.id || '').replace(/^#/, '').trim();
    if (!id || id === 'undefined' || id === 'null') {
      skip.push({ id: id || 'undefined', reason: 'known bot task entry has no valid id' });
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    const st = String(kt.stage || '').toUpperCase();
    const kind = RETEST_STATES.has(st) ? 'retest' : 'resume';
    candidates.push({ id, rawState: kt.stage || 'bot', normalized: st, kind, fromBotState: true });
  }

  for (const c of candidates) {
    if (dismissedIds.has(String(c.id))) {
      skip.push({ id: c.id, reason: 'dismissed in state/_dismissed.json' });
      continue;
    }
    if (c.kind === 'skip') {
      skip.push({ id: c.id, reason: `task-index state ${c.rawState}, not an unfinished QA state` });
      continue;
    }
    const card = findCardForId(c.id);
    if (!card) {
      skip.push({ id: c.id, reason: `${c.rawState}, no matching card on PACX-BMS board` });
      continue;
    }
    const listName = String(card.listName || '').trim();
    if (!isIntakeListAllowed(listName, allowInProgress)) {
      const expected = allowInProgress ? 'Internal QA or In Progress' : 'Internal QA';
      skip.push({ id: c.id, reason: `${c.rawState}, card in "${card.listName}", not ${expected}` });
      continue;
    }
    const pri = classifyCardPriority(card);
    const priMeta = pri.label ? { priority: pri.label, priorityRank: pri.rank } : {};
    if (c.kind === 'retest') {
      const cases = checkRetestCases ? await checkRetestCases(c.id) : [];
      if (cases.length) {
        retest.push({
          id: c.id,
          cases,
          ...priMeta,
          reason: `Ready for Retest: ${cases.join(', ')}`,
        });
      } else {
        skip.push({ id: c.id, reason: `${c.rawState}, card in ${listName || 'Internal QA'}, but Sheet tab #${c.id} has no Ready for Retest case` });
      }
      continue;
    }
    resume.push({
      id: c.id,
      ...priMeta,
      reason: `${c.rawState}, card in ${listName || 'Internal QA'}`,
    });
  }

  const byPriorityThenId = (a: any, b: any) => {
    const ra = Number.isFinite(a?.priorityRank) ? a.priorityRank : 7;
    const rb = Number.isFinite(b?.priorityRank) ? b.priorityRank : 7;
    if (ra !== rb) return ra - rb;
    return Number(a?.id || 0) - Number(b?.id || 0);
  };
  resume.sort(byPriorityThenId);
  retest.sort(byPriorityThenId);

  return {
    generatedAt: new Date().toISOString(),
    resume,
    retest,
    skip,
  };
}

/** Fetches live Trello cards from `trello-claude-bot` (`:3000/api/trello/cards` with `/api/report` fallback) when Chrome is unavailable. */
export async function fetchCardsFromTrelloBot(
  reportUrl = process.env.PACX_TRELLO_REPORT_URL || 'http://127.0.0.1:3000/api/report',
  { boardId = '' }: { boardId?: string } = {},
) {
  const mapCards = (list: any[]) => list.map((b) => {
    const pri = classifyCardPriority(b.labels);
    return {
      id: b.id || b.cardId || b.taskId,
      idShort: b.idShort,
      name: b.name || '',
      url: b.url || '',
      listName: b.list || b.listName || '',
      labels: pri.labels,
      priority: b.priority || pri.label,
      priorityRank: Number.isFinite(b.priorityRank) ? b.priorityRank : pri.rank,
    };
  });

  if (/\/api\/report(?:$|\?)/.test(reportUrl)) {
    const liveBase = reportUrl.replace(/\/api\/report(?=$|\?)/, '/api/trello/cards');
    const liveCardsUrl = boardId ? `${liveBase}${liveBase.includes('?') ? '&' : '?'}boardId=${encodeURIComponent(boardId)}` : liveBase;
    try {
      const r = await fetch(liveCardsUrl, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(4000) });
      if (r.ok) {
        const j: any = await r.json().catch(() => null);
        if (Array.isArray(j?.cards) && j.cards.length) return mapCards(j.cards);
      }
    } catch { /* fall through to /api/report cardBriefs */ }
  }

  try {
    const res = await fetch(reportUrl, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(1800) });
    if (!res.ok) return null;
    const j: any = await res.json().catch(() => null);
    const list = Array.isArray(j?.cards) ? j.cards : Array.isArray(j?.cardBriefs) ? j.cardBriefs : null;
    if (!list || !list.length) return null;
    return mapCards(list);
  } catch {
    return null;
  }
}

/** Runs the full zero-token Playwright workspace scan and writes scanFile + statusFile. */
export async function runPlaywrightScan({
  pacxRoot,
  knownTasks = [],
  scanFile,
  statusFile,
  dismissedIds = new Set(),
  allowInProgress = false,
  ...opts
}: {
  pacxRoot: string;
  knownTasks?: any[];
  scanFile: string;
  statusFile: string;
  dismissedIds?: Set<string>;
  allowInProgress?: boolean;
  [key: string]: any;
}) {
  fs.mkdirSync(path.dirname(scanFile), { recursive: true });
  fs.mkdirSync(path.dirname(statusFile), { recursive: true });

  const idxPath = path.join(pacxRoot, 'project', 'knowledge', 'task-index.md');
  const indexRows = fs.existsSync(idxPath) ? parseTaskIndex(fs.readFileSync(idxPath, 'utf8')) : [];
  const links = parseLinksMd(pacxRoot);

  const buildFromCards = async (cards: any[], source: string, page: any = null) => {
    const scan: Record<string, any> = await buildScanPlan({
      indexRows,
      knownTasks,
      cards,
      dismissedIds,
      allowInProgress,
      checkRetestCases: async (taskId) => {
        const csv = await fetchSheetTabCsv({ sheetId: links.sheetId, taskId, page });
        return csv ? extractSheetRetestCases(csv) : [];
      },
    });
    scan.trelloSource = source;
    fs.writeFileSync(scanFile, JSON.stringify(scan, null, 2) + '\n');
    fs.writeFileSync(statusFile, 'DONE\n');
    return { status: 'DONE', scan };
  };

  try {
    const hasLiveChrome = opts.forceChrome ? true : Boolean(await findChromeCdpEndpoint(pacxRoot));
    if (!hasLiveChrome && opts.allowTrelloBotFallback !== false) {
      const apiCards = await fetchCardsFromTrelloBot(opts.trelloReportUrl, { boardId: links.trelloBoardId });
      if (apiCards && apiCards.length) {
        return await buildFromCards(apiCards, 'trello-claude-bot-api', null);
      }
    }

    return await withChromeSession({ pacxRoot, ...opts }, async (page: any, _ctx: any, meta: any) => {
      const board = await readTrelloBoard(page, {
        trelloUrl: links.trelloUrl,
        boardId: links.trelloBoardId,
        sessionMode: meta?.mode || '',
      });
      return buildFromCards(board.cards, board.source || 'chrome', page);
    });
  } catch (err) {
    if (opts.allowTrelloBotFallback !== false) {
      const apiCards = await fetchCardsFromTrelloBot(opts.trelloReportUrl, { boardId: links.trelloBoardId });
      if (apiCards && apiCards.length) {
        try {
          return await buildFromCards(apiCards, 'trello-claude-bot-api-fallback', null);
        } catch { /* preserve primary error below */ }
      }
    }
    const reason = String(err?.message || err).split(/\r?\n/)[0].slice(0, 220);
    const blocked = `BLOCKED: Playwright scan failed (${reason})`;
    fs.writeFileSync(statusFile, blocked + '\n');
    return { status: blocked, scan: null };
  }
}
