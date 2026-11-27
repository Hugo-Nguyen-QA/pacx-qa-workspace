/* global document */
/**
 * Zero-token Doc Change Scanner (`doc-scanner.mjs`):
 *  1. Reads BOTH `main` and `staging` git branches in `pi-ecom-system` (read-only: diffs, commits, CHANGELOG, routes).
 *  2. Crawls Live Staging Web (`Storefront` + `Admin Portal`, strictly read-only) via `withChromeSession`.
 *  3. Reads the Official Google Doc (`Platform Documentation - PacX`) outline & current sections via `fetchDocPlainText`.
 *  4. Matches changes against Doc headings and produces `state/doc-plan.json` checklist for Hugo to review, tick, and confirm before AI runs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseLinksMd, withChromeSession } from './browser.js';
import { fetchDocPlainText, parseDocOutlineAndSection, checkCsvAllPassed } from './doc-tools.js';

declare const document: any;

interface DomainDef {
  key: string;
  label: string;
  keywords: string[];
  docHints: string[];
  pathRx?: RegExp;
}

const IGNORE_FILE_RX = /^(storefront|portal|backend)\/(yarn\.lock|package-lock\.json)$|\.(lock|png|jpg|jpeg|svg|webp|woff2?|map|ico)$|\.test\.[jt]sx?$|\.spec\.[jt]sx?$/i;

const DOMAIN_TAXONOMY: DomainDef[] = [
  {
    key: 'auth-security',
    label: 'Xác thực, Đổi mật khẩu & Bảo mật phiên',
    keywords: ['auth', 'password', 'session', 'revoke', 'security', 'sign-in', 'login', 'refresh-token', 'otp', '2fa'],
    docHints: ['password', 'security', 'authentication', 'sign', 'login', 'session'],
    pathRx: /(auth|security|password|session|refresh-token|login|sign-in)/i,
  },
  {
    key: 'settings',
    label: 'Account Settings & Storefront Settings',
    keywords: ['settings', 'account settings', 'storefront settings', 'profile', 'customer/settings', 'business-verification'],
    docHints: ['setting', 'account', 'profile', 'storefront settings', 'verification'],
    pathRx: /(settings|profile|business-verification)/i,
  },
  {
    key: 'domain-renewal',
    label: 'Domain & Service Renewal / Auto-Renew',
    keywords: ['renewal', 'renew', 'domain', 'auto-renew', 'processing', 'expiry', 'customer-domains'],
    docHints: ['domain', 'renewal', 'auto-renew', 'smarter mail'],
    pathRx: /(domain|renewal|renew|customer-domains|customer-smarter-mails|customer-mobiles|customer-ssls|customer-products)/i,
  },
  {
    key: 'i18n-multilang',
    label: 'Đa ngôn ngữ (i18n) & Dịch nội dung Catalog / Portal',
    keywords: ['i18n', 'locale', 'translation', 'language', 'malay', 'thai', 'filipino', 'bahasa', 'multi-language'],
    docHints: ['multi-language', 'language', 'translation', 'localization'],
    pathRx: /(locales|i18n|translation|language)/i,
  },
  {
    key: 'orders-checkout',
    label: 'Đơn hàng, Thanh toán, Hóa đơn & Export Order',
    keywords: ['order', 'checkout', 'payment', 'invoice', 'refund', 'export', 'xinvoice', 'cart', 'min price'],
    docHints: ['order', 'checkout', 'payment', 'invoice', 'refund', 'export', 'xinvoice'],
    pathRx: /(order|checkout|cart|payment|invoice|refund|xinvoice)/i,
  },
  {
    key: 'multi-org-subuser',
    label: 'Multi-Org, Sub-users, Roles & Credit',
    keywords: ['corporation', 'organization', 'sub-user', 'subuser', 'role', 'credit', 'permission', 'account-manager'],
    docHints: ['organization', 'corporate', 'sub-user', 'role', 'credit', 'permission'],
    pathRx: /(corporation|organization|sub-user|role|credit|permission|account-manager|privileges)/i,
  },
  {
    key: 'banners-cms',
    label: 'Quản lý Banner & Nội dung CMS / SEO',
    keywords: ['banner', 'seo', 'metadata', 'homepage', 'landing-page', 'resource-library', 'article'],
    docHints: ['banner', 'cms', 'seo', 'homepage', 'landing'],
    pathRx: /(banner|seo|metadata|landing-page|article|resource-library|homepage)/i,
  },
  {
    key: 'tickets-support',
    label: 'Support Tickets & Thông báo / Email',
    keywords: ['ticket', 'support', 'enquiry', 'notification', 'email', 'alert'],
    docHints: ['ticket', 'support', 'enquiry', 'notification', 'email'],
    pathRx: /(ticket|enquiry|notification|email|contact-us)/i,
  },
  {
    key: 'catalog-products',
    label: 'Catalog Sản phẩm, eSIM, SSL, Email & Khuyến mãi',
    keywords: ['catalog', 'product', 'esim', 'e-sim', 'ssl', 'promotion', 'contract', 'plan', 'microsoft-365'],
    docHints: ['catalog', 'product', 'esim', 'ssl', 'promotion', 'plan', 'email', 'smartermail'],
    pathRx: /(catalog|product|esim|e-sims|ssl|promotion|plans|microsoft-365|business-software)/i,
  },
  {
    key: 'portal-admin-ops',
    label: 'Admin Portal, Analytics, Access Log & SAP/Import Jobs',
    keywords: ['portal', 'admin', 'analytics', 'access log', 'access-log', 'import', 'sap', 'dashboard', 'webhook'],
    docHints: ['admin', 'dashboard', 'analytics', 'access log', 'webhook', 'partner', 'crm'],
    pathRx: /(portal|analytics|access-log|import|sap|webhook|partner-api|admin)/i,
  },
];

function gitRun(repo: string, args: string[], timeout = 15000) {
  return execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    timeout,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
}

function refExists(repo: string, ref: string) {
  try {
    gitRun(repo, ['rev-parse', '--verify', '--quiet', ref], 5000);
    return true;
  } catch {
    return false;
  }
}

function parseCommitsWithFiles(raw: string) {
  const commits: Array<{ sha: string; date: string; subject: string; files: string[] }> = [];
  const blocks = String(raw || '').split('<<<COMMIT>>>').map((b) => b.trim()).filter(Boolean);
  for (const blk of blocks) {
    const lines = blk.split(/\r?\n/);
    const header = lines.shift() || '';
    const [sha, date, ...subjParts] = header.split('|||');
    const subject = subjParts.join('|||').trim();
    const files = lines.map((l) => l.trim()).filter(Boolean);
    if (!sha || !subject) continue;
    commits.push({ sha: sha.slice(0, 9), date: (date || '').slice(0, 10), subject, files });
  }
  return commits;
}

function fileToRoute(filePath: string) {
  const p = String(filePath || '').replace(/\\/g, '/');
  const sf = /^storefront\/src\/app\/(.+?)\/page\.[jt]sx?$/i.exec(p);
  if (sf) {
    const clean = '/' + sf[1].split('/').filter((seg) => !/^\(.*\)$/.test(seg)).join('/');
    return { area: 'Storefront', route: clean === '/' ? '/' : clean };
  }
  const pt = /^portal\/src\/pages\/(.+?)\.[jt]sx?$/i.exec(p);
  if (pt) return { area: 'Admin Portal', route: '/portal/' + pt[1].replace(/\/index$/i, '') };
  const be = /^backend\/src\/routes\/(.+?)\.[jt]s$/i.exec(p);
  if (be) return { area: 'Backend API', route: '/api/' + be[1] };
  return null;
}

function detectArea(filePath: string) {
  const p = String(filePath || '').replace(/\\/g, '/');
  if (p.startsWith('storefront/')) return 'Storefront';
  if (p.startsWith('portal/')) return 'Admin Portal';
  if (p.startsWith('backend/')) return 'Backend API';
  if (p.startsWith('shared/')) return 'Shared';
  return 'Repo';
}

function extractTaskIdsFromText(text: string) {
  const ids = new Set<string>();
  const s = String(text || '');
  for (const m of s.matchAll(/\bPACX-(\d{1,5})\b/gi)) ids.add(m[1]);
  for (const m of s.matchAll(/#(\d{2,5})\b/g)) ids.add(m[1]);
  return [...ids];
}

function classifyDomainForCommit(commit: { sha: string; date: string; subject: string; files: string[] }): DomainDef {
  const hay = `${commit.subject}\n${commit.files.join('\n')}`;
  let best: DomainDef | null = null;
  let bestScore = 0;
  for (const dom of DOMAIN_TAXONOMY) {
    let score = 0;
    for (const kw of dom.keywords) {
      if (commit.subject.toLowerCase().includes(kw)) score += 3;
    }
    for (const f of commit.files) {
      if (!IGNORE_FILE_RX.test(f) && dom.pathRx?.test(f)) score += 1;
    }
    if (score > bestScore) { bestScore = score; best = dom; }
  }
  if (best && bestScore >= 2) return best;
  const firstSrc = commit.files.find((f) => !IGNORE_FILE_RX.test(f));
  if (firstSrc) {
    for (const dom of DOMAIN_TAXONOMY) {
      if (dom.pathRx?.test(firstSrc)) return dom;
    }
  }
  return {
    key: 'general-updates',
    label: 'Cập nhật hệ thống & sửa lỗi khác',
    keywords: extractTokens(hay),
    docHints: [],
  };
}

function extractTokens(text: string) {
  return [...new Set(String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(/\s+/).filter((w) => w.length >= 3))];
}

function listTreeRoutes(repo: string, ref: string) {
  const out: { storefrontRoutes: string[]; portalPages: string[]; backendRoutes: string[] } = { storefrontRoutes: [], portalPages: [], backendRoutes: [] };
  try {
    const raw = gitRun(repo, ['ls-tree', '-r', '--name-only', ref, '--', 'storefront/src/app', 'portal/src/pages', 'backend/src/routes']);
    for (const f of raw.split(/\r?\n/)) {
      const r = fileToRoute(f.trim());
      if (!r) continue;
      if (r.area === 'Storefront' && !out.storefrontRoutes.includes(r.route)) out.storefrontRoutes.push(r.route);
      if (r.area === 'Admin Portal' && !out.portalPages.includes(r.route)) out.portalPages.push(r.route);
      if (r.area === 'Backend API' && !out.backendRoutes.includes(r.route)) out.backendRoutes.push(r.route);
    }
  } catch { /* partial repo layout */ }
  return out;
}

