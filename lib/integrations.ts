/**
 * Admin-managed integrations for Postman and MongoDB Compass (+ flexible SSH tunnels).
 *
 * Non-secret settings live in `~/.gemini/config/mcp/integrations.json`.
 * Secrets (DB passwords/URIs, Postman API key) live in `~/.gemini/config/mcp/mongo-connections.local.json` (mode 0600)
 * and are NEVER returned to the browser. Saving automatically syncs `~/.gemini/config/mcp_config.json`.
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const SITE_ID_RE = /^[a-z0-9][a-z0-9-]{0,24}$/;
const POSTMAN_MODES = new Set(['remote-minimal', 'remote-full', 'remote-apikey', 'local-apikey']);
const DEFAULT_PACX_BACKEND_ENV = 'S:\\JOB\\PACX\\PACX\\project\\source\\pi-ecom-system\\backend\\.env';

export function defaultPaths(overrides: Record<string, any> = {}) {
  const home = overrides.home || process.env.USERPROFILE || process.env.HOME || 'C:\\Users\\ACER';
  const appData = overrides.appData || process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const geminiCfg = overrides.geminiConfigDir || path.join(home, '.gemini', 'config');
  const mcpDir = overrides.mcpDir || path.join(geminiCfg, 'mcp');
  return {
    home,
    mcpDir,
    mcpConfigFile: overrides.mcpConfigFile || path.join(geminiCfg, 'mcp_config.json'),
    settingsFile: overrides.settingsFile || path.join(mcpDir, 'integrations.json'),
    secretsFile: overrides.secretsFile || path.join(mcpDir, 'mongo-connections.local.json'),
    wrapperScript: overrides.wrapperScript || path.join(mcpDir, 'mongo-compass-mcp.mjs'),
    compassDir: overrides.compassDir || path.join(appData, 'MongoDB Compass', 'Connections'),
    backendEnvFile: overrides.backendEnvFile ?? DEFAULT_PACX_BACKEND_ENV,
    postmanRcFile: overrides.postmanRcFile ?? path.join(home, '.postman', 'postmanrc'),
    postmanPluginFile: overrides.postmanPluginFile ?? path.join(geminiCfg, 'plugins', 'postman', 'mcp_config.json'),
    sshKeyDefault: path.join(home, '.ssh', 'ethanhskey2').replace(/\\/g, '/'),
  };
}

export function defaultIntegrations(paths = defaultPaths()) {
  const key = paths.sshKeyDefault;
  return {
    postman: {
      enabled: true,
      mode: 'remote-minimal',
      workspaceId: '',
      workspaceName: '',
      accountUser: '',
      teamName: '',
    },
    databases: [
      {
        id: 'sg',
        label: 'DB SG (Staging)',
        favorite: 'DB SG',
        enabled: true,
        readOnly: true,
        host: '10.2.12.2',
        port: 27017,
        database: '',
        authSource: 'admin',
        username: '',
        ssh: {
          enabled: true,
          useProxyJump: false,
          jumpHost: '10.1.30.2',
          jumpPort: 23356,
          jumpUser: 'heysheep01',
          targetHost: '10.2.12.2',
          targetPort: 27017,
          targetUser: '',
          localPort: 27018,
          keyFile: key,
        },
      },
      {
        id: 'my',
        label: 'DB MY (Malaysia)',
        favorite: 'DB MY',
        enabled: true,
        readOnly: true,
        host: '127.0.0.1',
        port: 27017,
        database: '',
        authSource: 'admin',
        username: '',
        ssh: {
          enabled: true,
          useProxyJump: true,
          jumpHost: '10.1.30.2',
          jumpPort: 23356,
          jumpUser: 'heysheep01',
          targetHost: '10.1.61.18',
          targetPort: 2222,
          targetUser: 'adminos',
          localPort: 27019,
          keyFile: key,
        },
      },
      {
        id: 'th',
        label: 'DB TH (Thailand)',
        favorite: 'DB TH',
        enabled: true,
        readOnly: true,
        host: '127.0.0.1',
        port: 27017,
        database: '',
        authSource: 'admin',
        username: '',
        ssh: {
          enabled: true,
          useProxyJump: true,
          jumpHost: '10.1.30.2',
          jumpPort: 23356,
          jumpUser: 'heysheep01',
          targetHost: '10.1.62.18',
          targetPort: 2222,
          targetUser: 'adminos',
          localPort: 27020,
          keyFile: key,
        },
      },
    ],
  };
}

function readJsonSafe(file: string, fallback: any = null): any {
  try {
    const raw = fs.readFileSync(file, 'utf8').trim();
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, obj, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { mode });
  fs.renameSync(tmp, file);
}

export function maskSecret(val) {
  const s = String(val || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}...${s.slice(-4)}`;
}

export function maskMongoUri(raw) {
  try {
    const u = new URL(raw);
    const auth = u.username ? `${decodeURIComponent(u.username)}:***@` : '';
    return `${u.protocol}//${auth}${u.host}${u.pathname}${u.search}`;
  } catch {
    return raw ? '<uri>' : '';
  }
}

export function readCompassConnections(compassDir) {
  const map = new Map();
  if (!compassDir || !fs.existsSync(compassDir)) return map;
  for (const name of fs.readdirSync(compassDir)) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(compassDir, name);
    const data = readJsonSafe(file);
    const fav = data?.connectionInfo?.favorite?.name;
    const co = data?.connectionInfo?.connectionOptions || {};
    const uri = co?.connectionString;
    if (typeof fav === 'string' && fav.trim() && typeof uri === 'string' && uri.trim()) {
      let host = '', port = '';
      try {
        const u = new URL(uri.trim());
        host = u.hostname;
        port = u.port || '27017';
      } catch {}
      map.set(fav.trim().toLowerCase(), {
        favorite: fav.trim(),
        uri: uri.trim(),
        file,
        hasSsh: Boolean(co?.sshTunnel),
        host,
        port,
      });
    }
  }
  return map;
}

function readBackendTestUri(envFile) {
  if (!envFile || !fs.existsSync(envFile)) return '';
  try {
    const txt = fs.readFileSync(envFile, 'utf8');
    const m = /^\s*MONGODB_TEST_URL\s*=\s*(.+)$/m.exec(txt);
    return m ? m[1].trim().replace(/^(['"])(.*)\1$/, '$2').trim() : '';
  } catch {
    return '';
  }
}

function normalizeSsh(raw: any, fallback: Record<string, any> = {}) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const f = fallback || {};
  return {
    enabled: s.enabled !== undefined ? Boolean(s.enabled) : Boolean(f.enabled),
    useProxyJump: s.useProxyJump !== undefined ? Boolean(s.useProxyJump) : Boolean(f.useProxyJump),
    jumpHost: String(s.jumpHost ?? f.jumpHost ?? '').trim(),
    jumpPort: Number(s.jumpPort ?? f.jumpPort ?? 23356) || 23356,
    jumpUser: String(s.jumpUser ?? f.jumpUser ?? '').trim(),
    targetHost: String(s.targetHost ?? f.targetHost ?? '').trim(),
    targetPort: Number(s.targetPort ?? f.targetPort ?? 2222) || 2222,
    targetUser: String(s.targetUser ?? f.targetUser ?? '').trim(),
    localPort: Number(s.localPort ?? f.localPort ?? 27018) || 27018,
    keyFile: String(s.keyFile ?? f.keyFile ?? '').trim(),
  };
}

function normalizeDbEntry(raw: any, fallback: Record<string, any> = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    id: String(r.id ?? fallback.id ?? '').trim().toLowerCase(),
    label: String(r.label ?? fallback.label ?? '').trim(),
    favorite: String(r.favorite ?? fallback.favorite ?? '').trim(),
    enabled: r.enabled !== undefined ? Boolean(r.enabled) : (fallback.enabled !== false),
    readOnly: r.readOnly !== undefined ? Boolean(r.readOnly) : (fallback.readOnly !== false),
    host: String(r.host ?? fallback.host ?? '127.0.0.1').trim() || '127.0.0.1',
    port: Number(r.port ?? fallback.port ?? 27017) || 27017,
    database: String(r.database ?? fallback.database ?? '').trim(),
    authSource: String(r.authSource ?? fallback.authSource ?? 'admin').trim(),
    username: String(r.username ?? fallback.username ?? '').trim(),
    ssh: normalizeSsh(r.ssh, fallback.ssh),
  };
}

function readSettingsRaw(paths) {
  const defs = defaultIntegrations(paths);
  const stored = readJsonSafe(paths.settingsFile, null);
  if (!stored || typeof stored !== 'object') return defs;

  const postman = {
    enabled: stored.postman?.enabled !== undefined ? Boolean(stored.postman.enabled) : defs.postman.enabled,
    mode: POSTMAN_MODES.has(stored.postman?.mode) ? stored.postman.mode : defs.postman.mode,
    workspaceId: typeof stored.postman?.workspaceId === 'string' ? stored.postman.workspaceId.trim() : '',
    workspaceName: typeof stored.postman?.workspaceName === 'string' ? stored.postman.workspaceName.trim() : '',
    accountUser: typeof stored.postman?.accountUser === 'string' ? stored.postman.accountUser.trim() : '',
    teamName: typeof stored.postman?.teamName === 'string' ? stored.postman.teamName.trim() : '',
  };

  const defById = new Map(defs.databases.map((d) => [d.id, d]));
  const dbs = Array.isArray(stored.databases) && stored.databases.length
    ? stored.databases.map((d) => normalizeDbEntry(d, defById.get(String(d?.id || '').toLowerCase())))
    : defs.databases;

  return { postman, databases: dbs };
}

function readSecretsRaw(paths) {
  const data = readJsonSafe(paths.secretsFile, {});
  return data && typeof data === 'object' ? data : {};
}

function resolveDbConnection(db, secrets, compassMap, backendEnvFile) {
  const sec = secrets?.[db.id] && typeof secrets[db.id] === 'object' ? secrets[db.id] : {};
  const compass = db.favorite ? compassMap.get(db.favorite.toLowerCase()) : null;

  if (typeof sec.uri === 'string' && sec.uri.trim()) {
    try {
      const u = new URL(sec.uri.trim());
      return {
        uri: u.toString(),
        username: decodeURIComponent(u.username || db.username || ''),
        hasPassword: Boolean(u.password),
        source: 'override-uri',
      };
    } catch {
      // fall through
    }
  }

  let baseUri = compass?.uri || '';
  let envFallback = false;
  if (!baseUri && db.id === 'sg') {
    baseUri = readBackendTestUri(backendEnvFile);
    envFallback = Boolean(baseUri);
  }

  let parsed: URL | null = null;
  if (baseUri) {
    try { parsed = new URL(baseUri); } catch { parsed = null; }
  }
  if (!parsed) {
    parsed = new URL(`mongodb://${db.host || '127.0.0.1'}:${db.port || 27017}/${db.database || ''}`);
    if (db.authSource) parsed.searchParams.set('authSource', db.authSource);
  }

  if (db.username) parsed.username = encodeURIComponent(db.username);
  if (sec.password) {
    parsed.password = encodeURIComponent(String(sec.password));
  } else if (!parsed.password && db.id === 'sg') {
    const envUri = readBackendTestUri(backendEnvFile);
    if (envUri) {
      try {
        const eu = new URL(envUri);
        if (!parsed.username && eu.username) parsed.username = eu.username;
        if (eu.password) {
          parsed.password = eu.password;
          envFallback = true;
        }
        if (parsed.pathname === '/' && eu.pathname && eu.pathname !== '/') parsed.pathname = eu.pathname;
        if (!parsed.search && eu.search) parsed.search = eu.search;
      } catch {
        // ignore invalid envUri
      }
    }
  }

  if (db.database) parsed.pathname = `/${db.database.replace(/^\/+/, '')}`;
  if (db.authSource) parsed.searchParams.set('authSource', db.authSource);

  const source = sec.password ? 'override' : envFallback ? 'env' : (compass && parsed.password ? 'compass' : (parsed.password ? 'configured' : 'missing'));
  return {
    uri: parsed.toString(),
    username: decodeURIComponent(parsed.username || ''),
    hasPassword: Boolean(parsed.password),
    source,
    compassFound: Boolean(compass),
  };
}

export function postmanEndpointForMode(mode) {
  return mode === 'remote-full' ? 'https://mcp.postman.com/mcp' : 'https://mcp.postman.com/minimal';
}

function readPostmanCliProfile(postmanRcFile: string) {
  if (!postmanRcFile || !fs.existsSync(postmanRcFile)) return null;
  const raw = readJsonSafe(postmanRcFile, null);
  const profiles = raw?.login?._profiles;
  if (!profiles || typeof profiles !== 'object') return null;
  for (const p of Object.values<any>(profiles)) {
    const apiKey = String(p?.postmanApiKey || '').trim();
    if (!apiKey) continue;
    return {
      apiKey,
      username: String(p?.username || '').trim(),
      userId: String(p?.userId || '').trim(),
      teamId: String(p?.teamId || '').trim(),
      alias: String(p?.alias || '').trim(),
      region: String(p?.region || '').trim(),
    };
  }
  return null;
}

function readPostmanPluginInfo(postmanPluginFile: string) {
  if (!postmanPluginFile || !fs.existsSync(postmanPluginFile)) return { installed: false, endpoint: '' };
  const raw = readJsonSafe(postmanPluginFile, null);
  const pm = raw?.mcpServers?.postman || {};
  return {
    installed: true,
    endpoint: String(pm.serverUrl || pm.url || ''),
  };
}

function resolvePostmanAuth(secrets: any, paths: ReturnType<typeof defaultPaths>, explicitKey = '') {
  const cli = readPostmanCliProfile(paths.postmanRcFile);
  const typed = String(explicitKey || '').trim();
  if (typed) return { apiKey: typed, source: 'input' as const, cli };
  const saved = String(secrets?.postman?.apiKey || '').trim();
  if (saved) return { apiKey: saved, source: 'saved' as const, cli };
  if (cli?.apiKey && secrets?.postman?.cleared !== true) {
    return { apiKey: cli.apiKey, source: 'postman-cli' as const, cli };
  }
  return { apiKey: '', source: '' as const, cli };
}

/** Loads integration settings + status safe for browser rendering (never returns plaintext secrets). */
export function loadIntegrations(opts: Record<string, any> = {}) {
  const paths = defaultPaths(opts);
  const settings = readSettingsRaw(paths);
  const secrets = readSecretsRaw(paths);
  const compassMap = readCompassConnections(paths.compassDir);
  const { apiKey, source: apiKeySource, cli } = resolvePostmanAuth(secrets, paths);
  const pluginInfo = readPostmanPluginInfo(paths.postmanPluginFile);

  const databases = settings.databases.map((db) => {
    const res = resolveDbConnection(db, secrets, compassMap, paths.backendEnvFile);
    const compass = db.favorite ? compassMap.get(db.favorite.toLowerCase()) : null;
    const localEndpoint = db.ssh?.enabled ? `127.0.0.1:${db.ssh.localPort}` : `${db.host || '127.0.0.1'}:${db.port || 27017}`;
    const compassTarget = compass ? `${compass.host || '?'}:${compass.port || '27017'}` : '';
    const compassNeedsSync = Boolean(
      compass && db.ssh?.enabled && (compass.hasSsh || compass.host !== '127.0.0.1' || Number(compass.port || 27017) !== Number(db.ssh.localPort)),
    );
    return {
      ...db,
      username: db.username || res.username,
      status: {
        hasPassword: res.hasPassword,
        hasCustomUri: Boolean(secrets?.[db.id]?.uri),
        source: res.source,
        compassFound: res.compassFound,
        compassHasSsh: Boolean(compass?.hasSsh),
        compassTarget,
        compassNeedsSync,
        localEndpoint,
        maskedUri: maskMongoUri(res.uri),
      },
    };
  });

  return {
    postman: {
      ...settings.postman,
      endpoint: postmanEndpointForMode(settings.postman.mode),
      hasApiKey: Boolean(apiKey),
      apiKeyMasked: maskSecret(apiKey),
      apiKeySource,
      cliConnected: Boolean(cli?.apiKey),
      cliUsername: cli?.username || '',
      pluginInstalled: pluginInfo.installed,
      pluginEndpoint: pluginInfo.endpoint,
    },
    databases,
    compassFavorites: [...compassMap.values()].map((c) => c.favorite),
    mcpConfigFile: paths.mcpConfigFile,
  };
}

