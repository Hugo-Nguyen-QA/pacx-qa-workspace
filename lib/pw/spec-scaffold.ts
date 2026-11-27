/**
 * Zero-token test scaffolding helpers:
 *  - `extractApiSpecsFromCsv`: parses unambiguous API requests from CSV into runnable `api-specs.json` + incomplete `api-specs.draft.json`.
 *  - `buildPlaywrightDraftSpec`: builds a safe `.draft.spec.ts.txt` skeleton using `PORTAL` / `STOREFRONT` helpers (`0 AI tokens`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseTestCaseRows } from './sheet.js';

const HTTP_REQ_RX = /\b(GET|POST|PUT|PATCH|DELETE)\s+(\/[A-Za-z0-9_./:{}-]+)/i;
const EXPECT_CODE_RX = /\b(200|201|204|400|401|403|404|409|422|2xx|4xx|5xx)\b/i;
const ROUTE_HINT_RX = /(?:^|[\s(])(\/(?!v1\/)[a-z0-9][a-z0-9/_-]{0,60})/i;

function extractInlineJsonObject(text: string) {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(text.slice(start, i + 1));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
        } catch {
          return null;
        }
        return null;
      }
    }
  }
  return null;
}

/**
 * Deterministically extracts API requests from task CSV rows.
 * Only complete specs (GET/DELETE, or POST/PUT/PATCH with an explicit JSON payload) enter `runnable`.
 * Incomplete write specs go strictly to `draftOnly` so `runZeroTokenApiLane` never sends broken empty bodies.
 */
export function extractApiSpecsFromCsv({ csvText = '', apiCases = [], site = 'SG', existingSpecs = [] }: { csvText?: string; apiCases?: Array<string | number>; site?: string; existingSpecs?: any[] }) {
  const { dataRows } = parseTestCaseRows(csvText);
  const apiSet = new Set((apiCases || []).map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0));
  const targetSite = String(site || 'SG').split(/[\s,]+/).filter(Boolean)[0] || 'SG';

  const existingMap = new Map<number, any>();
  for (const spec of Array.isArray(existingSpecs) ? existingSpecs : []) {
    const no = Number(spec?.no);
    if (no > 0) existingMap.set(no, spec);
  }

  const runnableNew: any[] = [];
  const draftOnly: any[] = [];

  for (const r of dataRows) {
    const no = Number(String(r[0] || '').trim());
    if (!Number.isInteger(no) || no <= 0) continue;
    const processName = String(r[1] || '').trim();
    const desc = String(r[2] || '').trim();
    const scenario = String(r[3] || '').trim();
    const expected = String(r[4] || '').trim();
    const severity = String(r[5] || 'High').trim() || 'High';
    const note = String(r[11] || r[10] || '').trim();

    const isApiRow = apiSet.size > 0
      ? apiSet.has(no)
      : (/^backend/i.test(processName) && /the api should return/i.test(expected));
    if (!isApiRow) continue;

    const combined = `${desc}\n${scenario}\n${expected}\n${note}`;
    const reqMatch = HTTP_REQ_RX.exec(combined);
    const expMatch = EXPECT_CODE_RX.exec(expected) || EXPECT_CODE_RX.exec(combined);
    const noAuth = /\b(no token|without token|unauthenticated|missing token|anonymous)\b/i.test(combined);
    const role = /\b(admin portal|admin|staff|backoffice)\b/i.test(combined)
      ? 'admin'
      : /\b(corporate|multi-org|org)\b/i.test(combined)
        ? 'corporate'
        : 'individual';

    if (!reqMatch || !expMatch) {
      draftOnly.push({
        no,
        site: targetSite,
        role,
        severity,
        title: desc.slice(0, 120) || `API case #${no}`,
        incompleteReason: !reqMatch ? 'Missing explicit HTTP method + path' : 'Missing expected HTTP status code',
        requests: [{
          name: desc.slice(0, 80) || `Case #${no}`,
          method: reqMatch ? reqMatch[1].toUpperCase() : 'GET',
          path: reqMatch ? reqMatch[2].replace(/^\/v1(?=\/)/i, '') : '/TODO',
          expect: expMatch ? expMatch[1].toLowerCase() : '200',
          auth: !noAuth,
        }],
      });
      continue;
    }

    const method = reqMatch[1].toUpperCase();
    const reqPath = reqMatch[2].replace(/^\/v1(?=\/)/i, '');
    const expectCode = expMatch[1].toLowerCase();
    const inlineBody = /^(POST|PUT|PATCH)$/i.test(method) ? extractInlineJsonObject(scenario + '\n' + note) : null;
    const reqEntry = {
      name: desc.slice(0, 80) || `${method} ${reqPath}`,
      method,
      path: reqPath,
      ...(inlineBody ? { body: inlineBody } : {}),
      expect: expectCode,
      auth: !noAuth,
    };
    const specObj = {
      no,
      site: targetSite,
      role,
      severity,
      title: desc.slice(0, 120) || `${method} ${reqPath}`,
      requests: [reqEntry],
    };

    const needsBody = /^(POST|PUT|PATCH)$/i.test(method);
    if (!needsBody || inlineBody) {
      if (!existingMap.has(no)) runnableNew.push(specObj);
    } else {
      draftOnly.push({ ...specObj, incompleteReason: `${method} request needs JSON body payload` });
    }
  }

  const runnable = [...existingMap.values(), ...runnableNew].sort((a, b) => Number(a.no) - Number(b.no));
  const draftAll = [...runnableNew, ...draftOnly].sort((a, b) => Number(a.no) - Number(b.no));
  return { runnable, runnableNew, draftOnly, draftAll };
}