function readLatestDocChangeDate(pacxRoot: string | null) {
  if (!pacxRoot) return null;
  const draftsDir = path.join(pacxRoot, 'project', 'docs', 'drafts');
  if (!fs.existsSync(draftsDir)) return null;
  let newest: string | null = null;
  for (const f of fs.readdirSync(draftsDir)) {
    const m = /DOC-(\d{4})(\d{2})(\d{2})/i.exec(f);
    if (m) {
      const d = `${m[1]}-${m[2]}-${m[3]}`;
      if (!newest || d > newest) newest = d;
    }
  }
  return newest;
}

/**
 * Scans BOTH `main` and `staging` branches in read-only mode, extracts CHANGELOG diff,
 * route inventory, and clusters changed modules/features into clean Doc work candidates.
 */
export function scanGitBranches({
  sourceRepo,
  mainBranch = 'main',
  stagingBranch = 'staging',
  sinceDate = null,
  pacxRoot = null,
  fetchRemote = true,
}: {
  sourceRepo?: string;
  mainBranch?: string;
  stagingBranch?: string;
  sinceDate?: string | null;
  pacxRoot?: string | null;
  fetchRemote?: boolean;
} = {}) {
  if (!sourceRepo || !fs.existsSync(sourceRepo)) {
    throw new Error(`Source repository not found: ${sourceRepo}`);
  }
  let fetchError: string | null = null;
  if (fetchRemote) {
    try { gitRun(sourceRepo, ['fetch', 'origin', '--prune', '--quiet'], 12000); }
    catch (e) { fetchError = String(e.message || e).split(/\r?\n/)[0].slice(0, 160); }
  }

  const mainRef = refExists(sourceRepo, `origin/${mainBranch}`) ? `origin/${mainBranch}` : mainBranch;
  const stagingRef = refExists(sourceRepo, `origin/${stagingBranch}`) ? `origin/${stagingBranch}` : stagingBranch;
  if (!refExists(sourceRepo, mainRef) || !refExists(sourceRepo, stagingRef)) {
    throw new Error(`Cannot resolve git refs (${mainRef}, ${stagingRef}) in ${sourceRepo}`);
  }

  const effectiveSince = sinceDate || readLatestDocChangeDate(pacxRoot) || '2026-10-09';
  const fmt = '<<<COMMIT>>>%H|||%aI|||%s';

  const stagingRaw = gitRun(sourceRepo, ['log', `${mainRef}..${stagingRef}`, `--format=${fmt}`, '--name-only', '-n', '120']);
  const stagingCommits = parseCommitsWithFiles(stagingRaw);

  let mainRaw = '';
  try {
    mainRaw = gitRun(sourceRepo, ['log', mainRef, `--since=${effectiveSince}`, `--format=${fmt}`, '--name-only', '-n', '60']);
  } catch { /* ignore */ }
  const mainCommits = parseCommitsWithFiles(mainRaw);

  let changelogDiff = '';
  try {
    changelogDiff = gitRun(sourceRepo, ['diff', `${mainRef}..${stagingRef}`, '--', 'CHANGELOG.md']).slice(0, 4000);
  } catch { /* no changelog */ }

  let changelogMainHead = '';
  try {
    changelogMainHead = gitRun(sourceRepo, ['show', `${mainRef}:CHANGELOG.md`]).split(/\r?\n/).slice(0, 65).join('\n');
  } catch { /* no changelog */ }

  const sfInv = listTreeRoutes(sourceRepo, stagingRef);
  const mainInv = listTreeRoutes(sourceRepo, mainRef);
  const mainRouteSet = new Set([...mainInv.storefrontRoutes, ...mainInv.portalPages, ...mainInv.backendRoutes]);
  const stagingOnlyRoutes = [...sfInv.storefrontRoutes, ...sfInv.portalPages].filter((r) => !mainRouteSet.has(r));

  const clusterMap = new Map<string, any>();
  const ingestCommit = (commit: { sha: string; date: string; subject: string; files: string[] }, branchName: string) => {
    // Ignore pure chore/bump-only commits touching zero app files unless changelog/version meaningful
    const relevantFiles = commit.files.filter((f) => !IGNORE_FILE_RX.test(f));
    if (/^Merge pull request|^Merge branch/i.test(commit.subject) && relevantFiles.length === 0) return;

    const taskIds = extractTaskIdsFromText(commit.subject);
    const dom = classifyDomainForCommit(commit);
    if (dom.key === 'general-updates' && /^chore:/i.test(commit.subject) && relevantFiles.length === 0) return;

    // Group by domain key (preserving linked task IDs inside cluster) so 15 related commits become 1 clean Doc work item
    if (!clusterMap.has(dom.key)) {
      clusterMap.set(dom.key, {
        clusterKey: dom.key,
        label: dom.label,
        docHints: dom.docHints || [],
        keywords: [...(dom.keywords || [])],
        taskIds: new Set(),
        commitsStaging: [],
        commitsMain: [],
        areas: new Set(),
        routes: new Set(),
        files: new Set(),
      });
    }
    const cl = clusterMap.get(dom.key);
    for (const id of taskIds) cl.taskIds.add(id);
    const list = branchName === 'staging' ? cl.commitsStaging : cl.commitsMain;
    if (!list.some((x) => x.sha === commit.sha)) list.push({ sha: commit.sha, date: commit.date, subject: commit.subject });
    for (const f of relevantFiles) {
      cl.files.add(f);
      cl.areas.add(detectArea(f));
      const r = fileToRoute(f);
      if (r) cl.routes.add(r.route);
    }
  };

  for (const c of stagingCommits) ingestCommit(c, 'staging');
  for (const c of mainCommits) ingestCommit(c, 'main');

  const clusters = [...clusterMap.values()].map((c) => ({
    clusterKey: c.clusterKey,
    label: c.label,
    docHints: c.docHints,
    keywords: c.keywords,
    taskIds: [...c.taskIds],
    branchScope: c.commitsStaging.length && c.commitsMain.length
      ? 'staging + main'
      : c.commitsStaging.length
        ? 'staging ahead of main'
        : 'main (post-last-doc)',
    commitsStaging: c.commitsStaging.slice(0, 12),
    commitsMain: c.commitsMain.slice(0, 12),
    areas: [...c.areas],
    routes: [...c.routes].slice(0, 20),
    files: [...c.files].slice(0, 25),
    totalFiles: c.files.size,
  })).sort((a, b) => (b.commitsStaging.length * 3 + b.commitsMain.length) - (a.commitsStaging.length * 3 + a.commitsMain.length));

  return {
    scannedAt: new Date().toISOString(),
    sourceRepo,
    mainRef,
    stagingRef,
    sinceDate: effectiveSince,
    fetchError,
    aheadCount: stagingCommits.length,
    mainRecentCount: mainCommits.length,
    changelogDiff,
    changelogMainHead,
    inventory: {
      ...sfInv,
      stagingOnlyRoutes,
    },
    clusters,
  };
}

