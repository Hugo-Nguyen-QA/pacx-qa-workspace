/**
 * Shared Playwright loader & Chrome PACX-QA session connector (0 AI tokens).
 *
 * Connection priority for authenticated pages (Trello, Google Sheets, Google Drive):
 *  1. Existing live bridge endpoint (PACX_LIVE_ENDPOINT or outputs/reports/_workspace/pw-live-endpoint.txt)
 *  2. Dedicated PACX Chrome HTTP CDP (http://127.0.0.1:9222/json/version)
 *  3. Running Chrome Profile (DevToolsActivePort WebSocket CDP)
 *  4. Local persistent Playwright profile (state/pw-profiles/chrome-qa)
 *
 * Only tabs opened by this helper are closed on exit; Hugo's running Chrome and existing tabs are never closed.
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);
let cachedDesktopName: string | null | undefined;

/** Returns the Windows Desktop name (`'Default'`, `'exebox-...'`, or null on non-Windows) once per process. */
export async function getWindowsDesktopName() {
  if (cachedDesktopName !== undefined) return cachedDesktopName;
  if (process.platform !== 'win32') { cachedDesktopName = null; return null; }
  try {
    const psScript = [
      "Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;using System.Text;public class PacxDesk{[DllImport(\"user32.dll\")]public static extern IntPtr GetThreadDesktop(int id);[DllImport(\"kernel32.dll\")]public static extern int GetCurrentThreadId();[DllImport(\"user32.dll\",CharSet=CharSet.Unicode)]public static extern bool GetUserObjectInformation(IntPtr h,int idx,StringBuilder sb,int len,out int need);}'",
      '$sb=New-Object System.Text.StringBuilder 256;$n=0;[void][PacxDesk]::GetUserObjectInformation([PacxDesk]::GetThreadDesktop([PacxDesk]::GetCurrentThreadId()),2,$sb,256,[ref]$n);$sb.ToString()',
    ].join(';');
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-Command', psScript], { timeout: 3000, windowsHide: true });
    cachedDesktopName = String(stdout || '').trim() || null;
  } catch {
    cachedDesktopName = null;
  }
  return cachedDesktopName;
}

/** Resolves the Playwright API from local workspace, pacx-auth-bot, or PACX qa-repo without adding runtime deps. */
export function loadPlaywright(opts: Record<string, any> = {}) {
  const pacxRoot = opts.pacxRoot || process.env.PACX_BOT_ROOT || 'S:\\JOB\\PACX\\PACX';
  const authRoot = opts.authBotRoot || process.env.PACX_BOT_AUTHBOT || 'S:\\work-space\\pacx-auth-bot';
  const candidates = [
    'playwright',
    path.join(authRoot, 'node_modules', 'playwright', 'index.js'),
    path.join(pacxRoot, 'tools', 'pipeline', 'qa-repo', 'node_modules', 'playwright', 'index.js'),
    path.join(pacxRoot, 'tools', 'pipeline', 'qa-repo', 'node_modules', '@playwright', 'test', 'index.js'),
  ];
  for (const id of candidates) {
    try {
      if (path.isAbsolute(id) && !fs.existsSync(id)) continue;
      const mod = require(id);
      if (mod?.chromium) return mod;
    } catch { /* try next candidate */ }
  }
  throw new Error('Playwright package not found (checked workspace, pacx-auth-bot, and PACX qa-repo)');
}

/** Reads canonical Trello/Sheet/Drive/Doc URLs and IDs from config/links.md. */
export function parseLinksMd(pacxRoot: string) {
  const p = path.join(pacxRoot, 'config', 'links.md');
  const txt = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  const sheetUrl = (txt.match(/https:\/\/docs\.google\.com\/spreadsheets\/d\/[a-zA-Z0-9_-]+[^\s|)]*/) || [])[0]
    || 'https://docs.google.com/spreadsheets/d/1Gyc2I11pLlBueMWDQJXPc4XV4X2WMUvaCbig7b5dCyI/edit';
  const sheetId = (sheetUrl.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/) || [])[1] || '';
  const driveUrl = (txt.match(/https:\/\/drive\.google\.com\/drive\/folders\/[a-zA-Z0-9_-]+[^\s|)]*/) || [])[0]
    || 'https://drive.google.com/drive/folders/17tNoP8W4wH7m3Q0n_f5WNSP51La9HvzT';
  const driveFolderId = (driveUrl.match(/\/folders\/([a-zA-Z0-9_-]+)/) || [])[1] || '';
  const docUrl = (txt.match(/https:\/\/docs\.google\.com\/document\/d\/[a-zA-Z0-9_-]+[^\s|)]*/) || [])[0]
    || 'https://docs.google.com/document/d/1ViezKHPESvq9a6rLyLbIofd89FOz-fR2syttXb0b7nE/edit';
  const docId = (docUrl.match(/\/document\/d\/([a-zA-Z0-9_-]+)/) || [])[1] || '';
  const trelloUrl = (txt.match(/https:\/\/trello\.com\/b\/[a-zA-Z0-9_-]+[^\s|)]*/) || [])[0]
    || 'https://trello.com/b/68dddce6e771b5db77c3ec68';
  const trelloBoardId = (trelloUrl.match(/trello\.com\/b\/([a-zA-Z0-9_-]+)/) || [])[1] || '';
  return { sheetUrl, sheetId, driveUrl, driveFolderId, docUrl, docId, trelloUrl, trelloBoardId };
}

