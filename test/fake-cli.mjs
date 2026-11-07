// Fake claude/gemini for the self-test. FAKE_KIND=claude|gemini|gemini-fail. Reads the prompt from stdin and writes
// what a real job would write. FAKE_REVIEW_FAIL_ONCE=1: the first case review says FAIL (tests the fix round).
import fs from 'node:fs'; import path from 'node:path';
if (process.argv.includes('--version')) { console.log('fake 0.0.0'); process.exit(0); }
let p = ''; process.stdin.on('data', (d) => (p += d)); process.stdin.on('end', () => {
  const kind = process.env.FAKE_KIND || 'claude';
  const key = /job `([^`]+)`/.exec(p)[1];
  const st = /`([^`]*\.status)`/.exec(p)[1];
  const td = path.dirname(st), rd = path.dirname(td);
  const failReview = process.env.FAKE_REVIEW_FAIL_ONCE === '1' && /^review-cases$/.test(key);
  const verdict = failReview ? 'VERDICT: FAIL\n## Fix list\n- case 3: add technique' : 'VERDICT: PASS';
  if (kind === 'gemini-fail') process.exit(3);
  if (kind === 'gemini') { console.log(/review/.test(key) ? verdict : `# fake gemini output for ${key}`); return; }
  fs.mkdirSync(td, { recursive: true });
  const w = (f, s) => fs.writeFileSync(f, typeof s === 'string' ? s : JSON.stringify(s));
  if (key === 'plan') w(path.join(td, 'plan.json'), { modules: [{ key: 'a' }, { key: 'b' }], touchesAuthPayment: /T1/.test(td) });
  if (/review-(cases|results)/.test(key)) w(path.join(rd, key.includes('results') ? 'review-results.md' : 'review-cases.md'), verdict);
  if (/(^|-)execute$/.test(key)) w(path.join(td, 'fails.json'), { fails: [{ no: 2 }] });
  if (/^scan-/.test(key)) {
    const f = /`([^`]*scan-\d+\.json)`/.exec(p)[1];
    w(f, { resume: [{ id: 'T2', reason: 'fake' }], retest: [{ id: 'T1', cases: [2], reason: 'fake' }], skip: [{ id: 'T9', reason: 'card not in Internal QA' }] });
  }
  const rp = /^r(\d+)-retest-plan$/.exec(key);
  if (rp) w(path.join(td, `retest-r${rp[1]}.json`), { round: Number(rp[1]), rerun: [2], neighbours: [1, 3], regression: [], gapCases: 1 });
  console.log(JSON.stringify({ type: 'result', key, total_cost_usd: 0.01, usage: { input_tokens: 1000, output_tokens: 200 } }));
  setTimeout(() => w(st, 'DONE'), 200);
});
