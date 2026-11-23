import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseQuestions, readQuestions, answerQuestion, pendingAnswers, markAnswersApplied, autoResolveQuestions } from '../lib/questions.mjs';

const mk = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'q-'));
  fs.mkdirSync(path.join(d, 'questions'));
  fs.writeFileSync(path.join(d, 'questions', 'cases-hard.md'), 'intro line\n- [ ] Q: Is the price hidden? | Assumption: hidden | Cases: 2, 3\n- [ ] Q: Same on PH? | Assumption: yes | Cases: -\n');
  fs.writeFileSync(path.join(d, 'questions', 'execute.md'), '- [x] Q: Old one | Assumption: a | Cases: 1 | Answer: done\n');
  return d;
};

test('parse open and answered lines, ignore other text', () => {
  const q = parseQuestions('x\n- [ ] Q: A? | Assumption: b | Cases: 1\n- [x] Q: C? | Assumption: d | Cases: - | Answer: e');
  assert.equal(q.length, 2); assert.equal(q[0].answered, false); assert.equal(q[1].answer, 'e');
});
test('read all job files, answer one, pending/applied bookkeeping', () => {
  const d = mk();
  const qs = readQuestions(d);
  assert.equal(qs.length, 3);
  const open = qs.find((q) => q.q === 'Is the price hidden?');
  answerQuestion(d, open.file, open.lineNo, 'Hidden, | show\nContact owner');
  const again = readQuestions(d).find((q) => q.q === 'Is the price hidden?');
  assert.equal(again.answered, true); assert.equal(again.answer, 'Hidden, show Contact owner');
  assert.equal(pendingAnswers(d).length, 2); // the new one + the old answered one never applied
  markAnswersApplied(d, pendingAnswers(d));
  assert.equal(pendingAnswers(d).length, 0);
});
test('answerQuestion rejects bad file names, empty answers and wrong lines', () => {
  const d = mk();
  assert.throws(() => answerQuestion(d, '../x.md', 1, 'a'));
  assert.throws(() => answerQuestion(d, 'cases-hard.md', 1, '   '));
  assert.throws(() => answerQuestion(d, 'cases-hard.md', 0, 'a'));
});

test('autoResolveQuestions resolves all unanswered questions from assumptions without duplicating answered ones', () => {
  const d = mk();
  const res = autoResolveQuestions(d, { markApplied: true });
  assert.equal(res.resolvedCount, 2);
  const all = readQuestions(d);
  assert.equal(all.filter((x) => !x.answered).length, 0);
  const first = all.find((x) => x.q === 'Is the price hidden?');
  assert.match(first.answer, /^\[Tự quyết QA\] hidden/);
  assert.equal(pendingAnswers(d).length, 1); // only the pre-existing manual answered line without applied record
});
