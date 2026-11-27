/**
 * Project and bot registry: config/projects.json.
 *
 * One file lists every project the dashboard knows and every bot that serves it. start-all starts the bots that have a
 * `start` command, the dashboard probes each bot's `health` URL, and the 3D office gives each bot a zone inside its
 * project's wing. Adding a project or a bot means adding an entry to that file; no code change.
 *
 * The built-in bots keep their own adapters (adapter: auth | trello | devwatch | self). Any other bot uses the generic
 * adapter: online or offline from `health`, and the text of `activity` / `message` / `status` from that JSON if present.
 * The file is re-read when it changes, so the dashboard picks up a new bot without a restart (start-all needs one).
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './env.js';

export const ROOT = REPO_ROOT;
export const PROJECTS_FILE = path.join(ROOT, 'config', 'projects.json');

const ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
const ADAPTERS = new Set(['auth', 'trello', 'devwatch', 'self', 'generic']);
const PROPS = new Set(['vault', 'board', 'rack', 'desk']);
const hex = (c) => (/^#[0-9a-f]{6}$/i.test(String(c || '')) ? String(c) : null);
const text = (s, max = 120) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Used when config/projects.json is missing or unreadable: the bots that existed before the registry. */
export const DEFAULT_REGISTRY = {
  projects: [{ id: 'pacx', name: 'PACX', color: '#3b82f6', sites: ['SG', 'MY', 'TH', 'PH'], primary: true }],
  bots: [
    { id: 'pacx-qa-workspace', project: 'pacx', name: 'pacx-qa-workspace', label: 'Điều phối QA', adapter: 'self', dir: '.', port: 3900, start: ['dist/bot.js', 'watch'], buildScript: 'build', buildCheck: 'dist/bot.js', health: '/api/state', freePort: true, color: '#3b82f6' },
    { id: 'pacx-auth-bot', project: 'pacx', name: 'pacx-auth-bot', label: 'Auth & 2FA', adapter: 'auth', dir: 'S:\\work-space\\pacx-auth-bot', port: 3888, start: ['dist/server.js'], buildScript: 'build', buildCheck: 'dist/server.js', health: '/api/status', page: '/', freePort: true, color: '#10b981', props: 'vault' },
    { id: 'trello-claude-bot', project: 'pacx', name: 'trello-claude-bot', label: 'Trello & Git', adapter: 'trello', dir: 'S:\\work-space\\trello-claude-bot', port: 3000, start: ['dist/server.js'], buildScript: 'build', buildCheck: 'dist/server.js', health: '/health', page: '/dashboard', freePort: true, color: '#0284c7', props: 'board' },
    { id: 'dev-watch-bot', project: null, name: 'dev-watch-bot', label: 'CVE & EOL', adapter: 'devwatch', dir: 'S:\\work-space\\dev-watch-bot', where: 'GitHub Actions', color: '#a855f7', props: 'rack' },
  ],
};

/**
 * Validates and fills defaults. `errors` block a save from the web page (a bad entry is dropped when the file is read);
 * `warnings` are shown but do not block.
 */
