/**
 * Zero-dependency Firebase Cloud Firestore Sync Client (REST v1 + Service Account RSA-SHA256 JWT).
 *
 * Uses built-in `node:crypto` + `fetch()` (no `firebase-admin` package required).
 * Reads Service Account JSON from (priority order):
 *   1. `opts.serviceAccount` (direct object, e.g. in unit tests)
 *   2. `FIREBASE_SERVICE_ACCOUNT_JSON` env var
 *   3. `FIREBASE_SERVICE_ACCOUNT_PATH` or `GOOGLE_APPLICATION_CREDENTIALS` env var
 *   4. `<runDir>/config/firebase-sa.json` or `<rootDir>/config/firebase-sa.json` or `S:\work-space\pacx-qa-workspace\config\firebase-sa.json`
 *
 * Never stores secrets in Firestore (`sanitizeForDb` redacts passwords, tokens, PINs, OTPs, cookies, private keys).
 * Silent no-op when no Service Account is configured.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readJsonSafe, writeJsonAtomic } from './shared.js';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DATASTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';
const DEFAULT_WORKSPACE_SA = 'S:\\work-space\\pacx-qa-workspace\\config\\firebase-sa.json';
const DEFAULT_WORKSPACE_WEB = 'S:\\work-space\\pacx-qa-workspace\\config\\firebase-web.json';

const SECRET_KEY_RE = /(?:password|passwd|secret|token|pin|otp|totp|private_?key|cookie|authorization|credential|api_?key)/i;
const tokenCache = new Map(); // cacheKey -> { token, refreshToken?, expiresAt }
const debounceTimers = new Map(); // docKey -> Timer

function parseServiceAccountObject(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const projectId = String(raw.project_id || raw.projectId || '').trim();
  const clientEmail = String(raw.client_email || raw.clientEmail || '').trim();
  const privateKey = String(raw.private_key || raw.privateKey || '').replace(/\\n/g, '\n').trim();
  if (!projectId || !clientEmail || !privateKey.includes('BEGIN')) return null;
  return { mode: 'service-account', projectId, clientEmail, privateKey };
}

function parseWebConfigObject(raw: any, env: any = process.env, { allowIncomplete = false }: { allowIncomplete?: boolean } = {}): any {
  if (!raw || typeof raw !== 'object') return null;
  const projectId = String(raw.projectId || raw.project_id || '').trim();
  const apiKey = String(raw.apiKey || raw.api_key || '').trim();
  const botEmail = String(raw.botEmail || env.FIREBASE_BOT_EMAIL || '').trim();
  const botPassword = String(raw.botPassword || env.FIREBASE_BOT_PASSWORD || '');
  if (!projectId || !apiKey) return null;
  if (!botEmail || !botPassword) {
    return allowIncomplete ? { mode: 'firebase-auth-incomplete', projectId, apiKey, botEmail } : null;
  }
  return { mode: 'firebase-auth', projectId, apiKey, botEmail, botPassword };
}

function findWebConfig(opts: Record<string, any> = {}, allowIncomplete = false): any {
  const env = opts.env || process.env;
  if (env.PACX_BOT_HOME && !opts.allowInIsolatedTest && !opts.serviceAccount && !env.FIREBASE_WEB_CONFIG_JSON && !env.FIREBASE_WEB_CONFIG_PATH) {
    return null;
  }
  const direct = parseWebConfigObject(opts.webConfig || opts.serviceAccount, env, { allowIncomplete });
  if (direct) return direct;
  if (env.FIREBASE_WEB_CONFIG_JSON) {
    try {
      const parsed = parseWebConfigObject(JSON.parse(env.FIREBASE_WEB_CONFIG_JSON), env, { allowIncomplete });
      if (parsed) return parsed;
    } catch { /* invalid json */ }
  }
  const webCandidates: string[] = [];
  if (env.FIREBASE_WEB_CONFIG_PATH) webCandidates.push(env.FIREBASE_WEB_CONFIG_PATH);
  if (opts.runDir) webCandidates.push(path.join(opts.runDir, 'config', 'firebase-web.json'));
  if (opts.rootDir && opts.rootDir !== opts.runDir) webCandidates.push(path.join(opts.rootDir, 'config', 'firebase-web.json'));
  webCandidates.push(DEFAULT_WORKSPACE_WEB);
  for (const p of webCandidates) {
    if (!p || !fs.existsSync(p)) continue;
    const parsed = parseWebConfigObject(readJsonSafe(p, null), env, { allowIncomplete });
    if (parsed) return { ...parsed, sourcePath: p };
  }
  return null;
}

