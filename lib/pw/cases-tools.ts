/**
 * Zero-token deterministic CSV test-case engine:
 *  - Pre-merges `_parts/<ID>-*.csv`, dedups, sorts (Backend Function -> Frontend), renumbers 1..N
 *  - Scans existing `project/test-cases/*.csv` for REUSE / UPDATE / MERGE candidates (no LLM greps!)
 *  - Infers draft `lanes.json` (api / storefront / admin)
 *  - Validates all deterministic TC rules (`TC-02..TC-20`) & `lanes.json` parity before Reviewer runs
 *  - Applies batch JSON patches + renumbers + updates `lanes.json` in one 0-token step (eliminates manual Edit loops)
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseCsv } from '../quality.js';

export const CSV_HEADER = [
  'No.', 'Process Name', 'Test Description', 'Test Scenario', 'Expected Result',
  'Severity', 'Result Test', 'Actual Result', 'Browser/Device', 'Status', 'Proof', 'Note',
];

const VALID_SEVERITY = new Set(['Critical', 'High', 'Medium', 'Low']);
const VALID_RESULT = new Set(['Pass', 'Fail', 'Pending', 'Blocked']);
const VALID_STATUS = new Set(['Closed', 'Open', 'In Progress', 'Ready for Retest']);
const INTERNAL_TAG_RX = /\[NEEDS VERIFICATION\]|\bEXEC:|\bMISMATCH\b|REQUIREMENT VS|TRACEABILITY GAP|asked in questions|\bRisk\s+R\d+\b|\(R\d+\)/i;
const TECHNIQUE_PREFIX_RX = /^(EP|BVA|Decision Table|State Transition|Pairwise|Error Guessing|White-Box Gap|API)\b/i;

export function csvEscape(v: unknown) {
  const s = String(v ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function rowsToCsvText(rows: any[][] = [], header: string[] = CSV_HEADER) {
  const lines = [header.map(csvEscape).join(',')];
  for (const r of rows) {
    const padded: string[] = [];
    for (let i = 0; i < 12; i++) padded.push(csvEscape(r[i] ?? ''));
    lines.push(padded.join(','));
  }
  return lines.join('\n') + '\n';
}

/** Parses CSV file text into header + normalized 12-cell data rows. */
export function parseTaskCsv(csvText = '') {
  const raw: string[][] = parseCsv(csvText);
  if (!raw.length) return { header: [], rows: [] };
  let hIdx = raw.findIndex((r) => r.some((c) => /^no\.?$/i.test(String(c || '').trim())) && r.some((c) => /test\s*description/i.test(String(c || ''))));
  if (hIdx < 0) hIdx = 0;
  const header = raw[hIdx].map((c) => String(c || '').trim());
  const rows = raw.slice(hIdx + 1)
    .filter((r) => r.some((c) => String(c || '').trim() !== ''))
    .map((r) => {
      const p = r.slice(0, 12).map((c) => String(c ?? '').trim());
      while (p.length < 12) p.push('');
      return p;
    });
  return { header, rows };
}

/** Strips internal run tags from Notes and enforces Pending defaults cleanly. */
export function normalizeCsvRow(rawRow: any[] = []) {
  const r = rawRow.slice(0, 12).map((c) => String(c ?? '').trim());
  while (r.length < 12) r.push('');

  if (/^backend/i.test(r[1])) r[1] = 'Backend Function';
  else if (/^frontend/i.test(r[1])) r[1] = 'Frontend';

  // Normalize Result Test / Status defaults on unexecuted rows
  const resLow = r[6].toLowerCase();
  if (!r[6] || resLow === 'pending') {
    r[6] = 'Pending';
    if (!r[7]) r[7] = '-';
    if (!r[8] || !/^(API|Postman|Chrome)/i.test(r[8])) r[8] = '-';
    if (!r[9] || !VALID_STATUS.has(r[9])) r[9] = 'Open';
    if (!r[10]) r[10] = '-';
    if (!r[5]) r[5] = 'Medium';
  }
  if (INTERNAL_TAG_RX.test(r[11])) {
    const stripRx = new RegExp(INTERNAL_TAG_RX.source, 'gi');
    r[11] = r[11]
      .replace(/\s*\([^)]*\bRisk\s+R\d+[^)]*\)/gi, '')
      .replace(/\s*;?\s*asked in questions?\b[^;,]*/gi, '')
      .replace(stripRx, '')
      .replace(/\s{2,}/g, ' ')
      .replace(/^[\s;,-]+|[\s;,-]+$/g, '');
  }
  return r;
}