export function tcpPortOpen(port: number | string, host = '127.0.0.1', timeoutMs = 800): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect(Number(port), host);
    let settled = false;
    const done = (v: boolean) => {
      if (settled) return;
      settled = true;
      try { s.destroy(); } catch {}
      resolve(v);
    };
    s.setTimeout(timeoutMs);
    s.on('connect', () => done(true));
    s.on('timeout', () => done(false));
    s.on('error', () => done(false));
  });
}

/** Finds a live Chrome CDP / Playwright endpoint on this PC, or returns null. */
export async function findChromeCdpEndpoint(pacxRoot?: string) {
  const envEp = process.env.PACX_LIVE_ENDPOINT || process.env.PACX_CDP_URL;
  if (envEp) {
    if (/^ws/i.test(envEp) && !envEp.includes('/devtools/browser/')) return { type: 'connect', url: envEp };
    return { type: 'cdp', url: envEp };
  }

  if (pacxRoot) {
    const bridgeFile = path.join(pacxRoot, 'outputs', 'reports', '_workspace', 'pw-live-endpoint.txt');
    if (fs.existsSync(bridgeFile)) {
      const ep = fs.readFileSync(bridgeFile, 'utf8').trim();
      const m = /^wss?:\/\/([^:/]+):(\d+)/.exec(ep);
      if (m && (await tcpPortOpen(Number(m[2]), m[1]))) return { type: 'connect', url: ep };
    }
  }

  try {
    const r = await fetch('http://127.0.0.1:9222/json/version', { signal: AbortSignal.timeout(800) });
    if (r.ok) return { type: 'cdp', url: 'http://127.0.0.1:9222' };
  } catch { /* not dedicated CDP HTTP */ }

  const localAppData = process.env.LOCALAPPDATA || '';
  const portFiles = [
    path.join(localAppData, 'Google', 'Chrome', 'User Data', 'DevToolsActivePort'),
    path.join(localAppData, 'PACX-QA-Chrome', 'DevToolsActivePort'),
  ];
  for (const pf of portFiles) {
    if (!localAppData || !fs.existsSync(pf)) continue;
    try {
      const [port, wsPath] = fs.readFileSync(pf, 'utf8').split(/\r?\n/).map((x) => x.trim());
      if (port && wsPath && (await tcpPortOpen(Number(port)))) {
        return { type: 'cdp', url: `ws://127.0.0.1:${port}${wsPath}` };
      }
    } catch { /* ignore stale file */ }
  }
  return null;
}

/** Picks the Chrome context most likely to hold Hugo's PACX-QA / Trello / Google session. */
function pickBestContext(browser: any) {
  const ctxs = browser.contexts();
  if (!ctxs.length) return null;
  if (ctxs.length === 1) return ctxs[0];
  const scored = ctxs.map((ctx: any) => {
    const urls: string[] = ctx.pages().map((p: any) => { try { return p.url(); } catch { return ''; } });
    const score = urls.reduce((acc: number, u: string) => {
      if (/trello\.com|docs\.google\.com|drive\.google\.com|\.sg\.net/i.test(u)) return acc + 10;
      return acc + 1;
    }, 0);
    return { ctx, score };
  }).sort((a: any, b: any) => b.score - a.score);
  return scored[0].ctx;
}

const cdpCache: { url: string | null; browser: any } = { url: null, browser: null };

export async function closeCachedCdp() {
  if (cdpCache.browser) {
    try { await cdpCache.browser.close(); } catch {}
    cdpCache.browser = null;
    cdpCache.url = null;
  }
}