export function validateIntegrations(payload: any) {
  const errors: string[] = [];
  if (!payload || typeof payload !== 'object') return ['Dữ liệu không hợp lệ'];

  const pm = payload.postman || {};
  if (pm.mode && !POSTMAN_MODES.has(pm.mode)) {
    errors.push(`Chế độ Postman "${pm.mode}" không hợp lệ`);
  }
  if ((pm.mode === 'remote-apikey' || pm.mode === 'local-apikey') && pm.enabled !== false && !pm.hasApiKey && !pm.cliConnected && !String(pm.apiKey || '').trim()) {
    errors.push('Chế độ Postman API Key cần nhập POSTMAN_API_KEY');
  }

  const dbs = Array.isArray(payload.databases) ? payload.databases : [];
  const ids = new Set<string>();
  const localPorts = new Map<number, string>();

  for (const raw of dbs) {
    const id = String(raw?.id || '').trim().toLowerCase();
    const label = raw?.label || id || 'Database mới';
    if (!SITE_ID_RE.test(id)) {
      errors.push(`${label}: mã DB chỉ gồm a-z, 0-9, dấu - (1-25 ký tự)`);
      continue;
    }
    if (ids.has(id)) errors.push(`${label}: trùng mã "${id}"`);
    ids.add(id);

    const port = Number(raw?.port ?? 27017);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      errors.push(`${label}: cổng MongoDB phải từ 1 đến 65535`);
    }
    if (raw?.customUri && String(raw.customUri).trim()) {
      try {
        const u = new URL(String(raw.customUri).trim());
        if (!/^mongodb(\+srv)?:$/i.test(u.protocol)) errors.push(`${label}: URI phải bắt đầu bằng mongodb:// hoặc mongodb+srv://`);
      } catch {
        errors.push(`${label}: URI MongoDB không hợp lệ`);
      }
    }

    const ssh = raw?.ssh || {};
    if (ssh.enabled) {
      const lp = Number(ssh.localPort);
      if (!Number.isInteger(lp) || lp < 1 || lp > 65535) errors.push(`${label}: cổng tunnel local không hợp lệ`);
      else if (localPorts.has(lp)) errors.push(`${label}: cổng tunnel ${lp} trùng với ${localPorts.get(lp)}`);
      else localPorts.set(lp, label);

      if (!String(ssh.jumpHost || '').trim() || !String(ssh.jumpUser || '').trim()) {
        errors.push(`${label}: SSH tunnel cần Jumpbox host và user`);
      }
      if (ssh.useProxyJump && (!String(ssh.targetHost || '').trim() || !String(ssh.targetUser || '').trim())) {
        errors.push(`${label}: SSH đa chặng cần Target host và user`);
      }
    }
  }
  return errors;
}

