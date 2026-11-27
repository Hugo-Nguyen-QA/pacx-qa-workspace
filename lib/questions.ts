/**
 * Open questions of a task (D-WS-179): sub agents never ask mid-run; they write each unclear point with the assumption
 * they used, Hugo answers at review time, then `bot answers <ID>` applies the answers and retests the affected cases.
 *
 * One file per job (no write conflicts between parallel jobs): <PACX>/outputs/reports/<ID>/questions/<job key>.md
 *   - [ ] Q: <question> | Assumption: <what was assumed> | Cases: <case numbers or ->
 *   - [x] Q: ... | Assumption: ... | Cases: ... | Answer: <Hugo's answer>
 */
import fs from 'node:fs';
import path from 'node:path';

const LINE = /^- \[( |x)\] Q:\s*(.*?)\s*\|\s*Assumption:\s*(.*?)\s*\|\s*Cases:\s*(.*?)(?:\s*\|\s*Answer:\s*(.*))?\s*$/i;
export const FILE_OK = /^[A-Za-z0-9_.-]{1,80}\.md$/;

export function parseQuestions(md: any, file = '') {
  const out: any[] = [];
  String(md || '').split(/\r?\n/).forEach((l, lineNo) => {
    const m = LINE.exec(l);
    if (m) out.push({ file, lineNo, answered: m[1].toLowerCase() === 'x' || Boolean(m[5]), q: m[2], assumption: m[3], cases: m[4], answer: m[5] || '' });
  });
  return out;
}

export function readQuestions(reportDir: string) {
  const dir = path.join(reportDir, 'questions');
  let files: string[] = [];
  try { files = fs.readdirSync(dir).filter((f) => FILE_OK.test(f)).sort(); } catch { return []; }
  return files.flatMap((f) => { try { return parseQuestions(fs.readFileSync(path.join(dir, f), 'utf8'), f); } catch { return []; } });
}

/** Writes Hugo's answer into the question line (lineNo from readQuestions). Returns the updated question. */
export function answerQuestion(reportDir, file, lineNo, text) {
  if (!FILE_OK.test(String(file))) throw new Error('tên file câu hỏi không hợp lệ');
  const answer = String(text || '').replace(/[\r\n|]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 1000);
  if (!answer) throw new Error('câu trả lời trống');
  const f = path.join(reportDir, 'questions', file);
  const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
  const m = LINE.exec(lines[lineNo] || '');
  if (!m) throw new Error('không tìm thấy câu hỏi ở dòng đó');
  lines[lineNo] = `- [x] Q: ${m[2]} | Assumption: ${m[3]} | Cases: ${m[4]} | Answer: ${answer}`;
  fs.writeFileSync(f, lines.join('\n'));
  return parseQuestions(lines[lineNo], file)[0];
}

/** Answered questions not applied yet: answers-applied.json keeps "<file>:<question>" keys already applied. */
export function pendingAnswers(reportDir: string) {
  let done: string[] = [];
  try { done = JSON.parse(fs.readFileSync(path.join(reportDir, 'answers-applied.json'), 'utf8')).applied || []; } catch { /* none */ }
  const seen = new Set(done);
  return readQuestions(reportDir).filter((q) => q.answered && !seen.has(`${q.file}:${q.q}`));
}

export function markAnswersApplied(reportDir: string, qs: any[]) {
  const f = path.join(reportDir, 'answers-applied.json');
  let doc: Record<string, any> = { applied: [] };
  try { doc = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* first */ }
  doc.applied = [...new Set([...(doc.applied || []), ...qs.map((q) => `${q.file}:${q.q}`)])];
  doc.updatedAt = new Date().toISOString();
  fs.writeFileSync(f, JSON.stringify(doc, null, 2));
}

/** Synthesizes an authoritative QA decision from a question's recorded assumption & PACX engineering standards. */
export function buildAutoDecision({ q = '', assumption = '', cases = '-' } = {}) {
  const cleanA = String(assumption || '').replace(/[\r\n|]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  const isUseful = cleanA && !/^(-|none|n\/a|tbd|unknown|chưa rõ)$/i.test(cleanA);
  const body = isUseful
    ? cleanA
    : `Áp dụng chuẩn source code, rules và hành vi hiện tại của hệ thống (${String(q || '').slice(0, 120)}${cases && cases !== '-' ? `; cases ${cases}` : ''})`;
  return `[Tự quyết QA] ${body}`.slice(0, 950);
}

/**
 * Autonomously decides all open (`- [ ]`) questions under `<reportDir>/questions/*.md` using their QA assumptions
 * (or optional `decideFn`), eliminating unnecessary manual human stops while preserving audit trail.
 * When `markApplied` or (`markAppliedWhenNoCsv` and no `<pacxRoot>/project/test-cases/<id>.csv` exists),
 * also records them in `answers-applied.json` so subsequent case generation reads them directly without extra retest prompts.
 */
export function autoResolveQuestions(reportDir: string, {
  pacxRoot = '',
  id = '',
  markApplied = true,
  markAppliedWhenNoCsv = true,
  decideFn = null,
}: { pacxRoot?: string; id?: string; markApplied?: boolean; markAppliedWhenNoCsv?: boolean; decideFn?: ((item: any) => string) | null } = {}) {
  const dir = path.join(reportDir, 'questions');
  let files: string[] = [];
  try { files = fs.readdirSync(dir).filter((f) => FILE_OK.test(f)).sort(); } catch { return { resolvedCount: 0, items: [] }; }

  const resolved: any[] = [];
  for (const file of files) {
    const f = path.join(dir, file);
    let txt = '';
    try { txt = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const lines = txt.split(/\r?\n/);
    let changed = false;
    lines.forEach((rawLine, idx) => {
      const m = LINE.exec(rawLine);
      if (!m || m[1].toLowerCase() === 'x' || m[5]) return;
      const item = { file, lineNo: idx, q: m[2], assumption: m[3], cases: m[4] };
      const rawAns = typeof decideFn === 'function' ? decideFn(item) : buildAutoDecision(item);
      const answer = String(rawAns || '').replace(/[\r\n|]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 1000) || buildAutoDecision(item);
      lines[idx] = `- [x] Q: ${m[2]} | Assumption: ${m[3]} | Cases: ${m[4]} | Answer: ${answer}`;
      changed = true;
      resolved.push({ ...item, answer });
    });
    if (changed) fs.writeFileSync(f, lines.join('\n'));
  }

  if (resolved.length) {
    const cleanId = String(id || '').replace(/^#/, '').trim();
    const csvPath = pacxRoot && cleanId ? path.join(pacxRoot, 'project', 'test-cases', `${cleanId}.csv`) : '';
    const hasCsv = Boolean(csvPath && fs.existsSync(csvPath));
    if (markApplied || (markAppliedWhenNoCsv && !hasCsv)) {
      markAnswersApplied(reportDir, resolved);
    }
  }
  return { resolvedCount: resolved.length, items: resolved };
}