/**
 * Generates a TypeScript Playwright draft skeleton from task CSV rows + lanes.
 * Saved as `.draft.spec.ts.txt` (non-executable until promoted to `.spec.ts`) so shallow defaults never silently PASS.
 */
export function buildPlaywrightDraftSpec({ id, csvText = '', lanes = {} }: { id: string | number; csvText?: string; lanes?: Record<string, any> }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const { dataRows } = parseTestCaseRows(csvText);
  const sfSet = new Set((lanes.storefront || []).map(Number));
  const adminSet = new Set((lanes.admin || []).map(Number));
  const apiSet = new Set((lanes.api || []).map(Number));

  const uiBlocks: string[] = [];
  for (const r of dataRows) {
    const no = Number(String(r[0] || '').trim());
    if (!Number.isInteger(no) || no <= 0 || apiSet.has(no)) continue;
    const processName = String(r[1] || '').trim();
    if (!sfSet.has(no) && !adminSet.has(no) && /^backend/i.test(processName)) continue;

    const desc = String(r[2] || '').trim();
    const scenario = String(r[3] || '').trim();
    const expected = String(r[4] || '').trim();
    const isAdmin = adminSet.has(no) || (!sfSet.has(no) && /\b(admin portal|portal|backoffice|staff)\b/i.test(`${desc} ${scenario}`));
    const routeMatch = ROUTE_HINT_RX.exec(scenario);
    const routeHint = routeMatch ? routeMatch[1] : '';
    const safeTitle = desc.replace(/`/g, "'").replace(/\$/g, '').slice(0, 85) || `Case ${no}`;
    const needAuth = /\b(logged[- ]?in|signed[- ]?in|admin|staff|corporate|profile|order|invoice|password|2fa)\b/i.test(`${desc} ${scenario}`);

    uiBlocks.push([
      `  test(\`TC${no} \${site} ${safeTitle}\`, async ({ page }) => {`,
      ...(needAuth ? ['    needsLogin();'] : []),
      ...(isAdmin ? ['    if (!PORTAL[site]) test.skip(true, `Portal URL unmapped for ${site}`);'] : []),
      `    // Scenario: ${scenario.replace(/\r?\n/g, ' ')}`,
      `    // Expected: ${expected.replace(/\r?\n/g, ' ')}`,
      `    const obs = await ${isAdmin ? 'openPortal' : 'openStorefront'}(page, site, ${JSON.stringify(routeHint)});`,
      `    // TODO: Add interaction & concrete assertion matching Expected Result before renaming .draft.spec.ts.txt -> .spec.ts`,
      `    await assertCleanPage(page, obs);`,
      `    const proofTarget = page.locator('main, [role="main"], h1, body').first();`,
      `    await expect(proofTarget).toBeVisible();`,
      `    await capture(page, { caseNo: ${no}, n: n0 + 1, site, note: ${JSON.stringify(safeTitle.slice(0, 50))}, target: proofTarget });`,
      `  });`,
    ].join('\n'));
  }

  return [
    `// Auto-scaffolded draft for #${cleanId} (0 AI tokens). Review locators & assertions before renaming to ${cleanId}.spec.ts.`,
    `import {`,
    `  test,`,
    `  expect,`,
    `  capture,`,
    `  sites,`,
    `  needsLogin,`,
    `  STOREFRONT,`,
    `  PORTAL,`,
    `  openStorefront,`,
    `  openPortal,`,
    `  assertCleanPage,`,
    `} from '../../helpers/flows';`,
    ``,
    `for (const site of sites()) {`,
    `  const n0 = ['SG', 'MY', 'TH', 'PH'].indexOf(site) * 10;`,
    ``,
    ...uiBlocks,
    `}`,
    ``,
  ].join('\n');
}