/** Sorts Backend Function strictly before Frontend, dedups (Desc+Expected), and renumbers 1..N. */
export function sortDedupAndRenumber(rows: any[][] = []) {
  const seen = new Set<string>();
  const deduped: string[][] = [];
  for (const raw of rows) {
    const r = normalizeCsvRow(raw);
    const key = `${r[2].toLowerCase()}||${r[4].toLowerCase()}`;
    if (r[2] && r[4] && seen.has(key)) continue;
    seen.add(key);
    deduped.push(r);
  }
  const rank = (proc: string) => (/^backend\s+function$/i.test(proc) ? 0 : /^frontend$/i.test(proc) ? 1 : 2);
  deduped.sort((a, b) => rank(a[1]) - rank(b[1]));
  return deduped.map((r, i) => {
    const copy = [...r];
    copy[0] = String(i + 1);
    return copy;
  });
}

/** Infers candidate execution lanes (`api`, `storefront`, `admin`) from row wording. */
export function inferCandidateLanes(rows: any[][] = []) {
  const storefront: number[] = [];
  const admin: number[] = [];
  const api: number[] = [];
  for (const r of rows) {
    const no = Number(r[0]);
    if (!Number.isInteger(no) || no <= 0) continue;
    const isApiExpected = /^the api should return\b/i.test(r[4]) || /^api\b/i.test(r[8]);
    const needsUiOrMail = /(?:storefront|portal)\s*>|\b(?:mailbox|e-?mail\s+inbox|payment\s+page|browser\s+tab|google\s+drive)\b/i.test(`${r[3]} ${r[4]}`);
    if (isApiExpected && !needsUiOrMail) {
      api.push(no);
    } else if (/storefront\s*>/i.test(r[3]) && !/\b(portal|admin)\b/i.test(r[3])) {
      storefront.push(no);
    } else {
      admin.push(no);
    }
  }
  return { storefront, admin, api };
}

function tokenize(s = '') {
  return new Set(String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(/\s+/).filter((w) => w.length >= 3));
}

function jaccard(a: Set<string>, b: Set<string>) {
  if (!a.size || !b.size) return 0;
  let hit = 0;
  for (const x of a) if (b.has(x)) hit++;
  return hit / (a.size + b.size - hit);
}

/** Finds REUSE / UPDATE / MERGE candidates across existing `project/test-cases/*.csv` in 0 AI tokens. */
export function findReuseCandidates({ pacxRoot, excludeId, draftRows = [], minSimilarity = 0.45, maxMatches = 15 }: { pacxRoot: string; excludeId: string; draftRows?: any[][]; minSimilarity?: number; maxMatches?: number }) {
  const dir = path.join(pacxRoot, 'project', 'test-cases');
  if (!fs.existsSync(dir) || !draftRows.length) return [];
  const files = fs.readdirSync(dir).filter((f) => /\.csv$/i.test(f) && f !== `${excludeId}.csv`);
  const draftTokens = draftRows.map((r) => ({ no: r[0], desc: r[2], tok: tokenize(`${r[2]} ${r[3]}`) }));
  const matches: Array<{ file: string; existingNo: string; draftNo: string; similarity: number; existingDesc: string }> = [];

  for (const file of files) {
    const { rows } = parseTaskCsv(fs.readFileSync(path.join(dir, file), 'utf8'));
    for (const r of rows) {
      if (!r[2]) continue;
      const rTok = tokenize(`${r[2]} ${r[3]}`);
      let best = { score: 0, draftNo: '' };
      for (const d of draftTokens) {
        const s = jaccard(d.tok, rTok);
        if (s > best.score) best = { score: s, draftNo: d.no };
      }
      if (best.score >= minSimilarity) {
        matches.push({
          file,
          existingNo: r[0],
          draftNo: best.draftNo,
          similarity: +best.score.toFixed(2),
          existingDesc: r[2].slice(0, 110),
        });
      }
    }
  }
  return matches.sort((a, b) => b.similarity - a.similarity).slice(0, maxMatches);
}