/** Syncs enabled Postman & MongoDB integrations into Antigravity `mcp_config.json`, preserving unrelated servers. */
export function syncToMcpConfig(opts: Record<string, any> = {}) {
  const paths = defaultPaths(opts);
  const settings = readSettingsRaw(paths);
  const secrets = readSecretsRaw(paths);
  const existing = readJsonSafe(paths.mcpConfigFile, { mcpServers: {} }) || {};
  const servers: Record<string, any> = { ...(existing.mcpServers && typeof existing.mcpServers === 'object' ? existing.mcpServers : {}) };

  for (const key of Object.keys(servers)) {
    if (key === 'postman' || key.startsWith('mongodb-')) {
      delete servers[key];
    }
  }

  const { apiKey } = resolvePostmanAuth(secrets, paths);
  if (settings.postman.enabled) {
    if (settings.postman.mode === 'local-apikey') {
      servers.postman = {
        command: 'npx',
        args: ['-y', '@postman/postman-mcp-server@latest'],
        env: { POSTMAN_API_KEY: apiKey },
      };
    } else if (settings.postman.mode === 'remote-apikey') {
      servers.postman = {
        url: 'https://mcp.postman.com/minimal',
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      };
    } else {
      servers.postman = {
        url: postmanEndpointForMode(settings.postman.mode),
      };
    }
  }

  for (const db of settings.databases) {
    if (!db.enabled) continue;
    const args = [paths.wrapperScript, '--site', db.id];
    if (db.readOnly !== false) args.push('--readOnly');
    servers[`mongodb-${db.id}`] = {
      command: 'node',
      args,
    };
  }

  writeJsonAtomic(paths.mcpConfigFile, { ...existing, mcpServers: servers });
  return { mcpConfigFile: paths.mcpConfigFile, serverKeys: Object.keys(servers) };
}