/** Resolves Firebase credentials (Service Account OR Web Config + Firebase Auth user); returns null cleanly otherwise. */
export function loadFirebaseServiceAccount({ serviceAccount = null, webConfig = null, runDir = '', rootDir = '', env = process.env, allowInIsolatedTest = false }: Record<string, any> = {}): any {
  const directSa = parseServiceAccountObject(serviceAccount);
  if (directSa) return directSa;

  const directWeb = parseWebConfigObject(webConfig || serviceAccount, env);
  if (directWeb) return directWeb;

  // Avoid touching real user Firebase during isolated PACX_BOT_HOME unit tests unless explicitly injected
  if (env.PACX_BOT_HOME && !allowInIsolatedTest && !env.FIREBASE_SERVICE_ACCOUNT_JSON && !env.FIREBASE_SERVICE_ACCOUNT_PATH && !env.FIREBASE_WEB_CONFIG_JSON && !env.FIREBASE_WEB_CONFIG_PATH) {
    return null;
  }

  if (env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    try {
      const parsed = parseServiceAccountObject(JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON));
      if (parsed) return parsed;
    } catch { /* invalid json */ }
  }

  const candidates: string[] = [];
  if (env.FIREBASE_SERVICE_ACCOUNT_PATH) candidates.push(env.FIREBASE_SERVICE_ACCOUNT_PATH);
  if (env.GOOGLE_APPLICATION_CREDENTIALS) candidates.push(env.GOOGLE_APPLICATION_CREDENTIALS);
  if (runDir) candidates.push(path.join(runDir, 'config', 'firebase-sa.json'));
  if (rootDir && rootDir !== runDir) candidates.push(path.join(rootDir, 'config', 'firebase-sa.json'));
  candidates.push(DEFAULT_WORKSPACE_SA);

  for (const p of candidates) {
    if (!p || !fs.existsSync(p)) continue;
    const parsed = parseServiceAccountObject(readJsonSafe(p, null));
    if (parsed) return { ...parsed, sourcePath: p };
  }

  return findWebConfig({ webConfig, runDir, rootDir, env, allowInIsolatedTest }, false);
}

export function isFirebaseDbConfigured(opts = {}) {
  return Boolean(loadFirebaseServiceAccount(opts));
}

/** Recursively strips sensitive keys & oversized text before syncing state documents to Firestore. */
export function sanitizeForDb(value: any, keyName = '', depth = 0): any {
  if (depth > 16) return '[max-depth]';
  if (keyName && SECRET_KEY_RE.test(keyName)) {
    return typeof value === 'string' && value ? '[redacted]' : Boolean(value);
  }
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean' || typeof value === 'number') {
    return Number.isFinite(value) || typeof value === 'boolean' ? value : null;
  }
  if (typeof value === 'string') {
    return value.length > 180000 ? `${value.slice(0, 180000)}... [truncated]` : value;
  }
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    return value.slice(0, 1000).map((item) => sanitizeForDb(item, '', depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined || typeof v === 'function') continue;
      out[k] = sanitizeForDb(v, k, depth + 1);
    }
    return out;
  }
  return String(value);
}

/** Converts a plain JS value into Firestore REST API typed Value object. */
export function toFirestoreValue(val: any): Record<string, any> {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { nullValue: null };
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((x) => toFirestoreValue(x)) } };
  }
  if (typeof val === 'object') {
    return { mapValue: { fields: toFirestoreFields(val) } };
  }
  return { stringValue: String(val) };
}

export function toFirestoreFields(obj: Record<string, any> = {}): Record<string, any> {
  const clean = sanitizeForDb(obj);
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(clean || {})) {
    fields[k] = toFirestoreValue(v);
  }
  return fields;
}

export function fromFirestoreValue(v: any): any {
  if (!v || typeof v !== 'object') return null;
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return Boolean(v.booleanValue);
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('stringValue' in v) return String(v.stringValue);
  if ('timestampValue' in v) return String(v.timestampValue);
  if ('arrayValue' in v) return (v.arrayValue?.values || []).map((x: any) => fromFirestoreValue(x));
  if ('mapValue' in v) return fromFirestoreFields(v.mapValue?.fields || {});
  return null;
}

export function fromFirestoreFields(fields: Record<string, any> = {}): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(fields || {})) {
    out[k] = fromFirestoreValue(v);
  }
  return out;
}

function b64url(input) {
  return Buffer.from(input).toString('base64url');
}