export function normalizeRegistry(raw: any) {
  const errors: string[] = [];
  const warnings: string[] = [];
  const builtIn = new Set<string>();
  const projects: any[] = [];
  const bots: any[] = [];
  const pIds = new Set();
  const bIds = new Set();
  const ports = new Map();
  for (const p of Array.isArray(raw?.projects) ? raw.projects : []) {
    const id = String(p?.id || '');
    if (!ID.test(id)) { errors.push(`Dự án có id không hợp lệ: "${id}" (chỉ a-z, 0-9, dấu -)`); continue; }
    if (pIds.has(id)) { errors.push(`Trùng id dự án: ${id}`); continue; }
    pIds.add(id);
    const sites = (Array.isArray(p.sites) ? p.sites : []).map((s) => text(s, 8).toUpperCase()).filter(Boolean).slice(0, 12);
    // qaRoot: the QA repo of a product run with `bot.mjs ... --project <id>` (same layout as the PACX repo).
    // The primary project keeps config/bot.json pacxRoot.
    const qaRoot = typeof p.qaRoot === 'string' && p.qaRoot.trim() ? p.qaRoot.trim() : null;
    if (qaRoot && !(path.isAbsolute(qaRoot) || /^[a-z]:[\\/]/i.test(qaRoot))) { errors.push(`Dự án ${id}: thư mục QA phải là đường dẫn đầy đủ (vd S:\\JOB\\ShopX)`); continue; }
    const defaultSite = p.defaultSite ? text(p.defaultSite, 8).toUpperCase() : null;
    if (defaultSite && sites.length && !sites.includes(defaultSite)) warnings.push(`Dự án ${id}: site mặc định ${defaultSite} không nằm trong danh sách site`);
    projects.push({
      id,
      name: text(p.name || id, 40),
      description: text(p.description, 200),
      color: hex(p.color) || '#64748b',
      sites,
      primary: p.primary === true,
      qaRoot,
      defaultSite,
    });
  }
  if (projects.length && !projects.some((p) => p.primary)) projects[0].primary = true;
  if (projects.filter((p) => p.primary).length > 1) {
    warnings.push('Có nhiều hơn một dự án chính: dùng dự án đầu tiên');
    let seen = false;
    for (const p of projects) { if (p.primary && seen) p.primary = false; if (p.primary) seen = true; }
  }
  for (const b of Array.isArray(raw?.bots) ? raw.bots : []) {
    const id = String(b?.id || '');
    if (!ID.test(id)) { errors.push(`Bot có id không hợp lệ: "${id}"`); continue; }
    if (bIds.has(id)) { errors.push(`Trùng id bot: ${id}`); continue; }
    let project = b.project == null || b.project === '' ? null : String(b.project);
    if (project && !pIds.has(project)) { errors.push(`Bot ${id}: dự án "${project}" chưa khai báo trong "projects"`); project = null; }
    let port = b.port == null ? null : Number(b.port);
    if (port != null && !(Number.isInteger(port) && port > 0 && port < 65536)) { errors.push(`Bot ${id}: port không hợp lệ (${b.port})`); port = null; }
    if (port != null && ports.has(port)) { errors.push(`Bot ${id}: port ${port} trùng với ${ports.get(port)}`); port = null; }
    if (port != null) ports.set(port, id);
    const start = Array.isArray(b.start) && b.start.length && b.start.every((x) => typeof x === 'string') ? b.start.slice(0, 12) : null;
    // start[0] is the script node runs: a relative path inside the bot folder, never a node flag (-e, --require, ...)
    if (start && (/^-/.test(start[0]) || path.isAbsolute(start[0]) || /^[a-z]:/i.test(start[0]) || start[0].split(/[\\/]/).includes('..'))) {
      errors.push(`Bot ${id}: lệnh chạy phải bắt đầu bằng file script trong thư mục bot (vd src/server.js), không được là tuỳ chọn của node hay đường dẫn ra ngoài`); continue;
    }
    if (start && !b.dir) errors.push(`Bot ${id}: có "start" nhưng thiếu "dir", sẽ không được khởi động`);
    const adapter = ADAPTERS.has(b.adapter) ? b.adapter : 'generic';
    if (adapter !== 'generic' && builtIn.has(adapter)) { errors.push(`Bot ${id}: adapter "${adapter}" chỉ dùng cho một bot`); continue; }
    if (adapter !== 'generic') builtIn.add(adapter);
    // the dashboard itself: turning it off or removing its start command would lock the owner out of this page
    if (adapter === 'self' && (b.enabled === false || !start || !b.dir || !port)) { errors.push(`Bot ${id}: bot điều phối chạy chính dashboard này, không được tắt hoặc bỏ cổng, thư mục, lệnh chạy`); continue; }
    const buildScript = b.buildScript == null || b.buildScript === '' ? null : String(b.buildScript);
    if (buildScript && !/^[\w:.-]{1,40}$/.test(buildScript)) { errors.push(`Bot ${id}: buildScript chỉ là tên npm script (vd "build")`); continue; }
    const health = typeof b.health === 'string' && b.health.startsWith('/') ? b.health : null;
    if (adapter === 'generic' && port && !health) warnings.push(`Bot ${id}: thiếu "health" (vd "/health"), dashboard không biết bot sống hay chết`);
    bIds.add(id);
    bots.push({
      id,
      project,
      name: text(b.name || id, 40),
      label: text(b.label, 40),
      description: text(b.description, 200),
      adapter,
      dir: b.dir ? String(b.dir) : null,
      port,
      start: start && b.dir ? start : null,
      buildScript,
      buildCheck: typeof b.buildCheck === 'string' ? b.buildCheck : null,
      health,
      page: typeof b.page === 'string' && b.page.startsWith('/') ? b.page : null,
      where: text(b.where, 60),
      freePort: b.freePort === true,
      enabled: b.enabled !== false,
      color: hex(b.color) || '#64748b',
      props: PROPS.has(b.props) ? b.props : 'desk',
    });
  }
  if (Array.isArray(raw?.bots) && raw.bots.length && !bots.some((b) => b.adapter === 'self')) errors.push('Thiếu bot điều phối (adapter "self"): không có nó start-all không chạy dashboard');
  return { projects, bots, errors, warnings };
}

