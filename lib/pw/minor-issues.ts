/* global document, window */
/**
 * Zero-token Deep Project Bug & Minor Issues Scanner -> Google Sheet (`minor issue DD/MM`).
 *
 * Covers 5 audit layers across ALL 4 sites (SG, MY, TH, PH):
 * 1. Static Source Audit:
 *    - i18n locale completeness (missing files, invalid JSON, missing keys, empty strings, mismatched placeholders)
 *    - Frontend source hygiene (leaked hardcoded staging/localhost URLs, `lorem ipsum`, empty `<img src="">`)
 *    - Backend NestJS controllers (duplicate HTTP method + route path collisions)
 *    - Auto-discovery of all active Storefront Next.js pages & Admin Portal router/sidebar routes
 * 2. Deep Live Staging Playwright Crawl (Read-only):
 *    - Storefront public routes (22+ static routes + dynamically discovered catalogs/plans/articles)
 *    - Storefront authenticated customer dashboard (`/dashboard/*` + 1st order/invoice/domain subpages/tickets + corporate when enabled)
 *    - Admin Portal authenticated routes (~55+ list/create/settings routes) + auto-opening 1st detail row & clicking ALL secondary tabs
 *    - Mobile viewport (`390x844`) responsive overflow sweep on key customer & portal screens
 *    - Deep inspector per route/tab: HTTP 5xx/404, failed same-origin XHR/assets (`>=400`), JS `pageerror`, `console.error`/hydration,
 *      error UI banners, corrupted data (`Invalid Date`, `[object Object]`, `$NaN`), raw i18n keys, broken images, `undefined` hrefs,
 *      stuck loading spinners, horizontal overflow
 * 3. Security Headers, CORS, TLS & Cookie Flag Audit across every site (`Storefront`, `Portal`, `API`).
 * 4. Full Core E2E Regression & API Checks (`pacx-auth-bot` + `unit-latest.json`) ingested & optionally executed live.
 * 5. Deterministic deduplication, Markdown/JSON reports, Evidence screenshots, and Sheet merge on tab `minor issue DD/MM`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { parseStagingMatrix } from './doc-scanner.js';
import { formatDdMonth, runPlaywrightCustomSheetTab } from './sheet.js';
import { runSecurityStaticAndHeadersSuite, STAGING_SITE_URLS } from '../automation-suites.js';
import { queueFirestoreSync } from '../firebase-db.js';

const require = createRequire(import.meta.url);

declare const document: any;
declare const window: any;

export const ALL_SITES = ['SG', 'MY', 'TH', 'PH'];
const SAIGON_OFFSET_MS = 7 * 3600e3;
const RAW_I18N_KEY_RE = /\b(?:common|dashboard-[a-z-]+|campaigns|products|orders|invoices|customers|pages):[a-z][A-Za-z0-9_.-]{2,}\b/g;
const ERROR_BANNER_RE = /\b(?:something went wrong|could not load this page|unexpected application error|application error|404:\s*the page you are looking for isn't here)\b/i;
const CORRUPTED_DATA_RE = /(?:\bInvalid Date\b|\[object Object\]|(?:S\$|SGD|RM|MYR|฿|THB|₱|PHP|US\$|\$)\s*NaN\b)/;

const FALLBACK_STOREFRONT_PUBLIC_PATHS = [
  '/',
  '/cart',
  '/checkout',
  '/domain/register-domain',
  '/domain/domain-privacy',
  '/domain/domain-transfer',
  '/domain/whois-domain',
  '/email/microsoft-365',
  '/email/smarter-mail',
  '/plans/mobile',
  '/plans/sims',
  '/ssl-certificates',
  '/partners',
  '/about-us',
  '/about-us/resource-library',
  '/promotion',
  '/article-detail',
  '/contact-us',
  '/privacy-policy',
  '/terms-of-service',
  '/auth/sign-in',
  '/auth/sign-up',
  '/auth/reset-password',
];

const STOREFRONT_CUSTOMER_PATHS = [
  '/dashboard',
  '/dashboard/orders',
  '/dashboard/invoices',
  '/dashboard/renewals',
  '/dashboard/tickets',
  '/dashboard/tickets/open',
  '/dashboard/customer-domains',
  '/dashboard/customer-mobiles',
  '/dashboard/customer-smarter-mails',
  '/dashboard/customer-ssls',
  '/dashboard/xinvoice',
  '/dashboard/settings/account',
  '/dashboard/settings/business-verification',
  '/dashboard/settings/payment-method',
  '/dashboard/settings/security',
];

const STOREFRONT_CORPORATE_PATHS = [
  '/dashboard/corporation/sub-users',
  '/dashboard/corporation/roles',
  '/dashboard/corporation/credit',
  '/dashboard/corporation/account-manager',
];

const FALLBACK_PORTAL_PATHS = [
  '/dashboard',
  '/dashboard/real-time-metrics',
  '/dashboard/orders',
  '/dashboard/orders/create',
  '/dashboard/invoices',
  '/dashboard/access-control/customers',
  '/dashboard/customers',
  '/dashboard/customers/create',
  '/dashboard/product-groups',
  '/dashboard/product-groups/create',
  '/dashboard/products/select-product-type/list',
  '/dashboard/products/select-product-type/create',
  '/dashboard/products',
  '/dashboard/products-services/domains',
  '/dashboard/engines',
  '/dashboard/engines/create',
  '/dashboard/brands',
  '/dashboard/brands/create',
  '/dashboard/business-verifications',
  '/dashboard/credit-requests',
  '/dashboard/xinvoice',
  '/dashboard/general-settings',
  '/dashboard/import-logs',
  '/dashboard/access-logs',
  '/dashboard/access-control/user-types',
  '/dashboard/access-control/users',
  '/dashboard/administrator/admin-roles',
  '/dashboard/administrator/staffs',
  '/dashboard/administrator/am-assignments',
  '/dashboard/countries',
  '/dashboard/forms',
  '/dashboard/taxes',
  '/dashboard/taxes/create',
  '/dashboard/payments',
  '/dashboard/payments/create',
  '/dashboard/promotions',
  '/dashboard/promotions/create',
  '/dashboard/campaigns',
  '/dashboard/campaigns/create',
  '/dashboard/file-storages',
  '/dashboard/nav-tabs',
  '/dashboard/nav-tabs/create',
  '/dashboard/catalogs',
  '/dashboard/catalogs/create',
  '/dashboard/banners',
  '/dashboard/banners/create',
  '/dashboard/articles',
  '/dashboard/articles/create',
  '/dashboard/legal-pages',
  '/dashboard/legal-pages/create',
  '/dashboard/promotion-pages',
  '/dashboard/promotion-pages/create',
  '/dashboard/faqs',
  '/dashboard/terms-and-conditions',
  '/dashboard/discounted-tlds',
  '/dashboard/content-settings',
  '/dashboard/homepage',
  '/dashboard/resource-library/categories',
  '/dashboard/resource-library/categories/create',
  '/dashboard/resource-library/videos',
  '/dashboard/resource-library/videos/create',
  '/dashboard/apis',
  '/dashboard/apis/create',
  '/dashboard/webhooks',
  '/dashboard/tickets',
  '/dashboard/settings/account',
  '/dashboard/settings/security',
];

const PORTAL_INTERACTIVE_MODULES = [
  { listPath: '/dashboard/orders', detailPrefix: '/dashboard/orders' },
  { listPath: '/dashboard/invoices', detailPrefix: '/dashboard/invoices' },
  { listPath: '/dashboard/access-control/customers', detailPrefix: '/dashboard/access-control/customers' },
  { listPath: '/dashboard/products', detailPrefix: '/dashboard/products' },
  { listPath: '/dashboard/promotions', detailPrefix: '/dashboard/promotions' },
  { listPath: '/dashboard/campaigns', detailPrefix: '/dashboard/campaigns' },
  { listPath: '/dashboard/tickets', detailPrefix: '/dashboard/tickets' },
  { listPath: '/dashboard/general-settings', detailPrefix: null },
];

const MOBILE_AUDIT_TARGETS = [
  { area: 'Storefront', path: '/' },
  { area: 'Storefront', path: '/domain/register-domain' },
  { area: 'Storefront', path: '/cart' },
  { area: 'Admin Portal', path: '/dashboard' },
  { area: 'Admin Portal', path: '/dashboard/orders' },
];

const NON_DESTRUCTIVE_CORE_FLOWS = 'login-all,cart,catalog,domain-search,portal-nav,org-switch,data-import,api-core';

const writeJsonAtomic = (file: string, data: any) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, file);
};

const readJsonSafe = (file: string, d: any = null) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return d; }
};

function walkFiles(dir: string, { extRe = /\.(ts|tsx|js|jsx)$/i, ignoreRe = /(?:node_modules|\.next|dist|build|__tests__|\.test\.|\.spec\.|\.stories\.)/i, maxFiles = 2500 } = {}) {
  const out: string[] = [];
  if (!dir || !fs.existsSync(dir)) return out;
  const stack = [dir];
  while (stack.length && out.length < maxFiles) {
    const cur = stack.pop()!;
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (ignoreRe.test(ent.name) || ignoreRe.test(full)) continue;
      if (ent.isDirectory()) stack.push(full);
      else if (extRe.test(ent.name)) out.push(full);
    }
  }
  return out;
}

/** Formats tab name `minor issue DD/MM` in Asia/Saigon (UTC+7). */
export function formatMinorIssueTabName(date = new Date()) {
  const d = new Date(date.getTime() + SAIGON_OFFSET_MS);
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `minor issue ${dd}/${mm}`;
}