/** Pre-merges `_parts/<id>-<key>.csv` into `project/test-cases/<id>.csv` + writes reuse-candidates.md & lanes-draft.json. */
export function preMergePartCsvs({ pacxRoot, id, taskDir, partKeys = [] }: { pacxRoot: string; id: string | number; taskDir?: string; partKeys?: string[] }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const partsDir = path.join(pacxRoot, 'project', 'test-cases', '_parts');
  const keys = partKeys.length
    ? partKeys
    : (fs.existsSync(partsDir)
        ? fs.readdirSync(partsDir)
            .filter((f) => f.startsWith(`${cleanId}-`) && f.endsWith('.csv'))
            .map((f) => f.slice(cleanId.length + 1, -4))
        : []);

  const allRows: string[][] = [];
  const partCounts: Record<string, number> = {};
  for (const k of keys) {
    const fp = path.join(partsDir, `${cleanId}-${k}.csv`);
    if (!fs.existsSync(fp)) continue;
    const { rows } = parseTaskCsv(fs.readFileSync(fp, 'utf8'));
    partCounts[k] = rows.length;
    allRows.push(...rows);
  }
  if (!allRows.length) return { merged: false, totalRows: 0 };

  const mergedRows = sortDedupAndRenumber(allRows);
  const outCsv = path.join(pacxRoot, 'project', 'test-cases', `${cleanId}.csv`);
  fs.mkdirSync(path.dirname(outCsv), { recursive: true });
  fs.writeFileSync(outCsv, rowsToCsvText(mergedRows));

  const reuse = findReuseCandidates({ pacxRoot, excludeId: cleanId, draftRows: mergedRows });
  const lanesDraft = inferCandidateLanes(mergedRows);

  if (taskDir) {
    fs.mkdirSync(taskDir, { recursive: true });
    fs.writeFileSync(path.join(taskDir, 'lanes-draft.json'), JSON.stringify(lanesDraft, null, 2) + '\n');
    const reuseMd = [
      `# Pre-Merge Summary & Reuse Candidates (#${cleanId})`,
      `Parts merged: ${JSON.stringify(partCounts)} -> ${mergedRows.length} unique rows (Backend Function first, sorted & renumbered 1..${mergedRows.length}).`,
      `Candidate lanes: api=${lanesDraft.api.length}, storefront=${lanesDraft.storefront.length}, admin=${lanesDraft.admin.length} (saved to lanes-draft.json).`,
      '',
      '## Potential REUSE / UPDATE matches in existing project/test-cases/*.csv',
      ...(reuse.length
        ? reuse.map((m) => `- [${m.similarity}] draft #${m.draftNo} <-> ${m.file} row #${m.existingNo}: ${m.existingDesc}`)
        : ['- (none >= 0.45 similarity; mark as NEW or verify manually if reusing an older pattern)']),
      '',
    ].join('\n');
    fs.writeFileSync(path.join(taskDir, 'reuse-candidates.md'), reuseMd);
  }
  return { merged: true, totalRows: mergedRows.length, partCounts, lanesDraft, reuse };
}

