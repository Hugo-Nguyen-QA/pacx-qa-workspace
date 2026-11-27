// Fake claude/gemini for the self-test. FAKE_KIND=claude|gemini|gemini-fail. Reads the prompt from stdin and writes
// what a real job would write. FAKE_REVIEW_FAIL_ONCE=1: the first case review says FAIL (tests the fix round).
// FAKE_NO_FAILS=1: execution finds no Fail. FAKE_LANES=1: cases-merge splits Storefront/Admin lanes; FAKE_LANES=api: API + Admin lanes. FAKE_SLOW=<ms>: job duration.
import fs from 'node:fs'; import path from 'node:path';
if (process.argv.includes('--version')) { console.log('fake 0.0.0'); process.exit(0); }
let p = ''; process.stdin.on('data', (d) => (p += d)); process.stdin.on('end', () => {
  const kind = process.env.FAKE_KIND || 'claude';
  const key = /job `([^`]+)`/.exec(p)![1];
  const st = /`([^`]*\.status)`/.exec(p)![1];
  const td = path.join(path.dirname(/`([^`]*\.status)`/.exec(p)![1]));
  const id = /task #([\w-]+)/.exec(p)![1];
  const reportDir = td.endsWith('orchestrator') ? path.dirname(td) : null;
  const failReview = process.env.FAKE_REVIEW_FAIL_ONCE === '1' && /^review-cases$/.test(key);
  const verdict = failReview ? 'VERDICT: FAIL\n## Fix list\n- case 3: add technique' : 'VERDICT: PASS';
  const fails = process.env.FAKE_NO_FAILS === '1' ? [] : [{ no: 2 }];
  if (kind === 'gemini-fail') process.exit(3);
  if (kind === 'gemini') { console.log(/review/.test(key) ? verdict : /audit/.test(key) ? '## Audit\nok\n## Release Gate\nPASS' : `# fake gemini output for ${key}`); return; }
  fs.mkdirSync(td, { recursive: true });
  const w = (f, s) => fs.writeFileSync(f, typeof s === 'string' ? s : JSON.stringify(s));
  if (key === 'plan') w(path.join(td, 'plan.json'), { modules: [{ key: 'a' }, { key: 'b' }], touchesAuthPayment: /T1/.test(td) });
  if (/^cases-merge/.test(key) && process.env.FAKE_LANES === '1') w(path.join(td, 'lanes.json'), { storefront: [1, 2], admin: [3] });
  if (/^cases-merge/.test(key) && process.env.FAKE_LANES === 'api') w(path.join(td, 'lanes.json'), { storefront: [], admin: [3], api: [1, 2] });
  if (key === 'execute-api') w(path.join(td, 'fails-api.json'), { fails: [] });
  if (key === 'spec-gen') w(path.join(td, 'spec-gen.note'), 'ok');
  if (reportDir && /review-(cases|results)/.test(key)) w(path.join(reportDir, key.includes('results') ? 'review-results.md' : 'review-cases.md'), verdict);
  if (reportDir && /audit$/.test(key)) w(path.join(reportDir, 'report.md'), '## Audit\nok\n## Release Gate\nPASS');
  if (/(^|-)execute$/.test(key)) w(path.join(td, 'fails.json'), { fails });
  if (key === 'execute-sf') w(path.join(td, 'fails-sf.json'), { fails: [] });
  if (key === 'execute-publish') w(path.join(td, 'fails.json'), { fails });
  if (/^close-\d/.test(key) && reportDir) w(path.join(reportDir, 'cleanup-manifest.txt'), `outputs/reports/${id}/\n`);
  if (/^scan-/.test(key)) {
    const f = /`([^`]*scan-\d+\.json)`/.exec(p)![1];
    w(f, { resume: [{ id: 'T2', reason: 'fake' }], retest: [{ id: 'T1', cases: [2], reason: 'fake' }], skip: [{ id: 'T9', reason: 'card not in Internal QA' }] });
  }
  // FAKE_QUESTIONS=1: the hard-case job records one open question for Hugo (D-WS-179)
  if (process.env.FAKE_QUESTIONS === '1' && key === 'cases-hard' && reportDir) {
    fs.mkdirSync(path.join(reportDir, 'questions'), { recursive: true });
    w(path.join(reportDir, 'questions', 'cases-hard.md'), '- [ ] Q: Should a sub-user without purchase permission see the XInvoice price? | Assumption: price hidden | Cases: 2\n');
  }
  const ap = /^a(\d+)-answers-apply$/.exec(key);
  if (ap) w(path.join(td, `answers-r${ap[1]}.json`), { retest: [2], newCases: [] });
  const rp = /^r(\d+)-retest-plan$/.exec(key);
  if (rp) w(path.join(td, `retest-r${rp[1]}.json`), { round: Number(rp[1]), rerun: [2], neighbours: [1, 3], regression: [], gapCases: 1 });
  // a few stream-json lines like the real CLI, so the dashboard can show what the sub agent is doing
  const say = (content) => console.log(JSON.stringify({ type: 'assistant', message: { content } }));
  say([{ type: 'tool_use', name: 'Read', input: { file_path: 'S:/JOB/PACX/PACX/CLAUDE.md' } }]);
  say([{ type: 'tool_use', name: 'Grep', input: { pattern: 'checkout', path: 'project/source/pi-ecom-system/storefront' } }]);
  say([{ type: 'text', text: `Working on ${key}` }, { type: 'tool_use', name: /execute|sheet|plan/.test(key) ? 'mcp__claude-in-chrome__navigate' : 'Read', input: { url: 'https://www.sg.net/pacx/', file_path: `outputs/reports/${id}/${key}.md` } }]);
  const slow = Number(process.env.FAKE_SLOW || 200);
  setTimeout(() => {
    console.log(JSON.stringify({ type: 'result', key, total_cost_usd: 0.01, usage: { input_tokens: 1000, output_tokens: 200 } }));
    w(st, 'DONE');
  }, slow);
});