function saigonYmd(date = new Date()) {
  const d = new Date(date.getTime() + SAIGON_OFFSET_MS);
  return d.toISOString().slice(0, 10);
}

/** Recursively flattens a nested locale JSON object into dotted key/value entries. */
export function flattenLocaleEntries(obj: any, prefix = '', out: Array<{ key: string; value: string }> = []) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flattenLocaleEntries(v, key, out);
    else out.push({ key, value: v == null ? '' : String(v) });
  }
  return out;
}

/** Recursively flattens a nested locale JSON object into dotted key strings. */
export function flattenLocaleKeys(obj: any, prefix = '', out: string[] = []) {
  return flattenLocaleEntries(obj, prefix, []).map((e) => e.key);
}

/** Extracts sorted unique i18n interpolation variable names (`{{foo}}` / `{foo}`). */
export function extractPlaceholders(str = '') {
  const vars = new Set<string>();
  const s = String(str || '');
  for (const m of s.matchAll(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g)) vars.add(`{{${m[1]}}}`);
  const stripped = s.replace(/\{\{[^}]+\}\}/g, '');
  for (const m of stripped.matchAll(/\{\s*([A-Za-z0-9_.-]+)\s*\}/g)) vars.add(`{${m[1]}}`);
  return [...vars].sort();
}

/**
 * Discovers concrete public Storefront routes from Next.js App Router (`storefront/src/app/.../page.tsx`)
 * and merges with `FALLBACK_STOREFRONT_PUBLIC_PATHS`.
 */
export function discoverStorefrontRoutesFromSource(repoRoot?: string) {
  const routes = new Set(FALLBACK_STOREFRONT_PUBLIC_PATHS);
  const appDir = repoRoot ? path.join(repoRoot, 'storefront', 'src', 'app') : '';
  if (!appDir || !fs.existsSync(appDir)) return [...routes];

  const pageFiles = walkFiles(appDir, { extRe: /^page\.(tsx|jsx|ts|js)$/i, ignoreRe: /node_modules/i });
  for (const full of pageFiles) {
    const relDir = path.relative(appDir, path.dirname(full)).replace(/\\/g, '/');
    const segs = relDir
      .split('/')
      .filter((s) => s && s !== '.' && !(s.startsWith('(') && s.endsWith(')')));
    if (segs.some((s) => s.includes('['))) continue; // skip dynamic [id] templates; probed live instead
    const route = `/${segs.join('/')}`;
    if (/^\/(errors|auth\/oauth|dashboard|pdf)/.test(route)) continue;
    routes.add(route || '/');
  }
  return [...routes];
}

/**
 * Discovers active Admin Portal routes from sidebar config (`portal/src/.../layout/config.ts`) and `portal/src/paths.ts`,
 * ignoring commented template blocks and merging with `FALLBACK_PORTAL_PATHS`.
 */
export function discoverPortalRoutesFromSource(repoRoot?: string) {
  const routes = new Set(FALLBACK_PORTAL_PATHS);
  if (!repoRoot) return [...routes];
  const pathsFile = path.join(repoRoot, 'portal', 'src', 'paths.ts');
  const layoutCfg = path.join(repoRoot, 'portal', 'src', 'presentation', 'components', 'dashboard', 'layout', 'config.ts');
  if (!fs.existsSync(pathsFile) || !fs.existsSync(layoutCfg)) return [...routes];

  const pathsText = fs.readFileSync(pathsFile, 'utf8');
  const layoutText = fs.readFileSync(layoutCfg, 'utf8')
    .split(/\r?\n/)
    .filter((ln) => !/^\s*\/\//.test(ln))
    .join('\n');

  const pathMap: Record<string, string> = {};
  for (const m of pathsText.matchAll(/(\w+)\s*:\s*'(\/dashboard[^']+)'/g)) {
    pathMap[m[1]] = m[2];
  }
  // Extract direct static `href: paths.dashboard....` references inside active sidebar config
  for (const m of layoutText.matchAll(/href\s*:\s*'(\/dashboard[^']*)'/g)) {
    routes.add(m[1]);
  }
  const direct = pathsText.match(/'\/dashboard\/(?:orders|invoices|customers|products|promotions|campaigns|tickets|general-settings|import-logs|access-logs|webhooks|apis|forms|countries|taxes|payments|brands|engines|business-verifications|credit-requests|xinvoice|file-storages|discounted-tlds|content-settings|homepage|faqs|terms-and-conditions)(?:\/create)?'/g) || [];
  for (const lit of direct) routes.add(lit.slice(1, -1));
  return [...routes].filter((r) => !/:\w+/.test(r));
}

/** Audits Backend NestJS controllers for duplicate HTTP verb + path handlers within a controller. */
export function scanBackendDuplicateRoutes(backendSrcDir?: string) {
  const issues: any[] = [];
  if (!backendSrcDir || !fs.existsSync(backendSrcDir)) return issues;
  const controllers = walkFiles(backendSrcDir, { extRe: /\.controller\.ts$/i, maxFiles: 500 });

  for (const file of controllers) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const ctrlMatch = /@Controller\(([^)]*)\)/.exec(text);
    const basePrefix = ctrlMatch ? ctrlMatch[1].replace(/['"`\s]/g, '').replace(/^\/+|\/+$/g, '') : '';
    const seen = new Map();
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i].trim();
      if (ln.startsWith('//') || ln.startsWith('*')) continue;
      const m = /^@(Get|Post|Put|Patch|Delete|All)\(([^)]*)\)/.exec(ln);
      if (!m) continue;
      const verb = m[1].toUpperCase();
      const sub = m[2].replace(/['"`\s]/g, '').replace(/^\/+|\/+$/g, '');
      const fullPath = `/${[basePrefix, sub].filter(Boolean).join('/')}`.replace(/\/+/g, '/');
      const key = `${verb} ${fullPath}`;
      if (seen.has(key)) {
        const rel = path.relative(backendSrcDir, file).replace(/\\/g, '/');
        issues.push({
          dedupeKey: `backend|dup-route|${rel}|${key}`,
          process: 'Backend Function',
          site: 'ALL',
          severity: 'Medium',
          title: `[Backend] Duplicate NestJS route ${key} in ${path.basename(file)}`,
          scenario: `Inspect decorators in backend/src/${rel}.`,
          expected: 'Each (HTTP method, path) inside a controller is registered once.',
          actual: `${key} declared multiple times (lines ${seen.get(key)} and ${i + 1}) in backend/src/${rel}.`,
          browser: 'Static Source Audit',
          proof: '',
          note: 'Dead or shadowed NestJS route handler',
        });
      } else {
        seen.set(key, i + 1);
      }
    }
  }
  return issues;
}

/**
 * Deduplicates detected minor issues by normalized `(process, site, key || title)`.
 * Keeps highest severity if two detections collapse to the same key.
 */
export function dedupeMinorIssues(issues: any[] = []) {
  const sevRank: Record<string, number> = { Critical: 4, High: 3, Medium: 2, Low: 1 };
  const byKey = new Map<string, any>();
  for (const raw of issues) {
    if (!raw || !raw.title) continue;
    const key = String(raw.dedupeKey || `${raw.process || ''}|${raw.site || ''}|${raw.title}`).trim().toLowerCase();
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, { ...raw });
    } else if ((sevRank[raw.severity] || 0) > (sevRank[prev.severity] || 0)) {
      byKey.set(key, { ...raw });
    }
  }
  return [...byKey.values()];
}

/** Maps minor issue objects into 12-column PACX TEST CASE rows. */
export function issuesToSheetRows(issues: any[] = [], { startNo = 1 }: { startNo?: number; [key: string]: any } = {}) {
  return issues.map((it, i) => [
    String(startNo + i),
    String(it.process || 'Frontend'),
    String(it.title || '').slice(0, 260),
    String(it.scenario || '-').slice(0, 500),
    String(it.expected || 'No console errors, broken UI, HTTP 5xx/404, or missing i18n keys.').slice(0, 350),
    String(it.severity || 'Low'),
    'Fail',
    String(it.actual || '-').slice(0, 500),
    String(it.browser || 'Web (Playwright Chromium)'),
    'Open',
    String(it.proof || ''),
    String(it.note || '').slice(0, 350),
  ]);
}