/** Reads staging URLs for the given site from `config/staging-matrix.md`. */
export function parseStagingMatrix(pacxRoot: string, site = 'SG') {
  const p = path.join(pacxRoot, 'config', 'staging-matrix.md');
  const txt = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  const target = String(site || 'SG').toUpperCase();
  for (const line of txt.split(/\r?\n/)) {
    if (!line.startsWith('|')) continue;
    const cols = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cols[0]?.toUpperCase() === target && /^https?:\/\//i.test(cols[1] || '')) {
      return {
        site: target,
        storefrontUrl: cols[1].replace(/\/$/, '') + (target === 'SG' && !cols[1].includes('/pacx') ? '/pacx/' : '/'),
        portalUrl: (cols[2] || '').trim(),
      };
    }
  }
  return {
    site: 'SG',
    storefrontUrl: 'https://www.sg.net/pacx/',
    portalUrl: 'https://portal.sg.net/',
  };
}

async function inspectStagingSite(page: any, baseUrl: string, extraPaths: string[] = []) {
  const result: Record<string, any> = { url: baseUrl, reachable: false, needsLogin: false, title: '', headings: [], menus: [], pages: [], error: null };
  if (!baseUrl) return result;
  try {
    const resp = await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForTimeout(1500);
    result.reachable = Boolean(resp && resp.status() < 500);
    const curUrl = page.url();
    result.finalUrl = curUrl;
    result.needsLogin = /auth|sign-in|login/i.test(curUrl);
    const snap = await page.evaluate(() => {
      const title = document.title || '';
      const headings = [...document.querySelectorAll('h1, h2')].map((h) => (h.textContent || '').trim()).filter(Boolean).slice(0, 12);
      const links = [...document.querySelectorAll('nav a, aside a, header a, [role="navigation"] a, [role="menuitem"]')]
        .map((a) => ({ text: (a.textContent || '').replace(/\s+/g, ' ').trim(), href: a.getAttribute('href') || '' }))
        .filter((x) => x.text && x.text.length <= 60);
      const seen = new Set();
      const menus: Array<{ text: string; href: string }> = [];
      for (const l of links) {
        const k = `${l.text}|${l.href}`;
        if (!seen.has(k)) { seen.add(k); menus.push(l); }
      }
      return { title, headings, menus: menus.slice(0, 50) };
    });
    result.title = snap.title;
    result.headings = snap.headings;
    result.menus = snap.menus;

    const origin = new URL(baseUrl).origin;
    for (const rel of extraPaths.slice(0, 6)) {
      try {
        const targetUrl = rel.startsWith('http') ? rel : `${origin}${rel.startsWith('/') ? rel : '/' + rel}`;
        const r = await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 12000 });
        await page.waitForTimeout(600);
        const st = r ? r.status() : 0;
        const pinfo = await page.evaluate(() => ({
          title: document.title || '',
          h1: (document.querySelector('h1, h2')?.textContent || '').trim(),
        }));
        result.pages.push({
          path: rel,
          url: page.url(),
          status: st,
          ok: st >= 200 && st < 400 && !/404|not found/i.test(pinfo.title + ' ' + pinfo.h1),
          title: pinfo.title,
          h1: pinfo.h1,
          redirectedToLogin: /auth|sign-in|login/i.test(page.url()),
        });
      } catch (e) {
        result.pages.push({ path: rel, ok: false, status: 0, error: String(e.message || e).slice(0, 120) });
      }
    }
  } catch (err) {
    result.error = String(err?.message || err).split(/\r?\n/)[0].slice(0, 180);
  }
  return result;
}