const cache: { file: string | null; mtimeMs: number; value: any } = { file: null, mtimeMs: -1, value: null };

/** Reads the registry (cached until the file changes). Never throws: a broken file falls back to DEFAULT_REGISTRY. */
export function loadRegistry(file = process.env.PACX_PROJECTS_FILE || PROJECTS_FILE) {
  let st: fs.Stats | null = null;
  try { st = fs.statSync(file); } catch { /* missing */ }
  const mtimeMs = st ? st.mtimeMs : 0;
  if (cache.value && cache.file === file && cache.mtimeMs === mtimeMs) return cache.value;
  let value;
  if (!st) value = { ...normalizeRegistry(DEFAULT_REGISTRY), source: 'default' };
  else {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      value = { ...normalizeRegistry(raw), source: file };
    } catch (e) {
      const base = normalizeRegistry(DEFAULT_REGISTRY);
      value = { ...base, warnings: [`Không đọc được ${path.basename(file)}: ${e.message}. Đang dùng danh sách mặc định.`, ...base.warnings], source: 'default' };
    }
  }
  Object.assign(cache, { file, mtimeMs, value });
  return value;
}

/** Absolute bot directory ("." and relative paths are resolved from the workspace root). */
export function botDir(bot) {
  if (!bot?.dir) return null;
  return path.isAbsolute(bot.dir) ? bot.dir : path.resolve(ROOT, bot.dir);
}

/** What the browser gets: no build commands, no start arguments. */
export function publicRegistry(reg = loadRegistry()) {
  return {
    projects: reg.projects.map((p) => ({ ...p, qaReady: Boolean(p.primary || (p.qaRoot && fs.existsSync(p.qaRoot))) })),
    bots: reg.bots.filter((b) => b.enabled).map((b) => ({ id: b.id, project: b.project, name: b.name, label: b.label, description: b.description, adapter: b.adapter, port: b.port, page: b.page, where: b.where, color: b.color, props: b.props, managed: Boolean(b.start) })),
    errors: reg.errors,
    warnings: reg.warnings,
  };
}

/** Status of a generic bot from its health JSON: busy / failed / idle, plus a short activity line. */
export function genericStatus(probe) {
  if (!probe || !probe.online) return { state: 'DISCONNECTED', activity: '' };
  const j = probe.json && typeof probe.json === 'object' ? probe.json : {};
  const pick = ['activity', 'currentActivity', 'message', 'status'].map((k) => j[k]).find((v) => typeof v === 'string' && v.trim());
  const s = String(j.state || j.status || '').toLowerCase();
  const state = j.busy === true || /running|busy|working|processing/.test(s) ? 'PROCESSING'
    : /fail|error|down/.test(s) ? 'FAILED'
      : /wait|queue|pending/.test(s) ? 'WAITING' : 'IDLE';
  return { state, activity: text(pick, 160) };
}

/**
 * Writes the registry after validation. Refuses (returns the errors) when anything blocks; keeps the previous file in
 * config/projects.history/ (last 30) so a bad edit can be rolled back by hand.
 */
export function saveRegistry(raw, { file = process.env.PACX_PROJECTS_FILE || PROJECTS_FILE, by = 'admin' } = {}) {
  const reg = normalizeRegistry(raw);
  if (reg.errors.length) return { ok: false, errors: reg.errors, warnings: reg.warnings };
  if (!reg.projects.length) return { ok: false, errors: ['Cần ít nhất một dự án'], warnings: reg.warnings };
  const histDir = path.join(path.dirname(file), 'projects.history');
  if (fs.existsSync(file)) {
    fs.mkdirSync(histDir, { recursive: true });
    fs.copyFileSync(file, path.join(histDir, new Date().toISOString().replace(/[:.]/g, '-') + '.json'));
    const old = fs.readdirSync(histDir).filter((f) => f.endsWith('.json')).sort();
    for (const f of old.slice(0, Math.max(0, old.length - 30))) { try { fs.unlinkSync(path.join(histDir, f)); } catch { /* keep */ } }
  }
  const out = { _doc: 'Danh sách dự án và bot. Sửa trên dashboard (mục Cấu hình, cần đăng nhập) hoặc sửa tay file này. Xem README mục "Thêm dự án".', updatedAt: new Date().toISOString(), updatedBy: by, projects: reg.projects, bots: reg.bots };
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return { ok: true, errors: [], warnings: reg.warnings, registry: loadRegistry(file) };
}