/**
 * Deep Static Source Audit:
 * 1. i18n locale parity across Storefront & Admin Portal (missing files, invalid JSON, missing keys, empty translations, mismatched placeholders)
 * 2. Frontend code hygiene (leaked hardcoded staging/localhost URLs outside config, `lorem ipsum`, empty `<img src="">`)
 * 3. Backend NestJS duplicate route handlers
 */
export function scanProjectStaticIssues({ repoRoot }: { repoRoot?: string }) {
  if (!repoRoot || !fs.existsSync(repoRoot)) return [];
  const findings: any[] = [];
  const apps = [
    { app: 'Admin Portal', localesDir: path.join(repoRoot, 'portal', 'public', 'locales'), srcDir: path.join(repoRoot, 'portal', 'src'), targets: ['ms', 'th', 'fil'] },
    { app: 'Storefront', localesDir: path.join(repoRoot, 'storefront', 'public', 'locales'), srcDir: path.join(repoRoot, 'storefront', 'src'), targets: ['ms', 'th', 'fil'] },
  ];

  // 1) Deep i18n audit
  for (const { app, localesDir, targets } of apps) {
    const enDir = path.join(localesDir, 'en');
    if (!fs.existsSync(enDir)) continue;
    let nsFiles: string[] = [];
    try { nsFiles = fs.readdirSync(enDir).filter((f) => f.endsWith('.json')); } catch { continue; }

    for (const file of nsFiles) {
      let enObj: any;
      try { enObj = JSON.parse(fs.readFileSync(path.join(enDir, file), 'utf8')); } catch { continue; }
      const enEntries = flattenLocaleEntries(enObj);
      if (!enEntries.length) continue;

      for (const loc of targets) {
        const locPath = path.join(localesDir, loc, file);
        if (!fs.existsSync(locPath)) {
          findings.push({
            dedupeKey: `i18n|${app}|${loc}|missing-file|${file}`,
            process: 'Localization / i18n',
            site: loc.toUpperCase(),
            severity: 'Low',
            title: `[${app}] Missing locale file ${loc}/${file}`,
            scenario: `Inspect ${app} translation bundle public/locales/${loc}/${file} vs en/${file}.`,
            expected: `Every namespace file present in en/ exists in ${loc}/ with matching keys.`,
            actual: `File public/locales/${loc}/${file} is missing (${enEntries.length} keys exist in en/${file}).`,
            browser: 'Static Source Audit',
            proof: '',
            note: `${app} source check; i18n fallback renders English`,
          });
          continue;
        }
        let locObj: any;
        try { locObj = JSON.parse(fs.readFileSync(locPath, 'utf8')); } catch {
          findings.push({
            dedupeKey: `i18n|${app}|${loc}|invalid-json|${file}`,
            process: 'Localization / i18n',
            site: loc.toUpperCase(),
            severity: 'Medium',
            title: `[${app}] Invalid JSON syntax in locale ${loc}/${file}`,
            scenario: `Parse ${app} translation file public/locales/${loc}/${file}.`,
            expected: `Valid JSON matching en/${file}.`,
            actual: `JSON.parse failed on public/locales/${loc}/${file}.`,
            browser: 'Static Source Audit',
            proof: '',
            note: `${app} source check`,
          });
          continue;
        }
        const locMap = new Map(flattenLocaleEntries(locObj).map((e) => [e.key, e.value]));
        const missing: string[] = [];
        const emptyKeys: string[] = [];
        const varMismatches: string[] = [];

        for (const { key, value: enVal } of enEntries) {
          if (!locMap.has(key)) {
            missing.push(key);
            continue;
          }
          const locVal = locMap.get(key) || '';
          if (enVal.trim() !== '' && locVal.trim() === '') emptyKeys.push(key);
          const enVars = extractPlaceholders(enVal);
          if (enVars.length) {
            const locVars = extractPlaceholders(locVal);
            if (enVars.join(',') !== locVars.join(',')) {
              varMismatches.push(`${key} (en:[${enVars.join(' ')}] vs ${loc}:[${locVars.join(' ')}])`);
            }
          }
        }

        if (missing.length > 0) {
          findings.push({
            dedupeKey: `i18n|${app}|${loc}|missing-keys|${file}`,
            process: 'Localization / i18n',
            site: loc.toUpperCase(),
            severity: 'Low',
            title: `[${app}] ${missing.length} missing i18n key(s) in ${loc}/${file}`,
            scenario: `Compare translation keys in public/locales/${loc}/${file} against en/${file}.`,
            expected: `All ${enEntries.length} keys from en/${file} are localized in ${loc}/${file}.`,
            actual: `Missing ${missing.length}/${enEntries.length} key(s), sample: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ', ...' : ''}.`,
            browser: 'Static Source Audit',
            proof: '',
            note: `Namespace ${file} (${loc})`,
          });
        }
        if (emptyKeys.length > 0) {
          findings.push({
            dedupeKey: `i18n|${app}|${loc}|empty-keys|${file}`,
            process: 'Localization / i18n',
            site: loc.toUpperCase(),
            severity: 'Low',
            title: `[${app}] ${emptyKeys.length} empty translation value(s) in ${loc}/${file}`,
            scenario: `Check non-empty translation values in public/locales/${loc}/${file}.`,
            expected: `Localized keys should not be empty strings when English has text.`,
            actual: `Empty string for ${emptyKeys.length} key(s): ${emptyKeys.slice(0, 4).join(', ')}${emptyKeys.length > 4 ? ', ...' : ''}.`,
            browser: 'Static Source Audit',
            proof: '',
            note: `Blank UI text risk in ${loc}/${file}`,
          });
        }
        if (varMismatches.length > 0) {
          findings.push({
            dedupeKey: `i18n|${app}|${loc}|placeholder-mismatch|${file}`,
            process: 'Localization / i18n',
            site: loc.toUpperCase(),
            severity: 'Medium',
            title: `[${app}] ${varMismatches.length} interpolation variable mismatch(es) in ${loc}/${file}`,
            scenario: `Compare {{var}} / {var} placeholders in public/locales/${loc}/${file} vs en/${file}.`,
            expected: `Placeholders in ${loc}/${file} match en/${file} so runtime values interpolate cleanly.`,
            actual: `Mismatch in ${varMismatches.slice(0, 3).join('; ')}${varMismatches.length > 3 ? '; ...' : ''}.`,
            browser: 'Static Source Audit',
            proof: '',
            note: `Missing/broken variable interpolation (${loc}/${file})`,
          });
        }
      }
    }
  }

  // 2) Frontend code hygiene (hardcoded staging/localhost URLs outside config, lorem ipsum, empty <img src="">)
  for (const { app, srcDir } of apps) {
    if (!fs.existsSync(srcDir)) continue;
    const files = walkFiles(srcDir, { extRe: /\.(ts|tsx|js|jsx)$/i });
    const hardcodedUrlHits: string[] = [];
    const placeholderTextHits: string[] = [];
    const emptyImgHits: string[] = [];

    for (const file of files) {
      const rel = path.relative(srcDir, file).replace(/\\/g, '/');
      if (/(?:^|\/)(?:config|constants|env|paths)(?:\.|$)/i.test(rel)) continue;
      let text = '';
      try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const ln = lines[i];
        const trimmed = ln.trim();
        if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) continue;

        const urlMatch = /(?:https?:\/\/(?:www|portal|my-pacx|th-pacx|ph-pacx|my-portal|th-portal|ph-portal)\.sg\.net|https?:\/\/(?:127\.0\.0\.1|localhost):\d{2,5})/i.exec(trimmed);
        if (urlMatch && !/process\.env|NEXT_PUBLIC_|VITE_|fallback|example/i.test(trimmed)) {
          hardcodedUrlHits.push(`${rel}:${i + 1} (${urlMatch[0]})`);
        }
        if (/lorem ipsum/i.test(trimmed)) {
          placeholderTextHits.push(`${rel}:${i + 1}`);
        }
        if (/<img\b[^>]*\bsrc\s*=\s*(?:""|''|\{\s*['"]{2}\s*\})/i.test(trimmed)) {
          emptyImgHits.push(`${rel}:${i + 1}`);
        }
      }
    }

    if (hardcodedUrlHits.length > 0) {
      findings.push({
        dedupeKey: `code|${app}|hardcoded-url`,
        process: 'Frontend',
        site: 'ALL',
        severity: 'Medium',
        title: `[${app}] ${hardcodedUrlHits.length} hardcoded staging/localhost URL(s) in source`,
        scenario: `Scan ${app} source components/services outside config files for hardcoded env URLs.`,
        expected: 'All URLs resolve from environment variables or centralized config.',
        actual: `Found hardcoded URL(s): ${hardcodedUrlHits.slice(0, 5).join(', ')}${hardcodedUrlHits.length > 5 ? ', ...' : ''}.`,
        browser: 'Static Source Audit',
        proof: '',
        note: `${app} source portability hazard`,
      });
    }
    if (placeholderTextHits.length > 0) {
      findings.push({
        dedupeKey: `code|${app}|lorem-ipsum`,
        process: 'Frontend',
        site: 'ALL',
        severity: 'Low',
        title: `[${app}] Placeholder "Lorem ipsum" text in ${placeholderTextHits.length} file(s)`,
        scenario: `Scan ${app} components for leftover template placeholder copy.`,
        expected: 'No Lorem ipsum placeholder text in production UI components.',
        actual: `Found in: ${placeholderTextHits.slice(0, 6).join(', ')}.`,
        browser: 'Static Source Audit',
        proof: '',
        note: `${app} template cleanup`,
      });
    }
    if (emptyImgHits.length > 0) {
      findings.push({
        dedupeKey: `code|${app}|empty-img-src`,
        process: 'Frontend',
        site: 'ALL',
        severity: 'Low',
        title: `[${app}] Empty <img src=""> attribute in ${emptyImgHits.length} location(s)`,
        scenario: `Scan ${app} JSX/TSX for <img> elements with empty src.`,
        expected: 'Every <img> renders a valid image URL or fallback.',
        actual: `Found empty img src at: ${emptyImgHits.slice(0, 6).join(', ')}.`,
        browser: 'Static Source Audit',
        proof: '',
        note: 'Triggers broken image icon or duplicate page request',
      });
    }
  }

  // 3) Backend NestJS duplicate route check
  const backendSrc = path.join(repoRoot, 'backend', 'src');
  findings.push(...scanBackendDuplicateRoutes(backendSrc));

  return dedupeMinorIssues(findings);
}

/**
 * Parses `pacx-auth-bot` Matrix/Smoke/Impact reports plus `unit-latest.json` into normalized minor-issue entries.
 */
export function collectRegressionIssuesFromDocs({ matrixDoc = null, smokeDoc = null, unitDoc = null, sites = ALL_SITES }: { matrixDoc?: any; smokeDoc?: any; unitDoc?: any; sites?: string[] } = {}) {
  const siteSet = new Set(sites.map((s) => String(s).toUpperCase()));
  const findings: any[] = [];

  // Keep only the newest verdict per (site, flow) between matrixDoc and smokeDoc so stale older failures don't re-appear
  const byCell = new Map<string, any>();
  const candidates: Array<{ kind: string; at: number; doc: any }> = [];
  if (matrixDoc?.results?.length) candidates.push({ kind: 'Core Regression', at: Date.parse(matrixDoc.endedAt || matrixDoc.generatedAt || '') || 0, doc: matrixDoc });
  if (smokeDoc?.results?.length) candidates.push({ kind: 'Smoke', at: Date.parse(smokeDoc.endedAt || smokeDoc.generatedAt || '') || 0, doc: smokeDoc });
  candidates.sort((a, b) => a.at - b.at); // oldest first -> newer overrides

  for (const { kind, doc } of candidates) {
    for (const cell of doc.results || []) {
      const site = String(cell.site || '').toUpperCase();
      if (!siteSet.has(site)) continue;
      byCell.set(`${site}|${cell.flow}`, { kind, cell });
    }
  }

  const blockedBySite = new Map<string, any>();
  for (const { kind, cell } of byCell.values()) {
    const site = String(cell.site || '').toUpperCase();
    const status = String(cell.status || '').toUpperCase();
    if (status === 'PASS' || status === 'SKIPPED') continue;

    if (status === 'BLOCKED') {
      const msg = String(cell.reason || 'Blocked').trim();
      if (!blockedBySite.has(`${site}|${msg}`)) {
        blockedBySite.set(`${site}|${msg}`, { kind, flow: cell.flow, reason: msg });
      }
      continue;
    }

    const failedChecks = (cell.checks || []).filter((c) => c && c.ok === false);
    if (failedChecks.length > 0) {
      for (const fc of failedChecks.slice(0, 12)) {
        findings.push({
          dedupeKey: `flow-check|${site}|${cell.flow}|${fc.method}|${fc.path}`,
          process: cell.flow === 'api-core' || cell.flow === 'org-switch' ? 'Backend Function' : 'E2E Regression',
          site,
          severity: (fc.status && fc.status >= 500) ? 'High' : 'Medium',
          title: `[${site} ${cell.flow}] ${fc.method} ${fc.path} returned ${fc.status ?? 'ERR'} (expected ${fc.expect})`,
          scenario: `Run pacx-auth-bot ${cell.flow} check "${fc.name}" on ${site} (${kind}).`,
          expected: `Endpoint returns HTTP ${fc.expect}${fc.name ? ` (${fc.name})` : ''}.`,
          actual: `${fc.method} ${fc.path} -> HTTP ${fc.status ?? 'no response'} (${fc.ms}ms)${fc.note ? ` · ${fc.note}` : ''}`,
          browser: cell.flow === 'api-core' ? 'API (pacx-auth-bot)' : 'Playwright E2E',
          proof: Array.isArray(cell.evidence) && cell.evidence[0] ? path.basename(cell.evidence[0]) : '',
          note: `${kind}${cell.verified === false ? ' (unverified selector/expect)' : ''}`,
        });
      }
    } else {
      findings.push({
        dedupeKey: `flow|${site}|${cell.flow}`,
        process: 'E2E Regression',
        site,
        severity: cell.verified === false ? 'Low' : 'High',
        title: `[${site} ${cell.flow}] E2E flow FAIL: ${String(cell.reason || 'failed').slice(0, 140)}`,
        scenario: `Run pacx-auth-bot ${cell.flow} on ${site} (${kind}).`,
        expected: `${cell.flow} completes cleanly with PASS signal on ${site}.`,
        actual: String(cell.reason || 'FAIL'),
        browser: 'Playwright E2E',
        proof: Array.isArray(cell.evidence) && cell.evidence[0] ? path.basename(cell.evidence[0]) : '',
        note: `${kind}${cell.verified === false ? ' (unverified script/selector check needed)' : ''}`,
      });
    }
  }

  for (const [k, b] of blockedBySite.entries()) {
    const [site] = k.split('|');
    findings.push({
      dedupeKey: `blocked|${site}|${b.reason.slice(0, 60)}`,
      process: 'Staging / Infra',
      site,
      severity: 'Medium',
      title: `[${site}] ${b.flow} BLOCKED: ${b.reason.slice(0, 140)}`,
      scenario: `Run ${b.kind} check ${b.flow} on ${site}.`,
      expected: `Staging host & test data ready for ${b.flow}.`,
      actual: b.reason,
      browser: 'Playwright E2E',
      proof: '',
      note: 'Environment / prerequisite blocker',
    });
  }

  if (unitDoc?.backend?.failures?.length) {
    for (const bf of unitDoc.backend.failures.slice(0, 15)) {
      findings.push({
        dedupeKey: `unit|backend|${bf.file}`,
        process: 'Backend Unit Test',
        site: 'ALL',
        severity: 'High',
        title: `[Backend Jest] Failed test suite: ${bf.file}`,
        scenario: `Run Backend Jest suite ${bf.file}.`,
        expected: 'All Jest unit tests pass.',
        actual: bf.tests?.length ? `Failed: ${bf.tests.slice(0, 3).join('; ')}` : String(bf.message || 'Jest suite failed'),
        browser: 'Node / Jest',
        proof: '',
        note: 'unit-latest.json',
      });
    }
  }

  return dedupeMinorIssues(findings);
}

function loadAuthBotHelpers(authBotRoot?: string) {
  const root = authBotRoot || 'S:\\work-space\\pacx-auth-bot';
  const vf = path.join(root, 'dist', 'qa-engine', 'verified-flows.js');
  const sf = path.join(root, 'dist', 'accounts', 'site-features.js');
  const pwPath = path.join(root, 'node_modules', 'playwright');
  const { chromium } = require(pwPath);
  const verified = fs.existsSync(vf) ? require(vf) : null;
  const features = fs.existsSync(sf) ? require(sf) : null;
  return {
    chromium,
    signInPortal: verified?.signInPortal || null,
    loginStorefront: verified?.loginStorefront || null,
    corporateEnabled: features?.corporateEnabled || ((s: string) => s === 'SG'),
    root,
  };
}

function runAuthBotFlows(authBotRoot: string, { sites = ALL_SITES, mode = 'safe', timeoutMs = 420000 }: { sites?: string[]; mode?: string; timeoutMs?: number } = {}) {
  return new Promise((resolve) => {
    const cli = path.join(authBotRoot || 'S:\\work-space\\pacx-auth-bot', 'dist', 'cli.js');
    if (!fs.existsSync(cli)) {
      resolve({ status: null, doc: null, error: `Missing ${cli}` });
      return;
    }
    const siteArg = sites.length === 4 ? 'all' : sites.join(',');
    const args = mode === 'full'
      ? [cli, 'regression', '--site', siteArg, '--parallel', '--json']
      : [cli, 'smoke', '--flows', NON_DESTRUCTIVE_CORE_FLOWS, '--site', siteArg, '--parallel', '--json'];
    const child = spawn(process.execPath, args, { cwd: authBotRoot, windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, timeoutMs);
    child.stdout?.on('data', (d) => { if (stdout.length < 400000) stdout += String(d); });
    child.stderr?.on('data', (d) => { if (stderr.length < 150000) stderr += String(d); });
    child.on('close', (code) => {
      clearTimeout(timer);
      let doc = null;
      const idx = stdout.lastIndexOf('\n{');
      const cand = idx >= 0 ? stdout.slice(idx + 1) : stdout.trim();
      try { doc = JSON.parse(cand); } catch { doc = null; }
      resolve({ status: code, doc, error: doc ? '' : (stderr || stdout || `exit ${code}`).slice(0, 260) });
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ status: null, doc: null, error: String(err?.message || err) });
    });
  });
}

