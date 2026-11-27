/**
 * Per-task progress for the dashboard: the fixed stage track of the pipeline (bot.mjs `pipeline`), one extra track per
 * retest / gap round, a percentage and an ETA. Pure functions over the task state (state/<ID>.json): nothing is written.
 */

/** Main track. `w` = share of a normal run (from config timeouts and observed runs); gates weigh 0. */
export const STAGES = [
  { key: 'plan', name: 'Kế hoạch + Gate 1', role: 'planner', w: 5, match: (k) => k === 'plan' },
  { key: 'analyze', name: 'Phân tích source', role: 'analyst', w: 15, match: (k) => /^analyze-/.test(k) },
  { key: 'cases', name: 'Viết test case', role: 'designer', w: 15, match: (k) => /^cases-/.test(k) && k !== 'cases-merge-fix' },
  { key: 'review-cases', name: 'Soát bộ case', role: 'reviewer', w: 5, match: (k) => /^review-cases/.test(k) || k === 'cases-merge-fix' },
  { key: 'sheet', name: 'Ghi Sheet', role: 'scribe', w: 7, match: (k) => k === 'sheet' },
  { key: 'gate2', name: 'Gate 2 (Hugo)', role: 'hugo', w: 0, gate: 'gate2.approved', waiting: ['WAITING_GATE2'] },
  { key: 'execute', name: 'Chạy test staging', role: 'executor', w: 36, match: (k) => /^(signin|execute|execute-sf|execute-publish)$/.test(k) },
  { key: 'review-results', name: 'Soát kết quả', role: 'reviewer', w: 5, match: (k) => /^(review-results|auth-smoke)$/.test(k) },
  { key: 'bugs-audit', name: 'Bug + Audit', role: 'auditor', w: 8, match: (k) => /^(bug-\d+|audit|sheet-fail)$/.test(k) },
  { key: 'state', name: 'Ghi sổ (LOCK)', role: 'scribe', w: 4, match: (k) => k === 'state' },
  { key: 'gate5', name: 'Gate 5 (Hugo)', role: 'hugo', w: 0, waiting: ['WAITING_GATE5', 'WAITING_FOR_FIX'], doneWhen: ['CLOSED', 'DONE'] },
];

const ROUND_STAGES = [
  { key: 'retest-plan', name: 'Kế hoạch retest', role: 'planner', w: 12, match: (k) => k === 'retest-plan' },
  { key: 'retest-execute', name: 'Chạy retest', role: 'executor', w: 55, match: (k) => /^(retest-execute|gap-execute)$/.test(k) },
  { key: 'review-results', name: 'Soát kết quả', role: 'reviewer', w: 8, match: (k) => /^(review-results|auth-smoke)$/.test(k) },
  { key: 'bugs-audit', name: 'Bug + Audit', role: 'auditor', w: 13, match: (k) => /^(bug-\d+|audit|sheet-fail)$/.test(k) },
  { key: 'state', name: 'Ghi sổ (LOCK)', role: 'scribe', w: 7, match: (k) => k === 'state' },
  { key: 'sheet-gap', name: 'Gap case lên Sheet', role: 'scribe', w: 5, match: (k) => k === 'sheet-gap', optional: true },
];

const BAD = /^(BLOCKED|FAILED|NEED_LOGIN|NEED_HUMAN|STOPPED)/;
const sec = (a, b) => (a && b ? Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 1000)) : 0);

function stageOfJobs(def, jobs, nowIso) {
  const mine = jobs.filter((j) => def.match?.(j.k));
  const n = (re) => mine.filter((j) => re.test(j.status)).length;
  const done = n(/^DONE$/), running = n(/^RUNNING$/), queued = n(/^QUEUED$/), bad = mine.filter((j) => BAD.test(j.status)).length;
  let status = 'pending';
  if (mine.length) status = running ? 'running' : queued ? 'queued' : bad ? 'blocked' : done === mine.length ? 'done' : 'pending';
  const starts = mine.map((j) => j.startedAt).filter(Boolean).sort();
  const ends = mine.map((j) => j.endedAt).filter(Boolean).sort();
  const durSec = starts.length ? sec(starts[0], status === 'done' ? ends.at(-1) : nowIso) : 0;
  return {
    key: def.key, name: def.name, role: def.role, status, done, total: mine.length, running, queued, durSec,
    jobs: mine.map((j) => j.key), reason: bad ? mine.find((j) => BAD.test(j.status)).status : '',
  };
}

function track(defs, jobs, nowIso) {
  const st = defs.map((d) => (d.match ? stageOfJobs(d, jobs, nowIso) : { key: d.key, name: d.name, role: d.role, status: 'pending', done: 0, total: 0, running: 0, queued: 0, durSec: 0, jobs: [], reason: '' }));
  // a stage with no job that sits before a stage that has jobs was skipped (--from) or needed none: show it as done
  let last = -1;
  st.forEach((s, i) => { if (s.total) last = i; });
  st.forEach((s, i) => { if (i < last && !s.total && defs[i].match) s.status = 'skipped'; });
  return st;
}

function percent(defs, stages) {
  const total = defs.reduce((a, d) => a + (d.optional ? 0 : d.w), 0) || 1;
  let got = 0;
  stages.forEach((s, i) => {
    const w = defs[i].optional && !s.total ? 0 : defs[i].w;
    if (s.status === 'done' || s.status === 'skipped') got += w;
    else if (s.total) got += w * (s.done / s.total) * 0.9; // a running stage never shows as complete
  });
  return Math.max(0, Math.min(100, Math.round((got / total) * 100)));
}