/** Validates deterministic CSV/lane/analysis rules (`TC-02..TC-20`) and writes `csv-lint.md`. */
export function lintTaskCases({ pacxRoot, id, taskDir, reportDir }: { pacxRoot: string; id: string | number; taskDir?: string; reportDir?: string }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const csvPath = path.join(pacxRoot, 'project', 'test-cases', `${cleanId}.csv`);
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!fs.existsSync(csvPath)) {
    errors.push(`CSV missing: project/test-cases/${cleanId}.csv`);
    return { ok: false, totalRows: 0, errors, warnings };
  }

  const { header, rows } = parseTaskCsv(fs.readFileSync(csvPath, 'utf8'));
  const hdrOk = CSV_HEADER.every((h, idx) => String(header[idx] || '').toLowerCase() === h.toLowerCase()) && header.length === 12;
  if (!hdrOk) errors.push(`TC-02: header mismatch (got ${header.length} cols: ${header.join(' | ')})`);

  let seenFrontend = false;
  const dupSet = new Set<string>();
  for (let idx = 0; idx < rows.length; idx++) {
    const r = rows[idx];
    const rowNo = idx + 1;
    if (String(r[0]) !== String(rowNo)) errors.push(`TC-05 row ${rowNo}: No.="${r[0]}" expected "${rowNo}"`);
    if (/^frontend$/i.test(r[1])) seenFrontend = true;
    else if (/^backend\s+function$/i.test(r[1]) && seenFrontend) errors.push(`TC-11 row ${rowNo}: Backend Function appears after Frontend`);
    if (!/^validate\s+/i.test(r[2])) errors.push(`TC-07 row ${rowNo}: Test Description must start with "Validate "`);
    if (!/^the (system should|api should return)\s+/i.test(r[4])) errors.push(`TC-07 row ${rowNo}: Expected Result must start with "The system should " or "The API should return "`);
    if (/(?:precondition:|steps:|verify:|^\s*1\.\s)/i.test(r[3])) errors.push(`TC-08 row ${rowNo}: Test Scenario contains step labels or numbered list`);
    if (!VALID_RESULT.has(r[6])) errors.push(`TC-04 row ${rowNo}: invalid Result Test "${r[6]}"`);
    if (!VALID_STATUS.has(r[9])) errors.push(`TC-04 row ${rowNo}: invalid Status "${r[9]}"`);
    if ((r[6] === 'Pending' || r[6] === 'Fail') && !VALID_SEVERITY.has(r[5])) errors.push(`TC-06 row ${rowNo}: Severity "${r[5]}" must be Critical|High|Medium|Low`);
    if (r[6] === 'Pass' && r[5] !== '') warnings.push(`TC-06 row ${rowNo}: Pass row still has Severity "${r[5]}"`);
    if (INTERNAL_TAG_RX.test(r.join(' | '))) errors.push(`TC-10 row ${rowNo}: internal tag or run note leaked into CSV cell`);
    if (!TECHNIQUE_PREFIX_RX.test(r[11])) warnings.push(`TC-15 row ${rowNo}: Note should start with technique name`);
    if (r[11].length > 120) warnings.push(`TC-22 row ${rowNo}: Note length ${r[11].length} > 120 chars`);
    if (/\b\d{13,19}\b/.test(r.join(' '))) errors.push(`TC-19 row ${rowNo}: possible 13-19 digit card/ID number`);

    const dk = `${r[2].toLowerCase()}||${r[4].toLowerCase()}`;
    if (dupSet.has(dk)) errors.push(`TC-16 row ${rowNo}: duplicate (Test Description + Expected Result)`);
    dupSet.add(dk);
  }

  const lanesPath = path.join(taskDir || path.join(pacxRoot, 'outputs', 'reports', cleanId, 'orchestrator'), 'lanes.json');
  if (fs.existsSync(lanesPath)) {
    try {
      const lanes: Record<string, any> = JSON.parse(fs.readFileSync(lanesPath, 'utf8'));
      const seen = new Set<number>();
      for (const k of ['storefront', 'admin', 'api']) {
        for (const n of lanes[k] || []) {
          if (seen.has(n)) errors.push(`TC-26 lanes.json: duplicate case #${n}`);
          seen.add(n);
        }
      }
      for (let i = 1; i <= rows.length; i++) {
        if (!seen.has(i)) errors.push(`TC-26 lanes.json: missing case #${i}`);
      }
      for (const n of seen) {
        if (n < 1 || n > rows.length) errors.push(`TC-26 lanes.json: extra out-of-range case #${n}`);
      }
    } catch {
      errors.push('TC-26 lanes.json: invalid JSON');
    }
  } else {
    warnings.push('TC-26 lanes.json: not written yet');
  }

  const rDir = reportDir || path.join(pacxRoot, 'outputs', 'reports', cleanId);
  const analysisPath = path.join(rDir, 'analysis.md');
  if (fs.existsSync(analysisPath)) {
    const aTxt = fs.readFileSync(analysisPath, 'utf8');
    if (!/\b[0-9a-f]{7,40}\b/i.test(aTxt)) errors.push('TC-20: analysis.md missing 7+ hex source commit SHA');
  }

  const ok = errors.length === 0;
  const summaryMd = [
    `# Deterministic CSV & Lane Lint (#${cleanId})`,
    `Rows: ${rows.length} | Status: ${ok ? 'PASS' : 'FAIL'} (${errors.length} error(s), ${warnings.length} warning(s))`,
    '',
    '## Errors',
    ...(errors.length ? errors.map((e) => `- ${e}`) : ['- none']),
    '',
    '## Warnings',
    ...(warnings.length ? warnings.slice(0, 25).map((w) => `- ${w}`) : ['- none']),
    '',
  ].join('\n');

  if (taskDir) {
    fs.mkdirSync(taskDir, { recursive: true });
    fs.writeFileSync(path.join(taskDir, 'csv-lint.md'), summaryMd);
  }
  return { ok, totalRows: rows.length, errors, warnings, summaryMd };
}