/**
 * Crawls live Staging Storefront + Admin Portal (strictly read-only, 0 AI tokens)
 * to discover live menus, page titles, headings, and verify changed routes.
 */
export async function scanStagingWeb({ pacxRoot, site = 'SG', routes = [], ...opts }: { pacxRoot: string; site?: string; routes?: string[]; [key: string]: any }) {
  const urls = parseStagingMatrix(pacxRoot, site);
  const sfPaths = routes.filter((r) => r.startsWith('/') && !r.startsWith('/portal/') && !r.startsWith('/api/')).slice(0, 6);
  const ptPaths = routes.filter((r) => r.startsWith('/portal/')).map((r) => r.replace(/^\/portal/, '')).slice(0, 4);

  try {
    return await withChromeSession({ pacxRoot, ...opts }, async (page: any) => {
      const storefront = await inspectStagingSite(page, urls.storefrontUrl, sfPaths);
      const portal = await inspectStagingSite(page, urls.portalUrl, ptPaths);
      return {
        site: urls.site,
        checkedAt: new Date().toISOString(),
        reachable: Boolean(storefront.reachable || portal.reachable),
        storefront,
        portal,
        warning: (!storefront.reachable && !portal.reachable)
          ? (storefront.error || portal.error || 'Staging unreachable (check VPN)')
          : null,
      };
    });
  } catch (err) {
    return {
      site: urls.site,
      checkedAt: new Date().toISOString(),
      reachable: false,
      storefront: { url: urls.storefrontUrl, reachable: false, menus: [], pages: [] },
      portal: { url: urls.portalUrl, reachable: false, menus: [], pages: [] },
      warning: String(err?.message || err).split(/\r?\n/)[0].slice(0, 200),
    };
  }
}