/** Obtains a Firebase Bearer token via Service Account RS256 JWT OR Firebase Auth Email/Password (cached & refreshed). */
export async function getFirebaseAccessToken(creds: any, { fetchImpl = globalThis.fetch, nowMs = Date.now(), tokenUrl = TOKEN_URL }: Record<string, any> = {}) {
  if (creds?.mode === 'firebase-auth' || (creds?.apiKey && creds?.botEmail && creds?.botPassword)) {
    const cacheKey = `web:${creds.projectId}:${creds.botEmail}`;
    const cached = tokenCache.get(cacheKey);
    if (cached && cached.expiresAt - 60000 > nowMs) return cached.token;

    if (cached?.refreshToken) {
      const refRes = await fetchImpl(`https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(creds.apiKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: cached.refreshToken }).toString(),
        signal: AbortSignal.timeout(10000),
      });
      if (refRes.ok) {
        const refJson: any = await refRes.json();
        if (refJson?.id_token) {
          const ttlMs = Math.max(60, Number(refJson.expires_in || 3600) - 120) * 1000;
          tokenCache.set(cacheKey, {
            token: refJson.id_token,
            refreshToken: refJson.refresh_token || cached.refreshToken,
            expiresAt: nowMs + ttlMs,
          });
          return refJson.id_token;
        }
      }
    }

    const signUrl = `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(creds.apiKey)}`;
    const authRes = await fetchImpl(signUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: creds.botEmail, password: creds.botPassword, returnSecureToken: true }),
      signal: AbortSignal.timeout(10000),
    });
    const authJson: any = await authRes.json().catch(() => ({}));
    if (!authRes.ok || !authJson?.idToken) {
      throw new Error(`Firebase Auth failed HTTP ${authRes.status}: ${authJson?.error?.message || 'unknown'}`);
    }
    const ttlMs = Math.max(60, Number(authJson.expiresIn || 3600) - 120) * 1000;
    tokenCache.set(cacheKey, { token: authJson.idToken, refreshToken: authJson.refreshToken, expiresAt: nowMs + ttlMs });
    return authJson.idToken;
  }

  if (!creds?.clientEmail || !creds?.privateKey) throw new Error('Invalid Firebase credentials');
  const cached = tokenCache.get(creds.clientEmail);
  if (cached && cached.expiresAt - 60000 > nowMs) return cached.token;

  const iat = Math.floor(nowMs / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({
    iss: creds.clientEmail,
    sub: creds.clientEmail,
    scope: DATASTORE_SCOPE,
    aud: tokenUrl,
    iat,
    exp: iat + 3600,
  }));
  const signingInput = `${header}.${payload}`;
  const sig = crypto.createSign('RSA-SHA256').update(signingInput).sign(creds.privateKey, 'base64url');
  const assertion = `${signingInput}.${sig}`;

  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  }).toString();

  const res = await fetchImpl(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Firebase OAuth2 failed HTTP ${res.status}: ${txt.slice(0, 200)}`);
  }
  const json: any = await res.json();
  if (!json?.access_token) throw new Error('Firebase OAuth2 response missing access_token');
  const ttlMs = Math.max(60, Number(json.expires_in || 3600) - 120) * 1000;
  tokenCache.set(creds.clientEmail, { token: json.access_token, expiresAt: nowMs + ttlMs });
  return json.access_token;
}

