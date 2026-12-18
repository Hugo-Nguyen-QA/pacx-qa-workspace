/**
 * Weekly QA Report generator (Mon–Fri, UTC+7).
 *
 * Reads ONLY Discord messages (from Hugo or the bot) within Mon–Fri of the reporting week:
 *   - Live Discord channel history (`syncDiscordChannelForWeek` via DISCORD_BOT_TOKEN)
 *   - Local weekly Discord cache (`state/weekly-reports/discord-cache-<weekKey>.json`)
 *   - `trello-claude-bot/data/weekly-discord-messages.json` & `discord-sent-messages.json`
 *
 * Zero-token, deterministic. Continuously updates during Mon–Fri in `bot watch`,
 * finalizes on Friday, and serves the live report on Dashboard (:3900) & CLI.
 */
/// <reference types="node" />
import fs from 'node:fs';
import path from 'node:path';

const DAY_MS = 24 * 3600_000;

export interface WeeklyWindow {
  weekKey: string;
  label: string;
  startDayKey: string;
  endDayKey: string;
  endDateCompact: string;
  startMs: number;
  endMs: number;
  dayOfWeek: number; // 0=Sun .. 5=Fri, 6=Sat
  localHour: number;
  isFriday: boolean;
}

export interface SheetCheckSummary {
  sheetUrl: string;
  sheetId: string;
  gid: string;
  totalCases: number;
  passCount: number;
  failCount: number;
  blockedCount: number;
  naCount: number;
  pendingCount: number;
  allPassed: boolean;
  allExecuted: boolean;
  verifiedAt: string;
  error?: string;
}

export interface WeeklyTaskItem {
  taskId: string;
  title: string;
  displayTitle: string;
  sites: string;
  bucket: 'done' | 'in_progress';
  state: string;
  passCount: number;
  failCount: number;
  pendingCount: number;
  openBugs: number;
  updatedDate: string;
  sources: string[];
  notes: string[];
  sheetUrl?: string;
  sheetCheck?: SheetCheckSummary;
}

export interface WeeklyReportConfig {
  enabled: boolean;
  days: number[];
  startHour: number;
  endHour: number;
  fridayHour: number;
  utcOffsetHours: number;
  updateIntervalMinutes: number;
  notifyWindowsOnFriday: boolean;
  project: string;
  recipientName: string;
  recipientEmail: string;
  salutationName: string;
  senderName: string;
  senderTitle: string;
  senderTel: string;
  senderEmail: string;
}

export const DEFAULT_WEEKLY_REPORT_CONFIG: WeeklyReportConfig = {
  enabled: true,
  days: [1, 2, 3, 4, 5],
  startHour: 8,
  endHour: 18,
  fridayHour: 16,
  utcOffsetHours: 7,
  updateIntervalMinutes: 30,
  notifyWindowsOnFriday: true,
  project: 'PACX',
  recipientName: 'Quynh Phan',
  recipientEmail: 'quynh.phan@heysheep.sg',
  salutationName: 'Elliot Phan',
  senderName: 'Hugo Nguyen',
  senderTitle: 'Quality Assurance Engineer',
  senderTel: '(+84) 857000163',
  senderEmail: 'hung.nguyen@heysheep.sg',
};