/** Validates, persists settings & secrets separately, and updates `mcp_config.json`. */
export function saveIntegrations(payload: any, opts: Record<string, any> = {}) {
  const paths = defaultPaths(opts);
  const prevSettings = readSettingsRaw(paths);
  const prevSecrets = readSecretsRaw(paths);
  const { apiKey: existingApiKey, cli } = resolvePostmanAuth(prevSecrets, paths);

  const checkPayload = {
    ...payload,
    postman: {
      ...(payload?.postman || {}),
      hasApiKey: Boolean(existingApiKey) && !payload?.postman?.clearApiKey,
      cliConnected: Boolean(cli?.apiKey) && !payload?.postman?.clearApiKey,
    },
  };
  const errors = validateIntegrations(checkPayload);
  if (errors.length) return { ok: false, errors };

  const postmanSettings = {
    enabled: payload?.postman?.enabled !== false,
    mode: POSTMAN_MODES.has(payload?.postman?.mode) ? payload.postman.mode : 'remote-minimal',
    workspaceId: typeof payload?.postman?.workspaceId === 'string'
      ? payload.postman.workspaceId.trim()
      : (prevSettings.postman.workspaceId || ''),
    workspaceName: typeof payload?.postman?.workspaceName === 'string'
      ? payload.postman.workspaceName.trim()
      : (prevSettings.postman.workspaceName || ''),
    accountUser: typeof payload?.postman?.accountUser === 'string'
      ? payload.postman.accountUser.trim()
      : (prevSettings.postman.accountUser || ''),
    teamName: typeof payload?.postman?.teamName === 'string'
      ? payload.postman.teamName.trim()
      : (prevSettings.postman.teamName || ''),
  };

  const nextSecrets: Record<string, any> = { ...prevSecrets };
  nextSecrets._note = 'Optional local secrets for Postman API key and MongoDB Compass connections. Never commit or share.';

  if (payload?.postman?.clearApiKey) {
    nextSecrets.postman = { apiKey: '', cleared: true };
  } else if (typeof payload?.postman?.apiKey === 'string' && payload.postman.apiKey.trim()) {
    nextSecrets.postman = { apiKey: payload.postman.apiKey.trim() };
  } else if (payload?.postman?.importCliKey && cli?.apiKey) {
    nextSecrets.postman = { apiKey: cli.apiKey };
  }

  const seenIds = new Set();
  const databases = (Array.isArray(payload?.databases) ? payload.databases : []).map((raw) => {
    const db = normalizeDbEntry(raw);
    seenIds.add(db.id);
    const prevDbSec = prevSecrets[db.id] && typeof prevSecrets[db.id] === 'object' ? { ...prevSecrets[db.id] } : {};
    if (raw?.clearSecret) {
      delete prevDbSec.password;
      delete prevDbSec.uri;
    }
    if (typeof raw?.password === 'string' && raw.password !== '') {
      prevDbSec.password = raw.password;
    }
    if (typeof raw?.customUri === 'string' && raw.customUri.trim()) {
      prevDbSec.uri = raw.customUri.trim();
    }
    nextSecrets[db.id] = prevDbSec;
    return db;
  });

  for (const k of Object.keys(nextSecrets)) {
    if (k !== '_note' && k !== 'postman' && !seenIds.has(k)) {
      delete nextSecrets[k];
    }
  }

  writeJsonAtomic(paths.settingsFile, { postman: postmanSettings, databases });
  writeJsonAtomic(paths.secretsFile, nextSecrets, 0o600);
  const sync = syncToMcpConfig(opts);

  return {
    ok: true,
    integrations: loadIntegrations(opts),
    sync,
  };
}

