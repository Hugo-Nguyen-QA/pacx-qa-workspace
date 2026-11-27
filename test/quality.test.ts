import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, techniquesOf, qualityOf } from '../lib/quality.js';

const H = 'No.,Process Name,Test Description,Test Scenario,Expected Result,Severity,Result Test,Actual Result,Browser/Device,Status,Proof,Note';
const csv = [H,
  '1,Backend Function,Validate a,"Admin opens Portal, saves","The API should return 200",High,Pass,ok,API,Closed,x,"API + EP: valid org"',
  '2,Backend Function,Validate b,"Admin, ""quoted"" step","The system should refuse",Medium,Fail,bad,Web,Open,x,BVA below min',
  '3,Frontend,Validate c,"Visitor\nopens page","The system should show",Low,Pending,-,-,Open,-,',
  '4,Frontend,Validate d,s,"The system should x",Low,Blocked,-,-,Open,-,White-Box Gap: caller not covered'].join('\n');

test('csv parser keeps quoted commas, doubled quotes and newlines', () => {
  const r = parseCsv(csv);
  assert.equal(r.length, 5); assert.equal(r[2][3], 'Admin, "quoted" step'); assert.equal(r[3][3], 'Visitor\nopens page');
});
test('techniques read from the start of Note', () => {
  assert.deepEqual(techniquesOf('API + EP: valid org'), ['EP', 'API']);
  assert.deepEqual(techniquesOf('White-Box Gap: x'), ['White-Box Gap']);
  assert.deepEqual(techniquesOf('Test data QA354-'), []);
});
test('quality report counts results, techniques, API cases and lists issues', () => {
  const q: any = qualityOf({ csvText: csv, planText: '## AC x technique matrix\n| AC1 | 1 | 2 |', lanes: { storefront: [3], admin: [2, 4], api: [] } } as any);
  assert.equal(q.total, 4);
  assert.deepEqual([q.byResult.Pass, q.byResult.Fail, q.byResult.Pending, q.byResult.Blocked], [1, 1, 1, 1]);
  assert.equal(q.passRate, 50); assert.equal(q.apiCases, 1); assert.equal(q.unlabelled, 1); assert.equal(q.acMatrix, true);
  assert.ok(q.issues.some((i) => /chưa có làn api/.test(i)));
  assert.ok(q.issues.some((i) => /1 case Fail/.test(i)));
});
test('no csv -> null', () => assert.equal(qualityOf({ csvText: '' }), null));