const safeId = (s) => String(s || 'default').replace(/[/\\?#%]+/g, '_').slice(0, 128) || 'default';

function docEndpoint(projectId, collection, docId = '') {
  const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${encodeURIComponent(collection)}`;
  return docId ? `${base}/${encodeURIComponent(safeId(docId))}` : base;
}

function recordDbStatus(runDir: any, patch: Record<string, any> = {}) {
  if (!runDir || (process.env.PACX_BOT_HOME && !patch._allowTestWrite)) return;
  try {
    const file = path.join(runDir, 'state', 'firebase-db-status.json');
    const prev = readJsonSafe(file, {});
    writeJsonAtomic(file, { ...prev, ...patch, updatedAt: new Date().toISOString() });
  } catch { /* non-fatal */ }
}

/** Reads summary status of Firebase DB sync for `/api/state` dashboard display. */
export function readFirebaseDbStatus(runDir = '', rootDir = '') {
  const sa = loadFirebaseServiceAccount({ runDir, rootDir });
  const incompleteWeb = !sa ? findWebConfig({ runDir, rootDir }, true) : null;
  const saved = runDir ? readJsonSafe(path.join(runDir, 'state', 'firebase-db-status.json'), {}) : {};
  return {
    configured: Boolean(sa),
    authMode: sa?.mode || (incompleteWeb ? 'firebase-auth-pending' : 'none'),
    projectId: sa?.projectId || incompleteWeb?.projectId || saved.projectId || '',
    botEmail: sa?.botEmail || incompleteWeb?.botEmail || '',
    lastSyncAt: saved.lastSyncAt || null,
    lastCollection: saved.lastCollection || '',
    lastError: saved.lastError || '',
    totalSyncedDocs: Number(saved.totalSyncedDocs || 0),
  };
}

function firestoreHeaders(creds: any, token: string, extra: Record<string, string> = {}) {
  const h: Record<string, string> = { Authorization: `Bearer ${token}`, ...extra };
  if (creds?.apiKey) h['X-Goog-Api-Key'] = creds.apiKey;
  return h;
}

/** Creates or overwrites a Firestore document (`PATCH`) without leaving partial fields. */
export async function upsertFirestoreDoc(collection: string, docId: string, data: Record<string, any>, opts: Record<string, any> = {}) {
  const sa = loadFirebaseServiceAccount(opts);
  if (!sa) return { ok: false, skipped: true, reason: 'not-configured' };
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const token = await getFirebaseAccessToken(sa, opts);
  const payload = {
    fields: toFirestoreFields({
      ...data,
      _syncedAt: new Date().toISOString(),
    }),
  };
  const body = JSON.stringify(payload);
  if (body.length > 900000) {
    throw new Error(`Firestore doc ${collection}/${docId} exceeds safe payload size (${body.length} bytes)`);
  }
  const url = opts.endpointBase
    ? `${opts.endpointBase.replace(/\/$/, '')}/${encodeURIComponent(collection)}/${encodeURIComponent(safeId(docId))}`
    : docEndpoint(sa.projectId, collection, docId);
  const res = await fetchImpl(url, {
    method: 'PATCH',
    headers: firestoreHeaders(sa, token, { 'Content-Type': 'application/json' }),
    body,
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error(`Firestore PATCH ${collection}/${docId} -> HTTP ${res.status}: ${errTxt.slice(0, 220)}`);
  }
  recordDbStatus(opts.runDir, {
    projectId: sa.projectId,
    lastSyncAt: new Date().toISOString(),
    lastCollection: `${collection}/${safeId(docId)}`,
    lastError: '',
  });
  return { ok: true, projectId: sa.projectId, path: `${collection}/${safeId(docId)}` };
}

/** Deletes a single Firestore document (`DELETE`), treating 404 as already absent. */
export async function deleteFirestoreDoc(collection: string, docId: string, opts: Record<string, any> = {}) {
  const sa = loadFirebaseServiceAccount(opts);
  if (!sa) return { ok: false, skipped: true, reason: 'not-configured' };
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const token = await getFirebaseAccessToken(sa, opts);
  const url = opts.endpointBase
    ? `${opts.endpointBase.replace(/\/$/, '')}/${encodeURIComponent(collection)}/${encodeURIComponent(safeId(docId))}`
    : docEndpoint(sa.projectId, collection, docId);
  const res = await fetchImpl(url, {
    method: 'DELETE',
    headers: firestoreHeaders(sa, token),
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 404) return { ok: true, notFound: true, projectId: sa.projectId, path: `${collection}/${safeId(docId)}` };
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error(`Firestore DELETE ${collection}/${docId} -> HTTP ${res.status}: ${errTxt.slice(0, 200)}`);
  }
  return { ok: true, projectId: sa.projectId, path: `${collection}/${safeId(docId)}` };
}

/** Cancels any pending debounced sync for the document and deletes it from Firestore asynchronously. */
export function queueFirestoreDelete(collection: string, docId: string, opts: Record<string, any> = {}) {
  const key = `${collection}/${safeId(docId)}`;
  const prev = debounceTimers.get(key);
  if (prev) {
    clearTimeout(prev);
    debounceTimers.delete(key);
  }
  const sa = loadFirebaseServiceAccount(opts);
  if (!sa) return false;
  deleteFirestoreDoc(collection, docId, { ...opts, serviceAccount: sa }).catch((err) => {
    recordDbStatus(opts.runDir, { projectId: sa.projectId, lastError: String(err?.message || err).slice(0, 220) });
  });
  return true;
}

/** Fetches a single Firestore document as plain JS object, or null when missing (404). */
export async function getFirestoreDoc(collection: string, docId: string, opts: Record<string, any> = {}) {
  const sa = loadFirebaseServiceAccount(opts);
  if (!sa) return null;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const token = await getFirebaseAccessToken(sa, opts);
  const url = opts.endpointBase
    ? `${opts.endpointBase.replace(/\/$/, '')}/${encodeURIComponent(collection)}/${encodeURIComponent(safeId(docId))}`
    : docEndpoint(sa.projectId, collection, docId);
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: firestoreHeaders(sa, token),
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error(`Firestore GET ${collection}/${docId} -> HTTP ${res.status}: ${errTxt.slice(0, 200)}`);
  }
  const json: any = await res.json();
  return fromFirestoreFields(json.fields || {});
}

/** Lists documents in a Firestore collection. */
export async function listFirestoreCollection(collection: string, opts: Record<string, any> = {}) {
  const sa = loadFirebaseServiceAccount(opts);
  if (!sa) return [];
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const token = await getFirebaseAccessToken(sa, opts);
  const pageSize = Number(opts.pageSize || 200);
  const url = opts.endpointBase
    ? `${opts.endpointBase.replace(/\/$/, '')}/${encodeURIComponent(collection)}?pageSize=${pageSize}`
    : `${docEndpoint(sa.projectId, collection)}?pageSize=${pageSize}`;
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: firestoreHeaders(sa, token),
    signal: AbortSignal.timeout(12000),
  });
  if (res.status === 404) return [];
  if (!res.ok) {
    const errTxt = await res.text().catch(() => '');
    throw new Error(`Firestore LIST ${collection} -> HTTP ${res.status}: ${errTxt.slice(0, 200)}`);
  }
  const json: any = await res.json();
  return (json.documents || []).map((d) => ({
    id: path.posix.basename(String(d.name || '')),
    data: fromFirestoreFields(d.fields || {}),
  }));
}

/**
 * Non-blocking debounced write-through sync. Local state writes stay instant (0ms);
 * Firestore receives updated document after 450ms settle without throwing on offline networks.
 */
export function queueFirestoreSync(collection: string, docId: string, data: any, opts: Record<string, any> = {}) {
  if (!loadFirebaseServiceAccount(opts)) return false;
  const key = `${collection}/${safeId(docId)}`;
  if (debounceTimers.has(key)) clearTimeout(debounceTimers.get(key));
  const timer = setTimeout(async () => {
    debounceTimers.delete(key);
    try {
      await upsertFirestoreDoc(collection, docId, data, opts);
    } catch (err) {
      recordDbStatus(opts.runDir, { lastError: String(err?.message || err).slice(0, 220) });
    }
  }, Number(opts.debounceMs ?? 450));
  timer.unref?.();
  return true;
}

/** Checks Firestore connectivity cleanly (`listFirestoreCollection('qa_tasks', { pageSize: 1 })`). */
export async function checkFirestoreHealth(opts = {}) {
  const sa = loadFirebaseServiceAccount(opts);
  if (!sa) {
    const partial = findWebConfig(opts, true);
    return {
      configured: false,
      connected: false,
      projectId: partial?.projectId || '',
      message: partial
        ? `Da nhan Web Config project "${partial.projectId}", chi thieu botEmail & botPassword trong config/firebase-web.json (hoac env FIREBASE_BOT_EMAIL / FIREBASE_BOT_PASSWORD).`
        : 'Chua gan Firebase credentials (config/firebase-sa.json hoac config/firebase-web.json).',
    };
  }
  try {
    await listFirestoreCollection('qa_tasks', { ...opts, pageSize: 1 });
    return {
      configured: true,
      connected: true,
      authMode: sa.mode || 'service-account',
      projectId: sa.projectId,
      clientEmail: sa.clientEmail || sa.botEmail,
      message: `Ket noi Firestore OK (project: ${sa.projectId}, mode: ${sa.mode || 'service-account'}).`,
    };
  } catch (err) {
    return {
      configured: true,
      connected: false,
      authMode: sa.mode || 'service-account',
      projectId: sa.projectId,
      clientEmail: sa.clientEmail || sa.botEmail,
      message: `Loi ket noi Firestore (${sa.projectId}): ${err?.message || err}`,
    };
  }
}

function resolveIntegrationsFile(opts: Record<string, any> = {}) {
  if (opts.integrationsFile) return opts.integrationsFile;
  const home = opts.homeDir || process.env.USERPROFILE || process.env.HOME || 'C:\\Users\\ACER';
  return path.join(home, '.gemini', 'config', 'mcp', 'integrations.json');
}

const QA_CONFIG_FILES = [
  ['projects', 'projects.json'],
  ['bot', 'bot.json'],
  ['ai', 'ai.json'],
  ['ai-local', 'ai.local.json'],
  ['session-settings', 'session-settings.json'],
  ['mcp-empty', 'mcp-empty.json'],
];

/** Pushes all current non-secret JSON state across pacx-qa-workspace, trello-claude-bot & pacx-auth-bot to Firestore. */
export async function syncAllToFirestore({
  qaRoot = '',
  runDir = '',
  authRoot = 'S:\\work-space\\pacx-auth-bot',
  trelloRoot = 'S:\\work-space\\trello-claude-bot',
  pacxRoot = 'S:\\JOB\\PACX\\PACX',
  ...opts
}: Record<string, any> = {}) {
  const sa = loadFirebaseServiceAccount({ ...opts, runDir, rootDir: qaRoot });
  if (!sa) throw new Error('Chưa cấu hình config/firebase-sa.json (hoặc FIREBASE_SERVICE_ACCOUNT_PATH)');

  let synced = 0;
  const errors: string[] = [];
  const push = async (col, id, data) => {
    if (!data || typeof data !== 'object') return;
    try {
      await upsertFirestoreDoc(col, id, data, { ...opts, serviceAccount: sa, runDir });
      synced++;
    } catch (err) {
      errors.push(`${col}/${id}: ${err?.message || err}`);
    }
  };

  // 1. Task states (`state/<ID>.json`)
  const stateDir = runDir ? path.join(runDir, 'state') : '';
  if (stateDir && fs.existsSync(stateDir)) {
    for (const f of fs.readdirSync(stateDir)) {
      if (!f.endsWith('.json') || f.startsWith('_') || /^(backup|automation-schedule|schedules|auth-scheduler|firebase-db-status|mongo-tunnel|smoke-baseline)/.test(f)) continue;
      const id = f.slice(0, -5);
      const doc = readJsonSafe(path.join(stateDir, f), null);
      if (doc && (doc.stage || doc.jobs)) await push('qa_tasks', id, doc);
    }
    const dec = runDir ? readJsonSafe(path.join(runDir, 'decisions.json'), null) : null;
    if (dec) await push('qa_decisions', 'decisions', dec);

    const autoDir = path.join(stateDir, 'automation');
    if (fs.existsSync(autoDir)) {
      for (const name of ['unit-latest.json', 'api-latest.json', 'perf-latest.json', 'security-latest.json', 'minor-issue.json']) {
        const d = readJsonSafe(path.join(autoDir, name), null);
        if (d) await push('qa_automation', name.replace(/\.json$/, ''), d);
      }
    }
    const sched = readJsonSafe(path.join(stateDir, 'automation-schedule.json'), null);
    if (sched) await push('qa_automation', 'schedule', sched);

    for (const [docId, fileName] of [
      ['smoke-baseline', 'smoke-baseline.json'],
      ['mongo-tunnel', 'mongo-tunnel.json'],
      ['schedules', 'schedules.json'],
      ['auth-scheduler', 'auth-scheduler.json'],
      ['automation-schedule', 'automation-schedule.json'],
    ]) {
      const d = readJsonSafe(path.join(stateDir, fileName), null);
      if (d) await push('qa_config', docId, d);
    }
  }

  // 2. Workspace & integration configs (all non-secret project, bot, AI, permissions & MCP/SSH topology configs)
  const cfgRoot = qaRoot || runDir;
  if (cfgRoot) {
    for (const [docId, fileName] of QA_CONFIG_FILES) {
      const d = readJsonSafe(path.join(cfgRoot, 'config', fileName), null);
      if (d) await push('qa_config', docId, d);
    }
  }
  const intgPath = resolveIntegrationsFile(opts);
  const intgDoc = intgPath ? readJsonSafe(intgPath, null) : null;
  if (intgDoc && typeof intgDoc === 'object') {
    await push('qa_config', 'integrations', intgDoc);
  }

  // 3. Minor issue daily reports
  const miReportDir = pacxRoot ? path.join(pacxRoot, 'outputs', 'reports', 'minor-issue') : '';
  if (miReportDir && fs.existsSync(miReportDir)) {
    for (const f of fs.readdirSync(miReportDir).filter((x) => /^minor-issue-\d{4}-\d{2}-\d{2}\.json$/.test(x)).slice(-10)) {
      const d = readJsonSafe(path.join(miReportDir, f), null);
      if (d) await push('qa_minor_history', f.replace(/^minor-issue-|\.json$/g, ''), d);
    }
  }

  // 4. trello-claude-bot non-secret JSON state
  if (trelloRoot && fs.existsSync(path.join(trelloRoot, 'data'))) {
    for (const name of ['card-state.json', 'card-briefs.json', 'commit-smoke.json']) {
      const d = readJsonSafe(path.join(trelloRoot, 'data', name), null);
      if (d) await push('trello_state', name.replace(/\.json$/, ''), d);
    }
  }

  // 5. pacx-auth-bot QA reports only (2FA vault, credentials, test accounts & site configs live on the 2FA project)
  if (authRoot && fs.existsSync(path.join(authRoot, 'reports'))) {
    for (const name of ['latest-matrix.json', 'latest-smoke.json', 'latest-impact.json', 'accounts-check.json', 'gateway-intel.json']) {
      const d = readJsonSafe(path.join(authRoot, 'reports', name), null);
      if (d) await push('auth_reports', name.replace(/\.json$/, ''), d);
    }
  }

  recordDbStatus(runDir, {
    projectId: sa.projectId,
    lastSyncAt: new Date().toISOString(),
    totalSyncedDocs: synced,
    lastError: errors[0] || '',
  });
  return { projectId: sa.projectId, synced, errors };
}

/** Pulls non-secret documents from Firestore back to local disk (recovery / new machine setup). */
export async function pullAllFromFirestore({
  qaRoot = '',
  runDir = '',
  authRoot = 'S:\\work-space\\pacx-auth-bot',
  trelloRoot = 'S:\\work-space\\trello-claude-bot',
  ...opts
} = {}) {
  const sa = loadFirebaseServiceAccount({ ...opts, runDir, rootDir: qaRoot });
  if (!sa) throw new Error('Chưa cấu hình config/firebase-sa.json (hoặc FIREBASE_SERVICE_ACCOUNT_PATH)');

  let restored = 0;
  const cleanMeta = (d) => {
    const copy = { ...d };
    delete copy._syncedAt;
    return copy;
  };

  if (runDir) {
    for (const { id, data } of await listFirestoreCollection('qa_tasks', { ...opts, serviceAccount: sa })) {
      writeJsonAtomic(path.join(runDir, 'state', `${id}.json`), cleanMeta(data));
      restored++;
    }
    const dec = await getFirestoreDoc('qa_decisions', 'decisions', { ...opts, serviceAccount: sa });
    if (dec) { writeJsonAtomic(path.join(runDir, 'decisions.json'), cleanMeta(dec)); restored++; }

    for (const { id, data } of await listFirestoreCollection('qa_automation', { ...opts, serviceAccount: sa })) {
      if (id === 'schedule') writeJsonAtomic(path.join(runDir, 'state', 'automation-schedule.json'), cleanMeta(data));
      else writeJsonAtomic(path.join(runDir, 'state', 'automation', `${id}.json`), cleanMeta(data));
      restored++;
    }
  }

  const cfgRoot = qaRoot || runDir;
  const intgPath = resolveIntegrationsFile(opts);
  const cfgFileById = Object.fromEntries(QA_CONFIG_FILES);
  for (const { id, data } of await listFirestoreCollection('qa_config', { ...opts, serviceAccount: sa })) {
    const payload = cleanMeta(data);
    if (id === 'integrations' && intgPath) {
      writeJsonAtomic(intgPath, payload);
      restored++;
    } else if (id === 'automation-schedule' && runDir) {
      writeJsonAtomic(path.join(runDir, 'state', 'automation-schedule.json'), payload);
      restored++;
    } else if (id === 'schedules' && runDir) {
      writeJsonAtomic(path.join(runDir, 'state', 'schedules.json'), payload);
      restored++;
    } else if (id === 'auth-scheduler') {
      if (runDir) writeJsonAtomic(path.join(runDir, 'state', 'auth-scheduler.json'), payload);
      if (authRoot) writeJsonAtomic(path.join(authRoot, 'reports', 'qa-scheduler-config.json'), payload);
      restored++;
    } else if ((id === 'smoke-baseline' || id === 'mongo-tunnel') && runDir) {
      writeJsonAtomic(path.join(runDir, 'state', `${id}.json`), payload);
      restored++;
    } else if (cfgRoot && cfgFileById[id]) {
      writeJsonAtomic(path.join(cfgRoot, 'config', cfgFileById[id]), payload);
      restored++;
    }
  }

  if (trelloRoot) {
    for (const { id, data } of await listFirestoreCollection('trello_state', { ...opts, serviceAccount: sa })) {
      writeJsonAtomic(path.join(trelloRoot, 'data', `${id}.json`), cleanMeta(data));
      restored++;
    }
  }

  if (authRoot) {
    for (const { id, data } of await listFirestoreCollection('auth_reports', { ...opts, serviceAccount: sa })) {
      writeJsonAtomic(path.join(authRoot, 'reports', `${id}.json`), cleanMeta(data));
      restored++;
    }
  }

  return { projectId: sa.projectId, restored };
}

function collectKeepFirestoreIds({
  runDir = '',
  authRoot = 'S:\\work-space\\pacx-auth-bot',
  pacxRoot = 'S:\\JOB\\PACX\\PACX',
}: Record<string, any> = {}): Record<string, Set<string>> {
  const keep: Record<string, Set<string>> = {};
  if (authRoot) {
    const matDir = path.join(authRoot, 'reports', 'matrix');
    const keepMatrix = new Set<string>();
    if (fs.existsSync(matDir)) {
      for (const f of fs.readdirSync(matDir)) {
        if (/^matrix-\d+\.json$/i.test(f)) keepMatrix.add(f.replace(/\.json$/i, ''));
      }
    }
    keep.auth_matrix_history = keepMatrix;
  }
  if (pacxRoot) {
    const miDir = path.join(pacxRoot, 'outputs', 'reports', 'minor-issue');
    const keepMinor = new Set<string>();
    if (fs.existsSync(miDir)) {
      for (const f of fs.readdirSync(miDir)) {
        if (/^minor-issue-\d{4}-\d{2}-\d{2}\.json$/i.test(f)) keepMinor.add(`minor-${f.replace(/^minor-issue-|\.json$/gi, '')}`);
      }
    }
    keep.qa_minor_history = keepMinor;
  }
  if (runDir) {
    const stateDir = path.join(runDir, 'state');
    const dismissed = new Set((readJsonSafe(path.join(stateDir, '_dismissed.json'), {})?.ids || []).map(String));
    const keepTasks = new Set<string>();
    if (fs.existsSync(stateDir)) {
      for (const f of fs.readdirSync(stateDir)) {
        if (!f.endsWith('.json') || f.startsWith('_') || /^(backup|automation-schedule|firebase-db-status|mongo-tunnel)/.test(f)) continue;
        const id = f.slice(0, -5);
        if (!dismissed.has(id)) keepTasks.add(id);
      }
    }
    keep.qa_tasks = keepTasks;
  }
  return keep;
}

/**
 * Lists stale Firestore document IDs across `auth_matrix_history`, `qa_minor_history`, and `qa_tasks`
 * without deleting them, so manual cleanup previews show exact remote records to be removed.
 */
export async function previewStaleFirestoreData({
  qaRoot = '',
  runDir = '',
  authRoot = 'S:\\work-space\\pacx-auth-bot',
  pacxRoot = 'S:\\JOB\\PACX\\PACX',
  ...opts
}: Record<string, any> = {}) {
  const sa = loadFirebaseServiceAccount({ ...opts, runDir, rootDir: qaRoot });
  if (!sa) return { skipped: true, total: 0, byCollection: {} };
  const keepMap = collectKeepFirestoreIds({ runDir, authRoot, pacxRoot });
  const byCollection: Record<string, string[]> = {};
  let total = 0;
  for (const [col, keepIds] of Object.entries(keepMap)) {
    const docs = await listFirestoreCollection(col, { ...opts, serviceAccount: sa, pageSize: 500 });
    const stale = docs.map((d) => d.id).filter((id) => !keepIds.has(id));
    byCollection[col] = stale;
    total += stale.length;
  }
  return { ok: true, skipped: false, projectId: sa.projectId, total, byCollection };
}

/**
 * Deletes stale Firestore records in `qa-workspace-69911` whose local source artifacts were
 * cleaned up or dismissed (`auth_matrix_history`, `qa_minor_history`, `qa_tasks`), keeping DB & disk consistent.
 */
export async function pruneStaleFirestoreData({
  qaRoot = '',
  runDir = '',
  authRoot = 'S:\\work-space\\pacx-auth-bot',
  pacxRoot = 'S:\\JOB\\PACX\\PACX',
  ...opts
} = {}) {
  const sa = loadFirebaseServiceAccount({ ...opts, runDir, rootDir: qaRoot });
  if (!sa) return { skipped: true, deleted: 0 };

  const keepMap = collectKeepFirestoreIds({ runDir, authRoot, pacxRoot });
  let deleted = 0;
  for (const [col, keepIds] of Object.entries(keepMap)) {
    const docs = await listFirestoreCollection(col, { ...opts, serviceAccount: sa, pageSize: 500 });
    for (const d of docs) {
      if (keepIds.has(d.id)) continue;
      const r = await deleteFirestoreDoc(col, d.id, { ...opts, serviceAccount: sa });
      if (r.ok && !r.notFound) deleted++;
    }
  }

  return { ok: true, projectId: sa.projectId, deleted };
}