export async function testPostmanConnection(opts: Record<string, any> = {}) {
  const paths = defaultPaths(opts);
  const secrets = readSecretsRaw(paths);
  const settings = readSettingsRaw(paths);
  const { apiKey, source: apiKeySource } = resolvePostmanAuth(secrets, paths, opts.apiKey);
  const mode = opts.mode || settings.postman.mode;

  if (apiKey) {
    const res = await fetch('https://api.getpostman.com/me', {
      headers: { 'X-Api-Key': apiKey },
      signal: AbortSignal.timeout(8000),
    });
    const body: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      const baseErr = body?.error?.message || `Postman API HTTP ${res.status}`;
      const hint = !/^PMAK-/i.test(apiKey)
        ? ' (Lưu ý: Postman API Key phải bắt đầu bằng PMAK-...; nếu trình duyệt tự điền nhầm mật khẩu đăng nhập vào ô API Key, hãy để trống ô này để dùng key đã lưu.)'
        : '';
      return { ok: false, error: `${baseErr}${hint}` };
    }
    let workspaces: Array<{ id: string; name: string; type?: string }> = [];
    try {
      const wsRes = await fetch('https://api.getpostman.com/workspaces', {
        headers: { 'X-Api-Key': apiKey },
        signal: AbortSignal.timeout(8000),
      });
      if (wsRes.ok) {
        const wsJson: any = await wsRes.json().catch(() => ({}));
        workspaces = (Array.isArray(wsJson?.workspaces) ? wsJson.workspaces : []).map((w: any) => ({
          id: String(w.id || ''),
          name: String(w.name || ''),
          type: String(w.type || ''),
        }));
      }
    } catch { /* optional workspaces list */ }
    return {
      ok: true,
      auth: apiKeySource === 'postman-cli' ? 'postman-cli' : 'apiKey',
      user: body?.user?.username || body?.user?.email || 'Authenticated',
      fullName: body?.user?.fullName || '',
      email: body?.user?.email || '',
      team: body?.user?.teamName || '',
      workspaces,
    };
  }

  const endpoint = postmanEndpointForMode(mode);
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}',
    signal: AbortSignal.timeout(8000),
  });
  if (res.status === 401 || res.ok) {
    return {
      ok: true,
      auth: 'oauth-ready',
      endpoint,
      message: 'Endpoint Postman MCP hoạt động và sẵn sàng đăng nhập OAuth trong Antigravity.',
    };
  }
  return { ok: false, error: `Endpoint ${endpoint} trả mã HTTP ${res.status}` };
}