/**
 * Evaluates current DOM & collects network/console findings on a loaded Playwright page (reused across routes & tabs).
 */
async function collectPageHealthSignals(page: any, { baseHost, area, routeLabel, state, viewportLabel = 'Desktop 1440x900', overflowThresholdPx = 24 }: { baseHost: string; area: string; routeLabel: string; state: any; viewportLabel?: string; overflowThresholdPx?: number }) {
  const dom = await page.evaluate((cfg: { errReSrc: string; corruptReSrc: string }) => {
    const errRe = new RegExp(cfg.errReSrc, 'i');
    const corruptRe = new RegExp(cfg.corruptReSrc);
    const bodyText = (document.body?.innerText || '').trim();
    const bannerHit = errRe.exec(bodyText)?.[0] || '';
    const corruptHit = corruptRe.exec(bodyText)?.[0] || '';
    const brokenImgs = [...document.querySelectorAll('img')]
      .filter((img) => {
        const rect = img.getBoundingClientRect();
        return rect.width >= 16 && rect.height >= 16 && img.complete && img.naturalWidth === 0;
      })
      .map((img) => img.getAttribute('src') || img.alt || '(img)')
      .slice(0, 5);
    const badLinks = [...document.querySelectorAll('a[href]')]
      .map((a) => a.getAttribute('href') || '')
      .filter((h) => /(?:^|\/)undefined(?:$|[/?#])|%5Bobject|\bNaN\b/i.test(h))
      .slice(0, 4);
    const overflowPx = Math.max(0, Math.round(document.documentElement.scrollWidth - window.innerWidth));
    const spinnerVisible = Boolean([...document.querySelectorAll('.MuiCircularProgress-root, [role="progressbar"]')]
      .find((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 8 && r.height > 8;
      }));
    const tabs = [...document.querySelectorAll('[role="tab"], .MuiTab-root')]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && el.getAttribute('aria-disabled') !== 'true';
      })
      .map((el, idx) => ({ idx, label: (el.innerText || el.getAttribute('aria-label') || `Tab ${idx + 1}`).replace(/\s+/g, ' ').trim() }));
    return {
      finalUrl: window.location.href,
      textLen: bodyText.length,
      sampleText: bodyText.slice(0, 6000),
      bannerHit,
      corruptHit,
      brokenImgs,
      badLinks,
      overflowPx,
      spinnerVisible,
      tabs,
    };
  }, { errReSrc: ERROR_BANNER_RE.source, corruptReSrc: CORRUPTED_DATA_RE.source }).catch(() => ({
    finalUrl: page.url(), textLen: 0, sampleText: '', bannerHit: '', corruptHit: '',
    brokenImgs: [], badLinks: [], overflowPx: 0, spinnerVisible: false, tabs: [],
  }));

  const rawKeys = [...new Set(dom.sampleText.match(RAW_I18N_KEY_RE) || [])].slice(0, 6);
  const signals: string[] = [];
  let sev = 'Low';

  if (state.navError) { signals.push(`navigation error: ${state.navError}`); sev = 'High'; }
  if (state.docStatus >= 500) { signals.push(`HTTP ${state.docStatus}`); sev = 'High'; }
  else if (state.docStatus === 404 || /\/errors\/not-found\b/i.test(dom.finalUrl)) {
    signals.push(`HTTP 404 Not Found (${routeLabel})`);
    sev = 'Medium';
  }
  if (state.api5xx.length) { signals.push(`API 5xx: ${[...new Set(state.api5xx)].slice(0, 3).join('; ')}`); sev = 'High'; }
  if (state.api4xx.length) {
    signals.push(`API error: ${[...new Set(state.api4xx)].slice(0, 3).join('; ')}`);
    if (sev === 'Low') sev = 'Medium';
  }
  if (state.assetFails.length) {
    signals.push(`asset failed: ${[...new Set(state.assetFails)].slice(0, 2).join('; ')}`);
    if (sev === 'Low') sev = 'Medium';
  }
  if (dom.bannerHit) { signals.push(`error UI "${dom.bannerHit}"`); if (sev === 'Low') sev = 'Medium'; }
  if (dom.corruptHit) { signals.push(`corrupted UI value "${dom.corruptHit}"`); if (sev === 'Low') sev = 'Medium'; }
  if (state.pageErrors.length) { signals.push(`JS pageerror: ${state.pageErrors[0]}`); if (sev === 'Low') sev = 'Medium'; }
  if (state.hydrationErrors.length) { signals.push(`hydration error: ${state.hydrationErrors[0]}`); if (sev === 'Low') sev = 'Medium'; }
  if (state.consoleErrors.length) { signals.push(`console.error: ${state.consoleErrors[0]}`); }
  if (rawKeys.length) { signals.push(`raw i18n key(s): ${rawKeys.join(', ')}`); }
  if (dom.brokenImgs.length) { signals.push(`broken image(s): ${dom.brokenImgs.join(', ')}`); }
  if (dom.badLinks.length) { signals.push(`broken href: ${dom.badLinks.join(', ')}`); if (sev === 'Low') sev = 'Medium'; }
  if (dom.overflowPx > overflowThresholdPx) { signals.push(`${viewportLabel} horizontal overflow ${dom.overflowPx}px`); }
  if (!state.navError && !state.docStatus && dom.textLen === 0) { signals.push('blank page (0 chars)'); sev = 'Medium'; }
  if (dom.spinnerVisible && dom.textLen < 80) { signals.push('loading spinner stuck without content'); if (sev === 'Low') sev = 'Medium'; }

  return { dom, signals, sev, routeLabel, area, baseHost };
}

function attachNetworkTracker(page: any, { targetHost, isAuthenticated = false }: { targetHost: string; isAuthenticated?: boolean }) {
  const st: {
    navError: string;
    docStatus: number;
    api5xx: string[];
    api4xx: string[];
    assetFails: string[];
    pageErrors: string[];
    hydrationErrors: string[];
    consoleErrors: string[];
  } = { navError: '', docStatus: 0, api5xx: [], api4xx: [], assetFails: [], pageErrors: [], hydrationErrors: [], consoleErrors: [] };
  const onPageErr = (err: any) => st.pageErrors.push(String(err?.message || err).split(/\r?\n/)[0].slice(0, 180));
  const onConsole = (msg: any) => {
    const txt = msg.text().replace(/\s+/g, ' ').trim();
    if (!txt) return;
    if (/hydration|did not match/i.test(txt) && (msg.type() === 'error' || msg.type() === 'warning')) {
      st.hydrationErrors.push(txt.slice(0, 180));
      return;
    }
    if (msg.type() === 'error') {
      if (!/favicon|ERR_BLOCKED_BY_CLIENT|401 \(Unauthorized\)|net::ERR_ABORTED/i.test(txt)) {
        st.consoleErrors.push(txt.slice(0, 180));
      }
    }
  };
  const onResponse = (res: any) => {
    try {
      const u = new URL(res.url());
      if (targetHost && u.host !== targetHost && !u.host.endsWith('.sg.net')) return;
      const status = res.status();
      if (status < 400) return;
      const rtype = res.request().resourceType();
      if (status >= 500) {
        st.api5xx.push(`${status} ${u.pathname}`);
      } else if (rtype === 'xhr' || rtype === 'fetch') {
        if (!isAuthenticated && (status === 401 || status === 403) && /\/auth\/|get-current-user|profile/i.test(u.pathname)) return;
        st.api4xx.push(`${status} ${u.pathname}`);
      } else if (rtype === 'script' || rtype === 'stylesheet' || rtype === 'font') {
        st.assetFails.push(`${status} ${u.pathname}`);
      }
    } catch {}
  };
  const onReqFail = (req: any) => {
    try {
      const u = new URL(req.url());
      if (targetHost && u.host !== targetHost) return;
      const rtype = req.resourceType();
      const errTxt = req.failure()?.errorText || 'failed';
      if (/ERR_ABORTED|NS_BINDING_ABORTED/i.test(errTxt)) return;
      if (rtype === 'script' || rtype === 'stylesheet' || rtype === 'xhr' || rtype === 'fetch') {
        st.assetFails.push(`${errTxt} ${u.pathname}`);
      }
    } catch {}
  };
  page.on('pageerror', onPageErr);
  page.on('console', onConsole);
  page.on('response', onResponse);
  page.on('requestfailed', onReqFail);
  return {
    state: st,
    reset() {
      st.navError = ''; st.docStatus = 0; st.api5xx.length = 0; st.api4xx.length = 0;
      st.assetFails.length = 0; st.pageErrors.length = 0; st.hydrationErrors.length = 0; st.consoleErrors.length = 0;
    },
    detach() {
      page.off('pageerror', onPageErr);
      page.off('console', onConsole);
      page.off('response', onResponse);
      page.off('requestfailed', onReqFail);
    },
  };
}

async function inspectRoute(page: any, { site, area, url, evidenceDir, counter, isAuthenticated = false, viewportLabel = 'Desktop 1440x900', overflowThresholdPx = 24, auditTabs = false, onIssue = null }: { site: string; area: string; url: string; evidenceDir?: string; counter: { next: number }; isAuthenticated?: boolean; viewportLabel?: string; overflowThresholdPx?: number; auditTabs?: boolean; onIssue?: ((issue: any) => void) | null }) {
  let targetHost = '';
  let routeLabel = url;
  try {
    const parsed = new URL(url);
    targetHost = parsed.host;
    routeLabel = parsed.pathname + parsed.search;
  } catch {}

  const tracker = attachNetworkTracker(page, { targetHost, isAuthenticated });
  const pushFinding = async (label, health) => {
    if (!health.signals.length) return null;
    const idx = counter.next++;
    let proof = '';
    if (evidenceDir) {
      fs.mkdirSync(evidenceDir, { recursive: true });
      const file = `mi-${String(idx).padStart(2, '0')}-${site}-${area.toLowerCase().replace(/\W+/g, '')}.png`;
      await page.screenshot({ path: path.join(evidenceDir, file) }).catch(() => {});
      proof = file;
    }
    const issue = {
      dedupeKey: `web|${site}|${area}|${viewportLabel}|${label}|${health.signals[0].split(':')[0]}`,
      process: tracker.state.docStatus >= 500 || tracker.state.api5xx.length ? 'Backend Function' : /raw i18n/i.test(health.signals[0]) ? 'Localization / i18n' : 'Frontend',
      site,
      severity: health.sev,
      title: `[${site} ${area}] ${label}: ${health.signals[0]}`.slice(0, 220),
      scenario: `Open ${url}${label !== routeLabel ? ` (${label})` : ''} on ${viewportLabel} and audit HTTP, console, DOM and layout.`,
      expected: 'Route loads cleanly (HTTP < 400), 0 API errors, 0 JS/hydration errors, valid rendered data, intact layout.',
      actual: `${site} (${health.dom.finalUrl}): ${health.signals.join(' | ')}`,
      browser: `Web (Playwright ${viewportLabel})`,
      proof,
      note: `${area} deep audit (${label})`,
    };
    if (onIssue) onIssue(issue);
    return issue;
  };

  let fatal5xx = false;
  let mainDom = null;
  try {
    try {
      const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 22000 });
      tracker.state.docStatus = resp ? resp.status() : 0;
      await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
      await page.waitForTimeout(600);
    } catch (err) {
      tracker.state.navError = String(err?.message || err).split(/\r?\n/)[0].slice(0, 180);
    }

    fatal5xx = tracker.state.docStatus >= 502;
    const health = await collectPageHealthSignals(page, { baseHost: targetHost, area, routeLabel, state: tracker.state, viewportLabel, overflowThresholdPx });
    mainDom = health.dom;
    await pushFinding(routeLabel, health);

    if (auditTabs && !fatal5xx && health.dom.tabs.length > 1) {
      const maxTabs = Math.min(health.dom.tabs.length, 10);
      for (let ti = 1; ti < maxTabs; ti++) {
        const tabLabel = health.dom.tabs[ti]?.label || `Tab ${ti + 1}`;
        tracker.reset();
        try {
          const tabLoc = page.locator('[role="tab"], .MuiTab-root').nth(ti);
          if (await tabLoc.isVisible().catch(() => false)) {
            await tabLoc.click({ timeout: 5000 });
            await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
            await page.waitForTimeout(450);
            const tabHealth = await collectPageHealthSignals(page, { baseHost: targetHost, area, routeLabel: `${routeLabel}#tab:${tabLabel}`, state: tracker.state, viewportLabel, overflowThresholdPx });
            await pushFinding(`${routeLabel} [Tab: ${tabLabel}]`, tabHealth);
          }
        } catch { /* ignore detached tab */ }
      }
    }
  } finally {
    tracker.detach();
  }
  return { fatal5xx, dom: mainDom };
}

