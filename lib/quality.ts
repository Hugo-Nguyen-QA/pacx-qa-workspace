/**
 * Per-task quality report (Hugo 2026-11-14): what a case set really covers, read from the files the pipeline writes.
 *   project/test-cases/<ID>.csv          12 columns; technique = first words of Note (TC-15); API case = "The API should return"
 *   outputs/reports/<ID>/plan.md         AC x technique matrix, Pairwise set, Lane per case
 *   <taskDir>/lanes.json                 storefront / admin / api lanes
 * Read-only, never throws. Used by the dashboard (Task detail) and by `bot status`.
 */
import fs from 'node:fs';
import path from 'node:path';

export const TECHNIQUES = ['EP', 'BVA', 'Decision Table', 'State Transition', 'Pairwise', 'Error Guessing', 'White-Box Gap', 'API'];

/** Minimal RFC 4180 parser (quotes, doubled quotes, commas and newlines inside quotes). */
export function parseCsv(text: any) {
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let q = false;
  const s = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

export function techniquesOf(note) {
  const head = String(note || '').slice(0, 80);
  return TECHNIQUES.filter((t) => new RegExp(`(^|[\\s,+/;(])${t.replace(/[-\s]/g, '[-\\s]?')}($|[\\s,+/;:).])`, 'i').test(head));
}

const count = (list, key) => list.reduce((m, x) => { const k = key(x) || '-'; m[k] = (m[k] || 0) + 1; return m; }, {});

export function qualityOf({ csvText = '', planText = '', lanes = null }: { csvText?: string; planText?: string; lanes?: Record<string, any> | null } = {}) {
  const rows = parseCsv(csvText);
  if (!rows.length) return null;
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (name) => head.indexOf(name.toLowerCase());
  const ix = { no: col('No.'), proc: col('Process Name'), desc: col('Test Description'), exp: col('Expected Result'), sev: col('Severity'), res: col('Result Test'), status: col('Status'), note: col('Note') };
  const cases = rows.slice(1).map((r) => ({
    no: Number(r[ix.no]) || null, process: (r[ix.proc] || '').trim(), expected: r[ix.exp] || '', severity: (r[ix.sev] || '').trim(),
    result: (r[ix.res] || '').trim() || 'Pending', status: (r[ix.status] || '').trim(), techniques: techniquesOf(r[ix.note]),
  }));
  const byTechnique = Object.fromEntries(TECHNIQUES.map((t) => [t, cases.filter((c) => c.techniques.includes(t)).length]));
  const unlabelled = cases.filter((c) => !c.techniques.length).length;
  const apiCases = cases.filter((c) => /^the api should return/i.test(c.expected.trim())).length;
  const byResult = { Pass: 0, Fail: 0, Pending: 0, Blocked: 0, ...count(cases, (c) => c.result) };
  const executed = byResult.Pass + byResult.Fail;
  const plan = String(planText || '');
  const acMatrix = /AC\s*[x×]\s*technique/i.test(plan) || /^\|\s*AC[\s-]*\d*\s*\|.*(EP|BVA|Decision)/im.test(plan);
  const pairwise = /pairwise/i.test(plan) || byTechnique.Pairwise > 0;
  const laneCount = lanes ? Object.fromEntries(['storefront', 'admin', 'api'].map((k) => [k, Array.isArray(lanes[k]) ? lanes[k].length : 0])) : null;

  const issues: string[] = [];
  if (unlabelled) issues.push(`${unlabelled}/${cases.length} case chưa ghi kỹ thuật ở cột Note (TC-15)`);
  if (!acMatrix) issues.push('plan.md chưa có ma trận AC x kỹ thuật');
  const blackBox = byTechnique.EP + byTechnique.BVA + byTechnique['Decision Table'] + byTechnique['State Transition'] + byTechnique.Pairwise;
  if (cases.length && !blackBox) issues.push('không có case nào ghi kỹ thuật black box (EP / BVA / Decision Table / State Transition / Pairwise)');
  if (cases.length && !byTechnique['White-Box Gap']) issues.push('không có case White-Box Gap (từ diff thật)');
  if (apiCases && laneCount && !laneCount.api) issues.push(`${apiCases} case API nhưng lanes.json chưa có làn api`);
  if (byResult.Fail) issues.push(`${byResult.Fail} case Fail đang mở`);

  return {
    total: cases.length, byResult, executed, passRate: executed ? Math.round((byResult.Pass / executed) * 100) : null,
    byProcess: count(cases, (c) => c.process), bySeverity: count(cases.filter((c) => c.severity), (c) => c.severity),
    byTechnique, unlabelled, apiCases, lanes: laneCount, acMatrix, pairwise, issues,
  };
}

/** Reads the files of one task. pacxRoot = S:\JOB\PACX\PACX, taskDir = bot runs/<ID> folder (lanes.json). */
export function readTaskQuality(pacxRoot, id, taskDir) {
  const rd = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
  let lanes = null;
  try { lanes = JSON.parse(rd(path.join(taskDir || '', 'lanes.json')) || 'null'); } catch { /* none */ }
  try {
    const q = qualityOf({ csvText: rd(path.join(pacxRoot, 'project', 'test-cases', `${id}.csv`)), planText: rd(path.join(pacxRoot, 'outputs', 'reports', String(id), 'plan.md')), lanes });
    return q ? { task: String(id), ...q } : null;
  } catch { return null; }
}