/**
 * Verifies live Postman API connectivity (via typed API key, saved secret, or local `postman login` CLI key),
 * selects workspace metadata, persists config & secrets, and syncs Antigravity `mcp_config.json`.
 */
export async function connectAndSavePostman(opts: Record<string, any> = {}) {
  const paths = defaultPaths(opts);
  const secrets = readSecretsRaw(paths);
  const settings = readSettingsRaw(paths);
  const { apiKey } = resolvePostmanAuth(secrets, paths, opts.apiKey);
  if (!apiKey) {
    return { ok: false, error: 'Chưa có Postman API Key và chưa đăng nhập Postman CLI (`postman login`).' };
  }
  const probe: any = await testPostmanConnection({ ...opts, apiKey });
  if (!probe.ok) return probe;

  const workspaces: Array<{ id: string; name: string }> = Array.isArray(probe.workspaces) ? probe.workspaces : [];
  const wantedWsId = String(opts.workspaceId || settings.postman.workspaceId || '').trim();
  const chosenWs = workspaces.find((w) => w.id === wantedWsId)
    || workspaces.find((w) => /^my workspace$/i.test(w.name))
    || workspaces[0]
    || { id: wantedWsId, name: settings.postman.workspaceName || '' };
  const targetMode = POSTMAN_MODES.has(opts.mode) && String(opts.mode).includes('apikey')
    ? opts.mode
    : (String(settings.postman.mode).includes('apikey') ? settings.postman.mode : 'remote-apikey');

  const saved: any = saveIntegrations({
    postman: {
      enabled: true,
      mode: targetMode,
      apiKey,
      workspaceId: chosenWs.id || '',
      workspaceName: chosenWs.name || '',
      accountUser: String(probe.user || ''),
      teamName: String(probe.team || ''),
    },
    databases: settings.databases,
  }, opts);

  if (!saved.ok) return saved;
  return {
    ok: true,
    connection: probe,
    integrations: saved.integrations,
    sync: saved.sync,
  };
}

function tcpReachable(port, host = '127.0.0.1', timeoutMs = 300) {
  return new Promise((resolve) => {
    const sock = net.connect(Number(port), host);
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; try { sock.destroy(); } catch {} resolve(v); } };
    sock.setTimeout(timeoutMs);
    sock.on('connect', () => done(true));
    sock.on('timeout', () => done(false));
    sock.on('error', () => done(false));
  });
}

function buildSshArgs(ssh) {
  const key = String(ssh.keyFile || '').replace(/\\/g, '/');
  const keyArg = /\s/.test(key) ? `"${key}"` : key;
  const base = [
    '-N',
    '-o', 'BatchMode=yes',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ConnectTimeout=7',
    '-o', 'ServerAliveInterval=30',
  ];
  if (key) base.push('-i', key);

  if (ssh.useProxyJump) {
    const proxyCmd = `ssh ${key ? `-i ${keyArg} ` : ''}-o BatchMode=yes -o StrictHostKeyChecking=accept-new -W %h:%p -p ${ssh.jumpPort} ${ssh.jumpUser}@${ssh.jumpHost}`;
    return [
      ...base,
      '-o', `ProxyCommand=${proxyCmd}`,
      '-L', `127.0.0.1:${ssh.localPort}:127.0.0.1:27017`,
      '-p', String(ssh.targetPort),
      `${ssh.targetUser}@${ssh.targetHost}`,
    ];
  }

  return [
    ...base,
    '-L', `127.0.0.1:${ssh.localPort}:${ssh.targetHost}:${ssh.targetPort}`,
    '-p', String(ssh.jumpPort),
    `${ssh.jumpUser}@${ssh.jumpHost}`,
  ];
}