async function discoverFirstDetailHref(page: any, listPrefix: string) {
  return page.evaluate((prefix: string) => {
    const norm = prefix.replace(/\/$/, '');
    const links = [...document.querySelectorAll('a[href]')]
      .map((a) => a.getAttribute('href') || '')
      .filter((h) => h.startsWith(norm + '/') && !/\/create(?:$|\?)|select-product-type/i.test(h));
    for (const h of links) {
      const rest = h.slice(norm.length + 1).split(/[?#]/)[0];
      if (rest && rest.length >= 3) return h.split('#')[0];
    }
    return '';
  }, listPrefix).catch(() => '');
}

/** Runs exhaustive deep read-only Playwright crawl across Storefront (Public + Auth + Dynamic) & Admin Portal (+ Details + Tabs) + Mobile. */
export async function scanStagingMinorIssues({
  pacxRoot,
  authBotRoot,
  sites = ALL_SITES,
  evidenceDir,
  repoRoot = '',
  includeMobile = true,
  onProgress = null,
}: {
  pacxRoot?: string;
  authBotRoot?: string;
  sites?: string[];
  evidenceDir?: string;
  repoRoot?: string;
  includeMobile?: boolean;
  onProgress?: ((msg: string) => void) | null;
} = {}) {
  const { chromium, signInPortal, loginStorefront, corporateEnabled, root: resolvedAuthRoot } = loadAuthBotHelpers(authBotRoot);
  const findings: any[] = [];
  const counter = { next: 1 };
  const resolvedRepo = repoRoot || (pacxRoot && fs.existsSync(path.join(pacxRoot, 'project', 'source', 'pi-ecom-system'))
    ? path.join(pacxRoot, 'project', 'source', 'pi-ecom-system') : '');

  const sfPublicRoutes = discoverStorefrontRoutesFromSource(resolvedRepo);
  const portalRoutes = discoverPortalRoutesFromSource(resolvedRepo);
  const addIssue = (it: any) => findings.push(it);

  for (const rawSite of sites) {
    const site = String(rawSite).toUpperCase();
    const { storefrontUrl, portalUrl } = parseStagingMatrix(pacxRoot!, site);
    const sfBase = storefrontUrl.replace(/\/$/, '');
    const sfOrigin = (() => { try { return new URL(sfBase).origin; } catch { return sfBase; } })();
    const ptBase = (() => { try { return new URL(portalUrl).origin; } catch { return portalUrl.replace(/\/$/, ''); } })();
    const userDataDir = path.join(os.tmpdir(), `pacx-minor-deep-${site}-${Date.now()}`);
    fs.mkdirSync(userDataDir, { recursive: true });

    const bc = await chromium.launchPersistentContext(userDataDir, {
      headless: true,
      viewport: { width: 1440, height: 900 },
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    const page = bc.pages()[0] || await bc.newPage();

    try {
      // 1) Storefront Public Routes + Dynamic Catalogs/Products/Articles
      if (onProgress) onProgress(`${site}: Storefront Public (${sfPublicRoutes.length} routes)`);
      const dynamicSfPaths = new Set<string>();
      for (const p of sfPublicRoutes) {
        const res = await inspectRoute(page, { site, area: 'Storefront', url: `${sfBase}${p === '/' ? '/' : p}`, evidenceDir, counter, onIssue: addIssue });
        if (p === '/' && res.fatal5xx) break;
        if (['/plans/mobile', '/plans/sims', '/ssl-certificates', '/email/smarter-mail', '/article-detail'].includes(p)) {
          const detail = await discoverFirstDetailHref(page, p === '/plans/mobile' || p === '/plans/sims' || p === '/ssl-certificates' || p === '/email/smarter-mail' || p === '/article-detail' ? `${sfBase.endsWith('/pacx') ? '/pacx' : ''}${p}` : p);
          if (detail) dynamicSfPaths.add(detail.startsWith('http') ? detail : `${sfOrigin}${detail}`);
        }
      }

      // Dynamic catalogs & FAQ/Terms
      try {
        const catRes = await fetch(`${sfOrigin}/api/v1/customer/catalogs`, { signal: AbortSignal.timeout(7000) });
        if (catRes.ok) {
          const j: any = await catRes.json();
          const slugs = (j?.results || [])
            .map((x: any) => String(x?.slug || '').replace(/^\/+/, '').trim())
            .filter((s: string) => s && !/old|draft/i.test(s))
            .slice(0, 6);
          for (const sl of slugs) {
            dynamicSfPaths.add(`${sfBase}/${sl}`);
            dynamicSfPaths.add(`${sfBase}/${sl}/faq`);
            dynamicSfPaths.add(`${sfBase}/${sl}/terms`);
          }
        }
      } catch { /* ignore */ }

      for (const dynUrl of dynamicSfPaths) {
        await inspectRoute(page, { site, area: 'Storefront', url: dynUrl, evidenceDir, counter, onIssue: addIssue });
      }

      // 2) Storefront Authenticated Customer Dashboard (Individual)
      if (loginStorefront) {
        if (onProgress) onProgress(`${site}: Storefront Customer Dashboard`);
        try {
          const flowStub = { flow: 'minor-scan-sf', site, status: 'PASS', reason: '', evidence: [], steps: [], durationMs: 0 };
          await loginStorefront(page, bc, { site, outDir: evidenceDir || path.join(resolvedAuthRoot, 'reports', 'minor-scan') }, flowStub, 'individual');
          const custDetails = new Set<string>();
          for (const p of STOREFRONT_CUSTOMER_PATHS) {
            const res = await inspectRoute(page, { site, area: 'Customer Dashboard', url: `${sfBase}${p}`, evidenceDir, counter, isAuthenticated: true, auditTabs: true, onIssue: addIssue });
            if (p === '/dashboard' && res.fatal5xx) break;
            if (['/dashboard/orders', '/dashboard/invoices', '/dashboard/tickets', '/dashboard/customer-domains'].includes(p)) {
              const prefix = `${sfBase.endsWith('/pacx') ? '/pacx' : ''}${p}`;
              const d = await discoverFirstDetailHref(page, prefix);
              if (d) {
                const abs = d.startsWith('http') ? d : `${sfOrigin}${d}`;
                if (p === '/dashboard/customer-domains') {
                  const baseDom = abs.replace(/\/(?:overview|name-servers|dns-records|dns-zone|whois).*$/, '');
                  for (const sub of ['overview', 'name-servers', 'dns-records', 'dns-zone', 'whois']) custDetails.add(`${baseDom}/${sub}`);
                } else {
                  custDetails.add(abs);
                }
              }
            }
          }
          for (const cu of custDetails) {
            await inspectRoute(page, { site, area: 'Customer Dashboard', url: cu, evidenceDir, counter, isAuthenticated: true, auditTabs: true, onIssue: addIssue });
          }

          if (corporateEnabled(site)) {
            await loginStorefront(page, bc, { site, outDir: evidenceDir || path.join(resolvedAuthRoot, 'reports', 'minor-scan') }, { ...flowStub }, 'corporate');
            for (const cp of STOREFRONT_CORPORATE_PATHS) {
              await inspectRoute(page, { site, area: 'Customer Corporate', url: `${sfBase}${cp}`, evidenceDir, counter, isAuthenticated: true, auditTabs: true, onIssue: addIssue });
            }
          }
        } catch (err) {
          findings.push({
            dedupeKey: `web|${site}|StorefrontAuth|signin`,
            process: 'Staging / Infra',
            site,
            severity: 'Medium',
            title: `[${site} Storefront] Customer dashboard scan could not sign in`,
            scenario: `Sign in Storefront (${sfBase}/auth/sign-in) with Individual test account to crawl /dashboard/*.`,
            expected: 'Storefront customer signs in and accesses dashboard routes.',
            actual: `${site} Storefront sign-in blocked/failed: ${String(err?.message || err).slice(0, 220)}`,
            browser: 'Web (Playwright Chromium)',
            proof: '',
            note: 'Storefront customer auth',
          });
        }
      }

      // 3) Admin Portal Full Routes + Interactive Detail Pages & Tabs
      if (signInPortal) {
        if (onProgress) onProgress(`${site}: Admin Portal (${portalRoutes.length} routes + details/tabs)`);
        try {
          await signInPortal(page, bc, site, []);
          const visitedPortal = new Set();
          for (const p of portalRoutes) {
            if (visitedPortal.has(p)) continue;
            visitedPortal.add(p);
            const interactiveCfg = PORTAL_INTERACTIVE_MODULES.find((m) => m.listPath === p);
            const res = await inspectRoute(page, {
              site,
              area: 'Admin Portal',
              url: `${ptBase}${p}`,
              evidenceDir,
              counter,
              isAuthenticated: true,
              auditTabs: Boolean(interactiveCfg),
              onIssue: addIssue,
            });
            if (p === '/dashboard' && res.fatal5xx) break;

            if (interactiveCfg?.detailPrefix && !res.fatal5xx) {
              const detHref = await discoverFirstDetailHref(page, interactiveCfg.detailPrefix);
              if (detHref && !visitedPortal.has(detHref)) {
                visitedPortal.add(detHref);
                const detUrl = detHref.startsWith('http') ? detHref : `${ptBase}${detHref}`;
                await inspectRoute(page, {
                  site,
                  area: 'Admin Portal',
                  url: detUrl,
                  evidenceDir,
                  counter,
                  isAuthenticated: true,
                  auditTabs: true,
                  onIssue: addIssue,
                });
              }
            }
          }
        } catch (err) {
          findings.push({
            dedupeKey: `web|${site}|Portal|signin`,
            process: 'Staging / Infra',
            site,
            severity: 'High',
            title: `[${site} Admin Portal] Cannot sign in for deep portal scan`,
            scenario: `Sign in to Admin Portal (${ptBase}/auth/sign-in) with configured admin account.`,
            expected: 'Admin Portal signs in cleanly and loads /dashboard.',
            actual: `${site} Admin Portal sign-in failed: ${String(err?.message || err).slice(0, 220)}`,
            browser: 'Web (Playwright Chromium)',
            proof: '',
            note: 'Portal auth / staging health',
          });
        }
      }

      // 4) Mobile Viewport Responsive Pass (390x844)
      if (includeMobile) {
        if (onProgress) onProgress(`${site}: Mobile Viewport (390x844)`);
        await page.setViewportSize({ width: 390, height: 844 }).catch(() => {});
        for (const m of MOBILE_AUDIT_TARGETS) {
          const url = m.area === 'Storefront' ? `${sfBase}${m.path === '/' ? '/' : m.path}` : `${ptBase}${m.path}`;
          await inspectRoute(page, {
            site,
            area: m.area,
            url,
            evidenceDir,
            counter,
            isAuthenticated: true,
            viewportLabel: 'Mobile 390x844',
            overflowThresholdPx: 12,
            onIssue: addIssue,
          });
        }
      }
    } finally {
      await bc.close().catch(() => {});
      try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    }
  }
  return dedupeMinorIssues(findings);
}

/** Runs HTTP Security Headers, CORS & Cookie checks across all selected sites. */
export async function scanSecurityIssuesForSites({ pacxRoot, sites = ALL_SITES }: { pacxRoot?: string; sites?: string[] } = {}) {
  const findings: any[] = [];
  for (const rawSite of sites) {
    const site = String(rawSite).toUpperCase();
    const urls = (STAGING_SITE_URLS as Record<string, any>)[site];
    if (!urls) continue;
    try {
      const sec: any = await runSecurityStaticAndHeadersSuite({
        pacxRoot: pacxRoot!,
        site,
        targetUrls: [urls.storefront, urls.portal, `${urls.api}/v1/customer/countries`],
      });
      for (const f of sec.findings || []) {
        if (String(f.severity || '').toUpperCase() === 'INFO') continue;
        findings.push({
          dedupeKey: `sec|${site}|${f.area}|${f.target}|${f.title}`,
          process: 'Security / Headers',
          site,
          severity: /high|critical/i.test(f.severity) ? 'High' : /medium/i.test(f.severity) ? 'Medium' : 'Low',
          title: `[${site} Security] ${f.area}: ${f.title}`,
          scenario: `Send HTTP GET to ${f.target} and inspect TLS, Security Headers, CORS and Auth Cookies.`,
          expected: 'HTTPS enabled, strict CORS, HSTS/CSP/X-Frame-Options present, HttpOnly+Secure cookies.',
          actual: `${f.target}: ${f.title}`,
          browser: 'HTTP Security Scanner',
          proof: '',
          note: `area=${f.area}`,
        });
      }
    } catch { /* ignore per-site fetch error */ }
  }
  return dedupeMinorIssues(findings);
}

/**
 * Full Deep Project Bug & Minor Issue Scanner -> local MD/JSON reports -> Google Sheet tab `minor issue DD/MM`.
 */
export async function runMinorIssueScanAndPublish({
  pacxRoot,
  authBotRoot = 'S:\\work-space\\pacx-auth-bot',
  runDir,
  sites = ALL_SITES,
  includeStatic = true,
  includeWeb = true,
  includeSecurity = true,
  includeFlows = true,
  flowsMode = 'safe', // 'safe' | 'full' | 'latest' | 'skip'
  includeMobile = true,
  writeSheet = true,
  tabName = formatMinorIssueTabName(),
  statusFile = null,
  ...opts
}: {
  pacxRoot?: string;
  authBotRoot?: string;
  runDir?: string;
  sites?: string[];
  includeStatic?: boolean;
  includeWeb?: boolean;
  includeSecurity?: boolean;
  includeFlows?: boolean;
  flowsMode?: string;
  includeMobile?: boolean;
  writeSheet?: boolean;
  tabName?: string;
  statusFile?: string | null;
  [key: string]: any;
} = {}) {
  const startedAt = new Date().toISOString();
  const stateFile = path.join(runDir!, 'state', 'automation', 'minor-issue.json');
  const prev = readJsonSafe(stateFile, {}) || {};
  const setProgress = (phase: string, partialCount = 0) => {
    writeJsonAtomic(stateFile, {
      ...prev,
      running: true,
      startedAt,
      endedAt: null,
      sites,
      tabName,
      phase,
      partialCount,
    });
  };
  setProgress('Starting deep project audit', 0);

  const dateTag = saigonYmd();
  const reportDir = path.join(pacxRoot!, 'outputs', 'reports', 'minor-issue');
  const evidenceDir = path.join(pacxRoot!, 'outputs', 'evidence', `minor-issue-${dateTag.slice(5).replace('-', '')}`);
  fs.mkdirSync(reportDir, { recursive: true });

  const rawIssues: any[] = [];
  let repoRoot = path.join(pacxRoot!, 'project', 'source', 'pi-ecom-system');
  if (!fs.existsSync(repoRoot)) repoRoot = '';

  try {
    if (includeStatic && repoRoot) {
      setProgress('1/5 Static source & i18n deep audit', rawIssues.length);
      rawIssues.push(...scanProjectStaticIssues({ repoRoot }));
    }

    if (includeSecurity) {
      setProgress('2/5 Security headers, TLS & CORS audit', rawIssues.length);
      rawIssues.push(...(await scanSecurityIssuesForSites({ pacxRoot, sites })));
    }

    if (includeFlows && flowsMode !== 'skip') {
      setProgress(`3/5 Core E2E & API regression (${flowsMode})`, rawIssues.length);
      const matrixFile = path.join(authBotRoot, 'reports', 'latest-matrix.json');
      const smokeFile = path.join(authBotRoot, 'reports', 'latest-smoke.json');
      const unitFile = path.join(runDir!, 'state', 'automation', 'unit-latest.json');

      if (flowsMode === 'full' || flowsMode === 'safe') {
        const freshThresholdMs = 30 * 60 * 1000;
        const existingMat = readJsonSafe(matrixFile, null);
        const existingAge = existingMat?.endedAt ? (Date.now() - Date.parse(existingMat.endedAt)) : Infinity;
        const coversAll = existingMat?.sites && sites.every((s) => existingMat.sites.includes(s));
        if (!(flowsMode === 'safe' && coversAll && Number.isFinite(existingAge) && existingAge < freshThresholdMs)) {
          await runAuthBotFlows(authBotRoot, { sites, mode: flowsMode });
        }
      }

      rawIssues.push(...collectRegressionIssuesFromDocs({
        matrixDoc: readJsonSafe(matrixFile, null),
        smokeDoc: readJsonSafe(smokeFile, null),
        unitDoc: readJsonSafe(unitFile, null),
        sites,
      }));
    }

    if (includeWeb) {
      setProgress(`4/5 Deep Playwright crawl [${sites.join(',')}]`, rawIssues.length);
      rawIssues.push(...(await scanStagingMinorIssues({
        pacxRoot,
        authBotRoot,
        sites,
        evidenceDir,
        repoRoot,
        includeMobile,
        onProgress: (p) => setProgress(`4/5 Web crawl: ${p}`, rawIssues.length),
      })));
    }

    const issues = dedupeMinorIssues(rawIssues);
    const rows = issuesToSheetRows(issues, { todayDm: formatDdMonth() });
    const counts = {
      total: issues.length,
      high: issues.filter((i) => i.severity === 'High' || i.severity === 'Critical').length,
      medium: issues.filter((i) => i.severity === 'Medium').length,
      low: issues.filter((i) => i.severity === 'Low').length,
    };

    const mdPath = path.join(reportDir, `minor-issue-${dateTag}.md`);
    const jsonPath = path.join(reportDir, `minor-issue-${dateTag}.json`);
    const mdLines = [
      `# Deep Project Issues & Minor Scan — ${tabName}`,
      `- **Started**: ${startedAt}`,
      `- **Sites**: ${sites.join(', ')}`,
      `- **Flows Mode**: ${includeFlows ? flowsMode : 'skip'} | **Web Crawl**: ${includeWeb} | **Static Audit**: ${includeStatic} | **Security**: ${includeSecurity}`,
      `- **Total unique issues**: ${counts.total} (High: ${counts.high}, Medium: ${counts.medium}, Low: ${counts.low})`,
      '',
      '| No. | Process | Site | Severity | Issue | Proof |',
      '|---|---|---|---|---|---|',
      ...issues.map((it, idx) => `| ${idx + 1} | ${it.process} | ${it.site} | ${it.severity} | ${it.title.replace(/\|/g, '/')} | ${it.proof || '-'} |`),
      '',
    ];
    fs.writeFileSync(mdPath, mdLines.join('\n'));
    fs.writeFileSync(jsonPath, JSON.stringify({ startedAt, endedAt: new Date().toISOString(), tabName, sites, counts, issues }, null, 2) + '\n');

    setProgress(`5/5 Exporting ${counts.total} issue(s) to Sheet "${tabName}"`, counts.total);
    let sheetRes: Record<string, any> = { status: writeSheet ? (issues.length ? 'SKIPPED' : 'DONE') : 'SKIPPED', tabName, tabUrl: '', writtenCount: 0 };
    if (writeSheet && issues.length > 0) {
      sheetRes = await runPlaywrightCustomSheetTab({
        pacxRoot: pacxRoot!,
        runDir,
        tabName,
        cardTitle: `[PACX] Full Project Bug & Minor Issue Scan (${tabName.replace(/^minor issue\s*/i, '')})`,
        dataRows: rows,
        passCount: 0,
        failCount: counts.total,
        skipCount: 0,
        reportDir,
        summaryFileName: 'minor-issue-sheet.md',
        statusFile,
        allowAiFallback: false,
        mergeExisting: true,
        moveToEnd: true,
        ...opts,
      });
    } else if (statusFile) {
      fs.writeFileSync(statusFile, 'DONE\n');
    }

    const summary = {
      running: false,
      phase: 'DONE',
      startedAt,
      endedAt: new Date().toISOString(),
      sites,
      flowsMode: includeFlows ? flowsMode : 'skip',
      tabName,
      tabUrl: sheetRes.tabUrl || '',
      sheetStatus: sheetRes.status || 'DONE',
      sheetWrittenCount: sheetRes.writtenCount || 0,
      sheetAddedCount: sheetRes.addedCount ?? sheetRes.writtenCount ?? 0,
      counts,
      reportMdPath: mdPath,
      reportJsonPath: jsonPath,
      issues: issues.slice(0, 120),
      error: /^DONE$/i.test(String(sheetRes.status || '')) || /^SKIPPED$/i.test(String(sheetRes.status || '')) ? '' : String(sheetRes.status || ''),
    };
    writeJsonAtomic(stateFile, summary);
    queueFirestoreSync('qa_automation', 'minor-issue', summary, { runDir });
    queueFirestoreSync('qa_minor_history', `minor-${dateTag}`, { ...summary, dateTag }, { runDir });
    return summary;
  } catch (err) {
    const out = {
      running: false,
      phase: 'ERROR',
      startedAt,
      endedAt: new Date().toISOString(),
      sites,
      tabName,
      tabUrl: prev.tabUrl || '',
      sheetStatus: 'ERROR',
      counts: { total: 0, high: 0, medium: 0, low: 0 },
      issues: [],
      error: String(err?.message || err).slice(0, 300),
    };
    writeJsonAtomic(stateFile, out);
    throw err;
  }
}