/**
 * @param task   state/<ID>.json
 * @param hasGate (id, name) => boolean
 * @param avg    { stageKey: averageSeconds } from finished tasks (may be empty)
 */
export function taskProgress(task: any, hasGate: (id: any, name: string) => boolean, avg: Record<string, number> = {}, now = Date.now()) {
  const nowIso = new Date(now).toISOString();
  const all = Object.entries(task.jobs || {}).map(([key, j]: [string, any]) => {
    const m = /^(r|g)(\d+)-(.+)$/.exec(key);
    return { key, k: m ? m[3] : key, round: m ? `${m[1]}${m[2]}` : '', ...j };
  });
  const stage = String(task.stage || 'new');

  const main = track(STAGES, all.filter((j) => !j.round), nowIso);
  const idx = (k) => STAGES.findIndex((s) => s.key === k);
  const anyAfter = (i) => main.slice(i + 1).some((s) => s.total > 0);
  const g2 = main[idx('gate2')], g5 = main[idx('gate5')];
  if (hasGate(task.id, 'gate2.approved') || anyAfter(idx('gate2'))) g2.status = 'done';
  else if (stage === 'WAITING_GATE2') g2.status = 'waiting';
  else if (stage === 'REVIEW_FAILED' && main[idx('review-cases')].total) { main[idx('review-cases')].status = 'blocked'; main[idx('review-cases')].reason = 'Reviewer FAIL 2 lần'; }
  if (['CLOSED', 'DONE'].includes(stage) || hasGate(task.id, 'gate5.approved')) g5.status = 'done';
  else if (stage === 'WAITING_GATE5') g5.status = 'waiting';
  else if (stage === 'WAITING_FOR_FIX') { g5.status = 'waiting'; g5.reason = 'Chờ dev sửa lỗi rồi retest'; }

  // retest / gap rounds, oldest first
  const roundIds = [...new Set(all.filter((j) => j.round).map((j) => j.round))].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)) || (a[0] < b[0] ? 1 : -1));
  const rounds = roundIds.map((rid) => {
    const defs = rid[0] === 'g' ? ROUND_STAGES.filter((d) => d.key !== 'retest-plan' && d.key !== 'sheet-gap') : ROUND_STAGES;
    const stages = track(defs, all.filter((j) => j.round === rid), nowIso).filter((s, i) => !(defs[i].optional && !s.total));
    return { id: rid, kind: rid[0] === 'g' ? 'gap' : 'retest', number: Number(rid.slice(1)), stages, percent: percent(defs.filter((d) => !(d.optional && !stages.find((s) => s.key === d.key))), stages) };
  });

  const active: any = rounds.at(-1) && rounds.at(-1)!.stages.some((s) => s.status !== 'done' && s.status !== 'skipped') ? rounds.at(-1) : null;
  const cur = (active ? active.stages : main).find((s) => ['running', 'queued', 'blocked', 'waiting'].includes(s.status))
    || (active ? active.stages : main).find((s) => s.status === 'pending');
  const pct = active ? active.percent : ['CLOSED', 'DONE'].includes(stage) ? 100 : percent(STAGES, main);

  // ETA: remaining stages of the active track, average seconds of finished tasks; null when nothing is known yet
  let etaSec: number | null = null;
  if (cur && !['waiting', 'blocked'].includes(cur.status) && Object.keys(avg).length) {
    const list = active ? active.stages : main;
    const from = list.indexOf(cur);
    let sum = 0, known = 0;
    for (const s of list.slice(from)) {
      const a = avg[s.key]; if (!a) continue;
      known++;
      sum += s === cur ? Math.max(0, a - s.durSec) : a;
    }
    if (known) etaSec = Math.round(sum);
  }

  const halted = BAD.test(stage) || ['ERROR', 'REVIEW_FAILED', 'LOCKED'].includes(stage);
  return {
    percent: pct, etaSec, current: cur ? cur.key : null, currentName: cur ? cur.name : (pct === 100 ? 'Hoàn tất' : '-'),
    track: active ? active.id : 'main', stages: main, rounds, halted,
    waitingHuman: /^WAITING_|^NEED_|^REVIEW_FAILED$/.test(stage),
  };
}

/** Average duration (seconds) of each finished stage across tasks; feeds the ETA. */
export function stageAverages(tasks: any[], hasGate: (id: any, name: string) => boolean) {
  const sum: Record<string, number> = {}, cnt: Record<string, number> = {};
  for (const t of tasks) {
    const p = taskProgress(t, hasGate, {});
    for (const s of [...p.stages, ...p.rounds.flatMap((r) => r.stages)]) {
      if (s.status !== 'done' || !s.durSec) continue;
      sum[s.key] = (sum[s.key] || 0) + s.durSec; cnt[s.key] = (cnt[s.key] || 0) + 1;
    }
  }
  return Object.fromEntries(Object.keys(sum).map((k) => [k, Math.round(sum[k] / cnt[k])]));
}

/** Which task stands at which of the 10 ribbon steps of the 3D office (several tasks can share a step). */
export function ribbonStepOf(progress) {
  const map = { plan: 2, analyze: 3, cases: 4, 'review-cases': 5, sheet: 5, gate2: 6, execute: 7, 'retest-plan': 2, 'retest-execute': 7, 'review-results': 8, 'bugs-audit': 9, state: 10, 'sheet-gap': 10, gate5: 10 };
  return map[progress.current] || null;
}