async function ensurePersistentSshTunnel(ssh: any): Promise<{ opened: boolean; reused?: boolean; pid?: number }> {
  if (!ssh?.enabled) return { opened: false };
  if (await tcpReachable(ssh.localPort, '127.0.0.1', 250)) {
    return { opened: false, reused: true };
  }
  const keyFile = String(ssh.keyFile || '').replace(/\\/g, '/');
  if (keyFile && !fs.existsSync(keyFile)) {
    throw new Error(`Không thấy SSH key file: ${keyFile}`);
  }
  const sshBin = process.platform === 'win32'
    ? path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe')
    : 'ssh';
  const child = spawn(fs.existsSync(sshBin) ? sshBin : 'ssh', buildSshArgs(ssh), {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  let exitedCode: number | null = null;
  child.once('exit', (code) => { exitedCode = code; });
  child.unref();
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (exitedCode !== null) {
      throw new Error(`SSH tunnel đóng (${exitedCode}) — kiểm tra VPN / SSH key`);
    }
    if (await tcpReachable(ssh.localPort, '127.0.0.1', 300)) {
      return { opened: true, pid: child.pid };
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  try { child.kill(); } catch {}
  throw new Error(`Hết thời gian mở SSH tunnel :${ssh.localPort} (kiểm tra VPN công ty)`);
}

/**
 * Rewrites matching MongoDB Compass saved connections (`%APPDATA%/MongoDB Compass/Connections/*.json`)
 * to point straight at each site's shared `127.0.0.1:<localPort>` SSH tunnel and disables built-in Compass SSH,
 * preserving encrypted `connectionSecrets` and backing up originals outside `Connections/`.
 */
export function syncCompassConnections(opts: Record<string, any> = {}) {
  const paths = defaultPaths(opts);
  const settings = readSettingsRaw(paths);
  if (!paths.compassDir || !fs.existsSync(paths.compassDir)) {
    return { ok: false, updated: [], skipped: [], error: `Không thấy thư mục Compass: ${paths.compassDir}` };
  }

  const compassMap = readCompassConnections(paths.compassDir);
  const backupRoot = path.join(path.dirname(paths.compassDir), 'Connections-backup', new Date().toISOString().replace(/[:.]/g, '-'));
  let backupCreated = false;
  const updated: Array<{ id: string; favorite: string; hostPort: string; removedSsh: boolean }> = [];
  const skipped: Array<{ id: string; favorite: string; reason: string }> = [];

  for (const db of settings.databases) {
    if (!db.enabled || !db.ssh?.enabled) continue;
    const favKey = String(db.favorite || '').trim().toLowerCase();
    const match = favKey ? compassMap.get(favKey) : null;
    if (!match?.file || !fs.existsSync(match.file)) {
      skipped.push({ id: db.id, favorite: db.favorite || db.label || db.id, reason: 'Không tìm thấy file connection trong MongoDB Compass' });
      continue;
    }
    const raw = readJsonSafe(match.file, null);
    const co = raw?.connectionInfo?.connectionOptions;
    const curUri = co?.connectionString;
    if (!raw || !co || typeof curUri !== 'string') {
      skipped.push({ id: db.id, favorite: db.favorite, reason: 'File Compass không có connectionString' });
      continue;
    }
    let parsed: URL;
    try {
      parsed = new URL(curUri);
    } catch {
      skipped.push({ id: db.id, favorite: db.favorite, reason: 'connectionString trong Compass không hợp lệ' });
      continue;
    }

    const removedSsh = Boolean(co.sshTunnel);
    const targetHostPort = `127.0.0.1:${db.ssh.localPort}`;
    const alreadySynced = !removedSsh
      && parsed.hostname === '127.0.0.1'
      && (parsed.port || '27017') === String(db.ssh.localPort)
      && parsed.searchParams.get('directConnection') === 'true';

    parsed.hostname = '127.0.0.1';
    parsed.port = String(db.ssh.localPort);
    parsed.searchParams.set('directConnection', 'true');
    if (db.authSource && !parsed.searchParams.get('authSource')) {
      parsed.searchParams.set('authSource', db.authSource);
    }

    if (!alreadySynced) {
      if (!backupCreated) {
        fs.mkdirSync(backupRoot, { recursive: true });
        backupCreated = true;
      }
      fs.copyFileSync(match.file, path.join(backupRoot, path.basename(match.file)));
      co.connectionString = parsed.toString();
      delete co.sshTunnel;
      writeJsonAtomic(match.file, raw);
      updated.push({ id: db.id, favorite: match.favorite, hostPort: targetHostPort, removedSsh });
    } else {
      updated.push({ id: db.id, favorite: match.favorite, hostPort: targetHostPort, removedSsh: false });
    }
  }

  return {
    ok: true,
    compassDir: paths.compassDir,
    backupDir: backupCreated ? backupRoot : '',
    updated,
    skipped,
  };
}

/**
 * Opens persistent SSH tunnels for all enabled SSH DBs, syncs MongoDB Compass connections to `127.0.0.1:<localPort>`,
 * and verifies MongoDB driver connectivity for each site.
 */
export async function connectAllMongoForCompass(opts: Record<string, any> = {}) {
  const paths = defaultPaths(opts);
  const settings = readSettingsRaw(paths);
  const compassSync = syncCompassConnections(opts);
  const enabledDbs = settings.databases.filter((d) => d.enabled);
  const results = await Promise.all(enabledDbs.map((db) => testMongoConnection(db.id, opts)));
  return {
    ok: results.every((r: any) => r.ok),
    compassSync,
    results,
    integrations: loadIntegrations(opts),
  };
}

export async function testMongoConnection(siteId: any, opts: Record<string, any> = {}) {
  const paths = defaultPaths(opts);
  const settings = readSettingsRaw(paths);
  const secrets = readSecretsRaw(paths);
  const compassMap = readCompassConnections(paths.compassDir);
  const savedDb = settings.databases.find((d) => d.id === String(siteId || '').toLowerCase());
  const db = opts.db && typeof opts.db === 'object'
    ? normalizeDbEntry(opts.db, savedDb || { id: siteId })
    : savedDb;
  if (!db) return { ok: false, error: `Không tìm thấy cấu hình DB "${siteId}"` };

  const tempSecrets: Record<string, any> = { ...secrets };
  if (opts.password || opts.customUri) {
    tempSecrets[db.id] = {
      ...(tempSecrets[db.id] || {}),
      ...(opts.password ? { password: opts.password } : {}),
      ...(opts.customUri ? { uri: opts.customUri } : {}),
    };
  }

  const resolved = resolveDbConnection(db, tempSecrets, compassMap, paths.backendEnvFile);
  const driverPath = path.join(paths.mcpDir, 'node_modules', 'mongodb', 'lib', 'index.js');
  if (!fs.existsSync(driverPath)) {
    return { ok: false, error: `Thiếu mongodb driver tại ${driverPath}` };
  }

  const started = Date.now();
  let tunnel: { opened: boolean; reused?: boolean; pid?: number } = { opened: false };
  let client: any = null;
  let testedAuthSource = db.authSource || 'admin';
  let testedUser = resolved.username || db.username || '';
  try {
    tunnel = await ensurePersistentSshTunnel(db.ssh);
    const u = new URL(resolved.uri);
    testedUser = decodeURIComponent(u.username || testedUser || '');
    testedAuthSource = u.searchParams.get('authSource') || db.authSource || 'admin';
    if (db.ssh?.enabled) {
      u.hostname = '127.0.0.1';
      u.port = String(db.ssh.localPort);
    }
    u.searchParams.set('directConnection', 'true');
    u.searchParams.set('serverSelectionTimeoutMS', '8000');

    const { MongoClient } = await import(pathToFileURL(driverPath).href);
    client = new MongoClient(u.toString());
    await client.connect();
    let names: string[] = [];
    try {
      const res = await client.db('admin').admin().listDatabases();
      names = (res?.databases || []).map((d) => d.name);
    } catch (listErr) {
      if (Number(listErr?.code) === 13 || /not authorized|Unauthorized/i.test(String(listErr?.message || ''))) {
        const targetDb = db.database || 'admin';
        await client.db(targetDb).command({ listCollections: 1, nameOnly: true });
        names = [targetDb];
      } else {
        throw listErr;
      }
    }
    return {
      ok: true,
      site: db.id,
      databases: names,
      count: names.length,
      localEndpoint: db.ssh?.enabled ? `127.0.0.1:${db.ssh.localPort}` : `${db.host}:${db.port}`,
      tunnelMode: db.ssh?.enabled ? (tunnel.opened ? 'ssh-opened-persistent' : 'ssh-reused') : 'direct',
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    const rawMsg = String(err?.message || err);
    const targetInfo = db.ssh?.enabled ? `${db.ssh.targetHost}:${db.ssh.targetPort} -> 127.0.0.1:${db.ssh.localPort}` : `${db.host}:${db.port}`;
    const isAuthErr = /authentication failed/i.test(rawMsg);
    const hint = isAuthErr
      ? ` (Đã thử user="${testedUser || '(trống)'}", authSource="${testedAuthSource}" tới ${targetInfo}${!resolved.hasPassword ? ', chưa có mật khẩu' : ''}. Kiểm tra đúng mật khẩu MongoDB bằng nút Hiện, Username DB, hoặc Auth Source — lưu ý đây là mật khẩu DB, không phải mật khẩu quản trị #config.)`
      : '';
    return {
      ok: false,
      site: db.id,
      error: `${rawMsg}${hint}`,
      latencyMs: Date.now() - started,
    };
  } finally {
    try { await client?.close(); } catch {}
  }
}