/** Fetches the official live Google Doc plain text using `withChromeSession` (`0` tokens). */
export async function fetchLiveDocText({ pacxRoot, ...opts }: { pacxRoot: string; [key: string]: any }) {
  const links = parseLinksMd(pacxRoot);
  if (!links.docId) return { ok: false, docUrl: '', text: '', error: 'Google Doc URL missing in config/links.md' };
  try {
    const res = await withChromeSession({ pacxRoot, ...opts }, async (page: any) => {
      return fetchDocPlainText(page, links.docId, links.docUrl);
    });
    return { ok: true, docUrl: links.docUrl, docId: links.docId, source: res.source, text: res.text || '', error: null };
  } catch (err) {
    return {
      ok: false,
      docUrl: links.docUrl,
      docId: links.docId,
      text: '',
      error: String(err?.message || err).split(/\r?\n/)[0].slice(0, 200),
    };
  }
}

function matchDocHeading(cluster: any, headings: any[]) {
  const hints = [...(cluster.docHints || []), ...(cluster.keywords || []), cluster.label].map((x) => String(x).toLowerCase());
  const hintTokens = new Set<string>();
  for (const h of hints) for (const w of extractTokens(h)) hintTokens.add(w);

  let best: any = null;
  let bestIdx = -1;
  let bestScore = 0;
  headings.forEach((hd, idx) => {
    const low = hd.full.toLowerCase();
    let score = 0;
    for (const h of cluster.docHints || []) {
      if (low.includes(h.toLowerCase())) score += 4;
    }
    for (const tok of hintTokens) {
      if (tok.length >= 4 && low.includes(tok)) score += 1;
    }
    if (score > bestScore) { bestScore = score; best = hd; bestIdx = idx; }
  });

  if (!best || bestScore < 2) return { targetHeading: null, nextHeading: null, matchedScore: 0 };
  const depth = best.num.split('.').length;
  let nextHeading: any = null;
  for (let i = bestIdx + 1; i < headings.length; i++) {
    if (headings[i].num.split('.').length <= depth) {
      nextHeading = headings[i];
      break;
    }
  }
  return { targetHeading: best, nextHeading, matchedScore: bestScore };
}