function remapLanesAfterReorder(oldRows: string[][], newRows: string[][], oldLanes: Record<string, any> | null) {
  if (!oldLanes) return inferCandidateLanes(newRows);
  const oldLaneOf = new Map<string, 'storefront' | 'admin' | 'api'>();
  for (const lane of ['storefront', 'admin', 'api'] as const) {
    for (const n of oldLanes[lane] || []) oldLaneOf.set(String(n), lane);
  }
  const byContent = new Map<string, 'storefront' | 'admin' | 'api' | null>();
  for (const r of oldRows) {
    byContent.set(`${r[2]}||${r[4]}`, oldLaneOf.get(String(r[0])) || null);
  }
  const next: Record<'storefront' | 'admin' | 'api', number[]> = { storefront: [], admin: [], api: [] };
  for (const r of newRows) {
    const no = Number(r[0]);
    let lane = byContent.get(`${r[2]}||${r[4]}`) || null;
    if (!lane) {
      const inf = inferCandidateLanes([r]);
      lane = inf.api.length ? 'api' : inf.storefront.length ? 'storefront' : 'admin';
    }
    next[lane].push(no);
  }
  return next;
}

/** Auto-fixes mechanical formatting/ordering/renumbering/tag issues & keeps lanes.json synchronized. */
export function autoFixCsvMechanical({ pacxRoot, id, taskDir, reportDir }: { pacxRoot: string; id: string | number; taskDir?: string; reportDir?: string }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const csvPath = path.join(pacxRoot, 'project', 'test-cases', `${cleanId}.csv`);
  if (!fs.existsSync(csvPath)) return { fixed: false, errors: ['CSV missing'] };

  const { rows: oldRows } = parseTaskCsv(fs.readFileSync(csvPath, 'utf8'));
  const tDir = taskDir || path.join(pacxRoot, 'outputs', 'reports', cleanId, 'orchestrator');
  const lanesPath = path.join(tDir, 'lanes.json');
  let oldLanes: Record<string, any> | null = null;
  if (fs.existsSync(lanesPath)) {
    try { oldLanes = JSON.parse(fs.readFileSync(lanesPath, 'utf8')); } catch {}
  }

  const newRows = sortDedupAndRenumber(oldRows);
  fs.writeFileSync(csvPath, rowsToCsvText(newRows));
  if (oldLanes) {
    fs.writeFileSync(lanesPath, JSON.stringify(remapLanesAfterReorder(oldRows, newRows, oldLanes), null, 2) + '\n');
  }
  const lint: Record<string, any> = lintTaskCases({ pacxRoot, id: cleanId, taskDir: tDir, reportDir });
  return { fixed: true, totalRows: newRows.length, ...lint };
}

