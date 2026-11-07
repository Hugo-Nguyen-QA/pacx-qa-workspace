// Fake pacx-auth-bot CLI for the self-test.
// FAKE_AUTH_BLOCKED=1 -> staging unreachable (exit 2); signin -> PASS; otherwise one FAIL flow -> exit 1 (a finding, not a job failure).
const flow = process.argv[2];
const site = process.argv[process.argv.indexOf('--site') + 1];
if (process.env.FAKE_AUTH_BLOCKED === '1') {
  const reason = 'staging unreachable (company VPN?): fake';
  process.stdout.write(JSON.stringify({ tool: 'pacx-auth-bot', overall: 'BLOCKED', reason, results: [{ flow, site, status: 'BLOCKED', reason }] }));
  process.exit(2);
}
if (flow === 'signin') { process.stdout.write(JSON.stringify({ tool: 'pacx-auth-bot', overall: 'PASS', results: [{ flow, site, status: 'PASS', reason: 'fake signin' }] })); process.exit(0); }
process.stdout.write(JSON.stringify({ tool: 'pacx-auth-bot', overall: 'FAIL', counts: { pass: 3, fail: 1, blocked: 0 },
  results: [{ flow: 'purchase', site, status: 'FAIL', reason: 'fake: no success page' }] }));
process.exit(1);