/**
 * Matches ONLY unambiguous regression/smoke CSV rows to verified `pacx-auth-bot` end-to-end flows.
 * Returns null for custom feature or edge-case assertions so untested logic never falsely passes.
 */
export function matchVerifiedFlowRecipe({ desc = '', scenario = '', expected = '', note = '' }: { desc?: string; scenario?: string; expected?: string; note?: string }) {
  const combined = `${desc}\n${scenario}\n${expected}\n${note}`;
  if (/\bmulti[- ]?org(?:anization)?\b[\s\S]*\bisolation\b|\borg[- ]switch\b/i.test(combined)) {
    return 'org-switch';
  }
  const isSmokeOrReg = /\b(adjacent|smoke|regression|valid|succeed)\b/i.test(combined);
  if (!isSmokeOrReg) return null;
  if (/\b(?:admin\s+portal|portal)\b[\s\S]*\b(?:sign\s*in|log\s*in|login)\b|\blogin[- ]portal\b/i.test(combined)) {
    return 'login-portal';
  }
  if (/\bcorporate\b[\s\S]*\b(?:sign\s*in|log\s*in|login)\b|\blogin[- ]corporate\b/i.test(combined)) {
    return 'login-corporate';
  }
  if (/\b(?:individual|storefront)\b[\s\S]*\b(?:sign\s*in|log\s*in|login)\b|\blogin[- ]storefront\b/i.test(combined)) {
    return 'login-storefront';
  }
  if (/\b(?:declined?\s+card|card\s+declined|stripe\s+decline)\b/i.test(combined)) {
    return 'purchase-decline';
  }
  if (/\bcart\b[\s\S]*\b(?:add|remove|empty)\b|\b(?:add|remove)\b[\s\S]*\bcart\b/i.test(combined)) {
    return 'cart';
  }
  return null;
}

/** Builds an executable Playwright `.verified-smoke.spec.ts` delegating matched smoke/regression cases to pacx-auth-bot flows. */
export function buildVerifiedSmokeSpec({ id, csvText = '', lanes = {} }: { id: string | number; csvText?: string; lanes?: Record<string, any> }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const { dataRows } = parseTestCaseRows(csvText);
  const apiSet = new Set((lanes.api || []).map(Number));

  const matchedCases: number[] = [];
  const blocks: string[] = [];
  for (const r of dataRows) {
    const no = Number(String(r[0] || '').trim());
    if (!Number.isInteger(no) || no <= 0 || apiSet.has(no)) continue;
    const desc = String(r[2] || '').trim();
    const scenario = String(r[3] || '').trim();
    const expected = String(r[4] || '').trim();
    const note = String(r[11] || r[10] || '').trim();
    const flow = matchVerifiedFlowRecipe({ desc, scenario, expected, note });
    if (!flow) continue;

    matchedCases.push(no);
    const safeTitle = desc.replace(/`/g, "'").replace(/\$/g, '').slice(0, 85) || `Regression case ${no}`;
    blocks.push([
      `  test(\`TC${no} \${site} ${safeTitle} [${flow}]\`, async () => {`,
      `    runVerifiedRegressionFlow({ caseNo: ${no}, n: n0 + 1, flow: ${JSON.stringify(flow)}, site });`,
      `  });`,
    ].join('\n'));
  }

  const code = [
    `// Auto-generated verified regression cases for #${cleanId} (0 AI tokens via pacx-auth-bot flows).`,
    `import { test, sites, runVerifiedRegressionFlow } from '../../helpers/flows';`,
    ``,
    `for (const site of sites()) {`,
    `  const n0 = ['SG', 'MY', 'TH', 'PH'].indexOf(site) * 10;`,
    ``,
    ...blocks,
    `}`,
    ``,
  ].join('\n');
  return { matchedCases, code };
}