/**
 * Applies a batch JSON patch (`{ remove?: [no], update?: { [no]: { fieldIndexOrName: val } }, add?: [rowObjOrArr] }`)
 * to `project/test-cases/<ID>.csv`, re-sorts, renumbers, updates `lanes.json`, and runs lint in 0 AI tokens.
 */
export function applyCasesPatch({ pacxRoot, id, taskDir, reportDir, patch = {} }: { pacxRoot: string; id: string | number; taskDir?: string; reportDir?: string; patch?: Record<string, any> }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const csvPath = path.join(pacxRoot, 'project', 'test-cases', `${cleanId}.csv`);
  if (!fs.existsSync(csvPath)) throw new Error(`CSV missing: ${csvPath}`);
  const { rows: oldRows } = parseTaskCsv(fs.readFileSync(csvPath, 'utf8'));
  const removeSet = new Set((patch.remove || []).map(String));
  const updates: Record<string, any> = patch.update || {};
  const added: any[] = patch.add || [];

  const toRowArray = (obj: any, base: string[] = new Array(12).fill('')) => {
    if (Array.isArray(obj)) {
      const c = obj.slice(0, 12).map((x) => String(x ?? '').trim());
      while (c.length < 12) c.push('');
      return c;
    }
    const row = [...base];
    const colMap: Record<string, number> = {
      no: 0, process: 1, processName: 1, 'Process Name': 1,
      description: 2, testDescription: 2, 'Test Description': 2,
      scenario: 3, testScenario: 3, 'Test Scenario': 3,
      expected: 4, expectedResult: 4, 'Expected Result': 4,
      severity: 5, Severity: 5, result: 6, resultTest: 6, 'Result Test': 6,
      actual: 7, actualResult: 7, 'Actual Result': 7,
      browser: 8, 'Browser/Device': 8, status: 9, Status: 9,
      proof: 10, Proof: 10, note: 11, Note: 11,
    };
    for (const [k, v] of Object.entries(obj || {})) {
      if (colMap[k] !== undefined) row[colMap[k]] = String(v ?? '').trim();
    }
    return row;
  };

  const nextOld: string[][] = [];
  for (const r of oldRows) {
    const no = String(r[0]);
    if (removeSet.has(no)) continue;
    nextOld.push(updates[no] ? toRowArray(updates[no], r) : r);
  }
  for (const a of added) {
    nextOld.push(toRowArray(a, ['0', 'Backend Function', '', '', '', 'High', 'Pending', '-', '-', 'Open', '-', '']));
  }

  const newRows = sortDedupAndRenumber(nextOld);
  fs.writeFileSync(csvPath, rowsToCsvText(newRows));

  const tDir = taskDir || path.join(pacxRoot, 'outputs', 'reports', cleanId, 'orchestrator');
  const lanesPath = path.join(tDir, 'lanes.json');
  const oldLanes = fs.existsSync(lanesPath) ? JSON.parse(fs.readFileSync(lanesPath, 'utf8')) : null;
  const nextLanes = remapLanesAfterReorder(oldRows, newRows, oldLanes);
  for (const a of added) {
    if (a && !Array.isArray(a) && a.lane && (nextLanes as Record<string, number[]>)[a.lane]) {
      const hit = newRows.find((r) => r[2] === String(a.description || a.testDescription || a['Test Description'] || '').trim());
      if (hit) {
        const num = Number(hit[0]);
        for (const k of ['storefront', 'admin', 'api'] as const) nextLanes[k] = nextLanes[k].filter((x) => x !== num);
        (nextLanes as Record<string, number[]>)[a.lane].push(num);
      }
    }
  }
  for (const k of ['storefront', 'admin', 'api'] as const) nextLanes[k].sort((a, b) => a - b);
  fs.mkdirSync(tDir, { recursive: true });
  fs.writeFileSync(lanesPath, JSON.stringify(nextLanes, null, 2) + '\n');

  const lint: Record<string, any> = lintTaskCases({ pacxRoot, id: cleanId, taskDir: tDir, reportDir });
  return { applied: true, totalRows: newRows.length, ...lint };
}