function inspectCsvInfo(pacxRoot: string | null, taskIds: string[] = []) {
  if (!pacxRoot || !taskIds.length) return { linkedTaskId: null, csvOk: null, summary: 'Chưa gắn task CSV' };
  for (const id of taskIds) {
    const csvPath = path.join(pacxRoot, 'project', 'test-cases', `${id}.csv`);
    if (fs.existsSync(csvPath)) {
      const c = checkCsvAllPassed(fs.readFileSync(csvPath, 'utf8'));
      return {
        linkedTaskId: id,
        csvOk: c.ok,
        total: c.total || 0,
        summary: c.ok ? `#${id}: ${c.total}/${c.total} Pass` : `#${id}: ${c.reason}`,
      };
    }
  }
  return { linkedTaskId: taskIds[0], csvOk: false, summary: `#${taskIds[0]}: chưa có CSV (AI xác minh từ source + Staging, ghi điểm cần check ở bảng tick)` };
}

function findMatchingStagingEvidence(cluster: any, stagingCrawl: any) {
  if (!stagingCrawl) return { reachable: false, matchedMenus: [], matchedPages: [] };
  const allMenus = [
    ...(stagingCrawl.storefront?.menus || []).map((m: any) => ({ side: 'Storefront', ...(typeof m === 'string' ? { text: m, href: '' } : m) })),
    ...(stagingCrawl.portal?.menus || []).map((m: any) => ({ side: 'Admin Portal', ...(typeof m === 'string' ? { text: m, href: '' } : m) })),
  ];
  const allPages = [
    ...(stagingCrawl.storefront?.pages || []).map((p: any) => ({ side: 'Storefront', ...p })),
    ...(stagingCrawl.portal?.pages || []).map((p: any) => ({ side: 'Admin Portal', ...p })),
  ];
  const toks = new Set<string>([...(cluster.docHints || []), ...(cluster.keywords || []), ...cluster.routes.flatMap((r: string) => extractTokens(r))]);

  const matchedMenus = allMenus.filter((m) => {
    const low = `${m.text} ${m.href}`.toLowerCase();
    return [...toks].some((t) => t.length >= 4 && low.includes(t));
  }).slice(0, 8);

  const matchedPages = allPages.filter((p) => {
    const low = `${p.path} ${p.title || ''} ${p.h1 || ''}`.toLowerCase();
    return cluster.routes.some((r: string) => p.path && p.path.includes(r)) || [...toks].some((t) => t.length >= 4 && low.includes(t));
  }).slice(0, 8);

  return {
    reachable: Boolean(stagingCrawl.reachable),
    matchedMenus,
    matchedPages,
  };
}