async function connectCdpCached(pw: any, url: string, timeoutMs: number, reuse = true) {
  if (reuse && cdpCache.browser && cdpCache.url === url && cdpCache.browser.isConnected()) {
    return { browser: cdpCache.browser, cached: true };
  }
  const browser = await pw.chromium.connectOverCDP(url, { timeout: timeoutMs });
  if (reuse) {
    cdpCache.url = url;
    cdpCache.browser = browser;
    browser.on('disconnected', () => {
      if (cdpCache.browser === browser) { cdpCache.browser = null; cdpCache.url = null; }
    });
  }
  return { browser, cached: false };
}

/** Resolves the fallback persistent profile dir, preferring PACX-QA-Chrome when already created. */
export function resolveFallbackChromeProfileDirs(opts: Record<string, any> = {}) {
  if (opts.profileDir) return [opts.profileDir];
  const dirs: string[] = [];
  if (process.env.LOCALAPPDATA) {
    const pacxChrome = path.join(process.env.LOCALAPPDATA, 'PACX-QA-Chrome');
    if (fs.existsSync(pacxChrome)) dirs.push(pacxChrome);
  }
  dirs.push(path.resolve(opts.runDir || process.cwd(), 'state', 'pw-profiles', 'chrome-qa'));
  return [...new Set(dirs)];
}

/** Runs `fn(page, ctx, { mode })` using an authenticated Chrome PACX-QA session (or persistent profile fallback). */
async function launchWithProfileFallback(pw: any, profileDirs: string[], opts: Record<string, any>) {
  let lastErr: any;
  for (const dir of profileDirs) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      return await pw.chromium.launchPersistentContext(dir, {
        channel: 'chrome',
        headless: opts.headless ?? true,
        viewport: { width: 1440, height: 900 },
      });
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

export async function withChromeSession(opts: any, fn?: any) {
  if (typeof opts === 'function') { fn = opts; opts = {}; }
  const pw = loadPlaywright(opts);
  const ep = opts.forcePersistent ? null : await findChromeCdpEndpoint(opts.pacxRoot);
  const openedPages: any[] = [];

  if (ep) {
    let browser: any;
    let cached = false;
    try {
      if (ep.type === 'connect') {
        browser = await pw.chromium.connect(ep.url, { timeout: opts.connectTimeoutMs || 15000 });
      } else {
        const res = await connectCdpCached(pw, ep.url, opts.connectTimeoutMs || 15000, opts.reuseCdp !== false);
        browser = res.browser;
        cached = res.cached;
      }
      const ctx = pickBestContext(browser);
      if (ctx) {
        const page = await ctx.newPage();
        openedPages.push(page);
        try {
          return await fn(page, ctx, { mode: ep.type, pw, newPage: async () => { const p = await ctx.newPage(); openedPages.push(p); return p; } });
        } finally {
          for (const p of openedPages) { try { await p.close(); } catch {} }
          if (!cached && (ep.type === 'connect' || opts.closeCdpOnExit)) {
            try { await browser.close(); } catch {}
          }
        }
      }
    } catch (err) {
      for (const p of openedPages) { try { await p.close(); } catch {} }
      if (opts.allowPersistentFallback === false) throw err;
    }
  }

  if (opts.allowPersistentFallback === false) {
    throw new Error('Chrome PACX-QA CDP endpoint not reachable (open Chrome Profile PACX-QA or run tools\\pacx-chrome.cmd)');
  }

  const profileDirs = resolveFallbackChromeProfileDirs(opts);
  const ctx = await launchWithProfileFallback(pw, profileDirs, opts);
  try {
    const page = ctx.pages()[0] || await ctx.newPage();
    return await fn(page, ctx, { mode: 'persistent', pw, newPage: () => ctx.newPage() });
  } finally {
    try { await ctx.close(); } catch {}
  }
}

/** Runs `fn(page, ctx)` in a clean isolated headless Chrome/Chromium instance (for public / staging-only probes). */
export async function withHeadlessBrowser(opts: any, fn?: any) {
  if (typeof opts === 'function') { fn = opts; opts = {}; }
  const pw = loadPlaywright(opts);
  const launchOpts = { headless: opts.headless ?? true };
  let browser: any;
  try {
    browser = await pw.chromium.launch({ ...launchOpts, channel: 'chrome' });
  } catch {
    browser = await pw.chromium.launch(launchOpts);
  }
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await ctx.newPage();
    return await fn(page, ctx, { mode: 'headless', pw });
  } finally {
    try { await ctx.close(); } catch {}
    try { await browser.close(); } catch {}
  }
}