export interface WeeklyReportOutput {
  week: WeeklyWindow;
  generatedAt: string;
  isFridayFinal: boolean;
  fridayNotifiedAt: string | null;
  subject: string;
  to: string;
  doneTasks: WeeklyTaskItem[];
  inProgressTasks: WeeklyTaskItem[];
  discordSignals?: DiscordTaskSignal[];
  signals: {
    hasRegressionOrRetest: boolean;
    hasDocReview: boolean;
    hasBugVerification: boolean;
    activityEntriesCount: number;
  };
  bodyText: string;
  fullEmailText: string;
  markdown: string;
  mailtoUrl: string;
  discordSyncWarning?: string;
  savedPaths: string[];
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatDayKey(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function formatDdMm(d: Date): string {
  return `${pad2(d.getUTCDate())}/${pad2(d.getUTCMonth() + 1)}`;
}

/**
 * Returns the Monday 00:00:00 -> Friday 23:59:59.999 window in UTC+offsetHours.
 */
export function getReportingWeekWindow(nowMs = Date.now(), offsetHours = 7): WeeklyWindow {
  const offsetMs = offsetHours * 3600_000;
  const localNow = new Date(nowMs + offsetMs);
  const localMidnightMs = Date.UTC(
    localNow.getUTCFullYear(),
    localNow.getUTCMonth(),
    localNow.getUTCDate(),
  );
  const dayOfWeek = new Date(localMidnightMs).getUTCDay(); // 0=Sun .. 5=Fri, 6=Sat
  const daysSinceMonday = (dayOfWeek + 6) % 7;
  const startMidnightMs = localMidnightMs - daysSinceMonday * DAY_MS;
  const endMidnightMs = startMidnightMs + 4 * DAY_MS;
  const startDate = new Date(startMidnightMs);
  const endDate = new Date(endMidnightMs);
  const startDayKey = formatDayKey(startDate);
  const endDayKey = formatDayKey(endDate);

  return {
    weekKey: `${startDayKey}_${endDayKey}`,
    label: `${formatDdMm(startDate)}-${formatDdMm(endDate)}`,
    startDayKey,
    endDayKey,
    endDateCompact: endDayKey.replace(/-/g, ''),
    startMs: startMidnightMs - offsetMs,
    endMs: endMidnightMs + DAY_MS - 1 - offsetMs,
    dayOfWeek,
    localHour: localNow.getUTCHours(),
    isFriday: dayOfWeek === 5,
  };
}

export function loadWeeklyReportConfig(botCfg: Record<string, any> = {}): WeeklyReportConfig {
  const raw = botCfg?.weeklyReport || {};
  return {
    ...DEFAULT_WEEKLY_REPORT_CONFIG,
    ...raw,
    days: Array.isArray(raw.days) && raw.days.length ? raw.days : DEFAULT_WEEKLY_REPORT_CONFIG.days,
  };
}

function readJsonSafe<T = any>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function readTextSafe(filePath: string): string {
  try {
    if (!fs.existsSync(filePath)) return '';
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return '';
  }
}

/**
 * Normalizes a task title for executive weekly report display:
 * - Removes inline `#390` / `#381` IDs and trailing `(#186)` PR suffixes
 * - Ensures `[PACX]` prefix when appropriate
 */
export function formatDisplayTitle(rawTitle: string): string {
  let title = String(rawTitle || '').trim();
  if (!title) return '';
  title = title
    .replace(/^[-•]\s*/, '')
    .replace(/^\[(PacX|PACX)\]\s*#?\d+\s*[-–:]?\s*/i, '[PACX] ')
    .replace(/^\[(PacX|PACX)\]\s*/i, '[PACX] ')
    .replace(/^\[PacXinvoice\]\s*/i, '[PACX] [PacXinvoice] ')
    .replace(/\s+(?:Found\s+\d+\s+failed[\s\S]*|All\s+test\s+cases[\s\S]*|Moved\s+card[\s\S]*)$/i, '')
    .replace(/\s*\(#\d+\)\s*$/i, '')
    .replace(/\s*\(GitHub #\d+(?:, branch [^)]+)?\)\s*$/i, '')
    .replace(/\s*\(PACX-\d+\)\s*$/i, '')
    .replace(/\s*\(re-opened[^)]*\)\s*/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!/^\[PACX\]/i.test(title)) {
    title = `[PACX] ${title}`;
  }
  return title;
}

export interface DiscordTaskSignal {
  id: string;
  taskId: string;
  rawTitle: string;
  displayTitle: string;
  status: 'done' | 'in_progress' | 'info';
  failCount: number;
  sentAt: string;
  sentAtMs: number;
  authorName: string;
  content: string;
  sheetUrl?: string;
  sheetId?: string;
  sheetGid?: string;
}

function normalizeTitleKey(title: string): string {
  return formatDisplayTitle(title)
    .toLowerCase()
    .replace(/\bfiled\b/g, 'field')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function splitMultiTaskDiscordEntry(entry: Record<string, any>): Record<string, any>[] {
  if (!entry || typeof entry !== 'object') return [];
  if (entry.cardName || entry.taskTitle) return [entry];
  const content = String(entry.preview || entry.content || '').trim();
  if (!content) return [entry];
  if (/here is this week deployment list/i.test(content)) return [];

  const lines = content.split(/\r?\n/);
  const taskLineRe = /^\s*(?:[-•]\s*)?(?:\[(?:PACX|PacX|PacXinvoice)\]|\[PACX-\d+\])/i;
  const taskLineIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (taskLineRe.test(lines[i])) taskLineIndices.push(i);
  }
  if (taskLineIndices.length <= 1) return [entry];

  const chunks: Record<string, any>[] = [];
  for (let idx = 0; idx < taskLineIndices.length; idx++) {
    const start = taskLineIndices[idx];
    const end = idx + 1 < taskLineIndices.length ? taskLineIndices[idx + 1] : lines.length;
    const chunkText = lines.slice(start, end).join('\n').trim();
    if (!chunkText) continue;
    chunks.push({
      ...entry,
      id: `${entry.id || entry.sentAt || ''}:${idx}`,
      preview: chunkText,
      content: chunkText,
    });
  }
  return chunks.length ? chunks : [entry];
}

export function parseDiscordMessageForWeekly(
  entry: Record<string, any>,
  week: WeeklyWindow,
  titleToTaskId?: Map<string, string>,
): DiscordTaskSignal | null {
  if (!entry || typeof entry !== 'object') return null;
  const sentAtRaw = entry.sentAt || entry.timestamp || '';
  const sentAtMs = Number(entry.sentAtMs || (sentAtRaw ? Date.parse(String(sentAtRaw)) : NaN));
  if (!Number.isFinite(sentAtMs) || sentAtMs < week.startMs || sentAtMs > week.endMs) return null;

  const content = String(entry.preview || entry.content || entry.taskTitle || entry.cardName || '').trim();
  const cardName = String(entry.cardName || entry.taskTitle || '').trim();
  const authorName = String(entry.authorName || entry.senderRole || '').trim();
  const isBotOrHugo =
    entry.authorType === 'bot' ||
    Boolean(entry.senderRole) ||
    Boolean(entry.webhookId) ||
    Boolean(entry.author?.bot) ||
    /hugo|hung/i.test(authorName);

  // If message comes from an unrelated user and doesn't mention PACX/cardName, ignore it
  if (!isBotOrHugo && !cardName && !/\[PACX|\[PacXinvoice\]/i.test(content)) return null;

  const idMatch =
    `${cardName} ${content}`.match(/\[PACX\]\s*#(\d+)/i) ||
    `${cardName} ${content}`.match(/\bPACX[-_](\d+)\b/i) ||
    `${cardName} ${content}`.match(/#(\d{2,5})\b/);
  let taskId = String(entry.taskId || (idMatch ? idMatch[1] : '')).replace(/^#/, '');

  let rawTitle = cardName;
  if (!rawTitle) {
    const titleFromText =
      content.match(/for\s+(?:the\s+)?(\[(?:PACX|PacXinvoice)\][^\n.!?]*)/i)?.[1] ||
      content.match(/(\[(?:PACX|PacXinvoice)\][^\n.!?]*)/i)?.[1] ||
      '';
    rawTitle = titleFromText.trim();
  }
  if (!rawTitle) return null;

  const displayTitle = formatDisplayTitle(rawTitle);
  if (!taskId && titleToTaskId) {
    taskId = titleToTaskId.get(normalizeTitleKey(displayTitle)) || '';
  }

  let failCount = 0;
  const failCountMatch = content.match(/Found\s+(\d+)\s+failed(?:\s+and\s+\d+\s+block(?:ed)?)?\s+test\s+case/i);
  if (failCountMatch) failCount = Number(failCountMatch[1]);

  let status: 'done' | 'in_progress' | 'info' = 'info';
  const rawStatus = String(entry.status || '').toLowerCase();
  if (
    failCount > 0 ||
    rawStatus === 'failed' ||
    rawStatus === 'fail' ||
    rawStatus === 'in_progress' ||
    /Moved card back to In Progress|have failed|\bfailed\b|\bre-?test\b|\bin progress\b|\bwaiting for fix\b/i.test(content)
  ) {
    status = 'in_progress';
  } else if (
    rawStatus === 'passed' ||
    rawStatus === 'pass' ||
    rawStatus === 'done' ||
    /All test cases have passed|Ready for UAT|\bpassed\b|\bdone\b|\bcompleted\b/i.test(content)
  ) {
    status = 'done';
  }

  if (status === 'info') return null;

  const sheetMatch = content.match(/https:\/\/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]+)[^\s)>]*/i);
  const sheetUrl = sheetMatch ? sheetMatch[0] : undefined;
  const sheetId = sheetMatch ? sheetMatch[1] : undefined;
  const gidMatch = sheetUrl ? sheetUrl.match(/[?&#]gid=(\d+)/i) : null;
  const sheetGid = gidMatch ? gidMatch[1] : undefined;

  return {
    id: String(entry.id || `${sentAtMs}:${taskId || displayTitle}`),
    taskId,
    rawTitle,
    displayTitle,
    status,
    failCount,
    sentAt: new Date(sentAtMs).toISOString(),
    sentAtMs,
    authorName: authorName || 'bot',
    content,
    ...(sheetUrl ? { sheetUrl, sheetId, sheetGid } : {}),
  };
}

function loadAndUpdateDiscordCache(
  runDir: string,
  trelloRoot: string,
  week: WeeklyWindow,
  titleToTaskId: Map<string, string>,
): DiscordTaskSignal[] {
  const cacheDir = path.join(runDir, 'state', 'weekly-reports');
  const cachePath = path.join(cacheDir, `discord-cache-${week.weekKey}.json`);

  const sources: any[] = [];
  const cached = readJsonSafe<any>(cachePath, null);
  if (Array.isArray(cached?.items)) sources.push(...cached.items);

  const weeklyFile = readJsonSafe<any>(path.join(trelloRoot, 'data', 'weekly-discord-messages.json'), null);
  if (Array.isArray(weeklyFile?.items)) sources.push(...weeklyFile.items);

  const sentFile = readJsonSafe<any>(path.join(trelloRoot, 'data', 'discord-sent-messages.json'), null);
  if (Array.isArray(sentFile?.items)) sources.push(...sentFile.items);

  const byId = new Map<string, any>();
  for (const raw of sources) {
    if (!raw || typeof raw !== 'object') continue;
    const sentAtMs = Number(raw.sentAtMs || (raw.sentAt ? Date.parse(String(raw.sentAt)) : NaN));
    if (!Number.isFinite(sentAtMs) || sentAtMs < week.startMs || sentAtMs > week.endMs) continue;
    const id = String(raw.id || `${sentAtMs}:${raw.cardName || ''}`);
    if (!byId.has(id)) byId.set(id, { ...raw, id, sentAtMs });
  }

  const cachedItems = [...byId.values()].sort((a, b) => Number(b.sentAtMs || 0) - Number(a.sentAtMs || 0));
  if (cachedItems.length) {
    try {
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(cachePath, JSON.stringify({ weekKey: week.weekKey, items: cachedItems.slice(0, 500) }, null, 2), 'utf8');
    } catch { /* best effort */ }
  }

  const signals: DiscordTaskSignal[] = [];
  for (const item of cachedItems) {
    for (const part of splitMultiTaskDiscordEntry(item)) {
      const parsed = parseDiscordMessageForWeekly(part, week, titleToTaskId);
      if (parsed) signals.push(parsed);
    }
  }
  return signals;
}

function readEnvValueFromTrello(trelloRoot: string, key: string): string {
  if (process.env[key]) return String(process.env[key]).trim();
  const envPath = path.join(trelloRoot, '.env');
  const txt = readTextSafe(envPath);
  if (!txt) return '';
  for (const line of txt.split(/\r?\n/)) {
    const m = line.match(new RegExp(`^\\s*${key}\\s*=\\s*(.+?)\\s*$`));
    if (m) return m[1].replace(/^['"]|['"]$/g, '').trim();
  }
  return '';
}

/**
 * Optionally fetches recent messages from the PACX Discord channel (Hugo or bot messages)
 * and merges them into the weekly Discord cache. Fails gracefully if bot lacks channel history permission.
 */
export async function syncDiscordChannelForWeek({
  runDir,
  trelloRoot = 'S:\\work-space\\trello-claude-bot',
  nowMs = Date.now(),
  offsetHours = 7,
  fetchImpl = globalThis.fetch,
}: {
  runDir: string;
  trelloRoot?: string;
  nowMs?: number;
  offsetHours?: number;
  fetchImpl?: typeof globalThis.fetch;
}): Promise<{ ok: boolean; importedCount: number; error?: string }> {
  const week = getReportingWeekWindow(nowMs, offsetHours);
  const webhookUrl = readEnvValueFromTrello(trelloRoot, 'DISCORD_WEBHOOK_URL').split('?')[0];
  const botToken = readEnvValueFromTrello(trelloRoot, 'DISCORD_BOT_TOKEN');
  if (!webhookUrl || !botToken) {
    return { ok: false, importedCount: 0, error: 'missing DISCORD_WEBHOOK_URL or DISCORD_BOT_TOKEN' };
  }

  try {
    const whRes = await fetchImpl(webhookUrl, { signal: AbortSignal.timeout(6000) });
    if (!whRes.ok) return { ok: false, importedCount: 0, error: `webhook HTTP ${whRes.status}` };
    const wh: any = await whRes.json();
    const channelId = String(wh?.channel_id || '');
    if (!channelId) return { ok: false, importedCount: 0, error: 'webhook missing channel_id' };

    const msgRes = await fetchImpl(
      `https://discord.com/api/v10/channels/${encodeURIComponent(channelId)}/messages?limit=100`,
      { headers: { Authorization: `Bot ${botToken}` }, signal: AbortSignal.timeout(8000) },
    );
    if (!msgRes.ok) {
      return { ok: false, importedCount: 0, error: `discord HTTP ${msgRes.status}` };
    }
    const msgs = (await msgRes.json()) as any[];
    if (!Array.isArray(msgs)) return { ok: false, importedCount: 0, error: 'invalid discord payload' };

    const cacheDir = path.join(runDir, 'state', 'weekly-reports');
    const cachePath = path.join(cacheDir, `discord-cache-${week.weekKey}.json`);
    const prev = readJsonSafe<any>(cachePath, { weekKey: week.weekKey, items: [] });
    const byId = new Map<string, any>(
      (Array.isArray(prev?.items) ? prev.items : []).filter((x: any) => x?.id).map((x: any) => [String(x.id), x]),
    );

    let importedCount = 0;
    let emptyContentCount = 0;
    for (const m of msgs) {
      if (!m?.id) continue;
      const ts = Date.parse(String(m.timestamp || ''));
      if (!Number.isFinite(ts) || ts < week.startMs || ts > week.endMs) continue;
      const authorName = String(m.author?.global_name || m.author?.username || '');
      const content = String(m.content || '').trim();
      const isHugoOrBot = Boolean(m.author?.bot) || /hugo|hung/i.test(authorName);
      if (isHugoOrBot && !content) {
        emptyContentCount += 1;
        continue;
      }
      if ((!isHugoOrBot && !/\[PACX|\[PacXinvoice\]/i.test(content)) || !content) continue;
      const id = String(m.id);
      if (!byId.has(id)) importedCount += 1;
      byId.set(id, {
        id,
        channelId,
        sentAt: m.timestamp,
        sentAtMs: ts,
        authorType: m.author?.bot ? 'bot' : 'human',
        authorName,
        content,
      });
    }

    const items = [...byId.values()].sort((a, b) => Number(b.sentAtMs || 0) - Number(a.sentAtMs || 0)).slice(0, 500);
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify({ weekKey: week.weekKey, items }, null, 2), 'utf8');
    if (emptyContentCount > 0 && importedCount === 0) {
      return {
        ok: false,
        importedCount: 0,
        error: `Discord API trả về ${emptyContentCount} tin nhắn của Hugo/bot nhưng nội dung rỗng (cần bật MESSAGE CONTENT INTENT trong Discord Developer Portal -> Bot -> Privileged Gateway Intents).`,
      };
    }
    return { ok: true, importedCount };
  } catch (e: any) {
    return { ok: false, importedCount: 0, error: String(e?.message || e) };
  }
}

function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    if (inQuotes) {
      if (ch === '"') {
        if (csvText[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r') {
      if (csvText[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

export function parseSheetCsvSummary(
  csvText: string,
  meta: { sheetUrl: string; sheetId: string; gid: string; verifiedAt?: string },
): SheetCheckSummary {
  const rows = parseCsvRows(csvText);
  let headerIdx = -1;
  let noCol = 0;
  let resultCol = -1;
  let descCol = -1;

  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const r = rows[i].map((c) => c.trim().toLowerCase());
    const rIdx = r.findIndex((c) => c === 'result test' || c === 'result' || c === 'test result');
    if (rIdx >= 0) {
      headerIdx = i;
      resultCol = rIdx;
      const nIdx = r.findIndex((c) => c === 'no.' || c === 'no' || c === '#');
      noCol = nIdx >= 0 ? nIdx : 0;
      descCol = r.findIndex((c) => c.includes('test description') || c.includes('test scenario') || c.includes('title'));
      break;
    }
  }

  const verifiedAt = meta.verifiedAt || new Date().toISOString();
  if (headerIdx < 0 || resultCol < 0) {
    return {
      ...meta,
      totalCases: 0,
      passCount: 0,
      failCount: 0,
      blockedCount: 0,
      naCount: 0,
      pendingCount: 0,
      allPassed: false,
      allExecuted: false,
      verifiedAt,
      error: 'Không tìm thấy cột Result Test trong sheet',
    };
  }

  let totalCases = 0;
  let passCount = 0;
  let failCount = 0;
  let blockedCount = 0;
  let naCount = 0;
  let pendingCount = 0;

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i];
    const noVal = String(r[noCol] || '').trim();
    const descVal = descCol >= 0 ? String(r[descCol] || '').trim() : '';
    const resVal = String(r[resultCol] || '').trim();
    if (!noVal && !descVal && !resVal) continue;
    // Skip summary/total rows if No. is not numeric and there is no test description
    if (noVal && !/^\d+$/.test(noVal) && !descVal) continue;
    if (!noVal && !descVal) continue;

    totalCases += 1;
    const norm = resVal.toLowerCase();
    if (norm === 'pass' || norm === 'passed') passCount += 1;
    else if (norm === 'fail' || norm === 'failed') failCount += 1;
    else if (norm === 'block' || norm === 'blocked') blockedCount += 1;
    else if (norm === 'n/a' || norm === 'na' || norm === 'skip' || norm === 'skipped') naCount += 1;
    else pendingCount += 1;
  }

  const allExecuted = totalCases > 0 && pendingCount === 0;
  const allPassed = totalCases > 0 && failCount === 0 && blockedCount === 0 && pendingCount === 0 && passCount > 0;

  return {
    ...meta,
    totalCases,
    passCount,
    failCount,
    blockedCount,
    naCount,
    pendingCount,
    allPassed,
    allExecuted,
    verifiedAt,
  };
}

/**
 * Fetches and verifies each task's Google Sheet tab (from the link in Discord messages)
 * and caches results in `state/weekly-reports/sheet-cache-<weekKey>.json`.
 */
export async function verifyWeeklyTaskSheets({
  runDir,
  trelloRoot = 'S:\\work-space\\trello-claude-bot',
  nowMs = Date.now(),
  offsetHours = 7,
  fetchImpl = globalThis.fetch,
}: {
  runDir: string;
  trelloRoot?: string;
  nowMs?: number;
  offsetHours?: number;
  fetchImpl?: typeof globalThis.fetch;
}): Promise<{ ok: boolean; checkedCount: number; error?: string }> {
  const week = getReportingWeekWindow(nowMs, offsetHours);
  const discordSignals = loadAndUpdateDiscordCache(runDir, trelloRoot, week, new Map());

  const targets = new Map<string, { sheetUrl: string; sheetId: string; gid: string }>();
  for (const ds of discordSignals) {
    if (!ds.sheetId) continue;
    const gid = ds.sheetGid || '0';
    const key = `${ds.sheetId}:${gid}`;
    if (!targets.has(key)) {
      targets.set(key, {
        sheetUrl: ds.sheetUrl || `https://docs.google.com/spreadsheets/d/${ds.sheetId}/edit?gid=${gid}`,
        sheetId: ds.sheetId,
        gid,
      });
    }
  }

  const cacheDir = path.join(runDir, 'state', 'weekly-reports');
  const cachePath = path.join(cacheDir, `sheet-cache-${week.weekKey}.json`);
  const prev = readJsonSafe<any>(cachePath, { weekKey: week.weekKey, items: {} });
  const items: Record<string, SheetCheckSummary> = { ...(prev?.items || {}) };

  let checkedCount = 0;
  await Promise.all(
    [...targets.entries()].map(async ([key, t]) => {
      const exportUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(t.sheetId)}/export?format=csv&gid=${encodeURIComponent(t.gid)}`;
      try {
        const res = await fetchImpl(exportUrl, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) {
          items[key] = {
            sheetUrl: t.sheetUrl,
            sheetId: t.sheetId,
            gid: t.gid,
            totalCases: 0,
            passCount: 0,
            failCount: 0,
            blockedCount: 0,
            naCount: 0,
            pendingCount: 0,
            allPassed: false,
            allExecuted: false,
            verifiedAt: new Date().toISOString(),
            error: `HTTP ${res.status}`,
          };
          return;
        }
        const csv = await res.text();
        if (!csv || /<!doctype html|<html/i.test(csv.slice(0, 300))) {
          items[key] = {
            sheetUrl: t.sheetUrl,
            sheetId: t.sheetId,
            gid: t.gid,
            totalCases: 0,
            passCount: 0,
            failCount: 0,
            blockedCount: 0,
            naCount: 0,
            pendingCount: 0,
            allPassed: false,
            allExecuted: false,
            verifiedAt: new Date().toISOString(),
            error: 'Sheet yêu cầu đăng nhập hoặc không public CSV',
          };
          return;
        }
        items[key] = parseSheetCsvSummary(csv, t);
        checkedCount += 1;
      } catch (e: any) {
        items[key] = {
          sheetUrl: t.sheetUrl,
          sheetId: t.sheetId,
          gid: t.gid,
          totalCases: 0,
          passCount: 0,
          failCount: 0,
          blockedCount: 0,
          naCount: 0,
          pendingCount: 0,
          allPassed: false,
          allExecuted: false,
          verifiedAt: new Date().toISOString(),
          error: String(e?.message || e),
        };
      }
    }),
  );

  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify({ weekKey: week.weekKey, items }, null, 2), 'utf8');
  } catch { /* best effort */ }

  return { ok: true, checkedCount };
}

export function collectWeeklyTasks({
  runDir,
  trelloRoot = 'S:\\work-space\\trello-claude-bot',
  nowMs = Date.now(),
  offsetHours = 7,
}: {
  pacxRoot?: string;
  runDir: string;
  trelloRoot?: string;
  nowMs?: number;
  offsetHours?: number;
}) {
  const week = getReportingWeekWindow(nowMs, offsetHours);
  const discordSignals = loadAndUpdateDiscordCache(runDir, trelloRoot, week, new Map());

  const sheetCachePath = path.join(runDir, 'state', 'weekly-reports', `sheet-cache-${week.weekKey}.json`);
  const sheetCache = readJsonSafe<any>(sheetCachePath, { items: {} });
  const sheetItems: Record<string, SheetCheckSummary> = sheetCache?.items || {};

  // Keep the latest Discord message per task (keyed by normalized title, falling back to taskId)
  const latestByTask = new Map<string, DiscordTaskSignal>();
  const latestSheetByTask = new Map<string, { sheetUrl: string; sheetId: string; sheetGid: string }>();
  for (const ds of discordSignals) {
    const norm = normalizeTitleKey(ds.displayTitle);
    const key = norm ? `title:${norm}` : (ds.taskId ? `id:${ds.taskId}` : '');
    if (!key) continue;
    const prev = latestByTask.get(key);
    if (!prev || ds.sentAtMs > prev.sentAtMs) {
      latestByTask.set(key, ds);
    }
    if (ds.sheetId) {
      const prevS = latestSheetByTask.get(key);
      if (!prevS || (prev && ds.sentAtMs >= prev.sentAtMs)) {
        latestSheetByTask.set(key, {
          sheetUrl: ds.sheetUrl || `https://docs.google.com/spreadsheets/d/${ds.sheetId}/edit?gid=${ds.sheetGid || '0'}`,
          sheetId: ds.sheetId,
          sheetGid: ds.sheetGid || '0',
        });
      }
    }
  }

  const doneTasks: WeeklyTaskItem[] = [];
  const inProgressTasks: WeeklyTaskItem[] = [];

  for (const [taskKey, ds] of latestByTask.entries()) {
    const sheetRef = ds.sheetId
      ? {
          sheetUrl: ds.sheetUrl || `https://docs.google.com/spreadsheets/d/${ds.sheetId}/edit?gid=${ds.sheetGid || '0'}`,
          sheetId: ds.sheetId,
          sheetGid: ds.sheetGid || '0',
        }
      : latestSheetByTask.get(taskKey);
    const sheetCheck = sheetRef ? sheetItems[`${sheetRef.sheetId}:${sheetRef.sheetGid}`] : undefined;

    let bucket: 'done' | 'in_progress' = ds.status === 'in_progress' ? 'in_progress' : 'done';
    let failCount = ds.failCount;
    let passCount = 0;
    let pendingCount = 0;
    const sources = ['discord'];
    const notes: string[] = [];

    if (sheetCheck && !sheetCheck.error && sheetCheck.totalCases > 0) {
      sources.push('sheet');
      passCount = sheetCheck.passCount;
      failCount = sheetCheck.failCount;
      pendingCount = sheetCheck.pendingCount;
      if (sheetCheck.failCount > 0 || sheetCheck.blockedCount > 0 || sheetCheck.pendingCount > 0) {
        bucket = 'in_progress';
      } else if (sheetCheck.allPassed) {
        bucket = 'done';
      }
    }

    if (bucket === 'in_progress') {
      if (sheetCheck && !sheetCheck.error && sheetCheck.totalCases > 0) {
        const parts: string[] = [`${sheetCheck.passCount}/${sheetCheck.totalCases} Pass`];
        if (sheetCheck.failCount > 0) parts.push(`${sheetCheck.failCount} Fail`);
        if (sheetCheck.blockedCount > 0) parts.push(`${sheetCheck.blockedCount} Blocked`);
        if (sheetCheck.pendingCount > 0) parts.push(`${sheetCheck.pendingCount} not executed`);
        notes.push(`Sheet check: ${parts.join(', ')}.`);
        if (sheetCheck.failCount > 0 || sheetCheck.blockedCount > 0) {
          notes.push('Waiting for bug fixes before proceeding with retesting.');
        } else if (sheetCheck.pendingCount > 0) {
          notes.push('Continuing execution of remaining test cases.');
        }
      } else if (failCount > 0) {
        notes.push(`Completed test execution and identified ${failCount} failed test case${failCount > 1 ? 's' : ''}.`);
        notes.push('Waiting for bug fixes before proceeding with retesting.');
      } else {
        notes.push('Continuing test execution and verification.');
      }
    }

    const item: WeeklyTaskItem = {
      taskId: ds.taskId,
      title: ds.rawTitle,
      displayTitle: ds.displayTitle,
      sites: '',
      bucket,
      state:
        bucket === 'done'
          ? (sheetCheck?.allPassed ? 'SHEET_VERIFIED_DONE' : 'DISCORD_DONE')
          : (sheetCheck && !sheetCheck.error ? 'SHEET_IN_PROGRESS' : 'DISCORD_IN_PROGRESS'),
      passCount,
      failCount,
      pendingCount,
      openBugs: failCount,
      updatedDate: ds.sentAt.slice(0, 10),
      sources,
      notes,
      ...(sheetRef ? { sheetUrl: sheetRef.sheetUrl } : {}),
      ...(sheetCheck ? { sheetCheck } : {}),
    };

    if (bucket === 'done') doneTasks.push(item);
    else inProgressTasks.push(item);
  }

  doneTasks.sort((a, b) => a.updatedDate.localeCompare(b.updatedDate) || a.displayTitle.localeCompare(b.displayTitle));
  inProgressTasks.sort((a, b) => a.updatedDate.localeCompare(b.updatedDate) || a.displayTitle.localeCompare(b.displayTitle));

  return {
    week,
    doneTasks,
    inProgressTasks,
    discordSignals,
    signals: {
      hasRegressionOrRetest: discordSignals.some((d) => /retest|regression/i.test(d.content)),
      hasDocReview: discordSignals.some((d) => /doc/i.test(d.content)),
      hasBugVerification: discordSignals.some((d) => d.failCount > 0 || d.status === 'in_progress'),
      activityEntriesCount: discordSignals.length,
    },
  };
}

export function formatWeeklyReportEmail(
  data: ReturnType<typeof collectWeeklyTasks>,
  cfg: WeeklyReportConfig = DEFAULT_WEEKLY_REPORT_CONFIG,
  opts: { nowMs?: number; fridayNotifiedAt?: string | null } = {},
): Omit<WeeklyReportOutput, 'savedPaths'> {
  const { week, doneTasks, inProgressTasks, discordSignals, signals } = data;
  const generatedAt = new Date(opts.nowMs ?? Date.now()).toISOString();
  const isFridayFinal = week.isFriday && week.localHour >= cfg.fridayHour;
  const subject = `Weekly QA Report (${week.label})`;
  const to = `${cfg.recipientName} <${cfg.recipientEmail}>`;

  const lines: string[] = [];
  lines.push(`Dear ${cfg.salutationName},`);
  lines.push('');
  lines.push('Please find my weekly QA report below:');
  lines.push('');
  lines.push(`Project: ${cfg.project}`);
  lines.push('');
  lines.push('Done');
  if (doneTasks.length) {
    lines.push('- Created, updated, and executed test cases for:');
    for (const t of doneTasks) {
      lines.push(`  - ${t.displayTitle}`);
    }
  }
  lines.push('- Conducted regression testing and retesting for updated functionalities and completed fixes to ensure system stability.');
  lines.push('- Reviewed and revised existing documentation to improve accuracy and completeness.');
  lines.push('- Executed daily testing for assigned tasks and verified reported bug fixes.');
  lines.push('- Coordinated with the Dev team to clarify issues and support verification during testing.');
  lines.push('');
  lines.push('In Progress');
  if (inProgressTasks.length) {
    lines.push('- Continue testing and retesting the:');
    for (const t of inProgressTasks) {
      lines.push(`  - ${t.displayTitle}:`);
      for (const n of t.notes) {
        lines.push(`    - ${n}`);
      }
    }
  }
  lines.push('- Continuing to review, update, and improve project documentation.');
  lines.push('- Reviewing and improving existing test cases for better coverage and accuracy.');
  lines.push('- Continuing retesting and regression testing for updated functionalities.');
  lines.push('- Reviewing project workflows and validating newly updated features.');
  lines.push('');
  lines.push('Next Week');
  for (const t of inProgressTasks) {
    if (t.failCount > 0) {
      lines.push(`- Continue retesting ${t.displayTitle} after the reported issues are fixed.`);
    } else {
      lines.push(`- Continue testing and verifying ${t.displayTitle}.`);
    }
  }
  lines.push('- Continue updating project documentation and reviewing workflow changes.');
  lines.push('- Continue testing assigned tasks and validating bug fixes.');
  lines.push('- Support regression testing for upcoming releases.');
  lines.push('- Continue retesting updated functionalities after fixes and enhancements.');
  lines.push('');
  lines.push('Best regards,');
  lines.push('--');
  lines.push('HeySheep');
  lines.push(cfg.senderName);
  lines.push(cfg.senderTitle);
  lines.push(`Tel: ${cfg.senderTel}`);
  lines.push(`Email: ${cfg.senderEmail}`);
  lines.push('-----------');
  lines.push('Head Quarter: 230 Hougang Avenue 1, Singapore (530230)');
  lines.push('R&D Center: Floor 7, 112 Nguyen Huu Tho, Hoa Cuong, Da Nang');
  lines.push('Website: www.heysheep.sg');
  lines.push('-----------');

  const bodyText = lines.join('\n');
  const fullEmailText = `Subject: ${subject}\nTo: ${to}\n\n${bodyText}`;

  const mdLines: string[] = [
    `# ${subject}`,
    '',
    `- **To:** ${to}`,
    `- **Window:** ${week.startDayKey} -> ${week.endDayKey} (UTC+${cfg.utcOffsetHours})`,
    `- **Generated:** ${generatedAt}`,
    `- **Status:** ${isFridayFinal ? 'Friday Final' : 'Live Mon–Fri Draft'}`,
    '',
    '## Done',
    ...doneTasks.map((t) => `- **#${t.taskId}** ${t.displayTitle} (${t.state || 'Done'})`),
    '',
    '## In Progress',
    ...inProgressTasks.map((t) => `- **#${t.taskId}** ${t.displayTitle}${t.failCount > 0 ? ` — ${t.failCount} failed case(s)` : ''}`),
    '',
    '## Email Draft',
    '```text',
    fullEmailText,
    '```',
  ];

  const mailtoUrl = `mailto:${encodeURIComponent(cfg.recipientEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(bodyText)}`;

  return {
    week,
    generatedAt,
    isFridayFinal,
    fridayNotifiedAt: opts.fridayNotifiedAt ?? null,
    subject,
    to,
    doneTasks,
    inProgressTasks,
    discordSignals,
    signals,
    bodyText,
    fullEmailText,
    markdown: mdLines.join('\n'),
    mailtoUrl,
  };
}

export function generateAndSaveWeeklyReport({
  pacxRoot,
  runDir,
  trelloRoot = 'S:\\work-space\\trello-claude-bot',
  botCfg = {},
  nowMs = Date.now(),
  fridayNotifiedAt = null,
  discordSyncWarning,
}: {
  pacxRoot: string;
  runDir: string;
  trelloRoot?: string;
  botCfg?: Record<string, any>;
  nowMs?: number;
  fridayNotifiedAt?: string | null;
  discordSyncWarning?: string;
}): WeeklyReportOutput {
  const cfg = loadWeeklyReportConfig(botCfg);
  const collected = collectWeeklyTasks({
    pacxRoot,
    runDir,
    trelloRoot,
    nowMs,
    offsetHours: cfg.utcOffsetHours,
  });

  const currentJsonPath = path.join(runDir, 'state', 'weekly-reports', 'current.json');
  const prev = readJsonSafe<any>(currentJsonPath, null);
  const preservedNotifiedAt =
    fridayNotifiedAt ??
    (prev?.week?.weekKey === collected.week.weekKey ? prev?.fridayNotifiedAt || null : null);

  const formatted = formatWeeklyReportEmail(collected, cfg, {
    nowMs,
    fridayNotifiedAt: preservedNotifiedAt,
  });

  const savedPaths: string[] = [];
  const reportDir = path.join(runDir, 'state', 'weekly-reports');
  fs.mkdirSync(reportDir, { recursive: true });

  const weekJsonPath = path.join(reportDir, `weekly-report-${collected.week.weekKey}.json`);
  const weekTxtPath = path.join(reportDir, `weekly-report-${collected.week.weekKey}.txt`);
  const payload: WeeklyReportOutput = {
    ...formatted,
    ...(discordSyncWarning ? { discordSyncWarning } : {}),
    savedPaths,
  };

  savedPaths.push(currentJsonPath, weekJsonPath, weekTxtPath);

  const wsDir = path.join(pacxRoot, 'outputs', 'reports', '_workspace');
  if (fs.existsSync(wsDir)) {
    const wsTxtPath = path.join(wsDir, `weekly-report-${collected.week.endDateCompact}.txt`);
    savedPaths.push(wsTxtPath);
    fs.writeFileSync(wsTxtPath, formatted.fullEmailText, 'utf8');
  }

  fs.writeFileSync(weekTxtPath, formatted.fullEmailText, 'utf8');
  fs.writeFileSync(weekJsonPath, JSON.stringify(payload, null, 2), 'utf8');
  fs.writeFileSync(currentJsonPath, JSON.stringify(payload, null, 2), 'utf8');

  return payload;
}

export function shouldAutoUpdateWeeklyReport(
  cfg: WeeklyReportConfig,
  prevReport: Partial<WeeklyReportOutput> | null,
  nowMs = Date.now(),
): { due: boolean; isFridayFinalTick: boolean; week: WeeklyWindow } {
  const week = getReportingWeekWindow(nowMs, cfg.utcOffsetHours);
  if (!cfg.enabled) return { due: false, isFridayFinalTick: false, week };
  if (!cfg.days.includes(week.dayOfWeek)) return { due: false, isFridayFinalTick: false, week };
  if (week.localHour < cfg.startHour || week.localHour >= cfg.endHour) {
    return { due: false, isFridayFinalTick: false, week };
  }

  const isFridayFinalWindow = week.isFriday && week.localHour >= cfg.fridayHour;
  const fridayAlreadyNotified =
    prevReport?.week?.weekKey === week.weekKey && Boolean(prevReport?.fridayNotifiedAt);

  if (isFridayFinalWindow && !fridayAlreadyNotified) {
    return { due: true, isFridayFinalTick: true, week };
  }

  const prevAt = prevReport?.generatedAt ? Date.parse(prevReport.generatedAt) : 0;
  const sameWeek = prevReport?.week?.weekKey === week.weekKey;
  if (!sameWeek || !prevAt || nowMs - prevAt >= cfg.updateIntervalMinutes * 60_000) {
    return { due: true, isFridayFinalTick: false, week };
  }

  return { due: false, isFridayFinalTick: false, week };
}