/** Builds structured `doc-plan` checklist from git (`main` & `staging`), live Staging web crawl, and live Doc outline. */
export function buildDocChecklist({ gitScan, stagingCrawl = null, docText = '', docUrl = '', docError = null, pacxRoot = null }: { gitScan: any; stagingCrawl?: any; docText?: string; docUrl?: string; docError?: string | null; pacxRoot?: string | null }) {
  const parsedDoc = parseDocOutlineAndSection(docText || '', '');
  const docLines = String(docText || '').split(/\r?\n/);

  const items: any[] = gitScan.clusters.map((cl: any) => {
    const { targetHeading, nextHeading } = matchDocHeading(cl, parsedDoc.headings);
    let docExcerpt = '';
    if (targetHeading) {
      const endLine = nextHeading ? Math.min(docLines.length, nextHeading.lineIdx) : Math.min(docLines.length, targetHeading.lineIdx + 14);
      docExcerpt = docLines.slice(targetHeading.lineIdx, Math.min(endLine, targetHeading.lineIdx + 12)).join('\n').trim().slice(0, 600);
    }

    const allSubjects = [...cl.commitsStaging, ...cl.commitsMain].map((c) => c.subject).join(' | ');
    const hasRemovalOrRename = /\b(drop|remove|rename|glossary|fix)\b/i.test(allSubjects);
    const changeType = !targetHeading
      ? 'ADD_SECTION'
      : hasRemovalOrRename
        ? 'FIX_MISMATCH'
        : 'UPDATE_SECTION';

    const stagingEvidence = findMatchingStagingEvidence(cl, stagingCrawl);
    const csvInfo = inspectCsvInfo(pacxRoot, cl.taskIds);
    const primaryTask = cl.taskIds[0] || '';
    const titlePrefix = primaryTask ? `#${primaryTask} · ` : '';

    const sourceSummary = [
      `Branch scope: ${cl.branchScope}`,
      `Areas: ${cl.areas.join(', ') || '-'}`,
      cl.commitsStaging.length ? `Staging commits (${cl.commitsStaging.length}):\n${cl.commitsStaging.map((c) => `- ${c.sha} (${c.date}): ${c.subject}`).join('\n')}` : '',
      cl.commitsMain.length ? `Main recent commits (${cl.commitsMain.length}):\n${cl.commitsMain.map((c) => `- ${c.sha} (${c.date}): ${c.subject}`).join('\n')}` : '',
      cl.routes.length ? `Routes/Endpoints: ${cl.routes.join(', ')}` : '',
      cl.files.length ? `Sample files (${cl.totalFiles} total): ${cl.files.slice(0, 10).join(', ')}` : '',
    ].filter(Boolean).join('\n');

    const stagingSummary = stagingEvidence.reachable
      ? [
          `Site ${stagingCrawl?.site || 'SG'} (${stagingCrawl?.storefront?.url || ''} / ${stagingCrawl?.portal?.url || ''})`,
          stagingEvidence.matchedMenus.length ? `Menus found: ${stagingEvidence.matchedMenus.map((m) => `[${m.side}] ${m.text}`).join(', ')}` : '',
          stagingEvidence.matchedPages.length ? `Checked pages:\n${stagingEvidence.matchedPages.map((p) => `- ${p.path} -> HTTP ${p.status || '?'} (${p.title || p.h1 || (p.redirectedToLogin ? 'login required' : 'checked')})`).join('\n')}` : '',
        ].filter(Boolean).join('\n')
      : `Staging web crawl warning: ${stagingCrawl?.warning || 'Not crawled / check VPN'}`;

    return {
      id: `doc:${cl.clusterKey}`,
      clusterKey: cl.clusterKey,
      checked: cl.commitsStaging.length > 0 || cl.taskIds.length > 0,
      title: `${titlePrefix}${cl.label}`,
      changeType,
      docSection: targetHeading ? targetHeading.full : `[MỤC MỚI ĐỀ XUẤT] ${cl.label}`,
      nextHeading: nextHeading ? nextHeading.full : '',
      docExcerpt: docExcerpt || (docText ? 'Chưa tìm thấy mục tương ứng trong mục lục Google Doc hiện tại.' : 'Chưa đọc được Google Doc (kiểm tra đăng nhập Chrome Google Docs).'),
      branchScope: cl.branchScope,
      areas: cl.areas,
      taskIds: cl.taskIds,
      linkedTaskId: csvInfo.linkedTaskId,
      csvSummary: csvInfo.summary,
      csvAllPass: csvInfo.csvOk,
      commitsStaging: cl.commitsStaging,
      commitsMain: cl.commitsMain,
      routes: cl.routes,
      files: cl.files,
      totalFiles: cl.totalFiles,
      stagingEvidence,
      sourceSummary,
      stagingSummary,
      note: '',
      status: 'PENDING_CONFIRM',
      lastReport: null,
      lastChangeRecord: null,
      lastDraft: null,
      newVersion: null,
      aiModel: null,
      lastError: null,
      updatedAt: gitScan.scannedAt,
    };
  });

  // Also flag live Staging menu items that do not appear in the live Google Doc outline at all
  if (stagingCrawl?.reachable && parsedDoc.headings.length) {
    const docAllTextLow = parsedDoc.headings.map((h) => h.full.toLowerCase()).join(' \n ');
    const coveredRoutes = new Set(items.flatMap((it) => it.routes.map((r) => r.toLowerCase())));
    const novelMenus = [...(stagingCrawl.storefront?.menus || []), ...(stagingCrawl.portal?.menus || [])]
      .filter((m) => m.href && m.text && m.text.length >= 4 && !/login|sign|home|english|language/i.test(m.text))
      .filter((m) => {
        const toks = extractTokens(m.text);
        const inDoc = toks.some((t) => t.length >= 4 && docAllTextLow.includes(t));
        const inItems = [...coveredRoutes].some((r) => r.includes(String(m.href).toLowerCase()));
        return !inDoc && !inItems;
      })
      .slice(0, 3);
    for (const m of novelMenus) {
      const slug = extractTokens(m.text).join('-') || 'menu';
      items.push({
        id: `doc:staging-menu:${slug}`,
        clusterKey: `staging-menu-${slug}`,
        checked: false,
        title: `Menu trên Staging chưa thấy trong mục lục Doc: ${m.text} (${m.href})`,
        changeType: 'ADD_SECTION',
        docSection: `[MỤC MỚI ĐỀ XUẤT] ${m.text}`,
        nextHeading: '',
        docExcerpt: 'Phát hiện từ menu Staging trực tiếp; chưa khớp heading nào trong Google Doc.',
        branchScope: 'staging web',
        areas: ['Staging Web'],
        taskIds: [],
        linkedTaskId: null,
        csvSummary: 'Phát hiện trực tiếp từ Staging',
        csvAllPass: null,
        commitsStaging: [],
        commitsMain: [],
        routes: [m.href],
        files: [],
        totalFiles: 0,
        stagingEvidence: { reachable: true, matchedMenus: [m], matchedPages: [] },
        sourceSummary: `Live Staging navigation link: ${m.text} (${m.href})`,
        stagingSummary: `Observed menu "${m.text}" -> ${m.href}`,
        note: '',
        status: 'PENDING_CONFIRM',
        lastReport: null,
        lastChangeRecord: null,
        lastDraft: null,
        newVersion: null,
        aiModel: null,
        lastError: null,
        updatedAt: stagingCrawl.checkedAt,
      });
    }
  }

  return {
    scannedAt: new Date().toISOString(),
    scanning: false,
    batchRunning: false,
    docMeta: {
      docUrl,
      docReadable: Boolean(docText),
      docError: docError || null,
      latestVersion: parsedDoc.latestVersion || '',
      headingCount: parsedDoc.headings.length,
      headings: parsedDoc.headings.map((h) => h.full),
    },
    scanMeta: {
      mainRef: gitScan.mainRef,
      stagingRef: gitScan.stagingRef,
      sinceDate: gitScan.sinceDate,
      fetchError: gitScan.fetchError,
      aheadCount: gitScan.aheadCount,
      mainRecentCount: gitScan.mainRecentCount,
      stagingSite: stagingCrawl?.site || 'SG',
      stagingReachable: Boolean(stagingCrawl?.reachable),
      stagingWarning: stagingCrawl?.warning || null,
      storefrontUrl: stagingCrawl?.storefront?.url || '',
      portalUrl: stagingCrawl?.portal?.url || '',
      storefrontNeedsLogin: Boolean(stagingCrawl?.storefront?.needsLogin),
      portalNeedsLogin: Boolean(stagingCrawl?.portal?.needsLogin),
      storefrontRouteCount: gitScan.inventory?.storefrontRoutes?.length || 0,
      portalPageCount: gitScan.inventory?.portalPages?.length || 0,
      backendRouteCount: gitScan.inventory?.backendRoutes?.length || 0,
    },
    items,
  };
}