/** Checks whether an authored task spec (`<ID>.spec.ts`, excluding auto `*.verified-smoke.spec.ts`) exists. */
export function hasAuthoredTaskSpec(pacxRoot: string, id: string | number) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const dir = path.join(pacxRoot, 'tools', 'pipeline', 'qa-repo', 'tests', 'tasks', cleanId);
  if (!fs.existsSync(dir)) return false;
  try {
    return fs.readdirSync(dir).some((f) => /\.spec\.(ts|js|mjs)$/i.test(f) && !/\.verified-smoke\.spec\.(ts|js|mjs)$/i.test(f));
  } catch {
    return false;
  }
}

/** Runs `tsc --noEmit` in `tools/pipeline/qa-repo` to verify generated Playwright specs compile cleanly. */
export function verifyTaskSpecCompiles(pacxRoot: string) {
  const qaDir = path.join(pacxRoot, 'tools', 'pipeline', 'qa-repo');
  const tscBin = path.join(qaDir, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
  if (!fs.existsSync(tscBin) || !fs.existsSync(path.join(qaDir, 'tsconfig.json'))) {
    return { ok: true, skipped: true };
  }
  const r = spawnSync(tscBin, ['-p', path.join(qaDir, 'tsconfig.json'), '--noEmit'], {
    cwd: qaDir,
    shell: process.platform === 'win32',
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60000,
  });
  return {
    ok: r.status === 0,
    skipped: false,
    output: String(r.stdout || r.stderr || '').trim().slice(0, 600),
  };
}

/**
 * Extracts deterministic UI routes, form field names, data-testids, and toast/validation messages
 * from frontend source paths in `plan.json` / `context-pack.md` into `taskDir/ui-contract.md` (0 AI tokens).
 */
export function extractSourceUiContract({ id, pacxRoot, taskDir }: { id: string | number; pacxRoot: string; taskDir: string }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const srcRoot = path.join(pacxRoot, 'project', 'source', 'pi-ecom-system');
  const contractFile = path.join(taskDir, 'ui-contract.md');
  const relPaths = new Set<string>();

  const planPath = path.join(taskDir, 'plan.json');
  if (fs.existsSync(planPath)) {
    try {
      const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
      for (const m of plan?.modules || []) {
        for (const p of m?.paths || []) relPaths.add(String(p).trim());
      }
    } catch { /* ignore */ }
  }
  const ctxPath = path.join(taskDir, 'context-pack.md');
  if (fs.existsSync(ctxPath)) {
    for (const line of fs.readFileSync(ctxPath, 'utf8').split(/\r?\n/)) {
      const m = /(?:^|\s|`)((?:frontend|backend|admin|storefront)[\\/][^\s`]+\.[tj]sx?)/i.exec(line);
      if (m) relPaths.add(m[1].replace(/\\/g, '/'));
    }
  }

  const routes = new Set<string>();
  const inputs = new Set<string>();
  const testIds = new Set<string>();
  const messages = new Set<string>();

  const scanFile = (absPath: string, relPath: string) => {
    const normRel = relPath.replace(/\\/g, '/');
    const rm = /\/app\/(?:\([^)]+\)\/)?(.*?)\/page\.[tj]sx?$/i.exec(normRel);
    if (rm) routes.add('/' + rm[1].replace(/\([^)]+\)\//g, ''));
    let txt = '';
    try { txt = fs.readFileSync(absPath, 'utf8'); } catch { return; }
    for (const m of txt.matchAll(/\bname\s*[:=]\s*["'`]([A-Za-z0-9_.-]{2,40})["'`]/g)) inputs.add(m[1]);
    for (const m of txt.matchAll(/\bdata-testid\s*[:=]\s*["'`]([A-Za-z0-9_.-]{2,50})["'`]/g)) testIds.add(m[1]);
    for (const m of txt.matchAll(/(?:toast\.(?:success|error|info|warning)|message\s*[:=]|placeholder\s*[:=])\s*["'`]([^"'`\n]{4,120})["'`]/gi)) {
      messages.add(m[1].trim());
    }
    for (const m of txt.matchAll(/\bconst\s+(?:msg|errMsg|successMsg|title)\s*=\s*["'`]([^"'`\n]{4,120})["'`]/gi)) {
      messages.add(m[1].trim());
    }
  };

  for (const rel of relPaths) {
    const abs = path.join(srcRoot, rel);
    if (!fs.existsSync(abs)) continue;
    const st = fs.statSync(abs);
    if (st.isFile()) scanFile(abs, rel);
    else if (st.isDirectory()) {
      for (const f of fs.readdirSync(abs)) {
        if (/\.[tj]sx?$/i.test(f)) scanFile(path.join(abs, f), `${rel}/${f}`);
      }
    }
  }

  const lines = [
    `# Source UI Contract - #${cleanId} (0 AI tokens)`,
    `Files scanned: ${relPaths.size}`,
    '',
    '## Discovered App Routes',
    ...([...routes].length ? [...routes].sort().map((r) => `- ${r}`) : ['- (none discovered)']),
    '',
    '## Form Input Names (`input[name="..."]`)',
    ...([...inputs].length ? [...inputs].sort().map((i) => `- ${i}`) : ['- (none discovered)']),
    '',
    '## Data Test IDs (`data-testid`)',
    ...([...testIds].length ? [...testIds].sort().map((t) => `- ${t}`) : ['- (none discovered)']),
    '',
    '## Toast / Message / Placeholder Literals',
    ...([...messages].length ? [...messages].slice(0, 40).map((msg) => `- ${msg}`) : ['- (none discovered)']),
    '',
  ];
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(contractFile, lines.join('\n'));
  return { contractFile, routes: [...routes], inputs: [...inputs], testIds: [...testIds], messages: [...messages] };
}

/** Reads `<ID>.csv` + `lanes.json` / `lanes-draft.json` and writes non-destructive API & Playwright scaffolds. */
export function writeTaskScaffoldFiles({ id, pacxRoot, taskDir, site = 'SG' }: { id: string | number; pacxRoot: string; taskDir: string; site?: string }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const csvPath = path.join(pacxRoot, 'project', 'test-cases', `${cleanId}.csv`);
  if (!fs.existsSync(csvPath)) return { skipped: true, reason: `Missing CSV: ${csvPath}` };

  const csvText = fs.readFileSync(csvPath, 'utf8');
  const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
  const lanes = readJson(path.join(taskDir, 'lanes.json'), null) || readJson(path.join(taskDir, 'lanes-draft.json'), {});
  const apiSpecsFile = path.join(taskDir, 'api-specs.json');
  const apiDraftFile = path.join(taskDir, 'api-specs.draft.json');
  const existingSpecs = readJson(apiSpecsFile, []);

  const extracted = extractApiSpecsFromCsv({ csvText, apiCases: lanes?.api || [], site, existingSpecs });
  fs.mkdirSync(taskDir, { recursive: true });
  if (extracted.runnable.length > 0) {
    fs.writeFileSync(apiSpecsFile, JSON.stringify(extracted.runnable, null, 2) + '\n');
  }
  if (extracted.draftAll.length > 0) {
    fs.writeFileSync(apiDraftFile, JSON.stringify(extracted.draftAll, null, 2) + '\n');
  }

  const taskSpecDir = path.join(pacxRoot, 'tools', 'pipeline', 'qa-repo', 'tests', 'tasks', cleanId);
  const draftSpecFile = path.join(taskSpecDir, `${cleanId}.draft.spec.ts.txt`);
  fs.mkdirSync(taskSpecDir, { recursive: true });
  fs.writeFileSync(draftSpecFile, buildPlaywrightDraftSpec({ id: cleanId, csvText, lanes: lanes || {} }));

  const verifiedBuilt = buildVerifiedSmokeSpec({ id: cleanId, csvText, lanes: lanes || {} });
  const verifiedSpecFile = path.join(taskSpecDir, `${cleanId}.verified-smoke.spec.ts`);
  if (verifiedBuilt.matchedCases.length > 0) {
    fs.writeFileSync(verifiedSpecFile, verifiedBuilt.code);
  }
  const uiContract = extractSourceUiContract({ id: cleanId, pacxRoot, taskDir });

  return {
    skipped: false,
    runnableApiCount: extracted.runnableNew.length,
    totalRunnableApiCount: extracted.runnable.length,
    draftApiCount: extracted.draftAll.length,
    verifiedSmokeCases: verifiedBuilt.matchedCases,
    apiSpecsFile: extracted.runnable.length > 0 ? apiSpecsFile : null,
    apiDraftFile: extracted.draftAll.length > 0 ? apiDraftFile : null,
    draftSpecFile,
    verifiedSpecFile: verifiedBuilt.matchedCases.length > 0 ? verifiedSpecFile : null,
    uiContractFile: uiContract.contractFile,
  };
}
