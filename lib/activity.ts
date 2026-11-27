/**
 * Live activity of one sub agent, read from the tail of its transcript (logs/<ID>/<key>.<provider>.jsonl, claude stream-json).
 * Read-only and cheap: only the last TAIL_BYTES are read, results are cached by file size + mtime.
 * Never returns typed text, file contents or tool results: only what the agent is doing (tool + target).
 */
import fs from 'node:fs';
import path from 'node:path';

const TAIL_BYTES = 96 * 1024;
const cache = new Map(); // file -> { size, mtimeMs, value }

const short = (s, n = 70) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const base = (p) => { const s = String(p || '').replace(/\\/g, '/').split('/').filter(Boolean); return s.slice(-2).join('/'); };

/** One short Vietnamese line for a tool call. The input is never echoed in full (no typed text, no file content). */
export function describeTool(name: any, input: Record<string, any> = {}) {
  const n = String(name || '');
  if (n === 'Read') return `Đọc ${base(input.file_path)}`;
  if (n === 'Write') return `Ghi file ${base(input.file_path)}`;
  if (n === 'Edit' || n === 'MultiEdit' || n === 'NotebookEdit') return `Sửa file ${base(input.file_path || input.notebook_path)}`;
  if (n === 'Grep') return `Tìm "${short(input.pattern, 40)}"${input.path ? ' trong ' + base(input.path) : ''}`;
  if (n === 'Glob') return `Liệt kê file ${short(input.pattern, 40)}`;
  if (n === 'Bash' || n === 'PowerShell') return `Chạy lệnh: ${short(input.description || input.command, 60)}`;
  if (n === 'Agent' || n === 'Task') return `Giao việc cho sub agent: ${short(input.description, 50)}`;
  if (n === 'WebFetch') return `Mở trang ${short(input.url, 50)}`;
  if (n === 'TodoWrite') return 'Cập nhật danh sách việc';
  if (n === 'Skill') return `Dùng skill ${short(input.skill, 30)}`;
  const chrome = /^mcp__(?:claude-in-chrome|chrome|browser)[\w-]*__(.+)$/i.exec(n);
  if (chrome) {
    const a = chrome[1];
    if (/navigate/.test(a)) return `Chrome: mở ${short(input.url, 50)}`;
    if (/screenshot|computer/.test(a) && input.action) return `Chrome: ${short(input.action, 20)}`;
    if (/get_page_text|read_page/.test(a)) return 'Chrome: đọc nội dung trang';
    if (/find/.test(a)) return `Chrome: tìm phần tử "${short(input.query, 36)}"`;
    if (/form_input|type/.test(a)) return 'Chrome: nhập vào ô trên trang';
    if (/javascript/.test(a)) return 'Chrome: kiểm tra DOM bằng script';
    if (/tabs/.test(a)) return 'Chrome: quản lý tab';
    return `Chrome: ${a.replace(/_/g, ' ')}`;
  }
  const mcp = /^mcp__([\w-]+)__(.+)$/.exec(n);
  if (mcp) return `${mcp[1]}: ${mcp[2].replace(/_/g, ' ')}`;
  return n || 'đang xử lý';
}

function parseTail(text: string) {
  const lines = text.split(/\r?\n/);
  const actions: string[] = [];
  let turns = 0, toolCalls = 0, lastText = '', model = '', finished = false, usd: number | null = null;
  for (const line of lines) {
    if (!line || line[0] !== '{') continue;
    let o; try { o = JSON.parse(line); } catch { continue; } // the first line of a tail is usually cut in half
    if (o.type === 'system' && o.model) model = o.model;
    if (o.type === 'result') { finished = true; usd = Number(o.total_cost_usd ?? o.cost_usd ?? 0) || null; if (o.num_turns) turns = o.num_turns; }
    if (o.type !== 'assistant') continue;
    turns++;
    for (const c of o.message?.content || []) {
      if (c.type === 'tool_use') { toolCalls++; actions.push(describeTool(c.name, c.input)); }
      else if (c.type === 'text' && c.text?.trim()) lastText = short(c.text, 160);
    }
  }
  return { actions, turns, toolCalls, lastText, model, finished, usd };
}

/**
 * @returns {{ now: string, recent: string[], turns: number, toolCalls: number, note: string, lastAt: string|null, idleSec: number|null, finished: boolean } | null}
 */
export function readActivity(file) {
  let st; try { st = fs.statSync(file); } catch { return null; }
  const hit = cache.get(file);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return { ...hit.value, idleSec: Math.round((Date.now() - st.mtimeMs) / 1000) };
  let text = '';
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const len = Math.min(st.size, TAIL_BYTES);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, st.size - len);
      text = buf.toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { return null; }
  const p = parseTail(text);
  const value = {
    now: p.finished ? 'Đã xong, đang ghi kết quả' : p.actions.at(-1) || (p.lastText ? 'Đang suy nghĩ / viết' : 'Đang khởi động'),
    recent: p.actions.slice(-5).reverse(),
    turns: p.turns, toolCalls: p.toolCalls, note: p.lastText, model: p.model,
    lastAt: new Date(st.mtimeMs).toISOString(), finished: p.finished,
  };
  cache.set(file, { size: st.size, mtimeMs: st.mtimeMs, value });
  if (cache.size > 400) cache.delete(cache.keys().next().value);
  return { ...value, idleSec: Math.round((Date.now() - st.mtimeMs) / 1000) };
}

/** Transcript path of a job; provider comes from the job's "ai" field ("claude:opus", "gemini:pro", "pacx-auth-bot CLI"). */
export function activityOfJob(logsDir, taskId, key, ai) {
  const provider = /^gemini/.test(String(ai)) ? 'gemini' : /^claude/.test(String(ai)) ? 'claude' : null;
  if (!provider) return { now: /auth-bot/.test(String(ai)) ? 'pacx-auth-bot đang chạy flow trên staging' : 'Đang chờ', recent: [], turns: 0, toolCalls: 0, note: '', lastAt: null, idleSec: null, finished: false };
  if (provider === 'gemini') {
    const a = readActivity(path.join(logsDir, String(taskId), `${key}.gemini.jsonl`));
    return { now: 'Gemini đang đọc và soạn (chế độ chỉ đọc, không có log từng bước)', recent: [], turns: 0, toolCalls: 0, note: '', lastAt: a?.lastAt || null, idleSec: a?.idleSec ?? null, finished: false };
  }
  return readActivity(path.join(logsDir, String(taskId), `${key}.claude.jsonl`))
    || { now: 'Đang khởi động', recent: [], turns: 0, toolCalls: 0, note: '', lastAt: null, idleSec: null, finished: false };
}