/** Merges a fresh scan with prior Hugo choices (`checked`, `docSection`, `note`, `custom`, `DONE` history). */
export function mergeDocPlanState(prevPlan: any, nextPlan: any) {
  const prevById = new Map<string, any>((prevPlan?.items || []).map((x: any) => [x.id, x]));
  const mergedItems = (nextPlan.items || []).map((item: any) => {
    const old = prevById.get(item.id);
    if (!old) return item;
    const keepDone = old.status === 'DONE' || old.status === 'RUNNING' || old.status === 'QUEUED';
    return {
      ...item,
      checked: typeof old.checked === 'boolean' ? old.checked : item.checked,
      docSection: String(old.docSection || item.docSection || '').replace(/\s{2,}\d+$/, '').trim(),
      editMode: old.editMode === 'replace' ? 'replace' : (old.editMode === 'merge' ? 'merge' : item.editMode),
      aiSpec: old.aiSpec || item.aiSpec || '',
      followups: Array.isArray(old.followups) ? old.followups : item.followups,
      note: old.note || '',
      status: keepDone ? old.status : (old.status === 'CONFIRMED' ? 'CONFIRMED' : item.status),
      lastReport: old.lastReport || item.lastReport,
      lastChangeRecord: old.lastChangeRecord || item.lastChangeRecord,
      lastDraft: old.lastDraft || item.lastDraft,
      newVersion: old.newVersion || item.newVersion,
      aiModel: old.aiModel || item.aiModel,
      lastError: old.lastError || null,
    };
  });

  // Preserve custom Hugo-added items
  for (const old of prevPlan?.items || []) {
    if (old.custom && !mergedItems.some((x: any) => x.id === old.id)) {
      mergedItems.push(old);
    }
  }

  return {
    ...nextPlan,
    batchRunning: Boolean(prevPlan?.batchRunning),
    batchPid: prevPlan?.batchPid || null,
    items: mergedItems,
  };
}

/** End-to-end 0-token Doc scanner (`main` + `staging` git code + Staging web + live Google Doc). */
export async function runFullDocScan({ pacxRoot, runDir, sourceRepo, site = 'SG', fetchRemote = true, ...opts }: { pacxRoot: string; runDir: string; sourceRepo: string; site?: string; fetchRemote?: boolean; [key: string]: any }) {
  const planFile = path.join(runDir, 'state', 'doc-plan.json');
  const prev = fs.existsSync(planFile) ? JSON.parse(fs.readFileSync(planFile, 'utf8')) : null;

  const gitScan = scanGitBranches({ sourceRepo, pacxRoot, fetchRemote });
  const candidateRoutes: string[] = [...new Set([
    ...gitScan.clusters.flatMap((c) => c.routes),
    ...(gitScan.inventory?.stagingOnlyRoutes || []),
  ])];

  const docRes = await fetchLiveDocText({ pacxRoot, ...opts });
  const stagingCrawl = await scanStagingWeb({ pacxRoot, site, routes: candidateRoutes, ...opts });

  const snapFile = path.join(runDir, 'state', 'doc-staging-snapshot.json');
  fs.mkdirSync(path.dirname(snapFile), { recursive: true });
  fs.writeFileSync(snapFile, JSON.stringify({ gitScan: { ...gitScan, changelogDiff: undefined }, stagingCrawl }, null, 2) + '\n');

  const rawPlan = buildDocChecklist({
    gitScan,
    stagingCrawl,
    docText: docRes.text,
    docUrl: docRes.docUrl,
    docError: docRes.error,
    pacxRoot,
  });
  const finalPlan = mergeDocPlanState(prev, rawPlan);
  finalPlan.scanning = false;
  fs.writeFileSync(planFile, JSON.stringify(finalPlan, null, 2) + '\n');
  return finalPlan;
}
